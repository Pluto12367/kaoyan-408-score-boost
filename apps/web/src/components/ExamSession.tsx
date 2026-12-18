import { useState, useEffect, useRef } from 'react';
import { Clock, Flag, ChevronLeft, ChevronRight, AlertTriangle, CheckCircle, Lightbulb } from 'lucide-react';
import type { ConfidenceLevel } from '@kaoyan408/shared';
import { MISTAKE_SUGGESTIONS } from '@kaoyan408/shared';
import { usePracticeSession } from '../hooks/usePracticeSession';
import { useOverlayDialog } from '../hooks/useOverlayDialog';
import type { SessionView, SessionSubmitResult } from '../api/endpoints/sessions';
import type { PracticeAnswerResult } from '../api/endpoints/practice';
import { requestAiEstimate, type AiEstimateResult } from '../api/endpoints/aiEstimate';
import { fetchRubric, submitSubjectiveAttempt, type RubricView } from '../api/endpoints/largeQuestion';
import { isStaticDemoMode } from '../api/client';

interface Props {
  sessionType?: SessionView['type'];
  questionIds: string[];
  questions: Array<{
    id: string;
    stem: string;
    options: string[];
    knowledgePointIds: string[];
    type?: string;
    analysis?: string;
    answer?: string;
    expectedTimeSec?: number;
    /** D-S：综合题自评刻度（缺省 = 未定价 → 回退 10 分制）。 */
    maxScore?: number;
  }>;
  timeLimitMin?: number;
  resourceId?: string;
  localMode?: boolean;
  learningMode?: boolean;
  /** V14 ②：AI 估分仅在连后端时可用（演示模式显式拒绝）。 */
  remoteSessionsEnabled?: boolean;
  onCheckAnswer?: (input: {
    questionId: string;
    selectedAnswer: string;
    timeSpentSec: number;
    confidence?: ConfidenceLevel;
    usedHint?: boolean;
    answerModified?: boolean;
  }) => Promise<PracticeAnswerResult>;
  onExit: () => void;
  onSubmit: (result: SessionSubmitResult) => void;
}

const CONFIDENCE_LEVELS: ConfidenceLevel[] = ['确定', '不确定', '完全不会'];

const OPTION_SHORTCUTS: Record<string, number> = {
  '1': 0, '2': 1, '3': 2, '4': 3,
  a: 0, b: 1, c: 2, d: 3,
};

