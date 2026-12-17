import type { AssessmentHistory } from '../../api';
import { ModuleResourceMeta, ModuleUnavailable } from '../../components/ModuleResourceState';
import type { ModuleResource } from '../../hooks/moduleResource';

export function AssessmentHistoryPanel({ history, onRetry }: { history: ModuleResource<AssessmentHistory>; onRetry: () => void }) {
  if (!history.data) return <ModuleUnavailable id="assessment-history" title="模拟考试历史" resource={history} onRetry={onRetry} />;
  const data = history.data;
  return (
    <section id="assessment-history" className="panel assessment-history-panel">
      <div className="panel-heading">
        <div><p className="eyebrow">模拟考试</p><h3>最近模拟考试与复盘建议</h3></div>
        <span>{data.summary.improvementText}</span>
      </div>
      <ModuleResourceMeta resource={history} onRetry={onRetry} />
      <p className="muted" role="note">历史记录沿用旧汇总口径（可能包含主观自评），不代表纯客观正确率；新提交的纯主观试卷不写入数值历史。</p>
      <div className="assessment-history-summary">
        <article><strong>{data.summary.attemptCount}</strong><span>最近模拟考试</span></article>
        <article><strong>{data.items.length ? data.summary.bestScore : '--'}</strong><span>最高得分</span></article>
        <article><strong>{data.items.length ? `${data.summary.latestAccuracyRate}%` : '--'}</strong><span>最近模拟考试客观正确率</span></article>
        <article><strong>{data.items[0]?.unansweredCount ?? 0}</strong><span>最近未答</span></article>
      </div>
      {data.items.length ? (
        <div className="assessment-history-list">
          {data.items.slice(0, 4).map((item, index) => (
            <article key={item.id} className={index === 0 ? 'latest' : ''}>
              <div><strong>{item.title}</strong><span>{new Date(item.submittedAt).toLocaleDateString('zh-CN')} · 用时 {Math.round(item.elapsedSec / 60)} 分钟 · 未答 {item.unansweredCount} 题</span></div>
              <div className="assessment-score"><strong>{item.score}/{item.totalScore}</strong><span>旧口径正确率 {item.accuracyRate}%（可能含自评）</span></div>
              <p>薄弱点：{item.weakPointTitle}</p><small>{item.reviewSuggestion}</small>
            </article>
          ))}
        </div>
      ) : <p className="empty-state">完成一套模拟卷后，这里会沉淀得分、耗时、薄弱点和下一步复盘建议。</p>}
    </section>
  );
}
