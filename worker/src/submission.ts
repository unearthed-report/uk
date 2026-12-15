/**
 * A web submission → the same files `npm run new:report` writes. Pure apart from `repo.read`,
 * so it can be tested without GitHub.
 */
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { parseListingUrl } from '../../src/lib/marketplaces.ts';
import { ACTION_OUTCOMES, ACTION_TARGETS, CATEGORIES, MARKINGS, MIN_PASSED_CHECKS, PHOTO_KINDS } from '../../src/lib/schema.ts';
import { photoFileName, productSlug, scaffold, slugify, type ScaffoldInput } from '../../scripts/lib/scaffold.ts';
import type { WorkerData } from '../../scripts/lib/worker-data.ts';
import type { ProductMatch } from '../../src/lib/product-match.ts';
import { youTube, youTubeId } from '../../src/lib/youtube.ts';
import { MAX_PHOTOS } from '../../src/lib/photo-limits.ts';
import { mdText } from './markdown.ts';
import type { Session } from './tokens.ts';

export const LIMITS = {
  photos: MAX_PHOTOS,
  /** Matches the validator's PHOTO_LIMITS.maxBytes. The browser shrinks photos well below this. */
  photoBytes: 1_000_000,
  /** The small copy kept in git (512px; older ones 640px). */
  previewBytes: 250_000,
};

const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\n\r]*$/, 'must be one line');
const para = (max: number) => z.string().trim().max(max);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');
const check = (what: string) =>
  z.strictObject({
    hazard: z.string(),
    description: para(4000).min(1, `describe what you saw or measured for each ${what}`),
    /** Indexes into `photos`. */
    photos: z.array(z.number().int().nonnegative()).min(1, `each ${what} needs at least one photo that shows it`).max(LIMITS.photos),
  });

export const submissionSchema = z.strictObject({
  listingUrl: z.string().trim().max(2000).pipe(z.url()),
  /** Required when the listing isn't recorded yet. */
  listing: z
    .strictObject({
      title: line(400),
      soldBy: z.enum(['third-party', 'marketplace']),
      fulfilledBy: z.enum(['marketplace', 'seller', 'unknown']),
      sellerName: line(200).optional(),
      sellerId: z.string().trim().regex(/^[A-Za-z0-9._-]{1,40}$/).optional(),
      /** From the seller's profile page. */
      sellerBusinessName: line(300).optional(),
      sellerBusinessAddress: line(500).optional(),
      sellerNotes: line(500).optional(),
    })
    .optional(),
  product: z
    .strictObject({
      name: line(120),
      category: z.enum(CATEGORIES),
      summary: line(300),
      modelCodes: z.array(line(40)).max(20).default([]),
      brands: z.array(line(60)).max(20).default([]),
      eans: z.array(z.string().regex(/^\d{8,14}$/)).max(10).default([]),
    })
    .optional(),
  /**
   * A new listing of a product already on Unearthed (the submitter picked it from the suggestions):
   * its slug. Then `product` isn't needed.
   */
  existingProduct: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'not a product slug').max(120).optional(),
  purchased: isoDate.optional(),
  priceGbp: z.number().nonnegative().max(100_000).optional(),
  markings: z.array(z.enum(MARKINGS)).max(MARKINGS.length).default([]),
  findings: z.array(check('problem')).max(20).default([]),
  /** Checks that found nothing wrong. With no findings, this is a "checked: no problems found" report. */
  passed: z.array(check('check')).max(20).default([]),
  photos: z.array(z.strictObject({ caption: line(500), kind: z.enum(PHOTO_KINDS) })).max(LIMITS.photos).default([]),
  /** Index into `photos`: the new product's main photo. Ignored unless this submission creates the product. */
  heroPhoto: z.number().int().nonnegative().optional(),
  /** One YouTube video. Only its ID is kept; the report gets a clean link rebuilt from it. */
  video: z
    .strictObject({
      url: line(2000).refine((u) => youTubeId(u) !== undefined, 'must be a link to one YouTube video'),
      caption: line(500),
    })
    .optional(),
  actions: z
    .array(
      z.strictObject({
        date: isoDate,
        to: z.enum(ACTION_TARGETS),
        organisation: line(200),
        outcome: z.enum(ACTION_OUTCOMES),
        reference: line(100).optional(),
        quote: para(4000).optional(),
      }),
    )
    .max(20)
    .default([]),
  /** Required with findings; optional ("anything else to add?") for a "no problems found" report. */
  account: para(20_000).default(''),
  /** "github" to be credited by GitHub username, otherwise "anonymous". */
  credit: z.enum(['github', 'anonymous']).default('anonymous'),
  confirmPublic: z.literal(true, { error: 'please confirm you understand the submission is public' }),
})
  .refine((s) => s.findings.length > 0 || s.passed.length >= MIN_PASSED_CHECKS, {
    error: `choose at least one problem, or (if you found none) at least ${MIN_PASSED_CHECKS} checks you made`,
    path: ['findings'],
  })
  .refine((s) => s.findings.length === 0 || s.account.length > 0, { error: 'tell us in your own words what happened', path: ['account'] });
