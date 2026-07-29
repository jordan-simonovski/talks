#!/usr/bin/env node
// Build step: render slide PNGs for every talk that doesn't already have them.
//
//   node tools/build-slides.mjs
//
// Runs from vercel.json's buildCommand so the images don't have to be committed.
// Deliberately non-fatal: the deck shell hides its copy/download buttons when a
// talk has no slides/ directory, so a render failure ships a working site
// without those two buttons rather than failing the deploy.

import { spawn, execFile } from 'node:child_process';
import { readdir, access, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);

const repoRoot = resolve(import.meta.dirname, '..');
const exists = (p) => access(p).then(() => true, () => false);

// Chrome, in order: explicit override, then a local desktop install. A build
// machine has neither, and falls through to downloadChrome().
async function findChrome() {
  if (process.env.CHROME_PATH && await exists(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  for (const p of [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]) {
    if (await exists(p)) return p;
  }
  return null;
}

// Vercel's build image ships no browser, so fetch one. @puppeteer/browsers is a
// small download-only CLI (no Puppeteer runtime). --format '{{path}}' makes it
// print just the executable — the default output can't be split on whitespace,
// since the path contains spaces on macOS ("Google Chrome for Testing.app").
async function downloadChrome() {
  const dest = join(tmpdir(), 'deck-browsers');
  console.log('build-slides: no local Chrome — downloading one');
  // Pinned, with lifecycle scripts off: there is no package.json here, so an
  // unpinned `npx -y` would run whatever that dependency tree publishes next,
  // inside the container that writes the whole deploy.
  const { stdout } = await run('npx', [
    '-y', '--ignore-scripts', '--', '@puppeteer/browsers@3.0.6',
    'install', 'chrome@stable', '--path', dest, '--format', '{{path}}',
  ], { timeout: 10 * 60 * 1000, maxBuffer: 10 * 1024 * 1024 });
  const path = stdout.trim();
  if (!path || !(await exists(path))) throw new Error(`could not locate the downloaded browser (got "${path}")`);
  return path;
}

const talks = [];
for (const entry of await readdir(repoRoot, { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'assets' || entry.name === 'tools') continue;
  if (await exists(join(repoRoot, entry.name, 'deck.html'))) talks.push(entry.name);
}

if (!talks.length) {
  console.log('build-slides: no talks with a deck.html — nothing to do');
  process.exit(0);
}

let chrome = await findChrome();
if (!chrome) {
  try {
    chrome = await downloadChrome();
  } catch (e) {
    console.warn(`build-slides: no browser available (${e.message}); skipping slide images — the deck still works, without copy/download`);
    process.exit(0);
  }
}
console.log(`build-slides: using ${chrome}`);

for (const talk of talks) {
  // An already-populated slides/ costs nothing (a local export, say). Vercel does
  // not cache it — see the README; this is not a deploy-to-deploy cache.
  const dir = join(repoRoot, talk, 'slides');
  if (await exists(dir) && (await readdir(dir)).some((f) => f.endsWith('.png'))) {
    console.log(`build-slides: ${talk} already has slides — skipping`);
    continue;
  }
  const code = await new Promise((res) => {
    const p = spawn(process.execPath, [join(repoRoot, 'tools', 'export-slides.mjs'), talk], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: { ...process.env, CHROME_PATH: chrome },
    });
    // A hung render must not hang the deploy.
    const watchdog = setTimeout(() => p.kill('SIGKILL'), 15 * 60 * 1000);
    p.on('exit', (c) => { clearTimeout(watchdog); res(c); });
    p.on('error', () => { clearTimeout(watchdog); res(1); });
  });
  if (code !== 0) {
    // Discard a partial render: any leftover PNG would read as a cache hit next
    // run, and the shell only probes slide 1 — so it would offer copy/download
    // and then fail on every slide the aborted run never reached.
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    console.warn(`build-slides: ${talk} failed to render (exit ${code}) — continuing without its images`);
  }
}
