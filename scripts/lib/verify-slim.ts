/**
 * `/verify` slimming a hand-made pull request before it merges (phase 3 of docs/submission-store.md,
 * PR 6): its full photos go to R2 and the pull request becomes one GitHub-signed commit on top of
 * `main` with previews in their place, so full photos never reach `main`'s history.
 *
 * This file works out the new commit's files (it needs sharp). The plan's shape and the commit job's
 * checks are in verify-plan.ts, which has no dependencies. Three jobs in .github/workflows/slim.yml:
 *   prepare (no secrets): reads everything at one commit SHA, checks the images, makes previews
 *                         and hashes, and writes a plan with the bytes (scripts/verify-slim.ts);
 *   upload  (R2 only):    stores the full photos, checking each against its hash (same script);
 *   commit  (App only):   checks the plan against the pull request again, makes the commit and
 *                         moves the branch to it (scripts/verify-commit.ts, no npm packages).
 * Nothing from the pull request is ever run.
 */
import sharp from 'sharp';
import { normaliseImage } from './images.ts';
import { setPhotoHash } from './photo-store.ts';
import { isFullSize, photosToSlim, slimPhoto } from './slim-photos.ts';
import { parse as parseYaml } from 'yaml';
import { setFrontMatter, setVerification, type VerifyCommand } from './verify-command.ts';
import type { PrFile } from './verify-plan.ts';

const REPORT = /^data\/reports\/\d{4}\/[^/]+\/report\.md$/;

export interface Planned {
  /** report.md and photo paths to their new bytes. */
  contents: Map<string, Uint8Array>;
  deletions: string[];
  /** Full photos by hash, with the photo path each replaces. */
  photos: Map<string, { path: string; full: Uint8Array }>;
  /** Why it can't be verified as it is (for the reviewer to pass on); empty if it can. */
  problems: string[];
  /** Full-size photos that weren't JPEGs, now `.jpg`: `from` is the pull request's path, `to` the commit's. */
  renames: Move[];
}

/**
 * Work out the new commit's files: every file the pull request adds or changes, as it is at the
 * commit read, except that each full photo a report lists without a `sha256` becomes its preview,
 * report.md records the hashes and, if given, the verification level. Each full photo is first
 * normalised as `npm run images:normalise` would (upright, at most 2000px, JPEG, every bit of
 * metadata, GPS included, removed): that is what's stored in R2 and hashed, so a contributor who
 * only used GitHub's website can't publish their location by mistake.
 * A full-size photo that isn't a JPEG (a PNG screenshot) becomes `<name>.jpg`, with every reference
 * to it in the report (and a product's hero_photo in the pull request) renamed; see `renames`.
 * `problems` lists what stops it: a photo a report lists that isn't there, a photo the pull request
 * adds that its report doesn't list, a renamed photo whose new name is taken, or a photo left in
 * the commit with metadata. Null if no photo needs
 * slimming (then `/verify` only sets the level, as before), unless `always` (a fork's pull
 * request, which is replaced whether or not it has photos to slim, since the App can't push to it).
 */
