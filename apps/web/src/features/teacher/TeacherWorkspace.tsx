import type { TeacherClassAnalytics } from '../../api';
import { ModuleInlineUnavailable, ModuleResourceMeta } from '../../components/ModuleResourceState';
import type { ModuleResource } from '../../hooks/moduleResource';

/**
 * 教师端工作区 —— 只剩只读的班级学情报告。
 *
 * LEARNING-LOOP-001 B3（Owner 决策 B2C「删入口，不删角色」）清理完成后的形态：
 *
 *   • **已删除**：内容作者界面（新增考点/题目、筛选、编辑、删除、生成专项卷、
 *     开始答卷、提交试卷、AI 变式生成与确认）。它在实现上一直是硬编码 demo
 *     payload（`createdBy: 'teacher-001'`、固定「Cache 命中率」题、固定「存储系统
 *     专项卷」），从未真正可用。内容审核/录题统一由管理员「内容审核 / 题库文档导入」
 *     承担。
 *   • 教师端因此只剩一个页面，不再需要 `activeSection` 分支（导航只允许 report，
 *     其余段由 useRoleSectionNavigation 回退）。
 *   • **保留不动**：`teacher` 角色值、`TeacherStudentAuthorization` 表、`teacher_graded`
 *     / `teacher_entry` / `teacher_verified_mock` 来源字符串、服务端 `/teacher/*`
 *     端点的角色鉴权（学生 403 依赖它）。零 Schema 变更。
 */
interface TeacherWorkspaceProps {
  classAnalytics: ModuleResource<TeacherClassAnalytics>;
  onRetryClassAnalytics: () => void;
}

export function TeacherWorkspace({ classAnalytics, onRetryClassAnalytics }: TeacherWorkspaceProps) {
  const data = classAnalytics.data;

  const classAnalyticsPanel = data ? (
    <div className="class-analytics-panel">
      <div className="class-analytics-heading">
        <div><p className="eyebrow">班级学情分析</p><h3>{data.className}</h3></div>
        <span>更新于 {new Date(data.generatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
      </div>
      <ModuleResourceMeta resource={classAnalytics} onRetry={onRetryClassAnalytics} />
      {data.overview.studentCount === 0 ? (
        <p className="empty-state">暂未授权学生：请在管理端"用户管理 → 教师授权"中为学生配置本教师。</p>
      ) : null}
      <div className="class-analytics-grid">
        <article><strong>{data.overview.studentCount}</strong><span>班级学生</span></article>
        <article><strong>{data.overview.averageAccuracyRate}%</strong><span>平均正确率</span></article>
        <article><strong>{data.overview.averageCompletionRate}%</strong><span>任务完成率</span></article>
        <article><strong>{data.overview.pendingWrongQuestionCount}</strong><span>待复盘错题</span></article>
      </div>
      <div className="class-analytics-columns">
        <div>
          <strong>四科薄弱分布</strong>
          <div className="subject-weakness-list">
            {data.subjectWeakness.map((item) => (
              <article key={item.subject}>
                <div><span>{item.subject}</span><small>掌握度 {item.averageMastery}% · 薄弱点 {item.weakPointCount}</small></div>
                <p>{item.recommendation}</p>
              </article>
            ))}
          </div>
        </div>
        <div>
          <strong>风险学生</strong>
          <div className="risk-student-list">
            {data.atRiskStudents.map((item) => (
              <article key={item.userId}>
                <span>{item.name} · {item.riskType}</span>
                <p>{item.reason}</p>
                <small>{item.nextAction}</small>
              </article>
            ))}
          </div>
        </div>
      </div>
      <div className="weak-point-teaching-list">
        {data.weakKnowledgePoints.slice(0, 3).map((item) => (
          <article key={item.knowledgePointId}>
            <strong>{item.title}</strong>
            <span>{item.subject} · 正确率 {item.accuracyRate}% · 错题 {item.wrongCount}</span>
            <p>{item.recommendedAction}</p>
          </article>
        ))}
      </div>
      <div className="teaching-actions">{data.teachingActions.map((action) => <span key={action}>{action}</span>)}</div>
    </div>
  ) : (
    <ModuleInlineUnavailable title="班级学情" resource={classAnalytics} onRetry={onRetryClassAnalytics} />
  );

  return (
    <section id="teacher-report" className="panel teacher-panel">
      <div className="panel-heading">
        <div><p className="eyebrow">教师端 · 学情报告</p><h3>班级学情报告</h3></div>
        <div className="panel-actions">
          <button type="button" className="secondary-action" onClick={onRetryClassAnalytics}>刷新报告</button>
        </div>
      </div>
      <p className="task-status">基于授权学生的练习、错题与测评数据生成，数据以班级学情接口为准。</p>
      {classAnalyticsPanel}
    </section>
  );
}
