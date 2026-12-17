/**
 * UI-REDESIGN-001 Phase 1 审计截图脚本。
 *
 * 只读：不做业务写入；通过 /auth/login 获取会话后写入浏览器 localStorage，
 * 用系统 Chrome headless + CDP 截取桌面/移动视口页面，并导出页面文本摘要。
 *
 * 用法：
 *   AUDIT_EMAIL=... AUDIT_PASSWORD=... node scripts/audit-ui-capture.mjs
 * 可选：
 *   AUDIT_WEB=http://localhost:5173
 *   AUDIT_OUT=docs/qa/2026-12-17/ui-audit
 *   CHROME_PATH=...
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const web = process.env.AUDIT_WEB ?? 'http://localhost:5173';
const outDir = resolve(process.env.AUDIT_OUT ?? 'docs/qa/2026-12-17/ui-audit');
const chromePath = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = Number(process.env.AUDIT_CDP_PORT ?? 9333);
const profileDir = resolve(`.tmp-audit-profile-${Date.now()}`);

const pages = [
  { id: 'auth', hash: '#/dashboard', login: false, note: '登录页' },
  { id: 'home', hash: '#/dashboard', note: '学生首页' },
  { id: 'learn-knowledge', hash: '#/knowledge-catalog', note: '学习-知识目录' },
  { id: 'learn-plan', hash: '#/plan', note: '学习-计划' },
  { id: 'practice-bank', hash: '#/question', note: '训练-题库' },
  { id: 'practice-real-exam', hash: '#/real-exam', note: '训练-真题' },
  { id: 'practice-test', hash: '#/test', note: '训练-阶段测评' },
  { id: 'review-wrong', hash: '#/wrong-book', note: '复习-错题' },
  { id: 'review-memory', hash: '#/memory-card', note: '复习-记忆卡' },
  { id: 'analytics', hash: '#/report', note: '分析-学情' },
  { id: 'ai', hash: '#/ai', note: 'AI 助教' },
];

const viewports = [
  { id: 'desktop', width: 1440, height: 900, mobile: false, scale: 1 },
  { id: 'mobile', width: 390, height: 844, mobile: true, scale: 2 },
];

if (!existsSync(chromePath)) {
  console.error(`Chrome not found: ${chromePath}`);
  process.exit(1);
}

await mkdir(outDir, { recursive: true });

const session = await login();
const chrome = spawn(chromePath, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--hide-scrollbars',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profileDir}`,
  '--window-size=1440,900',
  'about:blank',
], { stdio: 'ignore', windowsHide: true });

const manifest = { generatedAt: new Date().toISOString(), web, login: session.user, pages: [], findings: [] };

try {
  await waitForCdp(port);
  const targets = await cdpJson(`http://127.0.0.1:${port}/json/list`);
  const pageTarget = targets.find((target) => target.type === 'page');
  const cdp = await connect(pageTarget.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  const consoleErrors = [];
  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      consoleErrors.push(params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
    }
  });
  cdp.on('Network.responseReceived', (params) => {
    if (params.response.status >= 400) {
      consoleErrors.push(`HTTP ${params.response.status} ${params.response.url}`);
    }
  });

  for (const viewport of viewports) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.scale,
      mobile: viewport.mobile,
    });
    for (const page of pages) {
      if (process.env.AUDIT_PAGES && !process.env.AUDIT_PAGES.split(',').includes(page.id)) continue;
      consoleErrors.length = 0;
      const url = `${web}/${page.hash}`;
      await cdp.send('Page.navigate', { url });
      await waitForReady(cdp);
      if (page.login === false) {
        await cdp.evaluate('localStorage.removeItem("kaoyan408.auth.session")');
        await cdp.send('Page.reload', { ignoreCache: true });
        await waitForReady(cdp);
      } else {
        await cdp.evaluate(`localStorage.setItem("kaoyan408.auth.session", ${JSON.stringify(JSON.stringify(session))})`);
        await cdp.send('Page.reload', { ignoreCache: true });
        await waitForReady(cdp);
        await delay(2600);
      }
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      const file = resolve(outDir, `${page.id}-${viewport.id}.png`);
      await writeFile(file, Buffer.from(shot.data, 'base64'));
      const foldShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(resolve(outDir, `${page.id}-${viewport.id}-fold.png`), Buffer.from(foldShot.data, 'base64'));
      const text = await cdp.evaluate('document.body.innerText');
      await writeFile(resolve(outDir, `${page.id}-${viewport.id}.txt`), text ?? '');
      const metrics = await cdp.evaluate(`(() => {
        const buttons = [...document.querySelectorAll('button')];
        const unnamed = buttons.filter((b) => !(b.textContent || '').trim() && !b.getAttribute('aria-label')).length;
        const unnamedSamples = buttons
          .filter((b) => !(b.textContent || '').trim() && !b.getAttribute('aria-label'))
          .slice(0, 6)
          .map((b) => b.outerHTML.slice(0, 180));
        const inputs = [...document.querySelectorAll('input')];
        const unlabeled = inputs.filter((i) => !i.labels?.length && !i.getAttribute('aria-label') && !i.getAttribute('placeholder')).length;
        const h1 = [...document.querySelectorAll('h1')].map((n) => n.innerText.trim()).slice(0, 3);
        return { buttons: buttons.length, unnamed, unnamedSamples, inputs: inputs.length, unlabeled, h1,
          scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
          docHeight: document.documentElement.scrollHeight,
          firstContentTop: (() => { const node = document.querySelector('.student-workspace-sections > *:nth-child(2)'); return node ? Math.round(node.getBoundingClientRect().top + window.scrollY) : null; })(),
          textLength: document.body.innerText.length };
      })()`);
      manifest.pages.push({ id: page.id, note: page.note, viewport: viewport.id, url, file: file.replaceAll('\\', '/'), metrics, consoleErrors: [...consoleErrors] });
      console.log(`captured ${page.id}-${viewport.id} buttons=${metrics.buttons} unnamed=${metrics.unnamed} overflow=${metrics.scrollWidth > metrics.innerWidth ? 'YES' : 'no'}`);
    }
  }
  await cdp.close();
} finally {
  chrome.kill();
  await writeFile(resolve(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`manifest: ${resolve(outDir, 'manifest.json')}`);
  try {
    await rm(profileDir, { recursive: true, force: true });
  } catch {
    // Chrome may still hold Crashpad files; the temp profile is disposable.
  }
}

async function login() {
  const email = process.env.AUDIT_EMAIL;
  const password = process.env.AUDIT_PASSWORD;
  if (!email || !password) throw new Error('AUDIT_EMAIL / AUDIT_PASSWORD required');
  const response = await fetch('http://127.0.0.1:3000/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error(`login failed: ${response.status}`);
  const body = await response.json();
  return { token: body.accessToken, accessToken: body.accessToken, expiresIn: body.expiresIn, user: body.user };
}

function cdpJson(url) {
  return fetch(url).then((response) => response.json());
}

async function waitForCdp(portNumber) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const targets = await cdpJson(`http://127.0.0.1:${portNumber}/json/list`);
      if (targets.length > 0) return;
    } catch {
      // still starting
    }
    await delay(250);
  }
  throw new Error('Chrome CDP did not start');
}

async function connect(wsUrl) {
  const socket = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const handlers = new Map();
  const opened = new Promise((resolveOpen, rejectOpen) => {
    socket.onopen = resolveOpen;
    socket.onerror = (event) => rejectOpen(new Error(`ws error ${event.message ?? ''}`));
  });
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolveMessage, rejectMessage } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) rejectMessage(new Error(`${message.error.message}`));
      else resolveMessage(message.result);
      return;
    }
    if (message.method && handlers.has(message.method)) {
      for (const handler of handlers.get(message.method)) handler(message.params);
    }
  };
  await opened;
  return {
    send(method, params = {}) {
      const id = nextId++;
      socket.send(JSON.stringify({ id, method, params }));
      return new Promise((resolveMessage, rejectMessage) => {
        pending.set(id, { resolveMessage, rejectMessage });
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            rejectMessage(new Error(`CDP timeout: ${method}`));
          }
        }, 30000);
      });
    },
    on(method, handler) {
      if (!handlers.has(method)) handlers.set(method, []);
      handlers.get(method).push(handler);
    },
    async evaluate(expression) {
      const result = await this.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    },
    close() {
      socket.close();
    },
  };
}

async function waitForReady(cdp) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const state = await cdp.evaluate('document.readyState');
    if (state === 'complete') return;
    await delay(100);
  }
}