export async function planSlim(files: PrFile[], read: (path: string) => Promise<Uint8Array>, cmd?: VerifyCommand, opts: { always?: boolean } = {}): Promise<Planned | null> {
  const live = files.filter((f) => f.status !== 'removed');
  const inPr = new Set(live.map((f) => f.filename));
  const contents = new Map<string, Uint8Array>();
  const photos = new Map<string, { path: string; full: Uint8Array }>();
  const problems: string[] = [];
  const renames: Move[] = [];
  for (const f of live) contents.set(f.filename, await read(f.filename));

  for (const reportPath of [...inPr].filter((p) => REPORT.test(p))) {
    let text = new TextDecoder().decode(contents.get(reportPath)!);
    const dir = reportPath.slice(0, -'report.md'.length);
    for (const file of photosToSlim(text)) {
      const path = `${dir}photos/${file}`;
      // Only photos this pull request adds or changes; anything else is already on main.
      const raw = contents.get(path);
      if (!raw) {
        // Not in the pull request: fine if it's already in the repository at this commit.
        if (!(await read(path).then(() => true, () => false))) problems.push(`\`${reportPath}\` lists \`${file}\`, but there's no \`${path}\``);
        continue;
      }
      if (!(await isFullSize(raw))) continue;
      // Stored and previewed as JPEG, so a PNG (a phone screenshot, say) becomes <name>.jpg, and the
      // report's references follow.
      let name = file;
      let target = path;
      if (!/\.jpe?g$/i.test(file)) {
        name = file.replace(/\.[^.]*$/, '') + '.jpg';
        target = `${dir}photos/${name}`;
        if (contents.has(target) || inPr.has(target) || (await read(target).then(() => true, () => false))) {
          problems.push(`\`${path}\` is a full-size photo, so it's stored as a JPEG, but there's already a \`${target}\`: rename one of them`);
          continue;
        }
      }
      const full = new Uint8Array(await normaliseImage(Buffer.from(raw)));
      const { sha256, preview } = await slimPhoto(full);
      photos.set(sha256, { path: target, full });
      if (target !== path) {
        contents.delete(path);
        renames.push({ from: path, to: target });
        text = renameInFront(text, file, name);
      }
      contents.set(target, preview);
      text = setPhotoHash(text, name, sha256);
    }
    contents.set(reportPath, new TextEncoder().encode(text));
  }
  // A product's hero_photo in the pull request that names a renamed photo of the report.
  for (const { from, to } of renames) {
    const reportId = from.split('/')[3]!;
    const re = new RegExp(`(?<![\\w.-])${escapeRe(from.split('/').pop()!)}(?![\\w.-])`, 'g');
    for (const [p, bytes] of contents) {
      if (!/^data\/products\/[^/]+\.ya?ml$/.test(p)) continue;
      const t = new TextDecoder().decode(bytes);
      if (t.includes(reportId) && re.test(t)) contents.set(p, new TextEncoder().encode(t.replace(re, to.split('/').pop()!)));
      re.lastIndex = 0;
    }
  }
  // Every photo the pull request adds must be one its report lists: an unlisted one wouldn't be
  // shown, or slimmed, and nobody would be asked to check it.
  const listedBy = new Map<string, Set<string>>();
  const renamedTo = new Map(renames.map((r) => [r.from, r.to]));
  for (const f of live) {
    // A renamed photo is listed by its new name.
    const m = /^(data\/reports\/\d{4}\/[^/]+\/)photos\/([^/]+)$/.exec(renamedTo.get(f.filename) ?? f.filename);
    if (!m) continue;
    const [, dir, file] = m as unknown as [string, string, string];
    let listed = listedBy.get(dir);
    if (!listed) {
      const reportPath = `${dir}report.md`;
      const bytes = contents.get(reportPath) ?? (await read(reportPath).catch(() => undefined));
      const photos = bytes ? front(new TextDecoder().decode(bytes))?.photos : undefined;
      listed = new Set(Array.isArray(photos) ? photos.flatMap((p: { file?: unknown }) => (typeof p?.file === 'string' ? [p.file] : [])) : []);
      listedBy.set(dir, listed);
    }
    if (!listed.has(file)) problems.push(`\`${f.filename}\` isn't one of the photos \`${dir}report.md\` lists: list it there, or remove it`);
  }

  // Previews are made without metadata; anything else the commit would carry must have none either.
  for (const [p, bytes] of contents) {
    if (!/\.(jpe?g|png)$/i.test(p) || [...photos.values()].some((x) => x.path === p)) continue;
    const meta = await sharp(bytes).metadata().catch(() => null);
    if (meta && (meta.exif || meta.xmp || meta.iptc)) problems.push(`\`${p}\` has metadata (EXIF, XMP or IPTC, which can include where it was taken)`);
  }
  if (!photos.size && !opts.always && !problems.length) return null;

  if (cmd) {
    for (const p of [...inPr].filter((x) => REPORT.test(x))) contents.set(p, new TextEncoder().encode(setVerification(new TextDecoder().decode(contents.get(p)!), cmd)));
  }
  const deletions = [
    ...files.filter((f) => f.status === 'removed').map((f) => f.filename),
    ...files.filter((f) => f.status === 'renamed' && f.previous_filename && !inPr.has(f.previous_filename)).map((f) => f.previous_filename!),
  ];
  return { contents, deletions, photos, problems, renames };
}

/** A report folder moved to the name `/verify` gave it. */
export interface Move {
  from: string;
  to: string;
}

const front = (text: string) => {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  try {
    return (m ? parseYaml(m[1]!) : null) as Record<string, unknown> | null;
  } catch {
    return null;
  }
};
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Rename a photo file name everywhere the front matter uses it (photos, findings, passed, actions). */
function renameInFront(text: string, from: string, to: string): string {
  const m = text.match(/^(---\r?\n)([\s\S]*?)(\r?\n---[\s\S]*)$/);
  if (!m) return text;
  const re = new RegExp(`(?<![\\w.-])${escapeRe(from)}(?![\\w.-])`, 'g');
  return m[1]! + m[2]!.replace(re, to) + m[3]!;
}