export type Submission = z.output<typeof submissionSchema>;

export class SubmissionError extends Error {
  constructor(
    readonly code: 'invalid' | 'unknown-listing' | 'needs-listing-details',
    message: string,
  ) {
    super(message);
  }
}

export interface RepoReader {
  /** Path relative to the repository root; null when the file doesn't exist. */
  read(path: string): Promise<string | null>;
}

export interface ListingLookup {
  marketplace: string;
  marketplaceName: string;
  listingId: string;
  canonicalUrl: string;
  /** Set when the listing is already recorded. */
  existing?: { product: string; productName?: string };
}

export async function lookupListing(url: string, data: WorkerData, repo: RepoReader, dataPath: string): Promise<ListingLookup> {
  const r = parseListingUrl(url, data.marketplaces);
  if (!r.ok) throw new SubmissionError('unknown-listing', r.message);
  const mp = data.marketplaces.find((m) => m.id === r.marketplace)!;
  const out: ListingLookup = { marketplace: r.marketplace, marketplaceName: mp.data.name, listingId: r.id, canonicalUrl: r.canonicalUrl };
  const listingYaml = await repo.read(`${dataPath}/listings/${r.marketplace}/${r.id}.yaml`);
  if (listingYaml) {
    const product = String((parseYaml(listingYaml) as { product?: unknown })?.product ?? '');
    const productYaml = product ? await repo.read(`${dataPath}/products/${product}.yaml`) : null;
    const productName = productYaml ? (parseYaml(productYaml) as { name?: string })?.name : undefined;
    out.existing = { product, ...(productName && { productName }) };
  }
  return out;
}

export interface Plan {
  reportId: string;
  /** Text files, paths relative to the repository root. */
  files: { path: string; content: string }[];
  /** Photo file paths, in the order the photos were sent. */
  photoPaths: string[];
  /** Captions, in the same order. */
  photoCaptions: string[];
  /** The report's video: its clean YouTube link and caption. */
  video?: { url: string; caption: string };
  title: string;
  lookup: ListingLookup;
  /** True for a "checked: no problems found" report. */
  noProblems: boolean;
  /** The product the report goes under, and whether this submission creates it. */
  product: { slug: string; isNew: boolean; /** Index into the photos: the new product's main photo. */ heroPhoto?: number };
}

/** Checks that need nothing but the form and the bundled data, so they can run before queueing. */
export function checkSubmission(input: Submission, data: WorkerData): void {
  const hazardIds = new Set(data.hazards.map((h) => h.id));
  const all = [...input.findings, ...input.passed];
  for (const f of all) {
    if (!hazardIds.has(f.hazard)) throw new SubmissionError('invalid', `unknown problem "${f.hazard}"`);
    for (const i of f.photos) if (i >= input.photos.length) throw new SubmissionError('invalid', `a check refers to photo ${i + 1}, which wasn't sent`);
  }
  if (input.heroPhoto !== undefined && input.heroPhoto >= input.photos.length) {
    throw new SubmissionError('invalid', `the main photo is photo ${input.heroPhoto + 1}, which wasn't sent`);
  }
  const checkable = new Set(data.hazards.filter((h) => h.check).map((h) => h.id));
  for (const c of input.passed) if (!checkable.has(c.hazard)) throw new SubmissionError('invalid', `"${c.hazard}" can't be a passed check`);
  if (new Set(all.map((f) => f.hazard)).size !== all.length) throw new SubmissionError('invalid', 'each problem can only be listed once, as found or as checked');
  if (!parseListingUrl(input.listingUrl, data.marketplaces).ok) throw new SubmissionError('unknown-listing', 'That isn’t a listing link we recognise.');
}

