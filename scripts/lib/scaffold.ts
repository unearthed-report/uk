/**
 * Builds the files for a new report (and, when needed, a new listing, seller and product).
 * Pure: takes answers, returns files. scripts/new-report.ts asks the questions and writes them.
 */
import { stringify } from 'yaml';
import type { z } from 'zod';
import type { Category, Listing, actionSchema, photoSchema } from '../../src/lib/schema.ts';

export type ScaffoldPhoto = z.input<typeof photoSchema> & { kind: NonNullable<z.input<typeof photoSchema>['kind']> };
export type ScaffoldAction = z.input<typeof actionSchema>;

export interface ScaffoldInput {
  today: string;
  /** Random suffix for the report ID (4+ lower-case letters/digits). */
  suffix: string;
  marketplace: string;
  listingId: string;
  listingUrl: string;
  /** Set when the listing file already exists; nothing about the listing is written. */
  existingListing?: boolean;
  newListing?: {
    title: string;
    soldBy: Listing['sold_by'];
    fulfilledBy: Listing['fulfilled_by'];
  };
  /** Existing seller ID (`<marketplace>/<id>`) or a new one to create. */
  seller?: { id: string; create?: { name: string; marketplaceSellerId?: string; businessName?: string; businessAddress?: string; notes?: string } };
  product: {
    slug: string;
    /** `heroPhoto`: the file name of one of this report's photos, shown on cards and at the top of the product's page. */
    create?: { name: string; category: Category; summary: string; modelCodes: string[]; brands: string[]; eans?: string[]; heroPhoto?: string };
  };
  report: {
    purchased?: string;
    priceGbp?: number;
    markings: string[];
    /** One per hazard found. A blank description becomes a TODO for the contributor to fill in. */
    findings: { hazard: string; description?: string; photos?: string[] }[];
    /** Checks that found nothing wrong. With no findings, at least 3 make a "no problems found" report. */
    passed?: { hazard: string; description: string; photos: string[] }[];
    photos?: ScaffoldPhoto[];
    /** One YouTube video. */
    video?: { url: string; caption: string };
    actions?: ScaffoldAction[];
    /** The contributor's account (the report body). Blank becomes a TODO. */
    account?: string;
    submittedBy: string;
  };
}

export interface ScaffoldFile {
  path: string; // relative to the data directory
  content: string;
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

/**
 * A product's file name, from what identifies it rather than from a typed description:
 * brand + model code ("luxvista-lst-cl-w02-bs"), else the start of the listing title (plus the model code if known).
 * Adds `-<suffix>` if the slug is taken.
 */
export function productSlug(p: { brands: string[]; modelCodes: string[]; title: string }, taken: (slug: string) => boolean, suffix: string): string {
  const titleWords = (n: number) => (p.title.split(/\s*[,|–—(]\s*/)[0] ?? '').split(/\s+/).slice(0, n).join(' ');
  const model = p.modelCodes[0];
  const words = model ? (p.brands[0] ? `${p.brands[0]} ${model}` : `${titleWords(4)} ${model}`) : titleWords(6);
  const slug = slugify(words) || `product-${suffix}`;
  return taken(slug) ? `${slug}-${suffix}` : slug;
}

/** `01-plug-no-earth-wire.jpg`: numbered so they sort in the order taken, named so they're findable. */
export function photoFileName(index: number, kind: string, caption: string): string {
  const words = slugify(caption).split('-').slice(0, 5).join('-').slice(0, 40).replace(/-+$/, '');
  return `${String(index + 1).padStart(2, '0')}-${[kind, words].filter(Boolean).join('-')}.jpg`;
}

export const TODO_DESCRIPTION = 'TODO: what you saw or measured, in plain facts.';
export const TODO_ACCOUNT = `TODO: In your own words: what you bought, what you found, and what happened when you reported it.
Stick to facts you can show. See the evidence standard: /guides/evidence-standard/`;
/** The account of a "no problems found" report when the buyer had nothing to add. */
export const NO_PROBLEMS_ACCOUNT = 'I made the checks listed above and found no problems.';

export function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 6).padEnd(4, '0');
}

