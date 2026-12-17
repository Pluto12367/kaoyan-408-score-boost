// LEARNING-LOOP-001 批次 B1-b — 成绩录入提到一等公民位置。
// 设计 docs/learning-loop-redesign-2026-12-17.md §2.1 B1-b。
//
// 背景（一手核实）：`POST /assessment-history/import` 是 REAL_EXAM 之外唯一低成本
// 的真实成绩入口，但只挂在「分析 → 资源与反馈」tab 的三级深处
// （ReportWorkspace.tsx:220 → DiagnosticSummary）。在教师端「删入口不删角色」方案下，
// TEACHER_GRADED 不再可用，评估历史导入的重要性进一步上升。
//
// 做法：把表单从 DiagnosticSummary 抽成可复用组件，在模考报告页底部同样挂载
// （考完正是学生想到成绩的时刻），而不是复制第二份表单。
//
// 边界：只写 AssessmentHistory；不写 ScoreOutcome、不改掌握度、不把系统内模考
// 伪装成真实考试。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const FORM = 'apps/web/src/features/diagnostic/AssessmentHistoryImportForm.tsx';
const DIAGNOSTIC = 'apps/web/src/features/diagnostic/DiagnosticSummary.tsx';
const REPORT = 'apps/web/src/components/ExamReport.tsx';

test('成绩录入表单抽成独立可复用组件', async () => {
  const code = await source(FORM);
  assert.ok(code.includes('AssessmentHistoryImportForm'), '必须导出 AssessmentHistoryImportForm');
  assert.ok(code.includes('importAssessmentHistory'), '必须复用既有导入端点，不新增写路径');
});

test('校验规则完整保留（名称必填 / 总分 > 0 / 得分在 0..总分）', async () => {
  const code = await source(FORM);
  assert.ok(/请填写考试|名称/.test(code), '名称必填校验必须保留');
  assert.ok(/totalScore <= 0|总分必须/.test(code), '总分 > 0 校验必须保留');
  assert.ok(/score < 0|得分必须/.test(code), '得分区间校验必须保留');
  assert.ok(/Number\.isFinite/.test(code), '必须拒绝 NaN');
});

test('边界：唯一的写路径是评估历史导入，不触碰 ScoreOutcome 证据链', async () => {
  const code = await source(FORM);
  // 只允许一个 endpoint 导入；任何直连 fetch 或其他端点都视为越界。
  const endpointImports = code.match(/from '\.\.\/\.\.\/api\/endpoints\/[^']+'/g) ?? [];
  assert.deepEqual(endpointImports, ["from '../../api/endpoints/dashboard'"],
    '成绩录入表单只允许调用评估历史导入端点');
  assert.ok(!/fetchWithAuth|API_BASE_URL/.test(code),
    '不得绕过 endpoint 模块直连 API');
  assert.ok(!/score-evidence\/outcomes/.test(code),
    '不得写入 ScoreOutcome（REAL_EXAM 语义由后端与 Owner 裁定）');
});

test('失败显式展示错误，不静默兜底', async () => {
  const code = await source(FORM);
  assert.ok(/catch/.test(code) && /失败/.test(code), '导入失败必须显式提示');
  assert.ok(!/isMockAllowed|createMock/.test(code), '不得有 mock 回退');
});

test('DiagnosticSummary 改用抽出组件，不再自带第二份表单', async () => {
  const code = await source(DIAGNOSTIC);
  assert.ok(code.includes('AssessmentHistoryImportForm'), 'DiagnosticSummary 必须复用抽出组件');
  assert.ok(!code.includes('history-import-fields'),
    '内联表单标记应随抽取移除，避免两份实现漂移');
});

test('模考报告页底部同样挂载成绩录入（考完即是录入时机）', async () => {
  const code = await source(REPORT);
  // 测量挂载点而不是 import 声明处。
  const index = code.indexOf('<AssessmentHistoryImportForm');
  assert.ok(index > -1, 'ExamReport 必须渲染成绩录入表单');
  const region = code.slice(Math.max(0, index - 700), index + 700);
  assert.ok(/真实考试/.test(region), '挂载处文案必须说明这是录入真实考试成绩');
});

test('挂载点文案不得声称系统内模考等于真实考试', async () => {
  const code = await source(REPORT);
  const index = code.indexOf('<AssessmentHistoryImportForm');
  const region = code.slice(Math.max(0, index - 900), index + 900);
  assert.ok(!/本次模考已自动记为真实成绩|模考成绩已计入真实/.test(region),
    '不得把系统内模考包装成真实考试成绩');
  assert.ok(/不会自动记为真实成绩/.test(region),
    '必须显式声明系统内模考不会自动成为真实成绩');
});
