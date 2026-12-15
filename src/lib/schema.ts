/**
 * The data contract. Every YAML/Markdown file under data/ is checked against these schemas,
 * both by `npm run validate` and by the Astro build (src/content.config.ts uses the same objects).
 *
 * Dates are kept as `YYYY-MM-DD` strings throughout (YAML is parsed with the core schema, so
 * they are never turned into Date objects).
 *
 * Changing a schema changes the published JSON Schema at /schema/*.json, so add fields as
 * optional where you can.
 */
import { z } from 'zod';
import { youTubeId } from './youtube.ts';

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const REPORT_ID_RE = /^(\d{4})-\d{2}-\d{2}-[a-z0-9]{4,12}$/;
export const PHOTO_FILE_RE = /^[a-z0-9][a-z0-9-]*\.(jpg|jpeg|png)$/;
export const NATIVE_ID_RE = /^[A-Za-z0-9_-]+$/;

const slug = z.string().regex(SLUG_RE, 'must be lower-case words joined by hyphens, e.g. "t1004-metal-desk-lamp"');
const isoDate = z.iso.date({ message: 'must be a date written as YYYY-MM-DD' });
const webUrl = z.url({ protocol: /^https?$/, message: 'must be a full http(s) URL' });
const gbp = z.number().nonnegative().max(100_000);
const hostname = z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'must be a bare host name, e.g. "amazon.co.uk"');
const regex = z.string().refine((s) => {
  try {
    new RegExp(s);
    return true;
  } catch {
    return false;
  }
}, 'is not a valid regular expression');
const text = z.string().trim().min(1);
/** `<marketplace>/<id>`, e.g. `amazon-uk/B0ABCDEFGH`. */
const listingRef = z
  .string()
  .regex(/^[a-z0-9-]+\/[A-Za-z0-9_-]+$/, 'must look like "<marketplace>/<listing-id>", e.g. "amazon-uk/B0ABCDEFGH"');
/** `<marketplace>/<seller-id>`, e.g. `amazon-uk/A1B2C3D4E5F6G7`. */
const sellerRef = z
  .string()
  .regex(/^[a-z0-9-]+\/[A-Za-z0-9._-]+$/, 'must look like "<marketplace>/<seller-id>", e.g. "amazon-uk/A1B2C3D4E5F6G7"');
const photoFile = z
  .string()
  .regex(PHOTO_FILE_RE, 'must be a lower-case file name in photos/, e.g. "03-plug-opened.jpg"');

export const CATEGORIES = [
  'lamp',
  'light-fitting',
  'charger',
  'power-supply',
  'adaptor',
  'extension-lead',
  'heater',
  'kitchen-appliance',
  'hair-and-beauty',
  'power-tool',
  'other',
] as const;
export const SEVERITIES = ['critical', 'serious', 'compliance'] as const;
export const MARKINGS = ['CE', 'UKCA', 'UKNI', 'none'] as const;
export const CHECK_STATUSES = ['live', 'unavailable', 'removed'] as const;
export const ACTION_TARGETS = ['marketplace', 'seller', 'trading-standards', 'manufacturer', 'other'] as const;
export const ACTION_OUTCOMES = [
  'declined',
  'ignored',
  'acknowledged',
  'refunded',
  'listing-removed',
  'pending',
  'other',
] as const;
export const VERIFICATION_LEVELS = ['pending', 'reviewed', 'corroborated', 'official'] as const;
export const PHOTO_KINDS = [
  'product',
  'packaging',
  'label',
  'plug',
  'test',
  'listing',
  'correspondence',
  'other',
] as const;

export type Category = (typeof CATEGORIES)[number];
export type Severity = (typeof SEVERITIES)[number];
export type CheckStatus = (typeof CHECK_STATUSES)[number];
export type ActionOutcome = (typeof ACTION_OUTCOMES)[number];
export type Verification = (typeof VERIFICATION_LEVELS)[number];

