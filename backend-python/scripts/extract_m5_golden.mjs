/**
 * M5 金标准提取（golden master extraction）。
 *
 * 以固定输入执行 packages/shared/dist 的真实编译产物，把每个案例的实际输出
 * 冻结为 backend-python/tests/fixtures/m5_golden.json，供 pytest 逐一 deepEqual。
 *
 * 边界：只读 dist；不修改 packages/shared 任何文件；输出唯一 artifact = fixture JSON。
 * 运行（仓库根目录）：node backend-python/scripts/extract_m5_golden.mjs
 */
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const mastery = require(join(root, 'packages/shared/dist/score-center/mastery.js'));
const plan = require(join(root, 'packages/shared/dist/score-center/plan.js'));
const fsrs = require(join(root, 'packages/shared/dist/score-center/fsrs-scheduler.js'));

const cases = { mastery: [], plan: [], fsrs: [] };
const iso = (s) => new Date(s);

function add(group, call, input, expected) {
  cases[group].push({ id: `${call}#${cases[group].length}`, call, input, expected });
}

// ---------- 1. mastery EMA ----------
const zeroState = {
  mastery: 0, accuracy: 0, recentAccuracy: 0,
  attempts: 0, correctCount: 0, wrongCount: 0, confidence: 0,
};
for (const role of ['PRIMARY', 'SECONDARY']) {
  for (const isCorrect of [true, false]) {
    for (const difficulty of [1, 3, 5]) {
      add('mastery', 'updateMasteryAfterAttempt',
        { state: zeroState, signal: { isCorrect, difficulty, role } },
        mastery.updateMasteryAfterAttempt(zeroState, { isCorrect, difficulty, role }));
    }
  }
}
// clamp / 中段状态 / 链式序列
const midState = {
  mastery: 0.55, accuracy: 0.6, recentAccuracy: 0.5,
  attempts: 10, correctCount: 6, wrongCount: 4, confidence: 0.6,
};
add('mastery', 'updateMasteryAfterAttempt',
  { state: midState, signal: { isCorrect: false, difficulty: 5, role: 'PRIMARY' } },
  mastery.updateMasteryAfterAttempt(midState, { isCorrect: false, difficulty: 5, role: 'PRIMARY' }));
add('mastery', 'updateMasteryAfterAttempt',
  { state: { ...zeroState, mastery: 0.999, attempts: 30, correctCount: 30 }, signal: { isCorrect: true, difficulty: 5, role: 'PRIMARY' } },
  mastery.updateMasteryAfterAttempt({ ...zeroState, mastery: 0.999, attempts: 30, correctCount: 30 }, { isCorrect: true, difficulty: 5, role: 'PRIMARY' }));
