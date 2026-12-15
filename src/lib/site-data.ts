/**
 * The linked model for pages and endpoints, built once per build from the content collections.
 */
import { getCollection } from 'astro:content';
import { buildModel, type Model, type ParsedData } from './model.ts';
import { todayIso } from './metrics.ts';
import { testShopIds, withoutTestShop, type TestShopIds } from './test-shop-data.ts';

/** Drafts and unreviewed reports show in `astro dev`, and in builds with SHOW_DRAFTS=1. */
export const SHOW_DRAFTS = import.meta.env.DEV || process.env.SHOW_DRAFTS === '1';

/** Fix the date in tests with BUILD_DATE=YYYY-MM-DD so counters are reproducible. */
export const BUILD_DATE = process.env.BUILD_DATE || todayIso();

interface Loaded {
  /** Without the test shop's data (src/lib/test-shop-data.ts): what every page shows. */
  model: Model;
  /** With it: only for the test shop's own product and seller pages. */
  withTestShop: Model;
  testShop: TestShopIds;
}

let loadedPromise: Promise<Loaded> | undefined;

function build(input: ParsedData): Model {
  const model = buildModel(input, { showDrafts: SHOW_DRAFTS, today: BUILD_DATE });
  if (model.problems.length) {
    throw new Error(`Broken references in data/ (run npm run validate for details):\n  ${model.problems.join('\n  ')}`);
  }
  return model;
}

async function load(): Promise<Loaded> {
  const names = [
    'marketplaces',
    'sellers',
    'listings',
    'products',
    'reports',
    'hazards',
    'regulations',
    'responses',
    'corrections',
    'severities',
    'verification-levels',
    'categories',
  ] as const;
  const loaded = await Promise.all(names.map((n) => getCollection(n)));
  const input = Object.fromEntries(
    names.map((n, i) => [n, loaded[i]!.map((e: { id: string; data: unknown; body?: string }) => ({ id: e.id, data: e.data, body: e.body }))]),
  ) as unknown as ParsedData;
  const testShop = testShopIds(input);
  const model = build(withoutTestShop(input, testShop));
  const withTestShop = testShop.listings.size ? build(input) : model;
  return { model, withTestShop, testShop };
}

function getLoaded(): Promise<Loaded> {
  // In dev the loader reloads data on change, so rebuild the model every request.
  if (import.meta.env.DEV) return load();
  loadedPromise ??= load();
  return loadedPromise;
}

export async function getModel(): Promise<Model> {
  return (await getLoaded()).model;
}

/**
 * The test shop's products and sellers that would be public, from a model that includes it. Their
 * pages are built with a "test data" banner and noindex; nothing else links to them.
 */
export async function getTestShop() {
  const { withTestShop, testShop } = await getLoaded();
  return {
    products: withTestShop.products.filter((p) => p.public && testShop.products.has(p.id)),
    sellers: withTestShop.sellers.filter((s) => s.public && testShop.sellers.has(s.id)),
    listings: withTestShop.listings.filter((l) => l.public && l.product && testShop.listings.has(l.id)),
  };
}