// ---------------------------------------------------------------------------------------------
// data/marketplaces/<id>.yaml
export const marketplaceSchema = z.strictObject({
  name: text,
  type: z.enum(['marketplace', 'retailer']),
  country: z.string().length(2).default('GB'),
  homepage: webUrl,
  /** Hostnames used to recognise a listing URL, e.g. ["amazon.co.uk"]. Subdomains match too. */
  domains: z.array(hostname).min(1),
  /** Share-link hosts (e.g. amzn.eu) that hide the listing ID until opened. */
  short_link_domains: z.array(hostname).default([]),
  /** How to find the listing ID in a URL. Used by the validator, the scaffolder and the API. */
  listing_id: z.strictObject({
    /** What the marketplace calls it, e.g. "ASIN" or "item number". */
    label: text,
    /** The whole ID must match this. */
    pattern: regex,
    /** Tried in order against the URL's path + query; each must have a named group `(?<id>…)`. */
    url_patterns: z.array(regex.refine((s) => s.includes('(?<id>'), 'must contain a named group (?<id>…)')).min(1),
    /** Normalise letter case so the same listing always gets the same file name. */
    case: z.enum(['upper', 'lower', 'as-is']).default('as-is'),
    /** Clean listing URL with `{id}` in it, used instead of the pasted URL (drops tracking parameters). */
    canonical_url: z.string().includes('{id}').optional(),
  }),
  /** How a buyer reports a safety problem to this marketplace. */
  report_safety: z
    .strictObject({
      how: text,
      url: webUrl.optional(),
    })
    .optional(),
  /**
   * The marketplace's own refund scheme for buyers, by its name without the marketplace's
   * ("A-to-z Guarantee"). Named in the "Own one?" guide and on the marketplace's page.
   */
  buyer_protection: text.optional(),
  /**
   * The test shop on our own site (src/lib/test-shop.ts): hidden from the site. What's merged from
   * it is kept apart from everything the site lists (src/lib/test-shop-data.ts).
   */
  test: z.boolean().default(false),
  /** One public sentence about the marketplace, shown under its name on its page. */
  about: text.optional(),
  /** Where to find a seller's ID, shown on the online form once a listing from here is looked up. */
  seller_id_hint: text.optional(),
  /** For maintainers: never shown on the site. */
  notes: text.optional(),
});

// ---------------------------------------------------------------------------------------------
// data/sellers/<marketplace>/<seller-id>.yaml
export const sellerSchema = z.strictObject({
  /** The name shown as "Sold by" on the listing. */
  name: text,
  /** The marketplace's own seller ID, e.g. Amazon's merchant ID (the `seller=` URL parameter). */
  marketplace_seller_id: text.optional(),
  /** Business name and address from the seller's profile page, exactly as shown. */
  business_name: text.optional(),
  business_address: text.optional(),
  storefront_url: webUrl.optional(),
  /** The same business on other marketplaces. */
  same_as: z.array(sellerRef).default([]),
  notes: text.optional(),
});

// ---------------------------------------------------------------------------------------------
// data/listings/<marketplace>/<listing-id>.yaml
export const checkSchema = z.strictObject({
  date: isoDate,
  status: z.enum(CHECK_STATUSES),
  price_gbp: gbp.optional(),
  /** A Wayback Machine (web.archive.org) or archive.today snapshot of the page on that date. */
  archive_url: webUrl.optional(),
  by: text.optional(),
  note: text.optional(),
});

export const listingSchema = z.strictObject({
  /** Slug of the product (physical design) this listing sells. */
  product: slug,
  url: webUrl,
  title_as_listed: text,
  /** Seller reference, `<marketplace>/<seller-id>`. Leave out if unknown. */
  seller: sellerRef.optional(),
  /** Who the buyer's contract is with: a third-party seller, or the marketplace itself. */
  sold_by: z.enum(['third-party', 'marketplace']).default('third-party'),
  /** Who stored and shipped it. `marketplace` = e.g. "Fulfilled by Amazon". */
  fulfilled_by: z.enum(['marketplace', 'seller', 'unknown']).default('unknown'),
  /** Sightings of the listing, oldest first. */
  checks: z.array(checkSchema).default([]),
  /** An earlier listing (taken down) that this one replaces. */
  relisted_from: listingRef.optional(),
  draft: z.boolean().default(false),
  notes: text.optional(),
});

