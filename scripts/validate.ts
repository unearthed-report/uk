/**
 * npm run validate [-- --data <dir>] [--strict] [--offline] [--verified]
 *
 * Checks every data file: schema, IDs, references, photo privacy and size, and publishing rules.
 * Exits 1 on any error (or any warning with --strict).
 * --verified: also what may merge (CI's merge queue and `main`): every photo has a sha256 and is
 * preview-sized, and no report is pending. `/verify` does both.
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { resolveDataDir } from '../src/lib/fs-data.ts';
import { validateData, type Issue } from './lib/validate-data.ts';
import { fetchAllPhotos } from './fetch-photos.ts';

const { values } = parseArgs({
  options: {
    data: { type: 'string' },
    strict: { type: 'boolean', default: false },
    'no-photos': { type: 'boolean', default: false },
    offline: { type: 'boolean', default: false },
    verified: { type: 'boolean', default: false },
  },
});

const dataDir = values.data ? path.resolve(values.data) : resolveDataDir();
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const LABEL: Record<Issue['level'], string> = {
  error: paint(31, '✖ error  '),
  warning: paint(33, '▲ warning'),
  notice: paint(36, 'ℹ notice '),
};

if (!values['no-photos'] && !values.offline) await fetchAllPhotos(dataDir, true);
const result = await validateData(dataDir, { checkPhotos: !values['no-photos'], verified: values.verified });

let lastFile = '';
for (const i of result.issues) {
  if (i.file !== lastFile) {
    console.log(`\n${paint(1, i.file)}`);
    lastFile = i.file;
  }
  console.log(`  ${LABEL[i.level]}  ${i.message}`);
}

const count = (l: Issue['level']) => result.issues.filter((i) => i.level === l).length;
const p = result.parsed;
console.log(
  `\nChecked ${p.marketplaces.length} marketplaces, ${p.sellers.length} sellers, ${p.products.length} products, ` +
    `${p.listings.length} listings, ${p.reports.length} reports, ${p.hazards.length} hazards, ${p.regulations.length} regulations, ${p.responses.length} responses, ${p.corrections.length} corrections.`,
);
const summary = `${count('error')} error(s), ${count('warning')} warning(s), ${count('notice')} notice(s)`;
const failed = count('error') > 0 || (values.strict && count('warning') > 0);
console.log(failed ? paint(31, `✖ ${summary}`) : paint(32, `✔ ${summary}`));
process.exit(failed ? 1 : 0);
