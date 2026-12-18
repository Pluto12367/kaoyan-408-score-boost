// LEARNING-LOOP-001 批次 B1-a —「今天做什么」重新接线 + 题单契约补完。
// 设计 docs/learning-loop-redesign-2026-12-17.md §2.1 B1-a（Owner 批准 A2：扩边界补完契约）。
//
// 背景（一手核实）：`04b810c9` 移除了 TodayActionsPanel 的唯一渲染点
// （42be17dc 时位于 StudentSections.tsx:330），使 GET /coach/today-actions
// 四源合并动作在 UI 不可达。同时发现该面板自诞生起就存在缺陷：
// practice_set 动作以空数组启动 freePracticeContext（TodayActionsPanel.tsx:59），
// 而 App.tsx:535 用它过滤题目 → 点击「开始」得到 0 题。
// 根因是 TodayActionLaunch 契约不带题目 ID。
//
// 钉死：
//   1. buildTrainingPrescription 在提供 availableIds 时按 anchor 组合难度桶并切到
//      questionCount；variant/review/retest 恒为空数组；未提供时全部为空（向后兼容）。
//   2. buildTodayActions 把 step.questionIds 透传到 launch.questionIds。
//   3. 面板不再使用失效段名 'wrong'（合法值为 'wrong-book'）。
//   4. 面板按钮不得占用 primary-action 类（首页只允许一个填充主按钮，A4 决策）。
//   5. 题单为空时按钮禁用并给出诚实提示，不得静默启动空练习。
//   6. 面板重新被首页引用，且以原生 <details> 依据层形式挂在主行动卡内，
//      主行动 CTA 必须位于 details 之外（GOV.UK / Windows UX 渐进披露模式）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

async function loadModule(path) {
  const moduleSource = await source(path);
  const stripped = moduleSource.replace(/from '([^']*)'/g, (match, specifier) => {
    if (specifier.endsWith('.js') || specifier.startsWith('.')) return match;
    return "from './__stub__'";
  });
  const compiled = ts.transpileModule(stripped, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const runnable = compiled.replace(/import \{[^}]*\} from '\.\/__stub__';/g, '');
  return import(`data:text/javascript;base64,${Buffer.from(runnable).toString('base64')}`);
}

const finding = {
  subject: '数据结构',
  nodeId: 'DS-C02-S04-P05',
  questionSubtype: 'unknown',
  questionSubtypeLabel: '未知题型',
  reasonCode: 'concept_confusion',
  reasonLabel: '概念混淆',
  count: 2,
  recentCount: 2,
  trend: 'up',
  repeated: true,
  observedLostScore: 8,
  proxyLostScore: 0,
  confidence: 'high',
};

const IDS = {
  basic: ['b1', 'b2', 'b3', 'b4', 'b5'],
  medium: ['m1', 'm2', 'm3', 'm4'],
  hard: ['h1', 'h2', 'h3'],
  sameSubtype: ['s1', 's2', 's3', 's4', 's5', 's6'],
};

const buildPrescription = (mod, overrides = {}) => mod.buildTrainingPrescription({
  now: '2026-12-17T00:00:00.000Z',
  windowDays: 14,
  finding,
  masteryState: { mastery: 0.9, recentAccuracy: 0.8, retention: null, attempts: 10 },
  available: { basic: 5, medium: 4, hard: 3, sameSubtype: 6 },
  variantAvailable: true,
  reviewIntervalDays: [1, 3, 7, 14],
  ...overrides,
});

const step = (ladder, stage) => ladder.find((entry) => entry.stage === stage);

// ---------------------------------------------------------------- 1. 处方题单

test('处方 basic 步按 MEDIUM anchor 组合 medium+hard 桶并切到 questionCount', async () => {
  const mod = await loadModule('packages/shared/src/score-center/training-prescription.ts');
  const result = buildPrescription(mod, { availableIds: IDS });

  // anchor=MEDIUM（mastery 0.9 ≥0.8 且 recentAccuracy 0.8 ≥0.75）
  // baseTarget = 3 + severe(1) + verySevere(1) = 5；basePool = medium(4)+hard(3) = 7
  const basic = step(result.ladder, 'basic');
  assert.equal(basic.difficulty, 'MEDIUM');
  assert.equal(basic.questionCount, 5);
  assert.deepEqual([...basic.questionIds], ['m1', 'm2', 'm3', 'm4', 'h1']);
});

