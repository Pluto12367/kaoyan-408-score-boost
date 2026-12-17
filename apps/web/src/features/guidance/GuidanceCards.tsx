import { useMemo, useState, type ReactNode } from 'react';
import type {
  BehaviorSignal,
  GuidanceStatement,
  HowGuidance,
  NextActionSpec,
  PriorityReasonDetail,
  TodayMissionContract,
  VerificationView,
} from '@kaoyan408/shared';
import {
  AI_BOUNDARY_NOTE,
  LEARNING_CONTRACT,
  MASTERY_BOUNDARY_NOTE,
  PRIORITY_SCORE_NOTE,
  STATEMENT_KIND_LABEL,
} from '@kaoyan408/shared';
import type { RoleSection } from '../../layouts/RoleNavigation';
import './guidance.css';

/**
 * G1.2 / G1.3 / G1.4 / G1.5 / G1.6 — the guidance surface.
 *
 * Two rules govern every component here:
 *   1. Nothing is a toast. Every card either explains and offers a real,
 *      clickable entry point, or it does not render at all (task §7/§9).
 *   2. Every sentence carries its statement kind, so an inference can never be
 *      read as an observation (task §19).
 */

function StatementLine({ line }: { line: GuidanceStatement }) {
  return (
    <p className={`gd-statement gd-statement-${line.kind.toLowerCase()}`}>
      <span className="gd-kind">{STATEMENT_KIND_LABEL[line.kind]}</span>
      {line.text}
    </p>
  );
}

/**
 * G1 Release Hardening (owner decision A1, EVIDENCED_REASON-only).
 *
 * Only evidenced reasons may appear under 「为什么推荐」. Inferred reasons are
 * real statistics about the exam — useful, but not observations about this
 * student — so they render under an explicit label that says so, and contextual
 * facts stay as the situation rather than as a cause.
 */
