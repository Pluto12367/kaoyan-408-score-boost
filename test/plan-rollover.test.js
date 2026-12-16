import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('today plan rolls over an expired or empty seven-day plan so week progress stays current', () => {
  const source = readFileSync('apps/api/src/study/study.service.ts', 'utf8');
  // Anchor from the method start to the response tail — no fixed byte window.
  const start = source.indexOf('async getTodayPlan');
  const end = source.indexOf('weeklyAdjustment: scheduledPlan', start);
  assert.ok(end > start, 'getTodayPlan must expose the weekly adjustment');
  const block = source.slice(start, end + 120);
  assert.match(block, /lastScheduledDate/);
  assert.match(block, /hasCurrentWindow/);
  assert.match(block, /!hasCurrentWindow/);
  // DA-12 adjustment: the old cache is never deleted before the transaction
  // commits; the rollover goes through the guarded repository entry instead.
  assert.doesNotMatch(block, /sevenDayPlansByUser\.delete\(userId\)/);
  assert.match(block, /await this\.rolloverSevenDayWindow\(/);
  assert.match(block, /if \(persisted\) scheduledPlan = persisted/);
  // DA-12 adjustment: the internal candidate build explicitly bypasses the old
  // cached window so stale week tasks cannot override the fresh algorithm result.
  assert.match(source, /buildSevenDayPlan\(userId, \{ bypassScheduledWindow: true \}\)/);
  assert.match(source, /rolloverSevenDayPlan\(userId, \{/);
  assert.match(source, /expectedPlanId: scheduledPlan\.id/);
  assert.match(source, /expectedTasks: structuredClone\(scheduledPlan\.tasks\)/);
  assert.match(source, /expectedReviewTaskIds: \[\.\.\.reviewTaskIds\]/);
  assert.match(source, /sevenDayPlansByUser\.set\(userId, committed\.plan\)/);
  // V8 #13: the rebuilt plan is augmented with carried-over open tasks
  // (CR-OA-03: confirmed review tasks are excluded before the oldest-first cap.)
  assert.match(block, /harvestCarryOverTasks\(\s*scheduledPlan\.tasks\.filter\(\(task\) => !confirmedReviewIds\.has\(task\.id\)\s*&& task\.mode !== '考后复盘' && !task\.id\.startsWith\('exam-review-'\)\),\s*today,?\s*\)/);
  // V9 Phase 2: weekly intensity + adjustment still apply to the fresh candidate
  assert.match(source, /applyCarryOver\(\s*applyWeeklyIntensity\(freshPlan, weeklyAdjustment \?\? \{ factor: 1, verdict: 'maintain' \}\),\s*carryOver,\s*today,?\s*\)/);
  assert.match(block, /weeklyAdjustment: scheduledPlan\.weeklyAdjustment \?\? null/);
  // DA-12 adjustment: onboarding now commits diagnostic + user fields + plan in
  // one transaction through the trusted write intent (no old 3-arg call).
  assert.match(source, /saveOnboarding\(userId, profile, initialPlan, \{/);
  assert.match(source, /writeDiagnostic: async \(tx\) =>/);
});