test('处方 basic 步在 BASIC anchor 下组合 basic+medium 桶', async () => {
  const mod = await loadModule('packages/shared/src/score-center/training-prescription.ts');
  const result = buildPrescription(mod, {
    availableIds: IDS,
    masteryState: { mastery: 0.3, recentAccuracy: 0.3, retention: null, attempts: 4 },
  });
  const basic = step(result.ladder, 'basic');
  assert.equal(basic.difficulty, 'BASIC');
  assert.equal(basic.questionCount, 5);
  assert.deepEqual([...basic.questionIds], ['b1', 'b2', 'b3', 'b4', 'b5']);
});

test('处方 same_type 步使用 sameSubtype 桶并切到 questionCount', async () => {
  const mod = await loadModule('packages/shared/src/score-center/training-prescription.ts');
  const result = buildPrescription(mod, { availableIds: IDS });
  const same = step(result.ladder, 'same_type');
  assert.equal(same.questionCount, 3);
  assert.deepEqual([...same.questionIds], ['s1', 's2', 's3']);
});

test('variant / review / retest 步恒为空题单（变式由 AI 生成，复习与复测无显式题单）', async () => {
  const mod = await loadModule('packages/shared/src/score-center/training-prescription.ts');
  const result = buildPrescription(mod, { availableIds: IDS });
  for (const stage of ['variant', 'review', 'retest']) {
    assert.deepEqual([...step(result.ladder, stage).questionIds], [], `${stage} 应为空题单`);
  }
});

test('未提供 availableIds 时全部步题单为空数组（向后兼容，不伪造 ID）', async () => {
  const mod = await loadModule('packages/shared/src/score-center/training-prescription.ts');
  const result = buildPrescription(mod);
  for (const entry of result.ladder) {
    assert.ok(Array.isArray(entry.questionIds), `${entry.stage} 必须有 questionIds 数组`);
    assert.equal(entry.questionIds.length, 0);
  }
});

test('题单长度永不超过 questionCount（不得给出多于承诺的题）', async () => {
  const mod = await loadModule('packages/shared/src/score-center/training-prescription.ts');
  const result = buildPrescription(mod, {
    availableIds: IDS,
    masteryState: null,
    finding: { ...finding, repeated: false, count: 1, observedLostScore: 0 },
  });
  for (const entry of result.ladder) {
    assert.ok(entry.questionIds.length <= entry.questionCount,
      `${entry.stage}: ${entry.questionIds.length} 题单 > questionCount ${entry.questionCount}`);
  }
});

// ------------------------------------------------------------ 2. today-actions

test('buildTodayActions 把处方步题单透传到 launch.questionIds', async () => {
  const mod = await loadModule('packages/shared/src/score-center/today-actions.ts');
  const result = mod.buildTodayActions({
    limit: 3,
    prescription: {
      dataStatus: 'OK',
      target: { nodeId: finding.nodeId, questionSubtype: 'unknown', reasonLabel: '概念混淆' },
      ladder: [{
        order: 1, stage: 'basic', label: '基础训练', status: 'READY',
        questionCount: 3, reason: null, questionIds: ['b1', 'b2', 'b3'],
      }],
      reason: 'near-14d',
    },
    dueReviews: { count: 0, questions: [] },
    memoryCards: { dueCount: null },
    wrongSummary: { pendingCount: 0, newestAt: null },
    finding: null,
  });

  const action = result.actions.find((entry) => entry.kind === 'prescription_step');
  assert.ok(action, '处方 READY 步必须产出动作');
  assert.equal(action.launch.type, 'practice_set');
  assert.deepEqual([...action.launch.questionIds], ['b1', 'b2', 'b3']);
});

