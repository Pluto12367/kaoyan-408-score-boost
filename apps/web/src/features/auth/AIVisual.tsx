import { BrainCircuit, DatabaseZap, Network, Sparkles } from 'lucide-react';

export function AIVisual() {
  return (
    <div className="auth-ai-visual" aria-hidden="true">
      <div className="auth-ai-plane" />
      <div className="auth-ai-orbit auth-ai-orbit-outer" />
      <div className="auth-ai-orbit auth-ai-orbit-inner" />
      <span className="auth-ai-path auth-ai-path-one" />
      <span className="auth-ai-path auth-ai-path-two" />
      <span className="auth-ai-path auth-ai-path-three" />
      <div className="auth-ai-core">
        <BrainCircuit size={34} strokeWidth={1.6} />
        <span>AI 核心</span>
      </div>
      <div className="auth-ai-node auth-ai-node-state"><DatabaseZap size={18} /><span>学习状态</span></div>
      <div className="auth-ai-node auth-ai-node-map"><Network size={18} /><span>知识地图</span></div>
      <div className="auth-ai-node auth-ai-node-plan"><Sparkles size={18} /><span>自适应计划</span></div>
      <div className="auth-ai-readout">
        <span>考试</span>
        <strong>408</strong>
        <i />
      </div>
    </div>
  );
}
