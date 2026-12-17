// LEARNING-LOOP-001 批次 B2-a（配额部分）— 收敛三处重复的 focus 判定并去伪造。
// 设计 docs/learning-loop-redesign-2026-12-17.md §2.2 B2-a + §7.4。
//
// 实施前核实的漂移（一手 2026-12-17）：
//   1. apps/api/src/study/recommendation.service.ts:269
//        `totalAttempts > 0 ? … : 55`  → 无作答时**伪造 55% 正确率**
//   2. packages/shared/src/score-center/recommendation.ts:186
//        `totalAttempts > 0 ? … : 0`   → 无作答时折算成 0% 正确率
//   3. apps/api/src/study/practice-set-recommendation.adapter.ts:84
//        `overallAccuracyRate < 55`    → 又一次自己实现同一阈值（单位还是百分比）
//
// 同一决策三份实现、两种单位、两个默认值 —— 典型的口径漂移。
// 收敛为 shared 的单一纯函数 `resolvePracticeSetFocus`，三处全部改用它。
//
// 语义：无客观作答证据 = 「未知」，既不是 55% 也不是 0%，更不得据此声称"薄弱"。
// 冷启动的 focus 文案必须是中性的「冷启动摸底」，不能是"高频基础考点补强"
// （后者隐含"你基础弱"的结论）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const REC_SHARED = 'packages/shared/src/score-center/recommendation.ts';
const REC_SERVICE = 'apps/api/src/study/recommendation.service.ts';
const ADAPTER = 'apps/api/src/study/practice-set-recommendation.adapter.ts';
const TYPES = 'packages/shared/src/score-center/types.ts';

// ------------------------------------------------------- 1. 单一来源的行为

test('resolvePracticeSetFocus：无作答证据 → 冷启动摸底（不是"薄弱"）', async () => {
  const { resolvePracticeSetFocus } = await import('../packages/shared/dist/index.js');
  assert.equal(resolvePracticeSetFocus({ stage: '基础', overallAccuracy: null }), '冷启动摸底');
  assert.equal(resolvePracticeSetFocus({ stage: '强化', overallAccuracy: null }), '冷启动摸底');
});

test('resolvePracticeSetFocus：冲刺阶段优先切真题回炉（哪怕还没有证据）', async () => {
  const { resolvePracticeSetFocus } = await import('../packages/shared/dist/index.js');
  assert.equal(resolvePracticeSetFocus({ stage: '冲刺', overallAccuracy: null }), '真题错题回炉训练');
});

test('resolvePracticeSetFocus：有证据时按真实正确率分流', async () => {
  const { resolvePracticeSetFocus } = await import('../packages/shared/dist/index.js');
  assert.equal(resolvePracticeSetFocus({ stage: '基础', overallAccuracy: 0.3 }), '高频基础考点补强');
  assert.equal(resolvePracticeSetFocus({ stage: '基础', overallAccuracy: 0.8 }), '薄弱专题突破');
  // 边界：0.55 是既有阈值，不得漂移
  assert.equal(resolvePracticeSetFocus({ stage: '基础', overallAccuracy: 0.549 }), '高频基础考点补强');
  assert.equal(resolvePracticeSetFocus({ stage: '基础', overallAccuracy: 0.55 }), '薄弱专题突破');
});

test('冷启动摸底是合法的 RecommendationFocus 字面量', async () => {
  const types = await source(TYPES);
  const start = types.indexOf('export type RecommendationFocus');
  const region = types.slice(start, start + 220);
  assert.ok(region.includes('冷启动摸底'), 'RecommendationFocus 必须包含 冷启动摸底');
});

// ------------------------------------------------- 2. 三处实现必须收敛

test('收敛：shared 引擎用 resolvePracticeSetFocus，且 0.55 阈值只出现一次', async () => {
  const code = await source(REC_SHARED);
  assert.ok(code.includes('resolvePracticeSetFocus'), '引擎必须调用单一来源函数');
  // 阈值在单一来源函数内出现是**正确**的；重复出现才是漂移。
  const thresholdMentions = (code.match(/overallAccuracy\s*<\s*0\.55/g) ?? []).length;
  assert.equal(thresholdMentions, 1,
    `0.55 阈值必须只在 resolvePracticeSetFocus 内出现一次，实际 ${thresholdMentions} 次`);
  assert.ok(!/totalAttempts > 0 \? totalCorrect \/ totalAttempts : 0/.test(code),
    '引擎不得再把"无作答"折算成 0');
});

test('收敛：服务端不得再用 55 伪造无作答时的正确率', async () => {
  const code = await source(REC_SERVICE);
  assert.ok(!/:\s*55\s*;/.test(code), '不得以 55 作为无作答默认正确率');
  assert.ok(/overallAccuracyRate:\s*number\s*\|\s*null/.test(code),
    'overallAccuracyRate 必须允许 null 表示未知');
});

test('收敛：adapter 只做展示，不再自行判定阈值或阶段', async () => {
  const code = await source(ADAPTER);
  // 适配器有既有的「dependency-free」架构契约（test/practice-set-adapter.test.js
  // 用 require 抛错钉死），因此不能 import 运行时函数 —— 它必须**完全不判定**。
  assert.ok(!/<\s*55\b|<\s*0\.55\b/.test(code), 'adapter 不得再保留正确率阈值');
  assert.ok(!/stage\s*===/.test(code), 'adapter 不得再按学习阶段分支');
  assert.ok(/questionSetFocus:\s*RecommendationFocus/.test(code),
    'adapter 必须要求调用方传入已判定的 focus');
  // 只禁止**运行时 import**；注释里说明"判定来源在 shared"是允许的。
  assert.ok(!/import\s*\{[^}]*resolvePracticeSetFocus/.test(code),
    'adapter 不得 import 共享函数（违反 dependency-free 契约）');
});

test('收敛：冷启动文案中性，不得声称薄弱', async () => {
  const code = await source(ADAPTER);
  const start = code.indexOf('冷启动摸底');
  assert.ok(start > -1, '必须为冷启动摸底提供文案');
  const region = code.slice(start, start + 220);
  assert.ok(!/薄弱/.test(region), '冷启动文案不得包含"薄弱"结论');
  assert.ok(/基线|摸底|建立/.test(region), '冷启动文案应说明这是建立基线');
});
