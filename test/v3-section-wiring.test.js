import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// V3 Sprint 1 收尾接线：首页/测试中心页面层收敛的行为契约。

test('home center renders only StudentHome; launchpad and plan live in their own centers', () => {
  const source = readFileSync('apps/web/src/features/student/StudentSections.tsx', 'utf8');
  assert.match(source, /<StudentHome/);
  const dashboardBlock = source.slice(
    source.indexOf("visibleSection === 'dashboard'"),
    source.indexOf("visibleSection === 'test' || visibleSection === 'report'"),
  );
  assert.doesNotMatch(dashboardBlock, /<StudentLaunchpad/);
  assert.doesNotMatch(dashboardBlock, /<ScoreLedgerCard/);
  assert.doesNotMatch(dashboardBlock, /<LearningProfileCard/);
  assert.match(source, /visibleSection === 'mock-exam'/);
  assert.match(source, /<StudentLaunchpad/);
  assert.match(source, /visibleSection === 'plan'/);
  assert.match(source, /<StudyPlanOverview plan=\{props\.plan\}/);
});

test('test section renders TestSection with stage assessment entry and full report workspace', () => {
  const sections = readFileSync('apps/web/src/features/student/StudentSections.tsx', 'utf8');
  const testSection = readFileSync('apps/web/src/features/test/TestSection.tsx', 'utf8');
  assert.match(sections, /<TestSection/);
  assert.match(sections, /stageAssessment=\{props\.stageAssessment\}/);
  assert.match(sections, /onSubmitAssessment=\{props\.onSubmitAssessment\}/);
  // 测试中心顶部是阶段能力诊断入口（验收 A6-24）
  assert.match(testSection, /StageAssessmentPanel/);
  assert.match(testSection, /阶段能力诊断/);
  // 报告工作台必须收到真实资源，不允许 stub 降级
  assert.match(testSection, /trialProgress=\{props\.trialProgress\}/);
  assert.match(testSection, /sprintPlan=\{props\.sprintPlan\}/);
  assert.match(testSection, /learningProfile=\{props\.learningProfile\}/);
  assert.match(testSection, /onSubmitFeedback=\{props\.onSubmitFeedback\}/);
});

test('legacy score-center route maps home while plan/report stay addressable', () => {
  const app = readFileSync('apps/web/src/App.tsx', 'utf8');
  assert.equal(app.includes("visibleSection === 'plan'"), false, 'plan is rendered inside StudentSections');
  assert.equal(app.includes("visibleSection === 'score-center'"), false, 'score-center branch should be merged into the home');
  const navigation = readFileSync('apps/web/src/layouts/RoleNavigation.tsx', 'utf8');
  assert.match(navigation, /if \(section === 'score-center'\) return 'dashboard';/);
  assert.doesNotMatch(navigation, /if \(section === 'report'\) return 'test';/);
  assert.match(navigation, /label: '学习'/);
  assert.match(navigation, /label: '训练'/);
  assert.match(navigation, /label: '复习'/);
  assert.match(navigation, /label: '分析'/);
});

test('student home carries the learning calendar and focused today task', () => {
  const home = readFileSync('apps/web/src/features/student/home/StudentHome.tsx', 'utf8');
  // 日历以 streak 条 + TodayPlan 焦点任务呈现（B3 重构后的形态）
  assert.match(home, /learningCalendar,/);
  assert.match(home, /dashboard-streak-strip/);
  assert.match(home, /今日 \{learningCalendar\.today\.practiceCount\} 次练习/);
  assert.match(home, /focusTaskId=\{planFocusTaskId\}/);
});
