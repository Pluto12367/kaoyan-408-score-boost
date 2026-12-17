import type { UserProfile, WeaknessReport } from '@kaoyan408/shared';
import type { CanonicalOverview, LearningCalendar, MasteryMap, StudentContext, WrongQuestionSummary } from '../../../api';
import type { RoleSection } from '../../../layouts/RoleNavigation';
import type { TodayPlan as TodayPlanType } from '../../../api/endpoints/onboarding';
import type { DueReviewsResponse } from '../../../api/endpoints/review';
import type { TodayPlanTask } from '../../onboarding/todayLearningRoute';
import type { StudentAction } from '../actions/studentAction';
import type { ModuleResource } from '../../../hooks/moduleResource';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { isStaticDemoMode } from '../../../api/env';
import { fetchStudyReadiness, type StudyReadinessFactsResponse } from '../../../api/endpoints/studyReadiness';
import { buildTodayMissionContract, type FirstUseFacts, type StudyReadinessFacts } from '@kaoyan408/shared';
import { TodaysScoreCenter } from '../../today-score-center/TodaysScoreCenter';
import { TransferProbeCard } from '../../transfer-probe/TransferProbeCard';
import { GuidanceLayer } from '../../guidance/GuidanceLayer';
import { PrimaryLearningActionCard } from '../../guidance/GuidanceCards';
import { StudentActionCard } from '../actions/StudentActionCard';
import { useDashboardViewModel } from './useDashboardViewModel';
import { DashboardHero } from './components/DashboardHero';
import { DailyBriefCard } from './components/DailyBriefCard';
import { ProactiveCoachCard } from './components/ProactiveCoachCard';
import { LearningInsightsCard } from './components/LearningInsightsCard';
import { StudentStateCard } from './components/StudentStateCard';
import { TodayMission } from './components/TodayMission';
import { AIInsightCard } from './components/AIInsightCard';
import { LearningTrend } from './components/LearningTrend';
import { QuickActions } from './components/QuickActions';
import './components/dashboard-home.css';

const TodayPlan = lazy(() => import('../../../components/TodayPlan').then((m) => ({ default: m.TodayPlan })));
const TodayActionsPanel = lazy(() => import('../TodayActionsPanel').then((m) => ({ default: m.TodayActionsPanel })));

interface StudentHomeProps {
  student: UserProfile;
  report: WeaknessReport;
  todayPlan: TodayPlanType | null;
  todayPlanLoading: boolean;
  todayPlanError: string;
  dueReviews?: DueReviewsResponse | null;
  dueReviewsLoading?: boolean;
  dueReviewsError?: string;
  onRetryDueReviews?: () => void;
  wrongQuestionSummary: WrongQuestionSummary | null;
  masteryMap: MasteryMap | null;
  learningCalendar: LearningCalendar;
  canonicalOverview?: CanonicalOverview | null;
  canonicalOverviewError?: string;
  studentContext?: ModuleResource<StudentContext>;
  planFocusTaskId: string | null;
  onNavigate: (section: RoleSection) => void;
  onLaunchTodayTask: (task: TodayPlanTask) => void;
  onRefreshTodayPlan: () => void;
  onOpenReview?: (questionId: string) => void;
  /** LEARNING-LOOP-001 B1-a：依据层里「处方训练」动作的显式题单启动入口。 */
  onStartFreePractice?: (title: string, questionIds: string[]) => void;
  canonicalAction: StudentAction | null;
  onSelectCanonicalAction: (action: StudentAction) => void;
  /** G1.3 first-use facts, derived from state the caller already holds. */
  firstUseFacts?: FirstUseFacts;
  /** True while the onboarding/diagnostic gate is still outstanding. */
  onboardingOutstanding?: boolean;
}

/**
 * G1.2 — home information hierarchy (owner decision A4).
 *
 * The audit found seven surfaces on the first screen all claiming to be "the
 * next step". This file now groups them into exactly three levels:
 *
 *   PRIMARY    one learning action, one filled button, four mandatory answers
 *              (WHAT / WHY / TIME / VERIFY) plus a NEXT.
 *   SECONDARY  the task list, the day's briefing, and the transfer re-test —
 *              everything that supports the primary action without competing
 *              with it for the button.
 *   CONTEXT    collapsed by default: full plan, recommendations, ambient coach,
 *              state card, trends, shortcuts. Reachable, never shouting.
 *
 * Every component previously mounted here is still mounted (existing contracts
 * assert on their presence); only the level they sit at changed.
 */
