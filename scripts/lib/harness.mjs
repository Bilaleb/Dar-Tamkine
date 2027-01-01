// Shared Playwright harness: tiny static server + headless Chromium with software WebGL.
// The Three.js CDN request is fulfilled from scripts/vendor/three.min.js so the checks also run offline.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json', '.png':'image/png', '.mp3':'audio/mpeg', '.webmanifest':'application/manifest+json' };

export function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let p;
      try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { p = '/'; }
      if (p === '/') p = '/index.html';
      const file = path.join(ROOT, p);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, url: 'http://127.0.0.1:' + srv.address().port }));
  });
}

// Headless Chromium needs the usual Chromium shared libraries. On minimal Linux boxes without them,
// the checks can still run if the libs are unpacked locally (e.g. /tmp/sysroot or OW_SYSROOT).
export function browserEnv() {
  const env = { ...process.env };
  const roots = [process.env.OW_SYSROOT, '/tmp/sysroot'].filter(Boolean).filter((d) => fs.existsSync(d + '/usr/lib/x86_64-linux-gnu'));
  if (roots.length) {
    const extra = roots.flatMap((r) => [r + '/usr/lib/x86_64-linux-gnu', r + '/lib/x86_64-linux-gnu']);
    env.LD_LIBRARY_PATH = extra.concat(env.LD_LIBRARY_PATH ? [env.LD_LIBRARY_PATH] : []).join(':');
    // Chromium aborts without a fontconfig setup + at least one font
    for (const r of roots) {
      const fc = r + '/etc/fonts/fonts.conf';
      if (fs.existsSync(fc)) { env.FONTCONFIG_PATH = r + '/etc/fonts'; env.FONTCONFIG_FILE = fc; break; }
    }
  }
  return env;
}

export async function launch() {
  return chromium.launch({
    headless: true,
    env: browserEnv(),
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox']
  });
}

export async function newGamePage(browser, baseUrl, opts = {}) {
  const ctx = await browser.newContext({
    viewport: opts.viewport || { width: 390, height: 844 },
    deviceScaleFactor: opts.dpr || 2,
    hasTouch: true,
    isMobile: true,
    reducedMotion: opts.reducedMotion || 'no-preference'
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') {
      const txt = m.text();
      if (!/favicon|Failed to load resource/.test(txt)) errors.push('console: ' + txt);
    }
  });
  // Deterministic speech-synthesis stub so roast voice lines can be verified in headless Chromium
  await page.addInitScript(() => {
    window.__spoken = [];
    try {
      window.SpeechSynthesisUtterance = function (t) { this.text = t; };
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        value: { speak: function (u) { window.__spoken.push(String(u && u.text)); }, cancel: function () {}, getVoices: function () { return []; } }
      });
    } catch (e) {}
  });
  const vendor = path.join(ROOT, 'scripts', 'vendor', 'three.min.js');
  await page.route('**/three@0.155.0/**', (route) => {
    if (opts.blockThree) return route.abort();
    if (fs.existsSync(vendor)) return route.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(vendor) });
    return route.continue();
  });
  if (opts.blockRoastClips) await page.route('**/audio/roast_*.mp3', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }));
  await page.goto(baseUrl + '/', { waitUntil: 'load' });
  if (!opts.blockThree) {
    try { await page.waitForFunction(() => window.__owTest && window.__OW && window.__OW.ready === true, null, { timeout: 20000 }); }
    catch (e) { errors.push('3D engine not ready: ' + e.message); }
  }
  try { await page.waitForFunction(() => { const m = document.getElementById('menuScreen'); return m && !m.classList.contains('hidden'); }, null, { timeout: 12000 }); }
  catch (e) { errors.push('menu never shown: ' + e.message); }
  return { ctx, page, errors };
}

export function assert(cond, msg, failures) {
  if (!cond) failures.push(msg);
  return !!cond;
}