test('无处方步题单时 launch.questionIds 为空数组而非 undefined（消费方可判定禁用）', async () => {
  const mod = await loadModule('packages/shared/src/score-center/today-actions.ts');
  const result = mod.buildTodayActions({
    limit: 3,
    prescription: {
      dataStatus: 'OK',
      target: { nodeId: finding.nodeId, questionSubtype: 'unknown', reasonLabel: '概念混淆' },
      ladder: [{ order: 1, stage: 'basic', label: '基础训练', status: 'READY', questionCount: 3, reason: null }],
      reason: 'near-14d',
    },
    dueReviews: { count: 0, questions: [] },
    memoryCards: { dueCount: null },
    wrongSummary: { pendingCount: 0, newestAt: null },
    finding: null,
  });
  const action = result.actions.find((entry) => entry.kind === 'prescription_step');
  assert.deepEqual([...action.launch.questionIds], []);
});

// ------------------------------------------------------ 3-5. 面板源码契约

const PANEL = 'apps/web/src/features/student/TodayActionsPanel.tsx';

test('面板不再使用失效段名 wrong（合法 RoleSection 为 wrong-book）', async () => {
  const code = await source(PANEL);
  assert.ok(!code.includes("'wrong'"), '面板仍使用已失效的 section 名 "wrong"');
  assert.ok(code.includes("'wrong-book'"), '错题动作必须导航到 wrong-book');
});

test('面板按钮不占用 primary-action 类（首页只允许一个填充主按钮）', async () => {
  const code = await source(PANEL);
  assert.ok(!code.includes("'primary-action'"), '面板仍渲染 primary-action 按钮，违反 A4 决策');
  assert.ok(!/"primary-action/.test(code), '面板 className 不得含 primary-action');
  assert.ok(code.includes('secondary-action'), '面板按钮应降级为 secondary-action');
});

test('题单为空时 practice_set 按钮禁用并给出诚实提示，不静默启动空练习', async () => {
  const code = await source(PANEL);
  assert.ok(/disabled/.test(code), 'practice_set 空题单必须禁用按钮');
  assert.ok(!/onStartPracticeFromNode\([^)]*\[\s*\]/.test(code),
    '面板不得再以空数组启动 freePracticeContext（App.tsx:535 会过滤出 0 题）');
  assert.ok(code.includes('launch.questionIds'), '面板必须消费 launch.questionIds');
});

// ------------------------------------------------- 6. 首页重新接线 + 渐进披露

test('TodayActionsPanel 重新被首页链路引用（不再是孤儿代码）', async () => {
  const home = await source('apps/web/src/features/student/home/StudentHome.tsx');
  const cards = await source('apps/web/src/features/guidance/GuidanceCards.tsx');
  const wired = home.includes('TodayActionsPanel') || cards.includes('evidenceSlot');
  assert.ok(wired, '首页链路必须重新引用 TodayActionsPanel 或提供 evidenceSlot 承载它');
  assert.ok(home.includes('TodayActionsPanel'), 'StudentHome 必须挂载 TodayActionsPanel');
});

test('依据层用原生 details，且主行动 CTA 位于 details 之外', async () => {
  const cards = await source('apps/web/src/features/guidance/GuidanceCards.tsx');
  assert.ok(cards.includes('evidenceSlot'), 'PrimaryLearningActionCard 需提供 evidenceSlot');

  const start = cards.indexOf('primary-action gd-start');
  const slot = cards.indexOf('{evidenceSlot}');
  assert.ok(start > -1 && slot > -1, 'CTA 与 evidenceSlot 渲染点都必须存在');
  assert.ok(start < slot, '主行动 CTA 必须渲染在依据层之前（渐进披露不得抢占 CTA 层级）');

  const testidCount = cards.split('data-testid="primary-learning-action"').length - 1;
  assert.equal(testidCount, 1, 'primary-learning-action testid 必须唯一，否则 B7 primaryCount 断言失败');
});

test('首页在静态演示模式下不挂载依据层（无 API 可取数）', async () => {
  const home = await source('apps/web/src/features/student/home/StudentHome.tsx');
  // 测量渲染点而不是 lazy import 声明处。
  const panelIndex = home.indexOf('<TodayActionsPanel');
  assert.ok(panelIndex > -1, 'StudentHome 必须渲染 TodayActionsPanel');
  const region = home.slice(Math.max(0, panelIndex - 500), panelIndex + 200);
  assert.ok(/isStaticDemoMode|isMockAllowed/.test(region),
    '依据层必须受静态演示模式门禁保护');
});