export function StudentHome({
  student,
  report,
  todayPlan,
  todayPlanLoading,
  todayPlanError,
  dueReviews,
  dueReviewsLoading,
  dueReviewsError,
  onRetryDueReviews,
  wrongQuestionSummary,
  masteryMap,
  learningCalendar,
  canonicalOverview,
  canonicalOverviewError,
  studentContext,
  planFocusTaskId,
  onNavigate,
  onLaunchTodayTask,
  onRefreshTodayPlan,
  onOpenReview,
  onStartFreePractice,
  canonicalAction,
  onSelectCanonicalAction,
  firstUseFacts,
  onboardingOutstanding,
}: StudentHomeProps) {
  const model = useDashboardViewModel({ student, todayPlan, masteryMap, report, wrongQuestionSummary, learningCalendar, canonicalOverview, studentContext: studentContext?.data });
  const openCoach = () => onNavigate('ai');

  const facts: FirstUseFacts = useMemo(() => firstUseFacts ?? {
    onboardingOutstanding: onboardingOutstanding ?? false,
    gradedPracticeCount: studentContext?.data?.practice.totalCount ?? 0,
    wrongQuestionCount: wrongQuestionSummary?.totalWrongCount ?? 0,
    reviewAttemptCount: studentContext?.data?.review.reviewedCount ?? 0,
    hasProbeHistory: false,
    probeDeliverable: false,
    paperSessionCount: 0,
  }, [firstUseFacts, onboardingOutstanding, studentContext, wrongQuestionSummary]);

  // LEARNING-LOOP-001 B2-c：就绪事实中前端拿不到的两项由服务端提供（只读）。
  // 失败或未返回时保持 null（未知），不折算成 0、不伪造考试日期（RULE-06）。
  const [readinessFacts, setReadinessFacts] = useState<StudyReadinessFactsResponse | null>(null);
  useEffect(() => {
    if (isStaticDemoMode()) return;
    let cancelled = false;
    fetchStudyReadiness()
      .then((result) => { if (!cancelled) setReadinessFacts(result); })
      .catch(() => { /* 保持 null = 未知；状态机会相应少判一个分支，而不是误判 */ });
    return () => { cancelled = true; };
  }, []);

  // LEARNING-LOOP-001 B2-c：学习就绪状态事实。
  //   • objectiveAttemptCount / examDate —— 来自 `GET /coach/study-readiness`
  //     （客观口径计数 + canonical 考试日期；前端投影里都没有）。
  //   • prescriptionReadySteps —— 仍为 null（未知）。它的可用来源是
  //     `/coach/training-prescription`，而首页已通过 `today-actions` 触发同一
  //     重查询，再取一次等于重复请求；且该分支的语义与 HAS_TASK 近似（只差标签），
  //     接入价值低于成本。见设计文档 §7.3。
  //   • stuck —— 属作答会话上下文，首页本就不在会话中。
  const readiness = useMemo<StudyReadinessFacts>(() => {
    const planTasks = todayPlan?.priorityTasks ?? [];
    return {
      objectiveAttemptCount: readinessFacts?.objectiveAttemptCount ?? null,
      onboardingOutstanding: facts.onboardingOutstanding,
      pendingTasks: planTasks.filter((task) => !task.completed && task.status !== 'completed').length,
      completedTasks: planTasks.filter((task) => task.completed || task.status === 'completed').length,
      reviewDueCount: todayPlan?.reviewDue ?? model.reviewDueCount ?? 0,
      prescriptionReadySteps: null,
      examDate: readinessFacts?.examDate ?? null,
      stuck: null,
    };
  }, [todayPlan, model.reviewDueCount, facts.onboardingOutstanding, readinessFacts]);

  const contract = useMemo(() => buildTodayMissionContract({
    asOf: new Date().toISOString(),
    dateKey: todayPlan?.generatedAt?.slice(0, 10) ?? new Date().toISOString().slice(0, 10),
    tasks: (todayPlan?.priorityTasks ?? []).map((task) => ({
      id: task.id,
      title: task.title,
      subject: task.subject,
      chapter: task.chapter,
      minutes: task.minutes,
      questionCount: task.questionCount,
      completed: Boolean(task.completed || task.status === 'completed'),
      reasonCodes: task.reasonCodes ?? null,
      reason: task.reason ?? null,
    })),
    reviewDue: todayPlan?.reviewDue ?? model.reviewDueCount ?? 0,
    verification: { probeDue: false, probeUnavailable: false, assessments: 0 },
    readiness,
  }), [todayPlan, model.reviewDueCount, readiness]);

  const primaryTask = useMemo(
    () => todayPlan?.priorityTasks.find((task) => !task.completed && task.status !== 'completed') ?? null,
    [todayPlan],
  );

  // LEARNING-LOOP-001 B1-a：把「今天做什么」四源合并动作与原因串接回主行动卡，
  // 作为可展开的依据层（原生 details，零 JS 状态）。它解释主行动、不与主行动
  // 竞争按钮层级；静态演示模式没有 API 可取数，因此不挂载。
  const evidenceSlot = !isStaticDemoMode() ? (
    <details className="gd-evidence-layer">
      <summary>为什么是这些？（今日动作与依据）</summary>
      <Suspense fallback={<p className="dashboard-muted">正在生成今日动作…</p>}>
        <TodayActionsPanel onNavigate={onNavigate} onStartPracticeFromNode={onStartFreePractice} />
      </Suspense>
    </details>
  ) : null;

  return (
    <div className="student-home dashboard-home">
      {studentContext?.state === 'loading' && !studentContext.data ? <p className="dashboard-muted" role="status">正在同步学生状态摘要...</p> : null}
      {studentContext?.state === 'error' && !studentContext.data && studentContext.error ? <p className="dashboard-muted" role="status">学生状态摘要暂不可用，当前保留兼容视图：{studentContext.error}</p> : null}
      {canonicalOverviewError && !studentContext?.data ? <p className="dashboard-muted" role="status">新版总览暂不可用，当前保留兼容视图：{canonicalOverviewError}</p> : null}

      <GuidanceLayer facts={facts} onNavigate={onNavigate} surface="home" />

      {/* ---- PRIMARY: exactly one learning action ---- */}
      <PrimaryLearningActionCard
        contract={contract}
        onNavigate={onNavigate}
        onStart={primaryTask ? () => onLaunchTodayTask(primaryTask) : undefined}
        progressText={primaryTask?.progress
          ? `${primaryTask.progress.completedQuestionCount}/${primaryTask.questionCount} 题`
          : null}
        evidenceSlot={evidenceSlot}
      />

      {/* ---- SECONDARY: supports the primary action ---- */}
      <section className="dashboard-secondary-level" aria-label="今日支持信息">
        <DailyBriefCard />
        <TodayMission
          model={model}
          loading={todayPlanLoading}
          error={todayPlanError}
          onLaunch={onLaunchTodayTask}
          onRefresh={onRefreshTodayPlan}
          onNavigate={onNavigate}
        />
        {/* G1.7: the transfer re-test lives on the learning path, not only in a
            report tab. It stays silent when the feature is off or nothing is due. */}
        <TransferProbeCard onNavigate={onNavigate} mount="today" />
        {/* V13 PHASE 10: prescription + forgetting + recovery, straight from the
            four read-only projections; silent when empty, explicit when failed. */}
        <LearningInsightsCard onNavigate={onNavigate} />
      </section>

      {/* ---- CONTEXT: collapsed by default ---- */}
      <details className="dashboard-context-level">
        <summary>更多信息与入口（今日完整计划 · 推荐依据 · 学习状态）</summary>
        <DashboardHero model={model} onNavigate={openCoach} />
        <ProactiveCoachCard />
        <StudentStateCard model={model} onNavigate={() => onNavigate('knowledge-catalog')} />
        {canonicalAction ? (
          <section className="dashboard-canonical-action-region" aria-label="首页核心行动">
            <StudentActionCard action={canonicalAction} onSelect={onSelectCanonicalAction} />
          </section>
        ) : null}
        {/* V9: score-center plan surface wired (backlog #23 owner decision) — node-driven
            plan with per-minute regeneration; hidden in the static demo (no API). */}
        {!isStaticDemoMode() ? <TodaysScoreCenter /> : null}
        {todayPlan ? (
          <details className="dashboard-plan-details">
            <summary>展开完整今日计划</summary>
            <Suspense fallback={<p className="dashboard-muted">正在打开完整计划...</p>}>
              <TodayPlan
                plan={todayPlan}
                student={student}
                focusTaskId={planFocusTaskId}
                onRefresh={async () => { onRefreshTodayPlan(); }}
                dueReviews={dueReviews}
                dueReviewsLoading={dueReviewsLoading}
                dueReviewsError={dueReviewsError}
                onRetryDueReviews={onRetryDueReviews}
                onOpenReview={onOpenReview}
                onNavigate={onNavigate}
              />
            </Suspense>
          </details>
        ) : null}
        <div className="dashboard-context-grid">
          <AIInsightCard model={model} onNavigate={openCoach} />
          <aside className="dashboard-secondary-actions" aria-label="次要快捷入口">
            <QuickActions onNavigate={onNavigate} />
          </aside>
        </div>
        <LearningTrend model={model} />
        <div className="dashboard-streak-strip"><strong>{model.studyStreak ?? '--'}</strong><span>天连续学习<br /><small>今日 {learningCalendar.today.practiceCount} 次练习</small></span></div>
      </details>
    </div>
  );
}
