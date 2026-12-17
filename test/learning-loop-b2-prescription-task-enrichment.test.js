// LEARNING-LOOP-001 批次 B2-b — 处方 → 任务草稿「只富化不新增」（Owner 决策 A）。
// 设计 docs/learning-loop-redesign-2026-12-17.md §2.2 B2-b。
//
// 语义边界：`TaskDraft` 要求 score + reasonCodes，而处方给不出。给处方节点编一个
// 分数或理由码就是用一层证据伪装另一层（RULE-07/08）。因此只在处方目标节点
// **已经是**推荐候选时，用处方阶梯修正题量与用时；不新增节点、不产生分数、
// 不产生理由码、不新增写入路径。
//
// 钉死：
//   1. 命中/未命中目标节点。
//   2. 阶梯步选择：第一个 READY 且 questionCount > 0。
//   3. minutes 为 null 时保留草稿原值（null ≠ 0）。
//   4. 绝不引入 score / reasonCodes / action / title 改动（无伪造证据）。
//   5. recommendation.service 接线：taskDrafts 经过富化，enrichedTasks 使用 questionCount。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

async function loadHelper() {
  const moduleSource = await source('packages/shared/src/score-center/prescription-task-enrichment.ts');
  const compiled = ts.transpileModule(moduleSource, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}

const draft = (overrides = {}) => ({
  knowledgeNodeId: 'DS-C02-S04-P05',
  estimatedMinutes: 24,
  // 刻意不带 questionCount：模拟推荐引擎产出的草稿
  ...overrides,
});

const prescription = (overrides = {}) => ({
  targetNodeId: 'DS-C02-S04-P05',
  steps: [
    { stage: 'basic', status: 'READY', questionCount: 4, minutes: 12 },
    { stage: 'same_type', status: 'READY', questionCount: 2, minutes: 6 },
    { stage: 'variant', status: 'UNAVAILABLE', questionCount: 0, minutes: null },
    { stage: 'review', status: 'READY', questionCount: 0, minutes: 3 },
  ],
  ...overrides,
});

// ------------------------------------------------------------ 1. 命中与不命中

test('无处方时不富化，也不产生 questionCount', async () => {
  const { enrichTaskDraftWithPrescription } = await loadHelper();
  const result = enrichTaskDraftWithPrescription(draft(), null);
  assert.equal(result.questionCount, undefined);
  assert.equal(result.estimatedMinutes, 24);
});

test('目标节点不匹配时原样返回（不误伤其它任务）', async () => {
  const { enrichTaskDraftWithPrescription } = await loadHelper();
  const result = enrichTaskDraftWithPrescription(
    draft({ knowledgeNodeId: 'CO-C01-S01-P01' }),
    prescription(),
  );
  assert.equal(result.questionCount, undefined);
  assert.equal(result.estimatedMinutes, 24);
});

test('处方没有目标节点时不富化', async () => {
  const { enrichTaskDraftWithPrescription } = await loadHelper();
  const result = enrichTaskDraftWithPrescription(draft(), prescription({ targetNodeId: null }));
  assert.equal(result.questionCount, undefined);
});

test('命中目标节点：取第一个可执行步的题量与用时', async () => {
  const { enrichTaskDraftWithPrescription } = await loadHelper();
  const result = enrichTaskDraftWithPrescription(draft(), prescription());
  assert.equal(result.questionCount, 4, '应取 basic 步的 4 题');
  assert.equal(result.estimatedMinutes, 12);
});

// ------------------------------------------------ 2. 阶梯步选择（可执行性）

test('跳过 questionCount 为 0 的 READY 步（review 步不是题单）', async () => {
  const { enrichTaskDraftWithPrescription } = await loadHelper();
  const result = enrichTaskDraftWithPrescription(draft(), prescription({
    steps: [
      { stage: 'review', status: 'READY', questionCount: 0, minutes: 3 },
      { stage: 'basic', status: 'READY', questionCount: 3, minutes: 9 },
    ],
  }));
  assert.equal(result.questionCount, 3);
  assert.equal(result.estimatedMinutes, 9);
});

test('跳过 UNAVAILABLE / NO_CONTENT 步', async () => {
  const { enrichTaskDraftWithPrescription } = await loadHelper();
  const result = enrichTaskDraftWithPrescription(draft(), prescription({
    steps: [
      { stage: 'basic', status: 'NO_CONTENT', questionCount: 0, minutes: null },
      { stage: 'variant', status: 'UNAVAILABLE', questionCount: 0, minutes: null },
      { stage: 'same_type', status: 'READY', questionCount: 2, minutes: 6 },
    ],
  }));
  assert.equal(result.questionCount, 2);
});

test('没有任何可执行步时不富化（不编造题量）', async () => {
  const { enrichTaskDraftWithPrescription } = await loadHelper();
  const result = enrichTaskDraftWithPrescription(draft(), prescription({
    steps: [
      { stage: 'basic', status: 'NO_CONTENT', questionCount: 0, minutes: null },
      { stage: 'variant', status: 'UNAVAILABLE', questionCount: 0, minutes: null },
    ],
  }));
  assert.equal(result.questionCount, undefined);
  assert.equal(result.estimatedMinutes, 24);
});

// ------------------------------------------------ 3. minutes 缺证不折算成 0

test('minutes 为 null 时保留草稿原用时（null ≠ 0）', async () => {
  const { enrichTaskDraftWithPrescription } = await loadHelper();
  const result = enrichTaskDraftWithPrescription(draft(), prescription({
    steps: [{ stage: 'basic', status: 'READY', questionCount: 5, minutes: null }],
  }));
  assert.equal(result.questionCount, 5);
  assert.equal(result.estimatedMinutes, 24, '未给出用时不得折算成 0');
});

test('minutes 为 0 时如实取 0（真实 0 与缺失不同）', async () => {
  const { enrichTaskDraftWithPrescription } = await loadHelper();
  const result = enrichTaskDraftWithPrescription(draft(), prescription({
    steps: [{ stage: 'basic', status: 'READY', questionCount: 1, minutes: 0 }],
  }));
  assert.equal(result.estimatedMinutes, 0);
});

// ------------------------------------------------ 4. 不伪造证据字段

test('不引入 score / reasonCodes，也不改 action / title', async () => {
  const { enrichTaskDraftWithPrescription } = await loadHelper();
  const base = { ...draft(), action: 'PRACTICE', title: '链式存储', score: 77, reasonCodes: ['LOW_MASTERY'] };
  const result = enrichTaskDraftWithPrescription(base, prescription());

  assert.equal(result.score, 77, '分数不得被处方改写');
  assert.deepEqual(result.reasonCodes, ['LOW_MASTERY'], '理由码不得被处方改写');
  assert.equal(result.action, 'PRACTICE');
  assert.equal(result.title, '链式存储');
  // 不得新增证据类键
  const added = Object.keys(result).filter((key) => !(key in base));
  assert.deepEqual(added.sort(), ['questionCount'], '唯一允许新增的键是 questionCount');
});

// ------------------------------------------------ 5. 接线（源码契约）

test('recommendation.service 用富化函数处理 taskDrafts，并按 questionCount 落库', async () => {
  const code = await source('apps/api/src/study/recommendation.service.ts');
  assert.ok(code.includes('enrichTaskDraftWithPrescription'), '引擎必须调用富化函数');
  assert.ok(/questionCount:\s*draft\.questionCount\s*\?\?/.test(code),
    'enrichedTasks 必须优先使用处方给定的题量，否则退回题型默认值');
});

test('处方服务被可选注入且追加在构造器末尾（不破坏位置参数构造）', async () => {
  const code = await source('apps/api/src/study/recommendation.service.ts');
  const start = code.indexOf('export class RecommendationService');
  const region = code.slice(start, start + 500);
  const ctor = region.slice(region.indexOf('constructor('), region.indexOf('}) {}'));
  const params = ctor.split('\n').filter((line) => /private readonly/.test(line));
  assert.ok(/trainingPrescription/.test(params[params.length - 1] ?? ''),
    'trainingPrescription 必须是最后一个构造参数');
  assert.ok(/@Optional\(\)/.test(ctor), '必须是可选注入');
});
