/**
 * UI-REDESIGN-001 Phase 2/3 原型截图脚本（只读）。
 * 用系统 Chrome headless + CDP 截取 design/ui-redesign-001 下三个方向 × 三屏。
 *
 * 用法：node scripts/prototype-capture.mjs
 * 可选：CHROME_PATH / PROTO_PORT / PROTO_OUT
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '..');
const designDir = join(root, 'design', 'ui-redesign-001');
const outDir = resolve(process.env.PROTO_OUT ?? 'docs/qa/2026-12-17/ui-redesign-shots');
const chromePath = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = Number(process.env.PROTO_PORT ?? 9444);
const profileDir = resolve(`.tmp-proto-profile-${Date.now()}`);

const directions = [
  { id: 'a', file: 'a-minimal.html' },
  { id: 'b', file: 'b-tech.html' },
  { id: 'c', file: 'c-focus.html' },
];
const views = ['home', 'practice', 'review'];

if (!existsSync(chromePath)) {
  console.error(`Chrome not found: ${chromePath}`);
  process.exit(1);
}
await mkdir(outDir, { recursive: true });

const chrome = spawn(chromePath, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--hide-scrollbars',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profileDir}`,
  '--allow-file-access-from-files',
  '--window-size=1440,900',
  'about:blank',
], { stdio: 'ignore', windowsHide: true });

const manifest = { generatedAt: new Date().toISOString(), shots: [] };
const consoleErrors = [];

try {
  await waitForCdp(port);
  const targets = await cdpJson(`http://127.0.0.1:${port}/json/list`);
  const target = targets.find((item) => item.type === 'page');
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await shoot(cdp, 'index', pathToFileURL(join(designDir, 'index.html')).href);

  for (const dir of directions) {
    for (const view of views) {
      const base = pathToFileURL(join(designDir, dir.file)).href;
      const url = `${base}?v=${view}#${view}`;
      const name = `${dir.id}-${view}-desktop`;
      await shoot(cdp, name, url, 'desktop');
    }
    const homeUrl = `${pathToFileURL(join(designDir, dir.file)).href}?v=home-m#home`;
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await shoot(cdp, `${dir.id}-home-mobile`, homeUrl, 'mobile');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  }
  await cdp.close();
} finally {
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  chrome.kill();
  console.log(`manifest: ${join(outDir, 'manifest.json')}`);
  try {
    await rm(profileDir, { recursive: true, force: true });
  } catch {
    // Chrome may still hold Crashpad files; the temp profile is disposable.
  }
}

async function shoot(cdp, name, url, viewport = 'desktop') {
  consoleErrors.length = 0;
  await cdp.send('Page.navigate', { url });
  await waitForReady(cdp);
  await delay(700);
  const metrics = await cdp.evaluate(`(() => ({
    h1: [...document.querySelectorAll('h1')].filter(n => n.offsetParent !== null).map(n => n.innerText.trim()),
    buttons: [...document.querySelectorAll('button')].filter(n => n.offsetParent !== null).length,
    unnamed: [...document.querySelectorAll('button')].filter(n => n.offsetParent !== null && !(n.innerText || '').trim() && !n.getAttribute('aria-label')).length,
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    docHeight: document.documentElement.scrollHeight,
    view: (location.hash || '#').slice(1)
  }))()`);
  const full = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  await writeFile(join(outDir, `${name}.png`), Buffer.from(full.data, 'base64'));
  const fold = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(outDir, `${name}-fold.png`), Buffer.from(fold.data, 'base64'));
  manifest.shots.push({ name, viewport, url, metrics, consoleErrors: [...consoleErrors] });
  console.log(`${name} h1=${JSON.stringify(metrics.h1)} buttons=${metrics.buttons} unnamed=${metrics.unnamed} overflow=${metrics.scrollWidth > metrics.innerWidth ? 'YES' : 'no'} h=${metrics.docHeight}`);
}

async function cdpJson(url) {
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

async function waitForReady(cdp) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const state = await cdp.evaluate('document.readyState');
    if (state === 'complete') return;
    await delay(100);
  }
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
      if (message.error) rejectMessage(new Error(message.error.message));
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
      const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    },
    close() {
      socket.close();
    },
  };
}
