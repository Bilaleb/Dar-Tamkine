// Automated balance runner: Missions 1-3 x Easy/Normal/Hard x skilled/casual profiles.
// Reusable from balance-test.mjs and check-game.mjs.
import { BOT_SOURCE } from './bot.mjs';

export const DIFFICULTIES = ['easy', 'normal', 'hard'];
export const MISSIONS = [1, 2, 3];

export async function runBalance(page, opts = {}) {
  const log = opts.log || ((...a) => console.log(...a));
  await page.evaluate(BOT_SOURCE);
  const runs = [];
  for (const difficulty of DIFFICULTIES) {
    for (const mission of MISSIONS) {
      for (const profile of ['skilled', 'casual']) {
        const res = await page.evaluate(({ m, d, dash, profile }) => window.__bot.run(m, d, { dash, profile }), { m: mission, d: difficulty, dash: profile === 'skilled', profile });
        runs.push(res);
      }
    }
  }
  const failures = [];
  const checks = [];
  for (const r of runs) {
    const tag = `M${r.mission} ${r.difficulty} ${r.profile}`;
    if (!r.completed) failures.push(`${tag}: did not complete (final ${r.finalState}, dignity ${r.dignity}, cash ${r.cash}, bagsLeft ${r.bagsLeft}, passport ${r.passport})`);
    if (r.completed && r.dignity < 1) failures.push(`${tag}: finished with 0 dignity`);
    if (r.mission === 2 && r.completed) {
      if (r.timeLeft < 3) failures.push(`${tag}: finished with too little time left (${r.timeLeft}s)`);
      // The skilled bot is a perfect pathfinder (always dashes, nearest bag first), so the "too easy" guard
      // uses the casual no-dash bot: it must still feel some timer pressure (<= 80% of the timer left).
      if (r.profile === 'casual' && r.timerStart && r.timeLeft > r.timerStart * 0.8) failures.push(`${tag}: trivially easy (${r.timeLeft}s of ${r.timerStart}s left)`);
      checks.push(`${tag}: ${r.timeLeft}/${r.timerStart}s left`);
    }
  }
  log('Balance results (bot drives the real game loop):');
  log('  mission  difficulty  profile  done   timeLeft/timer  dignity  hits  peakAlert  cash/goal  bagsLeft');
  for (const r of runs) {
    log(`  M${r.mission}       ${r.difficulty.padEnd(8)}  ${r.profile.padEnd(7)}  ${String(r.completed).padEnd(5)}  ${String(r.timeLeft === null ? '-' : r.timeLeft + '/' + r.timerStart).padEnd(14)}  ${String(r.dignity).padEnd(7)}  ${String(r.hits).padEnd(4)}  ${String(r.peakAlert).padEnd(9)}  ${String(r.cash + '/' + r.goal).padEnd(9)}  ${r.bagsLeft}`);
  }
  return { runs, failures, checks };
}
