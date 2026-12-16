import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('PRODUCT-REASSESSMENT-001: teacher report is reachable and report is not normalized to test', async () => {
  const navigation = await source('apps/web/src/layouts/RoleNavigation.tsx');
  assert.match(navigation, /\{ id: 'report', label: '学情报告'[^}]*defaultSection: 'report'/);
  assert.doesNotMatch(navigation, /if \(section === 'report'\) return 'test'/);
  assert.match(navigation, /if \(section === 'score-center'\) return 'dashboard'/);
});

test('PRODUCT-REASSESSMENT-001: admin does not render the teacher workspace', async () => {
  const layouts = await source('apps/web/src/layouts/RoleLayouts.tsx');
  const teacherRule = layouts.match(/export function TeacherLayout[\s\S]*?allow=\{\[([^\]]+)\]\}/)?.[1] ?? '';
  assert.match(teacherRule, /'teacher'/);
  assert.doesNotMatch(teacherRule, /'admin'/);
});

test('PRODUCT-REASSESSMENT-001: student primary navigation is five centers plus independent AI entry', async () => {
  const navigation = await source('apps/web/src/layouts/RoleNavigation.tsx');
  const primary = navigation.match(/const studentPrimaryItems: NavigationItem\[\] = \[([\s\S]*?)\];/)?.[1] ?? '';
  assert.deepEqual(
    [...primary.matchAll(/label: '([^']+)'/g)].map((m) => m[1]),
    ['首页', '学习', '训练', '复习', '分析'],
  );
  assert.match(navigation, /AI 助教/);
  assert.match(navigation, /role-navigation-ai/);
});

test('PRODUCT-REASSESSMENT-001: mobile nav uses five columns and has no overflow grid for 8 tabs', async () => {
  const styles = await source('apps/web/src/styles.css');
  const bottomNavRule = styles.match(/\.bottom-nav \{[\s\S]*?grid-template-columns: repeat\((\d+),/)?.[1];
  assert.equal(bottomNavRule, '5');
  assert.doesNotMatch(styles, /\.bottom-nav \{[\s\S]*repeat\(6,/);
});

test('PRODUCT-REASSESSMENT-001: center tabs expose learning/practice/review/analysis children', async () => {
  const navigation = await source('apps/web/src/layouts/RoleNavigation.tsx');
  assert.match(navigation, /plan: '学习计划'/);
  assert.match(navigation, /question: '题库训练'/);
  assert.match(navigation, /'real-exam': '真题训练'/);
  assert.match(navigation, /test: '阶段测评'/);
  assert.match(navigation, /'wrong-book': '错题本'/);
  assert.match(navigation, /'memory-card': '记忆卡'/);
  assert.match(navigation, /report: '学情分析'/);
  const sections = await source('apps/web/src/features/student/StudentSections.tsx');
  assert.match(sections, /student-center-tabs/);
  assert.match(sections, /visibleSection === 'plan'/);
});
