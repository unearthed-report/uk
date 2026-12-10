import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildModel, reportFile } from '../../src/lib/model.ts';
import { fixtureModel, parsedFixture, SEED, TODAY, VALID } from './helpers.ts';

describe('model built from the fixture', async () => {
  const m = await fixtureModel();

  it('computes site-wide counters', () => {
    expect(m.problems).toEqual([]);
    expect(m.stats).toEqual({ products: 2, listings: 4, liveListings: 2, liveAfterReport: 2, marketplaces: 2, reports: 4, sellers: 2, checkedProducts: 1, fixedListings: 0 });
  });

  it('groups listings from different marketplaces, and several on one marketplace, into one product', () => {
    const lamp = m.byId.product.get('example-metal-desk-lamp')!;
    expect(lamp.listings.map((l) => l.id).sort()).toEqual(['amazon-uk/B0TEST0001', 'amazon-uk/B0TEST0003', 'ebay-uk/123456789012']);
    expect(lamp.marketplaces.map((x) => x.id).sort()).toEqual(['amazon-uk', 'ebay-uk']);
    expect(lamp.status).toBe('on-sale');
    expect(lamp.onSaleSince).toBe('2026-09-25');
    expect(lamp.daysOnSaleSinceReported).toBe(67);
    expect(lamp.verification).toBe('corroborated');
    expect(lamp.hazards[0]!.id).toBe('no-earth-connection');
    expect(lamp.worstSeverity).toBe('critical');
    expect(lamp.heroPhoto?.file).toBe('01-as-delivered.jpg');
  });

  it('dates "first reported" from reports to the marketplace or Trading Standards only', () => {
    expect(m.byId.listing.get('amazon-uk/B0TEST0001')!.firstReported).toBe('2026-09-25');
    expect(m.byId.listing.get('ebay-uk/123456789012')!.firstReported).toBe('2026-10-30');
  });

  it('builds marketplace scorecards', () => {
    const amazon = m.byId.marketplace.get('amazon-uk')!;
    expect(amazon.stats).toMatchObject({
      products: 2,
      listings: 3,
      liveListings: 1,
      liveAfterReport: 1,
      removedListings: 2,
      safetyReportsToMarketplace: 2,
      refusedReports: 1,
      medianDaysToRemoval: 11,
    });
    expect(amazon.quotes).toHaveLength(1);
    expect(amazon.quotes[0]!.quote).toMatch(/third-party seller/);
    expect(m.byId.marketplace.get('ebay-uk')!.stats.ignoredReports).toBe(1);
    expect(m.byId.marketplace.get('temu')!.stats.listings).toBe(0);
  });

  it('turns merged products into redirects', () => {
    expect(m.redirects).toEqual([{ from: 'example-old-duplicate', to: 'example-metal-desk-lamp' }]);
    expect(m.byId.product.has('example-old-duplicate')).toBe(false);
  });

  it('links sellers across marketplaces and attaches right-of-reply and corrections', () => {
    const s = m.byId.seller.get('amazon-uk/A1EXAMPLE0001')!;
    expect(s.sameAs.map((x) => x.id)).toEqual(['ebay-uk/example-lamps-uk']);
    expect(s.responses).toHaveLength(1);
    const lamp = m.byId.product.get('example-metal-desk-lamp')!;
    expect(lamp.responses).toHaveLength(1);
    expect(lamp.corrections.map((c) => c.id)).toEqual(['2026-11-21-x100-price']);
  });

  it('orders the timeline by date', () => {
    const t = m.byId.product.get('example-metal-desk-lamp')!.timeline;
    expect(t.map((e) => e.date)).toEqual([...t.map((e) => e.date)].sort());
    expect(t[0]).toMatchObject({ kind: 'purchased', date: '2026-09-20' });
  });
});

describe('publishing rules', () => {
  it('hides drafts and unreviewed reports unless showDrafts is on', async () => {
    const parsed = await parsedFixture();
    // Make the adaptor a draft product and every lamp report unreviewed.
    const drafts = {
      ...parsed,
      products: parsed.products.map((p) => (p.id === 'example-travel-adaptor' ? { ...p, data: { ...p.data, draft: true } } : p)),
      reports: parsed.reports.map((r) =>
        r.data.listing === 'amazon-uk/B0TEST0002' ? r : { ...r, data: { ...r.data, verification: 'pending' as const } },
      ),
    };
    const live = buildModel(drafts, { showDrafts: false, today: TODAY });
    expect(live.stats.products).toBe(0);
    expect(live.products.every((p) => !p.public)).toBe(true);
    const preview = buildModel(drafts, { showDrafts: true, today: TODAY });
    expect(preview.stats.products).toBe(2);
  });

  it('hides a pending report but keeps reviewed ones on the same product', async () => {
    const parsed = await parsedFixture();
    const pending = new Set(['2026-11-02-test2', '2026-11-20-test4']);
    const reports = parsed.reports.map((r) => (pending.has(r.id) ? { ...r, data: { ...r.data, verification: 'pending' as const } } : r));
    const m = buildModel({ ...parsed, reports }, { showDrafts: false, today: TODAY });
    const lamp = m.byId.product.get('example-metal-desk-lamp')!;
    expect(lamp.reports.map((r) => r.id)).toEqual(['2026-10-01-test1']);
    expect(m.byId.listing.get('ebay-uk/123456789012')!.public).toBe(false);
    expect(lamp.verification).toBe('reviewed');
  });
});

