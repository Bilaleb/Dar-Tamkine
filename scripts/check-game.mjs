#!/usr/bin/env node
// One-command end-to-end check for "Operation Istanbul": node scripts/check-game.mjs (npm test)
// Covers: inline-script syntax, site sync, tutorial (complete + skip), Missions 1-3 x Easy/Normal/Hard
// (bot balance), Continue after mid-mission reload (on foot + driving), vehicle enter/drive/exit,
// coin respawn, Daily Run determinism, roast voice lines, reduced motion, adaptive quality + pause menu,
// landscape full-viewport layout, ambience/mute/visibility gating, 2D fallback config parity.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, startServer, launch, newGamePage, assert } from './lib/harness.mjs';
import { runBalance } from './lib/balance.mjs';
import { BOT_SOURCE } from './lib/bot.mjs';

// Page-side path follower (A* on the real collision map) used by the interaction checks
const NAV_SRC = String.raw`
window.__navTo=function(tx,tz,tol,dash){
  const T=window.__owTest, dt=1/60; const g=window.__bot.grid();
  let path=null,key='',pi=0,stuck=0,lx=0,lz=0;
  for(let i=0;i<2400;i++){
    const inf=T.owinfo(); const d=Math.hypot(tx-inf.px,tz-inf.pz); if(d<tol) return true;
    if(!path||key!==tx+','+tz||pi>=path.length||stuck>0.35){ const p=window.__bot.astar(g, inf.px,inf.pz, tx,tz); if(p){ path=p; key=tx+','+tz; pi=0; } stuck=0; }
    if(!path) return false;
    let wp=path[pi]||path[path.length-1];
    while(pi<path.length-1 && Math.hypot(wp.x-inf.px,wp.z-inf.pz)<30){ pi++; wp=path[pi]; }
    T.cam(Math.atan2(wp.x-inf.px, wp.z-inf.pz)); T.input(0,1,!!dash); T.step(dt);
    const moved=Math.hypot(inf.px-lx, inf.pz-lz); stuck = moved<0.4 ? stuck+dt : 0; lx=inf.px; lz=inf.pz;
  }
  return false;
};`;

const failures = [];
const passes = [];
let normalCamLead = 0;
const step = async (name, fn) => {
  try {
    const r = await fn();
    if (r === false) { failures.push(name + ': assertion failed'); console.log('FAIL', name); }
    else { passes.push(name); console.log('ok  ', name); }
  } catch (e) {
    failures.push(name + ': ' + (e && e.message || e));
    console.log('FAIL', name, '-', (e && e.message || e).split('\n')[0].slice(0, 200));
  }
};

// ---------- 1. Static checks ----------
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
await step('inline script syntax', () => {
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (!scripts.length) throw new Error('no inline script found');
  for (const s of scripts) new vm.Script(s);
  return true;
});

await step('site/index.html is byte-for-byte synced with index.html', () => {
  const site = fs.readFileSync(path.join(ROOT, 'site', 'index.html'), 'utf8');
  if (site !== html) throw new Error(`size ${site.length} vs ${html.length}`);
  return true;
});

await step('Roast MP3 files exist, match site copies, and are precached', () => {
  const ids = ['alert_spotted', 'caught', 'dash_escape', 'pickup', 'victory'];
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  if (fs.readFileSync(path.join(ROOT, 'site', 'sw.js'), 'utf8') !== sw) throw new Error('site/sw.js is not synced');
  if (!/const CACHE='opist-v11'/.test(sw)) throw new Error('service worker cache version was not bumped');
  for (const id of ids) {
    const rel = 'audio/roast_' + id + '.mp3';
    const file = fs.readFileSync(path.join(ROOT, rel));
    const siteFile = fs.readFileSync(path.join(ROOT, 'site', rel));
    if (file.length < 5000 || file[0] !== 0x49 || file[1] !== 0x44 || file[2] !== 0x33) throw new Error(rel + ' is not a valid non-empty MP3');
    if (!file.equals(siteFile)) throw new Error('site/' + rel + ' is not synced');
    if (!sw.includes('/' + rel)) throw new Error('service worker does not precache /' + rel);
  }
  return true;
});