add('mastery', 'updateMasteryAfterAttempt',
  { state: { ...zeroState, mastery: 0.001 }, signal: { isCorrect: false, difficulty: 1, role: 'SECONDARY' } },
  mastery.updateMasteryAfterAttempt({ ...zeroState, mastery: 0.001 }, { isCorrect: false, difficulty: 1, role: 'SECONDARY' }));
{
  // 链式：5 次交替作答，逐步累计
  let state = zeroState;
  const signals = [
    { isCorrect: true, difficulty: 2, role: 'PRIMARY' },
    { isCorrect: true, difficulty: 4, role: 'PRIMARY' },
    { isCorrect: false, difficulty: 5, role: 'PRIMARY' },
    { isCorrect: true, difficulty: 3, role: 'SECONDARY' },
    { isCorrect: false, difficulty: 1, role: 'PRIMARY' },
  ];
  signals.forEach((signal, i) => {
    state = mastery.updateMasteryAfterAttempt(state, signal);
    add('mastery', 'updateMasteryChain', { step: i + 1, signal }, state);
  });
}
// estimateRetention：null 分支 + 时间梯度（时间用 ISO，Python 侧转 ms）
for (const [lastReviewedAt, stabilityDays, now] of [
  [null, null, '2026-11-10T08:00:00.000Z'],
  ['2026-11-09T08:00:00.000Z', null, '2026-11-10T08:00:00.000Z'],
  [null, 5, '2026-11-10T08:00:00.000Z'],
  ['2026-11-10T08:00:00.000Z', 3, '2026-11-10T08:00:00.000Z'],
  ['2026-11-09T20:00:00.000Z', 0.5, '2026-11-10T08:00:00.000Z'],
  ['2026-11-06T08:00:00.000Z', 3, '2026-11-10T08:00:00.000Z'],
  ['2026-11-11T08:00:00.000Z', 3, '2026-11-10T08:00:00.000Z'], // 未来时间 → elapsed<0 → 0
  ['2026-11-10T07:00:00.000Z', 100, '2026-11-10T08:00:00.000Z'],
]) {
  const input = { lastReviewedAt, stabilityDays, now };
  add('mastery', 'estimateRetention', input,
    mastery.estimateRetention(lastReviewedAt ? iso(lastReviewedAt) : null, stabilityDays, iso(now)));
}
// updateStabilityAfterReview
for (const [prev, quality] of [[null, 0], [null, 3], [null, 5], [0.4, 1], [1, 0], [1, 2], [1, 4], [10, 5], [7.3, 3]]) {
  add('mastery', 'updateStabilityAfterReview', { previousStabilityDays: prev, quality },
    mastery.updateStabilityAfterReview(prev, quality));
}
// deriveNodeMasteryStatus
for (const [masteryV, attempts] of [[0.5, 0], [0.7, 1], [0.699, 1], [0.45, 3], [0.449, 3], [0, 1], [1, 10]]) {
  add('mastery', 'deriveNodeMasteryStatus', { mastery: masteryV, attempts },
    mastery.deriveNodeMasteryStatus({ mastery: masteryV, attempts }));
}

// ---------- 2. plan（classifyAction / estimateMinutes / cooldownScore / composeDailyPlan） ----------
const baseCandidate = {
  knowledgePointId: 'kp-1', subject: 'DS', difficulty: 3, mastery: 0.5,
  recentAccuracy: 0.8, recentWrongCount: 0, forgetting: 0.1,
  retention: null, lastReviewedAt: null, score: 60,
  reasonCodes: [], prerequisites: [],
};
const cand = (over) => ({ ...baseCandidate, ...over });
for (const [tag, over] of [
  ['wrong>=2-a', { recentWrongCount: 2 }],
  ['wrong>=2-b', { recentWrongCount: 5, forgetting: 0.9, mastery: 0.1 }],
  ['review-at0.55', { recentWrongCount: 1, forgetting: 0.55 }],
  ['review-above', { recentWrongCount: 1, forgetting: 0.8, mastery: 0.5 }],
  ['learn-below', { forgetting: 0.1, mastery: 0.44 }],
  ['learn-low', { forgetting: 0.1, mastery: 0.2 }],
  ['practice-acc', { mastery: 0.5, recentAccuracy: 0.699, forgetting: 0.1 }],
  ['practice-acc-low', { mastery: 0.5, recentAccuracy: 0.5, forgetting: 0.1 }],
  ['practice-acc-at0.7', { mastery: 0.5, recentAccuracy: 0.7, forgetting: 0.1 }],
  ['mock-at45', { mastery: 0.75, recentAccuracy: 0.9, forgetting: 0.1 }],
  ['mock-days0', { mastery: 0.9, recentAccuracy: 0.95, forgetting: 0.0, daysToExam: 0 }],
  ['notMock-days46', { mastery: 0.9, recentAccuracy: 0.95, forgetting: 0.0, daysToExam: 46 }],
  ['notMock-mastery0.749', { mastery: 0.749, recentAccuracy: 0.9, forgetting: 0.0 }],
]) {
  const daysToExam = over.daysToExam ?? 45;
  add('plan', 'classifyAction', { candidate: cand(over), daysToExam },
    plan.classifyAction(cand(over), daysToExam));
}
// estimateMinutes：全 action × 难度 3/4
for (const action of ['LEARN', 'REVIEW', 'PRACTICE', 'WRONG_QUESTION', 'MOCK']) {
  for (const difficulty of [3, 4]) {
    add('plan', 'estimateMinutes', { action, difficulty }, plan.estimateMinutes(action, difficulty));
  }
}
// cooldownScore：冷却命中 / 超窗 / 缺 retention / 缺 lastReviewedAt
const NOW = '2026-11-10T08:00:00.000Z';
for (const [tag, over] of [
  ['cooldown-hit', { retention: 0.9, lastReviewedAt: '2026-11-10T06:00:00.000Z', recentWrongCount: 0 }],
  ['outside-36h', { retention: 0.9, lastReviewedAt: '2026-11-08T18:00:00.000Z', recentWrongCount: 0 }],
  ['no-retention', { retention: null, lastReviewedAt: '2026-11-10T06:00:00.000Z', recentWrongCount: 0 }],
  ['no-lastReviewed', { retention: 0.9, lastReviewedAt: null, recentWrongCount: 0 }],
  ['wrong-recent', { retention: 0.9, lastReviewedAt: '2026-11-10T06:00:00.000Z', recentWrongCount: 1 }],
]) {
  // cooldownScore 需要 Date 对象：调用侧转换，fixture 里保留 ISO 记录
  const candidateForCall = {
    ...cand(over),
    lastReviewedAt: over.lastReviewedAt ? iso(over.lastReviewedAt) : null,
  };
  add('plan', 'cooldownScore', { candidate: cand(over), now: NOW },
    plan.cooldownScore(candidateForCall, iso(NOW)));
}

