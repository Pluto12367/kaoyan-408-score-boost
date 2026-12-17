// LEARNING-LOOP-001 批次 B2-c — 学习就绪状态机（有序决策表）。
// 设计 docs/learning-loop-redesign-2026-12-17.md §2.2 B2-c。
//
// 钉死：
//   1. 八个分支各一条正例。
//   2. 优先级冲突（相邻分支同时成立时的确定性结果）。
//   3. NO_BASELINE 只认**客观判题**作答数——自评/AI 辅助自评不得把学生推出该状态。
//   4. STUCK 滞回：进入阈值 ≠ 退出阈值，状态不在渲染间抖动。
//   5. 纯函数：同一输入必得同一输出；examDate 为 null 时不得伪造天数。
//   6. ALL_DONE 诚实收工，不编造新任务。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

async function loadModule(path) {
  const moduleSource = await source(path);
  const compiled = ts.transpileModule(moduleSource, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}

const MODULE = 'packages/shared/src/guidance/study-readiness.ts';
const NOW = '2026-12-17T09:00:00.000Z';

/** 一个"正常学习中"的学生：有基线、有计划、无到期、无处方、不临近考试。 */
const base = {
  now: NOW,
  objectiveAttemptCount: 40,
  onboardingOutstanding: false,
  pendingTasks: 3,
  completedTasks: 1,
  reviewDueCount: 0,
  prescriptionReadySteps: 0,
  examDate: '2027-12-25',
  stuck: null,
};

// ------------------------------------------------------------ 1. 八个分支

test('NO_BASELINE：入学诊断未完成', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({ ...base, onboardingOutstanding: true });
  assert.equal(result.state, 'NO_BASELINE');
  assert.ok(result.evidenceRefs.includes('onboardingOutstanding'));
});

test('NO_BASELINE：客观作答不足阈值，且明确声明不会给出薄弱结论', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({ ...base, objectiveAttemptCount: 4, pendingTasks: 0, completedTasks: 0 });
  assert.equal(result.state, 'NO_BASELINE');
  assert.match(result.reason, /4 条/);
  assert.match(result.reason, /不足 10 条/);
  assert.match(result.reason, /不会告诉你哪里薄弱/, '必须显式承认现在无法判断薄弱');
});

test('NO_PLAN_TODAY：有基线但今天没有计划', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({ ...base, pendingTasks: 0, completedTasks: 0 });
  assert.equal(result.state, 'NO_PLAN_TODAY');
});

test('REVIEW_DUE：到期复习优先于学新内容', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({ ...base, reviewDueCount: 5 });
  assert.equal(result.state, 'REVIEW_DUE');
  assert.match(result.reason, /5 题/);
});

test('NEAR_EXAM：临近考试切到整卷模拟', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({ ...base, examDate: '2027-01-05', reviewDueCount: 0 });
  assert.equal(result.state, 'NEAR_EXAM');
  assert.match(result.reason, /距考试还有 19 天/);
});

test('PRESCRIPTION：有可执行处方阶梯步', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({ ...base, prescriptionReadySteps: 2 });
  assert.equal(result.state, 'PRESCRIPTION');
});

test('HAS_TASK：兜底为待办任务', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState(base);
  assert.equal(result.state, 'HAS_TASK');
});

test('PRESCRIPTION 不得顶掉 ALL_DONE：任务做完后即使有处方步也诚实收工', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({
    ...base,
    pendingTasks: 0,
    completedTasks: 3,
    prescriptionReadySteps: 4,
  });
  assert.equal(result.state, 'ALL_DONE', 'PRESCRIPTION 只在仍有待办时解释来源，不用于催促加练');
});

test('ALL_DONE：诚实收工，不编造新任务', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({ ...base, pendingTasks: 0, completedTasks: 4 });
  assert.equal(result.state, 'ALL_DONE');
  assert.match(result.reason, /今天够了/);
  assert.ok(!/再做|继续练|加练/.test(result.reason), 'ALL_DONE 不得催促学生继续');
});

test('STUCK：连续答错达阈值', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({ ...base, stuck: { consecutiveWrong: 2, idleSeconds: 10 } });
  assert.equal(result.state, 'STUCK');
  assert.match(result.reason, /先看讲解/);
});

// ---------------------------------------------------- 2. 优先级冲突（确定性）

test('冲突：STUCK 压过 REVIEW_DUE（当前正卡住时其它建议都是噪音）', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({
    ...base,
    reviewDueCount: 8,
    stuck: { consecutiveWrong: 3, idleSeconds: 5 },
  });
  assert.equal(result.state, 'STUCK');
});

test('冲突：NO_BASELINE 压过 REVIEW_DUE 与 PRESCRIPTION', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({
    ...base,
    objectiveAttemptCount: 2,
    reviewDueCount: 8,
    prescriptionReadySteps: 3,
  });
  assert.equal(result.state, 'NO_BASELINE');
});

