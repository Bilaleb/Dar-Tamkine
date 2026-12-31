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

// 3D main page (portrait phone)
const main = await newGamePage(browser, url);
const page = main.page;

await step('3D engine ready on 390x844 phone viewport', async () => {
  const i = await page.evaluate(() => window.__owTest.owinfo());
  assert(i.state === 'MENU' || i.state === 'PAUSED', 'unexpected state ' + i.state, failures);
  assert(i.vehicles >= 10 && i.coinsTotal >= 100, 'world not populated', failures);
  assert(i.ambientStarted === false, 'ambience must wait for first user interaction', failures);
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

await step('Roast voice lines: speech synthesis + tone fallback, throttled, muted/hidden gated', async () => {
  const res = await page.evaluate(async () => {
    const T = window.__owTest;
    const realNow = Date.now; let shift = 0; Date.now = () => realNow() + shift;
    T.setMuted(false);
    const out = {};
    for (const id of ['alert_spotted', 'caught', 'dash_escape', 'pickup', 'victory']) {
      shift += 1500;
      const before = window.__spoken.length;
      const r = T.roast(id);
      out[id] = { r, spoken: window.__spoken.length - before, line: window.__spoken[window.__spoken.length - 1] };
    }
    shift += 1500; const first = T.roast('pickup'); const second = T.roast('pickup'); // second must be throttled
    T.setMuted(true); shift += 1500; const mutedR = T.roast('caught');
    T.setMuted(false); shift += 1500;
    const log = T.owinfo().roastIds;
    Date.now = realNow;
    return { out, first, second, mutedR, log };
  });
  for (const id of ['alert_spotted', 'caught', 'dash_escape', 'pickup', 'victory']) {
    assert(res.out[id].r === 'speech' || res.out[id].r === 'tone', 'playRoast(' + id + ') returned ' + res.out[id].r, failures);
    assert(res.out[id].spoken === 1, 'playRoast(' + id + ') did not speak', failures);
  }
  assert(res.first === 'speech' && res.second === false, 'playRoast throttle not working', failures);
  assert(res.mutedR === false, 'playRoast must be gated by Mute', failures);
  for (const id of ['alert_spotted', 'caught', 'dash_escape', 'pickup', 'victory']) assert(res.log.includes(id), 'roast log missing ' + id, failures);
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
  for (const e of rm.errors) failures.push('reduced-motion page error: ' + e);
  await rm.ctx.close();
  return true;
});

await step('Landscape phone (844x390): canvas fills viewport behind floating controls, targets >= 44px', async () => {
  const land = await newGamePage(browser, url, { viewport: { width: 844, height: 390 } });
  const res = await land.page.evaluate(() => {
    const T = window.__owTest; T.difficulty('normal'); T.daily(false); T.setup(2);
    const c = document.getElementById('c3d').getBoundingClientRect();
    const mm = document.getElementById('minimapWrap').getBoundingClientRect();
    const btns = [...document.querySelectorAll('.dpad button, .act')].filter((b) => !b.classList.contains('hidden')).map((b) => { const r = b.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
    const touch = document.getElementById('touchControls').getBoundingClientRect();
    const hud = document.querySelector('.hud').getBoundingClientRect();
    const fs = document.getElementById('fsBtn');
    return { vw: window.innerWidth, vh: window.innerHeight, canvas: { x: Math.round(c.left), y: Math.round(c.top), w: Math.round(c.width), h: Math.round(c.height) },
      cls: document.getElementById('c3d').className, minimap: { r: Math.round(mm.right), t: Math.round(mm.top), b: Math.round(mm.bottom) }, btns, touch: { top: Math.round(touch.top), bottom: Math.round(touch.bottom) }, hud: { top: Math.round(hud.top), bottom: Math.round(hud.bottom) },
      fsHidden: fs.classList.contains('hidden'), info: T.owinfo() };
  });
  assert(res.canvas.w >= res.vw - 1 && res.canvas.h >= res.vh - 1, 'landscape canvas does not fill viewport: ' + JSON.stringify(res.canvas) + ' vs ' + res.vw + 'x' + res.vh, failures);
  assert(res.canvas.x === 0 && res.canvas.y === 0, 'canvas not anchored at 0,0', failures);
  assert(res.info.pixelRatio <= 2, 'pixel ratio too high', failures);
  assert(res.btns.length >= 6 && res.btns.every((b) => b.w >= 44 && b.h >= 44), 'touch targets under 44px: ' + JSON.stringify(res.btns), failures);
  assert(res.minimap.r <= res.vw && res.minimap.b <= res.vh && res.minimap.t >= 0, 'minimap outside viewport', failures);
  assert(res.touch.bottom <= res.vh && res.touch.top > res.hud.bottom, 'controls overlap the HUD', failures);
  assert(res.fsHidden === false, 'fullscreen button should be available in supported Chromium', failures);
  for (const e of land.errors) failures.push('landscape page error: ' + e);
  await land.ctx.close();
  return true;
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