/**
 * A fork's new reports get the names `/verify` gives them, so contributors needn't pick a unique
 * one: each folder whose report.md the pull request adds moves to `data/reports/<year>/<date>-<suffix>`,
 * `date` being the day the pull request was opened. In each, `submitted:` becomes that date and
 * `submitted_by:` the pull request's author (or stays `anonymous`), so nobody can backdate a report
 * or credit it to someone else. References to the old name in the pull request's other files
 * (a product's `hero_photo`) follow. Changes `planned` in place; returns the moves.
 */
export async function moveForkReports(
  planned: Planned,
  files: PrFile[],
  o: { date: string; login: string; suffix: () => string; taken: (dir: string) => Promise<boolean> },
): Promise<Move[]> {
  const moves: Move[] = [];
  const used = new Set<string>();
  for (const f of files) {
    if (f.status !== 'added' || !REPORT.test(f.filename)) continue;
    const from = f.filename.slice(0, -'/report.md'.length);
    let to = '';
    for (let tries = 0; !to; tries++) {
      if (tries === 20) throw new Error(`no free report name for ${from}`);
      const dir = `data/reports/${o.date.slice(0, 4)}/${o.date}-${o.suffix()}`;
      if (!used.has(dir) && !(await o.taken(dir))) to = dir;
    }
    used.add(to);
    moves.push({ from, to });
  }
  if (!moves.length) return moves;

  const moved = (p: string) => {
    const m = moves.find((x) => p.startsWith(`${x.from}/`));
    return m ? m.to + p.slice(m.from.length) : p;
  };
  const contents = new Map<string, Uint8Array>();
  for (const [p, bytes] of planned.contents) contents.set(moved(p), bytes);
  for (const [sha, photo] of planned.photos) planned.photos.set(sha, { ...photo, path: moved(photo.path) });
  // A renamed photo keeps its pull request path as `from`; its new path moves with the folder.
  for (const r of planned.renames) r.to = moved(r.to);

  const text = (b: Uint8Array) => new TextDecoder().decode(b);
  for (const { from, to } of moves) {
    const path = `${to}/report.md`;
    let report = text(contents.get(path)!);
    const by = front(report)?.submitted_by;
    const anonymous = by === undefined || by === null || String(by).trim().toLowerCase() === 'anonymous';
    report = setFrontMatter(report, 'submitted', o.date, 'price_gbp');
    report = setFrontMatter(report, 'submitted_by', anonymous ? 'anonymous' : JSON.stringify(`@${o.login}`), 'submitted');
    contents.set(path, new TextEncoder().encode(report));
    // The old name, wherever else the pull request uses it (photos aside).
    const oldId = from.split('/').pop()!;
    const re = new RegExp(`(?<![\\w-])${escapeRe(oldId)}(?![\\w-])`, 'g');
    for (const [p, bytes] of contents) {
      if (p.startsWith(`${to}/photos/`) || !/\.(ya?ml|md)$/.test(p)) continue;
      const t = text(bytes);
      if (re.test(t)) contents.set(p, new TextEncoder().encode(t.replace(re, to.split('/').pop()!)));
      re.lastIndex = 0;
    }
  }
  planned.contents.clear();
  for (const [p, b] of contents) planned.contents.set(p, b);
  return moves;
}

/**
 * The replacement's title, as web submissions' are: the report's name and the product's (from its
 * listing, in the pull request or the repository), and who it's from.
 */
export async function replacementTitle(planned: Planned, moves: Move[], login: string, read: (path: string) => Promise<Uint8Array>): Promise<string | undefined> {
  if (!moves.length) return undefined;
  const ids = moves.map((m) => m.to.split('/').pop()!);
  const file = async (p: string) => planned.contents.get(p) ?? (await read(p).catch(() => undefined));
  const yaml = async (p: string) => {
    const b = await file(p);
    try {
      return b ? (parseYaml(new TextDecoder().decode(b)) as Record<string, unknown> | null) : null;
    } catch {
      return null;
    }
  };
  const report = planned.contents.get(`${moves[0]!.to}/report.md`);
  const listing = report ? front(new TextDecoder().decode(report))?.listing : undefined;
  let name = typeof listing === 'string' ? listing : '';
  if (typeof listing === 'string' && /^[a-z0-9-]+\/[A-Za-z0-9_-]+$/.test(listing)) {
    const product = (await yaml(`data/listings/${listing}.yaml`))?.product;
    const n = typeof product === 'string' && /^[a-z0-9-]+$/.test(product) ? (await yaml(`data/products/${product}.yaml`))?.name : undefined;
    if (typeof n === 'string' && n.trim()) name = n.trim();
  }
  const what = ids.length === 1 ? `Report ${ids[0]}` : `Reports ${ids.join(', ')}`;
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 120);
  return `${what}${clean ? `: ${clean}` : ''} (from @${login})`;
}

