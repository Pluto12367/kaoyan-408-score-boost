import { buildOnboardingCompletionInput, clearOnboardingProfile, loadOnboardingProfile } from '../features/onboarding/onboardingProfile';
import { useState, useEffect, useCallback } from 'react';
import type { AuthSession, UserProfile, UserRole } from '../api/types';
import {
  loadStoredAuthSession,
  storeAuthSession,
  setActiveAuthSession,
  clearStoredAuthSession,
} from '../api/client';
import { refreshSessionOnce } from '../api/refreshGate';
import {
  loginAsRole,
  loginAccount,
  registerAccount,
  refreshAuthSession,
  logoutAccount,
  changePassword,
} from '../api/endpoints/auth';
import { isStaticDemoMode } from '../api/env';
import { completeOnboarding } from '../api/endpoints/onboarding';
import { roleLabel } from '../constants';

export function useAuth() {
  const [authSession, setAuthSession] = useState<AuthSession | null>(() => loadStoredAuthSession());
  const [sessionUser, setSessionUser] = useState<UserProfile | null>(() => loadStoredAuthSession()?.user ?? null);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authStatus, setAuthStatus] = useState('请登录后同步学习记录。');
  const [lastAuthAction, setLastAuthAction] = useState<'login' | 'registered' | null>(null);

  // Restore session on mount
  useEffect(() => {
    const stored = loadStoredAuthSession();
    if (!stored?.refreshToken) return;
    refreshSessionOnce(stored.refreshToken, refreshAuthSession)
      .then((session) => applyAuthenticatedSession(session, '登录状态已恢复。'))
      .catch(() => clearAccountSession('登录状态已失效或服务暂时不可用，请重新登录或稍后重试。'));
  }, []);

  // Auto-refresh token
  useEffect(() => {
    if (!authSession?.refreshToken || !authSession.expiresIn) return;
    const timeout = window.setTimeout(() => {
      refreshSessionOnce(authSession.refreshToken!, refreshAuthSession)
        .then((session) => applyAuthenticatedSession(session, '登录状态已自动续期。'))
        .catch(() => clearAccountSession('登录状态已失效或服务暂时不可用，请重新登录或稍后重试。'));
    }, Math.max(30_000, (authSession.expiresIn - 60) * 1000));
    return () => window.clearTimeout(timeout);
  }, [authSession?.refreshToken, authSession?.expiresIn]);

  // Listen for session events
  useEffect(() => {
    function handleSessionUpdated(event: Event) {
      const session = (event as CustomEvent<AuthSession>).detail;
      if (!session) return;
      setAuthSession(session);
      setSessionUser(session.user);
    }
    function handleSessionExpired() {
      setAuthSession(null);
      setSessionUser(null);
      setAuthStatus('登录状态已失效或服务暂时不可用，请重新登录或稍后重试。');
    }
    window.addEventListener('auth-session-updated', handleSessionUpdated);
    window.addEventListener('auth-session-expired', handleSessionExpired);
    return () => {
      window.removeEventListener('auth-session-updated', handleSessionUpdated);
      window.removeEventListener('auth-session-expired', handleSessionExpired);
    };
  }, []);

  function applyAuthenticatedSession(session: AuthSession, message: string) {
    storeAuthSession(session);
    setAuthSession(session);
    setSessionUser(session.user);
    setAuthStatus(message);
  }

  function clearAccountSession(message: string) {
    clearOnboardingProfile();
    setLastAuthAction(null);
    clearStoredAuthSession();
    setActiveAuthSession(null);
    setAuthSession(null);
    setSessionUser(null);
    setAuthStatus(message);
  }

  const handleRoleSwitch = useCallback(async (role: UserRole) => {
    clearOnboardingProfile();
    setLastAuthAction(null);
    setAuthStatus('正在切换演示身份...');
    try {
      const session = await loginAsRole(role);
      setActiveAuthSession(session);
      setAuthSession(session);
      setSessionUser(session.user);
      setAuthStatus(`已切换为${roleLabel[session.user.role]}：${session.user.name}。`);
      return 'connected' as const;
    } catch {
      if (isStaticDemoMode() || import.meta.env.DEV) {
        const session = createStaticDemoSession(role);
        setActiveAuthSession(session);
        setAuthSession(session);
        setSessionUser(session.user);
        setAuthStatus(`${roleLabel[session.user.role]} ${session.user.name} 演示身份已启用。`);
        return 'mock' as const;
      }
      setAuthStatus('身份切换失败，当前仍使用本地演示身份。');
      return 'mock' as const;
    }
  }, []);

  const handleAccountSubmit = useCallback(async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const email = String(form.get('email') ?? '');
    const password = String(form.get('password') ?? '');
    const name = String(form.get('name') ?? '');
    const inviteCode = String(form.get('inviteCode') ?? '');
    const confirmPassword = String(form.get('confirmPassword') ?? '');
    setAuthStatus(authMode === 'register' ? '正在创建账号...' : '正在登录...');
    try {
      if (authMode === 'register' && password !== confirmPassword) {
        setAuthStatus('两次输入的密码不一致。');
        return;
      }
      const session = authMode === 'register'
        ? await registerAccount({ inviteCode, email, password, name })
        : await loginAccount({ email, password });
      applyAuthenticatedSession(session, `${roleLabel[session.user.role]} ${session.user.name} 已登录。`);
      formElement.reset();
      if (authMode === 'register' && !isStaticDemoMode()) {
        const payload = buildOnboardingCompletionInput(loadOnboardingProfile());
        if (payload) {
          try {
            await completeOnboarding(payload);
            setLastAuthAction('login');
            setAuthStatus('学习空间已创建，学习计划已生成。');
          } catch (error) {
            const message = error instanceof Error ? error.message : '';
            setLastAuthAction('registered');
            setAuthStatus(`账号已创建，但学习计划生成失败：${message || '请稍后重试。'}`);
          }
        } else {
          setLastAuthAction('registered');
        }
      } else {
        setLastAuthAction(authMode === 'register' ? 'registered' : 'login');
      }
    } catch (error) {
      clearOnboardingProfile();
      const message = error instanceof Error ? error.message : '';
      setAuthStatus(/PostgreSQL|fetch|network/i.test(message)
        ? '账号服务暂时不可用，请稍后重试。'
        : message || '登录失败，请稍后重试。');
    }
  }, [authMode]);

  const handlePasswordChangeSubmit = useCallback(async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const currentPassword = String(form.get('currentPassword') ?? '');
    const newPassword = String(form.get('newPassword') ?? '');
    const confirmPassword = String(form.get('confirmPassword') ?? '');
    if (newPassword !== confirmPassword) {
      setAuthStatus('两次输入的新密码不一致。');
      return;
    }
    setAuthStatus('正在修改临时密码...');
    try {
      const session = await changePassword({ currentPassword, newPassword });
      applyAuthenticatedSession(session, '密码已修改，可以继续使用系统。');
      formElement.reset();
    } catch (error) {
      setAuthStatus(error instanceof Error ? error.message : '修改密码失败，请重试。');
    }
  }, []);

  const handleLogout = useCallback(async () => {
    const refreshToken = authSession?.refreshToken;
    clearAccountSession('已退出登录。');
    try { await logoutAccount(refreshToken); } catch { setAuthStatus('本地会话已清除。'); }
  }, [authSession?.refreshToken]);

  return {
    authSession,
    sessionUser,
    authMode,
    authStatus,
    setAuthSession,
    setSessionUser,
    setAuthMode,
    setAuthStatus,
    handleRoleSwitch,
    handleAccountSubmit,
    handlePasswordChangeSubmit,
    handleLogout,
    applyAuthenticatedSession,
    clearAccountSession,
    lastAuthAction,
  };
}

function createStaticDemoSession(role: UserRole): AuthSession {
  const names: Record<UserRole, string> = {
    student: '林同学',
    teacher: '王老师',
    admin: '管理员',
  };

  return {
    token: `static-demo-${role}`,
    accessToken: `static-demo-${role}`,
    expiresIn: 60 * 60,
    user: {
      id: role === 'student' ? 'u-001' : `${role}-001`,
      name: names[role],
      role,
    },
  };
}
