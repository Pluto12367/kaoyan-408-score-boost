import { useTheme } from '../hooks/useTheme';
import { THEME_OPTIONS } from '../theme/themePreference';

/**
 * 顶栏主题切换：浅色 / 深色 / 跟随系统。
 * 只切换 CSS 变量主题与偏好，不触碰任何业务状态。
 */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme();

  return (
    <div className="theme-switch" role="group" aria-label="界面主题">
      {THEME_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          className={theme === option.value ? 'active' : ''}
          aria-pressed={theme === option.value}
          onClick={() => setTheme(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
