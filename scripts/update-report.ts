/**
 * npm run update:report [-- <report id or folder>]
 *
 * Changes an existing report: someone you told (or their reply), a problem or check, which photos
 * show what, the purchase details, markings, a video, or the credit. Keeps report.md's comments,
 * writes nothing until you choose "Save", then runs the checks. New photos: npm run add:photos.
 */
import path from 'node:path';
import { checkbox, confirm, input, number, select } from '@inquirer/prompts';
import { isMap, isSeq, type Document, type YAMLMap, type YAMLSeq } from 'yaml';
import { loadRawData, resolveDataDir } from '../src/lib/fs-data.ts';
import { ACTION_OUTCOMES, ACTION_TARGETS, MARKINGS, MIN_PASSED_CHECKS } from '../src/lib/schema.ts';
import { todayIso } from '../src/lib/metrics.ts';
import { youTubeId } from '../src/lib/youtube.ts';
import { pickReport, readReport, writeReport } from './lib/report-file.ts';
import { validateData } from './lib/validate-data.ts';

const dataDir = resolveDataDir();
const { data: raw } = loadRawData(dataDir);
type Hazard = { title?: string; summary?: string; check?: { title: string; how: string } };
const hazardData = (id: string) => raw.hazards.find((h) => h.id === id)?.data as Hazard | undefined;
const hazardTitle = (id: string) => hazardData(id)?.title ?? id;
const today = todayIso();
const isDate = (v: string) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v) || 'Use YYYY-MM-DD, or leave blank';
const isRequiredDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) || 'Use YYYY-MM-DD';

const report = await pickReport(raw, dataDir, process.argv[2]);
const { doc, body } = readReport(report.file);
const rel = path.relative(process.cwd(), report.file);

// Helpers over the front matter -------------------------------------------------------------------
const seq = (d: Document, key: string): YAMLSeq => {
  const node = d.get(key);
  if (isSeq(node)) {
    node.flow = false; // `actions: []` → a block list once it has entries
    return node;
  }
  const fresh = d.createNode([]) as YAMLSeq;
  d.set(key, fresh);
  return fresh;
};
const maps = (key: string): YAMLMap[] => {
  const node = doc.get(key);
  return isSeq(node) ? (node.items.filter(isMap) as YAMLMap[]) : [];
};
const str = (m: YAMLMap, key: string) => {
  const v = m.get(key);
  return v === undefined || v === null ? '' : String(v);
};
const top = (key: string) => {
  const v = doc.get(key);
  return v === undefined || v === null ? '' : String(v);
};
const photoFiles = () => maps('photos').map((m) => ({ file: str(m, 'file'), caption: str(m, 'caption'), kind: str(m, 'kind') }));
const setOrDelete = (m: YAMLMap | Document, key: string, value: unknown) => (value === undefined || value === '' ? m.delete(key) : m.set(key, value));
const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const verification = top('verification') || 'pending';
console.log(`\n  ${report.id}: ${doc.get('listing')}, ${maps('findings').length} problem(s), ${maps('passed').length} passed check(s), ${photoFiles().length} photo(s), ${maps('actions').length} action(s)`);
if (verification !== 'pending') console.log(`  It's already published (${verification}). A maintainer will check your changes again before they go live.`);
console.log('  Nothing is written until you choose "Save".\n');

// What to change ------------------------------------------------------------------------------------
const changes: string[] = [];
let addPhotosAfter = false;

async function addAction() {
  const to = await select({ message: 'Who did you tell?', choices: ACTION_TARGETS.map((t) => ({ value: t })) });
  const organisation = await input({ message: 'Organisation (who exactly):', required: true });
  const date = await input({ message: 'When (YYYY-MM-DD):', default: today, validate: isRequiredDate });
  const channel = await input({ message: 'How (e.g. "online chat", "email"; blank to skip):' });
  const reference = await input({ message: 'Their case or reference number (blank if none):' });
  const outcome = await select({ message: 'What happened?', choices: ACTION_OUTCOMES.map((o) => ({ value: o })) });
  const quote = await input({ message: 'Their reply, word for word (blank if none):' });
  const screenshot = await pickScreenshot();
  seq(doc, 'actions').items.push(
    doc.createNode({
      date,
      to,
      organisation,
      ...(channel.trim() && { channel: channel.trim() }),
      ...(reference.trim() && { reference: reference.trim() }),
      outcome,
      ...(quote.trim() && { quote: quote.trim() }),
      ...(screenshot && { screenshot }),
    }),
  );
  changes.push(`added: told ${organisation} on ${date}`);
}

