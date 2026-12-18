import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('P2-06/D-03: 旧预计提分空间承诺移除，改用客观题正确率或规则估算参考', async () => {
  const launchpad = await source('apps/web/src/features/onboarding/StudentLaunchpad.tsx');
  assert.doesNotMatch(launchpad, /预计提分空间/, 'homepage should lead with the actionable route');

  const overview = await source('apps/web/src/features/dashboard/StudentProgressOverview.tsx');
  assert.doesNotMatch(overview, /预计提分空间/, 'uncalibrated gain metric must not be presented as a promise');
  assert.match(overview, /<Metric title="客观题正确率"/, 'metrics grid exposes the objective-accuracy metric');
  assert.match(overview, /<Metric title="规则估算参考"/, 'rule estimate is explicitly labelled as a reference');
  assert.match(overview, /规则估算，不是已验证提分/, 'rule estimate carries non-verified disclaimer');

  const goal = await source('apps/web/src/features/student/GoalProgressInsight.tsx');
  assert.doesNotMatch(goal, /当前报告预估可提升/, 'uncalibrated gain promise must be gone');
  assert.match(goal, /规则估算参考/, 'goal progress references rule estimate');
  assert.match(goal, /不代表已验证提分/, 'goal progress carries disclaimer');
});

test('P2-06: 预测分数 is the single name for the predicted score estimate', async () => {
  const report = await source('apps/web/src/features/report/ReportSummaryPanel.tsx');
  assert.match(report, /<h4>预测分数<\/h4>/, 'conclusion card should use the same 预测分数 name as the metrics grid');
  assert.doesNotMatch(report, /<h4>本周预计提升<\/h4>/, 'the ambiguous 本周预计提升 name must be gone');
});

test('P2-06: sprint plan minutes remain distinct from the route time summary', async () => {
  const overview = await source('apps/web/src/features/dashboard/StudentProgressOverview.tsx');
  assert.match(
    overview,
    /计划 \{day\.minutes\} 分钟/,
    'sprint day should say 计划 X 分钟 instead of a bare X 分钟',
  );

  const route = await source('apps/web/src/features/onboarding/TodayLearningRouteView.tsx');
  assert.match(route, /预计 \{totalMinutes\} 分钟 · 已完成 \{completedMinutes\} 分钟/);
});
