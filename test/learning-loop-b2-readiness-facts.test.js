// LEARNING-LOOP-001 批次 B2-c 接线 — 首页状态机两项事实的来源。
// 设计 docs/learning-loop-redesign-2026-12-17.md §7.3。
//
// 为什么要新端点：首页状态机需要 `objectiveAttemptCount` 与 `examDate`，但
//   • `StudentContextPractice.totalCount` 是 `records.length`，**未按 gradingMode 过滤**
//     （含自评与 AI 辅助自评），按 P0-04 不构成能力证据；
//   • `UserProfile` 不含 `examDate`。
// 因此由服务端做一次精确只读查询，前端不再猜。
//
// 钉死：
//   1. 服务端只统计 gradingMode === 'objective'。
//   2. 无库时两项均为 null（未知），不得折算成 0 或伪造日期。
//   3. 端点只读、仅学生。
//   4. 首页消费该端点，且不得回退到 practice.totalCount。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const QUERY = 'apps/api/src/study/student-context.query.service.ts';
const CONTROLLER = 'apps/api/src/study/daily-brief.controller.ts';
const ENDPOINT = 'apps/web/src/api/endpoints/studyReadiness.ts';
const HOME = 'apps/web/src/features/student/home/StudentHome.tsx';

// --------------------------------------------------------- 1. 服务端口径

test('就绪事实只统计客观判题（gradingMode === objective）', async () => {
  const code = await source(QUERY);
  const start = code.indexOf('async getReadinessFacts');
  assert.ok(start > -1, '必须提供 getReadinessFacts');
  const body = code.slice(start, start + 1200);
  assert.match(body, /gradingMode:\s*'objective'/, '必须按客观判题过滤');
  assert.ok(!/totalCount/.test(body), '不得复用未过滤的 totalCount');
});

test('无库时两项均为 null（未知不折算成 0）', async () => {
  const code = await source(QUERY);
  const start = code.indexOf('async getReadinessFacts');
  const body = code.slice(start, start + 1200);
  assert.match(body, /objectiveAttemptCount:\s*null,\s*examDate:\s*null/, '无库必须返回双 null');
  assert.match(body, /examDate:\s*user\?\.examDate\s*\?/, '考试日期缺失时保留 null');
});

test('端点只读且仅对学生开放', async () => {
  const code = await source(CONTROLLER);
  const index = code.indexOf("coach/study-readiness");
  assert.ok(index > -1, '必须注册 coach/study-readiness');
  const region = code.slice(Math.max(0, index - 300), index + 160);
  assert.match(region, /@Get\('coach\/study-readiness'\)/, '必须是 GET');
  assert.match(region, /@Roles\('student'\)/, '仅学生');
});

// ----------------------------------------------------------- 2. 前端端点

test('前端端点只读、失败显式抛错', async () => {
  const code = await source(ENDPOINT);
  assert.ok(code.includes('fetchStudyReadiness'), '必须导出 fetchStudyReadiness');
  assert.ok(code.includes('/coach/study-readiness'), '必须请求该路由');
  assert.ok(!/method:\s*['"]POST['"]/.test(code), '只读端点不得 POST');
  assert.ok(/if \(!response\.ok\)/.test(code) && /throw new Error/.test(code),
    '失败必须显式抛错，不得静默返回 null 冒充成功');
});

// --------------------------------------------------------- 3. 首页接线

test('首页消费就绪事实端点，并把它喂给状态机', async () => {
  const code = await source(HOME);
  assert.ok(code.includes('fetchStudyReadiness'), '首页必须请求就绪事实');
  const start = code.indexOf('const readiness = useMemo');
  assert.ok(start > -1);
  const body = code.slice(start, start + 1400);
  assert.match(body, /objectiveAttemptCount:\s*readinessFacts\?\.objectiveAttemptCount\s*\?\?\s*null/,
    '客观计数必须来自端点，缺失时为 null');
  assert.match(body, /examDate:\s*readinessFacts\?\.examDate\s*\?\?\s*null/,
    '考试日期必须来自端点，缺失时为 null');
  assert.ok(!/practice\.totalCount/.test(body), '不得回退到未做客观过滤的 totalCount');
});

test('静态演示模式不请求就绪事实（无 API）', async () => {
  const code = await source(HOME);
  const start = code.indexOf('fetchStudyReadiness');
  const region = code.slice(Math.max(0, start - 500), start + 200);
  assert.match(region, /isStaticDemoMode|isMockAllowed/, '请求必须受静态演示模式门禁保护');
});
