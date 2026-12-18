import { useEffect, useState } from 'react';
import { fetchStageHistory, recoverStageResult } from '../../api/endpoints/dashboard';
import { ClipboardCheck, RefreshCw } from 'lucide-react';
import type { StageAssessment, StageAssessmentResult } from '../../api';
import type { RoleSection } from '../../layouts/RoleNavigation';
import { buildAssessmentActions } from '../student/actions/adapters/assessmentActionAdapter';
import { toCommandDescriptor, type StudentActionCommandDescriptor } from '../student/actions/studentActionCommand';
import type { StudentAction } from '../student/actions/studentAction';

interface StageAssessmentPanelProps {
  assessment: StageAssessment;
  result: StageAssessmentResult | null;
  status: string;
  onSubmit: () => void;
  onGenerate?: () => void;
  onNavigate?: (section: RoleSection, command?: StudentActionCommandDescriptor) => void;
}

type AssessmentActionType = Extract<StudentAction['type'], 'assessment_review' | 'assessment_wrong_questions' | 'assessment_practice' | 'open_report'>;

const resultActions: Array<{
  label: string;
  detail: string;
  target: RoleSection;
  studentActionType?: AssessmentActionType;
}> = [
  { label: '去错题本复盘', detail: '先处理本次暴露的错误与混淆点。', target: 'wrong-book', studentActionType: 'assessment_wrong_questions' },
  { label: '去专项训练', detail: '用相近题型巩固薄弱知识点。', target: 'question', studentActionType: 'assessment_practice' },
  { label: '回到今日计划', detail: '把测评后的任务接回今天安排。', target: 'plan' },
  { label: '查看学习报告', detail: '确认分数变化和下一步方向。', target: 'report', studentActionType: 'open_report' },
];

function buildAssessmentVerdict(result: StageAssessmentResult, expected: number) {
  if (result.adjustment.applied === false) return result.adjustment.message;
  if (result.adjustment.applied) return '本次完整测评已用于判断学习阶段。';
  if (result.totalQuestions < expected) return '本次为部分作答，仅展示已答题表现，暂不判断阶段。';
  if (result.totalQuestions < 3) return '题量较少，仅供本次复盘，暂不判断阶段。';
  if (result.score >= 85) return '当前阶段基本达标，可以进入下一轮巩固。';
  if (result.score >= 70) return '当前阶段接近达标，建议先补齐错题和薄弱点。';
  return '当前阶段还不稳，先别急着进入下一阶段。';
}

