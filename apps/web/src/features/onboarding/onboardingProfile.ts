export interface OnboardingProfile {
  inviteCode: string;
  name: string;
  email: string;
  targetSchool: string;
  examType: string;
  targetScore: string;
  dataStructureLevel: string;
  operatingSystemLevel: string;
  computerOrganizationLevel: string;
  networkLevel: string;
  dailyStudyTime: string;
  studyMode: string;
}

export const ONBOARDING_PROFILE_KEY = '408-os-onboarding-profile';

export const emptyOnboardingProfile: OnboardingProfile = {
  inviteCode: '', name: '', email: '', targetSchool: '', examType: '11408', targetScore: '',
  dataStructureLevel: '基础', operatingSystemLevel: '基础', computerOrganizationLevel: '基础', networkLevel: '基础',
  dailyStudyTime: '2-3 小时', studyMode: '理解与练习结合',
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
