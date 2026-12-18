import type { Subject } from '@kaoyan408/shared';

export interface OnboardingProfile {
  inviteCode: string;
  name: string;
  email: string;
  targetSchool: string;
  examType: string;
  /** 408 目标分（满分 150），不再是 500 总分。 */
  targetScore: string;
  examYear: string;
  currentScore: string;
  weakestSubject: string;
  dataStructureLevel: string;
  operatingSystemLevel: string;
  computerOrganizationLevel: string;
  networkLevel: string;
  dailyStudyTime: string;
  studyMode: string;
}

export interface OnboardingCompletionInput {
  examYear: number;
  targetScore: number;
  currentScore: number;
  remainingDays: number;
  dailyHours: number;
  weakestSubject: Subject;
}

export const ONBOARDING_SUBJECTS: Subject[] = ['数据结构', '计算机组成原理', '操作系统', '计算机网络'];

export const ONBOARDING_PROFILE_KEY = '408-os-onboarding-profile';

const nextExamYear = String(new Date().getFullYear() + 1);

export const emptyOnboardingProfile: OnboardingProfile = {
  inviteCode: '',
  name: '',
  email: '',
  targetSchool: '',
  examType: '11408',
  targetScore: '',
  examYear: nextExamYear,
  currentScore: '',
  weakestSubject: '',
  dataStructureLevel: '基础',
  operatingSystemLevel: '基础',
  computerOrganizationLevel: '基础',
  networkLevel: '基础',
  dailyStudyTime: '2-3 小时',
  studyMode: '理解与练习结合',
};

let draft = { ...emptyOnboardingProfile };

export function clearOnboardingProfile(): void {
  draft = { ...emptyOnboardingProfile };
  try {
    window.localStorage.removeItem(ONBOARDING_PROFILE_KEY);
  } catch {
    // Storage may be disabled. The current draft lives only in memory.
  }
}

export function loadOnboardingProfile(): OnboardingProfile {
  return { ...draft };
}

export function saveOnboardingProfile(profile: OnboardingProfile): void {
  draft = { ...profile, inviteCode: '', email: '', name: '' };
}

/** 学习时间区间取中值；这是安排任务量的估算，不是已验证学习时长。 */
export function dailyHoursFromStudyTime(value: string): number | null {
  if (value === '1 小时以内') return 1;
  if (value === '2-3 小时') return 2.5;
  if (value === '4-6 小时') return 5;
  if (value === '6 小时以上') return 6.5;
  return null;
}

/** 按当年 12 月 20 日（408 初试常见日期）计算剩余天数；不做考试日期猜测之外的推导。 */
export function remainingDaysFromExamYear(value: string, now = new Date()): number | null {
  const year = Number(value);
  if (!Number.isInteger(year) || year < 2025 || year > 2030) return null;
  const examDate = new Date(year, 11, 20, 23, 59, 59, 999);
  const days = Math.ceil((examDate.getTime() - now.getTime()) / 86_400_000);
  return days >= 1 ? days : null;
}

/** 校验注册向导收集的字段能否直接用于 /onboarding/complete；缺项返回 null。 */
export function buildOnboardingCompletionInput(profile: OnboardingProfile): OnboardingCompletionInput | null {
  const examYear = Number(profile.examYear);
  const targetScore = Number(profile.targetScore);
  const currentScore = Number(profile.currentScore);
  const dailyHours = dailyHoursFromStudyTime(profile.dailyStudyTime);
  const remainingDays = remainingDaysFromExamYear(profile.examYear);

  if (!Number.isInteger(examYear)) return null;
  if (!Number.isFinite(targetScore) || targetScore < 60 || targetScore > 150) return null;
  if (!Number.isFinite(currentScore) || currentScore < 0 || currentScore > targetScore) return null;
  if (dailyHours === null || dailyHours < 0.5 || dailyHours > 12) return null;
  if (remainingDays === null) return null;
  if (!ONBOARDING_SUBJECTS.includes(profile.weakestSubject as Subject)) return null;

  return {
    examYear,
    targetScore,
    currentScore,
    remainingDays,
    dailyHours,
    weakestSubject: profile.weakestSubject as Subject,
  };
}