test('冲突：REVIEW_DUE 压过 NEAR_EXAM（到期有 deadline 语义）', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({
    ...base,
    examDate: '2027-01-05',
    reviewDueCount: 3,
  });
  assert.equal(result.state, 'REVIEW_DUE');
});

test('冲突：NEAR_EXAM 压过 PRESCRIPTION（阶段切换优先于补弱）', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({
    ...base,
    examDate: '2027-01-05',
    prescriptionReadySteps: 2,
  });
  assert.equal(result.state, 'NEAR_EXAM');
});

// ---------------------------------------- 3. 客观分母（P0-04 语义，不得放宽）

test('NO_BASELINE 只认客观判题作答数：输入契约不得含自评类计数字段', async () => {
  const code = await source(MODULE);
  assert.ok(code.includes('objectiveAttemptCount'), '必须使用客观作答计数字段');
  assert.match(code, /客观判题/, '必须在文档中声明客观口径');

  // 检查的是**输入契约**，不是全文——文档注释里说明"自评不计入"是必要说明。
  const start = code.indexOf('export interface StudyReadinessInput');
  assert.ok(start > -1, 'StudyReadinessInput 必须存在');
  const end = code.indexOf('}', start);
  const body = code.slice(start, end);
  assert.ok(!/selfAssessed|selfAssess|aiAssisted|selfScore/.test(body),
    '自评与 AI 辅助自评不构成能力证据，不得作为该模块输入字段');
  assert.ok(body.includes('objectiveAttemptCount'), '输入契约必须显式声明客观口径字段');
});

test('客观计数为 null（未知）时不得触发计数型 NO_BASELINE，也不得折算成 0', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({ ...base, objectiveAttemptCount: null });
  assert.equal(result.state, 'HAS_TASK', '未知不得被当作"不足基线"');
  assert.ok(!/只有 0 条|不足/.test(result.reason), '未知不得被表述为 0 条');
});

test('处方步数未知（null）时 PRESCRIPTION 分支不触发，不得伪造 0 步', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({ ...base, prescriptionReadySteps: null });
  assert.equal(result.state, 'HAS_TASK');
});

test('入学诊断未完成时，即使客观计数为 null 也必须 NO_BASELINE', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({
    ...base,
    objectiveAttemptCount: null,
    onboardingOutstanding: true,
  });
  assert.equal(result.state, 'NO_BASELINE');
});

// ------------------------------------------------------- 4. STUCK 滞回

test('STUCK 滞回：已进入后，未彻底清零不得离开', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  // 仍有一次连续答错、且未空闲：进入阈值不满足，但上一状态是 STUCK 且未 cleared。
  const result = resolveStudyReadinessState({
    ...base,
    previousState: 'STUCK',
    stuck: { consecutiveWrong: 1, idleSeconds: 5 },
  });
  assert.equal(result.state, 'STUCK', '未清零前不得抖动离开 STUCK');
});

test('STUCK 滞回：答对且不再空闲后离开', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({
    ...base,
    previousState: 'STUCK',
    stuck: { consecutiveWrong: 0, idleSeconds: 5 },
  });
  assert.equal(result.state, 'HAS_TASK');
});

test('STUCK 滞回：离开后不得因 previousState 残留而误判', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({
    ...base,
    previousState: 'STUCK',
    stuck: null,
  });
  assert.equal(result.state, 'HAS_TASK');
});

// ------------------------------------------------------- 5. 纯函数与缺证

test('纯函数：同一输入重复调用结果完全一致', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const a = resolveStudyReadinessState(base);
  const b = resolveStudyReadinessState(base);
  assert.deepEqual(a, b);
});

test('examDate 为 null 时不得伪造天数，NEAR_EXAM 不触发', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const result = resolveStudyReadinessState({ ...base, examDate: null });
  assert.equal(result.state, 'HAS_TASK');
  assert.ok(!/距考试/.test(result.reason), '未知考试日期不得折算成任何天数');
});

test('examDate 非法或已过期时不得抛错，也不得伪造天数', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const invalid = resolveStudyReadinessState({ ...base, examDate: '不是日期' });
  assert.equal(invalid.state, 'HAS_TASK');
  const past = resolveStudyReadinessState({ ...base, examDate: '2020-01-01' });
  assert.equal(past.state, 'HAS_TASK', '已过去的考试日期不得触发冲刺建议');
});

test('每个分支都携带非空 reason 与 evidenceRefs（可追溯、可展开依据）', async () => {
  const { resolveStudyReadinessState } = await loadModule(MODULE);
  const cases = [
    { ...base, onboardingOutstanding: true },
    { ...base, objectiveAttemptCount: 0, pendingTasks: 0, completedTasks: 0 },
    { ...base, pendingTasks: 0, completedTasks: 0 },
    { ...base, reviewDueCount: 2 },
    { ...base, examDate: '2027-01-05' },
    { ...base, prescriptionReadySteps: 1 },
    base,
    { ...base, pendingTasks: 0, completedTasks: 3 },
    { ...base, stuck: { consecutiveWrong: 2, idleSeconds: 0 } },
  ];
  for (const input of cases) {
    const result = resolveStudyReadinessState(input);
    assert.ok(result.reason.length > 0, `${result.state} 必须有 reason`);
    assert.ok(result.evidenceRefs.length > 0, `${result.state} 必须有 evidenceRefs`);
  }
});

