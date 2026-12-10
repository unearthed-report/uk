import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { workerData } from '../../scripts/lib/worker-data.ts';
import { checkListingLink, githubFormLink, listingAnchor, submitLinkFor, type ListingIndex } from '../../src/lib/already-reported.ts';

const index: ListingIndex = {
  marketplaces: workerData(path.resolve('tests/fixtures/valid')).marketplaces,
  listings: {
    'amazon-uk/B0TEST0001': { product: 'retro-lamp', name: 'Retro lamp', page: '/products/retro-lamp/#listing-amazon-uk-B0TEST0001', reports: 2, status: 'live', lastChecked: '2026-12-01' },
  },
};

describe('is a listing already on Unearthed?', () => {
  it('finds a recorded listing from any link to it', () => {
    for (const link of [
      'https://www.amazon.co.uk/dp/B0TEST0001',
      'https://www.amazon.co.uk/Retro-Lamp-Industrial/dp/B0TEST0001/ref=sr_1_3?keywords=lamp&th=1',
      'www.amazon.co.uk/gp/product/B0TEST0001',
      '  https://amazon.co.uk/dp/b0test0001  ',
    ]) {
      const r = checkListingLink(link, index);
      expect(r, link).toMatchObject({ canonicalUrl: 'https://www.amazon.co.uk/dp/B0TEST0001', kind: 'recorded', host: expect.stringMatching(/amazon\.co\.uk$/), key: 'amazon-uk/B0TEST0001', marketplace: 'Amazon UK', listingId: 'B0TEST0001', entry: { product: 'retro-lamp', reports: 2 } });
    }
  });

  it('says when a listing on a marketplace we cover isn’t recorded', () => {
    expect(checkListingLink('https://www.ebay.co.uk/itm/999999999999', index)).toMatchObject({ kind: 'new', key: 'ebay-uk/999999999999', marketplace: 'eBay UK' });
  });

  it('hands the form the clean link only, in the fragment', () => {
    const r = checkListingLink('https://www.amazon.co.uk/Lamp/dp/B0TEST0002/ref=sr_1_1?tag=someone-21&order=203-1234567', index);
    expect(r).toMatchObject({ kind: 'new', canonicalUrl: 'https://www.amazon.co.uk/dp/B0TEST0002' });
    expect(submitLinkFor('/guides/submit/online/', 'https://www.amazon.co.uk/dp/B0TEST0002')).toBe('/guides/submit/online/#url=https%3A%2F%2Fwww.amazon.co.uk%2Fdp%2FB0TEST0002');
    expect(submitLinkFor('/guides/submit/online/', 'https://www.amazon.co.uk/dp/B0TEST0002', 'problems', 'some-lamp')).toBe(
      '/guides/submit/online/#url=https%3A%2F%2Fwww.amazon.co.uk%2Fdp%2FB0TEST0002&route=problems&product=some-lamp',
    );
  });

  it('fills in the listing link on GitHub’s evidence form', () => {
    expect(githubFormLink('https://github.com/o/r/issues/new?template=submit-evidence.yml', 'https://www.ebay.co.uk/itm/123456789')).toBe(
      'https://github.com/o/r/issues/new?template=submit-evidence.yml&listing_url=https%3A%2F%2Fwww.ebay.co.uk%2Fitm%2F123456789',
    );
  });

  it('explains links it can’t use', () => {
    expect(checkListingLink('', index)).toMatchObject({ kind: 'problem', reason: 'empty' });
    expect(checkListingLink('not a link at all', index)).toMatchObject({ kind: 'problem', reason: 'invalid-url' });
    expect(checkListingLink('https://Shop.Example.com/lamp?order=123', index)).toMatchObject({ kind: 'problem', reason: 'unknown-marketplace', host: 'shop.example.com', message: expect.stringContaining('shop.example.com') });
    expect(checkListingLink('https://amzn.eu/d/abc123', index)).toMatchObject({ kind: 'problem', reason: 'short-link' });
    expect(checkListingLink('https://www.amazon.co.uk/gp/help/customer', index)).toMatchObject({ kind: 'problem', reason: 'no-id' });
  });

  it('names the listing’s card on its product page', () => {
    expect(listingAnchor('amazon-uk', 'B0TEST0001')).toBe('listing-amazon-uk-B0TEST0001');
  });
});
