import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchTodayPlan } from '../../api/endpoints/onboarding';
import { generateScoreCenterPlan } from '../../api/endpoints/score-center';
import { RecommendationCard } from './RecommendationCard';
import { WhyRecommendedDrawer } from './WhyRecommendedDrawer';
import { reportRecommendationExposed, reportRecommendationViewed } from '../recommendation/recommendationExposure';
import { subjectCopy } from './reason-copy';
import type { ScoreCenterItem, ScoreCenterPlan } from './types';

const MINUTE_OPTIONS = [30, 60, 120, 180] as const;

// FOLLOW-UP-04: the server only accepts a canonical UUID token as the manual
// requestKey. crypto.randomUUID() already returns one; the fallback keeps the
// same shape (version 4 / RFC variant) when only getRandomValues() exists.
function createManualRequestKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// S1-I0 (INV-3): this component used to INVENT an exam date (`${year}-12-20`) and
// send it to the planner, which then used it as `daysToExam`. The exam timeline is
// a server-side fact (`User.examDate`); the client no longer supplies one.

export function TodaysScoreCenter() {
  const [plan, setPlan] = useState<ScoreCenterPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');
  const [minutes, setMinutes] = useState<30 | 60 | 120 | 180>(120);
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [explainItem, setExplainItem] = useState<ScoreCenterItem | null>(null);
  // A ref is the synchronous guard; the `generating` state alone cannot stop a
  // second click that lands in the same render tick before React disables it.
  const generatingRef = useRef(false);
  // Keeps the identifier of an operation whose outcome is not known yet, so a
  // retry of the same duration after a network failure is idempotent. It is
  // cleared on success (or an explicit reload), so the next deliberate
  // generation gets a fresh identifier even when the parameters are identical.
  const pendingRequestRef = useRef<{ minutes: 30 | 60 | 120 | 180; requestKey: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const today = await fetchTodayPlan();
      if (!generatingRef.current) pendingRequestRef.current = null;
      setPlan(today.scoreCenter ?? null);
      if (today.scoreCenter?.availableMinutes) {
        setMinutes(today.scoreCenter.availableMinutes as 30 | 60 | 120 | 180);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '今日提分计划加载失败，请重试。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const generate = useCallback(async (nextMinutes: 30 | 60 | 120 | 180) => {
    if (generatingRef.current) return;
    generatingRef.current = true;
    setGenerating(true);
    setError('');
    const pending = pendingRequestRef.current;
    const requestKey = pending?.minutes === nextMinutes ? pending.requestKey : createManualRequestKey();
    pendingRequestRef.current = { minutes: nextMinutes, requestKey };
    try {
      const next = await generateScoreCenterPlan({
        availableMinutes: nextMinutes,
        requestKey,
      });
      pendingRequestRef.current = null;
      setPlan(next);
      setMinutes(nextMinutes);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '今日提分计划生成失败，请重试。');
    } finally {
      generatingRef.current = false;
      setGenerating(false);
    }
  }, []);

  const visibleItems = useMemo(() => {
    const items = plan?.items ?? [];
    return subjectFilter === 'all' ? items : items.filter((item) => item.subject === subjectFilter);
  }, [plan, subjectFilter]);

  const subjects = useMemo(() => [...new Set((plan?.items ?? []).map((item) => item.subject))], [plan]);
  const isEmptyPlan = !plan || plan.items.length === 0;

  // V12-M2a (EB-3): the student can only have "seen" what this surface actually
  // rendered. Report the rendered set, de-duplicated per day.
  const exposedIds = visibleItems.map((item) => item.id).join(',');
  useEffect(() => {
    if (visibleItems.length === 0) return;
    reportRecommendationExposed('score_center', visibleItems.map((item) => ({ actionId: item.id })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exposedIds]);

  // Opening "why recommended" is the only honest source of a `viewed` signal.
  const explain = useCallback((item: ScoreCenterItem) => {
    reportRecommendationViewed('score_center', { actionId: item.id });
    setExplainItem(item);
  }, []);

  const startPractice = useCallback(() => {
    window.location.hash = '#/question';
  }, []);

  return (
    <section id="today-score-center" className="panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">今日提分中心</p>
          <h3>今天最应该学什么</h3>
        </div>
      </div>
      {plan?.stale ? (
        <p className="task-status">当前展示上一次有效计划，新的推荐计算暂时不可用。</p>
      ) : null}
      <div className="score-center-time-controls" role="group" aria-label="计划时长">
        {MINUTE_OPTIONS.map((option) => (
          <button
            key={option}
            type="button"
            className={minutes === option ? 'active' : ''}
            onClick={() => void generate(option)}
            disabled={generating}
          >
            {option} 分钟
          </button>
        ))}
      </div>
      {subjects.length > 1 ? (
        <label className="score-center-filter">
          科目
          <select value={subjectFilter} onChange={(event) => setSubjectFilter(event.target.value)}>
            <option value="all">全部</option>
            {subjects.map((subject) => (
              <option key={subject} value={subject}>{subjectCopy[subject] ?? subject}</option>
            ))}
          </select>
        </label>
      ) : null}
      {loading ? <p className="task-status">正在加载今日提分计划...</p> : null}
      {error ? (
        <div className="module-error">
          <span>{error}</span>
          <button type="button" className="secondary-action" onClick={() => void load()}>重新加载</button>
        </div>
      ) : null}
      {!loading && !error && isEmptyPlan ? (
        <div className="empty-state">
          <p>还没有今日提分计划。</p>
          <button type="button" className="primary-action" onClick={() => void generate(120)} disabled={generating}>
            生成今日计划
          </button>
        </div>
      ) : null}
      {!loading && !error && plan && plan.items.length > 0 ? (
        <>
          <p className="task-status">
            共 {plan.summary.totalTasks} 项 · 建议总时长 {plan.summary.totalMinutes} 分钟
          </p>
          <div className="score-center-list">
            {visibleItems.slice(0, 3).map((item) => (
              <RecommendationCard key={item.id} item={item} onExplain={explain} onStart={startPractice} />
            ))}
          </div>
          {visibleItems.length > 3 ? (
            <>
              <h4>今日完整建议</h4>
              <div className="score-center-list">
                {visibleItems.slice(3).map((item) => (
                  <RecommendationCard key={item.id} item={item} onExplain={explain} onStart={startPractice} />
                ))}
              </div>
            </>
          ) : null}
        </>
      ) : null}
      <WhyRecommendedDrawer item={explainItem} onClose={() => setExplainItem(null)} />
    </section>
  );
}