await step('MISSION_CONFIG parity: 3D + 2D use the shared config (no old 75s)', () => {
  if (!/const MISSION_CONFIG=\{/.test(html)) throw new Error('MISSION_CONFIG missing');
  if (!/MISSION_CONFIG\.m2\.time/.test(html)) throw new Error('M2 timer not from config');
  if (/75\s*\*\s*diffFactor\(\)\.timer/.test(html)) throw new Error('old 75s timer still present');
  if (!/timer=Math\.round\(MISSION_CONFIG\.m2\.time\*diffFactor\(\)\.timer\)/.test(html)) throw new Error('2D/3D M2 timer not aligned');
  if (!/ticketGoal=MISSION_CONFIG\.m2\.goal/.test(html)) throw new Error('2D M2 goal not from config');
  if (!/ticketGoal=cfg\.goal/.test(html)) throw new Error('3D M2 goal not from config');
  if (/cash=0;\s*ticketGoal=5000/.test(html)) throw new Error('hard-coded 5000 goal still present');
  return true;
});

await step('Buttons: inline SVG icons (no bare emoji), >=44px, touch-action/user-select, no old touch handlers', () => {
  const btnHtml = [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1]);
  const emojiBtns = btnHtml.filter((b) => /[\u26F6\u{1F50A}\u{1F507}\u23F8\u25B2\u25BC\u25C0\u25B6]/u.test(b));
  if (emojiBtns.length) throw new Error('bare emoji glyph still inside button: ' + emojiBtns[0].slice(0, 60));
  for (const id of ['fsBtn', 'soundBtn', 'musicBtn', 'pauseBtn', 'honkBtn', 'dashBtn', 'actionBtn']) {
    const m = html.match(new RegExp('<button[^>]*id="' + id + '"[^>]*>([\\s\\S]*?)</button>'));
    if (!m || !/<svg/.test(m[1])) throw new Error('button ' + id + ' has no inline SVG icon');
  }
  if ((html.match(/data-dir="[a-z]+"[^>]*>\s*<svg/g) || []).length !== 4) throw new Error('D-pad buttons must use inline SVG chevrons');
  for (const rule of ['min-width:44px', 'min-height:44px', 'touch-action:none', 'user-select:none', '-webkit-user-select:none']) {
    if (!html.includes(rule)) throw new Error('CSS missing ' + rule);
  }
  if (/addEventListener\('touchstart'/.test(html)) throw new Error('old touch listeners still present (should be unified pointer input)');
  if (!/pointerdown/.test(html) || !/setPointerCapture/.test(html) || !/elementFromPoint/.test(html)) throw new Error('pointer input handler missing');
  if (!/window\.addEventListener\('blur',releaseAllInputs\)/.test(html) || !/releaseAllInputs\(\)/.test(html)) throw new Error('blur/visibility input release missing');
  return true;
});

await step('Smooth movement static wiring: dt clamp, exponential damping, procedural music, roast clip hook', () => {
  for (const re of [/owClampDt/, /owApproachAngle/, /owLs\(/, /1-Math\.exp\(-6\.5\*dt\)/, /1-Math\.exp\(-9\*dt\)/, /dt\*13/]) {
    const hit = re.test(html);
    if (re.source === 'dt\\*13') { if (hit) throw new Error('old frame-dependent velocity damping (dt*13) still present'); }
    else if (!hit) throw new Error('missing smooth-movement wiring: ' + re.source);
  }
  for (const re of [/probeRoastClips/, /audio\/roast_/, /window\.speechSynthesis/, /duckMusic/, /startMusic\(/, /musicTick/, /musicBtn/]) {
    if (!re.test(html)) throw new Error('missing audio wiring: ' + re.source);
  }
  if (/https?:\/\/[^'"\s]+\.(mp3|ogg|wav)/.test(html)) throw new Error('external audio URL found (must be local / procedural only)');
  return true;
});

await step('jsdom 2D smoke (smoke.js)', async () => {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['smoke.js'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0 || !/ERRORS: 0/.test(r.stdout || '')) throw new Error('smoke.js failed: ' + ((r.stdout || '') + (r.stderr || '')).slice(-300));
  return true;
});

// ---------- 2. Browser checks ----------
const { server, url } = await startServer();
const browser = await launch();

// 2D fallback page (Three.js CDN blocked)
await step('2D fallback: loads, mission config parity (65/5000, easy 78, hard 52), no errors', async () => {
  const before = failures.length;
  const { ctx, page, errors } = await newGamePage(browser, url, { blockThree: true });
  const info = await page.evaluate(() => {
    const T = window.__owTest;
    T.difficulty('normal'); T.setup(2); const n = T.missionInfo();
    T.difficulty('easy'); T.setup(2); const e = T.missionInfo();
    T.difficulty('hard'); T.setup(2); const h = T.missionInfo();
    for (let i = 0; i < 120; i++) { T.input(0, 0, false); T.step(1 / 60); }
    return { hasThree: !!window.THREE, n, e, h, cfg: window.MISSION_CONFIG, state: T.missionInfo().state };
  });
  assert(info.hasThree === false, '2D fallback should run without THREE', failures);
  assert(info.n.timer === 65 && info.n.goal === 5000, '2D normal M2 = 65s / 5000 DH, got ' + JSON.stringify(info.n), failures);
  assert(info.e.timer === 78, '2D easy M2 timer 78, got ' + info.e.timer, failures);
  assert(info.h.timer === 52, '2D hard M2 timer 52, got ' + info.h.timer, failures);
  assert(info.cfg.m2.time === 65 && info.cfg.m2.goal === 5000, 'MISSION_CONFIG m2 mismatch', failures);
  for (const e of errors) failures.push('2D page error: ' + e);
  await ctx.close();
  return failures.length === before;
});

await step('2D fallback: coin pickup earns XP, Level badge updates, Speed point applies', async () => {
  const before = failures.length;
  const { ctx, page, errors } = await newGamePage(browser, url, { blockThree: true });
  const r = await page.evaluate(() => {
    const T = window.__owTest; T.difficulty('normal'); T.daily(false); T.setup(1); T.resetInput();
    T.teleport(100, 420); T.step(1 / 30);
    const a = T.rpg();
    T.addXP(100);
    const b = T.rpg();
    const spent = T.spendPoint('speed');
    const c = T.rpg();
    return { hasThree: !!window.THREE, a, b, c, spent, badge: document.getElementById('rpgLvBadge').textContent, width: document.getElementById('rpgXpFill').style.width };
  });
  assert(r.hasThree === false, '2D fallback step should not load THREE', failures);
  assert(r.a.xp >= 10 && r.a.ui.badge.length > 0, '2D coin pickup did not earn XP or update HUD: ' + JSON.stringify(r.a), failures);
  assert(r.b.level >= 2 && r.b.points >= 1, '2D XP did not trigger level-up + skill point: ' + JSON.stringify(r.b), failures);
  assert(r.spent === true && r.c.stats.speed === 2 && r.c.points === r.b.points - 1 && r.c.walkMul > 1, '2D Speed point did not apply: ' + JSON.stringify(r.c), failures);
  assert(r.badge.includes(String(r.c.level)), '2D HUD level badge stale: ' + r.badge, failures);
  for (const e of errors) failures.push('2D RPG page error: ' + e);
  await ctx.close();
  return failures.length === before;
});

// 3D main page (portrait phone)
const main = await newGamePage(browser, url);
const page = main.page;

await step('3D engine ready on 390x844 phone viewport', async () => {
  const i = await page.evaluate(() => window.__owTest.owinfo());
  assert(i.state === 'MENU' || i.state === 'PAUSED', 'unexpected state ' + i.state, failures);
  assert(i.vehicles >= 10 && i.coinsTotal >= 100, 'world not populated', failures);
  assert(i.ambientStarted === false, 'ambience must wait for first user interaction', failures);
  assert(i.music && i.music.on === true && i.music.started === false, 'music must wait for first user interaction: ' + JSON.stringify(i.music), failures);
  assert(i.music && i.music.target > 0.01 && i.music.target <= 0.06, 'music default volume should be low but audible: ' + JSON.stringify(i.music), failures);
  assert(i.reducedMotion === false, 'reducedMotion should be false by default', failures);
  assert(i.quality === 2 && i.qualityLock === 'auto', 'default quality should be auto/high, got ' + i.quality + '/' + i.qualityLock, failures);
  return true;
});

await step('Tutorial: complete (move, dash, pickup) reaches Mission 1', async () => {
  const res = await page.evaluate(() => {
    const T = window.__owTest; T.resetInput(); T.daily(false); T.difficulty('normal'); T.setup(0);
    const dt = 1 / 60;
    const walkTo = (tx, tz, tol, dash, maxSteps) => {
      for (let i = 0; i < (maxSteps || 1200); i++) {
        const inf = T.owinfo();
        const dx = tx - inf.px, dz = tz - inf.pz;
        if (Math.hypot(dx, dz) < tol) return true;
        T.cam(Math.atan2(dx, dz)); T.input(0, 1, dash); T.step(dt);
      }
      return false;
    };
    const steps = [];
    const s1 = walkTo(-1320, -1110, 60, false, 600); steps.push(T.tutorialInfo().t ? T.tutorialInfo().t.step : -1);
    const s2 = walkTo(-720, -1110, 70, true, 900); steps.push(T.tutorialInfo().t ? T.tutorialInfo().t.step : -1);
    const s3 = walkTo(-420, -1110, 60, false, 600); steps.push(T.tutorialInfo().t ? T.tutorialInfo().t.step : -1);
    T.input(0, 0, false); T.action(); T.step(dt);
    T.resetInput();
    return { s1, s2, s3, steps, tut: T.tutorialInfo(), info: T.owinfo() };
  });
  assert(res.s1 && res.s2 && res.s3, 'tutorial bot could not reach a step target ' + JSON.stringify(res.steps), failures);
  assert(res.tut.completed === true, 'tutorial not completed', failures);
  assert(res.info.state === 'MISSION_1', 'after tutorial expected MISSION_1, got ' + res.info.state, failures);
  return true;
});

await step('Tutorial: skip button jumps straight to Mission 1', async () => {
  await page.evaluate(() => { window.__owTest.setup(0); });
  await page.waitForSelector('#skipTutorialBtn:not(.hidden)', { timeout: 3000 });
  await page.click('#skipTutorialBtn');
  const i = await page.evaluate(() => window.__owTest.owinfo());
  assert(i.state === 'MISSION_1', 'skip did not start MISSION_1: ' + i.state, failures);
  return true;
});

await page.evaluate(BOT_SOURCE);
await page.evaluate(NAV_SRC);
await step('Vehicle enter / drive / exit + soft engine audio loop', async () => {
  const res = await page.evaluate(() => {
    const T = window.__owTest; T.resetInput(); T.difficulty('normal'); T.daily(false); T.setup(1);
    const dt = 1 / 60;
    // walk to the exit taxi at (-1500, -1213) using the real collision map
    window.__navTo(-1500, -1213, 70, false);
    T.input(0, 0, false); T.action(); T.step(dt); T.resetInput();
    const entered = T.owinfo();
    const p0 = { x: entered.px, z: entered.pz };
    for (let i = 0; i < 120; i++) { T.input(0, 1, false); T.step(dt); }
    const driven = T.owinfo();
    T.input(0, 0, false); T.action(); T.step(dt); T.resetInput();
    const exited = T.owinfo();
    const free = T.resolve(exited.px, exited.pz, 20);
    return { entered, p0, driven, exited, free };
  });
  assert(res.entered.driving === 'sedan', 'did not enter the taxi: ' + res.entered.driving, failures);
  assert(res.entered.engine === true, 'soft engine loop not started while driving', failures);
  assert(Math.hypot(res.driven.px - res.p0.x, res.driven.pz - res.p0.z) > 50, 'taxi did not drive', failures);
  assert(res.exited.driving === null, 'did not exit the taxi', failures);
  assert(res.exited.engine === false, 'engine loop not stopped after exit', failures);
  assert(Math.abs(res.free.x - res.exited.px) < 1 && Math.abs(res.free.z - res.exited.pz) < 1, 'exit position clips a wall', failures);
  return true;
});

await step('Touch controls: multi-touch D-pad slide, Move+Gas together, blur/visibility release, SVG buttons >=44px', async () => {
  const cdp = await main.ctx.newCDPSession(page);
  const wait = (ms) => page.waitForTimeout(ms);
  const st = () => page.evaluate(() => window.__owTest.inputState());
  const tp = (id, p) => ({ x: p.x, y: p.y, id, radiusX: 8, radiusY: 8, force: 1 });
  const ev = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  const rects = await page.evaluate(() => {
    const T = window.__owTest; T.resetInput(); T.difficulty('normal'); T.daily(false); T.setup(2);
    document.getElementById('honkBtn').classList.remove('hidden'); // audit every control, including the driving-only honk button
    const rc = (sel) => { const b = document.querySelector(sel).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
    const sels = '.dpad button, .act, #fsBtn, #soundBtn, #musicBtn, #pauseBtn';
    const audited = [...document.querySelectorAll(sels)].map((b) => { const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); return { id: b.id || b.dataset.dir, svg: !!b.querySelector('svg'), txt: b.textContent.trim(), tt: cs.touchAction, us: cs.userSelect || cs.webkitUserSelect, w: Math.round(r.width), h: Math.round(r.height) }; });
    return { up: rc('.dpad .up'), right: rc('.dpad .right'), down: rc('.dpad .down'), dash: rc('#dashBtn'), action: rc('#actionBtn'), audited };
  });
  for (const b of rects.audited) {
    assert(b.svg === true, 'button ' + b.id + ' has no inline SVG', failures);
    assert(!/[\u26F6\u{1F50A}\u{1F507}\u23F8\u25B2\u25BC\u25C0\u25B6]/u.test(b.txt), 'button ' + b.id + ' still shows bare emoji: ' + b.txt, failures);
    assert(b.tt === 'none' && b.us === 'none', 'button ' + b.id + ' touch-action/user-select wrong: ' + b.tt + '/' + b.us, failures);
    assert(b.w >= 44 && b.h >= 44, 'button ' + b.id + ' smaller than 44px: ' + b.w + 'x' + b.h, failures);
  }
  await ev('touchStart', [tp(1, rects.up)]); await wait(45); const sUp = await st();
  await ev('touchMove', [tp(1, rects.right)]); await wait(45); const sRight = await st();
  await ev('touchStart', [tp(1, rects.right), tp(2, rects.dash)]); await wait(45); const sBoth = await st();
  await ev('touchMove', [tp(1, rects.down), tp(2, rects.dash)]); await wait(45); const sSlide = await st();
  await ev('touchEnd', [tp(1, rects.down)]); await wait(45); const sDashOnly = await st();
  await ev('touchEnd', []); await wait(45); const sNone = await st();
  await ev('touchStart', [tp(3, rects.up), tp(4, rects.dash)]); await wait(45); const sTwo = await st();
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await wait(45); const sBlur = await st();
  await ev('touchEnd', []); await wait(30);
  await ev('touchStart', [tp(5, rects.up), tp(6, rects.dash)]); await wait(45);
  const sVis = await page.evaluate(() => {
    const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    const s = window.__owTest.inputState();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    if (desc) Object.defineProperty(Document.prototype, 'hidden', desc);
    return s;
  });
  await ev('touchEnd', []); await wait(30);
  const dirNone = (s) => !s.touchDir.up && !s.touchDir.down && !s.touchDir.left && !s.touchDir.right;
  assert(sUp.touchDir.up === true && sUp.touchDir.right === false, 'D-pad up not pressed: ' + JSON.stringify(sUp), failures);
  assert(sRight.touchDir.right === true && sRight.touchDir.up === false, 'sliding thumb did not switch to right: ' + JSON.stringify(sRight), failures);
  assert(sBoth.touchDir.right === true && sBoth.dashHeld === true, 'Move + Dash did not work together: ' + JSON.stringify(sBoth), failures);
  assert(sSlide.touchDir.down === true && sSlide.touchDir.right === false && sSlide.dashHeld === true, 'second finger blocked D-pad slide: ' + JSON.stringify(sSlide), failures);
  assert(sDashOnly.dashHeld === true && dirNone(sDashOnly), 'releasing D-pad finger left a stuck key or dropped Dash: ' + JSON.stringify(sDashOnly), failures);
  assert(dirNone(sNone) && sNone.dashHeld === false, 'touchend did not release everything: ' + JSON.stringify(sNone), failures);
  assert(sTwo.touchDir.up === true && sTwo.dashHeld === true, 'simultaneous move + gas not both active: ' + JSON.stringify(sTwo), failures);
  assert(dirNone(sBlur) && sBlur.dashHeld === false && sBlur.keys && Object.keys(sBlur.keys).length === 0, 'blur did not release all inputs: ' + JSON.stringify(sBlur), failures);
  assert(dirNone(sVis) && sVis.dashHeld === false, 'visibilitychange did not release all inputs: ' + JSON.stringify(sVis), failures);
  await page.evaluate(() => window.__owTest.resetInput());
  return failures.length === 0;
});

await step('Smooth on-foot / driving / wall-slide / camera-follow motion (frame-rate independent)', async () => {
  const res = await page.evaluate(() => {
    const T = window.__owTest; const OW = window.__OW; const dt = 1 / 60; const out = {};
    T.resetInput(); T.difficulty('normal'); T.daily(false); T.setup(2); T.cam(0);
    T.input(0, 1, false); T.step(dt); const s1 = T.owinfo();
    for (let i = 0; i < 29; i++) T.step(dt); const s30 = T.owinfo();
    T.input(0, 0, false); T.step(dt); const d1 = T.owinfo();
    for (let i = 0; i < 59; i++) T.step(dt); const d60 = T.owinfo();
    T.resetInput(); T.setup(2); T.cam(0);
    T.input(1, 0, false); T.step(dt); const t1 = T.owinfo();
    for (let i = 0; i < 19; i++) T.step(dt); const t20 = T.owinfo();
    T.resetInput(); T.setup(2);
    for (let i = 0; i < 45; i++) T.rigSample(dt, { moving: false }); // settle rig blend to idle
    const r0 = T.rigSample(dt, { moving: false }); const r1 = T.rigSample(dt, { moving: true, dash: false });
    for (let i = 0; i < 29; i++) T.rigSample(dt, { moving: true, dash: false });
    const r30 = T.rigSample(dt, { moving: true, dash: false });
    const rd1 = T.rigSample(dt, { moving: true, dash: true });
    for (let i = 0; i < 29; i++) T.rigSample(dt, { moving: true, dash: true });
    const rd30 = T.rigSample(dt, { moving: true, dash: true });
    for (let i = 0; i < 29; i++) T.rigSample(dt, { moving: false });
    const rStop = T.rigSample(dt, { moving: false });
    T.resetInput(); T.setup(2); T.cam(0); T.input(0, 1, false); T.step(0.5); const big = T.owinfo();
    T.resetInput(); T.setup(2); T.cam(0); T.input(0, 1, false); T.step(0.05); const cl = T.owinfo();
    T.resetInput(); T.setup(1);
    window.__navTo(-1500, -1213, 70, false); T.input(0, 0, false); T.action(); T.step(dt);
    const ui = { dashLbl: document.querySelector('#dashBtn .act-lbl').textContent, honk: !document.getElementById('honkBtn').classList.contains('hidden'), actLbl: document.querySelector('#actionBtn .act-lbl').textContent };
    const enter = T.owinfo();
    T.input(0, 1, false); T.step(dt); const v1 = T.owinfo().veh;
    for (let i = 0; i < 59; i++) T.step(dt); const v60 = T.owinfo().veh;
    T.input(1, 1, false); T.step(dt); const st1 = T.owinfo().veh;
    for (let i = 0; i < 29; i++) T.step(dt); const st30 = T.owinfo().veh;
    const v = OW.driving; const rad = v.spec.radius;
    const clearance = () => { let m = 1e9; const obs = OW.obstacles; for (let i = 0; i < obs.length; i++) { const o = obs[i]; const dx = Math.max(o.x - o.hw - v.x, v.x - (o.x + o.hw), 0); const dz = Math.max(o.z - o.hd - v.z, v.z - (o.z + o.hd), 0); const d = Math.hypot(dx, dz); if (d < m) m = d; } return m - rad; };
    v.x = -1500; v.z = -1200; v.heading = Math.PI; v.speed = 0; v.throttle = 0; v.brakeB = 0; v.steer = 0;
    let headClear = 1e9; T.input(0, 1, false);
    for (let i = 0; i < 150; i++) { T.step(dt); const c = clearance(); if (c < headClear) headClear = c; }
    const head = { x: +v.x.toFixed(1), z: +v.z.toFixed(1), speed: +v.speed.toFixed(1), clear: +headClear.toFixed(2) };
    v.x = -1500; v.z = -1200; v.heading = Math.PI + 0.45; v.speed = 0; v.throttle = 0; v.brakeB = 0; v.steer = 0;
    let angClear = 1e9; T.input(0, 1, false);
    for (let i = 0; i < 120; i++) { T.step(dt); const c = clearance(); if (c < angClear) angClear = c; }
    const ang = { x: +v.x.toFixed(1), z: +v.z.toFixed(1), dx: +(v.x + 1500).toFixed(1), speed: +v.speed.toFixed(1), clear: +angClear.toFixed(2) };
    T.input(0, 0, false); T.action(); T.step(dt); T.resetInput();
    const exited = T.owinfo().driving;
    T.setup(2); T.cam(0); T.input(0, 1, false);
    for (let i = 0; i < 40; i++) T.step(dt);
    out.foot = { s1vz: s1.vz, s30vz: s30.vz, s30pz: s30.pz, d1vz: d1.vz, d60vz: d60.vz, pz0: -555 };
    out.turn = { f1: t1.face, f20: t20.face };
    out.rig = { r0, r1, r30, rd1, rd30, rStop };
    out.clamp = { bigPz: big.pz, clPz: cl.pz, bigVz: big.vz, clVz: cl.vz };
    out.enter = { driving: enter.driving, ui };
    out.drive = { v1, v60, st1, st30 };
    out.wall = { head, ang, exited };
    out.vzCam = T.owinfo().vz;
    return out;
  });
  assert(res.foot.s1vz > 5 && res.foot.s1vz < 60, 'walk should ramp up gently, first frame vz=' + res.foot.s1vz, failures);
  assert(res.foot.s30vz > 100, 'walk never reached speed: ' + res.foot.s30vz, failures);
  assert(res.foot.d1vz > 60 && res.foot.d1vz < res.foot.s30vz, 'stopping should keep inertia for a moment: ' + res.foot.d1vz, failures);
  assert(res.foot.d60vz === 0, 'walk velocity did not settle to 0: ' + res.foot.d60vz, failures);
  assert(res.turn.f1 < -0.1 && res.turn.f1 > -0.8, 'turning should be smooth, not a snap: ' + res.turn.f1, failures);
  assert(res.rig.r0.move === 0 && res.rig.r1.move > 0.02 && res.rig.r1.move < 0.5, 'rig idle->walk blend should ramp: ' + JSON.stringify(res.rig.r1), failures);
  assert(res.rig.r30.move > 0.9 && res.rig.rd1.dash > 0.02 && res.rig.rd1.dash < 0.5 && res.rig.rd30.dash > 0.9, 'rig walk->dash blend wrong: ' + JSON.stringify([res.rig.r30, res.rig.rd1, res.rig.rd30]), failures);
  assert(res.rig.rStop.move < 0.2, 'rig did not blend back to idle: ' + res.rig.rStop.move, failures);
  assert(Math.abs(res.clamp.bigPz - res.clamp.clPz) < 0.01 && Math.abs(res.clamp.bigVz - res.clamp.clVz) < 0.01, 'dt clamp to 0.05 failed: ' + JSON.stringify(res.clamp), failures);
  assert(res.enter.driving === 'sedan' && res.enter.ui.dashLbl === 'بنزين' && res.enter.ui.honk === true && res.enter.ui.actLbl === 'نزل', 'driving labels/icons wrong: ' + JSON.stringify(res.enter), failures);
  assert(res.drive.v1.speed < 15 && res.drive.v1.throttle < 0.25 && res.drive.v60.throttle === 1 && res.drive.v60.speed > 20, 'progressive throttle wrong: ' + JSON.stringify([res.drive.v1, res.drive.v60]), failures);
  assert(res.drive.st1.steer > 0 && res.drive.st1.steer < 0.25 && res.drive.st30.steer > 0.4 && Math.abs(res.drive.st30.heading - res.drive.st1.heading) > 0.01, 'smooth steering wrong: ' + JSON.stringify([res.drive.st1, res.drive.st30]), failures);
  assert(res.wall.head.clear >= -1.5 && res.wall.head.z >= -1312 && res.wall.head.speed < 80, 'head-on wall collision failed: ' + JSON.stringify(res.wall.head), failures);
  assert(res.wall.ang.clear >= -1.5 && res.wall.ang.dx < -100 && res.wall.ang.speed > 50, 'angled wall slide failed: ' + JSON.stringify(res.wall.ang), failures);
  assert(res.wall.exited === null, 'could not exit vehicle after wall test', failures);
  assert(res.vzCam > 100, 'camera test did not get velocity: ' + res.vzCam, failures);
  await page.waitForTimeout(1500);
  normalCamLead = await page.evaluate(() => { const c = window.__owTest.owinfo().cam; window.__owTest.resetInput(); return c ? c.lead : 0; });
  assert(normalCamLead > 15 && normalCamLead < 140, 'camera look-ahead should follow movement: lead=' + normalCamLead, failures);
  return failures.length === 0;
});

await step('Coin respawn: reuse instanced mesh, no new meshes, minimap redraws', async () => {
  const res = await page.evaluate(() => {
    const T = window.__owTest; T.resetInput(); T.difficulty('normal'); T.daily(false); T.setup(2);
    const OW = window.__OW;
    OW.coins[0].taken = true; OW.coins[1].taken = true; OW.coins[2].taken = true;
    const before = { children: window.__THREE3D.scene.children.length, taken: OW.coins.filter((c) => c.taken).length, inst: OW.coinIM.count };
    const n = T.respawnCoins(0);
    const after = { children: window.__THREE3D.scene.children.length, taken: OW.coins.filter((c) => c.taken).length, inst: OW.coinIM.count };
    // collect a coin again through the real loop, then start a fresh mission: coins must respawn
    OW.coins[5].taken = true; T.setup(2);
    const fresh = OW.coins.filter((c) => c.taken).length;
    return { before, after, n, fresh };
  });
  assert(res.before.taken === 3 && res.after.taken === 0, 'respawnCoins did not clear taken flags', failures);
  assert(res.before.children === res.after.children, 'respawnCoins created new scene meshes', failures);
  assert(res.after.inst === res.n && res.n >= 100, 'coin instance count wrong', failures);
  assert(res.fresh === 0, 'new mission start did not respawn coins', failures);
  return true;
});

await step('Daily Run: date seed drives coin placement + M2 spawns deterministically', async () => {
  const res = await page.evaluate(() => {
    const T = window.__owTest; const OW = window.__OW;
    const snap = () => OW.coins.slice(0, 12).map((c) => Math.round(c.x) + ',' + Math.round(c.z)).join(';');
    T.daily(true, '2026-12-31'); T.setup(2);
    const a = { coins: snap(), bags: OW.bagList.slice(0, 6).map((b) => b.x + ',' + b.z + ',' + b.val).join(';'), mod: JSON.stringify(OW.dailyMod), daily: T.owinfo().daily };
    T.daily(true, '2026-12-31'); T.setup(2);
    const b = { coins: snap(), bags: OW.bagList.slice(0, 6).map((x) => x.x + ',' + x.z + ',' + x.val).join(';'), mod: JSON.stringify(OW.dailyMod) };
    T.daily(true, '2025-06-15'); T.setup(2);
    const c = { coins: snap(), bags: OW.bagList.slice(0, 6).map((x) => x.x + ',' + x.z + ',' + x.val).join(';'), mod: JSON.stringify(OW.dailyMod) };
    T.daily(false); T.setup(2);
    return { a, b, c, re: /^\d{4}-\d{2}-\d{2}$/ };
  });
  assert(res.a.daily.run === true && res.re.test(res.a.daily.date), 'daily date format wrong: ' + JSON.stringify(res.a.daily), failures);
  assert(res.a.coins === res.b.coins, 'same date gave different coin placement', failures);
  assert(res.a.bags === res.b.bags && res.a.mod === res.b.mod, 'same date gave different M2 spawns/modifier', failures);
  assert(res.a.coins !== res.c.coins, 'different date gave identical coin placement', failures);
  return true;
});

await step('Roast clips play and duck music; throttle, mute, and speech fallback work', async () => {
  await page.waitForFunction(() => Object.values(window.__owTest.probeRoast()).every((s) => s === 'ok'), null, { timeout: 10000 });
  await page.touchscreen.tap(6, 300);
  const res = await page.evaluate(async () => {
    const T = window.__owTest;
    const realNow = Date.now; let shift = 0; Date.now = () => realNow() + shift;
    const out = {};
    const waitUnduck = () => new Promise((resolve) => {
      const t0 = performance.now();
      const check = () => {
        if (!T.owinfo().music.ducked || performance.now() - t0 > 8000) resolve();
        else setTimeout(check, 50);
      };
      check();
    });
    try {
      T.setMuted(false); T.setMusic(true);
      for (const id of ['alert_spotted', 'caught', 'dash_escape', 'pickup', 'victory']) {
        await waitUnduck();
        shift += 2000;
        const before = window.__spoken.length;
        const base = T.owinfo().music.target;
        const r = T.roast(id);
        await new Promise((resolve) => setTimeout(resolve, 500));
        out[id] = { r, spoken: window.__spoken.length - before, audio: T.roastAudio(), music: T.owinfo().music, base, route: T.roastRoute() };
      }
      shift += 2000; const first = T.roast('pickup'); const second = T.roast('pickup');
      shift += 2000; T.roast('caught');
      await new Promise((resolve) => setTimeout(resolve, 200));
      const playingBeforeMute = T.roastAudio().playing;
      const sb = document.getElementById('soundBtn'); sb.click();
      const pausedByMute = !T.roastAudio().playing;
      shift += 2000; const mutedR = T.roast('caught');
      sb.click();
      return { out, first, second, mutedR, playingBeforeMute, pausedByMute, log: T.owinfo().roastIds };
    } finally { Date.now = realNow; T.setMuted(false); }
  });
  for (const id of ['alert_spotted', 'caught', 'dash_escape', 'pickup', 'victory']) {
    const clip = res.out[id];
    assert(clip.r === 'audio' && clip.route === 'audio', 'playRoast(' + id + ') did not use audio: ' + JSON.stringify(clip), failures);
    assert(clip.spoken === 0, 'playRoast(' + id + ') unexpectedly used speech synthesis', failures);
    assert(clip.audio.id === id && clip.audio.playing && clip.audio.currentTime > 0.1 && clip.audio.duration >= 2 && clip.audio.duration <= 8, 'clip did not play or has invalid duration: ' + JSON.stringify(clip.audio), failures);
    assert(clip.music.ducked && clip.music.target < clip.base * 0.4, 'music did not duck during ' + id + ': ' + JSON.stringify(clip.music), failures);
  }
  assert(res.first === 'audio' && res.second === false, 'playRoast throttle not working', failures);
  assert(res.playingBeforeMute && res.pausedByMute, 'Mute did not pause the active roast clip', failures);
  assert(res.mutedR === false, 'playRoast must be gated by Mute', failures);
  for (const id of ['alert_spotted', 'caught', 'dash_escape', 'pickup', 'victory']) assert(res.log.includes(id), 'roast log missing ' + id, failures);
  await page.waitForFunction(() => window.__owTest.owinfo().music.ducked === false, null, { timeout: 8000 });
  const restored = await page.evaluate(() => window.__owTest.owinfo().music);
  assert(restored.target > 0.01, 'music did not return after the roast clips', failures);

  const fallback = await newGamePage(browser, url, { blockThree: true, blockRoastClips: true });
  await fallback.page.waitForFunction(() => Object.values(window.__owTest.probeRoast()).every((s) => s === 'miss'), null, { timeout: 10000 });
  const fallbackResult = await fallback.page.evaluate(() => {
    const T = window.__owTest; const before = window.__spoken.length; const r = T.roast('caught');
    return { r, spoken: window.__spoken.length - before, route: T.roastRoute() };
  });
  assert(fallbackResult.r === 'speech' || fallbackResult.r === 'tone', 'missing clip did not fall back: ' + JSON.stringify(fallbackResult), failures);
  assert(fallbackResult.spoken === 1 && fallbackResult.route === fallbackResult.r, 'speech/tone fallback route failed: ' + JSON.stringify(fallbackResult), failures);
  await fallback.ctx.close();
  return true;
});

await step('Auto quality tiers: hysteresis + cooldown + manual Auto/High/Low', async () => {
  const res = await page.evaluate(() => {
    const T = window.__owTest; const OW = window.__OW;
    T.setup(2);
    T.setQuality('auto'); // software WebGL is slow, so reset to the High default before testing the tiers
    const out = {};
    OW.perf.warm = 0; OW.perf.cool = 0; OW.perf.highT = 0;
    out.start = T.owinfo().quality;
    out.slow28 = T.perfSample(25); const i1 = T.owinfo(); out.mid = { q: i1.quality, pr: i1.pixelRatio, shadow: i1.shadow, cool: OW.perf.cool };
    out.duringCooldown = T.perfSample(15); // must NOT bounce (cooldown)
    OW.perf.cool = 0; out.slow20 = T.perfSample(15); const i0 = T.owinfo(); out.low = { q: i0.quality, pr: i0.pixelRatio, shadow: i0.shadow };
    OW.perf.cool = 0; out.fast = [T.perfSample(55), T.perfSample(55), T.perfSample(55)]; out.afterFast = T.owinfo().quality;
    out.lowLock = T.setQuality('low'); const il = T.owinfo(); out.lowLocked = { q: il.quality, pr: il.pixelRatio, shadow: il.shadow, lock: il.qualityLock };
    out.highLock = T.setQuality('high'); const ih = T.owinfo(); out.highLocked = { q: ih.quality, pr: ih.pixelRatio, shadow: ih.shadow, lock: ih.qualityLock };
    out.auto = T.setQuality('auto'); out.autoLock = T.owinfo().qualityLock;
    return out;
  });
  assert(res.start === 2 && res.mid.q === 1 && res.mid.shadow === true, 'FPS<28 should drop to medium tier: ' + JSON.stringify(res.mid), failures);
  assert(res.mid.pr <= 1.25, 'medium pixelRatio should be 1.25, got ' + res.mid.pr, failures);
  assert(res.duringCooldown === 1, 'tier bounced during cooldown: ' + res.duringCooldown, failures);
  assert(res.low.q === 0 && res.low.pr === 1 && res.low.shadow === false, 'FPS<20 should drop to low tier with shadows off: ' + JSON.stringify(res.low), failures);
  assert(res.afterFast === 1, 'fast windows should step up after cooldown: ' + res.afterFast, failures);
  assert(res.lowLocked.q === 0 && res.lowLocked.pr === 1 && res.lowLocked.lock === 'low' && res.lowLocked.shadow === false, 'manual Low lock failed', failures);
  assert(res.highLocked.q === 2 && res.highLocked.shadow === true && res.highLocked.lock === 'high', 'manual High lock failed', failures);
  assert(res.autoLock === 'auto', 'manual Auto did not unlock', failures);
  return true;
});

await step('Pause menu: quality buttons Auto / High / Low + resume + fullscreen button', async () => {
  await page.evaluate(() => { const T = window.__owTest; T.difficulty('normal'); T.daily(false); T.setup(2); });
  await page.click('#pauseBtn');
  await page.waitForSelector('#pauseMenu:not(.hidden)', { timeout: 3000 });
  const vis = await page.evaluate(() => ({ state: window.__owTest.missionInfo().state, qbtns: ['qAutoBtn', 'qHighBtn', 'qLowBtn'].map((id) => !!document.getElementById(id)),
    fs: (() => { const b = document.getElementById('fsBtn'); return !!b; })(), fps: document.getElementById('fpsBadge').textContent }));
  assert(vis.state === 'PAUSED', 'pause button did not pause: ' + vis.state, failures);
  assert(vis.qbtns.every(Boolean), 'quality buttons missing', failures);
  assert(vis.fs, 'fullscreen button missing', failures);
  await page.click('#qLowBtn');
  const low = await page.evaluate(() => window.__owTest.owinfo());
  assert(low.quality === 0 && low.qualityLock === 'low' && low.pixelRatio === 1, 'pause menu Low button did not lock Low', failures);
  await page.click('#qAutoBtn');
  const auto = await page.evaluate(() => window.__owTest.owinfo());
  assert(auto.qualityLock === 'auto' && auto.quality === 2, 'pause menu Auto button did not restore Auto/High', failures);
  await page.click('#resumeBtn');
  await page.waitForSelector('#pauseMenu.hidden', { state: 'attached', timeout: 3000 });
  const resumed = await page.evaluate(() => window.__owTest.missionInfo().state);
  assert(resumed === 'MISSION_2', 'resume did not return to the mission: ' + resumed, failures);
  return true;
});

await step('Ambience + mute + visibility gating (starts on first interaction)', async () => {
  const res = await page.evaluate(() => {
    const T = window.__owTest;
    const before = T.owinfo().ambientGain;
    const started = T.owinfo().ambientStarted;
    document.getElementById('soundBtn').click();
    const mutedGain = T.owinfo().ambientGain; const muted = T.owinfo().muted;
    document.getElementById('soundBtn').click();
    const unmutedGain = T.owinfo().ambientGain;
    // simulate a hidden tab
    const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    const hiddenGain = T.owinfo().ambientGain; const hiddenState = T.missionInfo().state;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    const backGain = T.owinfo().ambientGain;
    if (desc) Object.defineProperty(Document.prototype, 'hidden', desc);
    T.setPaused ? null : null;
    return { before, started, muted, mutedGain, unmutedGain, hiddenGain, hiddenState, backGain };
  });
  assert(res.started === true, 'ambience did not start', failures);
  assert(res.before > 0 && res.unmutedGain > 0, 'ambience gain should be audible: ' + res.unmutedGain, failures);
  assert(res.muted === true && res.mutedGain === 0, 'mute did not silence ambience', failures);
  assert(res.hiddenGain === 0 && res.hiddenState === 'PAUSED', 'hidden tab should pause ambience + game', failures);
  assert(res.backGain > 0, 'ambience did not resume after returning', failures);
  return true;
});

await step('Background music: starts on first gesture, low volume, ducks for roasts, Music/Mute/hidden toggles', async () => {
  await page.touchscreen.tap(6, 300); // real first user gesture
  await page.waitForTimeout(150);
  await page.waitForFunction(() => window.__owTest.owinfo().music.ducked === false, null, { timeout: 8000 });
  const started = await page.evaluate(() => { const T = window.__owTest; T.setMuted(false); return T.owinfo().music; });
  assert(started && started.started === true && started.on === true, 'music did not start on first interaction: ' + JSON.stringify(started), failures);
  assert(started.target > 0.01 && started.target <= 0.06, 'music volume should be low: ' + started.target, failures);
  assert(Math.abs(started.gain - started.target) < 0.005, 'music gain does not match target: ' + JSON.stringify(started), failures);
  const duck = await page.evaluate(() => {
    const T = window.__owTest; T.setMuted(false);
    const realNow = Date.now; let shift = 0; Date.now = () => realNow() + shift;
    const base = T.owinfo().music; shift += 2000; const r = T.roast('caught'); const during = T.owinfo().music; Date.now = realNow;
    return { r, base, during };
  });
  assert(duck.r === 'audio', 'roast did not use the recorded clip in music test: ' + duck.r, failures);
  assert(duck.during.ducked === true && duck.during.target < duck.base.target * 0.4, 'music did not duck for roast: ' + JSON.stringify(duck), failures);
  await page.waitForFunction(() => window.__owTest.owinfo().music.ducked === false, null, { timeout: 8000 });
  const unduck = await page.evaluate(() => window.__owTest.owinfo().music);
  assert(unduck.ducked === false && Math.abs(unduck.target - started.target) < 0.001, 'music did not return after roast: ' + JSON.stringify(unduck), failures);
  const toggles = await page.evaluate(() => {
    const T = window.__owTest; const out = {};
    const mb = document.getElementById('musicBtn');
    mb.click(); out.off = { m: T.owinfo().music, pressed: mb.getAttribute('aria-pressed'), cls: mb.classList.contains('music-off') };
    mb.click(); out.on = { m: T.owinfo().music, pressed: mb.getAttribute('aria-pressed') };
    const sb = document.getElementById('soundBtn');
    sb.click(); out.muted = { m: T.owinfo().music, muted: T.owinfo().muted };
    sb.click(); out.unmuted = T.owinfo().music;
    return out;
  });
  assert(toggles.off.m.on === false && toggles.off.m.target === 0 && toggles.off.pressed === 'false' && toggles.off.cls === true, 'Music toggle off failed: ' + JSON.stringify(toggles.off), failures);
  assert(toggles.on.m.on === true && toggles.on.m.target > 0.01 && toggles.on.pressed === 'true', 'Music toggle on failed: ' + JSON.stringify(toggles.on), failures);
  assert(toggles.muted.muted === true && toggles.muted.m.target === 0, 'Mute did not silence music: ' + JSON.stringify(toggles.muted), failures);
  assert(toggles.unmuted.target > 0.01, 'Unmute did not restore music', failures);
  const hid = await page.evaluate(() => {
    const T = window.__owTest;
    const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    const during = T.owinfo().music; const st = T.missionInfo().state;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    const after = T.owinfo().music;
    if (desc) Object.defineProperty(Document.prototype, 'hidden', desc);
    return { during, st, after };
  });
  assert(hid.during.target === 0 && hid.during.gain === 0, 'music did not pause while tab hidden: ' + JSON.stringify(hid.during), failures);
  assert(hid.after.target > 0.01, 'music did not resume after tab returned: ' + JSON.stringify(hid.after), failures);
  for (const e of main.errors) failures.push('main page error: ' + e);
  return failures.length === 0;
});

await page.evaluate(BOT_SOURCE);
await page.evaluate(NAV_SRC);
await step('Continue after hard reload: Mission 2 mid-run state restored, no duplicates', async () => {
  const snap = await page.evaluate(() => {
    const T = window.__owTest; T.resetInput(); T.difficulty('normal'); T.daily(false); T.setup(2);
    const OW = window.__OW;
    // grab bags through the real loop until at least two are collected
    for (let k = 0; k < 8 && OW.bagList.filter((b) => b.taken).length < 2; k++) {
      const bl = OW.bagList.filter((b) => !b.taken).sort((a, b) => Math.hypot(a.x - OW.px, a.z - OW.pz) - Math.hypot(b.x - OW.px, b.z - OW.pz));
      const tgt = bl[0];
      window.__navTo(tgt.x, tgt.z, 60, false);
      T.input(0, 0, false);
      for (let j = 0; j < 30; j++) T.step(1 / 60);
    }
    T.resetInput();
    OW.coins[3].taken = true; OW.coins[4].taken = true;
    T.saveCheckpoint();
    const i = T.owinfo(); const mi = T.missionInfo();
    return { i: { px: i.px, pz: i.pz, cash: i.cash, dignity: i.dignity, bagsLeft: i.bagsLeft, coins: i.coins, timer: i.timer, state: i.state }, mi,
      cp: T.readCheckpoint(), children: window.__THREE3D.scene.children.length };
  });
  assert(snap.mi.mission === 2 && snap.i.cash > 0 && snap.i.bagsLeft < 40, 'pre-reload state unexpected: ' + JSON.stringify(snap.i), failures);
  assert(snap.cp && Array.isArray(snap.cp.coinsTaken) && snap.cp.coinsTaken.includes(3) && typeof snap.cp.px === 'number', 'checkpoint missing 3D fields', failures);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__owTest && window.__OW && window.__OW.ready === true, null, { timeout: 20000 });
  await page.waitForFunction(() => !document.getElementById('menuScreen').classList.contains('hidden'), null, { timeout: 8000 });
  await page.waitForSelector('#checkpointBtn', { state: 'visible', timeout: 5000 });
  await page.click('#checkpointBtn');
  const after = await page.evaluate(() => {
    const T = window.__owTest; const i = T.owinfo(); const mi = T.missionInfo();
    return { i: { px: i.px, pz: i.pz, cash: i.cash, dignity: i.dignity, bagsLeft: i.bagsLeft, coins: i.coins, timer: i.timer, state: i.state, driving: i.driving },
      mi, children: window.__THREE3D.scene.children.length, parent: document.getElementById('wrap') ? 1 : 0 };
  });
  assert(after.mi.state === 'MISSION_2' && after.mi.mission === 2, 'continue did not resume Mission 2: ' + after.mi.state, failures);
  assert(after.i.cash === snap.i.cash, 'cash not restored: ' + after.i.cash + ' vs ' + snap.i.cash, failures);
  assert(Math.abs(after.i.timer - snap.i.timer) <= 2, 'timer not restored: ' + after.i.timer + ' vs ' + snap.i.timer, failures);
  assert(Math.abs(after.i.px - snap.i.px) <= 3 && Math.abs(after.i.pz - snap.i.pz) <= 3, 'position not restored: ' + JSON.stringify(after.i) + ' vs ' + JSON.stringify(snap.i), failures);
  assert(after.i.bagsLeft === snap.i.bagsLeft, 'bag states not restored: ' + after.i.bagsLeft + ' vs ' + snap.i.bagsLeft, failures);
  assert(after.i.coins === snap.i.coins, 'coin states not restored: ' + after.i.coins + ' vs ' + snap.i.coins, failures);
  assert(after.i.dignity === snap.i.dignity && after.mi.difficulty === 'normal', 'dignity/difficulty not restored', failures);
  assert(Math.abs(after.children - snap.children) <= 2, 'scene objects duplicated after continue: ' + after.children + ' vs ' + snap.children, failures);
  return true;
});

await page.evaluate(BOT_SOURCE);
await page.evaluate(NAV_SRC);
await step('Continue after reload while driving: vehicle state restored without clipping', async () => {
  const pre = await page.evaluate(() => {
    const T = window.__owTest; T.resetInput(); T.difficulty('hard'); T.daily(false); T.setup(1);
    const dt = 1 / 60;
    window.__navTo(-1500, -1213, 70, false);
    T.input(0, 0, false); T.action(); T.step(dt);
    for (let i = 0; i < 90; i++) { T.input(0, 1, false); T.step(dt); }
    T.resetInput();
    T.saveCheckpoint();
    const cp = T.readCheckpoint(); const i = T.owinfo();
    return { cpVeh: cp && cp.veh, driving: i.driving, px: i.px, pz: i.pz, children: window.__THREE3D.scene.children.length };
  });
  assert(pre.driving === 'sedan' && pre.cpVeh && typeof pre.cpVeh.id === 'number', 'driving checkpoint not stored', failures);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__owTest && window.__OW && window.__OW.ready === true, null, { timeout: 20000 });
  await page.waitForFunction(() => !document.getElementById('menuScreen').classList.contains('hidden'), null, { timeout: 8000 });
  await page.click('#checkpointBtn');
  const post = await page.evaluate(() => {
    const T = window.__owTest; const i = T.owinfo();
    const free = T.resolve(i.px, i.pz, 20);
    const OW = window.__OW; const v = OW.driving;
    const nearOther = OW.vehicles.some((o) => o !== v && o.occupied === false && Math.hypot(o.x - i.px, o.z - i.pz) < (o.spec.radius + (v ? v.spec.radius : 40) - 12));
    T.input(0, 0, false); T.action(); T.step(1 / 60); T.resetInput();
    const ex = T.owinfo();
    return { i, free, nearOther, afterExit: ex.driving, diff: T.missionInfo().difficulty, children: window.__THREE3D.scene.children.length };
  });
  assert(post.i.driving === 'sedan', 'did not resume inside the vehicle: ' + post.i.driving, failures);
  assert(post.diff === 'hard', 'difficulty not restored', failures);
  assert(Math.abs(post.free.x - post.i.px) < 1 && Math.abs(post.free.z - post.i.pz) < 1, 'restored vehicle clips a building', failures);
  assert(Math.abs(post.i.px - pre.cpVeh.x) <= 3 && Math.abs(post.i.pz - pre.cpVeh.z) <= 3, 'vehicle position not restored', failures);
  assert(post.nearOther === false, 'restored vehicle overlaps another parked car', failures);
  assert(post.afterExit === null, 'could not exit the restored vehicle', failures);
  assert(Math.abs(post.children - pre.children) <= 2, 'scene duplicated after driving continue', failures);
  return true;
});

await step('Balance: Missions 1-3 x Easy/Normal/Hard x skilled/casual (bot)', async () => {
  const res = await runBalance(page, { log: (l) => console.log(l) });
  for (const f of res.failures) failures.push('balance: ' + f);
  return res.failures.length === 0;
});

await step('Roast lines actually fired during 3D play (pickup + victory + alert)', async () => {
  const ids = await page.evaluate(() => {
    const T = window.__owTest;
    const log = (window.__OW.roastLog || []).map((e) => e.id);
    const spoken = window.__spoken || [];
    return { ids: [...new Set(log)], spokenCount: spoken.length, victory: log.includes('victory'), pickup: log.includes('pickup') };
  });
  assert(ids.victory === true, 'victory roast did not fire in 3D play: ' + JSON.stringify(ids.ids), failures);
  assert(ids.pickup === true, 'pickup roast did not fire in 3D play: ' + JSON.stringify(ids.ids), failures);
  assert(ids.spokenCount > 0, 'speech synthesis was never called during 3D play', failures);
  return true;
});

await step('Later 2D M3 rules use MISSION_CONFIG win alert + 2D mission text matches 3D', async () => {
  const txt = await page.evaluate(() => ({ m2: window.I18N ? true : false }));
  void txt;
  const ok = /mission3\.alert<=MISSION_CONFIG\.m3\.winAlert/.test(html) && /setDialog\(t\('owM2Dialog'\)/.test(html) && /setDialog\(t\('owM1Dialog'\)/.test(html) && /setDialog\(t\('owM3Dialog'\)/.test(html);
  if (!ok) throw new Error('2D mission text/rules not aligned');
  return true;
});

await step('Normal motion still gets the dash FOV kick', async () => {
  const r = await page.evaluate(() => {
    const T = window.__owTest; T.resetInput(); T.difficulty('normal'); T.daily(false); T.setup(2);
    for (let k = 0; k < 20; k++) { T.input(0, 1, true); T.step(1 / 60); }
    const out = { dashVis: !!window.__OW.dashVis, want: T.wantFov() }; T.resetInput(); return out;
  });
  assert(r.dashVis === true && r.want === 67, 'normal dash FOV kick expected 67, got ' + JSON.stringify(r), failures);
  return true;
});

for (const e of main.errors) failures.push('main page error: ' + e);
await main.ctx.close();

await step('Reduced motion: FOV kicks, camera orbit and pulsing are softened', async () => {
  const rm = await newGamePage(browser, url, { reducedMotion: 'reduce' });
  const m0 = await rm.page.evaluate(() => ({ reduced: window.__owTest.owinfo().reducedMotion, menuT: window.__OW.menuT }));
  await rm.page.waitForTimeout(600);
  const m1 = await rm.page.evaluate(() => window.__OW.menuT);
  await rm.page.evaluate(() => {
    const T = window.__owTest;
    T.resetInput(); T.difficulty('normal'); T.daily(false); T.setup(2);
    for (let k = 0; k < 40; k++) { T.input(0, 1, true); T.step(1 / 60); }
    T.resetInput();
  });
  await rm.page.waitForTimeout(2200);
  const fin = await rm.page.evaluate(() => {
    const T = window.__owTest; const r = { reduced: T.owinfo().reducedMotion };
    for (let k = 0; k < 20; k++) { T.input(0, 1, true); T.step(1 / 60); }
    r.wantDashFov = T.wantFov(); r.dashVis = !!window.__OW.dashVis;
    T.resetInput();
    return r;
  });
  assert(m0.reduced === true && fin.reduced === true, 'prefers-reduced-motion not detected', failures);
  assert(Math.abs(m1 - m0.menuT) < 1e-6, 'menu camera orbit should be static with reduced motion', failures);
  assert(fin.dashVis === true && fin.wantDashFov === 60, 'dash FOV kick should be removed with reduced motion, got ' + fin.wantDashFov, failures);
  await rm.page.evaluate(() => {
    const T = window.__owTest; T.resetInput(); T.difficulty('normal'); T.daily(false); T.setup(2); T.cam(0);
    T.input(0, 1, false); for (let i = 0; i < 40; i++) T.step(1 / 60);
  });
  await rm.page.waitForTimeout(1500);
  const rmLead = await rm.page.evaluate(() => { const c = window.__owTest.owinfo().cam; window.__owTest.resetInput(); return c ? c.lead : 0; });
  assert(rmLead > 0 && rmLead < normalCamLead * 0.4, 'camera look-ahead should be softened with reduced motion: ' + rmLead + ' vs normal ' + normalCamLead, failures);
  for (const e of rm.errors) failures.push('reduced-motion page error: ' + e);
  await rm.ctx.close();
  return true;
});

await step('RPG: XP, level-up, skill spend, 3 side quests, gear shop, CloudSave reload and drawer layout', async () => {
  const before = failures.length;
  const g = await newGamePage(browser, url, { viewport: { width: 390, height: 844 } });
  const page = g.page;
  const res = await page.evaluate(() => {
    const T = window.__owTest; const out = {};
    const rect = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    T.difficulty('normal'); T.daily(false); T.setup(1);
    out.initial = T.rpg();
    out.givers = window.__OW.rpg ? window.__OW.rpg.givers.length : 0;
    out.tokens = window.__OW.rpg ? window.__OW.rpg.tokens.length : 0;
    // Cafe giver dialog -> Later -> Accept
    T.teleport(-1510, -1540); T.resetInput(); T.step(1 / 60);
    out.ready = document.getElementById('actionBtn').classList.contains('ready');
    out.prompt = document.getElementById('promptBox').textContent;
    T.action(); T.step(1 / 60);
    out.hasChoices = !!document.getElementById('questAcceptBtn') && !!document.getElementById('questLaterBtn');
    const later = document.getElementById('questLaterBtn'); if (later) later.click();
    out.laterClosed = document.getElementById('dialogBox').classList.contains('hidden');
    T.action(); T.step(1 / 60);
    const acc = document.getElementById('questAcceptBtn'); if (acc) acc.click();
    out.accepted = T.rpg().quests.tea; out.tracked = T.rpg().tracked; out.objPickup = T.owinfo().obj;
    // Pickup -> deliver -> reward + level-up
    T.teleport(-1770, -1540); T.step(0.05);
    out.picked = T.rpg().quests.tea; out.objDeliver = T.owinfo().obj;
    T.teleport(555, -1665); T.step(0.05);
    const a = T.rpg();
    out.afterTea = { level: a.level, xp: a.xp, points: a.points, wallet: a.wallet, quest: a.quests.tea, badge: a.ui.badge, width: a.ui.xpWidth,
      banner: !document.getElementById('levelUpBanner').classList.contains('hidden'), bannerText: document.getElementById('levelUpText').textContent };
    // Drawer pauses gameplay and releases inputs; spend the skill point on Speed
    T.input(0, 1, true);
    T.openDrawer('stats');
    out.paused = T.rpg().state; out.drawerOpen = T.rpg().drawer;
    out.inputsCleared = (function () { const s = T.inputState(); return !s.dashHeld && !s.touchDir.up && !s.actionPressed; })();
    const plus = document.querySelector('[data-rpg-stat="speed"]'); out.plusEnabled = plus ? !plus.disabled : false; if (plus) plus.click();
    const b = T.rpg(); out.afterSpend = { speed: b.stats.speed, points: b.points, walkMul: b.walkMul, dashMul: b.dashMul };
    T.closeDrawer(); out.resumed = T.rpg().state;
    // Tokens quest: collect all 5 then return to the taxi
    out.walletBeforeTokens = T.rpg().wallet;
    out.tokensAccepted = T.questAccept('tokens');
    out.objToken = T.owinfo().obj;
    for (const [x, z] of [[1665, -1665], [-555, -555], [555, -555], [220, -1415], [1995, -1995]]) { T.teleport(x, z); T.step(0.05); }
    out.tokensCollected = T.rpg().quests.tokens.taken.filter(Boolean).length; out.objReturn = T.owinfo().obj;
    T.teleport(-350, -1213); T.step(0.05);
    const c = T.rpg(); out.afterTokens = { quest: c.quests.tokens, wallet: c.wallet, turbo: c.turbo };
    // Patrol quest: trigger chase, escape, stay free 12s
    out.walletBeforePatrol = T.rpg().wallet;
    out.patrolAccepted = T.questAccept('patrol'); out.objPatrol = T.owinfo().obj;
    const guard = window.__OW.peds.find((p) => p.kind === 'guard' && p.zone === 'hood');
    if (guard) { guard.chasing = true; guard.alert = 2.4; guard.x = window.__OW.px + 30; guard.z = window.__OW.pz; }
    T.step(0.05); out.patrolChased = T.rpg().quests.patrol.chased;
    T.teleport(1200, 1200); T.resetInput();
    for (let i = 0; i < 320; i++) T.step(0.05);
    const d = T.rpg(); out.afterPatrol = { quest: d.quests.patrol, wallet: d.wallet, xp: d.xp, level: d.level };
    // Gear shop + cosmetics persistence payload
    T.addCash(1000); out.walletPreShop = T.rpg().wallet;
    out.buySneakers = T.buyGear('sneakers'); out.buyShades = T.buyGear('shades');
    const e = T.rpg(); out.gear = { gear: e.gear, equipped: e.equipped, wallet: e.wallet };
    // Drawer content + accessible >=44px controls at 390x844
    T.openDrawer('bag');
    const dr = document.getElementById('rpgDrawer'), panel = dr.querySelector('.rpg-panel'), body = document.getElementById('rpgBody');
    const pr = rect(panel);
    const small = [...dr.querySelectorAll('button')].filter((x) => x.offsetParent !== null).map(rect).filter((r) => r.w < 44 || r.h < 44).length;
    T.openDrawer('quests');
    out.drawer = { inside: pr.l >= 0 && pr.r <= window.innerWidth && pr.t >= 0 && pr.b <= window.innerHeight, overflowX: document.documentElement.scrollWidth > window.innerWidth, scrollable: body.scrollHeight > body.clientHeight, small,
      ariaClose: !!document.getElementById('rpgCloseBtn').getAttribute('aria-label'), tabsAria: [...dr.querySelectorAll('.rpg-tab')].every((x) => !!x.getAttribute('aria-label')),
      questCards: document.querySelectorAll('#rpgQuestsBody .rpg-qcard').length, doneMarks: document.querySelectorAll('#rpgQuestsBody .rpg-ico').length };
    T.closeDrawer();
    const f = T.rpg(); out.final = { level: f.level, xp: f.xp, wallet: f.wallet, stats: f.stats, gear: f.gear, equipped: f.equipped, quests: f.quests };
    out.saved = JSON.parse(localStorage.getItem('opIstCloudV1') || '{}').rpg || null;
    return out;
  });
  assert(res.initial.level === 1 && res.initial.xp === 0 && res.initial.points === 0, 'fresh RPG state wrong: ' + JSON.stringify(res.initial), failures);
  assert(res.givers === 3 && res.tokens === 5, '3 givers + 5 tokens not placed: ' + JSON.stringify([res.givers, res.tokens]), failures);
  assert(res.ready && res.prompt && res.hasChoices && res.laterClosed, 'giver prompt/dialog choices broken: ' + JSON.stringify([res.ready, res.prompt, res.hasChoices, res.laterClosed]), failures);
  assert(res.accepted.state === 'active' && res.tracked === 'tea' && res.objPickup && res.objPickup.x === -1770 && res.objPickup.z === -1540, 'tea accept/objective wrong: ' + JSON.stringify([res.accepted, res.tracked, res.objPickup]), failures);
  assert(res.picked.picked === true && res.objDeliver && res.objDeliver.x === 555 && res.objDeliver.z === -1665, 'tea pickup/deliver objective wrong: ' + JSON.stringify([res.picked, res.objDeliver]), failures);
  assert(res.afterTea.quest.state === 'done' && res.afterTea.wallet === 150 && res.afterTea.level === 2 && res.afterTea.xp === 20 && res.afterTea.points === 1 && res.afterTea.banner && /Level Up/.test(res.afterTea.bannerText) && /Lv\.2/.test(res.afterTea.badge), 'tea reward/level-up wrong: ' + JSON.stringify(res.afterTea), failures);
  assert(res.paused === 'PAUSED' && res.drawerOpen && res.inputsCleared, 'drawer did not pause/clear inputs: ' + JSON.stringify([res.paused, res.drawerOpen, res.inputsCleared]), failures);
  assert(res.plusEnabled && res.afterSpend.speed === 2 && res.afterSpend.points === 0 && res.afterSpend.walkMul > 1 && res.afterSpend.dashMul > 1, 'skill point spend/stats wrong: ' + JSON.stringify(res.afterSpend), failures);
  assert(res.resumed === 'MISSION_1', 'closing drawer did not resume mission: ' + res.resumed, failures);
  assert(res.tokensAccepted && res.tokensCollected === 5 && res.objReturn && res.afterTokens.quest.state === 'done' && res.afterTokens.wallet >= res.walletBeforeTokens + 200 && res.afterTokens.turbo === true, 'tokens quest/reward wrong: ' + JSON.stringify([res.walletBeforeTokens, res.tokensCollected, res.objReturn, res.afterTokens]), failures);
  assert(res.patrolAccepted && res.patrolChased && res.afterPatrol.quest.state === 'done' && res.afterPatrol.wallet >= res.walletBeforePatrol + 180, 'patrol quest/reward wrong: ' + JSON.stringify([res.walletBeforePatrol, res.patrolChased, res.afterPatrol]), failures);
  assert(res.buySneakers && res.buyShades && res.gear.gear.sneakers === 1 && res.gear.gear.shades === 1 && res.gear.equipped.sneakers === true && res.gear.equipped.shades === true && res.gear.wallet === res.walletPreShop - 340, 'gear purchase wrong: ' + JSON.stringify(res.gear), failures);
  assert(res.drawer.inside && !res.drawer.overflowX && res.drawer.scrollable && res.drawer.small === 0 && res.drawer.ariaClose && res.drawer.tabsAria && res.drawer.questCards === 4 && res.drawer.doneMarks >= 3, 'RPG drawer layout/accessibility wrong: ' + JSON.stringify(res.drawer), failures);
  assert(res.saved && res.saved.gear && res.saved.gear.sneakers === 1, 'RPG state not saved in CloudSave local storage', failures);
  for (const e of g.errors) failures.push('RPG page error: ' + e);
  // Reload: gear, stats, quests and wallet must reload from CloudSave
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__owTest && window.__owTest.rpg && window.__owTest.rpg().gear.sneakers === 1, null, { timeout: 20000 });
  const after = await page.evaluate(() => window.__owTest.rpg());
  assert(after.level === res.final.level && after.xp === res.final.xp && after.stats.speed === 2 && after.gear.sneakers === 1 && after.gear.shades === 1 && after.equipped.sneakers === true && after.wallet === res.final.wallet && after.quests.tea.state === 'done' && after.quests.tokens.state === 'done' && after.quests.patrol.state === 'done', 'RPG CloudSave reload mismatch: ' + JSON.stringify(after), failures);
  // Landscape drawer layout (844x390)
  await page.setViewportSize({ width: 844, height: 390 }); await page.waitForTimeout(150);
  const land = await page.evaluate(() => {
    const T = window.__owTest; T.setup(1); T.openDrawer('bag');
    const dr = document.getElementById('rpgDrawer'), panel = dr.querySelector('.rpg-panel'), body = document.getElementById('rpgBody');
    const r = panel.getBoundingClientRect();
    const small = [...dr.querySelectorAll('button')].filter((x) => x.offsetParent !== null).map((x) => x.getBoundingClientRect()).filter((x) => x.width < 44 || x.height < 44).length;
    const out = { inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, overflowX: document.documentElement.scrollWidth > innerWidth, bodyOverflowX: body.scrollWidth > body.clientWidth, small };
    T.closeDrawer(); out.state = T.rpg().state; return out;
  });
  assert(land.inside && !land.overflowX && !land.bodyOverflowX && land.small === 0 && land.state === 'MISSION_1', 'landscape RPG drawer layout wrong: ' + JSON.stringify(land), failures);
  for (const e of g.errors) failures.push('RPG reload page error: ' + e);
  await g.ctx.close();
  return failures.length === before;
});

await step('Layout 360x640 / 390x844 / 844x390: buttons clear of HUD, minimap, dialog & prompt; >=44px', async () => {
  const ov = (a, b) => !(a.r <= b.l || a.l >= b.r || a.b <= b.t || a.t >= b.b);
  const errs = [];
  for (const vp of [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
    const g = await newGamePage(browser, url, { viewport: vp });
    const r = await g.page.evaluate(() => {
      const T = window.__owTest; T.difficulty('normal'); T.daily(false); T.setup(0); // tutorial => skip button visible
      document.getElementById('honkBtn').classList.remove('hidden'); // worst case: all driving controls visible
      document.getElementById('dialogBox').textContent = 'هرب من الحومة وا القرع! ابحث عن الباسبور، ومن بعد روح للطاكسي.';
      document.getElementById('dialogBox').classList.remove('hidden');
      const pb = document.getElementById('promptBox'); pb.textContent = 'E · اركب — طاكسي'; pb.classList.remove('hidden');
      const rect = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      const q = (s) => [...document.querySelectorAll(s)].filter((e) => e.offsetParent !== null);
      const els = {};
      for (const [k, sel] of Object.entries({ hud: '.hud', minimap: '#minimapWrap', dialog: '#dialogBox', prompt: '#promptBox', skip: '#skipTutorialBtn' })) els[k] = rect(document.querySelector(sel));
      const cards = q('.hud .card').map((c) => ({ id: c.id, ...rect(c) }));
      const btns = q('.dpad button, .act, .hud button, #skipTutorialBtn').map((b) => ({ id: b.id || b.dataset.dir, hud: !!b.closest('.hud'), skipBtn: b.id === 'skipTutorialBtn', ...rect(b) }));
      const touchBtns = q('.dpad button, .act').map((b) => ({ id: b.id || b.dataset.dir, ...rect(b) }));
      return { els, cards, btns, touchBtns, state: T.missionInfo().state };
    });
    const tag = vp.width + 'x' + vp.height;
    for (const b of r.btns) {
      if (b.w < 44 || b.h < 44) errs.push(tag + ' small target ' + b.id + ' ' + Math.round(b.w) + 'x' + Math.round(b.h));
      if (!b.hud && !b.skipBtn) {
        for (const k of ['hud', 'minimap', 'dialog', 'prompt']) if (ov(b, r.els[k])) errs.push(tag + ' button ' + b.id + ' overlaps ' + k);
        for (const c of r.cards) if (ov(b, c)) errs.push(tag + ' button ' + b.id + ' overlaps card ' + c.id);
      }
      if (b.hud) {
        for (const k of ['minimap', 'dialog']) if (ov(b, r.els[k])) errs.push(tag + ' HUD button ' + b.id + ' overlaps ' + k);
        for (const c of r.cards) if (ov(b, c)) errs.push(tag + ' HUD button ' + b.id + ' overlaps card ' + c.id);
      }
      if (b.skipBtn) for (const k of ['hud', 'minimap', 'dialog']) if (ov(b, r.els[k])) errs.push(tag + ' skip button overlaps ' + k);
    }
    for (const c of r.cards) for (const k of ['minimap', 'dialog', 'prompt', 'skip']) if (ov(c, r.els[k])) errs.push(tag + ' card ' + c.id + ' overlaps ' + k);
    for (const k of ['minimap', 'dialog', 'prompt']) if (ov(r.els[k], r.els.hud)) errs.push(tag + ' hud overlaps ' + k);
    if (ov(r.els.minimap, r.els.dialog)) errs.push(tag + ' minimap overlaps dialog');
    if (ov(r.els.dialog, r.els.prompt)) errs.push(tag + ' dialog overlaps prompt');
    for (const b of r.touchBtns) {
      if (ov(b, r.els.prompt)) errs.push(tag + ' prompt overlaps touch button ' + b.id);
      if (ov(b, r.els.dialog)) errs.push(tag + ' dialog overlaps touch button ' + b.id);
    }
    for (const e of g.errors) errs.push(tag + ' page error: ' + e);
    await g.ctx.close();
  }
  if (errs.length) throw new Error(errs.slice(0, 8).join(' | '));
  return true;
});

await step('Landscape mobile 844x390 / 640x360 / 780x360: full 100dvh, single-row HUD, fixed controls, every button inside viewport', async () => {
  const land = await newGamePage(browser, url, { viewport: { width: 844, height: 390 } });
  for (const vp of [{ width: 844, height: 390 }, { width: 640, height: 360 }, { width: 780, height: 360 }]) {
    await land.page.setViewportSize(vp);
    await land.page.waitForTimeout(150);
    const res = await land.page.evaluate(() => {
      const T = window.__owTest; const vw = innerWidth, vh = innerHeight;
      const rect = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      const ov = (a, b) => !(a.r <= b.l || a.l >= b.r || a.b <= b.t || a.t >= b.b);
      const q = (s) => [...document.querySelectorAll(s)].filter((e) => e.offsetParent !== null);
      T.difficulty('normal'); T.daily(false); T.setup(0);
      document.getElementById('honkBtn').classList.remove('hidden');
      const db = document.getElementById('dialogBox'); db.textContent = 'هرب من الحومة وا القرع! ابحث عن الباسبور، ومن بعد روح للطاكسي.'; db.classList.remove('hidden');
      const pb = document.getElementById('promptBox'); pb.textContent = 'E · اركب — طاكسي'; pb.classList.remove('hidden');
      const els = {}; for (const [k, sel] of Object.entries({ hud: '.hud', hudLeft: '.hud-left', hudRight: '.hud-right', minimap: '#minimapWrap', canvas: '#c3d', wrap: '#wrap', dpad: '.dpad', actions: '.actions', dialog: '#dialogBox', prompt: '#promptBox' })) els[k] = rect(document.querySelector(sel));
      const btns = q('button').map((b) => ({ id: b.id || b.dataset.dir || b.className, ...rect(b) }));
      const touchBtns = q('.dpad button, .act').map((b) => ({ id: b.id || b.dataset.dir, ...rect(b) }));
      const dpadCS = getComputedStyle(document.querySelector('.dpad')), actCS = getComputedStyle(document.querySelector('.actions'));
      const outside = btns.filter((b) => b.l < -0.5 || b.t < -0.5 || b.r > vw + 0.5 || b.b > vh + 0.5).map((b) => b.id + ':' + Math.round(b.l) + ',' + Math.round(b.t) + ',' + Math.round(b.r) + ',' + Math.round(b.b));
      const small = btns.filter((b) => b.w < 43.5 || b.h < 43.5).map((b) => b.id + ' ' + Math.round(b.w) + 'x' + Math.round(b.h));
      const overlaps = [];
      if (ov(els.hud, els.minimap)) overlaps.push('hud-minimap');
      for (const b of touchBtns) { if (ov(b, els.hud)) overlaps.push('btn-' + b.id + '-hud'); if (ov(b, els.minimap)) overlaps.push('btn-' + b.id + '-minimap'); if (ov(b, els.prompt)) overlaps.push('btn-' + b.id + '-prompt'); if (ov(b, els.dialog)) overlaps.push('btn-' + b.id + '-dialog'); }
      if (ov(els.dialog, els.prompt)) overlaps.push('dialog-prompt');
      const statusCenter = (els.hudLeft.l + els.hudLeft.r) / 2, mmCenter = (els.minimap.l + els.minimap.r) / 2;
      const normal = { btns: btns.length, outside, small, overlaps, htmlOverflow: getComputedStyle(document.documentElement).overflow, bodyOverflow: getComputedStyle(document.body).overflow,
        dpadPos: dpadCS.position, actionsPos: actCS.position, dpadGapLeft: els.dpad.l, dpadGapBottom: vh - els.dpad.b, actionsGapRight: vw - els.actions.r, actionsGapBottom: vh - els.actions.b,
        dialogAboveControls: els.dialog.b <= els.dpad.t + 0.5 && els.dialog.b <= els.actions.t + 0.5, promptAboveControls: els.prompt.b <= els.dpad.t + 0.5 && els.prompt.b <= els.actions.t + 0.5,
        dialogInside: els.dialog.l >= 0 && els.dialog.t >= 0 && els.dialog.r <= vw && els.dialog.b <= vh, promptInside: els.prompt.l >= 0 && els.prompt.t >= 0 && els.prompt.r <= vw && els.prompt.b <= vh,
        minimapOpposite: (mmCenter < vw / 2) !== (statusCenter < vw / 2), fsHidden: document.getElementById('fsBtn').classList.contains('hidden'), info: T.owinfo() };
      // Quest dialog with Accept/Later buttons must fit above the floating controls
      T.setup(1); T.resetInput(); T.questTalk('cafe');
      const qd = rect(document.getElementById('dialogBox')); const qbtns = q('#questAcceptBtn, #questLaterBtn').map((b) => ({ id: b.id, ...rect(b) }));
      const qdlgOutside = qbtns.filter((b) => b.l < -0.5 || b.t < -0.5 || b.r > vw + 0.5 || b.b > vh + 0.5 || b.w < 43.5 || b.h < 43.5).map((b) => b.id);
      const qdlgOverlap = touchBtns.some((b) => ov(b, qd));
      const later = document.getElementById('questLaterBtn'); if (later) later.click();
      // Pause menu centered/scrollable with all buttons inside the viewport
      T.setup(2); T.resetInput(); document.getElementById('pauseBtn').click();
      const pm = document.getElementById('pauseMenu'); const pmp = pm.querySelector('.pause-panel'); const pmR = rect(pmp);
      const pmBtns = q('#pauseMenu button').map((b) => ({ id: b.id, ...rect(b) }));
      const pause = { visible: !pm.classList.contains('hidden'), panelInside: pmR.l >= 0 && pmR.t >= 0 && pmR.r <= vw && pmR.b <= vh, panelH: pmR.h, maxH: vh * 0.8, overflow: getComputedStyle(pmp).overflowY,
        outside: pmBtns.filter((b) => b.l < -0.5 || b.t < -0.5 || b.r > vw + 0.5 || b.b > vh + 0.5).map((b) => b.id), small: pmBtns.filter((b) => b.w < 43.5 || b.h < 43.5).map((b) => b.id), btns: pmBtns.length };
      document.getElementById('resumeBtn').click();
      // RPG drawer: panel max 80dvh with scrollable body; header/tab buttons visible inside viewport
      T.openDrawer('bag');
      const dr = document.getElementById('rpgDrawer'), panel = dr.querySelector('.rpg-panel'), body = document.getElementById('rpgBody');
      const drR = rect(panel); const drBtns = q('#rpgDrawer .rpg-head button, #rpgDrawer .rpg-tab').map((b) => ({ id: b.id, ...rect(b) }));
      const drawer = { visible: !dr.classList.contains('hidden'), panelInside: drR.l >= 0 && drR.t >= 0 && drR.r <= vw && drR.b <= vh, panelH: drR.h, maxH: vh * 0.8, panelOverflow: getComputedStyle(panel).overflowY, bodyOverflow: getComputedStyle(body).overflowY,
        bodyScrollable: body.scrollHeight > body.clientHeight, tabs: drBtns.length, outside: drBtns.filter((b) => b.l < -0.5 || b.t < -0.5 || b.r > vw + 0.5 || b.b > vh + 0.5).map((b) => b.id), small: drBtns.filter((b) => b.w < 43.5 || b.h < 43.5).map((b) => b.id) };
      T.openDrawer('quests'); const questCards = document.querySelectorAll('#rpgQuestsBody .rpg-qcard').length; T.closeDrawer();
      return { vw, vh, coarse: matchMedia('(pointer: coarse)').matches, landscape: matchMedia('(orientation: landscape) and (max-height: 520px)').matches, wrapH: getComputedStyle(document.getElementById('wrap')).height, ells: els, normal, quest: { rect: qd, inside: qd.l >= 0 && qd.t >= 0 && qd.r <= vw && qd.b <= vh, outside: qdlgOutside, overlap: qdlgOverlap, btns: qbtns.length, above: qd.b <= els.dpad.t + 0.5 && qd.b <= els.actions.t + 0.5 }, pause, drawer, questCards, stateAfter: T.rpg().state };
    });
    const tag = vp.width + 'x' + vp.height;
    assert(res.landscape === true && res.coarse === true, tag + ' landscape/touch media query mismatch: ' + res.landscape + '/' + res.coarse, failures);
    assert(res.ells.canvas.l === 0 && res.ells.canvas.t === 0 && res.ells.canvas.w >= res.vw - 1 && res.ells.canvas.h >= res.vh - 1, tag + ' canvas not full viewport: ' + JSON.stringify(res.ells.canvas), failures);
    assert(res.ells.wrap.h >= res.vh - 1 && res.normal.htmlOverflow === 'hidden' && res.normal.bodyOverflow === 'hidden', tag + ' viewport/wrap not locked to 100dvh: ' + JSON.stringify([res.ells.wrap.h, res.normal.htmlOverflow, res.normal.bodyOverflow]), failures);
    assert(res.normal.info.pixelRatio <= 2 && res.normal.fsHidden === false, tag + ' pixel ratio/fullscreen button wrong', failures);
    assert(res.ells.hud.h <= 44.5 && res.ells.hud.b <= 52 && Math.abs((res.ells.hudLeft.t + res.ells.hudLeft.b) / 2 - (res.ells.hudRight.t + res.ells.hudRight.b) / 2) <= 2, tag + ' HUD is not a single compact row: ' + JSON.stringify([res.ells.hud, res.ells.hudLeft, res.ells.hudRight]), failures);
    assert(res.ells.minimap.l >= 0 && res.ells.minimap.t >= res.ells.hud.b + 2 && res.ells.minimap.r <= res.vw && res.ells.minimap.b <= res.vh && res.normal.minimapOpposite === true, tag + ' minimap placement wrong: ' + JSON.stringify([res.ells.hud, res.ells.minimap, res.normal.minimapOpposite]), failures);
    assert(res.normal.dpadPos === 'fixed' && res.normal.actionsPos === 'fixed' && res.normal.dpadGapLeft >= 10 && res.normal.dpadGapLeft <= 14 && res.normal.dpadGapBottom >= 10 && res.normal.dpadGapBottom <= 14 && res.normal.actionsGapRight >= 10 && res.normal.actionsGapRight <= 14 && res.normal.actionsGapBottom >= 10 && res.normal.actionsGapBottom <= 14, tag + ' touch controls not fixed in safe-area: ' + JSON.stringify([res.normal.dpadPos, res.normal.actionsPos, res.normal.dpadGapLeft, res.normal.dpadGapBottom, res.normal.actionsGapRight, res.normal.actionsGapBottom]), failures);
    assert(res.normal.btns >= 10 && res.normal.outside.length === 0 && res.normal.small.length === 0, tag + ' buttons outside viewport or under 44px: ' + JSON.stringify([res.normal.btns, res.normal.outside, res.normal.small]), failures);
    assert(res.normal.overlaps.length === 0 && res.normal.dialogInside && res.normal.promptInside && res.normal.dialogAboveControls && res.normal.promptAboveControls, tag + ' HUD/dialog/prompt overlap controls: ' + JSON.stringify([res.normal.overlaps, res.normal.dialogInside, res.normal.promptInside, res.normal.dialogAboveControls, res.normal.promptAboveControls, res.ells.dialog, res.ells.prompt, res.ells.dpad]), failures);
    assert(res.quest.inside && res.quest.outside.length === 0 && res.quest.btns === 2 && !res.quest.overlap && res.quest.above, tag + ' quest dialog clipped/overlapping: ' + JSON.stringify(res.quest), failures);
    assert(res.pause.visible && res.pause.panelInside && res.pause.panelH <= res.pause.maxH + 1 && res.pause.overflow === 'auto' && res.pause.outside.length === 0 && res.pause.small.length === 0, tag + ' pause menu layout wrong: ' + JSON.stringify(res.pause), failures);
    assert(res.drawer.visible && res.drawer.panelInside && res.drawer.panelH <= res.drawer.maxH + 1 && res.drawer.panelOverflow === 'auto' && res.drawer.bodyOverflow === 'auto' && res.drawer.bodyScrollable && res.drawer.tabs === 4 && res.drawer.outside.length === 0 && res.drawer.small.length === 0 && res.questCards === 4 && res.stateAfter === 'MISSION_2', tag + ' RPG drawer layout wrong: ' + JSON.stringify([res.drawer, res.questCards, res.stateAfter]), failures);
  }
  for (const e of land.errors) failures.push('landscape page error: ' + e);
  await land.ctx.close();
  return failures.length === 0;
});

await browser.close();
server.close();

console.log('\n----------------------------------------');
console.log(`Checks passed: ${passes.length}`);
if (failures.length) {
  console.log(`FAILED (${failures.length}):`);
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log('ALL CHECKS PASSED — 0 errors');
process.exit(0);
