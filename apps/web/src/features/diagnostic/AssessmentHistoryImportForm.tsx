import { useState } from 'react';
import { importAssessmentHistory } from '../../api/endpoints/dashboard';

/**
 * LEARNING-LOOP-001 B1-b — 评估历史成绩录入（可复用表单）。
 *
 * 从 DiagnosticSummary 抽出，因为它不再只是「入学诊断的可选附属」：在教师端
 * 「删入口不删角色」方案下 TEACHER_GRADED 不再可用，学生自行录入的真实成绩
 * 成为 PRIMARY 校准层最现实的来源，必须在模考之后也显眼可达。
 *
 * 边界（RULE-08）：只写 AssessmentHistory（评估历史）。不写 ScoreOutcome、不改
 * 掌握度、不自称 `real_exam` —— 一次系统内模考是不是真实考试由后端与 Owner
 * 裁定，前端不得替它声明。
 */
export function AssessmentHistoryImportForm({
  heading = '历史成绩导入（可选）',
  hint = '把之前的模拟考/测验成绩录进来，报告趋势会与当前备考水平对比。',
}: { heading?: string; hint?: string } = {}) {
  const [historyTitle, setHistoryTitle] = useState('');
  const [historyScore, setHistoryScore] = useState('');
  const [historyTotal, setHistoryTotal] = useState('');
  const [historyStatus, setHistoryStatus] = useState('');
  const [importing, setImporting] = useState(false);

  async function handleImportHistory() {
    const score = Number(historyScore);
    const totalScore = Number(historyTotal);
    const title = historyTitle.trim();
    if (!title) {
      setHistoryStatus('请填写考试/测验名称。');
      return;
    }
    if (!Number.isFinite(totalScore) || totalScore <= 0) {
      setHistoryStatus('总分必须是大于 0 的数字。');
      return;
    }
    if (!Number.isFinite(score) || score < 0 || score > totalScore) {
      setHistoryStatus('得分必须在 0 到总分之间。');
      return;
    }
    setImporting(true);
    setHistoryStatus('');
    try {
      await importAssessmentHistory({ title, score, totalScore });
      setHistoryStatus(`已导入：${title}（${score}/${totalScore}）。评估历史已更新，趋势会与当前水平对比。`);
      setHistoryTitle('');
      setHistoryScore('');
      setHistoryTotal('');
    } catch (error) {
      setHistoryStatus(error instanceof Error ? error.message : '历史成绩导入失败，请重试。');
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="history-import">
      <h4>{heading}</h4>
      <p className="muted">{hint}</p>
      <div className="history-import-fields">
        <input
          type="text"
          placeholder="考试/测验名称（如：暑期模考）"
          value={historyTitle}
          onChange={(event) => setHistoryTitle(event.target.value)}
        />
        <input
          type="number"
          min={0}
          placeholder="得分"
          value={historyScore}
          onChange={(event) => setHistoryScore(event.target.value)}
        />
        <input
          type="number"
          min={1}
          placeholder="总分（如 150）"
          value={historyTotal}
          onChange={(event) => setHistoryTotal(event.target.value)}
        />
        <button
          type="button"
          className="secondary-action"
          disabled={importing}
          onClick={() => void handleImportHistory()}
        >
          {importing ? '导入中...' : '导入成绩'}
        </button>
      </div>
      {historyStatus ? <p className="task-status">{historyStatus}</p> : null}
    </div>
  );
}
