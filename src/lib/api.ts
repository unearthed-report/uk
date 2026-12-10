/**
 * The public JSON API (/api/v1/*.json) and CSV download: payload builders and their schemas.
 *
 * Builders are pure. Endpoints pass in `photoUrl` (served image URL) and `pageUrl`
 * (absolute page URL); tests pass simple stand-ins. The schemas are published as JSON Schema
 * at /schema/api/*.json, and tests check every payload against them.
 */
import { z } from 'zod';
import type { FindingView, ListingView, Model, PhotoRef, ProductView, ReportView } from './model.ts';
import { latestCheck } from './product-page.ts';
import {
  ACTION_OUTCOMES,
  ACTION_TARGETS,
  CATEGORIES,
  CHECK_STATUSES,
  MARKINGS,
  PHOTO_KINDS,
  SEVERITIES,
  VERIFICATION_LEVELS,
  checkSchema,
  marketplaceSchema,
} from './schema.ts';

export const API_VERSION = 'v1';
export const LICENCE = {
  name: 'CC BY 4.0',
  url: 'https://creativecommons.org/licenses/by/4.0/',
  attribution: 'Unearthed',
} as const;

export interface ApiContext {
  generated: string;
  photoUrl: (photo: PhotoRef) => string;
  pageUrl: (path: string) => string;
}

// --- schemas -----------------------------------------------------------------------------------
const date = z.iso.date();
const meta = {
  api_version: z.literal(API_VERSION),
  generated: date,
  licence: z.object({ name: z.string(), url: z.url(), attribution: z.string() }),
};
const listingStatus = z.enum([...CHECK_STATUSES, 'unknown']);

export const photoOut = z.object({
  file: z.string(),
  caption: z.string(),
  kind: z.enum(PHOTO_KINDS),
  url: z.string(),
});

export const reportOut = z.object({
  id: z.string(),
  listing: z.string(),
  submitted: date,
  submitted_by: z.string(),
  purchased: date.nullable(),
  price_gbp: z.number().nullable(),
  markings: z.array(z.enum(MARKINGS)),
  verification: z.enum(VERIFICATION_LEVELS),
  findings: z.array(z.object({ hazard: z.string(), description: z.string(), photos: z.array(z.string()) })),
  /** Checks that found nothing wrong. A report with no findings is a "checked: no problems found" report. */
  passed: z.array(z.object({ hazard: z.string(), description: z.string(), photos: z.array(z.string()) })),
  no_problems_found: z.boolean(),
  actions: z.array(
    z.object({
      date,
      to: z.enum(ACTION_TARGETS),
      organisation: z.string(),
      channel: z.string().nullable(),
      reference: z.string().nullable(),
      outcome: z.enum(ACTION_OUTCOMES),
      quote: z.string().nullable(),
    }),
  ),
  photos: z.array(photoOut),
  /** A YouTube video of the product, linked from the report. */
  video: z.object({ url: z.string(), caption: z.string() }).nullable(),
  account: z.string(),
});

export const listingOut = z.object({
  id: z.string(),
  marketplace: z.string(),
  listing_id: z.string(),
  url: z.string(),
  title_as_listed: z.string(),
  product: z.string(),
  seller: z.object({ id: z.string(), name: z.string() }).nullable(),
  sold_by: z.enum(['third-party', 'marketplace']),
  fulfilled_by: z.enum(['marketplace', 'seller', 'unknown']),
  status: listingStatus,
  first_reported: date.nullable(),
  last_checked: date.nullable(),
  last_confirmed_live: date.nullable(),
  removed_on: date.nullable(),
  days_on_sale_since_reported: z.number().int().nullable(),
  days_to_removal: z.number().int().nullable(),
  hazards: z.array(z.string()),
  relisted_from: z.string().nullable(),
  checks: z.array(checkSchema),
  /** False when every report on this listing found no problems. Such listings don't name the seller. */
  has_problems: z.boolean(),
  /** The latest "no problems found" report, and whether it's under a year old. */
  last_checked_no_problems: z.object({ date, current: z.boolean() }).nullable(),
  /** Set when a "no problems found" report came after the last problem report. */
  fixed_since: date.nullable(),
});