// ---------------------------------------------------------------------------------------------
// data/products/<slug>.yaml
export const productSchema = z.strictObject({
  /** A neutral, descriptive name, e.g. "Black metal desk lamp sold as T1004". */
  name: text,
  category: z.enum(CATEGORIES),
  /** One or two plain sentences describing the product. */
  summary: text,
  identifiers: z
    .strictObject({
      model_codes: z.array(z.coerce.string()).default([]),
      brands: z.array(z.coerce.string()).default([]),
      eans: z.array(z.coerce.string().regex(/^\d{8,14}$/, 'EANs are 8 to 14 digits')).default([]),
    })
    .default({ model_codes: [], brands: [], eans: [] }),
  /** The photo to show on cards and at the top of the page. Defaults to the first report photo. */
  hero_photo: z.strictObject({ report: z.string().regex(REPORT_ID_RE), file: photoFile }).optional(),
  /** A report (of this product) whose `video` is shown, ready to play, at the top of the page. */
  hero_video: z.string().regex(REPORT_ID_RE, 'must be a report ID, e.g. 2026-12-10-abcd').optional(),
  /** Set when this product turns out to be a duplicate. Its page becomes a redirect. */
  merged_into: slug.optional(),
  draft: z.boolean().default(false),
});

// ---------------------------------------------------------------------------------------------
// data/reports/<YYYY>/<YYYY-MM-DD-xxxx>/report.md (front matter; the body is the account)
export const photoSchema = z.strictObject({
  /** In photos/: the full photo, or (when `sha256` is set) a small preview of it. */
  file: photoFile,
  caption: text,
  kind: z.enum(PHOTO_KINDS).default('other'),
  /** SHA-256 of the full-size photo, stored outside git (Cloudflare R2) under that name. */
  sha256: z.string().regex(/^[a-f0-9]{64}$/, 'must be a 64-character lower-case SHA-256 hex digest').optional(),
});

/** A YouTube video of the product, e.g. a test being carried out. Linked from the report, not hosted here. */
export const videoSchema = z.strictObject({
  url: webUrl.refine((u) => youTubeId(u) !== undefined, 'must be a link to one YouTube video, e.g. https://www.youtube.com/watch?v=… or https://youtu.be/…'),
  /** What the video shows. */
  caption: text,
});

export const findingSchema = z.strictObject({
  /** A code from data/hazards.yaml. */
  hazard: slug,
  /** Facts only: what was observed and how. */
  description: text,
  /** File names from this report's photos list that back up the finding. */
  photos: z.array(photoFile).default([]),
});

/** A check that found nothing wrong: the hazard was looked for, and the photos show what was seen. */
export const passedCheckSchema = z.strictObject({
  /** A code from data/hazards.yaml: what was checked for. */
  hazard: slug,
  /** Facts only: what was checked and what was seen, e.g. "BS 1363 plug, 13 A fuse, sleeved pins". */
  description: text,
  /** File names from this report's photos list that show it. At least one. */
  photos: z.array(photoFile).min(1, 'each passed check needs at least one photo'),
});

/** "No problems found" needs at least this many passed checks (and no findings). */
export const MIN_PASSED_CHECKS = 3;

export const actionSchema = z.strictObject({
  date: isoDate,
  to: z.enum(ACTION_TARGETS),
  /** Who exactly, e.g. "Amazon UK customer service" or "Citizens Advice consumer helpline". */
  organisation: text,
  channel: text.optional(),
  reference: text.optional(),
  outcome: z.enum(ACTION_OUTCOMES),
  /** Their reply, word for word. */
  quote: text.optional(),
  /** A screenshot of the reply, from this report's photos list. */
  screenshot: photoFile.optional(),
  note: text.optional(),
});