function ReasonList({ reasons, sortingFactors, contextFacts }: {
  reasons: readonly PriorityReasonDetail[];
  sortingFactors?: readonly PriorityReasonDetail[];
  contextFacts: readonly PriorityReasonDetail[];
}) {
  const inferred = sortingFactors ?? [];
  if (reasons.length === 0 && contextFacts.length === 0 && inferred.length === 0) return null;
  return (
    <div className="gd-reasons">
      {reasons.length > 0 ? (
        <>
          <p className="gd-label">为什么推荐（你的学习证据）</p>
          <ul className="gd-reason-list">
            {reasons.map((reason) => (
              <li key={reason.code} className="gd-reason gd-reason-evidenced_reason">
                {reason.statement || reason.code}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {inferred.length > 0 ? (
        <>
          <p className="gd-label">排序参考（考试统计，不是你的学习证据）</p>
          <ul className="gd-reason-list gd-sorting-list">
            {inferred.map((factor) => (
              <li key={factor.code} className="gd-sorting">{factor.statement || factor.code}</li>
            ))}
          </ul>
        </>
      ) : null}
      {contextFacts.length > 0 ? (
        <>
          <p className="gd-label">当前情况</p>
          <ul className="gd-reason-list gd-context-list">
            {contextFacts.map((fact) => (
              <li key={fact.code} className="gd-context">{fact.statement || fact.code}</li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

function NextButton({ next, reason, onNavigate, onAccept, testId }: {
  next: NextActionSpec;
  reason: string;
  onNavigate: (section: RoleSection) => void;
  onAccept?: () => void;
  testId?: string;
}) {
  return (
    <div className="gd-next">
      <button
        type="button"
        className="primary-action gd-next-button"
        data-testid={testId}
        onClick={() => {
          onAccept?.();
          onNavigate(next.section);
        }}
      >
        {next.label}
      </button>
      <p className="gd-next-reason">{reason}</p>
    </div>
  );
}

// ------------------------------------------------------------- G1.2 TODAY

/** LEARNING-LOOP-001 B2-c：学习就绪状态的中文标签（纯展示，判定在 shared）。 */
const READINESS_STATE_LABEL: Record<string, string> = {
  STUCK: '当前这道题卡住了',
  NO_BASELINE: '系统还不认识你',
  NO_PLAN_TODAY: '今天还没有计划',
  REVIEW_DUE: '有到期复习',
  NEAR_EXAM: '临近考试',
  PRESCRIPTION: '有可执行的训练阶梯',
  HAS_TASK: '有待办任务',
  ALL_DONE: '今天够了',
};

export interface PrimaryLearningActionCardProps {
  contract: TodayMissionContract;
  onNavigate: (section: RoleSection) => void;
  onStart?: () => void;
  onDismiss?: () => void;
  progressText?: string | null;
  /**
   * LEARNING-LOOP-001 B1-a：主行动的「依据层」插槽。渲染在 CTA 与 NEXT 之后，
   * 由调用方以原生 <details> 承载（渐进披露，零 JS 状态）。它解释主行动，
   * 不与主行动竞争按钮层级——因此插槽内不得出现 primary-action。
   */
  evidenceSlot?: ReactNode;
}

/**
 * The single primary learning action for today (task §4/§5, owner decision A4).
 * It is the only element on the home screen allowed to carry a filled primary
 * button for "start learning"; every other surface is demoted to Secondary or
 * Context by StudentHome.
 */
export function PrimaryLearningActionCard({
  contract, onNavigate, onStart, onDismiss, progressText, evidenceSlot,
}: PrimaryLearningActionCardProps) {
  const task = contract.what;
  const onboardingGate = !task
    && contract.readiness?.state === 'NO_BASELINE'
    && contract.readiness.evidenceRefs.includes('onboardingOutstanding');
  const next = onboardingGate
    ? {
        ...contract.next,
        label: '完成入学诊断',
        section: 'test' as const,
        reason: '完成诊断后，系统才能按你的实际水平安排计划与复习。',
      }
    : contract.next;
  return (
    <section className="gd-primary panel" aria-label="今天的主行动" data-testid="primary-learning-action">
      <div className="gd-primary-head">
        <div>
          <p className="eyebrow">今天的主行动</p>
          <h3>{task ? task.title : onboardingGate ? '先完成入学诊断' : '今天还没有可执行的任务'}</h3>
        </div>
        <div className="gd-primary-head-right">
          <span className="gd-today">{contract.today}</span>
          {onDismiss ? (
            <button type="button" className="gd-dismiss" aria-label="收起主行动说明" onClick={onDismiss}>收起说明</button>
          ) : null}
        </div>
      </div>

      {task ? (
        <>
          <p className="gd-primary-meta">
            {task.subject}{task.chapter ? ` · ${task.chapter}` : ''}{contract.time ? ` · ${contract.time}` : ''}
            {progressText ? ` · ${progressText}` : ''}
          </p>

          <ReasonList reasons={contract.why} sortingFactors={contract.sortingFactors} contextFacts={contract.context} />
          {!contract.whySufficient && contract.insufficientNote ? (
            <p className="gd-insufficient">{contract.insufficientNote}</p>
          ) : null}

          <div className="gd-verify">
            <p className="gd-label">做完之后系统会怎么验证</p>
            <p className="gd-verify-text">{contract.verify}</p>
          </div>

          {onStart ? (
            <button type="button" className="primary-action gd-start" onClick={onStart} data-testid="primary-action-start">
              开始这一步
            </button>
          ) : null}
        </>
      ) : (
        <div className="gd-primary-empty">
          {/* LEARNING-LOOP-001 B2-c：今天没有可执行任务时，用状态机判定给出
              正面指引，而不是一片空白。零作答的新学生此前正是看到空白主行动位。 */}
          <p className="gd-primary-meta">
            {contract.readiness ? contract.readiness.reason : '系统不会为了填满页面而给你安排一个任务。'}
          </p>
          {contract.readiness ? (
            <p
              className="gd-readiness-state"
              data-testid={`readiness-state-${contract.readiness.state}`}
            >
              <small>当前状态：{READINESS_STATE_LABEL[contract.readiness.state]}</small>
            </p>
          ) : null}
        </div>
      )}

      <NextButton next={next} reason={contract.nextReason} onNavigate={onNavigate} />
      {evidenceSlot}
      <p className="gd-boundary">{contract.boundary}</p>
    </section>
  );
}

// --------------------------------------------------------- G1.3 FIRST USE

export function ContextualHowCard({ guide, onDismiss }: { guide: HowGuidance; onDismiss: () => void }) {
  return (
    <section className="gd-how panel" aria-label="使用说明" data-testid={`how-${guide.featureKey}`}>
      <div className="gd-how-head">
        <div>
          <p className="eyebrow">第一次用到，先说明一下</p>
          <h3>{guide.title}</h3>
        </div>
        <button type="button" className="gd-dismiss" onClick={onDismiss}>知道了</button>
      </div>
      <StatementLine line={{ kind: 'FACT', text: guide.why }} />
      <p className="gd-label">怎么做才算做对</p>
      <ul className="gd-how-steps">
        {guide.how.map((step) => <li key={step}>{step}</li>)}
      </ul>
      <StatementLine line={{ kind: 'FACT', text: guide.after }} />
    </section>
  );
}

// ------------------------------------------------------- G1.4 VERIFICATION

export function VerificationBanner({
  view, onNavigate, onDismiss,
}: { view: VerificationView; onNavigate: (section: RoleSection) => void; onDismiss?: () => void }) {
  return (
    <section className="gd-verify-banner panel" aria-label="本次结果如何被验证" data-testid="verification-banner">
      <div className="gd-verify-banner-head">
        <h4>{view.heading}</h4>
        <span className="gd-kind">结果解读</span>
        {onDismiss ? <button type="button" className="gd-dismiss" onClick={onDismiss}>关闭</button> : null}
      </div>
      {view.facts.map((line) => <StatementLine key={line.text} line={line} />)}
      {view.meaning.map((line) => <StatementLine key={line.text} line={line} />)}
      <NextButton next={view.next} reason={view.nextReason} onNavigate={onNavigate} testId="verification-next" />
      <p className="gd-boundary">{view.boundary}</p>
    </section>
  );
}

// ---------------------------------------------------------- G1.6 GUARDRAIL

export function GuardrailCard({
  signal, onNavigate, onAccept, onDismiss,
}: {
  signal: BehaviorSignal;
  onNavigate: (section: RoleSection) => void;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section
      className={`gd-guardrail panel gd-guardrail-${signal.priority.toLowerCase()}`}
      aria-label="学习方式提醒"
      data-testid={`guardrail-${signal.id}`}
    >
      <div className="gd-guardrail-head">
        <h4>{signal.title}</h4>
        <button type="button" className="gd-dismiss" onClick={onDismiss}>不再提示</button>
      </div>
      <StatementLine line={signal.fact} />
      <StatementLine line={signal.inference} />
      {expanded ? (
        <p className="gd-guardrail-verify"><span className="gd-kind">怎么算改好了</span>{signal.verification}</p>
      ) : (
        <button type="button" className="gd-link" onClick={() => setExpanded(true)}>怎么算改好了？</button>
      )}
      <NextButton
        next={signal.action}
        reason={signal.verification}
        onNavigate={onNavigate}
        onAccept={onAccept}
        testId={`guardrail-action-${signal.id}`}
      />
    </section>
  );
}

// ------------------------------------------------------- LEARNING CONTRACT

export function LearningContractCard({ onAccept }: { onAccept: () => void }) {
  return (
    <section className="gd-contract panel" aria-label="408 提分系统使用约定" data-testid="learning-contract">
      {/* O-4（D-F 批准 2026-09-28）：默认折叠（原生 details/summary，零 JS 状态）——新用户第一屏不被长文占用。 */}
      <details className="gd-contract-details">
        <summary className="gd-contract-head">
          <div>
            <p className="eyebrow">开始之前</p>
            <h3>这套系统的 7 条使用约定</h3>
          </div>
        </summary>
        <ol className="gd-contract-list">
          {LEARNING_CONTRACT.map((line) => (
            <li key={line.text} className={`gd-contract-line gd-statement-${line.kind.toLowerCase()}`}>
              <span className="gd-kind">{STATEMENT_KIND_LABEL[line.kind]}</span>
              {line.text}
              <small className="gd-contract-hint">可以在「{line.evidenceHint}」核对</small>
            </li>
          ))}
        </ol>
        <button
          type="button"
          className="primary-action"
          onClick={(event) => {
            onAccept();
            const details = event.currentTarget.closest('details');
            if (details) details.open = false;
          }}
          data-testid="learning-contract-accept"
        >
          开始使用
        </button>
      </details>
    </section>
  );
}

// --------------------------------------------------------------- boundaries

/** Small reusable boundary note so the discipline is not retyped per surface. */
export function BoundaryNote({ kind }: { kind: 'mastery' | 'ai' | 'priority' }) {
  const text = kind === 'mastery' ? MASTERY_BOUNDARY_NOTE : kind === 'ai' ? AI_BOUNDARY_NOTE : PRIORITY_SCORE_NOTE;
  return <p className="gd-boundary">{text}</p>;
}

/** Renders the FACT/INFERENCE/... chips a caller already computed. */
export function StatementStack({ lines }: { lines: readonly GuidanceStatement[] }) {
  const memo = useMemo(() => lines, [lines]);
  return <>{memo.map((line) => <StatementLine key={line.text} line={line} />)}</>;
}

export type { ReactNode };