export async function planSubmission(
  input: Submission,
  user: Session,
  ctx: {
    data: WorkerData;
    repo: RepoReader;
    dataPath: string;
    today: string;
    suffix: string;
    /** SHA-256 of each full-size photo, stored outside git; the files in git are then previews. */
    photoHashes?: string[];
  },
): Promise<Plan> {
  checkSubmission(input, ctx.data);

  const lookup = await lookupListing(input.listingUrl, ctx.data, ctx.repo, ctx.dataPath);
  const photoNames = input.photos.map((p, i) => photoFileName(i, p.kind, p.caption));
  const answers: ScaffoldInput = {
    today: ctx.today,
    suffix: ctx.suffix,
    marketplace: lookup.marketplace,
    listingId: lookup.listingId,
    listingUrl: lookup.canonicalUrl,
    product: { slug: lookup.existing?.product ?? '' },
    report: {
      ...(input.purchased && { purchased: input.purchased }),
      ...(input.priceGbp !== undefined && { priceGbp: input.priceGbp }),
      markings: input.markings,
      findings: input.findings.map((f) => ({ hazard: f.hazard, description: f.description, photos: f.photos.map((i) => photoNames[i]!) })),
      passed: input.passed.map((f) => ({ hazard: f.hazard, description: f.description, photos: f.photos.map((i) => photoNames[i]!) })),
      photos: input.photos.map((p, i) => ({
        file: photoNames[i]!,
        caption: p.caption,
        kind: p.kind,
        ...(ctx.photoHashes?.[i] && { sha256: ctx.photoHashes[i] }),
      })),
      ...(input.video && { video: { url: youTube.watch(youTubeId(input.video.url)!), caption: input.video.caption } }),
      actions: input.actions.map((a) => ({ ...a, ...(a.quote ? { quote: a.quote } : {}) })),
      account: input.account,
      submittedBy: input.credit === 'github' ? `@${user.login}` : 'anonymous',
    },
  };

  let title: string;
  if (lookup.existing) {
    answers.existingListing = true;
    title = lookup.existing.productName ?? lookup.existing.product;
  } else {
    if (!input.listing || (!input.product && !input.existingProduct)) {
      throw new SubmissionError('needs-listing-details', "This listing isn't recorded yet, so we need its title, seller and a short product description.");
    }
    const l = input.listing;
    answers.newListing = { title: l.title, soldBy: l.soldBy, fulfilledBy: l.fulfilledBy };
    if (l.soldBy === 'third-party' && l.sellerName) {
      const native = (l.sellerId || slugify(l.sellerName) || 'seller').replace(/[^A-Za-z0-9._-]/g, '-');
      const id = `${lookup.marketplace}/${native}`;
      const exists = (await ctx.repo.read(`${ctx.dataPath}/sellers/${id}.yaml`)) !== null;
      answers.seller = exists
        ? { id }
        : {
            id,
            create: {
              name: l.sellerName,
              ...(l.sellerId && { marketplaceSellerId: l.sellerId }),
              ...(l.sellerBusinessName && { businessName: l.sellerBusinessName }),
              ...(l.sellerBusinessAddress && { businessAddress: l.sellerBusinessAddress }),
              ...(l.sellerNotes && { notes: l.sellerNotes }),
            },
          };
    }
    if (input.existingProduct) {
      const yaml = await ctx.repo.read(`${ctx.dataPath}/products/${input.existingProduct}.yaml`);
      if (yaml === null) throw new SubmissionError('invalid', 'The product you chose isn’t on Unearthed any more. Choose “a different product” and describe it.');
      answers.product = { slug: input.existingProduct };
      title = (parseYaml(yaml) as { name?: string } | null)?.name ?? input.existingProduct;
    } else {
      const p = input.product!;
      const first = productSlug({ brands: p.brands, modelCodes: p.modelCodes, title: l.title }, () => false, ctx.suffix);
      const taken = (await ctx.repo.read(`${ctx.dataPath}/products/${first}.yaml`)) !== null;
      const slug = taken ? `${first}-${ctx.suffix}` : first;
      const heroPhoto = input.heroPhoto !== undefined ? photoNames[input.heroPhoto] : undefined;
      answers.product = {
        slug,
        create: { name: p.name, category: p.category, summary: p.summary, modelCodes: p.modelCodes, brands: p.brands, eans: p.eans, ...(heroPhoto && { heroPhoto }) },
      };
      title = p.name;
    }
  }

  const { files, reportId, reportDir } = scaffold(answers);
  return {
    reportId,
    files: files.map((f) => ({ path: `${ctx.dataPath}/${f.path}`, content: f.content })),
    photoPaths: photoNames.map((n) => `${ctx.dataPath}/${reportDir}/photos/${n}`),
    photoCaptions: input.photos.map((p) => p.caption),
    ...(answers.report.video && { video: answers.report.video }),
    title,
    lookup,
    noProblems: input.findings.length === 0,
    product: {
      slug: answers.product.slug,
      isNew: !!answers.product.create,
      ...(answers.product.create?.heroPhoto && { heroPhoto: input.heroPhoto }),
    },
  };
}

