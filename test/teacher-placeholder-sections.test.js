import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('P3-1: App renders the teacher workspace with only the class analytics source', async () => {
  const app = await source('apps/web/src/App.tsx');
  // LEARNING-LOOP-001 B3：教师端只剩一个页面，App 不再传 activeSection，
  // 也不再传任何内容作者 props（题库/试卷/变式）。
  assert.match(app, /<TeacherWorkspace\s+classAnalytics=\{roleWorkspace\.classAnalytics\}/,
    'teacher workspace must receive the class analytics resource');
  assert.match(app, /onRetryClassAnalytics=\{roleWorkspace\.refreshClassAnalytics\}/,
    'teacher workspace must receive the retry handler');
  for (const removed of ['onCreateQuestion', 'onUpdateQuestion', 'onDeleteQuestion', 'onGeneratePaper', 'onSubmitPaper', 'onCreateKnowledgePoint']) {
    assert.ok(!new RegExp(`<TeacherWorkspace[\\s\\S]*?${removed}`).test(app),
      `teacher workspace must no longer receive ${removed}`);
  }
});

test('P3-1: teacher 学情报告 shows the real class analytics page', async () => {
  const workspace = await source('apps/web/src/features/teacher/TeacherWorkspace.tsx');
  // B3 后教师端只有一个页面：不再接受 section prop，也不再按 section 分支。
  assert.ok(!/activeSection:\s*RoleSection/.test(workspace), 'workspace must no longer take the section prop');
  assert.ok(!/if \(activeSection ===/.test(workspace), 'workspace must no longer branch on the section');
  assert.match(workspace, /<h3>班级学情报告<\/h3>/, 'page must render the class analytics heading');
  assert.match(workspace, /classAnalyticsPanel/, 'page must reuse the class analytics panel');
});

test('P3-1: teacher has no AI section at all — neither fake nor placeholder', async () => {
  // LEARNING-LOOP-001 B3（Owner 决策 B2C）：原「AI 辅助（建设中）」占位段已删除，
  // 因为教师导航从未允许 'ai' 段，该分支本就不可达。
  //
  // 原断言要求"若有教师 AI 段，必须诚实标为建设中"。B3 后该段整体移除，比诚实占位
  // 更彻底：教师端不暴露任何 AI 入口。本断言随之改为钉死新状态的不变量。
  const workspace = await source('apps/web/src/features/teacher/TeacherWorkspace.tsx');
  assert.doesNotMatch(workspace, /if \(activeSection === 'ai'\)/,
    '教师工作区不应再有 ai 段分支');
  assert.doesNotMatch(workspace, /不会展示未经实现的功能/,
    '占位文案应随分支一并移除');

  const nav = await source('apps/web/src/layouts/RoleNavigation.tsx');
  const teacherStart = nav.indexOf('const teacherItems');
  const teacherBlock = nav.slice(teacherStart, nav.indexOf('];', teacherStart));
  assert.doesNotMatch(teacherBlock, /defaultSection: 'ai'/,
    '教师导航不得提供 AI 入口');

  // 无论走哪条分支，教师端都不得接一个假的答疑流程。
  assert.doesNotMatch(workspace, /onAskTutor|AI 助教正在|requestAiFollowUp/,
    '教师端不得接线假 AI 流程');
});
