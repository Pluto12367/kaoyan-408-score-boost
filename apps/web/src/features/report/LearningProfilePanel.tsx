import type { LearningProfile } from '../../api';
import { ModuleResourceMeta, ModuleUnavailable } from '../../components/ModuleResourceState';
import type { ModuleResource } from '../../hooks/moduleResource';

export function LearningProfilePanel({ profile, onRetry }: { profile: ModuleResource<LearningProfile>; onRetry: () => void }) {
  if (!profile.data) return <ModuleUnavailable title="学习档案" resource={profile} onRetry={onRetry} />;
  const data = profile.data;
  return (
    <section className="panel profile-panel">
      <div className="panel-heading">
        <div><p className="eyebrow">学习档案</p><h3>{data.summary.name} 的提分闭环轨迹</h3></div>
        <span>{data.summary.currentStage} · 连续 {data.summary.streakDays} 天</span>
      </div>
      <ModuleResourceMeta resource={profile} onRetry={onRetry} />
      <div className="profile-grid">
        <article><strong>{data.loopStats.practiceSetCount}</strong><span>题组练习</span></article>
        <article><strong>{data.loopStats.stageAssessmentCount}</strong><span>阶段测评</span></article>
        <article><strong>{data.loopStats.reviewedWrongQuestionCount}</strong><span>错题复盘</span></article>
        <article><strong>{data.summary.accuracyRate === null ? '--' : `${data.summary.accuracyRate}%`}</strong><span>客观题正确率{data.summary.accuracyRate === null ? '（insufficient_data）' : ''}</span></article>
      </div>
      <p className="task-status">{data.nextMilestone}</p>
      <div className="profile-insight-list">
        <article><strong>学习状态</strong><span>{data.insights.learningState} · {data.insights.stateReason}</span></article>
        {data.insights.weakPoints[0] ? <article><strong>最弱点</strong><span>{data.insights.weakPoints[0].title}</span></article> : null}
        {data.insights.speedRisks[0] ? <article><strong>速度风险</strong><span>{data.insights.speedRisks[0].title}</span></article> : null}
      </div>
      <div className="timeline-list">
        {data.timeline.slice(0, 3).map((item) => (
          <article key={item.id}><time>{item.date}</time><div><strong>{item.title}</strong><span>{item.summary}</span></div></article>
        ))}
      </div>
    </section>
  );
}
