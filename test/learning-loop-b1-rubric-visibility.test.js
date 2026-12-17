// LEARNING-LOOP-001 批次 B1-c — 综合题采分点在「确认交卷」时可见（只读）。
// 设计 docs/learning-loop-redesign-2026-12-17.md §2.1 B1-c。
//
// 背景（一手核实）：
//   • ExamSession.tsx:452 的文案已承诺「评分点将在确认交卷时展示，由你自行核对评分」，
//     但实际只渲染 `question.analysis ?? question.answer` 单一 blob，从未拉取结构化
//     rubric。`GET /questions/:id/rubric`（large-question.controller.ts:24）自建成起
//     无前端消费方，仅 scripts/integration-large-question-chain.mjs 调用。
//   • Owner 已批准边界：综合题**交卷前隐藏评分解析**。因此该请求只允许发生在
//     「确认交卷」对话框内，作答阶段不得发起。
//   • RubricCriterion 含 `matchAny`（离线评分器的机读匹配关键词）。渲染它等于
//     泄露答案，学生可据此在复练中刷分 —— 必须排除。
//
// 本批只做只读展示。`POST /questions/:id/subjective-attempt` 会写入强学习证据
// （evidenceRecorded=true），而 integration-large-question-chain.mjs:429 已把 F4 消费
// 标记为 Owner Gate PENDING，故不在本批实施。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const ENDPOINT = 'apps/web/src/api/endpoints/largeQuestion.ts';
const SESSION = 'apps/web/src/components/ExamSession.tsx';

/** 取组件函数体（到下一个顶层 function 声明为止），避免误截到相邻组件。 */
function componentBody(code) {
  const start = code.indexOf('function SubjectiveRubric');
  assert.ok(start > -1, 'SubjectiveRubric 组件必须存在');
  const next = code.indexOf(String.fromCharCode(10) + 'function ', start + 10);
  return code.slice(start, next === -1 ? start + 4000 : next);
}


test('新增只读 rubric 端点模块，失败显式抛错（无静默兜底）', async () => {
  const code = await source(ENDPOINT);
  assert.ok(code.includes('fetchRubric'), '必须导出 fetchRubric');
  assert.ok(code.includes('/rubric'), '必须请求 /questions/:id/rubric');
  assert.ok(/if \(!response\.ok\)/.test(code) && /throw new Error/.test(code),
    '失败必须显式抛错，不得静默返回空 rubric');
  assert.ok(code.includes('hasRubric'), '响应类型必须携带 hasRubric');
});

test('端点模块：唯一的 POST 是显式命名的作答留痕，rubric 读取仍为只读', async () => {
  const code = await source(ENDPOINT);
  // OWNER 决定（2026-12-17）：作答留痕定为 PROXY 弱证据，因此允许接线，
  // 但必须是显式命名的独立函数，而不是把 rubric 读取变成写请求。
  const posts = code.match(/method:\s*['"]POST['"]/g) ?? [];
  assert.equal(posts.length, 1, '只允许一个 POST（作答留痕）');

  const attemptFn = code.indexOf('export async function submitSubjectiveAttempt');
  const rubricFn = code.indexOf('export async function fetchRubric');
  assert.ok(attemptFn > -1, '必须导出 submitSubjectiveAttempt');
  assert.ok(rubricFn > -1, '必须导出 fetchRubric');
  const postIndex = code.indexOf("method: 'POST'");
  assert.ok(postIndex > attemptFn && postIndex < rubricFn,
    'POST 只能属于作答留痕函数，rubric 读取保持纯 GET');
  assert.match(code.slice(attemptFn, rubricFn), /subjective-attempt/);
});

test('ExamSession 消费 fetchRubric', async () => {
  const code = await source(SESSION);
  assert.ok(code.includes('fetchRubric'), 'ExamSession 必须消费 rubric 端点');
});

test('拒绝路径：rubric 只在「确认交卷」对话框内渲染，作答阶段不可达', async () => {
  const code = await source(SESSION);
  const guard = code.indexOf('showSubmitConfirm ?');
  const usage = code.indexOf('<SubjectiveRubric');
  assert.ok(guard > -1, '确认交卷对话框必须存在');
  assert.ok(usage > -1, '采分点组件必须被渲染');
  assert.ok(guard < usage,
    '采分点组件必须位于 showSubmitConfirm 分支之后（交卷前隐藏评分解析）');

  // 组件自身也不得在作答区被挂载：作答区（综合题 textarea）不得引用它。
  const answerArea = code.indexOf("currentQuestion.type === '综合题'");
  assert.ok(answerArea > -1 && answerArea < usage,
    '作答区在源码中先出现，采分点不得挂在作答区');
});

test('拒绝路径：未作答的综合题不得展示采分点（对话框可「返回检查」，否则等于先看评分点再作答）', async () => {
  const code = await source(SESSION);
  const answeredBranch = code.indexOf('{isAnswered(question.id) ? (');
  const usage = code.indexOf('<SubjectiveRubric');
  assert.ok(answeredBranch > -1, 'isAnswered 分支必须存在');
  assert.ok(usage > -1, '采分点组件必须被渲染');
  assert.ok(answeredBranch < usage,
    '采分点必须挂在 isAnswered 分支内，未作答题目不得可见');
});

test('安全边界：采分点渲染绝不暴露 matchAny（离线评分器的机读匹配关键词）', async () => {
  const code = await source(SESSION);
  const body = componentBody(code);
  assert.ok(!body.includes('matchAny'),
    'matchAny 是评分器匹配关键词，渲染它等于泄露答案');
  assert.ok(body.includes('description') && body.includes('points'),
    '应渲染采分点描述与分值');
});

test('无 rubric 时显式说明「无评分标准」，不渲染空表（null ≠ 0）', async () => {
  const code = await source(SESSION);
  const body = componentBody(code);
  assert.ok(body.includes('hasRubric'), '必须判定 hasRubric');
  assert.ok(/无评分标准|暂无评分/.test(body), '缺 rubric 必须显式说明，不得静默空白');
});

test('采分点展示不得写自评分、不得声称是系统给的分数', async () => {
  const code = await source(SESSION);
  const body = componentBody(code);
  for (const forbidden of ['onApply', 'onAdopted', 'handleSelfScore', 'selfScore']) {
    assert.ok(!body.includes(forbidden),
      `采分点组件不得触碰 ${forbidden}（只读展示，评分仍由学生自评）`);
  }
  assert.ok(/不代表|供你自行核对|仅供参考/.test(body),
    '文案必须声明这不是系统给出的分数');
});

test('加载失败显式展示错误，不静默降级为空', async () => {
  const code = await source(SESSION);
  const body = componentBody(code);
  assert.ok(/role="alert"/.test(body), '失败必须可被辅助技术感知');
  assert.ok(/加载失败/.test(body), '失败必须有显式文案');
});