describe('product pages with several reports', () => {
  it('groups findings by hazard, listings by marketplace, and counts buyers', async () => {
    const { groupFindings, groupListings, evidenceSummary, listingSummary, buyerCount, listingName } = await import('../../src/lib/product-page.ts');
    const m = await fixtureModel();
    const lamp = m.byId.product.get('example-metal-desk-lamp')!;

    // Three reports, two of them finding the same fault: one group with three entries, worst first.
    const findings = groupFindings(lamp);
    expect(findings[0]).toMatchObject({ hazard: { id: 'no-earth-connection' }, reports: 3 });
    expect(findings[0]!.entries.map((e) => e.report.id)).toEqual(['2026-10-01-test1', '2026-11-02-test2', '2026-11-20-test4']);
    expect(findings.map((g) => g.hazard.id)).toEqual(['no-earth-connection', 'fuse-missing-or-wrong', 'suspect-conformity-marking']);

    // Two listings on Amazon (one removed), one on eBay: Amazon first, live listings first.
    const listings = groupListings(lamp);
    expect(listings.map((g) => [g.marketplace.id, g.listings.map((l) => l.nativeId), g.live])).toEqual([
      ['amazon-uk', ['B0TEST0001', 'B0TEST0003'], 1],
      ['ebay-uk', ['123456789012'], 1],
    ]);
    expect(listingName(listings[0]!.listings[1]!)).toBe('Amazon UK (ASIN B0TEST0003)');

    // An anonymous report counts as its own buyer.
    expect(buyerCount(lamp)).toBe(3);
    expect(evidenceSummary(lamp)).toBe('3 reports from 3 buyers');
    expect(listingSummary(lamp)).toBe('3 listings on 2 marketplaces, 2 still on sale');
    expect(listingSummary(m.byId.product.get('example-travel-adaptor')!)).toBeUndefined();
    expect(evidenceSummary(m.byId.product.get('example-travel-adaptor')!)).toBe('1 report');
  });

  it('counts one person’s reports once', async () => {
    const { buyerCount, evidenceSummary } = await import('../../src/lib/product-page.ts');
    const r = (submitted_by: string) => ({ data: { submitted_by } }) as never;
    expect(buyerCount({ reports: [r('@a'), r('@a'), r('anonymous'), r('anonymous')] })).toBe(3);
    expect(evidenceSummary({ reports: [r('@a'), r('@a')] })).toBe('2 reports from 1 buyer');
  });

  it('names the listing in the timeline when there are several on one marketplace', async () => {
    const m = await fixtureModel();
    const titles = m.byId.product.get('example-metal-desk-lamp')!.timeline.map((e) => e.title);
    expect(titles).toContain('Bought on Amazon UK (ASIN B0TEST0003)');
    expect(titles).toContain('Listing removed from Amazon UK (ASIN B0TEST0003)');
    expect(titles).toContain('Bought on eBay UK'); // the only eBay listing
    // The travel adaptor has one listing: just the marketplace.
    expect(m.byId.product.get('example-travel-adaptor')!.timeline.map((e) => e.title)).toContain('Listing removed from Amazon UK');
  });
});

describe('report files', () => {
  it('reportFile() names each report’s report.md (the product page links to it on GitHub)', async () => {
    for (const dir of [VALID, SEED]) {
      const { reports } = await parsedFixture(dir);
      expect(reports.length).toBeGreaterThan(0);
      for (const r of reports) expect(fs.existsSync(path.join(dir, reportFile(r.id))), reportFile(r.id)).toBe(true);
    }
  });
});

describe('product photos', () => {
  it('describe what each shows and what to look at, and the main photo isn’t counted twice', async () => {
    const { evidencePhotos, photoAlt } = await import('../../src/lib/product-page.ts');
    const m = await fixtureModel();
    const lamp = m.byId.product.get('example-metal-desk-lamp')!;
    const report = lamp.reports.find((r) => r.id === '2026-10-01-test1')!;
    const photo = (file: string) => report.photos.find((ph) => ph.file === file)!;

    // The main photo backs up no finding, so it's shown at the top and not again as evidence.
    expect(lamp.heroPhoto?.file).toBe('01-as-delivered.jpg');
    expect(evidencePhotos(lamp, report.photos).map((ph) => ph.file)).not.toContain('01-as-delivered.jpg');
    expect(evidencePhotos(lamp, report.photos)).toHaveLength(report.photos.length - 1);
    expect(photoAlt(lamp, photo('01-as-delivered.jpg'))).toBe(`${lamp.data.name}: The lamp as delivered.`);

    // A photo backing a finding says so, as reported, with what to look at.
    const alt = photoAlt(lamp, photo('04-continuity.jpg'));
    expect(alt).toMatch(/^.+: Meter on continuity.+ Reported: no earth connection\./);
  });
});
