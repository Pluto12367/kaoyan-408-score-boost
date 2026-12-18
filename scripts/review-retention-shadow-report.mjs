/**
 * LEARNING-LOOP-001 B2-d-2 — 遗忘信号证据报告（只读）。
 *
 * 目的：`score-center/service.ts:199` 的 `const retention = 1;` 让"复习过一次"
 * 永久等于"再也不会忘"。是否替换成 `estimateRetention` 实算，取决于**真实复习
 * 保留率**——而这份观测早已存在（`buildReviewShadow`），只是没有任何消费方看过它。
 *
 * 本脚本把那个只读投影暴露成一条命令，**不新建投影**（RULE-09）：
 * 查询形状与 `apps/api/src/study/review-shadow.service.ts` 逐字段一致，
 * 判定逻辑完全复用 shared 的 `buildReviewShadow`。
 *
 * 只读：不写库、不改 Schema、不改调度、不调模型。
 *
 * 前置：`npm run build:shared`（本脚本从 `packages/shared/dist` 读取判定逻辑）。
 *
 * 用法：
 *   npm run build:shared && node scripts/review-retention-shadow-report.mjs
 *   DATABASE_URL=postgresql://... node scripts/review-retention-shadow-report.mjs
 */

import { PrismaClient } from '@prisma/client';
import { buildReviewShadow } from '../packages/shared/dist/index.js';

const databaseUrl = process.env.DATABASE_URL
  ?? 'postgresql://postgres:postgres@127.0.0.1:55432/kaoyan408_test?schema=public';

const MAX_ATTEMPTS = 500;
const MAX_PRACTICES = 2000;
const OBSERVATION_HORIZON_DAYS = 17;

const host = (() => {
  try {
    return new URL(databaseUrl).host;
  } catch {
    return '(unparseable DATABASE_URL)';
  }
})();

async function main() {
  console.log('遗忘信号证据报告（只读）');
  console.log(`数据源: ${host}`);
  console.log('');

  const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    const since = new Date(Date.now() - (OBSERVATION_HORIZON_DAYS + 30) * 86_400_000);

    const attempts = await prisma.reviewAttempt.findMany({
      where: { reviewedAt: { gte: since } },
      orderBy: { reviewedAt: 'desc' },
      take: MAX_ATTEMPTS,
      select: {
        reviewedAt: true,
        redoCorrect: true,
        nextIntervalDays: true,
        schedule: { select: { userId: true, questionId: true } },
      },
    });

    const questionIds = [...new Set(attempts.map((row) => row.schedule.questionId))];
    const practices = questionIds.length === 0
      ? []
      : await prisma.practiceRecord.findMany({
        where: { questionId: { in: questionIds }, submittedAt: { gte: since } },
        orderBy: { submittedAt: 'desc' },
        take: MAX_PRACTICES,
        select: { userId: true, questionId: true, submittedAt: true, correct: true },
      });

    const shadow = buildReviewShadow(
      attempts.map((row) => ({
        userId: row.schedule.userId,
        questionId: row.schedule.questionId,
        reviewedAt: row.reviewedAt.toISOString(),
        redoCorrect: row.redoCorrect,
        nextIntervalDays: row.nextIntervalDays,
      })),
      practices.map((row) => ({
        userId: row.userId,
        questionId: row.questionId,
        practicedAt: row.submittedAt.toISOString(),
        correct: row.correct,
      })),
    );

    // ---------- OBSERVED：直接计数 ----------
    console.log('OBSERVED（直接计数）');
    console.log(`  ReviewAttempt（近 ${OBSERVATION_HORIZON_DAYS + 30} 天）: ${attempts.length}`);
    console.log(`  关联 PracticeRecord:                  ${practices.length}`);
    console.log(`  shadow.totalAttempts:                 ${shadow.totalAttempts}`);
    console.log(`  shadow.attemptsWithFollowUp:          ${shadow.attemptsWithFollowUp}`);
    console.log('');

    // ---------- DERIVED：保留率窗口 ----------
    console.log('DERIVED（由 buildReviewShadow 推导，保留率为 0–100 百分比）');
    console.log(`  postReviewAccuracy: ${fmtPct(shadow.postReviewAccuracy)}`);
    console.log('  windows（复习后 N 天的保留率）:');
    for (const row of shadow.windows) {
      console.log(
        `    ${row.window.padEnd(14)} ${range(row)}`
        + ` eligible=${String(row.eligibleAttempts).padEnd(4)}`
        + ` correct=${String(row.correctFollowUps).padEnd(4)}`
        + ` retention=${fmtPct(row.retentionRate)}`,
      );
    }
    console.log('  intervalBuckets（按复习间隔分桶）:');
    for (const row of shadow.intervalBuckets) {
      console.log(
        `    ${row.window.padEnd(14)} ${range(row)}`
        + ` eligible=${String(row.eligibleAttempts).padEnd(4)}`
        + ` retention=${fmtPct(row.retentionRate)}`,
      );
    }
    console.log(`  confidence: ${shadow.confidence}`);
    console.log('');

    // ---------- 判定 ----------
    console.log('结论');
    if (shadow.confidence === 'insufficient_data') {
      console.log('  ✗ 样本不足 —— **不得**据此替换 retention = 1。');
      console.log('    替换的条件是先有足够的真实复习观测；在没有观测前替换，只是把一个');
      console.log('    错误常数换成另一个未标定的估计（RULE-05：PROXY 不得冒充 OBSERVED）。');
    } else {
      console.log('  ✓ 样本充足，保留率可读。可用它判断"复习后是否真的会记住"：');
      const r7 = shadow.windows.find((row) => row.window === 'retention_7d');
      const r14 = shadow.windows.find((row) => row.window === 'retention_14d');
      console.log(`    retention_7d  = ${fmtPct(r7?.retentionRate)}   retention_14d = ${fmtPct(r14?.retentionRate)}`);
      console.log('    若两者显著低于 1，则 retention = 1 的硬编码确实在系统性高估保留率。');
      console.log('    注意：替换会改变推荐权重与复习排程 —— 属 Owner Gate（RULE-14）。');
    }
    console.log('');
    console.log('边界（必读）');
    console.log('  • 本报告只读：未写库、未改调度、未改 Schema。');
    console.log('  • 若数据源是测试库/夹具，其观测**不代表真实学习者**，不能据此做产品决策。');
    console.log('  • retention 是 PROXY 估计，不是"会不会忘"的观测事实。');
  } finally {
    await prisma.$disconnect();
  }
}

/** buildReviewShadow 输出的是 0–100 的整数百分比；null = 该窗口没有证据（不是 0%）。 */
function fmtPct(value) {
  return typeof value === 'number' ? `${value}%` : 'null（该窗口无证据）';
}

/** 区间显示：maxDays = -1 是 builder 的"无上界"哨兵，不是真的 -1 天。 */
function range(row) {
  return `[${row.minDays}-${row.maxDays === -1 ? '∞' : row.maxDays}d]`;
}

main().catch((error) => {
  console.error('报告生成失败：', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
