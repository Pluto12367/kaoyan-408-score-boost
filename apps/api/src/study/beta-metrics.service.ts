import { Injectable } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface RateMetric {
  rate: number | null;
  numerator: number;
  denominator: number;
  window: string;
}

@Injectable()
export class BetaMetricsService {
  constructor(private readonly prisma: PrismaService) {}

  get enabled() {
    return Boolean(process.env.DATABASE_URL);
  }

  async calculate(pendingReviewCount: number) {
    const now = new Date();
    const todayStart = chinaDayStart(now);
    const sevenDaysAgo = new Date(todayStart.getTime() - 6 * DAY_MS);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * DAY_MS);

    const [students, diagnosticCompletedCount, firstTaskUsers, questionCount, knowledgePointCount,
      practiceSummary, correctPracticeCount, todayPracticeCount, completedTaskCount,
      todayCompletedTaskCount, weeklyTasks, reviewSchedules, reviewAttempts, examSessions,
      operationLogs, wrongRecords] = await Promise.all([
      this.prisma.user.findMany({
        where: { role: UserRole.STUDENT, id: { not: 'u-001' } },
        select: {
          id: true,
          createdAt: true,
          practiceRecords: { select: { submittedAt: true } },
          reviewSchedules: { select: {
            attempts: { where: { isReview: true }, select: { reviewedAt: true } },
          } },
        },
      }),
      this.prisma.user.count({ where: { role: UserRole.STUDENT, id: { not: 'u-001' }, onboardingCompletedAt: { not: null } } }),
      this.prisma.studyPlan.findMany({
        where: { user: { role: UserRole.STUDENT, id: { not: 'u-001' } }, tasks: { some: { completed: true } } },
        select: { userId: true },
        distinct: ['userId'],
      }),
      this.prisma.question.count(),
      this.prisma.knowledgePoint.count(),
      this.prisma.practiceRecord.aggregate({ _count: true, _avg: { timeSpentSec: true } }),
      this.prisma.practiceRecord.count({ where: { correct: true } }),
      this.prisma.practiceRecord.count({ where: { submittedAt: { gte: todayStart } } }),
      this.prisma.studyTask.count({ where: { completed: true } }),
      this.prisma.studyTask.count({ where: { completedAt: { gte: todayStart } } }),
      this.prisma.studyTask.findMany({
        where: { scheduledDate: { gte: dayKey(sevenDaysAgo), lte: dayKey(now) } },
        select: { completed: true },
      }),
      this.prisma.reviewSchedule.findMany({ select: { id: true, stability: true } }),
      this.prisma.reviewAttempt.findMany({
        orderBy: [{ scheduleId: 'asc' }, { reviewedAt: 'asc' }],
        select: { scheduleId: true, redoCorrect: true },
      }),
      this.prisma.learningSession.findMany({ where: { type: 'paper' }, select: { completed: true } }),
      this.prisma.operationLog.findMany({
        where: { createdAt: { gte: thirtyDaysAgo } },
        select: { userId: true, method: true, path: true, statusCode: true, createdAt: true },
      }),
      this.prisma.practiceRecord.findMany({
        where: { correct: false },
        select: { knowledgePoint: { select: { title: true } } },
      }),
    ]);

    const studentCount = students.length;
    const lastSevenDayLogs = operationLogs.filter(log => log.createdAt >= sevenDaysAgo);
    const activeStudentIds = new Set<string>();
    const activeLearningDays = new Set<string>();
    for (const student of students) {
      for (const date of activityDates(student)) {
        if (date < sevenDaysAgo || date > now) continue;
        activeStudentIds.add(student.id);
        activeLearningDays.add(dayKey(date));
      }
    }
    const registrationLogs = operationLogs.filter((log) => log.method === 'POST' && log.path === '/auth/register');
    const recoveryLogs = operationLogs.filter((log) => log.method === 'GET' && /^\/sessions\/practice\/[^/]+$/.test(log.path));
    const firstReviewAttempts = new Map<string, boolean>();
    for (const attempt of reviewAttempts) {
      if (!firstReviewAttempts.has(attempt.scheduleId)) firstReviewAttempts.set(attempt.scheduleId, attempt.redoCorrect);
    }