function formatClockSec(totalSec: number) {
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, '0')}`;
}

function submitActionLabel(submitting: boolean, isPaperMode: boolean): string {
  if (submitting) return '提交中...';
  return isPaperMode ? '确认交卷' : '确认提交';
}

export function ExamSession({ sessionType = 'paper', questionIds, questions, timeLimitMin = 180, resourceId, localMode = false, learningMode = false, remoteSessionsEnabled = false, onCheckAnswer, onExit, onSubmit }: Props) {
  const {
    session, saving, submitting, error, saveError, lastSavedAt,
    updateAnswer, setCurrentQuestion, toggleMark, saveNow, submitSession, getActiveElapsedMs,
  } = usePracticeSession({
    type: sessionType,
    questionIds,
    resourceId,
    localMode,
    localQuestions: questions.map((question) => ({
      id: question.id,
      answer: question.answer ?? '',
      subjective: question.type === '综合题',
      expectedTimeSec: question.expectedTimeSec,
    })),
  });

  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);
  // O-2（D-F 批准）：练习/测评模式"已记录"微反馈开关。
  const [showRecordedToast, setShowRecordedToast] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [learningFeedback, setLearningFeedback] = useState<Record<string, PracticeAnswerResult>>({});
  const [checkingAnswer, setCheckingAnswer] = useState(false);
  const [checkError, setCheckError] = useState('');
  const [hintVisible, setHintVisible] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const questionStartedAtRef = useRef(0);
  const questionTimeCarryMsRef = useRef(0);
  const sessionRootRef = useRef<HTMLDivElement>(null);
  const confirmOverlayRef = useRef<HTMLDivElement>(null);
  /** LEARNING-LOOP-001 B1-c：已留痕的综合题 id（每题只发一次）。 */
  const rubricAttemptSentRef = useRef<Set<string>>(new Set());
  const totalTimeSec = timeLimitMin * 60;
  const isLearningMode = Boolean(learningMode);
  const isPaperMode = sessionType === 'paper';
  let sessionLabel = '模拟考试';
  if (isLearningMode) sessionLabel = '学习模式';
  else if (sessionType === 'practice_set') sessionLabel = '专项练习';
  else if (sessionType === 'stage_assessment') sessionLabel = '阶段测评';

  useOverlayDialog({
    rootRef: sessionRootRef,
    onClose: () => {
      if (showSubmitConfirm) {
        setShowSubmitConfirm(false);
        return;
      }
      void handleExit();
    },
    getTrapRoot: () => (showSubmitConfirm ? confirmOverlayRef.current : sessionRootRef.current),
  });

  // Timer
  useEffect(() => {
    timerRef.current = setInterval(() => {
      setElapsedSec(Math.round(getActiveElapsedMs() / 1000));
    }, 1000);
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [getActiveElapsedMs]);

  // 键盘快捷键：选项/切题/标记。Escape 关闭弹窗或退出由 useOverlayDialog 统一处理。
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (showSubmitConfirm || !session || !currentQuestion) return;
      const key = event.key.toLowerCase();
      if (currentQuestion.type !== '综合题' && key in OPTION_SHORTCUTS) {
        const optionIndex = OPTION_SHORTCUTS[key];
        if (optionIndex < currentQuestion.options.length) {
          event.preventDefault();
          if (isLearningMode) { void handleLearningSelect(optionIndex); } else { handleSelectAnswer(optionIndex); }
        }
        return;
      }
      if (event.key === 'ArrowLeft' && currentIndex > 0) {
        event.preventDefault();
        goToQuestion(currentIndex - 1);
      } else if (event.key === 'ArrowRight' && currentIndex < questionIds.length - 1) {
        event.preventDefault();
        goToQuestion(currentIndex + 1);
      } else if (key === 'm') {
        event.preventDefault();
        toggleMark(currentQuestion.id);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const remainingSec = Math.max(0, totalTimeSec - elapsedSec);
  const remainingMin = Math.floor(remainingSec / 60);
  const remainingSecPart = remainingSec % 60;
  const isOvertime = elapsedSec > totalTimeSec;

  const currentIndex = session?.currentIndex ?? 0;
  const currentQuestion = questions.find((q) => q.id === questionIds[currentIndex]);
  const isAnswered = (questionId: string) => Boolean(session?.answers[questionId]?.selectedAnswer.trim());
  const answeredCount = questionIds.filter(isAnswered).length;
  const unansweredQuestions = questionIds.filter((id) => !isAnswered(id));
  const markedCount = session?.markedQuestions.length ?? 0;
  const subjectiveQuestions = questions.filter((question) => question.type === '综合题');
  const missingSubjectiveScores = subjectiveQuestions.filter((question) =>
    isAnswered(question.id) && session?.answers[question.id]?.selfScore === undefined,
  );
  const currentConfidence = session?.answers[currentQuestion?.id ?? '']?.confidence;
  const currentUsedHint = session?.answers[currentQuestion?.id ?? '']?.usedHint ?? false;

  useEffect(() => {
    if (!session) return;
    setElapsedSec(Math.round(session.totalActiveMs / 1000));
    questionStartedAtRef.current = getActiveElapsedMs();
  }, [session?.id]);

  useEffect(() => {
    questionStartedAtRef.current = getActiveElapsedMs();
    questionTimeCarryMsRef.current = 0;
    setHintVisible(false);
  }, [currentIndex, getActiveElapsedMs]);

  function goToQuestion(index: number) {
    flushCurrentQuestionTime();
    setCurrentQuestion(Math.max(0, Math.min(questionIds.length - 1, index)));
  }

  function consumeQuestionTime(finalize = false) {
    const now = getActiveElapsedMs();
    const totalMs = questionTimeCarryMsRef.current + Math.max(0, now - questionStartedAtRef.current);
    const elapsedSec = finalize ? Math.round(totalMs / 1000) : Math.floor(totalMs / 1000);
    questionTimeCarryMsRef.current = finalize ? 0 : totalMs - elapsedSec * 1000;
    questionStartedAtRef.current = now;
    return elapsedSec;
  }

  function handleSelectAnswer(optionIndex: number) {
    if (!currentQuestion || !session) return;
    const letter = String.fromCharCode(65 + optionIndex);
    const previous = session.answers[currentQuestion.id];
    const previousTime = previous?.timeSpentSec ?? 0;
    const elapsed = consumeQuestionTime();
    const answerModified = Boolean(previous?.selectedAnswer && previous.selectedAnswer !== letter) || Boolean(previous?.answerModified);
    updateAnswer(currentQuestion.id, letter, previousTime + elapsed, previous?.selfScore, previous?.maxScore, {
      confidence: previous?.confidence,
      usedHint: previous?.usedHint,
      answerModified,
    });
    // O-2（D-F 批准）：练习/测评模式给"已记录"微反馈（1.2s 自清除）；paper 考试语义不打断。
    if (!isPaperMode) {
      setShowRecordedToast(true);
      window.setTimeout(() => setShowRecordedToast(false), 1200);
    }
  }

  async function handleLearningSelect(optionIndex: number) {
    if (!currentQuestion || !session) return;
    if (learningFeedback[currentQuestion.id] || checkingAnswer) return;
    const letter = String.fromCharCode(65 + optionIndex);
    const previous = session.answers[currentQuestion.id];
    const previousTime = previous?.timeSpentSec ?? 0;
    const elapsed = consumeQuestionTime();
    const timeSpentSec = previousTime + elapsed;
    const answerModified = Boolean(previous?.selectedAnswer && previous.selectedAnswer !== letter) || Boolean(previous?.answerModified);
    updateAnswer(currentQuestion.id, letter, timeSpentSec, previous?.selfScore, previous?.maxScore, {
      confidence: previous?.confidence,
      usedHint: previous?.usedHint,
      answerModified,
    });
    if (!onCheckAnswer) {
      setCheckError('学习模式暂不可用，请稍后重试。');
      return;
    }
    setCheckingAnswer(true);
    setCheckError('');
    try {
      const feedback = await onCheckAnswer({
        questionId: currentQuestion.id,
        selectedAnswer: letter,
        timeSpentSec,
        confidence: previous?.confidence,
        usedHint: previous?.usedHint,
        answerModified,
      });
      setLearningFeedback((current) => ({ ...current, [currentQuestion.id]: feedback }));
    } catch (checkFailure) {
      setCheckError(checkFailure instanceof Error ? `核对失败：${checkFailure.message}` : '核对失败，请检查网络后重试。');
    } finally {
      setCheckingAnswer(false);
    }
  }

  function handleSetConfidence(level: ConfidenceLevel) {
    if (!currentQuestion || !session) return;
    const previous = session.answers[currentQuestion.id];
    updateAnswer(currentQuestion.id, previous?.selectedAnswer ?? '', previous?.timeSpentSec ?? 0, previous?.selfScore, previous?.maxScore, {
      confidence: level,
    });
  }

  function handleShowHint() {
    if (!currentQuestion || !session || currentUsedHint) return;
    const previous = session.answers[currentQuestion.id];
    updateAnswer(currentQuestion.id, previous?.selectedAnswer ?? '', previous?.timeSpentSec ?? 0, previous?.selfScore, previous?.maxScore, {
      usedHint: true,
    });
    setHintVisible(true);
  }

  function handleSubjectiveAnswer(value: string) {
    if (!currentQuestion || !session) return;
    const previous = session.answers[currentQuestion.id];
    const elapsed = consumeQuestionTime();
    updateAnswer(currentQuestion.id, value, (previous?.timeSpentSec ?? 0) + elapsed, previous?.selfScore, selfScoreScale(currentQuestion));
  }

  /**
   * D-S（Owner 批准 2026-09-27）：自评刻度 = 按题真实满分。
   * maxScore 缺失（未定价/演示目录）回退 10 分制——缺失 ≠ 已定价，UI 侧另有显式标注。
   */
  function selfScoreScale(question: { maxScore?: number }): number {
    return question.maxScore ?? 10;
  }

  function handleSelfScore(questionId: string, score: number) {
    if (!session) return;
    const question = questions.find((item) => item.id === questionId);
    if (!question) return;
    const previous = session.answers[questionId];
    const clamped = Math.min(Math.max(0, score), selfScoreScale(question));
    updateAnswer(questionId, previous?.selectedAnswer ?? '', previous?.timeSpentSec ?? 1, clamped, selfScoreScale(question));
  }

  /**
   * LEARNING-LOOP-001 B1-c（Owner 决定：PROXY 弱证据）— 学生给出自评分后留痕。
   *
   * 每道题只发一次（失焦触发，失败则允许下次重试）。留痕失败**不阻塞交卷**：
   * 它只是审计与复习线索，不是评分本身。服务端记为 `rubric_matched` / weak /
   * 不影响掌握度。
   */
  function recordSubjectiveAttempt(questionId: string) {
    if (isStaticDemoMode()) return;
    if (rubricAttemptSentRef.current.has(questionId)) return;
    const answerText = session?.answers[questionId]?.selectedAnswer ?? '';
    if (!answerText.trim()) return;
    rubricAttemptSentRef.current.add(questionId);
    void submitSubjectiveAttempt(questionId, answerText).catch(() => {
      rubricAttemptSentRef.current.delete(questionId);
    });
  }

  /** V14 ②（D-A 批准）：采用 AI 建议后标注 ai_assisted_self（提交后账本落 PROXY）。 */
  function markAiAssisted(questionId: string) {
    if (!session) return;
    const previous = session.answers[questionId];
    updateAnswer(questionId, previous?.selectedAnswer ?? '', previous?.timeSpentSec ?? 1, previous?.selfScore, previous?.maxScore, {
      gradingMode: 'ai_assisted_self',
    });
  }

  function flushCurrentQuestionTime() {
    if (!currentQuestion || !session) return;
    const previous = session.answers[currentQuestion.id];
    if (!previous?.selectedAnswer) return;
    const elapsed = consumeQuestionTime(true);
    updateAnswer(
      currentQuestion.id,
      previous.selectedAnswer,
      previous.timeSpentSec + elapsed,
      previous.selfScore,
      previous.maxScore,
    );
  }

  const needsAnswer = (sessionType === 'practice_set' || sessionType === 'stage_assessment') && answeredCount === 0;

  async function handleSubmit() {
    if (needsAnswer) return;
    if (missingSubjectiveScores.length > 0) return;
    setSubmitError('');
    try {
      flushCurrentQuestionTime();
      const result = await submitSession();
      if (timerRef.current) clearInterval(timerRef.current);
      onSubmit(result);
    } catch (submissionError) {
      setSubmitError(
        submissionError instanceof Error
          ? `提交失败：${submissionError.message}`
          : '提交失败，请检查网络后重试。你的作答已自动保存，不会丢失。',
      );
    }
  }

  async function handleExit() {
    try {
      flushCurrentQuestionTime();
      await saveNow();
      onExit();
    } catch {
      // Keep the exam open when the final save fails.
    }
  }

  if (error) return <div ref={sessionRootRef} className="panel"><p className="task-status">会话错误: {error}</p></div>;
  if (!session) return <div ref={sessionRootRef} className="panel"><p className="task-status">正在加载{sessionLabel}...</p></div>;

  let timerClass = '';
  if (!isLearningMode) {
    if (remainingSec < 300) timerClass = 'timer-danger';
    else if (remainingSec < 600) timerClass = 'timer-warning';
  }
  const learningFeedbackForCurrent = currentQuestion ? learningFeedback[currentQuestion.id] : undefined;
  const currentQuestionSec = currentQuestion
    ? (session.answers[currentQuestion.id]?.timeSpentSec ?? 0)
      + Math.max(0, Math.floor((getActiveElapsedMs() - questionStartedAtRef.current + questionTimeCarryMsRef.current) / 1000))
    : 0;

  return (
    <div ref={sessionRootRef} className="exam-session" role="dialog" aria-modal="true" aria-label={`${sessionLabel}答题界面`}>
      {/* Top bar: timer + stats */}
      <header className="exam-header">
        <div className={`exam-timer ${timerClass}`}>
          <Clock size={20} />
          <span>{isLearningMode
            ? `${Math.floor(elapsedSec / 60)}:${String(elapsedSec % 60).padStart(2, '0')}`
            : `${isOvertime ? '+' : ''}${remainingMin}:${String(remainingSecPart).padStart(2, '0')}`}</span>
          {!isLearningMode && isOvertime ? <span className="overtime-badge">超时</span> : null}
        </div>
        <div className="exam-stats">
          <span>{answeredCount}/{questionIds.length} 已答</span>
          {markedCount > 0 ? <span><Flag size={14} /> {markedCount} 标记</span> : null}
          {saving ? (
            <span className="saving-indicator">保存中...</span>
          ) : null}
          {!saving && saveError ? (
            <button type="button" className="save-retry" onClick={() => { void saveNow().catch(() => undefined); }}>
              保存失败，重试
            </button>
          ) : null}
          {!saving && !saveError ? (
            <span className="saved-indicator">{lastSavedAt ? '已自动保存' : '等待首次保存'}</span>
          ) : null}
        </div>
        {isLearningMode ? (
          <button type="button" className="primary-action" onClick={() => void handleExit()}>完成学习</button>
        ) : (
          <>
            <button type="button" className="secondary-action" onClick={handleExit}>保存并退出</button>
            <button type="button" className="primary-action" disabled={submitting || needsAnswer} title={needsAnswer ? "请至少作答一道题，或保存后退出" : undefined} onClick={() => setShowSubmitConfirm(true)}>
              {sessionType === 'paper' ? '交卷' : '提交'}
            </button>
          </>
        )}
      </header>

      <div
        className="exam-progress"
        role="progressbar"
        aria-label="答题进度"
        aria-valuemin={0}
        aria-valuemax={questionIds.length}
        aria-valuenow={answeredCount}
      >
        <div
          className="exam-progress-fill"
          style={{ width: `${questionIds.length ? (answeredCount / questionIds.length) * 100 : 0}%` }}
        />
      </div>

      {submitError ? (
        <div className="module-error">
          <span>{submitError}</span>
          <button type="button" className="secondary-action" onClick={() => setSubmitError('')}>知道了</button>
        </div>
      ) : null}

      <div className="exam-body">
        {/* Question area */}
        <div className="exam-question-area">
          {currentQuestion ? (
            <>
              <div className="question-header">
                <span>第 {currentIndex + 1}/{questionIds.length} 题</span>
                <span className="question-time-chip" title="本题用时">
                  本题 {formatClockSec(currentQuestionSec)}
                  {currentQuestion.expectedTimeSec ? ` / 建议 ${formatClockSec(currentQuestion.expectedTimeSec)}` : ''}
                </span>
                <button
                  type="button"
                  className={session.markedQuestions.includes(currentQuestion.id) ? 'marked' : ''}
                  onClick={() => toggleMark(currentQuestion.id)}
                >
                  <Flag size={14} /> {session.markedQuestions.includes(currentQuestion.id) ? '已标记' : '标记'}
                </button>
              </div>
              <div className="question-stem">
                <strong>{currentQuestion.stem}</strong>
                {showRecordedToast && !isPaperMode ? (
                  <p className="answer-recorded-toast" role="status">已记录 · 交卷后查看解析</p>
                ) : null}
              </div>
              {currentQuestion.type === '综合题' ? (
                <div className="subjective-answer">
                  <label htmlFor={`subjective-${currentQuestion.id}`}>作答内容</label>
                  <textarea
                    id={`subjective-${currentQuestion.id}`}
                    value={session.answers[currentQuestion.id]?.selectedAnswer ?? ''}
                    placeholder="写出推导过程、关键步骤和最终结论"
                    onChange={(event) => handleSubjectiveAnswer(event.target.value)}
                  />
                  <small>{isLearningMode ? '学习模式暂不自动判分，综合题请到训练或模拟模式提交自评。' : '评分点将在确认交卷时展示，由你自行核对评分。'}</small>
                </div>
              ) : (
                <div className="question-options">
                  {currentQuestion.options.map((option, i) => {
                    const letter = String.fromCharCode(65 + i);
                    const selected = session.answers[currentQuestion.id]?.selectedAnswer;
                    const locked = isLearningMode && Boolean(learningFeedback[currentQuestion.id]);
                    return (
                      <button
                        key={letter}
                        type="button"
                        className={`option-btn ${selected === letter ? 'selected' : ''}`}
                        disabled={locked || checkingAnswer}
                        onClick={() => (isLearningMode ? void handleLearningSelect(i) : handleSelectAnswer(i))}
                      >
                        <span className="option-letter">{letter}</span>
                        <span>{option}</span>
                        {selected === letter ? <CheckCircle size={16} /> : null}
                      </button>
                    );
                  })}
                </div>
              )}
              {isPaperMode ? null : (
                <div className="learning-controls">
                  <fieldset className="confidence-selector" style={{ border: 0, padding: 0, margin: 0 }} aria-label="作答自信程度">
                    <legend className="control-label">自信程度</legend>
                    {CONFIDENCE_LEVELS.map((level) => (
                      <button
                        key={level}
                        type="button"
                        className={currentConfidence === level ? 'active' : ''}
                        onClick={() => handleSetConfidence(level)}
                      >
                        {level}
                      </button>
                    ))}
                  </fieldset>
                  <button type="button" className="secondary-action hint-button" disabled={currentUsedHint} onClick={handleShowHint}>
                    <Lightbulb size={14} /> {currentUsedHint ? '已查看提示' : '查看提示'}
                  </button>
                </div>
              )}
              {hintVisible && currentUsedHint ? (
                <div className="hint-box">提示：先回顾本题所属知识点的定义、公式与典型条件，再核对题干限制条件。</div>
              ) : null}
              {isLearningMode && learningFeedbackForCurrent ? (
                <div className={`answer-result ${learningFeedbackForCurrent.correct ? 'answer-correct' : 'answer-wrong'}`} role="status">
                  <div className="answer-result-head">
                    <strong>{learningFeedbackForCurrent.correct ? '回答正确' : '回答错误'}</strong>
                    <span>你的答案：{session.answers[currentQuestion.id]?.selectedAnswer}</span>
                    <span>正确答案：{learningFeedbackForCurrent.correctAnswer}</span>
                  </div>
                  {learningFeedbackForCurrent.knowledgePointTitle ? (
                    <p className="answer-result-kp"><strong>核心考点</strong>{learningFeedbackForCurrent.knowledgePointTitle}</p>
                  ) : null}
                  {learningFeedbackForCurrent.analysis ? (
                    <div className="answer-result-analysis"><strong>解析</strong><p>{learningFeedbackForCurrent.analysis}</p></div>
                  ) : (
                    <p className="muted">暂无标准解析，可在错题本中查看或使用 AI 答疑。</p>
                  )}
                  {learningFeedbackForCurrent.mistakeReason ? (
                    <p className="answer-result-reason"><strong>本次错因</strong>{learningFeedbackForCurrent.mistakeReason} · {MISTAKE_SUGGESTIONS[learningFeedbackForCurrent.mistakeReason]}</p>
                  ) : null}
                </div>
              ) : null}
              {isLearningMode && checkingAnswer ? <p className="practice-status">正在核对答案...</p> : null}
              {isLearningMode && checkError ? <p className="task-status">{checkError}</p> : null}
              <div className="question-nav">
                <button type="button" className="secondary-action" disabled={currentIndex === 0}
                  onClick={() => goToQuestion(currentIndex - 1)}>
                  <ChevronLeft size={16} /> 上一题
                </button>
                <button type="button" className="secondary-action" disabled={currentIndex === questionIds.length - 1}
                  onClick={() => goToQuestion(currentIndex + 1)}>
                  下一题 <ChevronRight size={16} />
                </button>
              </div>
              <p className="shortcut-hint">快捷键：1-4 / A-D 选择选项，← → 切换题目，M 标记本题</p>
            </>
          ) : (
            <p className="empty-state">没有题目</p>
          )}
        </div>

        {/* Answer sheet sidebar */}
        <aside className="exam-answer-sheet">
          <h4>答题卡</h4>
          <div className="answer-grid">
            {questionIds.map((qid, i) => {
              const answered = isAnswered(qid);
              const marked = session.markedQuestions.includes(qid);
              return (
                <button
                  key={qid}
                  type="button"
                  className={`answer-cell ${answered ? 'answered' : ''} ${marked ? 'marked' : ''} ${i === currentIndex ? 'current' : ''}`}
                  onClick={() => goToQuestion(i)}
                >
                  {i + 1}
                </button>
              );
            })}
          </div>
          <div className="answer-legend">
            <span><span className="dot answered" /> 已答</span>
            <span><span className="dot" /> 未答</span>
            <span><span className="dot marked" /> 标记</span>
          </div>
        </aside>
      </div>

      {/* Submit confirmation modal */}
      {showSubmitConfirm ? (
        <div ref={confirmOverlayRef} className="submit-confirm-overlay" role="dialog" aria-modal="true" aria-label="确认提交" onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          const target = event.target as HTMLElement | null;
          if (!target || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON') return;
          if (submitting || missingSubjectiveScores.length > 0) return;
          event.preventDefault();
          void handleSubmit();
        }}>
          <div
            className="submit-confirm-panel"
          >
            <h3><AlertTriangle size={20} /> 确认提交{sessionLabel}</h3>
            {unansweredQuestions.length > 0 ? (
              <div className="unanswered-warning">
                <p>还有 <strong>{unansweredQuestions.length}</strong> 道题未作答：</p>
                <ul>
                  {unansweredQuestions.slice(0, 5).map((id) => {
                    const q = questions.find((q2) => q2.id === id);
                    return (
                      <li key={id}>
                        <button
                          type="button"
                          className="unanswered-jump"
                          onClick={() => { setShowSubmitConfirm(false); goToQuestion(questionIds.indexOf(id)); }}
                        >
                          {q?.stem.slice(0, 30) ?? id}...
                        </button>
                      </li>
                    );
                  })}
                  {unansweredQuestions.length > 5 ? <li>...还有 {unansweredQuestions.length - 5} 道</li> : null}
                </ul>
              </div>
            ) : (
              <p>所有题目已作答，确认提交？</p>
            )}
            {subjectiveQuestions.length > 0 ? (
              <div className="subjective-scoring">
                <strong>综合题评分点自评</strong>
                <p className="task-status">自评仅作练习参考，不计入客观正确率与能力证据（PROXY）。</p>
                {subjectiveQuestions.map((question) => (
                  <div key={question.id} className="subjective-score-row">
                    <p>{question.stem}</p>
                    <small>{question.analysis ?? question.answer ?? '请依据标准评分点核对关键步骤。'}</small>
                    {isAnswered(question.id) ? (
                      <>
                        <SubjectiveRubric questionId={question.id} />
                        <label>
                          自评分
                          <input
                            type="number"
                            min="0"
                            max={selfScoreScale(question)}
                            value={session.answers[question.id]?.selfScore ?? ''}
                            onChange={(event) => handleSelfScore(question.id, Number(event.target.value))}
                            onBlur={() => recordSubjectiveAttempt(question.id)}
                          />
                          / {selfScoreScale(question)}
                        </label>
                        {question.maxScore == null ? (
                          <small className="selfscore-unpriced">未定价，按 10 分制</small>
                        ) : null}
                        <AiEstimateRow
                          questionId={question.id}
                          answerText={session.answers[question.id]?.selectedAnswer ?? ''}
                          disabled={!remoteSessionsEnabled || isStaticDemoMode()}
                          onApply={(suggestedScore) => handleSelfScore(question.id, suggestedScore)}
                          onAdopted={() => markAiAssisted(question.id)}
                        />
                      </>
                    ) : <span className="task-status">未作答，不计入自评分。</span>}
                  </div>
                ))}
              </div>
            ) : null}
            {missingSubjectiveScores.length > 0 ? (
              <p className="task-status">请先完成 {missingSubjectiveScores.length} 道综合题评分点自评。</p>
            ) : null}
            {submitError ? <p className="task-status">{submitError}</p> : null}
            <div className="confirm-actions">
              <button type="button" className="secondary-action" onClick={() => setShowSubmitConfirm(false)}>返回检查</button>
              <button type="button" className="primary-action" disabled={submitting || missingSubjectiveScores.length > 0} onClick={handleSubmit}>
                {submitActionLabel(submitting, isPaperMode)}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * LEARNING-LOOP-001 B1-c — 综合题采分点结构（只读）。
 *
 * 兑现本文件早已写下的承诺：「评分点将在确认交卷时展示，由你自行核对评分」。
 * 此前 `GET /questions/:id/rubric` 自建成起无前端消费方，只有集成脚本调用。
 *
 * 硬边界：
 *   • 只在「确认交卷」对话框内、且该题已作答时挂载。对话框有「返回检查」，
 *     若对未作答题目展示采分点，等于让学生先看评分点再作答。
 *   • 纯读：不写评分、不写证据、不写掌握度。评分仍由学生自行给出
 *     （self_assessed，按 P0-04 冻结语义永不进入正式掌握度与客观正确率）。
 *   • hasRubric=false 时显式说明「无评分标准」，不渲染空表（null ≠ 0）。
 *   • 机读匹配关键词已在 endpoint 层剥离，此处无从渲染。
 */
function SubjectiveRubric({ questionId }: { questionId: string }) {
  const [view, setView] = useState<RubricView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchRubric(questionId)
      .then((result) => { if (!cancelled) setView(result); })
      .catch((cause: unknown) => {
        if (!cancelled) setFailed(cause instanceof Error ? cause.message : '评分点加载失败');
      });
    return () => { cancelled = true; };
  }, [questionId]);

  if (failed) return <p className="task-status rubric-failed" role="alert">评分点加载失败：{failed}</p>;
  if (!view) return <p className="task-status">正在加载评分点…</p>;
  if (!view.hasRubric || !view.rubric) {
    return <p className="task-status">该题无评分标准，请依据标准解析自行核对关键步骤。</p>;
  }

  return (
    <div className="subjective-rubric">
      <small className="rubric-headline">
        评分点结构 · 共 {view.rubric.totalPoints} 分 · 版本 v{view.rubric.version}
        ——供你自行核对，不代表系统给你的分数。
      </small>
      <ul className="rubric-criteria">
        {view.rubric.criteria.map((criterion) => (
          <li key={criterion.id}>
            <span className="rubric-criterion-description">
              {criterion.description}
              {criterion.required ? <em className="rubric-required">（必答点）</em> : null}
            </span>
            {criterion.evidenceHint ? (
              <small className="rubric-evidence-hint">{criterion.evidenceHint}</small>
            ) : null}
            <strong className="rubric-points">{criterion.points} 分</strong>
          </li>
        ))}
      </ul>
      {view.validation.valid ? null : (
        <small className="task-status">
          该评分标准未通过校验（{view.validation.errors.join('；') || '原因未知'}），仅供参考。
        </small>
      )}
    </div>
  );
}

/**
 * V14 ②（D-A 批准 2026-09-27）— 「AI 帮我估」行。
 * 硬卡：估分仅建议（PROXY 语义文案固定）；学生点「采用」才写入自评分并标注
 * ai_assisted_self；失败显式展示错误（无 key/超限/网络——绝不静默给 0）。
 */
function AiEstimateRow({ questionId, answerText, disabled, onApply, onAdopted }: {
  questionId: string;
  answerText: string;
  disabled: boolean;
  onApply: (suggestedScore: number) => void;
  onAdopted: () => void;
}) {
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [estimate, setEstimate] = useState<AiEstimateResult | null>(null);
  const [error, setError] = useState('');
  const [adopted, setAdopted] = useState(false);

  async function handleEstimate() {
    setState('loading');
    setError('');
    try {
      const result = await requestAiEstimate(questionId, answerText);
      setEstimate(result);
      setState('done');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'AI 估分失败，请自行评分。');
      setState('error');
    }
  }

  function handleAdopt() {
    if (!estimate) return;
    onApply(estimate.suggestedScore);
    onAdopted();
    setAdopted(true);
  }

  if (disabled) return null;

  return (
    <div className="ai-estimate-row">
      {state === 'idle' ? (
        <button type="button" className="secondary-action" onClick={() => void handleEstimate()}>
          AI 帮我估
        </button>
      ) : null}
      {state === 'loading' ? <span className="task-status">AI 估分中…</span> : null}
      {state === 'error' ? <span className="task-status ai-estimate-error" role="alert">{error}（可自行评分）</span> : null}
      {state === 'done' && estimate ? (
        <div className="ai-estimate-detail">
          <p className="ai-estimate-limitations">{estimate.limitations}</p>
          <ul className="ai-estimate-criteria">
            {estimate.criteria.map((criterion) => (
              <li key={criterion.id}>
                <span className={criterion.matched ? 'ai-criterion-hit' : 'ai-criterion-miss'}>
                  {criterion.matched ? '✓' : '✗'}
                </span>
                {' '}{criterion.description}（{criterion.points} 分）— {criterion.reason}
              </li>
            ))}
          </ul>
          <p>
            建议分：<strong>{estimate.suggestedScore}</strong> / {estimate.maxScore}
            {adopted ? <span className="task-status"> 已采用</span> : (
              <button type="button" className="secondary-action" onClick={handleAdopt}>采用</button>
            )}
            {adopted ? null : <small>（也可以自己改）</small>}
          </p>
        </div>
      ) : null}
    </div>
  );
}
