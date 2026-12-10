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
import { setVerification, type VerifyCommand } from './verify-command.ts';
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
}

/**
 * Work out the new commit's files: every file the pull request adds or changes, as it is at the
 * commit read, except that each full photo a report lists without a `sha256` becomes its preview,
 * report.md records the hashes and, if given, the verification level. Each full photo is first
 * normalised as `npm run images:normalise` would (upright, at most 2000px, JPEG, every bit of
 * metadata, GPS included, removed): that is what's stored in R2 and hashed, so a contributor who
 * only used GitHub's website can't publish their location by mistake.
 * `problems` lists what stops it: a photo a report lists that isn't there, a full photo that isn't
 * a JPEG, or a photo left in the commit with metadata. Null if no photo needs
 * slimming (then `/verify` only sets the level, as before), unless `always` (a fork's pull
 * request, which is replaced whether or not it has photos to slim, since the App can't push to it).
 */
export async function planSlim(files: PrFile[], read: (path: string) => Promise<Uint8Array>, cmd?: VerifyCommand, opts: { always?: boolean } = {}): Promise<Planned | null> {
  const live = files.filter((f) => f.status !== 'removed');
  const inPr = new Set(live.map((f) => f.filename));
  const contents = new Map<string, Uint8Array>();
  const photos = new Map<string, { path: string; full: Uint8Array }>();
  const problems: string[] = [];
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
      if (!/\.jpe?g$/i.test(file)) {
        problems.push(`\`${path}\` is a full-size photo but not a .jpg: replace it with a JPEG, and its name in report.md`);
        continue;
      }
      const full = new Uint8Array(await normaliseImage(Buffer.from(raw)));
      const { sha256, preview } = await slimPhoto(full);
      photos.set(sha256, { path, full });
      contents.set(path, preview);
      text = setPhotoHash(text, file, sha256);
    }
    contents.set(reportPath, new TextEncoder().encode(text));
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
  return { contents, deletions, photos, problems };
}
