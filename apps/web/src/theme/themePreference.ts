/**
 * 界面主题偏好：Light（默认）/ Dark / 跟随系统。
 *
 * 旧版本 A/B/C/D 仅作为兼容映射，不再作为独立视觉主题扩展；
 * CSS 仍使用稳定的 data-theme 值（c 浅色 / a 深色），避免大范围样式重写。
 */

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type LegacyThemeVariant = 'a' | 'b' | 'c' | 'd';
export type CssTheme = 'a' | 'c';

export const DEFAULT_THEME: ThemePreference = 'light';
export const THEME_STORAGE_KEY = 'kaoyan408:theme';

export interface ThemeOption {
  value: ThemePreference;
  label: string;
}

export const THEME_OPTIONS: ThemeOption[] = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' },
];

const ALLOWED_PREFERENCES: readonly ThemePreference[] = ['light', 'dark', 'system'];
const LEGACY_MAP: Record<LegacyThemeVariant, ThemePreference> = {
  a: 'dark',
  b: 'light',
  c: 'light',
  d: 'light',
};

export function isThemeVariant(value: unknown): value is ThemePreference {
  return typeof value === 'string' && (ALLOWED_PREFERENCES as readonly string[]).includes(value);
}

export function parseThemePreference(value: unknown): ThemePreference | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if ((ALLOWED_PREFERENCES as readonly string[]).includes(normalized)) {
    return normalized as ThemePreference;
  }
  if (normalized in LEGACY_MAP) return LEGACY_MAP[normalized as LegacyThemeVariant];
  return null;
}

export function readStoredTheme(storage: Pick<Storage, 'getItem'> | null): ThemePreference | null {
  if (!storage) return null;
  try {
    return parseThemePreference(storage.getItem(THEME_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function resolveInitialTheme(storage: Pick<Storage, 'getItem'> | null): ThemePreference {
  return readStoredTheme(storage) ?? DEFAULT_THEME;
}

export function persistTheme(storage: Pick<Storage, 'setItem'>, theme: ThemePreference): void {
  try {
    storage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors; the preference still applies for the current session.
  }
}

export function resolveTheme(preference: ThemePreference, systemPrefersDark = false): ResolvedTheme {
  if (preference === 'system') return systemPrefersDark ? 'dark' : 'light';
  return preference;
}

export function cssThemeFor(resolved: ResolvedTheme): CssTheme {
  return resolved === 'dark' ? 'a' : 'c';
}

export function applyTheme(
  doc: { documentElement: { dataset: Record<string, string | undefined> } },
  preference: ThemePreference,
  systemPrefersDark = false,
): ResolvedTheme {
  const resolved = resolveTheme(preference, systemPrefersDark);
  doc.documentElement.dataset.themePreference = preference;
  doc.documentElement.dataset.theme = cssThemeFor(resolved);
  doc.documentElement.dataset.resolvedTheme = resolved;
  return resolved;
}
