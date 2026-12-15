import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { issueForms } from '../../scripts/lib/issue-forms.ts';
import { parsedFixture, ROOT, SEED } from './helpers.ts';

describe('issue forms', () => {
  it('are up to date with data/ (run npm run forms)', async () => {
    const seed = await parsedFixture(SEED);
    for (const [name, content] of Object.entries(issueForms(seed.marketplaces, seed.hazards, seed.categories))) {
      const file = path.join(ROOT, '.github/ISSUE_TEMPLATE', name);
      expect(fs.readFileSync(file, 'utf8'), `${name} is out of date: run npm run forms`).toBe(content);
    }
  });
  it('offer every hazard and marketplace, but not the test shop', async () => {
    const seed = await parsedFixture(SEED);
    const form = issueForms(seed.marketplaces, seed.hazards, seed.categories)['submit-evidence.yml']!;
    for (const h of seed.hazards) expect(form).toContain(`[${h.id}]`);
    for (const m of seed.marketplaces) expect(form.includes(`[${m.id}]`)).toBe(!m.data.test);
    expect(seed.marketplaces.some((m) => m.data.test)).toBe(true);
  });
});