    const day1 = retention(students, 1, now);
    const day7 = retention(students, 7, now);
    const wrongPointTitles = wrongRecords.map((record) => record.knowledgePoint.title);
    const practiceRecordCount = practiceSummary._count;

    return {
      source: 'postgresql' as const,
      activeStudentCount: activeStudentIds.size,
      questionCount,
      knowledgePointCount,
      practiceRecordCount,
      todayPracticeCount,
      todayCompletedTaskCount,
      completedTaskCount,
      accuracyRate: percentage(correctPracticeCount, practiceRecordCount).rate,
      weakPointCount: new Set(wrongPointTitles).size,
      pendingWrongQuestionCount: reviewSchedules.filter((schedule) => schedule.stability !== 'mastered').length,
      pendingReviewCount,
      averagePracticeTimeSec: practiceSummary._avg.timeSpentSec === null ? null : Math.round(practiceSummary._avg.timeSpentSec),
      retentionDays: activeLearningDays.size,
      topWeakPoint: mostFrequent(wrongPointTitles),
      core: {
        registrationCompletionRate: percentage(registrationLogs.filter(isSuccessful).length, registrationLogs.length, '最近 30 天'),
        diagnosticCompletionRate: percentage(diagnosticCompletedCount, studentCount, '全部内测学生'),
        firstTaskCompletionRate: percentage(firstTaskUsers.length, studentCount, '全部内测学生'),
        day1RetentionRate: percentage(day1.retained, day1.eligible, '已满 1 天注册用户'),
        day7RetentionRate: percentage(day7.retained, day7.eligible, '已满 7 天注册用户'),
        weeklyPlanCompletionRate: percentage(weeklyTasks.filter((task) => task.completed).length, weeklyTasks.length, '最近 7 个自然日'),
        wrongQuestionSecondAccuracyRate: percentage([...firstReviewAttempts.values()].filter(Boolean).length, firstReviewAttempts.size, '首次到期重做'),
        mockExamCompletionRate: percentage(examSessions.filter((session) => session.completed).length, examSessions.length, '全部模拟考试会话'),
        apiFailureRate: percentage(lastSevenDayLogs.filter((log) => log.statusCode >= 500).length, lastSevenDayLogs.length, '最近 7 天'),
        sessionRecoverySuccessRate: percentage(recoveryLogs.filter(isSuccessful).length, recoveryLogs.length, '最近 30 天'),
      },
      generatedAt: now.toISOString(),
    };
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

function percentage(numerator: number, denominator: number, window = ''): RateMetric {
  return { rate: denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null, numerator, denominator, window };
}

function isSuccessful(log: { statusCode: number }) {
  return log.statusCode >= 200 && log.statusCode < 300;
}

function chinaDayStart(date: Date) {
  const offset = 8 * 3600_000;
  return new Date(Math.floor((date.getTime() + offset) / DAY_MS) * DAY_MS - offset);
}

function dayKey(date: Date) {
  return new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

type LearningHistory = {
  createdAt: Date;
  practiceRecords: Array<{ submittedAt: Date }>;
  reviewSchedules: Array<{ attempts: Array<{ reviewedAt: Date }> }>;
};

function activityDates(user: LearningHistory) {
  return [
    ...user.practiceRecords.map(record => record.submittedAt),
    ...user.reviewSchedules.flatMap(schedule => schedule.attempts.map(attempt => attempt.reviewedAt)),
  ];
}

export function retention(users: LearningHistory[], offsetDays: number, now: Date) {
  const today = chinaDayStart(now).getTime();
  let eligible = 0;
  let retained = 0;
  for (const user of users) {
    const targetDay = chinaDayStart(user.createdAt).getTime() + offsetDays * DAY_MS;
    if (targetDay >= today) continue;
    eligible += 1;
    if (activityDates(user).some(date => chinaDayStart(date).getTime() === targetDay)) retained += 1;
  }
  return { eligible, retained };
}

function mostFrequent(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? null;
}
