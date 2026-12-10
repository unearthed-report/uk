import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateData } from '../../scripts/lib/validate-data.ts';
import { fixtureWithOverlay, INVALID, SEED, VALID } from './helpers.ts';

describe('validator', () => {
  it('passes the seed data', async () => {
    const r = await validateData(SEED);
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([]);
  });

  it('passes the valid fixture with no warnings', async () => {
    const r = await validateData(VALID);
    expect(r.issues).toEqual([]);
  });

  const cases = fs.readdirSync(INVALID).filter((d) => fs.statSync(path.join(INVALID, d)).isDirectory());
  it('has invalid fixtures', () => expect(cases.length).toBeGreaterThanOrEqual(4));

  for (const name of cases) {
    it(`fails clearly on invalid/${name}`, async () => {
      const dir = fixtureWithOverlay(path.join(INVALID, name));
      try {
        const expected = fs.readFileSync(path.join(INVALID, name, 'expected.txt'), 'utf8').trim();
        const r = await validateData(dir);
        const errors = r.issues.filter((i) => i.level === 'error');
        expect(errors.length, `no errors for ${name}`).toBeGreaterThan(0);
        expect(errors.map((e) => e.message).join('\n')).toContain(expected);
        // Every error names the file it is about.
        for (const e of errors) expect(e.file).not.toBe('');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it('fails on files nothing reads: a report.md with a hidden character, a photo with no report, an unlisted photo', async () => {
    const dir = fixtureWithOverlay();
    try {
      // As a fork made on GitHub's website sent it (#93): report.md plus an invisible U+200E.
      const bad = path.join(dir, 'reports/2026/2026-12-10-abcd');
      fs.mkdirSync(path.join(bad, 'photos'), { recursive: true });
      fs.writeFileSync(path.join(bad, 'report.md\u200e'), '---\n---\n');
      fs.writeFileSync(path.join(bad, 'photos/green.png'), 'x');
      fs.writeFileSync(path.join(dir, '.gitkeep'), '');
      const r = await validateData(dir, { checkPhotos: false });
      const stray = r.issues.filter((i) => i.message.includes("isn't part of any record")).map((i) => i.message.split(' ')[0]);
      expect(stray).toEqual(['reports/2026/2026-12-10-abcd/photos/green.png', 'reports/2026/2026-12-10-abcd/report.md\\u{200e}']);
      expect(r.issues.filter((i) => i.level === 'error').length).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects unknown fields so typos are caught', async () => {
    const dir = fixtureWithOverlay();
    try {
      const f = path.join(dir, 'products/example-travel-adaptor.yaml');
      fs.appendFileSync(f, 'catgory: lamp\n');
      const r = await validateData(dir, { checkPhotos: false });
      expect(r.issues.some((i) => i.message.includes('unknown field(s): catgory'))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('warns when two products share a model code or EAN', async () => {
    const dir = fixtureWithOverlay();
    try {
      fs.writeFileSync(
        path.join(dir, 'products/zz-another-desk-lamp.yaml'),
        'name: Another desk lamp\ncategory: lamp\nsummary: A desk lamp.\nidentifiers:\n  model_codes: [x-100]\n',
      );
      const r = await validateData(dir, { checkPhotos: false });
      const warning = r.issues.find((i) => i.message.includes('same model code X100'));
      expect(warning?.level).toBe('warning');
      expect(warning?.file).toContain('zz-another-desk-lamp.yaml');
      expect(warning?.message).toContain('merged_into: example-metal-desk-lamp');
      // A product merged into another isn't a duplicate any more.
      fs.appendFileSync(path.join(dir, 'products/zz-another-desk-lamp.yaml'), 'merged_into: example-metal-desk-lamp\n');
      const after = await validateData(dir, { checkPhotos: false });
      expect(after.issues.some((i) => i.message.includes('same model code'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('with verified (the merge queue): every photo needs a sha256 and must be preview-sized, and no report may be pending', async () => {
    const dir = fixtureWithOverlay();
    try {
      // Off, as on a pull request: the fixture's full-size, unhashed photos pass.
      expect((await validateData(dir, { checkPhotos: false })).errorCount).toBe(0);

      const rdir = path.join(dir, 'reports/2026/2026-09-08-test3');
      const md = path.join(rdir, 'report.md');
      // A typed hash next to a full-size photo (1600px) isn't enough.
      const sha = 'a'.repeat(64);
      fs.writeFileSync(
        md,
        fs.readFileSync(md, 'utf8').replace('kind: product }', `kind: product, sha256: ${sha} }`).replace('verification: official', 'verification: pending'),
      );
      const before = await validateData(dir);
      expect(before.issues.filter((i) => i.level === 'error')).toEqual([]);
      expect(before.issues.some((i) => i.level === 'warning' && i.message.includes('previews should be at most'))).toBe(true);

      const r = await validateData(dir, { verified: true });
      const errors = r.issues.filter((i) => i.level === 'error');
      const msgs = errors.map((e) => `${e.file}: ${e.message}`);
      expect(msgs.filter((m) => m.includes('has no sha256'))).toHaveLength(9); // every other photo in the fixture
      expect(msgs.some((m) => m.includes('01-adaptor.jpg has no sha256'))).toBe(false);
      expect(msgs.filter((m) => m.includes('01-adaptor.jpg') && m.includes('previews must be at most'))).toHaveLength(1);
      expect(msgs.filter((m) => m.includes('2026-09-08-test3') && m.includes('"pending"'))).toHaveLength(1);
      expect(r.issues.some((i) => i.level === 'notice' && i.message.includes('"pending"'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to publish placeholder photos', async () => {
    const dir = fixtureWithOverlay();
    try {
      const rdir = path.join(dir, 'reports/2026/2026-09-08-test3');
      fs.renameSync(path.join(rdir, 'photos/01-adaptor.jpg'), path.join(rdir, 'photos/placeholder-01.jpg'));
      const md = path.join(rdir, 'report.md');
      fs.writeFileSync(md, fs.readFileSync(md, 'utf8').replaceAll('01-adaptor.jpg', 'placeholder-01.jpg'));
      const r = await validateData(dir, { checkPhotos: false });
      expect(r.issues.some((i) => i.level === 'error' && i.message.includes('is a placeholder'))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
