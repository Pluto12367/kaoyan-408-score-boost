import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { UserProfile, UserRole } from '@kaoyan408/shared';
import { AuthService } from './auth.service';
import { IS_PUBLIC_KEY, ROLES_KEY } from './roles.decorator';
import { AuthenticatedUserRegistry } from './authenticated-user.registry';

// Unspoofable per-request symbol so global APP_GUARD + handler @UseGuards(RoleGuard)
// reuse the already-verified user instead of repeating database lookups.
const ROLE_GUARD_USER_KEY = Symbol('roleGuardVerifiedUser');

@Injectable()
export class RoleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authService: AuthService,
    private readonly authenticatedUsers: AuthenticatedUserRegistry,
  ) {}

  async canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const allowedRoles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!allowedRoles?.length) {
      throw new ForbiddenException('Route requires explicit @Roles() or @Public() metadata');
    }

    const request = context.switchToHttp().getRequest<{
      headers: { authorization?: string };
      user?: unknown;
      url?: string;
      [ROLE_GUARD_USER_KEY]?: UserProfile;
    }>();
    const verified = request[ROLE_GUARD_USER_KEY];
    if (verified) {
      if (!allowedRoles.includes(verified.role)) {
        throw new ForbiddenException('Current role cannot access this resource');
      }
      request.user = verified;
      return true;
    }

    const user = await this.authService.requireRole(request.headers.authorization, allowedRoles, request.url ?? '');
    request.user = user;
    request[ROLE_GUARD_USER_KEY] = user;
    this.authenticatedUsers.remember(user);
    return true;
  }
}