export const productSummaryOut = z.object({
  slug: z.string(),
  name: z.string(),
  category: z.enum(CATEGORIES),
  summary: z.string(),
  page: z.string(),
  status: z.enum(['on-sale', 'removed', 'unknown']),
  worst_severity: z.enum(SEVERITIES).nullable(),
  hazards: z.array(z.string()),
  first_reported: date.nullable(),
  on_sale_since: date.nullable(),
  days_on_sale_since_reported: z.number().int().nullable(),
  verification: z.enum(VERIFICATION_LEVELS),
  marketplaces: z.array(z.string()),
  sellers: z.array(z.string()),
  listing_count: z.number().int(),
  report_count: z.number().int(),
  identifiers: z.object({ model_codes: z.array(z.string()), brands: z.array(z.string()), eans: z.array(z.string()) }),
  hero_photo: z.string().nullable(),
  /** The YouTube video shown at the top of the product's page (one of its reports'). */
  hero_video: z.string().nullable(),
  /** "problems": at least one listing has a problem report. "checked": only "no problems found" reports. Not a safety certificate. */
  kind: z.enum(['problems', 'checked']),
  last_checked_no_problems: z.object({ date, current: z.boolean() }).nullable(),
});

export const apiSchemas = {
  stats: z.object({
    ...meta,
    products: z.number().int(),
    listings: z.number().int(),
    listings_live_after_report: z.number().int(),
    marketplaces: z.number().int(),
    reports: z.number().int(),
    sellers: z.number().int(),
  }),
  products: z.object({ ...meta, products: z.array(productSummaryOut) }),
  product: z.object({
    ...meta,
    product: productSummaryOut.extend({ listings: z.array(listingOut), reports: z.array(reportOut) }),
  }),
  listings: z.object({ ...meta, listings: z.array(listingOut) }),
  'listing-index': z.object({
    ...meta,
    /** Key: "<marketplace>:<listing id>", e.g. "amazon-uk:B0ABCDEFGH". */
    listings: z.record(
      z.string(),
      z.object({
        product: z.string(),
        page: z.string(),
        status: listingStatus,
        worst_severity: z.enum(SEVERITIES).nullable(),
        hazards: z.array(z.string()),
        has_problems: z.boolean(),
      }),
    ),
  }),
  marketplaces: z.object({
    ...meta,
    marketplaces: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        type: z.enum(['marketplace', 'retailer']),
        homepage: z.string(),
        page: z.string(),
        domains: z.array(z.string()),
        short_link_domains: z.array(z.string()),
        listing_id: marketplaceSchema.shape.listing_id,
        stats: z.object({
          products: z.number().int(),
          listings: z.number().int(),
          live_listings: z.number().int(),
          live_after_report: z.number().int(),
          removed_listings: z.number().int(),
          reports: z.number().int(),
          safety_reports_to_marketplace: z.number().int(),
          refused_reports: z.number().int(),
          ignored_reports: z.number().int(),
          median_days_to_removal: z.number().nullable(),
        }),
      }),
    ),
  }),
  sellers: z.object({
    ...meta,
    sellers: z.array(
      z.object({
        id: z.string(),
        marketplace: z.string(),
        name: z.string(),
        marketplace_seller_id: z.string().nullable(),
        business_name: z.string().nullable(),
        business_address: z.string().nullable(),
        page: z.string(),
        products: z.array(z.string()),
        listings: z.array(z.string()),
        same_as: z.array(z.string()),
      }),
    ),
  }),
  hazards: z.object({
    ...meta,
    hazards: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        severity: z.enum(SEVERITIES),
        summary: z.string(),
        /** How it reads as a check that passed; null if a photo can't show that. */
        check: z.object({ title: z.string(), how: z.string() }).nullable(),
        page: z.string(),
        regulations: z.array(z.object({ id: z.string(), title: z.string(), url: z.string().nullable() })),
        product_count: z.number().int(),
      }),
    ),
  }),
} as const;
export type ApiName = keyof typeof apiSchemas;

// --- builders ----------------------------------------------------------------------------------
const nul = <T>(v: T | undefined): T | null => (v === undefined ? null : v);

function head(ctx: ApiContext) {
  return { api_version: API_VERSION, generated: ctx.generated, licence: { ...LICENCE } } as const;
}

export function productSummary(p: ProductView, ctx: ApiContext): z.infer<typeof productSummaryOut> {
  return {
    slug: p.id,
    name: p.data.name,
    category: p.data.category,
    summary: p.data.summary,
    page: ctx.pageUrl(`products/${p.id}/`),
    status: p.status,
    worst_severity: nul(p.worstSeverity),
    hazards: p.hazards.map((h) => h.id),
    first_reported: nul(p.firstReported),
    on_sale_since: nul(p.onSaleSince),
    days_on_sale_since_reported: nul(p.daysOnSaleSinceReported),
    verification: p.verification,
    marketplaces: p.marketplaces.map((m) => m.id),
    sellers: p.sellers.map((s) => s.id),
    listing_count: p.listings.length,
    report_count: p.reports.length,
    identifiers: p.data.identifiers,
    hero_photo: p.heroPhoto ? ctx.photoUrl(p.heroPhoto) : null,
    hero_video: p.heroVideo?.watch ?? null,
    kind: p.kind,
    last_checked_no_problems: checkedJson(latestCheck(p)),
  };
}

