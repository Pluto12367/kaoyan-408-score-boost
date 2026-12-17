import { Activity, BookOpenCheck, Brain, ClipboardCheck, ClipboardList, Home, Layers, Target, Upload, ShieldCheck, type LucideIcon } from 'lucide-react';
import type { UserRole } from '@kaoyan408/shared';

export type RoleSection =
  | 'dashboard'
  | 'plan'
  | 'score-center'
  | 'knowledge-catalog'
  | 'question'
  | 'real-exam'
  | 'mock-exam'
  | 'memory-card'
  | 'card-admin'
  | 'wrong-book'
  | 'report'
  | 'test'
  | 'ai'
  | 'admin'
  | 'review'
  | 'config'
  | 'teacher'
  | 'question-import';

interface NavigationItem {
  id: string;
  label: string;
  icon: LucideIcon;
  defaultSection: RoleSection;
  sections: RoleSection[];
}

interface RoleNavigationProps {
  role?: UserRole;
  activeSection: RoleSection;
  onNavigate: (section: RoleSection) => void;
}

const adminItems: NavigationItem[] = [
  { id: 'admin', label: '数据看板', icon: Activity, defaultSection: 'admin', sections: ['admin'] },
  { id: 'review', label: '内容审核', icon: ShieldCheck, defaultSection: 'review', sections: ['review'] },
  { id: 'card-admin', label: '记忆卡管理', icon: Layers, defaultSection: 'card-admin', sections: ['card-admin'] },
  { id: 'config', label: '系统配置', icon: ClipboardCheck, defaultSection: 'config', sections: ['config'] },
  { id: 'teacher', label: '用户与授权', icon: ClipboardList, defaultSection: 'teacher', sections: ['teacher'] },
  { id: 'question-import', label: '题库文档导入', icon: Upload, defaultSection: 'question-import', sections: ['question-import'] },
];

/**
 * LEARNING-LOOP-001 B3（Owner 决策 B2C「删入口，不删角色」）：
 * 教师的**内容作者入口**（原「题库与班级」）已移除 —— 录题在实现上一直是硬编码
 * demo payload，从未真正可用；内容审核/录题统一由管理员「内容审核 / 题库文档导入」
 * 承担。保留只读的学情报告，因为它是教师唯一无害且真实可用的能力。
 *
 * 注意：`teacher` 角色值、TeacherStudentAuthorization 表、teacher_graded 等
 * 字符串**全部保留**（零 Schema 变更）。此处只移除入口。
 */
const teacherItems: NavigationItem[] = [
  { id: 'report', label: '学情报告', icon: Target, defaultSection: 'report', sections: ['report'] },
];

const studentPrimaryItems: NavigationItem[] = [
  { id: 'home', label: '首页', icon: Home, defaultSection: 'dashboard', sections: ['dashboard'] },
  { id: 'learn', label: '学习', icon: BookOpenCheck, defaultSection: 'knowledge-catalog', sections: ['knowledge-catalog', 'plan'] },
  { id: 'practice', label: '训练', icon: ClipboardCheck, defaultSection: 'question', sections: ['question', 'real-exam', 'test', 'mock-exam'] },
  { id: 'review', label: '复习', icon: ShieldCheck, defaultSection: 'wrong-book', sections: ['wrong-book', 'memory-card'] },
  { id: 'analytics', label: '分析', icon: Target, defaultSection: 'report', sections: ['report'] },
];

const studentBottomItems = studentPrimaryItems;

const studentCompatSections: RoleSection[] = [
  'dashboard',
  'plan',
  'score-center',
  'knowledge-catalog',
  'question',
  'real-exam',
  'mock-exam',
  'memory-card',
  'wrong-book',
  'report',
  'test',
  'ai',
];

export function defaultRoleSection(role: UserRole = 'student'): RoleSection {
  if (role === 'admin') return 'admin';
  // B3：教师落地到只读的学情报告。旧深链 #/teacher 会被
  // useRoleSectionNavigation 的 isSectionAllowedForRole 回退到这里。
  if (role === 'teacher') return 'report';
  return 'dashboard';
}

export function normalizeRoleSection(section: RoleSection): RoleSection {
  if (section === 'score-center') return 'dashboard';
  return section;
}

const sectionLabels: Partial<Record<RoleSection, string>> = {
  dashboard: '学习概览',
  'score-center': '成绩中心',
  'knowledge-catalog': '知识目录',
  plan: '学习计划',
  question: '题库训练',
  'real-exam': '真题训练',
  test: '阶段测评',
  'mock-exam': '模拟考试',
  'wrong-book': '错题本',
  'memory-card': '记忆卡',
  report: '学情分析',
};

export function studentCenterTabsFor(section: RoleSection): { section: RoleSection; label: string }[] {
  const group = studentPrimaryItems.find((item) => item.sections.includes(section));
  if (!group || group.sections.length <= 1) return [];
  return group.sections.map((child) => ({
    section: child,
    label: sectionLabels[child] ?? child,
  }));
}

export function isSectionAllowedForRole(role: UserRole = 'student', section: RoleSection) {
  if (role === 'student') return studentCompatSections.includes(section);
  return navigationItemsForRole(role).some((item) => item.sections.includes(section));
}

export function navigationItemsForRole(role: UserRole = 'student') {
  if (role === 'admin') return adminItems;
  if (role === 'teacher') return teacherItems;
  return studentPrimaryItems;
}

function isItemActive(item: NavigationItem, activeSection: RoleSection) {
  return item.sections.includes(activeSection);
}

const roleNames: Record<UserRole, string> = {
  student: '学生',
  teacher: '教师',
  admin: '管理员',
};

export function RoleNavigation({ role = 'student', activeSection, onNavigate }: RoleNavigationProps) {
  const resolvedRole = role ?? 'student';
  const items = navigationItemsForRole(resolvedRole);

  return (
    <nav className="role-navigation" aria-label={`${roleNames[resolvedRole] ?? '学生'}功能导航`}>
      {items.map((item) => {
        const Icon = item.icon;
        const active = isItemActive(item, activeSection);
        return (
          <button
            key={item.id}
            type="button"
            className={active ? 'active' : ''}
            aria-current={active ? 'page' : undefined}
            onClick={() => onNavigate(item.defaultSection)}
          >
            <Icon size={18} />
            {item.label}
          </button>
        );
      })}
      {resolvedRole === 'student' ? (
        <button
          type="button"
          className={`role-navigation-ai${activeSection === 'ai' ? ' active' : ''}`}
          aria-current={activeSection === 'ai' ? 'page' : undefined}
          onClick={() => onNavigate('ai')}
        >
          <Brain size={18} />
          AI 助教
        </button>
      ) : null}
    </nav>
  );
}

export function StudentBottomNav({
  role = 'student',
  activeSection,
  onNavigate,
}: RoleNavigationProps) {
  if ((role ?? 'student') !== 'student') return null;

  return (
    <nav className="bottom-nav" aria-label="移动端导航">
      {studentBottomItems.map((item) => {
        const Icon = item.icon;
        const active = isItemActive(item, activeSection);
        return (
          <button
            key={item.id}
            type="button"
            className={active ? 'active' : ''}
            aria-current={active ? 'page' : undefined}
            onClick={() => onNavigate(item.defaultSection)}
          >
            <Icon size={20} />
            {item.label}
          </button>
        );
      })}
    </nav>
  );
}
