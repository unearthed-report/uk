import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { PREVIEW, sha256Hex } from '../../scripts/lib/photo-store.ts';
import { planSlim } from '../../scripts/lib/verify-slim.ts';
import {
  approvedCommit,
  checkPlan,
  oddNames,
  showPath,
  staleWith,
  isUnderData,
  outsideData,
  planProblems,
  replacementBody,
  replacementBranch,
  verifiedMarker,
  type PrFile,
  type Review,
  type SlimPlan,
} from '../../scripts/lib/verify-plan.ts';

const DIR = 'data/reports/2026/2026-12-01-abcd';
const jpeg = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#777' } }).jpeg().toBuffer();
/** A photo as a phone saves it: with EXIF, GPS included. */
const phoneJpeg = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#777' } })
    .jpeg()
    .withExif({ IFD0: { Make: 'PhoneCo' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1' } })
    .toBuffer();
const report = (photos: string) => `---
listing: amazon-uk/B0TEST
verification: pending
photos:
${photos}findings: []
---

What I found.
`;

async function pr(extra: Record<string, Uint8Array> = {}) {
  const full = await jpeg(2000, 1500);
  const small = await jpeg(480, 360);
  const files: Record<string, Uint8Array> = {
    [`${DIR}/report.md`]: new TextEncoder().encode(
      report('  - file: 01-plug.jpg\n    caption: The plug.\n  - file: 02-label.jpg\n    caption: The label.\n  - file: 03-old.jpg\n    caption: Already on main.\n'),
    ),
    [`${DIR}/photos/01-plug.jpg`]: full,
    [`${DIR}/photos/02-label.jpg`]: small,
    'data/listings/amazon-uk/B0TEST.yaml': new TextEncoder().encode('title: Lamp\n'),
    ...extra,
  };
  const list: PrFile[] = Object.keys(files).map((filename) => ({ filename, status: 'added' }));
  // 03-old.jpg is already in the repository, so readable at the commit but not in the pull request.
  const old = new Uint8Array(await jpeg(480, 360));
  const read = async (p: string) => {
    if (p === `${DIR}/photos/03-old.jpg`) return old;
    if (!files[p]) throw new Error(`read outside the pull request: ${p}`);
    return files[p]!;
  };
  return { files, list, read, full };
}

describe('planSlim', () => {
  it('replaces each full photo the pull request adds with its preview, and records the hash and level', async () => {
    const { list, read } = await pr();
    const plan = (await planSlim(list, read, { level: 'reviewed' }))!;
    expect(plan.problems).toEqual([]);
    const sha = [...plan.photos.keys()][0]!;
    // The hash is of what's stored: the normalised photo.
    expect(sha256Hex(plan.photos.get(sha)!.full)).toBe(sha);
    expect(plan.photos.get(sha)!.path).toBe(`${DIR}/photos/01-plug.jpg`);
    expect((await sharp(plan.contents.get(`${DIR}/photos/01-plug.jpg`)!).metadata()).width).toBe(PREVIEW.maxEdge);
    const text = new TextDecoder().decode(plan.contents.get(`${DIR}/report.md`)!);
    expect(text).toMatch(new RegExp(`file: 01-plug\\.jpg\\n\\s+caption: The plug\\.\\n\\s+sha256: ${sha}`));
    expect(text).toContain('verification: reviewed');
    expect(text.match(/sha256/g)).toHaveLength(1); // the small one and the one not in the pull request are left alone
    // Every file the pull request adds is in the commit, other files as they were.
    expect([...plan.contents.keys()].sort()).toEqual(list.map((f) => f.filename).sort());
    expect(new TextDecoder().decode(plan.contents.get('data/listings/amazon-uk/B0TEST.yaml')!)).toBe('title: Lamp\n');
  });

  it('is null when there is nothing to slim, so /verify only sets the level', async () => {
    const { list, read } = await pr();
    expect(await planSlim(list.filter((f) => !f.filename.endsWith('01-plug.jpg')), read, { level: 'reviewed' })).toBeNull();
  });

  it('stores the full photo normalised: upright, at most 2000px, JPEG, with no metadata', async () => {
    const { list, read } = await pr({ [`${DIR}/photos/01-plug.jpg`]: await phoneJpeg(3000, 2000) });
    const plan = (await planSlim(list, read, { level: 'reviewed' }))!;
    const { full } = [...plan.photos.values()][0]!;
    const meta = await sharp(full).metadata();
    expect(meta.format).toBe('jpeg');
    expect(Math.max(meta.width!, meta.height!)).toBe(2000);
    expect(meta.exif ?? meta.xmp ?? meta.iptc).toBeUndefined();
    expect(plan.problems).toEqual([]);
  });

  it('lists what stops it: a missing photo, a full-size photo that isn’t a JPEG, metadata left in a small photo', async () => {
    const png = await sharp({ create: { width: 2000, height: 1500, channels: 3, background: '#777' } }).png().toBuffer();
    const files: Record<string, Uint8Array> = {
      [`${DIR}/report.md`]: new TextEncoder().encode(
        report('  - file: 01-plug.jpg\n    caption: Missing.\n  - file: 02-big.png\n    caption: A PNG.\n  - file: 03-small.jpg\n    caption: Small, with EXIF.\n  - file: 04-main.jpg\n    caption: On main.\n'),
      ),
      [`${DIR}/photos/02-big.png`]: png,
      [`${DIR}/photos/03-small.jpg`]: await phoneJpeg(400, 300),
    };
    const onMain = `${DIR}/photos/04-main.jpg`;
    const list: PrFile[] = Object.keys(files).map((filename) => ({ filename, status: 'added' }));
    const read = async (p: string) => {
      if (files[p]) return files[p]!;
      if (p === onMain) return new Uint8Array(await jpeg(400, 300));
      throw new Error('GET: 404 Not Found');
    };
    const plan = (await planSlim(list, read, { level: 'reviewed' }, { always: true }))!;
    expect(plan.problems).toEqual([
      `\`${DIR}/report.md\` lists \`01-plug.jpg\`, but there's no \`${DIR}/photos/01-plug.jpg\``,
      `\`${DIR}/photos/02-big.png\` is a full-size photo but not a .jpg: replace it with a JPEG, and its name in report.md`,
      `\`${DIR}/photos/03-small.jpg\` has metadata (EXIF, XMP or IPTC, which can include where it was taken)`,
    ]);
    // Problems are reported even with nothing to slim, on a branch in this repository too.
    expect((await planSlim(list, read, { level: 'reviewed' }))?.problems).toHaveLength(3);
  });

  it('still plans a fork’s replacement with nothing to slim, with the level set', async () => {
    const { list, read } = await pr();
    const plan = (await planSlim(list.filter((f) => !f.filename.endsWith('01-plug.jpg')), read, { level: 'corroborated', note: 'Two buyers.' }, { always: true }))!;
    expect(plan.photos.size).toBe(0);
    const text = new TextDecoder().decode(plan.contents.get(`${DIR}/report.md`)!);
    expect(text).toContain('verification: corroborated');
    expect(text).toContain('verification_note: "Two buyers."');
  });

  it('keeps the level as it is when none is given, and carries removals and renames', async () => {
    const { list, read } = await pr();
    const files: PrFile[] = [
      ...list,
      { filename: 'data/listings/old.yaml', status: 'removed' },
      { filename: `${DIR}/photos/02-label.jpg`, status: 'renamed', previous_filename: `${DIR}/photos/label.jpg` },
    ];
    const plan = (await planSlim(files, read))!;
    expect(new TextDecoder().decode(plan.contents.get(`${DIR}/report.md`)!)).toContain('verification: pending');
    expect(plan.deletions.sort()).toEqual(['data/listings/old.yaml', `${DIR}/photos/label.jpg`]);
  });

  it('refuses a file that isn’t an image', async () => {
    const { list, read } = await pr({ [`${DIR}/photos/01-plug.jpg`]: new TextEncoder().encode('not a jpeg') });
    await expect(planSlim(list, read)).rejects.toThrow();
  });
});

describe('the commit job’s checks', () => {
  const files: PrFile[] = [
    { filename: `${DIR}/report.md`, status: 'modified' },
    { filename: `${DIR}/photos/01-plug.jpg`, status: 'added' },
    { filename: 'data/listings/gone.yaml', status: 'removed' },
  ];
  const good = {
    additions: [
      { path: `${DIR}/report.md`, file: '0' },
      { path: `${DIR}/photos/01-plug.jpg`, file: '1' },
    ],
    deletions: ['data/listings/gone.yaml'],
    photos: [{ sha256: 'a'.repeat(64), path: `${DIR}/photos/01-plug.jpg`, file: `${'a'.repeat(64)}.jpg` }],
  };

  it('accept a plan that matches the pull request', () => {
    expect(checkPlan(good, files)).toEqual([]);
  });

  it('refuse a path outside data/, or one the pull request doesn’t touch', () => {
    expect(checkPlan({ ...good, additions: [...good.additions, { path: '.github/workflows/x.yml', file: '2' }] }, files)).toEqual(['.github/workflows/x.yml is outside data/']);
    expect(checkPlan({ ...good, additions: [...good.additions, { path: 'data/hazards.yaml', file: '2' }] }, files)).toEqual([
      "data/hazards.yaml isn't a file the pull request adds or changes",
    ]);
    expect(checkPlan({ ...good, deletions: [...good.deletions, 'data/hazards.yaml'] }, files)).toEqual(["data/hazards.yaml isn't a file the pull request removes"]);
  });

  it('refuse a plan that leaves out a change, or stores a photo for no file', () => {
    expect(checkPlan({ ...good, additions: good.additions.slice(0, 1) }, files)).toEqual([
      `the photo for ${DIR}/photos/01-plug.jpg isn't one of the pull request's files`,
      `${DIR}/photos/01-plug.jpg is missing from the plan`,
    ]);
    expect(checkPlan({ ...good, deletions: [] }, files)).toEqual(['data/listings/gone.yaml should be deleted']);
  });

  it('only count real paths under data/ as data', () => {
    expect(isUnderData('data/reports/x/report.md')).toBe(true);
    for (const p of ['data/../.github/x.yml', 'data/a/./b', 'data/a/..', 'datax/a', '/data/a', 'data/a\\b']) expect(isUnderData(p), p).toBe(false);
    expect(outsideData([{ filename: 'data/a', status: 'renamed', previous_filename: 'src/a' }])).toEqual(['src/a']);
  });

  it('find files main changed that the pull request changes too, file by file', async () => {
    // Blob SHAs at the merge base and at main; null where a file doesn't exist.
    const blobs: Record<string, Record<string, string | null>> = {
      base: { [`${DIR}/report.md`]: 'r1', [`${DIR}/photos/01-plug.jpg`]: null, 'data/listings/gone.yaml': 'g1' },
      main: { [`${DIR}/report.md`]: 'r1', [`${DIR}/photos/01-plug.jpg`]: null, 'data/listings/gone.yaml': 'g2' },
    };
    const blobAt = async (ref: string, p: string) => blobs[ref]![p] ?? null;
    expect(await staleWith(files, blobAt, 'base', 'main')).toEqual(['data/listings/gone.yaml']);
    blobs.main!['data/listings/gone.yaml'] = 'g1';
    expect(await staleWith(files, blobAt, 'base', 'main')).toEqual([]);
    // Added on main since (a file the pull request adds too) counts.
    blobs.main![`${DIR}/photos/01-plug.jpg`] = 'p1';
    expect(await staleWith(files, blobAt, 'base', 'main')).toEqual([`${DIR}/photos/01-plug.jpg`]);
  });

  it('check the plan’s own shape: this pull request, a commit SHA, file names inside the plan', () => {
    const plan: SlimPlan = { pr: 5, sha: 'b'.repeat(40), headRef: 'feature/x', mode: 'branch', headRepo: 'o/r', level: 'reviewed', by: 'r', ...good };
    expect(planProblems(plan, 5)).toEqual([]);
    expect(planProblems({ ...plan, mode: 'other' as never }, 5)).toEqual(['the plan has no mode']);
    expect(planProblems(plan, 6)).toEqual(['the plan is for another pull request']);
    expect(planProblems({ ...plan, additions: [{ path: 'data/a', file: '../../etc/passwd' }] }, 5)).toEqual(['bad file name in the plan: ../../etc/passwd']);
    expect(planProblems({ ...plan, photos: [{ sha256: 'a'.repeat(64), path: 'data/a', file: '../x.jpg' }] }, 5)).toEqual(['bad photo in the plan: ../x.jpg']);
  });

  it('mark the reply with the commit verified', () => {
    expect(verifiedMarker(12, 'c'.repeat(40), 'octo')).toBe(`<!-- unearthed:verified pr=12 sha=${'c'.repeat(40)} by=octo -->`);
  });
});

describe('a fork’s replacement', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const review = (login: string, state: string, commit = A): Review => ({ user: { login }, state, commit_id: commit });

  it('is made only from the commit the commenter’s latest review approved', () => {
    expect(approvedCommit([review('Rev', 'APPROVED')], 'rev')).toBe(A);
    // Someone else's approval doesn't count, nor does a comment.
    expect(approvedCommit([review('other', 'APPROVED'), review('rev', 'COMMENTED')], 'rev')).toBeNull();
    // A later approval of a newer commit wins; comments after it don't matter.
    expect(approvedCommit([review('rev', 'APPROVED'), review('rev', 'APPROVED', B), review('rev', 'COMMENTED', B)], 'rev')).toBe(B);
    // Changes requested, or the approval dismissed, after it: no approval.
    expect(approvedCommit([review('rev', 'APPROVED'), review('rev', 'CHANGES_REQUESTED', B)], 'rev')).toBeNull();
    expect(approvedCommit([review('rev', 'DISMISSED')], 'rev')).toBeNull();
    expect(approvedCommit([{ user: null, state: 'APPROVED', commit_id: A }], 'rev')).toBeNull();
  });

  it('goes on verified/<N>, says what it replaces, and carries the marker', () => {
    expect(replacementBranch(41)).toBe('verified/41');
    const body = replacementBody({ pr: 41, contributor: 'buyer', sha: A, by: 'rev', photos: 2, level: 'reviewed' });
    expect(body).toMatch(/^Replaces #41 by @buyer, with 2 full photo\(s\) replaced by previews/);
    expect(body).toContain("check the diff is #41's");
    expect(body.endsWith(verifiedMarker(41, A, 'rev'))).toBe(true);
    expect(replacementBody({ pr: 41, contributor: 'buyer', sha: A, by: 'rev', photos: 0, level: 'reviewed' })).toMatch(/^Replaces #41 by @buyer, with `verification: reviewed` set/);
  });
});

describe('file names', () => {
  it('refuses hidden and unusual characters, which every file in data/ goes without', () => {
    const files: PrFile[] = [
      { filename: `${DIR}/report.md\u200e`, status: 'added' },
      { filename: `${DIR}/photos/my photo.jpg`, status: 'added' },
      { filename: `${DIR}/photos/01-plug.jpg`, status: 'added' },
      { filename: 'data/listings/amazon-uk/B0TEST.yaml', status: 'renamed', previous_filename: 'data/listings/amazon-uk/b0 test.yaml' },
    ];
    expect(oddNames(files)).toEqual([`${DIR}/report.md\u200e`, `${DIR}/photos/my photo.jpg`, 'data/listings/amazon-uk/b0 test.yaml']);
    expect(showPath(`${DIR}/report.md\u200e`)).toBe(`${DIR}/report.md\\u{200e}`);
  });
});