const yaml = (data: unknown) => stringify(data, { lineWidth: 100 });

export function scaffold(input: ScaffoldInput): { files: ScaffoldFile[]; reportId: string; reportDir: string } {
  const files: ScaffoldFile[] = [];
  const reportId = `${input.today}-${input.suffix}`;
  const year = input.today.slice(0, 4);
  const reportDir = `reports/${year}/${reportId}`;

  if (input.product.create) {
    const p = input.product.create;
    files.push({
      path: `products/${input.product.slug}.yaml`,
      content: yaml({
        name: p.name,
        category: p.category,
        summary: p.summary,
        identifiers: { model_codes: p.modelCodes, brands: p.brands, eans: p.eans ?? [] },
        ...(p.heroPhoto && { hero_photo: { report: reportId, file: p.heroPhoto } }),
      }),
    });
  }

  if (input.seller?.create) {
    const s = input.seller.create;
    files.push({
      path: `sellers/${input.seller.id}.yaml`,
      content: yaml({
        name: s.name,
        ...(s.marketplaceSellerId && { marketplace_seller_id: s.marketplaceSellerId }),
        ...(s.businessName && { business_name: s.businessName }),
        ...(s.businessAddress && { business_address: s.businessAddress }),
        ...(s.notes && { notes: s.notes }),
      }),
    });
  }

  if (!input.existingListing) {
    const l = input.newListing;
    if (!l) throw new Error('newListing is required when the listing does not exist yet');
    files.push({
      path: `listings/${input.marketplace}/${input.listingId}.yaml`,
      content: yaml({
        product: input.product.slug,
        url: input.listingUrl,
        title_as_listed: l.title,
        ...(input.seller && { seller: input.seller.id }),
        sold_by: l.soldBy,
        fulfilled_by: l.fulfilledBy,
        checks: [{ date: input.today, status: 'live' }],
      }),
    });
  }

  const r = input.report;
  const front = {
    listing: `${input.marketplace}/${input.listingId}`,
    ...(r.purchased && { purchased: r.purchased }),
    ...(r.priceGbp !== undefined && { price_gbp: r.priceGbp }),
    markings: r.markings,
    submitted: input.today,
    submitted_by: r.submittedBy || 'anonymous',
    verification: 'pending',
    photos: (r.photos ?? []).map((p) => ({ file: p.file, caption: p.caption, kind: p.kind, ...(p.sha256 && { sha256: p.sha256 }) })),
    ...(r.video && { video: { url: r.video.url, caption: r.video.caption } }),
    findings: r.findings.map((f) => ({
      hazard: f.hazard,
      description: f.description?.trim() || TODO_DESCRIPTION,
      photos: f.photos ?? [],
    })),
    ...(r.passed?.length && { passed: r.passed.map((f) => ({ ...f, description: f.description.trim() || TODO_DESCRIPTION })) }),
    actions: r.actions ?? [],
  };
  // A "no problems found" report's account is optional: the checks say it all.
  const body = `${r.account?.trim() || (r.findings.length ? TODO_ACCOUNT : NO_PROBLEMS_ACCOUNT)}\n`;
  let help = '';
  if (!r.photos?.length) {
    help += `# Photos: copy them into photos/ in this folder, run
#   npm run images:normalise -- data/${reportDir}/photos
# and list each one under photos: with a caption, e.g.
#   - { file: 03-plug-opened.jpg, caption: The plug opened. Nothing is connected to the earth terminal., kind: plug }
# Then add the file names to each finding's photos: list.
`;
  }
  if (!r.actions?.length) {
    help += `# Who you told: add an entry under actions: for each report you made, e.g.
#   - { date: ${input.today}, to: marketplace, organisation: Amazon UK customer service, outcome: declined, quote: 'their reply word for word' }
`;
  }
  files.push({ path: `${reportDir}/report.md`, content: `---\n${help}${yaml(front)}---\n\n${body}` });

  return { files, reportId, reportDir };
}