async function pickScreenshot(current?: string): Promise<string | undefined> {
  const shots = photoFiles().filter((p) => p.kind === 'correspondence' || p.kind === 'listing' || p.file === current);
  if (!shots.length) return current;
  const v = await select({
    message: 'A screenshot of their reply, from this report’s photos:',
    default: current ?? '__none',
    choices: [{ name: 'None', value: '__none' }, ...shots.map((p) => ({ name: `${p.file}  ${short(p.caption)}`, value: p.file }))],
  });
  return v === '__none' ? undefined : v;
}

async function editAction() {
  const actions = maps('actions');
  const i = await select({
    message: 'Which one?',
    choices: actions.map((a, n) => ({ name: `${str(a, 'date')}  ${str(a, 'organisation')}: ${str(a, 'outcome')}`, value: n })),
  });
  const a = actions[i]!;
  a.set('outcome', await select({ message: 'What happened (now)?', default: str(a, 'outcome') as (typeof ACTION_OUTCOMES)[number], choices: ACTION_OUTCOMES.map((o) => ({ value: o })) }));
  setOrDelete(a, 'reference', (await input({ message: 'Reference number (blank if none):', default: str(a, 'reference') || undefined })).trim());
  setOrDelete(a, 'quote', (await input({ message: 'Their reply, word for word (blank if none):', default: str(a, 'quote') || undefined })).trim());
  setOrDelete(a, 'screenshot', await pickScreenshot(str(a, 'screenshot') || undefined));
  setOrDelete(a, 'note', (await input({ message: 'A note of your own (blank if none):', default: str(a, 'note') || undefined })).trim());
  changes.push(`updated: ${str(a, 'organisation')} (${str(a, 'date')})`);
}

async function editCheck(key: 'findings' | 'passed') {
  const list = maps(key);
  const i = await select({
    message: key === 'findings' ? 'Which problem?' : 'Which check?',
    choices: list.map((m, n) => ({ name: `${hazardTitle(str(m, 'hazard'))}: ${short(str(m, 'description'))}`, value: n })),
  });
  const m = list[i]!;
  const description = await input({ message: 'What you saw or measured, in plain facts:', required: true, default: str(m, 'description') });
  m.set('description', description.trim());
  changes.push(`reworded: ${hazardTitle(str(m, 'hazard'))}`);
}

async function addFinding() {
  const taken = new Set([...maps('findings'), ...maps('passed')].map((m) => str(m, 'hazard')));
  const choices = raw.hazards.filter((h) => !taken.has(h.id)).map((h) => ({ name: `${hazardTitle(h.id)} — ${hazardData(h.id)?.summary ?? ''}`, value: h.id }));
  const hazard = await select({ message: 'What else is wrong?', choices, pageSize: 15 });
  const description = await input({ message: `${hazardTitle(hazard)}: what you saw or measured, in plain facts:`, required: true });
  const photos = await choosePhotos(`Which photos show it?`, []);
  const node = doc.createNode({ hazard, description: description.trim(), photos }) as YAMLMap;
  const p = node.get('photos', true);
  if (isSeq(p)) p.flow = true;
  seq(doc, 'findings').items.push(node);
  changes.push(`added problem: ${hazardTitle(hazard)}`);
  if (!photos.length) console.log('  It needs a photo that shows it: choose "Add photos" next, or link one later.');
}