function checkedJson(c: ListingView['lastChecked']): { date: string; current: boolean } | null {
  return c ? { date: c.date, current: c.current } : null;
}

export function listingJson(l: ListingView): z.infer<typeof listingOut> {
  return {
    id: l.id,
    marketplace: l.marketplaceId,
    listing_id: l.nativeId,
    url: l.data.url,
    title_as_listed: l.data.title_as_listed,
    product: l.product.id,
    // Nobody is named for selling something that passed its checks.
    seller: l.seller && l.hasProblems ? { id: l.seller.id, name: l.seller.data.name } : null,
    sold_by: l.data.sold_by,
    fulfilled_by: l.data.fulfilled_by,
    status: l.metrics.status,
    first_reported: nul(l.firstReported),
    last_checked: nul(l.metrics.lastChecked),
    last_confirmed_live: nul(l.metrics.lastConfirmedLive),
    removed_on: nul(l.metrics.removedOn),
    days_on_sale_since_reported: nul(l.metrics.daysOnSaleSinceReported),
    days_to_removal: nul(l.metrics.daysToRemoval),
    hazards: l.hazards.map((h) => h.id),
    relisted_from: nul(l.data.relisted_from),
    checks: l.data.checks,
    has_problems: l.hasProblems,
    last_checked_no_problems: checkedJson(l.lastChecked),
    fixed_since: nul(l.fixedSince),
  };
}

const findingJson = (f: FindingView) => ({ hazard: f.hazard.id, description: f.description, photos: f.photos.map((p) => p.file) });

export function reportJson(r: ReportView, ctx: ApiContext): z.infer<typeof reportOut> {
  return {
    id: r.id,
    listing: r.listing.id,
    submitted: r.data.submitted,
    submitted_by: r.data.submitted_by,
    purchased: nul(r.data.purchased),
    price_gbp: nul(r.data.price_gbp),
    markings: r.data.markings,
    verification: r.data.verification,
    findings: r.findings.map(findingJson),
    passed: r.passed.map(findingJson),
    no_problems_found: r.noProblems,
    actions: r.actions.map((a) => ({
      date: a.date,
      to: a.to,
      organisation: a.organisation,
      channel: nul(a.channel),
      reference: nul(a.reference),
      outcome: a.outcome,
      quote: nul(a.quote),
    })),
    photos: r.photos.map((p) => ({ file: p.file, caption: p.caption, kind: p.kind, url: ctx.photoUrl(p) })),
    video: r.video ? { url: r.video.watch, caption: r.video.caption } : null,
    account: r.body,
  };
}

const publicProducts = (m: Model) => m.products.filter((p) => p.public);
const publicListings = (m: Model) => m.listings.filter((l) => l.public);

