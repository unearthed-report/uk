/**
 * npm run add:photos [-- <report id or folder>]
 *
 * Adds photos from inbox/ (or another folder) to an existing report: captions them, links them to
 * the report's problems, copies them in shrunk and stripped of location data, and updates report.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { confirm } from '@inquirer/prompts';
import { isMap, isSeq, type YAMLMap, type YAMLSeq } from 'yaml';
import { loadRawData, resolveDataDir } from '../src/lib/fs-data.ts';
import { askForPhotos, importPhotos } from './lib/photo-prompts.ts';
import { pickReport, readReport, writeReport } from './lib/report-file.ts';
import { validateData } from './lib/validate-data.ts';

const dataDir = resolveDataDir();
const { data: raw } = loadRawData(dataDir);
const hazardTitle = (id: string) => (raw.hazards.find((h) => h.id === id)?.data as { title?: string } | undefined)?.title ?? id;

// 1. Which report ----------------------------------------------------------------------------------
const match = await pickReport(raw, dataDir, process.argv[2]);
const reportFile = match.file;

// 2. Read report.md, keeping comments --------------------------------------------------------------
const { doc, body } = readReport(reportFile);
const photosNode = doc.get('photos') as YAMLSeq | undefined;
// Problems found, and checks that found nothing wrong ("no problems found" reports have only these).
const checkMaps = (['findings', 'passed'] as const).flatMap((key) => {
  const node = doc.get(key);
  return isSeq(node) ? (node.items.filter(isMap) as YAMLMap[]) : [];
});
if (!checkMaps.length) {
  console.error('This report has no findings or passed checks yet; add them under findings: (or passed:) first.');
  process.exit(1);
}
const findings = checkMaps.map((m) => ({ hazard: String(m.get('hazard')), title: hazardTitle(String(m.get('hazard'))) }));
const existing = isSeq(photosNode) ? photosNode.items.filter(isMap).map((m) => String((m as YAMLMap).get('file'))) : [];
const onDisk = fs.existsSync(path.join(match.dir, 'photos')) ? fs.readdirSync(path.join(match.dir, 'photos')) : [];
console.log(`\n  ${match.id}: ${existing.length} photo(s) so far, ${findings.length} check(s): ${findings.map((f) => f.title).join(', ')}`);

// 3. Ask, update and copy ---------------------------------------------------------------------------
const picked = await askForPhotos(findings, existing.length, new Set([...existing, ...onDisk]));
if (!picked.length) {
  console.log('No photos added.');
  process.exit(0);
}
for (const p of picked) {
  const entry = doc.createNode({ file: p.file, caption: p.caption, kind: p.kind });
  if (isSeq(photosNode)) {
    photosNode.flow = false; // `photos: []` → a block list
    photosNode.items.push(entry);
  } else doc.set('photos', doc.createNode([entry]));
}
for (const m of checkMaps) {
  const add = picked.filter((p) => p.shows.includes(String(m.get('hazard')))).map((p) => p.file);
  if (!add.length) continue;
  const list = m.get('photos');
  if (isSeq(list)) {
    list.flow = true; // keep `photos: [a.jpg, b.jpg]` on one line
    for (const f of add) list.items.push(doc.createNode(f));
  }
  else m.set('photos', doc.createNode(add));
}
await importPhotos(picked, path.join(match.dir, 'photos'), (n) =>
  confirm({ message: `Delete the ${n} original(s) from inbox/? (They may contain your location.)`, default: true }),
);
// The "how to add photos by hand" help comment is no longer needed.
writeReport(reportFile, doc, body, (front) => front.replace(/^# Photos: copy them[\s\S]*?^# Then add the file names to each finding's photos: list\.\n/m, ''));
console.log(`  ~ ${path.relative(process.cwd(), reportFile)}: ${picked.length} photo(s) added`);

// 4. Check -----------------------------------------------------------------------------------------
const result = await validateData(dataDir, { checkPhotos: true });
const ours = result.issues.filter((i) => i.file.includes(match.id) && i.level !== 'notice');
if (ours.length) {
  console.log('\nThe checker found:');
  for (const i of ours) console.log(`  ${i.level === 'error' ? '✖' : '▲'} ${i.message}`);
} else console.log('\n✔ The report passes the checks.');
