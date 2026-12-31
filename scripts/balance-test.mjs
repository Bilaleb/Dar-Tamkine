#!/usr/bin/env node
// Standalone balance test: node scripts/balance-test.mjs [--json]
import { startServer, launch, newGamePage } from './lib/harness.mjs';
import { runBalance } from './lib/balance.mjs';

const json = process.argv.includes('--json');
const { server, url } = await startServer();
const browser = await launch();
let failures = [];
try {
  const { ctx, page, errors } = await newGamePage(browser, url);
  const res = await runBalance(page, { log: json ? () => {} : undefined });
  failures = res.failures.slice();
  for (const e of errors) failures.push('page error: ' + e);
  if (json) console.log(JSON.stringify({ runs: res.runs, failures }, null, 2));
  else {
    console.log(failures.length ? `FAILURES (${failures.length}):\n  - ` + failures.join('\n  - ') : 'BALANCE: PASS (all 18 runs)');
  }
  await ctx.close();
} catch (e) {
  failures.push('runner crashed: ' + (e && e.stack || e));
  console.error(failures[failures.length - 1]);
} finally {
  await browser.close();
  server.close();
}
process.exit(failures.length ? 1 : 0);