export const reportSchema = z.strictObject({
  title: text.optional(),
  /** `<marketplace>/<listing-id>` of the listing it was bought from. */
  listing: listingRef,
  purchased: isoDate.optional(),
  price_gbp: gbp.optional(),
  /** Conformity markings printed on the product or its label. */
  markings: z.array(z.enum(MARKINGS)).default([]),
  submitted: isoDate,
  /** A name or handle to credit, or "anonymous". */
  submitted_by: text.default('anonymous'),
  /** Set by a maintainer at merge. Reports stay unpublished while `pending`. */
  verification: z.enum(VERIFICATION_LEVELS).default('pending'),
  verification_note: text.optional(),
  photos: z.array(photoSchema).default([]),
  video: videoSchema.optional(),
  /** Problems found. A report with none is a "checked: no problems found" report. */
  findings: z.array(findingSchema).default([]),
  /** Checks that found nothing wrong. Never "safe": only what was looked at, on that date. */
  passed: z.array(passedCheckSchema).default([]),
  actions: z.array(actionSchema).default([]),
  draft: z.boolean().default(false),
}).superRefine((r, ctx) => {
  if (!r.findings.length && r.passed.length < MIN_PASSED_CHECKS) {
    ctx.addIssue({
      code: 'custom',
      path: ['findings'],
      message: `a report needs at least one finding, or (for "no problems found") at least ${MIN_PASSED_CHECKS} passed checks`,
    });
  }
  const found = new Set(r.findings.map((f) => f.hazard));
  const seen = new Set<string>();
  r.passed.forEach((c, i) => {
    if (found.has(c.hazard)) ctx.addIssue({ code: 'custom', path: ['passed', i, 'hazard'], message: `"${c.hazard}" is both a finding and a passed check` });
    if (seen.has(c.hazard)) ctx.addIssue({ code: 'custom', path: ['passed', i, 'hazard'], message: `"${c.hazard}" is listed twice` });
    seen.add(c.hazard);
  });
});

// ---------------------------------------------------------------------------------------------
// data/hazards.yaml (maintainers only)
export const hazardSchema = z.strictObject({
  id: slug,
  title: text,
  severity: z.enum(SEVERITIES),
  /** One sentence for badges and cards. */
  summary: text,
  /** Light Markdown: paragraphs, lists, **bold**, [links](url). */
  why_dangerous: text,
  how_to_check: text,
  /**
   * The same check, worded for when it passes ("Earth wire connected to the earth pin"), and what a
   * photo of a pass shows. Left off hazards a photo can't rule out (overheating, a fake marking):
   * those can't be passed checks in a "no problems found" report.
   */
  check: z.strictObject({ title: text, how: text }).optional(),
  /** What a buyer finds, in a few words: a row of the results table in the "Check your product" guide. */
  found: text.optional(),
  /** The photos this finding needs: a row of the table in the evidence standard. */
  evidence_photos: text.optional(),
  /**
   * Questions people search for about this hazard, worded as they'd ask them, each with a short
   * answer (light Markdown). Shown on the hazard's page under "Common questions".
   */
  questions: z.array(z.strictObject({ q: text, a: text })).default([]),
  regulations: z.array(slug).default([]),
});

// ---------------------------------------------------------------------------------------------
// data/severities.yaml, data/verification-levels.yaml and data/categories.yaml (maintainers only): what each level is
// called and means. One entry for every level the schema allows (checked by `npm run validate`).
export const severitySchema = z.strictObject({
  id: z.enum(SEVERITIES),
  label: text,
  /** One sentence, shown under the label. */
  explained: text,
});
export const categorySchema = z.strictObject({
  id: z.enum(CATEGORIES),
  label: text,
});
export const verificationLevelSchema = z.strictObject({
  id: z.enum(VERIFICATION_LEVELS),
  label: text,
  /** One sentence, shown on badges and in the methodology. */
  explained: text,
});

// ---------------------------------------------------------------------------------------------
// data/regulations.yaml (maintainers only)
export const regulationSchema = z.strictObject({
  id: slug,
  title: text,
  short_title: text,
  kind: z.enum(['legislation', 'standard', 'guidance']),
  jurisdiction: text,
  url: webUrl.optional(),
  /** Plain English, light Markdown. */
  summary: text,
  /**
   * When this summary (and any phone numbers) was last checked against the official source:
   * YYYY-MM-DD, or YYYY-MM when only the month is known. Shown as "last checked" on every page
   * that names this source.
   */
  checked: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/, 'must be YYYY-MM-DD or YYYY-MM'),
  /** Helpline numbers, for guidance from an advice service. */
  phones: z.array(z.strictObject({ number: text, note: text.optional() })).default([]),
});