// composeDailyPlan：固定候选集（8 个，两科目 + 前置依赖 + 冷却命中项）
const nowFixed = iso(NOW);
// composeDailyPlan 内部 cooldownScore 需要 Date：调用侧统一转换，fixture 保留 ISO
const withDates = (cands) => cands.map((c) => ({
  ...c,
  lastReviewedAt: c.lastReviewedAt ? iso(c.lastReviewedAt) : null,
}));
const mk = (id, subject, score, over = {}) => cand({
  knowledgePointId: id, subject, score,
  reasonCodes: over.reasonCodes ?? [], prerequisites: over.prerequisites ?? [],
  ...Object.fromEntries(Object.entries(over).filter(([k]) => !['reasonCodes', 'prerequisites'].includes(k))),
});
const CANDIDATES_A = [
  mk('n1', 'DS', 90, { mastery: 0.2, recentAccuracy: 0.4, forgetting: 0.1, difficulty: 4 }),
  mk('n2', 'DS', 80, { mastery: 0.4, recentWrongCount: 3, forgetting: 0.2, difficulty: 3 }),
  mk('n3', 'DS', 70, { mastery: 0.5, forgetting: 0.7, difficulty: 3, retention: 0.9, lastReviewedAt: '2026-11-10T06:00:00.000Z' }),
  mk('n4', 'CN', 65, { mastery: 0.5, recentAccuracy: 0.6, forgetting: 0.1, difficulty: 2 }),
  mk('n5', 'DS', 60, { mastery: 0.8, recentAccuracy: 0.9, forgetting: 0.1, difficulty: 3 }),
  mk('n6', 'CN', 50, { mastery: 0.6, forgetting: 0.4, difficulty: 5 }),
  mk('n7', 'DS', 40, { mastery: 0.3, recentAccuracy: 0.5, forgetting: 0.2, difficulty: 3 }),
  mk('n8', 'CN', 30, { mastery: 0.9, recentAccuracy: 0.95, forgetting: 0.1, difficulty: 3 }),
];
for (const availableMinutes of [30, 60, 120, 180]) {
  const input = { candidates: CANDIDATES_A, availableMinutes, daysToExam: 45, now: NOW };
  add('plan', 'composeDailyPlan', input,
    plan.composeDailyPlan({ candidates: withDates(CANDIDATES_A), availableMinutes, daysToExam: 45, now: nowFixed }));
}
// 前置依赖未满足 → 替换为前置节点（prereq 也在候选集内）
{
  const cands = [
    mk('child', 'DS', 90, { mastery: 0.2, recentAccuracy: 0.4, prerequisites: ['parent'], difficulty: 3 }),
    mk('parent', 'DS', 40, { mastery: 0.3, recentAccuracy: 0.5, difficulty: 3 }),
    mk('other', 'CN', 60, { mastery: 0.5, forgetting: 0.6, difficulty: 3 }),
  ];
  const input = { candidates: cands, availableMinutes: 120, daysToExam: 45, prerequisiteMastery: { parent: 0.3 }, now: NOW };
  add('plan', 'composeDailyPlan', input,
    plan.composeDailyPlan({ ...input, candidates: withDates(input.candidates), now: nowFixed }));
}
// 前置已满足 → 不替换
{
  const cands = [
    mk('child', 'DS', 90, { mastery: 0.2, recentAccuracy: 0.4, prerequisites: ['parent'], difficulty: 3 }),
    mk('other', 'CN', 60, { mastery: 0.5, forgetting: 0.6, difficulty: 3 }),
  ];
  const input = { candidates: cands, availableMinutes: 120, daysToExam: 45, prerequisiteMastery: { parent: 0.8 }, now: NOW };
  add('plan', 'composeDailyPlan', input,
    plan.composeDailyPlan({ ...input, candidates: withDates(input.candidates), now: nowFixed }));
}
// 科目配额：选中全是单科目且预算满 → 置换第二科目
{
  const cands = [
    mk('d1', 'DS', 90, { mastery: 0.4, recentAccuracy: 0.5, difficulty: 3 }),
    mk('d2', 'DS', 80, { mastery: 0.4, recentAccuracy: 0.5, difficulty: 3 }),
    mk('d3', 'DS', 70, { mastery: 0.4, recentAccuracy: 0.5, difficulty: 3 }),
    mk('c1', 'CN', 65, { mastery: 0.45, recentAccuracy: 0.5, difficulty: 2 }),
  ];
  const input = { candidates: cands, availableMinutes: 60, daysToExam: 45, now: NOW };
  add('plan', 'composeDailyPlan', input,
    plan.composeDailyPlan({ ...input, candidates: withDates(input.candidates), now: nowFixed }));
}
// LEARN 上限：daysToExam>150 且 LEARN 过多 → 用 REVIEW/PRACTICE 置换
{
  const cands = [
    mk('l1', 'DS', 90, { mastery: 0.2, recentAccuracy: 0.4, difficulty: 3 }),
    mk('l2', 'DS', 85, { mastery: 0.2, recentAccuracy: 0.4, difficulty: 3 }),
    mk('l3', 'CN', 80, { mastery: 0.2, recentAccuracy: 0.4, difficulty: 3 }),
    mk('r1', 'CN', 70, { mastery: 0.5, forgetting: 0.8, difficulty: 3 }),
    mk('p1', 'CN', 60, { mastery: 0.6, recentAccuracy: 0.6, forgetting: 0.1, difficulty: 3 }),
  ];
  const input = { candidates: cands, availableMinutes: 180, daysToExam: 200, now: NOW };
  add('plan', 'composeDailyPlan', input,
    plan.composeDailyPlan({ ...input, candidates: withDates(input.candidates), now: nowFixed }));
}

