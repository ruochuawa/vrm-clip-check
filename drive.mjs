// 开一个看不见窗口的 Edge，用调试口操作网页。只关自己开的。
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function edgePath() {
  const found = [
    process.env.EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].find((p) => p && existsSync(p));
  if (!found) throw new Error('没有找到 Edge。可以设 EDGE_PATH 指向浏览器程序');
  return found;
}

export async function launch(url, { size = [1440, 900], dpr = 1 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'clip-edge-'));
  const port = 9400 + Math.floor(Math.random() * 400);
  const edge = spawn(edgePath(), [
    '--headless=new', '--touch-events=disabled', `--remote-debugging-port=${port}`,
    `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
    '--disable-sync', '--disable-extensions', '--mute-audio', `--window-size=${size}`,
    'about:blank',
  ], { stdio: 'ignore' });
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(250);
    page = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null);
  }
  if (!page) throw new Error('Edge 调试页没有起来');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const wait = new Map();
  const log = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { wait.get(m.id)?.(m); wait.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') log.push('报错 ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300));
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
      log.push(m.params.type + ' ' + m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 200));
    }
  };
  const send = (method, params = {}) => new Promise((r) => { id += 1; wait.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const KEYS = { Space: [' ', 32], Escape: ['Escape', 27], ShiftLeft: ['Shift', 16] };
  const p = {
    send, log, dir,
    async run(code) {
      const r = await send('Runtime.evaluate', { expression: `(async () => {${code}\n})()`, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
      return r.result?.result?.value;
    },
    async until(expr, seconds = 30) {
      const t = Date.now();
      while (Date.now() - t < seconds * 1000) {
        if (await p.run(`return Boolean(${expr})`)) return Date.now() - t;
        await sleep(100);
      }
      return -1;
    },
    key: (type, code) => {
      const [key, vk] = KEYS[code] ?? [code.slice(-1).toLowerCase(), code.charCodeAt(code.length - 1)];
      return send('Input.dispatchKeyEvent', { type: type === 'down' ? 'rawKeyDown' : 'keyUp', code, key, windowsVirtualKeyCode: vk });
    },
    async shot(file, format = 'jpeg') {
      writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format, ...(format === 'jpeg' ? { quality: 82 } : {}) })).result.data, 'base64'));
    },
    async close() {
      await send('Browser.close').catch(() => {});
      await sleep(900);
      if (edge.exitCode === null) edge.kill();
      await sleep(400);
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* 临时目录下次再清 */ }
    },
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: dpr, mobile: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(Navigator.prototype,'maxTouchPoints',{get:()=>0})" });
  await send('Page.navigate', { url });
  return p;
}
