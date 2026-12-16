import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_THEME,
  applyTheme,
  persistTheme,
  readStoredTheme,
  resolveTheme,
  type ThemePreference,
} from '../theme/themePreference';

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function useTheme() {
  const [theme, setThemeState] = useState<ThemePreference>(() => {
    if (typeof window === 'undefined') return DEFAULT_THEME;
    return readStoredTheme(window.localStorage) ?? DEFAULT_THEME;
  });
  const [prefersDark, setPrefersDark] = useState<boolean>(() => systemPrefersDark());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => setPrefersDark(event.matches);
    setPrefersDark(media.matches);
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    applyTheme(document, theme, prefersDark);
    if (typeof window !== 'undefined') {
      persistTheme(window.localStorage, theme);
    }
  }, [theme, prefersDark]);

  const setTheme = useCallback((next: ThemePreference) => {
    setThemeState(next);
  }, []);

  return {
    theme,
    resolvedTheme: resolveTheme(theme, prefersDark),
    setTheme,
  };
}
