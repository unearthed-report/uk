/**
 * CI check "Pull request scope" (.github/workflows/ci.yml): fails if a pull request mixes evidence
 * data with code, or a website submission branch changes anything but data. See lib/pr-scope.ts.
 *
 *   SUBMIT_APP_BOT=<slug>[bot] node scripts/pr-scope.ts <head-ref> <author> < changed-files.txt
 */
import fs from 'node:fs';
import { prScope } from './lib/pr-scope.ts';

// Lines as git lists them: not trimmed, or a name ending in a space would pass.
const files = fs.readFileSync(0, 'utf8').split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean);
const scope = prScope(files, process.argv[2] ?? '', process.argv[3] ?? '', process.env.SUBMIT_APP_BOT ?? '');
const label = { data: 'evidence data only', code: 'site, API or tooling only', mixed: 'data and code', empty: 'no files' }[scope.kind];
const summary = [`### Pull request scope: ${label}`, '', ...scope.problems.map((p) => `- ❌ ${p}`)].join('\n');
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
if (scope.problems.length) {
  for (const p of scope.problems) console.log(`::error::${p}`);
  process.exit(1);
}