async function addPassed() {
  const taken = new Set([...maps('findings'), ...maps('passed')].map((m) => str(m, 'hazard')));
  const choices = raw.hazards
    .filter((h) => !taken.has(h.id) && hazardData(h.id)?.check)
    .map((h) => ({ name: `${hazardData(h.id)!.check!.title} — ${hazardData(h.id)!.check!.how}`, value: h.id }));
  if (!choices.length) return console.log('  Every check that a photo can show is already on this report.');
  const hazard = await select({ message: 'Which check did you make?', choices, pageSize: 15 });
  const description = await input({ message: 'What you looked at and what you saw:', required: true });
  const photos = await choosePhotos('Which photos show it? (at least one)', []);
  const node = doc.createNode({ hazard, description: description.trim(), photos }) as YAMLMap;
  const p = node.get('photos', true);
  if (isSeq(p)) p.flow = true;
  seq(doc, 'passed').items.push(node);
  changes.push(`added check: ${hazardData(hazard)?.check?.title ?? hazard}`);
}

async function choosePhotos(message: string, current: string[]): Promise<string[]> {
  const all = photoFiles();
  if (!all.length) return current;
  return checkbox({ message, choices: all.map((p) => ({ name: `${p.file}  ${short(p.caption)}`, value: p.file, checked: current.includes(p.file) })), pageSize: 15 });
}

async function linkPhotos() {
  for (const key of ['findings', 'passed'] as const) {
    for (const m of maps(key)) {
      const node = m.get('photos', true);
      const current = isSeq(node) ? node.items.map((x) => String((x as { value?: unknown }).value ?? x)) : [];
      const next = await choosePhotos(`Photos that show "${hazardTitle(str(m, 'hazard'))}":`, current);
      if (next.join() === current.join()) continue;
      const fresh = doc.createNode(next) as YAMLSeq;
      fresh.flow = true;
      m.set('photos', fresh);
      changes.push(`photos for ${hazardTitle(str(m, 'hazard'))}: ${next.length}`);
    }
  }
}

async function editCaptions() {
  for (const m of maps('photos')) {
    const caption = await input({ message: `${str(m, 'file')}:`, required: true, default: str(m, 'caption') });
    if (caption.trim() !== str(m, 'caption')) {
      m.set('caption', caption.trim());
      changes.push(`caption: ${str(m, 'file')}`);
    }
  }
}

async function editPurchase() {
  const purchased = await input({ message: 'Order date (YYYY-MM-DD, blank if unsure):', default: top('purchased') || undefined, validate: isDate });
  const priceNow = doc.get('price_gbp');
  const price = await number({ message: 'Price paid in £ (blank if unsure):', required: false, min: 0, step: 'any', default: typeof priceNow === 'number' ? priceNow : undefined });
  setOrDelete(doc, 'purchased', purchased.trim());
  setOrDelete(doc, 'price_gbp', price);
  changes.push('purchase details');
}

async function editMarkings() {
  const node = doc.get('markings');
  const current = isSeq(node) ? node.items.map((x) => String((x as { value?: unknown }).value ?? x)) : [];
  const next = await checkbox({ message: 'Markings on the product or its label:', choices: MARKINGS.map((m) => ({ value: m, checked: current.includes(m) })) });
  const fresh = doc.createNode(next) as YAMLSeq;
  fresh.flow = true;
  doc.set('markings', fresh);
  changes.push(`markings: ${next.join(', ') || 'none chosen'}`);
}

async function editVideo() {
  const now = doc.get('video');
  const current = isMap(now) ? { url: str(now as YAMLMap, 'url'), caption: str(now as YAMLMap, 'caption') } : undefined;
  if (current && (await confirm({ message: `Remove the video (${current.url})?`, default: false }))) {
    doc.delete('video');
    changes.push('video removed');
    return;
  }
  const url = await input({
    message: 'YouTube link:',
    default: current?.url,
    validate: (v) => youTubeId(v.trim()) !== undefined || 'Paste a link to one YouTube video, e.g. https://youtu.be/…',
  });
  const caption = await input({ message: 'What does the video show?', required: true, default: current?.caption });
  doc.set('video', doc.createNode({ url: url.trim(), caption: caption.trim() }));
  changes.push('video');
}

async function editCredit() {
  const v = await input({ message: 'Credit you as (a name or handle, or "anonymous"):', default: top('submitted_by') || 'anonymous' });
  doc.set('submitted_by', v.trim() || 'anonymous');
  changes.push('credit');
}

