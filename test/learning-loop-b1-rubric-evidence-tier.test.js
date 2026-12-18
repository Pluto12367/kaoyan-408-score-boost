// LEARNING-LOOP-001 批次 B1-c — 综合题 rubric 评分的证据层级（Owner 决定：PROXY 弱证据）。
//
// 决策（2026-12-17）：规则按评分点关键词匹配作答文本得到的分数，可被术语堆砌命中，
// 不是已判分的客观表现。因此记为 `rubric_matched` / `weak` / **不影响掌握度**，
// 与自评同档；但保留证据键与 rubric 版本/hash 便于审计。
//
// 钉死：
//   1. rubricMatched → kind=rubric_matched, strength=weak, canInfluenceMastery=false。
//   2. 该分支**先于** "observedAttempts > 0 → strong" 判断（否则会被归为强证据）。
//   3. 未标 rubricMatched 的客观作答仍是 strong（不回退既有语义）。
//   4. 服务端 submitAttempt 走 recordRubricMatchedAttempt，而不是 recordObservedPerformance。
//   5. 前端在自评分失焦时留痕，每题一次，失败不阻塞交卷。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const EVIDENCE_SHARED = 'packages/shared/src/score-center/learning-evidence.ts';
const EVIDENCE_SERVICE = 'apps/api/src/study/learning-evidence.service.ts';
const LARGE_Q = 'apps/api/src/study/large-question.service.ts';
const SESSION = 'apps/web/src/components/ExamSession.tsx';

const baseInput = {
  userId: 'u-rubric',
  action: 'practice.answered',
  sourceId: 'q-1',
  recordedAt: '2026-12-17T08:00:00.000Z',
  observedAttempts: 1,
  observedCorrectCount: 1,
};

// ------------------------------------------------- 1. 分类结果

test('rubricMatched → rubric_matched / weak / 不影响掌握度', async () => {
  const { buildLearningEvidence } = await import('../packages/shared/dist/index.js');
  const record = buildLearningEvidence({ ...baseInput, rubricMatched: true });
  assert.equal(record.kind, 'rubric_matched');
  assert.equal(record.strength, 'weak');
  assert.equal(record.canInfluenceMastery, false, 'rubric 匹配永不参与能力推断');
  // 弱证据仍是证据（kind ≠ 'none'），只是不能支撑能力推断。
  assert.notEqual(record.kind, 'none');
  assert.match(record.basis, /PROXY/, 'basis 必须显式标注 PROXY 口径');
});

test('rubricMatched 分支先于 strong 分支：即使 observedAttempts>0 也不得升级', async () => {
  const { buildLearningEvidence } = await import('../packages/shared/dist/index.js');
  const record = buildLearningEvidence({ ...baseInput, observedAttempts: 99, observedCorrectCount: 99, rubricMatched: true });
  assert.equal(record.strength, 'weak');
  assert.equal(record.canInfluenceMastery, false);
});

test('未标 rubricMatched 的客观作答仍为 strong（不回退既有语义）', async () => {
  const { buildLearningEvidence } = await import('../packages/shared/dist/index.js');
  const record = buildLearningEvidence({ ...baseInput });
  assert.equal(record.kind, 'objective_performance');
  assert.equal(record.strength, 'strong');
  assert.equal(record.canInfluenceMastery, true);
});

test('分类表为新类型提供诚实的 basis（说明可被术语堆砌命中）', async () => {
  const code = await source(EVIDENCE_SHARED);
  const index = code.indexOf("kind: 'rubric_matched'");
  assert.ok(index > -1, 'LEARNING_ACTION_TAXONOMY 必须包含 rubric_matched 行');
  const region = code.slice(index, index + 420);
  assert.match(region, /PROXY/);
  assert.match(region, /术语|关键词/);
  assert.match(region, /canInfluenceMastery:\s*false/);
});

// ------------------------------------------------- 2. 服务端接线

test('submitAttempt 改走 recordRubricMatchedAttempt', async () => {
  const code = await source(LARGE_Q);
  const start = code.indexOf('async submitAttempt');
  const body = code.slice(start, start + 2200);
  assert.ok(body.includes('recordRubricMatchedAttempt'), '必须使用弱证据写入路径');
  assert.ok(!body.includes('recordObservedPerformance'),
    '不得再以 observed performance（强证据）记录 rubric 匹配结果');
});

test('recordRubricMatchedAttempt 设置 rubricMatched 标记', async () => {
  const code = await source(EVIDENCE_SERVICE);
  const start = code.indexOf('async recordRubricMatchedAttempt');
  assert.ok(start > -1);
  const body = code.slice(start, start + 900);
  assert.match(body, /rubricMatched:\s*true/, '必须显式标记 rubric 匹配来源');
  assert.match(body, /action:\s*'practice\.answered'/);
});

// ------------------------------------------------- 3. 前端接线

test('自评分失焦时留痕，且每题只发一次', async () => {
  const code = await source(SESSION);
  assert.match(code, /onBlur=\{\(\) => recordSubjectiveAttempt\(question\.id\)\}/,
    '自评分输入失焦必须触发留痕');
  const start = code.indexOf('function recordSubjectiveAttempt');
  assert.ok(start > -1);
  const body = code.slice(start, start + 900);
  assert.match(body, /rubricAttemptSentRef\.current\.has\(questionId\)/, '必须去重，每题只发一次');
  assert.match(body, /isStaticDemoMode\(\)/, '静态演示模式不得请求');
});

test('留痕失败不阻塞交卷：catch 后允许重试', async () => {
  const code = await source(SESSION);
  const start = code.indexOf('function recordSubjectiveAttempt');
  const body = code.slice(start, start + 900);
  assert.match(body, /\.catch\(/, '必须处理失败');
  assert.match(body, /rubricAttemptSentRef\.current\.delete\(questionId\)/, '失败后应允许重试');
  assert.ok(!/throw/.test(body), '留痕失败不得抛出，以免阻塞交卷');
});
