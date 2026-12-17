import { ArrowUpRight } from 'lucide-react';
import { AIVisual } from './AIVisual';

export function LoginHero({ registration = false }: { registration?: boolean }) {
  return (
    <div className="auth-product-hero">
      <div className="auth-product-mark">
        <span className="auth-product-logo">408</span>
        <div>
          <strong>计算机考研提分系统</strong>
          <small>专注学习 · 稳步提分</small>
        </div>
        <ArrowUpRight size={18} aria-hidden="true" />
      </div>

      <div className="auth-product-copy">
        <p className="auth-product-kicker">{registration ? '你的学习空间即将创建' : '专注学习 · 稳步提分'}</p>
        <h1 aria-label="计算机考研 408 提分系统">计算机考研 408<br />提分系统</h1>
        <p>{registration ? '目标、节奏与起点会成为后续计划的依据，注册后再完成入学诊断。' : '从诊断、计划、练习到复盘，按你的真实学习记录安排下一步。'}</p>
      </div>


      <AIVisual />
      {registration ? <div className="auth-learning-pillars"><span>知识体系</span><span>学习计划</span><span>AI 教练</span></div> : null}
    </div>
  );
}