export function pullRequestBody(plan: Plan, user: Session, siteUrl: string, photoUrls: string[] = [], matches: ProductMatch[] = []): string {
  const { lookup } = plan;
  const kind = lookup.existing ? 'Adds a report to' : plan.product.isNew ? 'New product' : 'New listing of an existing product (chosen by the submitter)';
  const others = matches.filter((m) => m.slug !== plan.product.slug);
  const hints = others.length
    ? `\n### Possibly the same product\nAlready on Unearthed, judged by model codes, EANs, brands and title words (and, when AI was available, a similar description). If it's the same design, point the listing's \`product:\` at it and drop the new product file.\n\n${others
        .map((m) => `- [${mdText(m.name)}](${m.page}) (\`${m.slug}\`): ${mdText(m.reasons.join('; '))}`)
        .join('\n')}\n`
    : '';
  const gallery = photoUrls.length
    ? `\n### Photos\nFull size (the files in this pull request are small previews; the full images are stored by their SHA-256):\n\n${photoUrls
        .map((u, i) => `${i + 1}. [${mdText(plan.photoCaptions[i] ?? `Photo ${i + 1}`)}](${u})${i === plan.product.heroPhoto ? ' (chosen as the product’s main photo)' : ''}`)
        .join('\n')}\n`
    : '';
  const video = plan.video
    ? `\n### Video\n[${mdText(plan.video.caption)}](${plan.video.url}) on YouTube. Watch all of it, with the sound on. To show it on the product's page, add \`hero_video: ${plan.reportId}\` to the product file.\n`
    : '';
  const checked = plan.noProblems
    ? `
**Checked: no problems found.** The submitter found nothing wrong. This goes in the "Checked" section, stays out of every count of problems, and doesn't name the seller. It is not a safety certificate.
`
    : '';
  return `New evidence submitted through the website by @${user.login}.
${checked}
- **Listing:** ${lookup.marketplaceName} ${lookup.listingId} — ${lookup.canonicalUrl}
- **${kind}:** ${mdText(plan.title)}${plan.product.isNew ? '' : ` (\`${plan.product.slug}\`)`}
- **Report:** \`${plan.reportId}\` (verification: pending)

The photos were re-encoded in the submitter's browser and their metadata stripped again by the submission service.
${gallery}${video}${hints}
### Maintainer checklist
- [ ] Photos${plan.video ? ' and the video' : ''} show what the ${plan.noProblems ? 'passed checks' : 'findings'} say, and nothing private (names, addresses, order numbers, faces, house interiors)
- [ ] Findings are facts, not opinions; the account follows the [evidence standard](${siteUrl})
- [ ] Not a duplicate product (if it is, point the listing at the existing product)
- [ ] Once checked, comment \`/verify\` (sets \`verification: reviewed\`; add a note after it if useful), then merge when CI passes

@${user.login}: a maintainer may ask questions here. You can also edit the files in this pull request.
`;
}
