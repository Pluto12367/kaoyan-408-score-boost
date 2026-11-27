import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// FSRS scheduler — review-scheduling scenario contract
// (nextStability → nextInterval), complementing the mathematical-invariant
// suite in v11-m4-fsrs-decay.test.js.
//
// Scenario semantics (developer-confirmed, 2026-09-13): "难度 0.8 的题" means
// a question whose NORMALIZED difficulty is 0.8 on a 0..1 scale, mapped into
// the FSRS difficulty domain [1, 10] as D = 0.8 × 10 = 8 (hard question).
//
// Honesty note (fsrs-scheduler.ts header contract): inside the FSRS module,
// D is a memory-model quantity derived from review history
// (initialDifficulty / nextDifficulty) — question-bank difficulty metadata is
// never an input to the scheduler. This test pins the scheduling chain for a
// memory state whose difficulty has reached D=8.
//
// Accepted window: after a CORRECT review, the next interval must land in
// [3, 5] days. With the module default target retention 0.9,
// nextInterval(S) = ceil(S) exactly ((81/19)·(0.9^−2 − 1) = 1), so the
// window is equivalent to the updated stability landing in (2, 5].
//
// Fixture premise: learning-phase card, stability 2 days, reviewed 1 day
// after the last review (at due time). elapsedDays = 0 would keep R at 1 and
// freeze stability — the due-review premise is part of the scenario.

const FSRS_URL = new URL('../packages/shared/src/score-center/fsrs-scheduler.ts', import.meta.url);

function loadModule(url) {
  const cache = new Map();
  const load = (resolved) => {
    if (cache.has(resolved.href)) return cache.get(resolved.href);
    const source = readFileSync(resolved, 'utf8');
    const output = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const module = { exports: {} };
    cache.set(resolved.href, module.exports);
    const localRequire = (requested) => {
      if (!requested.startsWith('.')) throw new Error(`bare specifier not allowed: ${requested}`);
      const resolvedDep = requested.endsWith('.ts') ? new URL(requested, resolved) : new URL(`${requested}.ts`, resolved);
      return load(resolvedDep);
    };
    new Function('require', 'module', 'exports', output)(localRequire, module, module.exports);
    return module.exports;
  };
  return load(url);
}

const NORMALIZED_DIFFICULTY = 0.8;
const FSRS_DIFFICULTY = NORMALIZED_DIFFICULTY * 10; // → 8, inside the [1, 10] domain

test('难度 0.8（FSRS D=8）的题答对后，下次复习间隔落在 3~5 天', async () => {
  const { nextStability, nextInterval, MIN_DIFFICULTY, MAX_DIFFICULTY } = await loadModule(FSRS_URL);
  assert.ok(
    FSRS_DIFFICULTY >= MIN_DIFFICULTY && FSRS_DIFFICULTY <= MAX_DIFFICULTY,
    'the 0.8 × 10 mapping must land inside the FSRS difficulty domain',
  );

  const before = { stability: 2, difficulty: FSRS_DIFFICULTY };
  const after = nextStability({ ...before, elapsedDays: 1, correct: true });
  assert.ok(after.stability > before.stability, 'a correct review must grow stability');
  assert.ok(
    after.difficulty >= MIN_DIFFICULTY && after.difficulty <= MAX_DIFFICULTY,
    'difficulty stays clamped in [1, 10]',
  );

  const interval = nextInterval(after.stability);
  assert.ok(Number.isInteger(interval) && interval >= 1, 'interval is a whole number of days >= 1');
  assert.ok(
    interval >= 3 && interval <= 5,
    `next review interval must fall in [3, 5] days, got ${interval}`,
  );
  // scheduler-chain consistency: at target retention 0.9 the interval is ceil(stability)
  assert.equal(interval, Math.max(1, Math.ceil(after.stability)));

  // measurement line (shadow ledger): the numbers this test pinned, in one place
  console.log(`[fsrs-hard-interval] D=${after.difficulty} S'=${after.stability.toFixed(5)} interval=${interval}`);
});

test('对照：首次答对（初学）同样落在 3~5 天——难度不参与初始稳定度', async () => {
  const { initialStability, nextInterval } = await loadModule(FSRS_URL);
  const stability = initialStability(3); // w2 = 3.7145 (first-time correct grade)
  const interval = nextInterval(stability);
  assert.ok(
    interval >= 3 && interval <= 5,
    `first-correct interval must fall in [3, 5] days, got ${interval}`,
  );
  assert.equal(interval, Math.ceil(stability));

  console.log(`[fsrs-first-correct] S=${stability} interval=${interval}`);
});

test('难度阻尼：同为答对，D=8 的稳定度增长必须小于 D=1（难题间隔涨得慢）', async () => {
  const { nextStability } = await loadModule(FSRS_URL);
  const hard = nextStability({ stability: 2, difficulty: FSRS_DIFFICULTY, elapsedDays: 1, correct: true });
  const easy = nextStability({ stability: 2, difficulty: 1, elapsedDays: 1, correct: true });
  assert.ok(
    hard.stability < easy.stability,
    `D=8 growth (${hard.stability}) must be damped versus D=1 (${easy.stability})`,
  );
});
