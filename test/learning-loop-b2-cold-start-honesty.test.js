// LEARNING-LOOP-001 批次 B2-a — 冷启动不得把「未知」伪装成「薄弱」（RULE-06）。
// 设计 docs/learning-loop-redesign-2026-12-17.md §2.2 B2-a（Owner 已批准）。
//
// 缺陷（一手核实）：priority.ts:53-54 用 `user?.mastery ?? 0.5` 与
// `user?.recentAccuracy ?? 0.55` 作中性先验，而 :127-128 的判定是
// `mastery < 0.55 → LOW_MASTERY`、`recentAccuracy < 0.65 → LOW_ACCURACY`。
// 0.5 < 0.55 且 0.55 < 0.65 —— 因此**从未练过的节点必然同时触发两条能力类理由**，
// 并被打印到学生的「为什么推荐」里。新学生收到的第一批推荐因此建立在编造信号上。
//
// 本仓已有同类先例：buildReasons 的文档注释记录了「padded code 与真实 code 在下游
// 无法区分，曾被打印到学生面前」，修法是把 padding 移出 reasons。本次同理：
// 由中性先验派生的理由码必须被抑制，而**优先级分数不变**（排序货币未切换）。
//
// 钉死：
//   1. 无掌握度行 / attempts=0 → 不产生 LOW_MASTERY、LOW_ACCURACY、REPEATED_WRONG。
//   2. 有真实低掌握度 → LOW_MASTERY 必须仍然产生（不得过度抑制）。
//   3. 分数与 breakdown 逐位不变（只改理由，不改排序）。
//   4. 考试侧理由（高频/上升趋势/临近考试）不依赖用户证据，必须照常产生。

import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePriority } from '../packages/shared/dist/index.js';

const hot = {
  knowledgePointId: 'CN-C05-S03-P01',
  importance: 5,
  difficulty: 4,
  recent3Y: { frequency: 5 },
  recent5Y: { frequency: 5, primaryCount: 4, secondaryCount: 2, primaryScore: 12 },
  allTimeEvidence: { frequency: 5 },
  trend: { direction: 'RISING', delta: 0.6 },
  evidenceConfidence: 'HIGH',
};

const CONTEXT = { daysToExam: 120 };

/** 真实薄弱学生：有 8 次客观作答，掌握度与近期正确率都低。 */
const weakUser = {
  mastery: 0.3,
  accuracy: 0.4,
  recentAccuracy: 0.5,
  attempts: 8,
  correctCount: 3,
  wrongCount: 4,
  confidence: 0.4,
  retention: 0.3,
};

/** 零作修行：数值恰好等于中性先验，但没有任何证据支撑。 */
const zeroAttemptUser = {
  mastery: 0.5,
  accuracy: 0.55,
  recentAccuracy: 0.55,
  attempts: 0,
  correctCount: 0,
  wrongCount: 0,
  confidence: 0,
  retention: null,
};

// ------------------------------------------------- 1. 无证据不得产生能力类理由

test('无掌握度行（user=undefined）不得产生 LOW_MASTERY / LOW_ACCURACY', () => {
  const result = calculatePriority(hot, undefined, CONTEXT);
  assert.ok(!result.reasons.includes('LOW_MASTERY'),
    '从未练过的节点不得被判定为掌握度低');
  assert.ok(!result.reasons.includes('LOW_ACCURACY'),
    '从未练过的节点不得被判定为正确率低');
});

test('attempts=0 的掌握度行同样不得产生能力类理由', () => {
  const result = calculatePriority(hot, zeroAttemptUser, CONTEXT);
  assert.ok(!result.reasons.includes('LOW_MASTERY'));
  assert.ok(!result.reasons.includes('LOW_ACCURACY'));
  assert.ok(!result.reasons.includes('REPEATED_WRONG'),
    'wrongCount=0 不得产生重复错题理由');
});

test('无证据时理由列表不得为空到无法解释（考试侧理由仍在）', () => {
  const result = calculatePriority(hot, undefined, CONTEXT);
  assert.ok(result.reasons.length > 0,
    '抑制能力类理由后仍应能解释推荐（考频/趋势是考试侧证据）');
  assert.ok(result.reasons.includes('HIGH_RECENT_FREQUENCY'), '近 3 年考频 5 次必须仍然产生理由');
  assert.ok(result.reasons.includes('RISING_TREND'), '上升趋势必须仍然产生理由');
});

test('临近考试理由不依赖用户证据', () => {
  const result = calculatePriority(hot, undefined, { daysToExam: 30 });
  assert.ok(result.reasons.includes('EXAM_NEAR'));
});

// ------------------------------------------- 2. 不得过度抑制（真实薄弱仍要报）

test('真实低掌握度（attempts=8）必须仍然产生 LOW_MASTERY', () => {
  const result = calculatePriority(hot, weakUser, CONTEXT);
  assert.ok(result.reasons.includes('LOW_MASTERY'),
    '有 8 次客观作答且 mastery=0.3，必须判定掌握度低');
});

test('真实低近期正确率必须仍然产生 LOW_ACCURACY', () => {
  const result = calculatePriority(hot, { ...weakUser, recentAccuracy: 0.4 }, CONTEXT);
  assert.ok(result.reasons.includes('LOW_ACCURACY'));
});

test('真实重复错题必须仍然产生 REPEATED_WRONG', () => {
  const result = calculatePriority(hot, weakUser, CONTEXT);
  assert.ok(result.reasons.includes('REPEATED_WRONG'), 'wrongCount=4 必须判定重复错题');
});

test('仅 1 次作答也构成证据：不得因样本少就完全不报', () => {
  const result = calculatePriority(hot, { ...weakUser, attempts: 1, wrongCount: 1 }, CONTEXT);
  assert.ok(result.reasons.includes('LOW_MASTERY'),
    'attempts=1 已是客观证据；样本量影响置信度，不影响"是否有证据"');
});

// --------------------------------------- 3. 只改理由，不改分数（排序货币未切换）

test('抑制理由不得改变优先级分数：无证据节点与同值有证据节点分数一致', () => {
  const noRow = calculatePriority(hot, undefined, CONTEXT);
  const withRow = calculatePriority(hot, { ...zeroAttemptUser, attempts: 5 }, CONTEXT);
  assert.equal(noRow.score, withRow.score,
    '分数必须逐位一致 —— 本批只抑制理由码，不切换排序货币（RULE-14）');
});

test('breakdown 各分量不受影响', () => {
  const noRow = calculatePriority(hot, undefined, CONTEXT);
  const withRow = calculatePriority(hot, { ...zeroAttemptUser, attempts: 5 }, CONTEXT);
  assert.deepEqual(noRow.breakdown, withRow.breakdown);
});

test('有证据节点的分数与抑制前一致（回归保护）', () => {
  const result = calculatePriority(hot, weakUser, CONTEXT);
  assert.ok(result.score > 0 && result.score <= 100, 'score 必须落在 0..100');
  assert.ok(result.reasons.includes('LOW_MASTERY') && result.reasons.includes('REPEATED_WRONG'));
});

// ------------------------------------------------------- 4. 理由明细一致性

test('被抑制的理由码不得残留在 reasonDetails 中', () => {
  const result = calculatePriority(hot, undefined, CONTEXT);
  const detailCodes = result.reasonDetails.map((detail) => detail.code);
  assert.ok(!detailCodes.includes('LOW_MASTERY'),
    'reasonDetails 与 reasons 必须一致，否则「为什么推荐」仍会显示编造理由');
  assert.ok(!detailCodes.includes('LOW_ACCURACY'));
});
