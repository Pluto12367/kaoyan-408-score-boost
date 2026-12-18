import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:4173';
const LOGIN_EMAIL = process.env.LOGIN_EMAIL ?? '';
const LOGIN_PASSWORD = process.env.LOGIN_PASSWORD ?? '';
const TEACHER_EMAIL = process.env.TEACHER_EMAIL ?? '';
const TEACHER_PASSWORD = process.env.TEACHER_PASSWORD ?? '';
const OUT_DIR = path.resolve(process.env.OUT_DIR ?? 'assets/b7-evidence');

if (!LOGIN_EMAIL || !LOGIN_PASSWORD) throw new Error('LOGIN_EMAIL and LOGIN_PASSWORD are required');
if (!TEACHER_EMAIL || !TEACHER_PASSWORD) throw new Error('TEACHER_EMAIL and TEACHER_PASSWORD are required');

const checks = [];
const screenshots = [];
const consoleErrors = [];
let messageId = 0;
let socket = null;
let chromeProcess = null;
const pending = new Map();

await mkdir(OUT_DIR, { recursive: true });

try {
  await runViewport('desktop', 1440, 1000);
  await runViewport('mobile', 390, 844);
} finally {
  await stopBrowser();
}

const report = {
  appUrl: APP_URL,
  generatedAt: new Date().toISOString(),
  pass: checks.filter((item) => item.ok).length,
  fail: checks.filter((item) => !item.ok).length,
  checks,
  screenshots,
  consoleErrors,
  outDir: OUT_DIR,
};
await writeFile(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
console.log('SUMMARY', JSON.stringify(report, null, 2));
if (report.fail > 0) process.exitCode = 1;

async function runViewport(view, width, height) {
  console.log(`\n=== ${view.toUpperCase()} ${width}x${height} ===`);
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'product-b7-'));
  const remotePort = 10400 + Math.floor(Math.random() * 400);
  chromeProcess = spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--disable-background-networking',
    '--disable-dev-shm-usage',
    `--window-size=${width},${height}`,
    `--remote-debugging-port=${remotePort}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  try {
    const tabs = await waitForDebuggingPort(remotePort);
    const pageTarget = tabs.find((tab) => tab.type === 'page') ?? tabs[0];
    socket = await createDevToolsSocket(pageTarget.webSocketDebuggerUrl);
    socket.on('message', (message) => {
      const handler = pending.get(message.id);
      if (handler) {
        pending.delete(message.id);
        if (message.error) handler.reject(new Error(message.error.message));
        else handler.resolve(message.result);
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
        const text = (message.params.args ?? []).map((arg) => arg.value ?? arg.description ?? '').join(' ');
        if (text && !text.includes('favicon')) consoleErrors.push(`${view}: ${text.slice(0, 240)}`);
      }
      if (message.method === 'Runtime.exceptionThrown') {
        const text = message.params?.exceptionDetails?.text ?? '';
        if (text) consoleErrors.push(`${view}: exception: ${text.slice(0, 240)}`);
      }
    });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride', {
      mobile: view === 'mobile',
      width,
      height,
      deviceScaleFactor: 1,
    });
    await send('Emulation.setTouchEmulationEnabled', { enabled: view === 'mobile' });
    await send('Page.navigate', { url: appUrlWithCacheBust() });
    await waitFor('document.querySelector(\'input[name="email"]\') != null', 60000, `${view} login form`);

    await login(LOGIN_EMAIL, LOGIN_PASSWORD, `${view} student login`);
    await waitFor('document.querySelector(".student-home") != null', 90000, `${view} student home`);
    await waitFor('document.querySelector("[data-testid=primary-learning-action]") != null', 60000, `${view} primary action`);

    await verifyPrimaryNavigation(view);
    await verifyHomeTodayTasks(view);
    await capture(`${view}-01-home-light`);

    if (view === 'mobile') await verifyMobileCenterTabs();

    await verifyTrainingSubmit(view);
    await verifyWrongRedo(view);
    await verifyAnalysisReport(view);
    await verifyRefreshRecovery(view);
    await verifyThemeControls(view);
    await verifyLegacyHashes(view);
    await verifyFailureAndRetry(view);

    if (view === 'desktop') await verifyTeacherReport();
  } finally {
    await stopBrowser();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function verifyPrimaryNavigation(view) {
  const selector = view === 'mobile' ? 'nav.bottom-nav button' : '.sidebar .role-navigation button';
  const labels = await evaluate(`(() => [...document.querySelectorAll(${JSON.stringify(selector)})]
    .filter((node) => node.offsetWidth > 0)
    .map((node) => node.textContent.trim()))()`);
  const primary = view === 'mobile' ? labels : labels.slice(0, 5);
  check(view, 'five-primary-entries', JSON.stringify(primary) === JSON.stringify(['首页', '学习', '训练', '复习', '分析']), JSON.stringify(labels));
  if (view === 'mobile') {
    const navFit = await evaluate(`(() => {
      const nav = document.querySelector('nav.bottom-nav');
      return !!nav && nav.scrollWidth <= nav.clientWidth + 1 &&
        [...nav.querySelectorAll('button')].every((button) => {
          const rect = button.getBoundingClientRect();
          return rect.left >= -1 && rect.right <= innerWidth + 1;
        });
    })()`);
    check(view, 'bottom-nav-fit', navFit, '5 columns fit within viewport');
  }
  const aiEntry = await evaluate(`(() => {
    const topbar = document.querySelector('.ai-assistant-entry');
    const sidebar = document.querySelector('.role-navigation-ai');
    return Boolean((topbar && topbar.offsetWidth > 0) || (sidebar && sidebar.offsetWidth > 0));
  })()`);
  check(view, 'independent-ai-entry', aiEntry, 'topbar/sidebar AI assistant entry visible');
}

async function verifyHomeTodayTasks(view) {
  await waitFor(`document.querySelectorAll('.dashboard-task-row').length > 0 || /完成入学引导后/.test(document.querySelector('[aria-label="今日学习任务"]')?.textContent ?? '')`, 60000, `${view} today mission data`);
  const home = await evaluate(`(() => ({
    primaryCount: document.querySelectorAll('[data-testid="primary-learning-action"]').length,
    hasMission: Boolean(document.querySelector('[aria-label="今日学习任务"]')),
    taskRows: document.querySelectorAll('.dashboard-task-row').length,
    text: document.body.innerText,
  }))()`);
  check(view, 'single-primary-action', home.primaryCount === 1, `primaryCount=${home.primaryCount}`);
  check(view, 'today-mission-visible', home.hasMission && home.taskRows > 0, `taskRows=${home.taskRows}`);
}

async function verifyTrainingSubmit(view) {
  await clickPrimaryNav(view, '训练');
  await waitFor('location.hash === "#/question" && document.querySelectorAll(".options button").length > 0', 60000, `${view} training options`);
  const optionCount = await evaluate('document.querySelectorAll(".options button:not([disabled])").length');
  await evaluate(`(() => {
    const option = [...document.querySelectorAll('.options button')].find((node) => !node.disabled && node.offsetWidth > 0);
    option?.click();
    return Boolean(option);
  })()`);
  await waitFor('document.querySelector(".answer-result") != null', 60000, `${view} answer feedback`);
  await submitReasonPromptIfPresent(view);
  const result = await evaluate(`(() => ({
    hash: location.hash,
    hasResult: Boolean(document.querySelector('.answer-result')),
    text: document.querySelector('.answer-result')?.textContent ?? '',
    options: document.querySelectorAll('.options button').length,
  }))()`);
  check(view, 'training-submit', result.hasResult && /回答正确|回答错误/.test(result.text), JSON.stringify(result));
  check(view, 'training-options-present', optionCount > 0, `options=${optionCount}`);
  await capture(`${view}-02-training-submit`);
}

async function verifyWrongRedo(view) {
  await clickPrimaryNav(view, '复习');
  await waitFor('location.hash === "#/wrong-book" && document.querySelector("#wrong-book") != null', 60000, `${view} wrong book`);
  await waitFor(`(() => {
    const scope = document.querySelector('#wrong-book');
    return scope && [...scope.querySelectorAll('button')].some((node) => node.offsetWidth > 0 && /重做/.test(node.textContent ?? ''));
  })()`, 60000, `${view} wrong redo action`);
  const clicked = await evaluate(`(() => {
    const button = [...document.querySelectorAll('#wrong-book button')]
      .find((node) => node.offsetWidth > 0 && /重做/.test(node.textContent ?? ''));
    button?.click();
    return Boolean(button);
  })()`);
  check(view, 'wrong-redo-click', clicked, 'wrong book redo action clicked');
  await waitFor('location.hash === "#/question" && document.querySelector(".redo-badge") != null', 60000, `${view} redo mode`);
  const redo = await evaluate(`document.querySelector('.redo-badge')?.textContent ?? ''`);
  check(view, 'wrong-redo-mode', redo.includes('错题重做模式'), redo);
  await capture(`${view}-03-wrong-redo`);
}

async function verifyAnalysisReport(view) {
  await clickPrimaryNav(view, '分析');
  await waitFor('location.hash === "#/report" && document.querySelector(".report-workspace") != null', 90000, `${view} analysis report`);
  await waitFor('document.querySelector("#report-tab-overview") != null', 60000, `${view} report tabs`);
  const report = await evaluate(`(() => ({
    hash: location.hash,
    hasReport: Boolean(document.querySelector('.test-section-report')),
    hasTabs: Boolean(document.querySelector('.report-tabs')),
    text: document.querySelector('.report-workspace')?.textContent?.slice(0, 200) ?? '',
  }))()`);
  check(view, 'analysis-report-reachable', report.hasReport && report.hasTabs, JSON.stringify(report));
  await capture(`${view}-04-analysis-report`);
}

async function verifyRefreshRecovery(view) {
  const before = await evaluate(`(() => ({
    hash: location.hash,
    name: document.querySelector('.topbar h2')?.textContent ?? '',
    hasSession: Boolean(localStorage.getItem('kaoyan408.auth.session')),
  }))()`);
  await send('Page.reload', { ignoreCache: true });
  await waitFor('document.querySelector(".report-workspace") != null && document.querySelector(".api-pill.api-connected") != null', 90000, `${view} restored report`);
  const after = await evaluate(`(() => ({
    hash: location.hash,
    name: document.querySelector('.topbar h2')?.textContent ?? '',
    hasSession: Boolean(localStorage.getItem('kaoyan408.auth.session')),
    hasLoginGate: Boolean(document.querySelector('input[name="email"]')),
  }))()`);
  check(view, 'refresh-session-restored', before.hasSession && after.hasSession && !after.hasLoginGate, JSON.stringify({ before, after }));
  check(view, 'refresh-report-restored', before.hash === '#/report' && after.hash === '#/report' && after.name.includes('演示学生'), JSON.stringify(after));
  await capture(`${view}-05-refresh-restored`);
}

async function verifyThemeControls(view) {
  const light = await evaluate(`(() => ({
    theme: document.documentElement.dataset.theme,
    resolved: document.documentElement.dataset.resolvedTheme,
    background: getComputedStyle(document.body).backgroundColor,
  }))()`);
  await clickTheme('深色');
  await waitFor('document.documentElement.dataset.theme === "a" && document.documentElement.dataset.resolvedTheme === "dark"', 10000, `${view} dark theme`);
  const dark = await evaluate(`(() => ({
    theme: document.documentElement.dataset.theme,
    resolved: document.documentElement.dataset.resolvedTheme,
    background: getComputedStyle(document.body).backgroundColor,
  }))()`);
  check(view, 'dark-theme-applied', dark.theme === 'a' && dark.resolved === 'dark', JSON.stringify(dark));
  check(view, 'theme-visual-change', light.background !== dark.background, JSON.stringify({ light: light.background, dark: dark.background }));
  await capture(`${view}-06-dark`);

  await clickTheme('浅色');
  await waitFor('document.documentElement.dataset.theme === "c" && document.documentElement.dataset.resolvedTheme === "light"', 10000, `${view} light theme`);
  check(view, 'light-theme-restored', true, 'light resolved to data-theme=c');
  await capture(`${view}-07-light-restored`);

  await clickTheme('跟随系统');
  await waitFor('document.documentElement.dataset.themePreference === "system"', 10000, `${view} system theme preference`);
  const system = await evaluate(`(() => ({
    preference: document.documentElement.dataset.themePreference,
    resolved: document.documentElement.dataset.resolvedTheme,
    theme: document.documentElement.dataset.theme,
  }))()`);
  check(view, 'system-theme-preference', system.preference === 'system' && ['light', 'dark'].includes(system.resolved), JSON.stringify(system));
  await clickTheme('浅色');
  await waitFor('document.documentElement.dataset.theme === "c"', 10000, `${view} light reset`);
}

async function verifyLegacyHashes(view) {
  const cases = [
    { hash: '#/plan', selector: '.student-center-tabs button[aria-selected="true"]', text: '学习计划', name: 'legacy-plan' },
    { hash: '#/test', selector: '.test-section-entry', text: '阶段能力诊断', name: 'legacy-test' },
  ];
  for (const item of cases) {
    await evaluate(`window.location.hash = ${JSON.stringify(item.hash.slice(1))}`);
    await waitFor(`location.hash === ${JSON.stringify(item.hash)} && document.querySelector(${JSON.stringify(item.selector)}) != null`, 60000, `${view} ${item.name}`);
    const state = await evaluate(`(() => ({
      hash: location.hash,
      activeTab: document.querySelector('.student-center-tabs button[aria-selected="true"]')?.textContent?.trim() ?? '',
      hasEntry: Boolean(document.querySelector('.test-section-entry')),
      hasReport: Boolean(document.querySelector('.test-section-report')),
    }))()`);
    const ok = item.name === 'legacy-plan' ? state.activeTab === '学习计划' : state.hasEntry && !state.hasReport;
    check(view, item.name, ok, JSON.stringify(state));
  }

  await evaluate(`window.location.hash = '/score-center'`);
  await waitFor('location.hash === "#/dashboard" && document.querySelector(".student-home") != null', 60000, `${view} legacy score-center alias`);
  const alias = await evaluate(`({ hash: location.hash, home: Boolean(document.querySelector('.student-home')) })`);
  check(view, 'legacy-score-center-alias', alias.hash === '#/dashboard' && alias.home, JSON.stringify(alias));
}

async function verifyFailureAndRetry(view) {
  await evaluate(`window.location.hash = '/report'`);
  await waitFor('location.hash === "#/report" && document.querySelector(".report-workspace") != null', 60000, `${view} report before failure`);
  await send('Network.setBlockedURLs', { urls: ['*/dashboard/overview*'] });
  await send('Page.reload', { ignoreCache: true });
  await waitFor('document.querySelector(".api-pill.api-error .retry-btn") != null', 60000, `${view} API failure indicator`);
  const failed = await evaluate(`(() => ({
    errorPill: document.querySelector('.api-pill.api-error')?.textContent ?? '',
    retryButton: document.querySelector('.api-pill.api-error .retry-btn')?.textContent ?? '',
    hasRetry: Boolean(document.querySelector('.api-pill.api-error .retry-btn')),
  }))()`);
  check(view, 'request-failure-visible', failed.hasRetry && /API 异常/.test(failed.errorPill), JSON.stringify(failed));
  await capture(`${view}-08-request-failure`);

  await send('Network.setBlockedURLs', { urls: [] });
  await evaluate(`document.querySelector('.api-pill.api-error .retry-btn')?.click()`);
  await waitFor('document.querySelector(".api-pill.api-connected") != null && document.querySelector(".report-workspace") != null', 90000, `${view} retry recovery`);
  const recovered = await evaluate(`({ connected: Boolean(document.querySelector('.api-pill.api-connected')), report: Boolean(document.querySelector('.report-workspace')) })`);
  check(view, 'request-retry-recovers', recovered.connected && recovered.report, JSON.stringify(recovered));
  await capture(`${view}-09-retry-recovered`);
}

async function verifyTeacherReport() {
  await evaluate(`localStorage.removeItem('kaoyan408.auth.session'); sessionStorage.clear(); true`);
  await send('Page.navigate', { url: appUrlWithCacheBust() });
  await waitFor('document.querySelector(\'input[name="email"]\') != null', 60000, 'teacher login form');
  await login(TEACHER_EMAIL, TEACHER_PASSWORD, 'teacher login');
  await waitFor('document.querySelector(".sidebar .role-navigation") != null', 60000, 'teacher navigation');
  const labels = await evaluate(`[...document.querySelectorAll('.sidebar .role-navigation button')]
    .filter((node) => node.offsetWidth > 0)
    .map((node) => node.textContent.trim())`);
  check('desktop', 'teacher-report-nav-present', labels.includes('学情报告'), JSON.stringify(labels));
  await evaluate(`[...document.querySelectorAll('.sidebar .role-navigation button')]
    .find((node) => node.offsetWidth > 0 && node.textContent.trim() === '学情报告')?.click()`);
  await waitFor('location.hash === "#/report" && document.querySelector("#teacher-report") != null', 60000, 'teacher report');
  const report = await evaluate(`(() => ({
    hash: location.hash,
    text: document.querySelector('#teacher-report')?.textContent ?? '',
    teacherWorkspace: Boolean(document.querySelector('.teacher-workspace')),
  }))()`);
  check('desktop', 'teacher-report-reachable', report.hash === '#/report' && /班级学情报告/.test(report.text) && report.teacherWorkspace, JSON.stringify(report));
  await capture('desktop-10-teacher-report');
}

async function verifyMobileCenterTabs() {
  const cases = [
    { nav: '学习', hash: '#/knowledge-catalog', tab: '学习计划', targetHash: '#/plan' },
    { nav: '训练', hash: '#/question', tab: '阶段测评', targetHash: '#/test' },
    { nav: '训练', hash: '#/question', tab: '模拟考试', targetHash: '#/mock-exam' },
    { nav: '训练', hash: '#/question', tab: '题库训练', targetHash: '#/question' },
    { nav: '复习', hash: '#/wrong-book', tab: '记忆卡', targetHash: '#/memory-card' },
    { nav: '复习', hash: '#/wrong-book', tab: '错题本', targetHash: '#/wrong-book' },
  ];
  for (const item of cases) {
    await clickPrimaryNav('mobile', item.nav);
    await waitFor(`location.hash === ${JSON.stringify(item.hash)} && document.querySelector('.student-center-tabs') != null`, 60000, `mobile center ${item.nav}`);
    const clicked = await evaluate(`(() => {
      const button = [...document.querySelectorAll('.student-center-tabs button')]
        .find((node) => node.offsetWidth > 0 && node.textContent.trim() === ${JSON.stringify(item.tab)});
      button?.click();
      return Boolean(button);
    })()`);
    await waitFor(`location.hash === ${JSON.stringify(item.targetHash)}`, 30000, `mobile tab ${item.tab}`);
    const state = await evaluate(`(() => {
      const tabs = document.querySelector('.student-center-tabs');
      const active = tabs?.querySelector('button[aria-selected="true"]')?.textContent?.trim() ?? '';
      return {
        active,
        pageWidth: document.documentElement.scrollWidth,
        viewportWidth: document.documentElement.clientWidth,
        tabOverflow: tabs ? getComputedStyle(tabs).overflowX : '',
      };
    })()`);
    check('mobile', `center-tab-${item.tab}`, clicked && state.active === item.tab, JSON.stringify(state));
    check('mobile', `no-page-overflow-${item.tab}`, state.pageWidth <= state.viewportWidth + 1, JSON.stringify(state));
  }
}

async function login(email, password, label) {
  await evaluate(fillInput('form input[name="email"]', email));
  await evaluate(fillInput('form input[name="password"]', password));
  await evaluate(`document.querySelector('form')?.requestSubmit()`);
  await waitFor('document.querySelector(".role-navigation") != null && !document.querySelector(\'input[name="email"]\')', 60000, label);
}

async function submitReasonPromptIfPresent(view) {
  await wait(500);
  const submitted = await evaluate(`(() => {
    const dialog = [...document.querySelectorAll('.error-reason-overlay, .overlay, [role="dialog"]')]
      .find((node) => /错因自评|为什么做错|错误原因|选择错误原因|提交错因|重做已答对/.test(
        (node.getAttribute('aria-label') ?? '') + ' ' + (node.textContent ?? ''),
      ));
    if (!dialog) return false;
    const radio = dialog.querySelector('input[type="radio"]:not(:checked)') ?? dialog.querySelector('input[type="radio"]');
    radio?.click();
    const submit = [...dialog.querySelectorAll('button')]
      .find((node) => /确认|提交|继续/.test(node.textContent ?? '') && !node.disabled);
    submit?.click();
    return Boolean(submit);
  })()`);
  if (submitted) {
    await waitFor(`![...document.querySelectorAll('.error-reason-overlay, [role="dialog"]')]
      .some((node) => /错因自评|为什么做错|提交错因|重做已答对/.test(
        (node.getAttribute('aria-label') ?? '') + ' ' + (node.textContent ?? ''),
      ))`, 30000, `${view} reason prompt close`);
  }
  check(view, 'reason-prompt-handled', true, submitted ? 'reason prompt submitted' : 'no reason prompt shown');
}

async function clickPrimaryNav(view, label) {
  const selector = view === 'mobile' ? 'nav.bottom-nav button' : '.sidebar .role-navigation button';
  const clicked = await evaluate(`(() => {
    const button = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find((node) => node.offsetWidth > 0 && node.textContent.trim() === ${JSON.stringify(label)});
    button?.click();
    return Boolean(button);
  })()`);
  if (!clicked) throw new Error(`Missing primary nav: ${label}`);
  await wait(500);
}

async function clickTheme(label) {
  await evaluate(`[...document.querySelectorAll('.theme-switch button')]
    .find((node) => node.textContent.trim() === ${JSON.stringify(label)})?.click()`);
}

function check(view, name, ok, detail) {
  const item = { view, name, ok: Boolean(ok), detail: detail ?? '' };
  checks.push(item);
  console.log(ok ? 'PASS' : 'FAIL', view, name, detail ?? '');
}

function appUrlWithCacheBust() {
  const parsed = new URL(APP_URL);
  parsed.searchParams.set('b7', String(Date.now()));
  return parsed.toString();
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(`Page error: ${JSON.stringify(result.exceptionDetails).slice(0, 500)}`);
  return result.result.value;
}

async function waitFor(expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      if (await evaluate(expression)) return true;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await wait(400);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError}` : ''}`);
}

async function capture(name) {
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const file = path.join(OUT_DIR, `${name}.png`);
  await writeFile(file, Buffer.from(shot.data, 'base64'));
  screenshots.push(file);
}

async function stopBrowser() {
  try { socket?.close(); } catch {}
  try { chromeProcess?.kill(); } catch {}
  socket = null;
  chromeProcess = null;
  pending.clear();
  await wait(250);
}

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++messageId;
    pending.set(id, { resolve, reject });
    socket.send({ id, method, params });
  });
}

async function waitForDebuggingPort(port) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json`);
      if (response.ok) return response.json();
    } catch {}
    await wait(250);
  }
  throw new Error('Could not connect to Chrome debugging port');
}