export function buildApi(model: Model, ctx: ApiContext) {
  return {
    stats: () => ({
      ...head(ctx),
      products: model.stats.products,
      listings: model.stats.listings,
      listings_live_after_report: model.stats.liveAfterReport,
      marketplaces: model.stats.marketplaces,
      reports: model.stats.reports,
      sellers: model.stats.sellers,
    }),
    products: () => ({ ...head(ctx), products: publicProducts(model).map((p) => productSummary(p, ctx)) }),
    product: (p: ProductView) => ({
      ...head(ctx),
      product: { ...productSummary(p, ctx), listings: p.listings.map(listingJson), reports: p.reports.map((r) => reportJson(r, ctx)) },
    }),
    listings: () => ({ ...head(ctx), listings: publicListings(model).map(listingJson) }),
    'listing-index': () => ({
      ...head(ctx),
      listings: Object.fromEntries(
        publicListings(model).map((l) => [
          `${l.marketplaceId}:${l.nativeId}`,
          {
            product: l.product.id,
            page: ctx.pageUrl(`products/${l.product.id}/`),
            status: l.metrics.status,
            worst_severity: nul(l.hazards[0]?.data.severity),
            hazards: l.hazards.map((h) => h.id),
            has_problems: l.hasProblems,
          },
        ]),
      ),
    }),
    marketplaces: () => ({
      ...head(ctx),
      marketplaces: model.marketplaces.map((m) => ({
        id: m.id,
        name: m.data.name,
        type: m.data.type,
        homepage: m.data.homepage,
        page: ctx.pageUrl(`marketplaces/${m.id}/`),
        domains: m.data.domains,
        short_link_domains: m.data.short_link_domains,
        listing_id: m.data.listing_id,
        stats: {
          products: m.stats.products,
          listings: m.stats.listings,
          live_listings: m.stats.liveListings,
          live_after_report: m.stats.liveAfterReport,
          removed_listings: m.stats.removedListings,
          reports: m.stats.reports,
          safety_reports_to_marketplace: m.stats.safetyReportsToMarketplace,
          refused_reports: m.stats.refusedReports,
          ignored_reports: m.stats.ignoredReports,
          median_days_to_removal: nul(m.stats.medianDaysToRemoval),
        },
      })),
    }),
    sellers: () => ({
      ...head(ctx),
      sellers: model.sellers
        .filter((s) => s.public)
        .map((s) => ({
          id: s.id,
          marketplace: s.marketplaceId,
          name: s.data.name,
          marketplace_seller_id: nul(s.data.marketplace_seller_id),
          business_name: nul(s.data.business_name),
          business_address: nul(s.data.business_address),
          page: ctx.pageUrl(`sellers/${s.id}/`),
          products: s.products.map((p) => p.id),
          listings: s.listings.map((l) => l.id),
          same_as: s.sameAs.map((o) => o.id),
        })),
    }),
    hazards: () => ({
      ...head(ctx),
      hazards: model.hazards.map((h) => ({
        id: h.id,
        title: h.data.title,
        severity: h.data.severity,
        summary: h.data.summary,
        check: h.data.check ?? null,
        page: ctx.pageUrl(`hazards/${h.id}/`),
        regulations: h.regulations.map((r) => ({ id: r.id, title: r.data.title, url: nul(r.data.url) })),
        product_count: h.products.length,
      })),
    }),
  };
}

// --- CSV ---------------------------------------------------------------------------------------
export const CSV_COLUMNS = [
  'product_slug',
  'product_name',
  'category',
  'worst_severity',
  'hazards',
  'marketplace',
  'listing_id',
  'listing_url',
  'title_as_listed',
  'seller_id',
  'seller_name',
  'seller_business_name',
  'sold_by',
  'fulfilled_by',
  'status',
  'first_reported',
  'last_checked',
  'last_confirmed_live',
  'removed_on',
  'days_on_sale_since_reported',
  'days_to_removal',
  'report_count',
  'verification',
  'page',
  'has_problems',
  'last_checked_no_problems',
  'fixed_since',
] as const;

export function csvCell(v: unknown): string {
  if (v === undefined || v === null) return '';
  let s = String(v);
  // Stop spreadsheet apps treating a cell as a formula (CSV injection).
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCsv(model: Model, ctx: ApiContext): string {
  const rows = publicListings(model).map((l) => {
    const p = l.product;
    const seller = l.hasProblems ? l.seller : undefined;
    const row: Record<(typeof CSV_COLUMNS)[number], unknown> = {
      product_slug: p.id,
      product_name: p.data.name,
      category: p.data.category,
      worst_severity: p.worstSeverity,
      hazards: l.hazards.map((h) => h.id).join(';'),
      marketplace: l.marketplaceId,
      listing_id: l.nativeId,
      listing_url: l.data.url,
      title_as_listed: l.data.title_as_listed,
      seller_id: seller?.id,
      seller_name: seller?.data.name,
      seller_business_name: seller?.data.business_name,
      sold_by: l.data.sold_by,
      fulfilled_by: l.data.fulfilled_by,
      status: l.metrics.status,
      first_reported: l.firstReported,
      last_checked: l.metrics.lastChecked,
      last_confirmed_live: l.metrics.lastConfirmedLive,
      removed_on: l.metrics.removedOn,
      days_on_sale_since_reported: l.metrics.daysOnSaleSinceReported,
      days_to_removal: l.metrics.daysToRemoval,
      report_count: l.reports.length,
      verification: p.verification,
      page: ctx.pageUrl(`products/${p.id}/`),
      has_problems: l.hasProblems,
      last_checked_no_problems: l.lastChecked?.date,
      fixed_since: l.fixedSince,
    };
    return CSV_COLUMNS.map((c) => csvCell(row[c])).join(',');
  });
  return `${[CSV_COLUMNS.join(','), ...rows].join('\r\n')}\r\n`;
}