// ---------------------------------------------------------------------------------------------
// data/responses/<YYYY-MM-DD-who>.md: right of reply. The body is the response, word for word.
export const responseSchema = z.strictObject({
  /** Who sent it, as they describe themselves, e.g. "Example Trading Ltd (the seller)". */
  from: text,
  role: z.enum(['seller', 'marketplace', 'manufacturer', 'importer', 'other']),
  received: isoDate,
  /** A maintainer confirmed it really came from them (e.g. from their official address). */
  verified_sender: z.boolean().default(false),
  about: z
    .strictObject({
      products: z.array(slug).default([]),
      listings: z.array(listingRef).default([]),
      sellers: z.array(sellerRef).default([]),
      marketplaces: z.array(slug).default([]),
    })
    .refine((a) => a.products.length + a.listings.length + a.sellers.length + a.marketplaces.length > 0, {
      message: 'say what the response is about: at least one product, listing, seller or marketplace',
    }),
});

// ---------------------------------------------------------------------------------------------
// data/corrections.yaml: the public corrections log.
export const correctionSchema = z.strictObject({
  id: z.string().regex(/^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/, 'must be YYYY-MM-DD-short-name'),
  date: isoDate,
  /** What was wrong and what changed, in one or two sentences. */
  summary: text,
  products: z.array(slug).default([]),
  reports: z.array(z.string().regex(REPORT_ID_RE)).default([]),
});

export type Marketplace = z.output<typeof marketplaceSchema>;
export type Response = z.output<typeof responseSchema>;
export type Correction = z.output<typeof correctionSchema>;
export type Seller = z.output<typeof sellerSchema>;
export type Check = z.output<typeof checkSchema>;
export type Listing = z.output<typeof listingSchema>;
export type Product = z.output<typeof productSchema>;
export type Photo = z.output<typeof photoSchema>;
export type Finding = z.output<typeof findingSchema>;
export type PassedCheck = z.output<typeof passedCheckSchema>;
export type Action = z.output<typeof actionSchema>;
export type Report = z.output<typeof reportSchema>;
export type Hazard = z.output<typeof hazardSchema>;
export type Regulation = z.output<typeof regulationSchema>;
export type SeverityEntry = z.output<typeof severitySchema>;
export type VerificationLevelEntry = z.output<typeof verificationLevelSchema>;
export type CategoryEntry = z.output<typeof categorySchema>;

/** Every collection, its schema and where its files live (relative to the data directory). */
export const COLLECTIONS = {
  marketplaces: { schema: marketplaceSchema, pattern: 'marketplaces/*.yaml' },
  sellers: { schema: sellerSchema, pattern: 'sellers/*/*.yaml' },
  listings: { schema: listingSchema, pattern: 'listings/*/*.yaml' },
  products: { schema: productSchema, pattern: 'products/*.yaml' },
  reports: { schema: reportSchema, pattern: 'reports/*/*/report.md' },
  hazards: { schema: hazardSchema, pattern: 'hazards.yaml' },
  regulations: { schema: regulationSchema, pattern: 'regulations.yaml' },
  responses: { schema: responseSchema, pattern: 'responses/*.md' },
  corrections: { schema: correctionSchema, pattern: 'corrections.yaml' },
  severities: { schema: severitySchema, pattern: 'severities.yaml' },
  'verification-levels': { schema: verificationLevelSchema, pattern: 'verification-levels.yaml' },
  categories: { schema: categorySchema, pattern: 'categories.yaml' },
} as const;

/** Collections stored as one YAML list in a single file. */
export const LIST_COLLECTIONS = new Set<CollectionName>(['hazards', 'regulations', 'corrections', 'severities', 'verification-levels', 'categories']);
/** Collections stored as Markdown with YAML front matter. */
export const MARKDOWN_COLLECTIONS = new Set<CollectionName>(['reports', 'responses']);
export type CollectionName = keyof typeof COLLECTIONS;
