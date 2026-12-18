// LEARNING-LOOP-001 批次 B3 — 教师端「删入口，不删角色」。
// 设计 docs/learning-loop-redesign-2026-12-17.md §2.3（Owner 决策 B2C）。
//
// 决策：移除教师的**内容作者入口**（题库与班级），保留只读的学情报告；
// teacher role 值、TeacherStudentAuthorization 表、teacher_graded /
// teacher_entry / teacher_verified_mock 字符串全部保留不动（零 Schema 变更）。
//
// 为什么保留而不是真删：28 个 API 文件 + 20 个 Web 文件引用 teacher；
// TeacherStudentAuthorization 有 6 个消费方且带 cascade 外键；teacher_graded 是
// PRIMARY 校准层三来源之一（TEACHER_GRADED / RUBRIC_GRADED / REAL_EXAM）。
// 「删入口不删角色」对 B2C 自学与未来 B2B 机构两个方向都兼容。
//
// 深链回退无需新代码：useRoleSectionNavigation.ts:107-109 与 :56 已在
// `isSectionAllowedForRole` 失败时回退到 `defaultRoleSection(role)`。
//
// 钉死：
//   1. 教师导航只剩学情报告；题库与班级入口消失。
//   2. 教师落地页 = report（不是已移除的 teacher 段）。
//   3. 死代码「AI 辅助（建设中）」占位移除（教师导航从未允许 'ai'）。
//   4. 保留清单完好：UserRole、TeacherStudentAuthorization、teacher_graded 等。
//   5. 服务端鉴权不放宽：/teacher/questions 仍然只对 teacher/admin 开放，
//      学生的拒绝路径（403）依赖它。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const NAV = 'apps/web/src/layouts/RoleNavigation.tsx';
const WORKSPACE = 'apps/web/src/features/teacher/TeacherWorkspace.tsx';
const SCHEMA = 'prisma/schema.prisma';

/** 取 teacherItems 数组字面量（到匹配的 `];` 为止）。 */
function teacherItemsBlock(code) {
  const start = code.indexOf('const teacherItems');
  assert.ok(start > -1, 'teacherItems 必须存在');
  const end = code.indexOf('];', start);
  assert.ok(end > start);
  return code.slice(start, end);
}

test('教师导航只剩学情报告，内容作者入口消失', async () => {
  const block = await teacherItemsBlock(await source(NAV));
  assert.ok(block.includes("defaultSection: 'report'"), '学情报告入口必须保留');
  assert.ok(!block.includes('题库与班级'), '题库与班级入口必须移除');
  assert.ok(!/sections:\s*\['teacher'\]/.test(block),
    '教师导航不得再暴露 teacher 段（内容作者）');
});

test('教师落地页为学情报告，不是已移除的作者段', async () => {
  const code = await source(NAV);
  const start = code.indexOf('export function defaultRoleSection');
  const body = code.slice(start, start + 300);
  assert.ok(/role === 'teacher'\)\s*return 'report'/.test(body),
    '教师默认段必须是 report（深链回退依赖它）');
  assert.ok(!/role === 'teacher'\)\s*return 'teacher'/.test(body),
    '教师默认段不得仍是已移除的 teacher 段');
});

test('深链回退机制完好：不允许的段回退到 defaultRoleSection', async () => {
  const code = await source('apps/web/src/features/navigation/useRoleSectionNavigation.ts');
  assert.ok(/isSectionAllowedForRole\(resolvedRole, activeSection\)/.test(code),
    'visibleSection 必须按角色白名单校验');
  assert.ok(/defaultRoleSection\(resolvedRole\)/.test(code), '必须存在回退到默认段');
});

test('死代码「AI 辅助（建设中）」占位分支移除', async () => {
  const code = await source(WORKSPACE);
  // 断言分支结构而非文案：注释里说明"该占位已删除"是允许的。
  assert.ok(!/if \(activeSection === 'ai'\)/.test(code),
    '教师导航从未允许 ai 段，该分支是不可达死代码，必须移除');
  assert.ok(!code.includes('id="teacher-ai"'), '占位区块不得再被渲染');
  assert.ok(!code.includes('ai-placeholder'), '占位样式锚点不得残留');
});

// --------------------------------------------------------- 4. 保留清单

test('保留清单：teacher 角色值仍在 UserRole 类型中', async () => {
  const code = await source('packages/shared/src/domain.ts');
  const start = code.indexOf('UserRole');
  assert.ok(start > -1);
  const region = code.slice(start, start + 200);
  assert.ok(/teacher/.test(region), "UserRole 必须仍包含 'teacher'");
});

test('保留清单：TeacherStudentAuthorization 表与级联关系未被删除', async () => {
  const schema = await source(SCHEMA);
  assert.ok(schema.includes('model TeacherStudentAuthorization'), '授权表必须保留（零 Schema 变更）');
  assert.ok(schema.includes('teacherId'), 'teacherId 外键必须保留');
  assert.ok(schema.includes('@@unique([teacherId, studentId])'), '唯一约束必须保留');
});

test('保留清单：PRIMARY 校准层三来源字符串未被删除', async () => {
  const schema = await source(SCHEMA);
  assert.ok(schema.includes('teacher_graded'), 'teacher_graded 是 PRIMARY 三来源之一，必须保留');
  assert.ok(schema.includes('teacher_entry'), 'teacher_entry 来源值必须保留');
  assert.ok(schema.includes('teacher_verified_mock'), 'teacher_verified_mock 值必须保留');
});

test('保留清单：成果评分端点仍可被 teacher 写入（只删入口，不删能力）', async () => {
  const code = await source('apps/api/src/score-anchor/score-anchor.controller.ts');
  assert.ok(/verify|teacher/i.test(code), '评分验证端点必须保留');
});

// ---------------------------------------------------- 5. 鉴权拒绝路径不放宽

test('服务端鉴权不放宽：题库管理仍只对 teacher/admin 开放（学生 403 依赖它）', async () => {
  const code = await source('apps/api/src/questions/questions.controller.ts');
  const start = code.indexOf('TeacherQuestionsController');
  assert.ok(start > -1, 'TeacherQuestionsController 必须存在');
  // 装饰器写在类声明**之前**，必须一并纳入测量范围。
  const region = code.slice(Math.max(0, start - 300), start + 400);
  assert.ok(/@Roles\([^)]*teacher[^)]*admin[^)]*\)/.test(region),
    '题库管理必须仍然 @Roles(teacher, admin)');
  assert.ok(!/@Roles\([^)]*student[^)]*\)/.test(region),
    '学生不得获得题库管理写权限');
});

test('服务端鉴权不放宽：班级分析仍受授权约束', async () => {
  const code = await source('apps/api/src/study/study.controller.ts');
  assert.ok(code.includes('teacher/class-analytics'), '班级分析端点必须保留');
  const index = code.indexOf('teacher/class-analytics');
  const region = code.slice(Math.max(0, index - 400), index + 200);
  assert.ok(/@Roles\([^)]*teacher[^)]*\)/.test(region), '班级分析必须仍然限制 teacher 角色');
});