for (;;) {
  const hasActions = maps('actions').length > 0;
  const hasFindings = maps('findings').length > 0;
  const hasPassed = maps('passed').length > 0;
  const hasPhotos = photoFiles().length > 0;
  const choice = await select({
    message: changes.length ? `What else? (${changes.length} change(s) so far)` : 'What do you want to change?',
    pageSize: 20,
    choices: [
      { name: 'Add someone you told (marketplace, seller, Trading Standards…)', value: 'add-action' },
      ...(hasActions ? [{ name: 'Update someone you told: their reply, the outcome', value: 'edit-action' }] : []),
      ...(hasPassed ? [] : [{ name: 'Add another problem you found', value: 'add-finding' }]),
      ...(hasFindings ? [{ name: 'Reword a problem', value: 'edit-finding' }] : []),
      ...(hasFindings ? [] : [{ name: 'Add another check you made', value: 'add-passed' }]),
      ...(hasPassed ? [{ name: 'Reword a check', value: 'edit-passed' }] : []),
      ...(hasPhotos ? [{ name: 'Choose which photos show each problem or check', value: 'link-photos' }] : []),
      ...(hasPhotos ? [{ name: 'Reword photo descriptions', value: 'captions' }] : []),
      { name: 'Order date and price', value: 'purchase' },
      { name: 'Markings (CE, UKCA…)', value: 'markings' },
      { name: doc.get('video') ? 'Change or remove the YouTube video' : 'Add a YouTube video', value: 'video' },
      { name: 'How you’re credited', value: 'credit' },
      { name: 'Save, then add new photos (npm run add:photos)', value: 'photos' },
      { name: changes.length ? 'Save and finish' : 'Finish (nothing changed)', value: 'save' },
      ...(changes.length ? [{ name: 'Quit without saving', value: 'quit' }] : []),
    ],
  });
  if (choice === 'quit') {
    if (await confirm({ message: `Throw away ${changes.length} change(s)?`, default: false })) process.exit(0);
    continue;
  }
  if (choice === 'save') break;
  if (choice === 'photos') {
    addPhotosAfter = true;
    break;
  }
  const run: Record<string, () => Promise<unknown>> = {
    'add-action': addAction,
    'edit-action': editAction,
    'add-finding': addFinding,
    'edit-finding': () => editCheck('findings'),
    'add-passed': addPassed,
    'edit-passed': () => editCheck('passed'),
    'link-photos': linkPhotos,
    captions: editCaptions,
    purchase: editPurchase,
    markings: editMarkings,
    video: editVideo,
    credit: editCredit,
  };
  await run[choice]!();
  console.log('');
}

// Save and check ------------------------------------------------------------------------------------
if (changes.length) {
  // The "who you told" help comment from new:report is no longer needed once there's an action.
  writeReport(report.file, doc, body, (front) => (maps('actions').length ? front.replace(/^# Who you told: add an entry[\s\S]*?^#\s+- \{ date:.*\n/m, '') : front));
  console.log(`\n  ~ ${rel}:\n${changes.map((c) => `      ${c}`).join('\n')}`);
}
if (addPhotosAfter) {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, [...process.execArgv, path.join(import.meta.dirname, 'add-photos.ts'), report.id], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
if (!changes.length) process.exit(0);

const result = await validateData(dataDir, { checkPhotos: true });
const ours = result.issues.filter((i) => i.file.includes(report.id) && i.level !== 'notice');
if (ours.length) {
  console.log('\nThe checker found:');
  for (const i of ours) console.log(`  ${i.level === 'error' ? '✖' : '▲'} ${i.message}`);
} else console.log('\n✔ The report passes the checks.');
if (maps('passed').length && !maps('findings').length && maps('passed').length < MIN_PASSED_CHECKS) {
  console.log(`  A "no problems found" report needs at least ${MIN_PASSED_CHECKS} checks.`);
}
console.log(`\nYour account (the text below the front matter) is in ${rel}; edit it there.\nNext: npm run dev to look at the page, then open a pull request.\n`);
