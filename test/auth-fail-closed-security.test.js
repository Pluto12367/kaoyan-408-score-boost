import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);

const { ForbiddenException, RequestMethod } = require('@nestjs/common');
const { APP_GUARD, Reflector } = require('@nestjs/core');
const { AppModule } = require('../apps/api/dist/app.module.js');
const { AuthController } = require('../apps/api/dist/auth/auth.controller.js');
const { AuthService } = require('../apps/api/dist/auth/auth.service.js');
const { AuthenticatedUserRegistry } = require('../apps/api/dist/auth/authenticated-user.registry.js');
const { InvitationService } = require('../apps/api/dist/auth/invitation.service.js');
const { RoleGuard } = require('../apps/api/dist/auth/role.guard.js');
const rolesModule = require('../apps/api/dist/auth/roles.decorator.js');
const { HealthController } = require('../apps/api/dist/health.controller.js');
const { validateStartupConfiguration } = require('../apps/api/dist/operations/startup-validation.js');
const { QuestionsController } = require('../apps/api/dist/questions/questions.controller.js');

async function withEnv(env, fn) {
  const previous = new Map();
  for (const [key, value] of Object.entries(env)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function makeExecutionContext(handler, targetClass, request = { headers: {} }) {
  return {
    getHandler: () => handler,
    getClass: () => targetClass,
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  };
}

test('RoleGuard fails closed when neither @Public() nor @Roles() metadata is present', async () => {
  class UnprotectedController {
    forgotDecorator() {
      return 'should not run';
    }
  }
  let requireRoleCalled = false;
  const guard = new RoleGuard(
    new Reflector(),
    {
      requireRole: async () => {
        requireRoleCalled = true;
        return { id: 'u-1', name: 'A', role: 'student' };
      },
    },
    new AuthenticatedUserRegistry(),
  );

  const context = makeExecutionContext(
    UnprotectedController.prototype.forgotDecorator,
    UnprotectedController,
  );

  await assert.rejects(
    guard.canActivate(context),
    (err) => err instanceof ForbiddenException,
    'route missing both @Public() and @Roles() must be rejected',
  );
  assert.equal(requireRoleCalled, false);
});

test('RoleGuard allows explicit @Public() routes and avoids duplicate DB auth checks on same request', async () => {
  assert.equal(typeof rolesModule.Public, 'function', '@Public() decorator must be exported');
  const { Public, Roles } = rolesModule;

  class DemoController {
    healthLike() {
      return 'ok';
    }

    adminOnly() {
      return 'secret';
    }
  }

  Reflect.decorate([Public()], DemoController.prototype, 'healthLike', Object.getOwnPropertyDescriptor(DemoController.prototype, 'healthLike'));
  Reflect.decorate([Roles('admin')], DemoController.prototype, 'adminOnly', Object.getOwnPropertyDescriptor(DemoController.prototype, 'adminOnly'));

  let authCalls = 0;
  const guard = new RoleGuard(
    new Reflector(),
    {
      requireRole: async (_auth, allowed) => {
        authCalls += 1;
        if (!allowed.includes('admin')) throw new ForbiddenException('bad role');
        return { id: 'admin-1', name: 'Admin', role: 'admin' };
      },
    },
    new AuthenticatedUserRegistry(),
  );

  assert.equal(
    await guard.canActivate(makeExecutionContext(DemoController.prototype.healthLike, DemoController)),
    true,
  );
  assert.equal(authCalls, 0);

  const request = { headers: { authorization: 'Bearer tok' }, url: '/admin/x' };
  const adminContext = makeExecutionContext(DemoController.prototype.adminOnly, DemoController, request);
  assert.equal(await guard.canActivate(adminContext), true);
  assert.equal(await guard.canActivate(adminContext), true);
  assert.equal(authCalls, 1, 'APP_GUARD + handler @UseGuards(RoleGuard) must verify auth once per request');
});

test('AppModule registers RoleGuard globally and public controllers declare @Public()', () => {
  const reflector = new Reflector();
  const providers = Reflect.getMetadata('providers', AppModule) ?? [];
  const hasGlobalRoleGuard = providers.some(
    (provider) => provider && provider.provide === APP_GUARD && provider.useClass === RoleGuard,
  );
  assert.equal(hasGlobalRoleGuard, true, 'AppModule must register RoleGuard as APP_GUARD');

  const expectedPublicMethods = [
    [HealthController, 'getHealth'],
    [AuthController, 'register'],
    [AuthController, 'login'],
    [AuthController, 'refresh'],
    [AuthController, 'logout'],
    [AuthController, 'demoLogin'],
    [QuestionsController, 'listQuestions'],
  ];
  assert.ok(rolesModule.IS_PUBLIC_KEY, 'IS_PUBLIC_KEY must be exported');
  for (const [ControllerClass, methodName] of expectedPublicMethods) {
    const isPublic = reflector.getAllAndOverride(rolesModule.IS_PUBLIC_KEY, [
      ControllerClass.prototype[methodName],
      ControllerClass,
    ]);
    assert.equal(isPublic, true, `${ControllerClass.name}.${methodName} must be explicitly marked @Public()`);
  }

  // Ensure auth.changePassword and questions protected endpoints remain protected (not @Public())
  assert.notEqual(
    reflector.getAllAndOverride(rolesModule.IS_PUBLIC_KEY, [
      AuthController.prototype.changePassword,
      AuthController,
    ]),
    true,
  );
  // Sanity check Nest HTTP method metadata on listQuestions
  assert.equal(
    Reflect.getMetadata('method', QuestionsController.prototype.listQuestions),
    RequestMethod.GET,
  );
});

test('AuthService, InvitationService, and startup validation reject hardcoded secret fallbacks and demoLogin in staging/case-variants', async () => {
  const auth = new AuthService({ user: { findUnique: async () => null } }, {});
  const invitations = new InvitationService(
    { invitationCode: { create: async () => ({ id: 'inv-1' }) } },
    { record: async () => {} },
  );

  for (const envName of ['staging', 'Production', 'prod', 'preview']) {
    await withEnv(
      { NODE_ENV: envName, JWT_SECRET: undefined, INVITATION_CODE_SECRET: undefined, ALLOW_DEMO_AUTH: 'true' },
      async () => {
        assert.throws(
          () => auth.demoLogin('student'),
          (err) => err instanceof ForbiddenException,
          `demoLogin must be blocked in NODE_ENV=${envName}`,
        );

        await assert.rejects(
          async () => invitations.create({ label: 'test' }, 'admin-1'),
          /secret/i,
          `InvitationService must fail fast without secret in NODE_ENV=${envName}`,
        );

        await assert.rejects(
          auth.requireRole('Bearer invalid.token.sig', ['student']),
          /JWT_SECRET/i,
          `requireRole must fail fast without JWT_SECRET in NODE_ENV=${envName}`,
        );

        // Explicitly force JWT signing / verification check without JWT_SECRET in strict env
        await withEnv({ NODE_ENV: envName, JWT_SECRET: '   ', ALLOW_DEMO_AUTH: undefined }, async () => {
          const fakePrismaUser = {
            id: 'u-1', name: 'S', role: 'student', accountStatus: 'ACTIVE', mustChangePassword: false,
            targetSchool: null, targetScore: null, currentScore: null, dailyHours: null, remainingDays: null,
            passwordHash: 'unused',
          };
          const authWithUser = new AuthService(
            {
              user: { findUnique: async () => fakePrismaUser },
              refreshToken: { create: async () => ({}) },
            },
            {
              registerStudent: async () => fakePrismaUser,
            },
          );
          await withEnv({ DATABASE_URL: 'postgresql://example' }, async () => {
            await assert.rejects(
              authWithUser.register({ inviteCode: 'abcdef', email: 'a@b.com', password: 'Password123', name: 'Test' }),
              /JWT_SECRET/i,
              `AuthService must reject whitespace JWT_SECRET in NODE_ENV=${envName}`,
            );
          });
        });

        const startup = validateStartupConfiguration({ NODE_ENV: envName, DATABASE_URL: '', JWT_SECRET: '' });
        assert.ok(startup.errors.some((e) => e.includes('DATABASE_URL')), `startup must error for DB in ${envName}`);
        assert.ok(startup.errors.some((e) => e.includes('JWT_SECRET')), `startup must error for JWT_SECRET in ${envName}`);
      },
    );
  }
});
