import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_THEME,
  THEME_STORAGE_KEY,
  THEME_OPTIONS,
  applyTheme,
  isThemeVariant,
  persistTheme,
  readStoredTheme,
  resolveInitialTheme,
  resolveTheme,
} from '../apps/web/src/theme/themePreference.ts';

function fakeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => void data.set(key, String(value)),
  };
}

test('theme: default preference is light', () => {
  assert.equal(DEFAULT_THEME, 'light');
  assert.ok(isThemeVariant(DEFAULT_THEME));
});

test('theme: options cover light/dark/system with stable labels', () => {
  assert.deepEqual(
    THEME_OPTIONS.map((option) => option.value),
    ['light', 'dark', 'system'],
  );
  assert.deepEqual(
    THEME_OPTIONS.map((option) => option.label),
    ['浅色', '深色', '跟随系统'],
  );
  for (const option of THEME_OPTIONS) {
    assert.ok(isThemeVariant(option.value), `${option.value} should be a valid variant`);
  }
});

test('theme: readStoredTheme validates new values and maps legacy A/B/C/D', () => {
  assert.equal(readStoredTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'light' })), 'light');
  assert.equal(readStoredTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'dark' })), 'dark');
  assert.equal(readStoredTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'system' })), 'system');
  assert.equal(readStoredTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'a' })), 'dark');
  assert.equal(readStoredTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'b' })), 'light');
  assert.equal(readStoredTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'c' })), 'light');
  assert.equal(readStoredTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'd' })), 'light');
  assert.equal(readStoredTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'e' })), null);
  assert.equal(readStoredTheme(fakeStorage({ [THEME_STORAGE_KEY]: '' })), null);
  assert.equal(readStoredTheme(fakeStorage({})), null);
  assert.equal(readStoredTheme(null), null);
});

test('theme: resolveInitialTheme falls back to light and migrates legacy dark', () => {
  assert.equal(resolveInitialTheme(null), 'light');
  assert.equal(resolveInitialTheme(fakeStorage({})), 'light');
  assert.equal(resolveInitialTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'garbage' })), 'light');
  assert.equal(resolveInitialTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'a' })), 'dark');
  assert.equal(resolveInitialTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'c' })), 'light');
  assert.equal(resolveInitialTheme(fakeStorage({ [THEME_STORAGE_KEY]: 'dark' })), 'dark');
});

test('theme: persistTheme writes the chosen preference', () => {
  const storage = fakeStorage();
  persistTheme(storage, 'light');
  assert.equal(storage.getItem(THEME_STORAGE_KEY), 'light');
  persistTheme(storage, 'dark');
  assert.equal(storage.getItem(THEME_STORAGE_KEY), 'dark');
  persistTheme(storage, 'system');
  assert.equal(storage.getItem(THEME_STORAGE_KEY), 'system');
});

test('theme: applyTheme maps light/dark/system to stable CSS theme values', () => {
  const lightDoc = { documentElement: { dataset: {} } };
  assert.equal(applyTheme(lightDoc, 'light'), 'light');
  assert.equal(lightDoc.documentElement.dataset.theme, 'c');
  assert.equal(lightDoc.documentElement.dataset.themePreference, 'light');

  const darkDoc = { documentElement: { dataset: {} } };
  assert.equal(applyTheme(darkDoc, 'dark'), 'dark');
  assert.equal(darkDoc.documentElement.dataset.theme, 'a');

  const systemLight = { documentElement: { dataset: {} } };
  assert.equal(applyTheme(systemLight, 'system', false), 'light');
  assert.equal(systemLight.documentElement.dataset.theme, 'c');

  const systemDark = { documentElement: { dataset: {} } };
  assert.equal(applyTheme(systemDark, 'system', true), 'dark');
  assert.equal(systemDark.documentElement.dataset.theme, 'a');
  assert.equal(resolveTheme('system', true), 'dark');
});

test('theme: dark dashboard cards pair dark surfaces with readable text', () => {
  const styles = readFileSync('apps/web/src/styles.css', 'utf8');
  const selectors = [
    '.student-insight-card',
    '.student-schedule-card',
    '.focus-point-list button',
    '.recent-mistake-list button',
    '.week-focus-list article',
    '.next-learning-step-card',
    '.goal-progress-insight',
    '.goal-progress-grid article',
    '.goal-progress-pill',
  ];

  for (const selector of selectors) {
    const escaped = selector.replaceAll('.', '\\.').replaceAll(' ', '\\s+');
    assert.match(
      styles,
      new RegExp(`html\\[data-theme="a"\\][\\s\\S]*${escaped}[\\s\\S]*background:\\s*var\\(--surface`),
      `${selector} should use a dark theme surface`,
    );
  }

  assert.match(
    styles,
    /html\[data-theme="a"\][\s\S]*\.next-learning-step-copy h4[\s\S]*\.goal-progress-grid strong[\s\S]*color:\s*var\(--text-strong\)/,
  );
});
