import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
function read(relativePath) {
  return fs.readFileSync(`${root}${relativePath}`, 'utf8');
}

test('register wizard collects one merged profile in three steps', () => {
  const source = read('apps/web/src/features/auth/RegisterWizard.tsx');
  const profile = read('apps/web/src/features/onboarding/onboardingProfile.ts');
  assert.match(source, /Step \$\{step \+ 1\} \/ \$\{steps\.length\}/);
  assert.doesNotMatch(source, /数据结构水平/);
  assert.match(source, /目标院校/);
  assert.match(source, /408 目标分/);
  assert.match(source, /考试年份/);
  assert.match(source, /当前估分/);
  assert.match(source, /优先补强科目/);
  assert.match(source, /每天学习时间/);
  assert.match(source, /创建学习空间并生成计划/);
  assert.match(profile, /localStorage/);
  assert.match(profile, /buildOnboardingCompletionInput/);
  assert.match(profile, /remainingDaysFromExamYear/);
});

test('initialization core presents the staged AI activation sequence', () => {
  const source = read('apps/web/src/features/onboarding/InitializationCore.tsx');
  assert.match(source, /正在加载408知识体系/);
  assert.match(source, /正在建立学习状态档案/);
  assert.match(source, /正在分析知识掌握模型/);
  assert.match(source, /正在生成个性化学习计划/);
  assert.match(source, /AI 学习空间创建完成/);
  assert.match(source, /framer-motion/);
});

test('welcome hero keeps the dashboard as the final destination', () => {
  const source = read('apps/web/src/features/onboarding/WelcomeHero.tsx');
  assert.match(source, /欢迎来到 408 提分系统/);
  assert.match(source, /进入学习空间/);
  assert.match(source, /onEnterDashboard/);
});

test('authenticated registration completes onboarding directly and keeps the welcome as fallback', () => {
  const app = read('apps/web/src/App.tsx');
  const auth = read('apps/web/src/hooks/useAuth.ts');
  assert.match(app, /registered/);
  assert.match(app, /InitializationCore|OnboardingFlow/);
  assert.match(auth, /registerAccount/);
  assert.match(auth, /completeOnboarding/);
  assert.match(auth, /buildOnboardingCompletionInput/);
  assert.match(auth, /loadOnboardingProfile/);
  assert.match(auth, /lastAuthAction/);
});
