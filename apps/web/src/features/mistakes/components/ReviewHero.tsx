import { AlertTriangle, CalendarCheck, ClipboardList } from 'lucide-react';
import { GlassCard } from '../../../components/ui';

interface ReviewHeroProps {
  todayDueCount: number;
  overdueCount: number;
  pendingCount: number;
  dueLoading: boolean;
}

export function ReviewHero({ todayDueCount, overdueCount, pendingCount, dueLoading }: ReviewHeroProps) {
  return (
    <GlassCard className="review-center-hero" tone="accent" data-testid="review-center-hero">
      <div className="review-center-hero-copy">
        <p className="eyebrow">智能复盘</p>
        <h2>恢复正在遗忘的知识</h2>
        <p>把今天最值得处理的错题、到期复习和薄弱知识集中到一个清晰的恢复路径里。</p>
        <p className="review-center-note">「已复盘」表示已查看测评结果；未填写错因的题目会显示「待归因」，不会自动算作已解决。</p>
      </div>
      <div className="review-center-hero-metrics" aria-label="复习状态概览">
        <div>
          <CalendarCheck size={17} aria-hidden="true" />
          <span>今日到期</span>
          <strong>{dueLoading ? '…' : todayDueCount}</strong>
        </div>
        <div>
          <AlertTriangle size={17} aria-hidden="true" />
          <span>已逾期</span>
          <strong>{dueLoading ? '…' : overdueCount}</strong>
        </div>
        <div>
          <ClipboardList size={17} aria-hidden="true" />
          <span>待复盘错题</span>
          <strong>{pendingCount}</strong>
        </div>
      </div>
    </GlassCard>
  );
}
