import { useState, type FormEventHandler } from 'react';
import { ArrowRight, Check, ChevronLeft, LockKeyhole, Sparkles } from 'lucide-react';
import type { OnboardingProfile } from '../onboarding/onboardingProfile';
import {
  ONBOARDING_SUBJECTS,
  buildOnboardingCompletionInput,
  dailyHoursFromStudyTime,
  emptyOnboardingProfile,
  remainingDaysFromExamYear,
  saveOnboardingProfile,
} from '../onboarding/onboardingProfile';

interface RegisterWizardProps {
  status: string;
  onSubmit: FormEventHandler<HTMLFormElement>;
  onBackToLogin: () => void;
}

const steps = ['账号信息', '考研目标', '基础与节奏'];
const dailyTimeOptions = ['1 小时以内', '2-3 小时', '4-6 小时', '6 小时以上'];

export function RegisterWizard({ status, onSubmit, onBackToLogin }: RegisterWizardProps) {
  const [step, setStep] = useState(0);
  const [profile, setProfile] = useState<OnboardingProfile>({ ...emptyOnboardingProfile });
  const [validationMessage, setValidationMessage] = useState('');
  const visibleStatus = status === '请登录后同步学习记录。' ? '' : status;

  function update<K extends keyof OnboardingProfile>(key: K, value: OnboardingProfile[K]) {
    setProfile((current) => ({ ...current, [key]: value }));
    setValidationMessage('');
  }

  function canContinue() {
    const requiredByStep: Array<Array<keyof OnboardingProfile>> = [
      ['inviteCode', 'name', 'email'],
      ['targetSchool', 'targetScore', 'examYear'],
      ['currentScore', 'weakestSubject', 'dailyStudyTime'],
    ];
    const missing = requiredByStep[step].some((key) => !String(profile[key] ?? '').trim());
    if (missing) {
      setValidationMessage('请完成当前步骤后继续。');
      return false;
    }
    return true;
  }

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  function nextStep() {
    if (step === 0 && (profile.inviteCode.trim().length < 6 || password.length < 8 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(profile.email))) {
      setValidationMessage('请检查邀请码（至少 6 位）、邮箱及密码（至少 8 位）。');
      return;
    }
    if (step === 0 && (!password.trim() || password !== confirmPassword)) {
      setValidationMessage(password ? '两次输入的密码不一致。' : '请设置一个登录密码。');
      return;
    }
    if (!canContinue()) return;
    if (step === 1) {
      const targetScore = Number(profile.targetScore);
      const examYear = Number(profile.examYear);
      if (!Number.isFinite(targetScore) || targetScore < 60 || targetScore > 150) {
        setValidationMessage('408 目标分需要在 60 到 150 分之间。');
        return;
      }
      if (!Number.isInteger(examYear) || yearOutOfRange(examYear)) {
        setValidationMessage('请选择 2025–2030 之间的考试年份。');
        return;
      }
      if (remainingDaysFromExamYear(profile.examYear) === null) {
        setValidationMessage('该考试年份已经过期，请选择未来的考试年份。');
        return;
      }
    }
    if (step === 2) {
      const targetScore = Number(profile.targetScore);
      const currentScore = Number(profile.currentScore);
      if (!Number.isFinite(currentScore) || currentScore < 0 || currentScore > targetScore) {
        setValidationMessage('当前估分需要在 0 到目标分之间。');
        return;
      }
      if (buildOnboardingCompletionInput(profile) === null) {
        setValidationMessage('请检查目标分、估分、考试年份与最薄弱科目。');
        return;
      }
    }
    if (step < steps.length - 1) setStep((current) => current + 1);
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    if (buildOnboardingCompletionInput(profile) === null) {
      event.preventDefault();
      setValidationMessage('请回到上一步检查目标分、估分、考试年份与最薄弱科目。');
      return;
    }
    saveOnboardingProfile(profile);
    onSubmit(event);
  }

  const remainingDays = remainingDaysFromExamYear(profile.examYear);
  const dailyHours = dailyHoursFromStudyTime(profile.dailyStudyTime);

  return (
    <section className="auth-login-card auth-register-wizard" aria-label="创建学习档案">
      <div className="auth-wizard-heading">
        <div>
          <p className="eyebrow">创建学习档案</p>
          <h3>创建你的 408 学习档案</h3>
          <p className="auth-panel-subtitle">账号、目标与节奏只填一次，提交后直接生成学习计划。</p>
        </div>
        <Sparkles size={20} aria-hidden="true" />
      </div>

      <div className="auth-wizard-progress" aria-label={`Step ${step + 1} / ${steps.length}`}>
        <div className="auth-wizard-progress-line"><span style={{ width: `${((step + 1) / steps.length) * 100}%` }} /></div>
        <span>Step {step + 1} / {steps.length}</span>
      </div>
      <div className="auth-wizard-steps" aria-label="注册步骤">
        {steps.map((label, index) => (
          <span className={index <= step ? 'active' : ''} key={label}><i>{index < step ? <Check size={11} /> : index + 1}</i>{label}</span>
        ))}
      </div>

      <form className="auth-wizard-form" onSubmit={submit}>
        {step === 0 ? (
          <div className="auth-wizard-fields">
            <label><span>邀请码</span><input value={profile.inviteCode} onChange={(event) => update('inviteCode', event.target.value)} autoComplete="one-time-code" /></label>
            <label><span>昵称</span><input value={profile.name} onChange={(event) => update('name', event.target.value)} autoComplete="name" /></label>
            <label><span>邮箱</span><input type="email" value={profile.email} onChange={(event) => update('email', event.target.value)} autoComplete="email" /></label>
            <label><span>密码</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" /></label>
            <label><span>确认密码</span><input type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" /></label>
          </div>
        ) : null}
        {step === 1 ? (
          <div className="auth-wizard-fields">
            <label><span>目标院校</span><input value={profile.targetSchool} onChange={(event) => update('targetSchool', event.target.value)} placeholder="例如：清华大学" /></label>
            <label><span>考试类型</span><select value={profile.examType} onChange={(event) => update('examType', event.target.value)}><option value="11408">统考 11408</option><option value="自命题">自命题 408 方向</option></select></label>
            <label><span>408 目标分（满分 150）</span><input type="number" min="60" max="150" value={profile.targetScore} onChange={(event) => update('targetScore', event.target.value)} placeholder="例如：120" /></label>
            <label><span>考试年份</span><input type="number" min="2025" max="2030" value={profile.examYear} onChange={(event) => update('examYear', event.target.value)} /></label>
            <p className="auth-wizard-note"><LockKeyhole size={14} />408 满分 150 分，只问一次；进入系统后不再重复填写目标分。</p>
          </div>
        ) : null}
        {step === 2 ? (
          <div className="auth-wizard-fields">
            <label><span>当前估分（0–150）</span><input type="number" min="0" max="150" value={profile.currentScore} onChange={(event) => update('currentScore', event.target.value)} placeholder="最近一次模考或自测估分" /></label>
            <p className="auth-wizard-note">估分用于生成第一版计划，不是已验证成绩；完成诊断后可以校准。没有估分可先填 0。</p>
            <label><span>优先补强科目</span>
              <select value={profile.weakestSubject} onChange={(event) => update('weakestSubject', event.target.value)}>
                <option value="">请选择</option>
                {ONBOARDING_SUBJECTS.map((subject) => <option key={subject} value={subject}>{subject}</option>)}
              </select>
            </label>
            <label><span>每天学习时间</span>
              <select value={profile.dailyStudyTime} onChange={(event) => update('dailyStudyTime', event.target.value)}>
                {dailyTimeOptions.map((option) => <option key={option}>{option}</option>)}
              </select>
            </label>
            <div className="onboarding-summary" aria-label="确认学习档案">
              <div><span>目标院校</span><strong>{profile.targetSchool || '--'}</strong></div>
              <div><span>考试年份</span><strong>{profile.examYear} 年</strong></div>
              <div><span>剩余天数</span><strong>{remainingDays === null ? '--' : `${remainingDays} 天`}</strong></div>
              <div><span>408 目标分</span><strong>{profile.targetScore || '--'} 分</strong></div>
              <div><span>当前估分</span><strong>{profile.currentScore || '--'} 分</strong></div>
              <div><span>优先补强</span><strong>{profile.weakestSubject || '--'}</strong></div>
              <div><span>每日学习</span><strong>{dailyHours === null ? '--' : `${dailyHours} 小时（${profile.dailyStudyTime}）`}</strong></div>
            </div>
            <input type="hidden" name="inviteCode" value={profile.inviteCode} />
            <input type="hidden" name="name" value={profile.name} />
            <input type="hidden" name="email" value={profile.email} />
            <input type="hidden" name="password" value={password} />
            <input type="hidden" name="confirmPassword" value={confirmPassword} />
          </div>
        ) : null}
        {validationMessage || visibleStatus ? <p className="task-status">{validationMessage || visibleStatus}</p> : null}
        <div className="auth-wizard-actions">
          <button type="button" className="auth-wizard-back" onClick={step === 0 ? onBackToLogin : () => setStep((current) => current - 1)}><ChevronLeft size={16} />{step === 0 ? '返回登录' : '上一步'}</button>
          {step < steps.length - 1 ? <button type="button" className="auth-wizard-next" onClick={nextStep}>下一步<ArrowRight size={16} /></button> : <button type="submit" className="auth-wizard-next">创建学习空间并生成计划<Sparkles size={16} /></button>}
        </div>
      </form>
    </section>
  );
}

function yearOutOfRange(year: number) {
  return year < 2025 || year > 2030;
}
