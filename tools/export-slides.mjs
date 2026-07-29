#!/usr/bin/env node
// Render each slide of an exported deck to a PNG.
//
//   node tools/export-slides.mjs <talk-dir> [--scale 1] [--settle 400]
//
// Zero dependencies: serves the repo over a throwaway HTTP server and drives the
// locally installed Chrome over CDP via Node's built-in WebSocket. The PNGs it
// writes are what the deck shell offers for download and clipboard copy —
// rasterizing in the browser instead would drop the deck's bundled webfonts,
// since an SVG/foreignObject snapshot won't load them.
//
// Re-run this after re-exporting a deck; the slide count is read from the deck.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';

const CHROME = process.env.CHROME_PATH
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DESIGN_W = 1920;
const DESIGN_H = 1080;

const [talkDir, ...rest] = process.argv.slice(2);
if (!talkDir) {
  console.error('usage: node tools/export-slides.mjs <talk-dir> [--scale 1] [--settle 400]');
  process.exit(1);
}
const flag = (name, fallback) => {
  const i = rest.indexOf('--' + name);
  return i === -1 ? fallback : rest[i + 1];
};
// `|| default` also catches a non-numeric flag value — a NaN settle would
// silently become a 0ms wait and capture slides mid-animation.
const scale = Number(flag('scale', '1')) || 1;
const settle = Number(flag('settle', '400')) || 400;

const repoRoot = resolve(import.meta.dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

// --- static server (the deck's blob scripts need a real origin, not file://) ---
const server = createServer(async (req, res) => {
  try {
    const rel = decodeURIComponent(req.url.split('?')[0]);
    const path = join(repoRoot, rel);
    // Compare with the separator so a sibling dir like `talks-other` can't pass
    // a bare prefix check.
    if (path !== repoRoot && !path.startsWith(repoRoot + sep)) return res.writeHead(403).end();
    // Only the deck is ever requested, so serve nothing else: the client is a
    // browser running the deck's own scripts, and this would otherwise hand it
    // any file in the repo (dotfiles included).
    if (!TYPES[extname(path)] || rel.split('/').some((s) => s.startsWith('.'))) {
      return res.writeHead(403).end();
    }
    const body = await readFile(path);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

// --- launch Chrome, read the CDP endpoint off stderr ---
const profile = await mkdtemp(join(tmpdir(), 'deck-export-'));
// Build containers run without the kernel namespaces Chrome's sandbox needs, and
// their /dev/shm is tiny — without these it dies on startup there. Linux is in
// the condition because CI/VERCEL sit behind a Vercel project toggle, and if
// they're absent Chrome would die with no clear reason; macOS keeps its sandbox.
const ciFlags = (process.platform === 'linux' || process.env.CI || process.env.VERCEL)
  ? ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
  : [];
const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  ...ciFlags,
  `--window-size=${DESIGN_W},${DESIGN_H}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

// Everything below can throw before the try/finally that owns cleanup (Chrome
// never reporting an endpoint, the socket refusing) — without this an aborted
// run leaves a live headless Chrome and a temp profile behind, and the next talk
// in the build spawns another.
process.on('exit', () => {
  try { chrome.kill(); } catch {}
  try { server.close(); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
});

const wsUrl = await new Promise((res, rej) => {
  let buf = '';
  const timer = setTimeout(() => rej(new Error('Chrome did not report a CDP endpoint within 20s')), 20000);
  chrome.stderr.on('data', (d) => {
    buf += d;
    // Require the trailing newline: a chunk boundary mid-line would otherwise
    // match a truncated URL (e.g. a cut-off port) that fails to connect.
    const m = buf.match(/(ws:\/\/\S+)\s/);
    if (m) { clearTimeout(timer); res(m[1]); }
  });
  chrome.on('exit', (code) => { clearTimeout(timer); rej(new Error(`Chrome exited early (${code}). Set CHROME_PATH if Chrome lives elsewhere.`)); });
});

// --- minimal CDP client ---
const ws = new WebSocket(wsUrl);
await new Promise((r, rej) => { ws.onopen = r; ws.onerror = () => rej(new Error('could not connect to Chrome')); });
let nextId = 1;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
};
// Without this, a Chrome that dies mid-export (OOM on a big deck, say) leaves
// every in-flight command unsettled and the process hangs forever instead of
// failing — which would hang the build that spawned it.
ws.onclose = ws.onerror = () => {
  for (const p of pending.values()) p.reject(new Error('CDP connection closed'));
  pending.clear();
};
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});

const cleanup = async () => {
  try { ws.close(); } catch {}
  chrome.kill();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  server.close();
};

try {
  const url = `${origin}/${talkDir}/deck.html`;
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const evaluate = async (expression, awaitPromise = true) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };

  await send('Page.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: DESIGN_W, height: DESIGN_H, deviceScaleFactor: scale, mobile: false }, sessionId);
  await send('Page.navigate', { url }, sessionId);

  // Wait for the deck to boot its <deck-stage> and collect slides, then drop the
  // chrome that isn't part of a slide and freeze animations so captures are
  // deterministic rather than caught mid-transition.
  const total = await evaluate(`(async () => {
    const deadline = Date.now() + 30000;
    let stage;
    while (Date.now() < deadline) {
      stage = document.querySelector('deck-stage');
      if (stage && typeof stage.goTo === 'function' && stage.length > 0) break;
      await new Promise(r => setTimeout(r, 100));
    }
    if (!stage || !stage.length) throw new Error('no deck-stage with slides found in deck.html');
    stage.setAttribute('no-rail', '');
    // The deck tags its own non-slide chrome (thumbnail rail, prev/next overlay,
    // resize handle) as .export-hidden — honour that convention so none of it
    // gets baked into the captures.
    const sr = stage.shadowRoot;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('.export-hidden{display:none!important}');
    sr.adoptedStyleSheets = [...sr.adoptedStyleSheets, sheet];
    const s = document.createElement('style');
    s.textContent = '*,*::before,*::after{animation-delay:-99s!important;animation-duration:.001s!important;transition:none!important}';
    document.head.appendChild(s);
    await document.fonts.ready;
    return stage.length;
  })()`);

  const dir = join(repoRoot, talkDir, 'slides');
  await mkdir(dir, { recursive: true });
  const pad = String(total).length;
  console.log(`${talkDir}: ${total} slides -> ${talkDir}/slides/ at ${DESIGN_W * scale}x${DESIGN_H * scale}`);

  for (let i = 0; i < total; i++) {
    await evaluate(`(async () => {
      const stage = document.querySelector('deck-stage');
      stage.goTo(${i});
      await document.fonts.ready;
      await new Promise(r => setTimeout(r, ${settle}));
    })()`);
    const { data } = await send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
      // clip is in CSS px and scale stays 1 — deviceScaleFactor above already
      // provides the resolution multiplier, and setting both would square it.
      clip: { x: 0, y: 0, width: DESIGN_W, height: DESIGN_H, scale: 1 },
    }, sessionId);
    const name = String(i + 1).padStart(pad, '0') + '.png';
    await writeFile(join(dir, name), Buffer.from(data, 'base64'));
    process.stdout.write(`\r  ${i + 1}/${total}`);
  }
  console.log('\ndone');
} finally {
  await cleanup();
}