// --------------------------------------------------- 6. 导出与契约接入

test('模块从 shared guidance 索引导出', async () => {
  const index = await source('packages/shared/src/guidance/index.ts');
  assert.ok(index.includes("./study-readiness"), 'study-readiness 必须被索引导出');
});

// ------------------------------------------- 7. 契约接入（today-mission）

const MISSION_INPUT = {
  asOf: NOW,
  dateKey: '2026-12-17',
  tasks: [],
  reviewDue: 0,
  verification: { probeDue: false, probeUnavailable: false, assessments: 0 },
};

test('契约携带 readiness 判定，且 what 为 null 时仍有正面指引', async () => {
  const { buildTodayMissionContract } = await import('../packages/shared/dist/index.js');
  const contract = buildTodayMissionContract({
    ...MISSION_INPUT,
    readiness: {
      objectiveAttemptCount: null,
      onboardingOutstanding: true,
      pendingTasks: 0,
      completedTasks: 0,
      reviewDueCount: 0,
      prescriptionReadySteps: null,
      examDate: null,
      stuck: null,
    },
  });
  assert.equal(contract.what, null);
  assert.ok(contract.readiness, '契约必须携带 readiness');
  assert.equal(contract.readiness.state, 'NO_BASELINE');
  assert.ok(contract.readiness.reason.length > 0, '空白主行动位必须被正面指引取代');
  assert.ok(contract.readiness.evidenceRefs.length > 0);
});

test('向后兼容：未提供 readiness 事实时契约字段为 null，旧消费方不受影响', async () => {
  const { buildTodayMissionContract } = await import('../packages/shared/dist/index.js');
  const contract = buildTodayMissionContract(MISSION_INPUT);
  assert.equal(contract.readiness, null);
});

test('asOf 即状态机的 now：判定与任务契约共用同一时刻，不会错位', async () => {
  const { buildTodayMissionContract } = await import('../packages/shared/dist/index.js');
  const contract = buildTodayMissionContract({
    ...MISSION_INPUT,
    asOf: '2027-01-01T00:00:00.000Z',
    readiness: {
      objectiveAttemptCount: 50,
      onboardingOutstanding: false,
      pendingTasks: 2,
      completedTasks: 0,
      reviewDueCount: 0,
      prescriptionReadySteps: 0,
      // 距 asOf 10 天 → 应判定 NEAR_EXAM（默认阈值 30 天）
      examDate: '2027-01-11',
      stuck: null,
    },
  });
  assert.equal(contract.readiness.state, 'NEAR_EXAM');
  assert.match(contract.readiness.reason, /距考试还有 10 天/);
});

// ------------------------------------------- 8. 消费方接线（前端源码契约）

test('主行动卡在无任务时渲染 readiness 原因与状态标签', async () => {
  const code = await source('apps/web/src/features/guidance/GuidanceCards.tsx');
  assert.ok(code.includes('contract.readiness'), '主行动卡必须消费 readiness');
  assert.ok(code.includes('READINESS_STATE_LABEL'), '必须有状态中文标签');
  assert.ok(/readiness-state-/.test(code), '状态必须可被测试定位（data-testid）');
  // 八个状态都要有标签，缺一个就会渲染 undefined。
  for (const state of ['STUCK', 'NO_BASELINE', 'NO_PLAN_TODAY', 'REVIEW_DUE',
    'NEAR_EXAM', 'PRESCRIPTION', 'HAS_TASK', 'ALL_DONE']) {
    assert.ok(code.includes(`${state}:`), `缺少 ${state} 的中文标签`);
  }
});

test('首页不得用含自评的 practice.totalCount 充当客观基线计数', async () => {
  const code = await source('apps/web/src/features/student/home/StudentHome.tsx');
  const start = code.indexOf('const readiness = useMemo');
  assert.ok(start > -1, 'StudentHome 必须提供 readiness 事实');
  const body = code.slice(start, start + 1400);
  // B2-c 接线后：客观计数与考试日期来自 `/coach/study-readiness`，缺失时为 null。
  assert.ok(/objectiveAttemptCount:\s*readinessFacts\?\.objectiveAttemptCount\s*\?\?\s*null/.test(body),
    '客观计数必须来自就绪事实端点，缺失时为 null');
  assert.ok(!/practice\.totalCount/.test(body), 'readiness 事实不得引用未过滤的 totalCount');
  assert.ok(/prescriptionReadySteps:\s*null/.test(body),
    '处方步数仍为未知 —— 不得伪造 0');
});