// ---------- 3. FSRS ----------
const W = fsrs.DEFAULT_FSRS_WEIGHTS;
add('fsrs', 'meta', { weights: W, decay: fsrs.FSRS_DECAY, factor: fsrs.FSRS_FACTOR },
  { weights: [...W], decay: fsrs.FSRS_DECAY, factor: fsrs.FSRS_FACTOR });
for (const [elapsedDays, stability] of [[0, 1], [1, 2], [3, 2], [0.5, 0.1], [10, 10000], [30, 0.05], [7, 3.7145]]) {
  add('fsrs', 'recallProbability', { elapsedDays, stability }, fsrs.recallProbability(elapsedDays, stability));
}
for (const stability of [0.1, 1, 2, 3.7145, 100, 10000]) {
  add('fsrs', 'nextInterval', { stability, targetRetention: 0.9 }, fsrs.nextInterval(stability));
}
add('fsrs', 'nextInterval', { stability: 5, targetRetention: 0.8 }, fsrs.nextInterval(5, 0.8));
for (const [difficulty, grade] of [[5, 1], [5, 2], [5, 3], [5, 4], [1, 1], [10, 4], [9.9996, 4]]) {
  add('fsrs', 'nextDifficulty', { difficulty, grade }, fsrs.nextDifficulty(difficulty, grade));
}
for (const grade of [1, 2, 3, 4]) {
  add('fsrs', 'initialStability', { grade }, fsrs.initialStability(grade));
  add('fsrs', 'initialDifficulty', { grade }, fsrs.initialDifficulty(grade));
}
for (const [{ stability, difficulty, elapsedDays, grade }, tag] of [
  [{ stability: 2, difficulty: 8, elapsedDays: 1, grade: 3 }, 'hard-correct'],
  [{ stability: 2, difficulty: 8, elapsedDays: 1, grade: 2 }, 'hard-penalty'],
  [{ stability: 2, difficulty: 1, elapsedDays: 1, grade: 4 }, 'easy-bonus'],
  [{ stability: 100, difficulty: 5, elapsedDays: 10, grade: 3 }, 'mature'],
  [{ stability: 0.1, difficulty: 10, elapsedDays: 0, grade: 2 }, 'floor'],
]) {
  add('fsrs', 'nextStabilityAfterRecall', { state: { stability, difficulty }, elapsedDays, grade, tag },
    fsrs.nextStabilityAfterRecall({ stability, difficulty }, elapsedDays, grade));
}
for (const [{ stability, difficulty, retrievability }, tag] of [
  [{ stability: 5, difficulty: 7, retrievability: 0.4 }, 'typical'],
  [{ stability: 2, difficulty: 1, retrievability: 0.9 }, 'easy-state'],
  [{ stability: 100, difficulty: 10, retrievability: 0.1 }, 'hard-state'],
]) {
  add('fsrs', 'nextStabilityAfterLapse', { state: { stability, difficulty }, retrievability, tag },
    fsrs.nextStabilityAfterLapse({ stability, difficulty }, retrievability));
}
// 统一步进（含在途测试的 D=8 难题场景）
for (const input of [
  { stability: 2, difficulty: 8, elapsedDays: 1, correct: true },
  { stability: 2, difficulty: 1, elapsedDays: 1, correct: true },
  { stability: 2, difficulty: 8, elapsedDays: 1, correct: false },
  { stability: 10, difficulty: 5, elapsedDays: 12, correct: false },
  { stability: 3.7145, difficulty: 5, elapsedDays: 2, correct: true },
]) {
  add('fsrs', 'nextStability', input, fsrs.nextStability(input));
}
for (const [stability, elapsedDays] of [[2, 1], [10, 7], [0.1, 30], [10000, 100]]) {
  add('fsrs', 'reviewPriority', { stability, elapsedDays }, fsrs.reviewPriority({ stability, elapsedDays }));
}

// ---------- 输出 ----------
const fixture = {
  meta: {
    generatedAt: new Date().toISOString(),
    source: 'packages/shared/dist (rebuilt from src @ working tree)',
    nodeVersion: process.version,
    description: 'M5 shadow comparison golden master: fixed inputs -> actual TS outputs',
  },
  counts: {
    mastery: cases.mastery.length,
    plan: cases.plan.length,
    fsrs: cases.fsrs.length,
    total: cases.mastery.length + cases.plan.length + cases.fsrs.length,
  },
  cases,
};
const outDir = join(root, 'backend-python', 'tests', 'fixtures');
mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, 'm5_golden.json');
writeFileSync(outPath, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
console.log(`fixture written: ${outPath}`);
console.log(`cases: ${JSON.stringify(fixture.counts)}`);