export function StageAssessmentPanel({ assessment, result, status, onSubmit, onGenerate, onNavigate }: StageAssessmentPanelProps) {
  const assessmentActions = result ? buildAssessmentActions(result) : [];
  const assessmentReviewAction = assessmentActions.find(
    (action): action is Extract<StudentAction, { type: 'assessment_review' }> => action.type === 'assessment_review',
  );
  const assessmentId = assessmentReviewAction?.context.assessmentId ?? result?.id ?? null;
  const assessmentActionByType = new Map(assessmentActions.map((action) => [action.type, action]));
  const [history, setHistory] = useState<Awaited<ReturnType<typeof fetchStageHistory>>>([]);
  const [error, setError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [notice, setNotice] = useState('');
  async function recover(id: string) {
    setRetrying(true);
    setNotice('');
    try {
      const restored = await recoverStageResult(id);
      setNotice('同步完成。' + restored.adjustment.message);
      setRefresh(n => n + 1);
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : '同步失败，请稍后重试。');
    } finally { setRetrying(false); }
  }
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setHistory([]);
    setError('');
    fetchStageHistory().then(rows => { if (active) setHistory(rows); })
      .catch(() => { if (active) setError('测评历史加载失败'); });
    return () => { active = false; };
  }, [assessment.userId, result?.id, refresh, status]);
  const hasQuestions = assessment.questions.length > 0;

  return (
    <section id="assessment" className="panel assessment-panel">
      <div className="panel-heading">
        <div><p className="eyebrow">阶段测评</p><h3>{assessment.title}</h3></div>
        <span>{assessment.questions.length} 题 · 预计 {assessment.estimatedMinutes} 分钟</span>
      </div>
      <p className="task-status">{status}</p>
      <div className="assessment-grid">
        <article><strong>聚焦知识点</strong><div className="tag-list">{assessment.focusKnowledgePoints.map((point) => <span key={point.id}>{point.title}</span>)}</div></article>
        <article><strong>测评说明</strong><p>{assessment.description}</p></article>
        <article><strong>提交后产出</strong><p>系统会同步练习记录、错题本和薄弱点报告，并给出下一步复习建议。</p></article>
      </div>
      {!result ? (
        <div className="assessment-actions">
          {onGenerate ? (
            <button type="button" className="secondary-action" onClick={onGenerate}>
              <RefreshCw size={18} /> {hasQuestions ? '重新生成阶段测评' : '生成阶段测评'}
            </button>
          ) : null}
          <button
            type="button"
            className={hasQuestions ? 'primary-action' : 'secondary-action'}
            disabled={!hasQuestions}
            onClick={onSubmit}
          >
            <ClipboardCheck size={18} /> 开始阶段测评
          </button>
        </div>
      ) : null}
      {!result && !hasQuestions ? (
        <p className="task-status">可用客观题不足，暂时无法生成阶段测评。</p>
      ) : null}
      {result ? (
        <div
          className="assessment-result"
          data-assessment-id={assessmentId}
          data-assessment-action-types={assessmentActions.map((action) => action.type).join(' ')}
        >
          <strong>本次得分 {result.score} / 100</strong>
          {result.answeredCount !== undefined && <p>
            已答 {result.answeredCount}/{result.totalQuestions}，未答 {result.unansweredCount}，
            完成率 {result.completionRate == null ? '暂无' : Math.round(result.completionRate * 100) + '%'}。
            客观题答对 {result.correctCount}/{result.objectiveQuestionCount}，
            已答客观题正确率 {result.answeredAccuracyRate == null ? '暂无' : Math.round(result.answeredAccuracyRate * 100) + '%'}。
            自评 {result.selfAssessedCount} 题，不计入得分。
          </p>}
          <div className="assessment-action-panel">
            <article>
              <span>测评结论</span>
              <p>{buildAssessmentVerdict(result, assessment.questions.length)}</p>
            </article>
            <article>
              <span>下一步行动</span>
              <p>需复盘 {result.reviewItems.length} 项。先把测评暴露的问题转成练习、复盘和报告证据。</p>
            </article>
            <div className="assessment-action-grid">
              {resultActions.map((action, index) => {
                const mappedAction = action.studentActionType
                  ? assessmentActionByType.get(action.studentActionType)
                  : undefined;
                return (
                  <button
                    key={action.target}
                    type="button"
                    className={`${index === 0 ? 'primary-action' : 'secondary-action'} assessment-action-button`}
                    data-action-type={mappedAction?.type}
                    data-action-id={mappedAction?.id}
                    onClick={() => onNavigate?.(action.target, mappedAction ? toCommandDescriptor(mappedAction) ?? undefined : undefined)}
                    disabled={!onNavigate}
                  >
                    <strong>{action.label}</strong>
                    <span>{action.detail}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <p>{result.adjustment.message}</p>
          {result.adjustment.applied !== false && <p>下一阶段：{result.adjustment.stage} / {result.adjustment.planPhase}</p>}
          <p>答对 {result.correctCount}/{result.totalQuestions} 题，复盘项 {result.reviewItems.length} 个。</p>
          <ul>{result.nextActions.map((action) => <li key={action}>{action}</li>)}</ul>
        </div>
      ) : null}
      <details>
        <summary>阶段测评历史（按当前客观题口径重算）</summary>
        <button type="button" onClick={() => setRefresh(n => n + 1)}>刷新历史</button>
        {error && <p role="alert">{error}，请重试。</p>}
        {notice && <p role="status">{notice}</p>}
        {history.map(row => <p key={row.id}>
          {row.submittedAt && new Date(row.submittedAt).toLocaleString()} · {row.score === null ? '评分依据不足' : row.score + ' 分'}
          {row.answeredCount !== undefined && ` · 已答 ${row.answeredCount}/${row.totalQuestions}`}
          {row.synchronizationPending && <button type="button" disabled={retrying}
            onClick={() => void recover(row.id)}>重试同步</button>}
        </p>)}
      </details>
    </section>
  );
}
