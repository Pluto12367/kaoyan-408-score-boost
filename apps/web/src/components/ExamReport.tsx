import { useCallback, useState, useEffect } from 'react';
import { Target, Clock, AlertTriangle, TrendingUp, BookOpen } from 'lucide-react';
import { fetchExamReport, generatePostExamReviewTasks, fetchScoreHistory, type ExamReport as ReportType, type PostExamReviewTasks, type ScoreHistory } from '../api/endpoints/exam';
import { AssessmentHistoryImportForm } from '../features/diagnostic/AssessmentHistoryImportForm';

interface Props {
  sessionId: string;
  onClose: () => void;
}

export function ExamReportView({ sessionId, onClose }: Props) {
  const [report, setReport] = useState<ReportType | null>(null);
  const [reviewTasks, setReviewTasks] = useState<PostExamReviewTasks | null>(null);
  const [scoreHistory, setScoreHistory] = useState<ScoreHistory | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const loadReport = useCallback(async () => {
    setReportError(null);
    try {
      setReport(await fetchExamReport(sessionId));
    } catch (error) {
      setReportError(error instanceof Error ? error.message : '考试报告加载失败');
    }
  }, [sessionId]);

  const loadReviewTasks = useCallback(async () => {
    setReviewError(null);
    try {
      setReviewTasks(await generatePostExamReviewTasks(sessionId));
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : '复习计划加载失败');
    }
  }, [sessionId]);

  const loadScoreHistory = useCallback(async () => {
    setHistoryError(null);
    try {
      setScoreHistory(await fetchScoreHistory());
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : '成绩趋势加载失败');
    }
  }, []);

  useEffect(() => {
    setReport(null);
    setReviewTasks(null);
    setScoreHistory(null);
    void loadReport();
    void loadReviewTasks();
    void loadScoreHistory();
  }, [loadReport, loadReviewTasks, loadScoreHistory]);

  if (reportError) return (
    <div className="panel module-inline-error">
      <p className="task-status">考试报告加载失败：{reportError}</p>
      <button type="button" className="secondary-action" onClick={() => void loadReport()}>重新加载</button>
    </div>
  );
  if (!report) return <div className="panel"><p className="task-status">加载考试报告...</p></div>;

  const { summary } = report;
  const objectiveRateLabel = summary.objectiveAccuracyRate === null
    ? 'insufficient_data'
    : `${summary.objectiveAccuracyRate}%`;

  return (
    <div className="exam-report">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">考试报告</p>
          <h3>408 模拟考试 · {new Date(report.generatedAt).toLocaleDateString('zh-CN')}</h3>
        </div>
        <button type="button" className="secondary-action" onClick={onClose}>返回</button>
      </div>

      {/* Score summary */}
      <div className="report-score-hero">
        <div className="score-circle">
          <strong>{summary.accuracyRate === null ? '—' : summary.accuracyRate}</strong>
          <span>{summary.accuracyRate === null ? '客观正确率（insufficient_data）' : '客观正确率 %'}</span>
        </div>
        <div className="score-details">
          <div><Target size={16} /> 整卷完成 {summary.answeredCount}/{summary.totalQuestions} 题</div>
          <div><Clock size={16} /> 用时 {Math.round(summary.totalTimeSec / 60)} 分钟{summary.overtime ? ' (超时)' : ''}</div>
          <div><AlertTriangle size={16} /> 未答 {summary.unansweredCount} 题</div>
          <div><Target size={16} /> 客观题 答对 {summary.objectiveCorrectCount}/{summary.objectiveQuestionCount} 题 · {objectiveRateLabel}</div>
          {summary.objectiveAccuracyStatus === 'insufficient_data' ? (
            <div><AlertTriangle size={16} /> 暂无客观判题有效分母（insufficient_data：{summary.objectiveAccuracyReason ?? 'no_objective_questions'}）</div>
          ) : null}
          {summary.subjectiveQuestionCount > 0 ? (
            <div><BookOpen size={16} /> {summary.subjectiveMaxScore > 0
              ? `综合题自评参考（PROXY）${summary.subjectiveEarnedScore}/${summary.subjectiveMaxScore} · ${summary.subjectiveScoreRate}%（不计入客观正确率与能力证据）`
              : `综合题 ${summary.subjectiveQuestionCount} 题未作答或未自评`}</div>
          ) : null}
        </div>
        {scoreHistory ? (
          <div className="score-trend">
            <TrendingUp size={16} />
            <span>{scoreHistory.latestAccuracyRate === null
              ? '最近客观题正确率 —（insufficient_data）'
              : `最近客观题正确率 ${scoreHistory.latestAccuracyRate}%`}</span>
            <span>{scoreHistory.trendLabel}</span>
            <span>共 {scoreHistory.totalExams} 次有效客观考试</span>
          </div>
        ) : null}
      </div>

      {/* Subject breakdown */}
      <div className="report-section">
        <h4><BookOpen size={16} /> 分科客观表现</h4>
        <div className="subject-grid">
          {report.subjectBreakdown.map((s) => {
            const subjectRate = s.objectiveAccuracyRate ?? s.accuracyRate;
            const objectiveTotal = s.objectiveQuestionCount ?? s.totalQuestions;
            const objectiveCorrect = s.objectiveCorrectCount ?? s.correctCount;
            return (
              <div key={s.subject} className="subject-card">
                <strong>{s.subject}</strong>
                <div className="subject-bar">
                  <div className="subject-fill" style={{ width: `${subjectRate === null ? 0 : subjectRate}%` }} />
                </div>
                <span>{subjectRate === null
                  ? `客观题 ${objectiveCorrect}/${objectiveTotal} · insufficient_data`
                  : `客观题 ${objectiveCorrect}/${objectiveTotal} · ${subjectRate}% · 整卷 ${s.totalQuestions} 题 · 均${s.avgTimeSec}秒`}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Knowledge point losses */}
      {report.knowledgePointLosses.length > 0 ? (
        <div className="report-section">
          <h4><AlertTriangle size={16} /> 知识点失分</h4>
          <div className="loss-list">
            {report.knowledgePointLosses.map((p) => (
              <div key={p.title} className="loss-row">
                <div>
                  <strong>{p.title}</strong>
                  <span>{p.subject}</span>
                </div>
                <span className="loss-count">-{p.wrongCount}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Unanswered */}
      {report.unansweredQuestions.length > 0 ? (
        <div className="report-section">
          <h4>未答题 ({report.unansweredQuestions.length})</h4>
          <div className="unanswered-list">
            {report.unansweredQuestions.map((q) => (
              <div key={q.questionId}><span>{q.stem.slice(0, 50)}...</span></div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Post-exam review tasks */}
      {reviewTasks ? (
        <div className="report-section">
          <h4><Target size={16} /> 考后 3 天复习计划</h4>
          <p className="task-status">{reviewTasks.recommendation}</p>
          <div className="review-days">
            {reviewTasks.days.map((day) => (
              <article key={day.dayIndex} className="review-day-card">
                <div>
                  <strong>第 {day.dayIndex} 天 · {day.date}</strong>
                  <span>{day.subject} · {day.focus}</span>
                </div>
                <div className="day-meta">
                  <span>{day.questionCount} 题</span>
                  <span>{day.minutes} 分钟</span>
                </div>
                <ul>
                  {day.tasks.map((task) => <li key={task}>{task}</li>)}
                </ul>
              </article>
            ))}
          </div>
        </div>
      ) : null}
      {reviewTasks === null && reviewError ? (
        <div className="report-section module-inline-error">
          <p className="task-status">考后复习计划暂不可用：{reviewError}</p>
          <button type="button" className="secondary-action" onClick={() => void loadReviewTasks()}>重试复习计划</button>
        </div>
      ) : null}
      {reviewTasks === null && reviewError === null ? (
        <div className="report-section"><p className="task-status">正在生成考后复习计划...</p></div>
      ) : null}

      {/* Score history */}
      {scoreHistory && scoreHistory.history.length > 0 ? (
        <div className="report-section">
          <h4>历史练习正确率趋势（客观题口径）</h4>
          <p className="task-status">仅统计有可信客观题分母的考试（自评 / AI 辅助自评不计入）；趋势差异单位为百分点，不代表已验证提分。</p>
          <div className="history-strip">
            {scoreHistory.history.map((h) => (
              <div key={h.sessionId} className="history-bar-wrapper">
                <div className="history-bar" style={{ height: `${h.accuracyRate}%` }} title={`${h.date}: 客观题正确率 ${h.accuracyRate}%（${h.correctCount}/${h.totalQuestions}）`} />
                <span>{h.date.slice(5)}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {scoreHistory?.lossTrend && scoreHistory.lossTrend.dataStatus === 'OK' ? (
        <div className="report-section" data-testid="exam-loss-trend">
          <h4>失分趋势（观察口径）</h4>
          <p className="task-status">{buildLossTrendSummary(scoreHistory.lossTrend.summary)}</p>
          <ul className="exam-loss-list">
            {scoreHistory.lossTrend.rows.slice(-5).reverse().map((row) => {
              const deltaText = row.observedLossDeltaLabel ?? row.deltaReason;
              return (
                <li key={row.sessionId}>
                  <strong>{row.date}</strong>
                  <span>{buildLossRowText(row)}</span>
                  {deltaText ? <small>{deltaText}</small> : null}
                  {row.nodes.length > 0 ? (
                    <small className="exam-loss-nodes">
                      主要在：{row.nodes.slice(0, 2).map((node) => `${node.nodeId}（${node.observedLostScore} 分）`).join('、')}
                    </small>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {historyError ? (
        <div className="report-section module-inline-error">
          <p className="task-status">历史练习正确率暂不可用：{historyError}</p>
          <button type="button" className="secondary-action" onClick={() => void loadScoreHistory()}>重试历史练习正确率</button>
        </div>
      ) : null}
      {historyError === null && scoreHistory === null ? (
        <div className="report-section"><p className="task-status">正在加载历史练习正确率...</p></div>
      ) : null}
      {/* LEARNING-LOOP-001 B1-b：考完正是录入真实成绩的时机。此前该入口只在
          「分析 → 资源与反馈」三级深处，等于把 PRIMARY 校准层唯一的低成本来源
          藏了起来。系统内模考不会被自动记为真实成绩。 */}
      <div className="report-section" data-testid="exam-real-score-entry">
        <AssessmentHistoryImportForm
          heading="这次是真实考试吗？"
          hint="如果这是考场真实成绩或机构模考的真实分数，录入后系统才能把它作为你水平的真实参照。本次系统内模考不会自动记为真实成绩。"
        />
      </div>
    </div>
  );
}

function buildLossTrendSummary(summary: NonNullable<ScoreHistory['lossTrend']>['summary']): string {
  const lost = summary.latestObservedLostScore ?? '—';
  if (summary.latestDelta === null) return `最近一次模考：${lost} 分失分（暂无相邻对比）`;
  if (summary.latestDelta < 0) return `最近一次模考：${lost} 分失分，较上次少丢 ${Math.abs(summary.latestDelta)} 分（OBSERVED 口径，不含自评）`;
  if (summary.latestDelta > 0) return `最近一次模考：${lost} 分失分，较上次多丢 ${summary.latestDelta} 分（OBSERVED 口径，不含自评）`;
  return `最近一次模考：${lost} 分失分，与上次持平（OBSERVED 口径，不含自评）`;
}

function buildLossRowText(row: NonNullable<ScoreHistory['lossTrend']>['rows'][number]): string {
  if (row.observedLostScore == null) return '该次没有可用失分证据';
  const proxy = row.proxyLostScore ? ` · PROXY（自评）${row.proxyLostScore} 分` : '';
  const unpriced = row.unpricedLossQuestions > 0 ? ` · ${row.unpricedLossQuestions} 题未定价` : '';
  return `OBSERVED 失 ${row.observedLostScore} 分${proxy}${unpriced}`;
}