async function createDevToolsSocket(webSocketUrl) {
  const parsed = new URL(webSocketUrl);
  const sock = connect(Number(parsed.port), parsed.hostname);
  const listeners = new Set();
  let buffer = Buffer.alloc(0);
  sock.on('error', () => {});

  await new Promise((resolve, reject) => {
    sock.once('error', reject);
    sock.once('connect', () => {
      const key = randomBytes(16).toString('base64');
      sock.write([
        `GET ${parsed.pathname}${parsed.search} HTTP/1.1`,
        `Host: ${parsed.host}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        `Sec-WebSocket-Version: 13`,
        '',
        '',
      ].join('\r\n'));
      const onData = (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const header = buffer.subarray(0, headerEnd).toString('utf8');
        if (!header.startsWith('HTTP/1.1 101')) {
          reject(new Error(`CDP upgrade failed: ${header}`));
          return;
        }
        sock.off('data', onData);
        sock.off('error', reject);
        buffer = buffer.subarray(headerEnd + 4);
        sock.on('data', (data) => {
          buffer = Buffer.concat([buffer, data]);
          buffer = readFrames(buffer, listeners);
        });
        if (buffer.length > 0) buffer = readFrames(buffer, listeners);
        resolve();
      };
      sock.on('data', onData);
    });
  });

  return {
    on(event, listener) { if (event === 'message') listeners.add(listener); },
    send(payload) { sock.write(encodeFrame(JSON.stringify(payload))); },
    close() { sock.end(); },
  };
}

function readFrames(buffer, listeners) {
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const second = buffer[offset + 1];
    let length = second & 0x7f;
    let headerLength = 2;
    if (length === 126) {
      if (offset + 4 > buffer.length) break;
      length = buffer.readUInt16BE(offset + 2);
      headerLength = 4;
    } else if (length === 127) {
      if (offset + 10 > buffer.length) break;
      length = buffer.readUInt32BE(offset + 2) * 2 ** 32 + buffer.readUInt32BE(offset + 6);
      headerLength = 10;
    }
    const frameEnd = offset + headerLength + length;
    if (frameEnd > buffer.length) break;
    if ((buffer[offset] & 0x0f) === 1) {
      const message = JSON.parse(buffer.subarray(offset + headerLength, frameEnd).toString('utf8'));
      for (const listener of listeners) listener(message);
    }
    offset = frameEnd;
  }
  return buffer.subarray(offset);
}

function encodeFrame(text) {
  const payload = Buffer.from(text);
  const mask = randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, 0x80 | payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(payload.length, 6);
  }
  const masked = Buffer.alloc(payload.length);
  for (let index = 0; index < payload.length; index += 1) masked[index] = payload[index] ^ mask[index % 4];
  return Buffer.concat([header, mask, masked]);
}

function fillInput(selector, value) {
  return `(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(element, ${JSON.stringify(value)});
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`;
}
