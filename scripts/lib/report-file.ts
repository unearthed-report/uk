/**
 * Shared by `npm run add:photos` and `npm run update:report`: choose an existing report, and read
 * and write its report.md without losing the comments in its front matter.
 */
import fs from 'node:fs';
import path from 'node:path';
import { select } from '@inquirer/prompts';
import { parseDocument, type Document } from 'yaml';
import type { loadRawData } from '../../src/lib/fs-data.ts';

type RawData = ReturnType<typeof loadRawData>['data'];

export interface ReportLocation {
  id: string;
  dir: string;
  file: string;
}

/**
 * The report named by `target` (a report ID, its folder or its report.md), or one chosen from a
 * list when `target` is blank. Exits with a message when there's no such report.
 */
export async function pickReport(raw: RawData, dataDir: string, target: string | undefined): Promise<ReportLocation> {
  const reportDirs = raw.reports.map((r) => ({ id: r.id, dir: path.join(dataDir, 'reports', r.id.slice(0, 4), r.id) })).filter((r) => fs.existsSync(r.dir));
  target = target?.trim();
  if (!target) {
    if (!reportDirs.length) {
      console.error('There are no reports yet. Start one with npm run new:report.');
      process.exit(1);
    }
    target = await select({
      message: 'Which report?',
      choices: [...reportDirs]
        .sort((a, b) => b.id.localeCompare(a.id))
        .map((r) => {
          const d = raw.reports.find((x) => x.id === r.id)!.data as { listing?: string; photos?: unknown[] };
          return { name: `${r.id}  ${d.listing ?? ''}  (${d.photos?.length ?? 0} photo(s))`, value: r.id };
        }),
    });
  }
  const match = reportDirs.find((r) => r.id === target || path.resolve(target!) === r.dir || path.resolve(target!) === path.join(r.dir, 'report.md'));
  if (!match) {
    console.error(`No report "${target}". Use a report ID like 2026-12-07-ab12, or run without arguments to choose.`);
    process.exit(1);
  }
  return { ...match, file: path.join(match.dir, 'report.md') };
}

/** report.md's front matter as a YAML document (comments kept), and the body after it. */
export function readReport(file: string): { doc: Document; body: string } {
  const text = fs.readFileSync(file, 'utf8');
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!fm) {
    console.error(`${file} doesn't start with front matter between --- lines.`);
    process.exit(1);
  }
  return { doc: parseDocument(fm[1]!), body: fm[2]! };
}

/** Write report.md back. `edit` can change the front matter's text, e.g. to drop a help comment. */
export function writeReport(file: string, doc: Document, body: string, edit: (front: string) => string = (f) => f): void {
  const front = edit(doc.toString({ lineWidth: 100, flowCollectionPadding: false }));
  fs.writeFileSync(file, `---\n${front}---\n${body.startsWith('\n') ? '' : '\n'}${body}`);
}
