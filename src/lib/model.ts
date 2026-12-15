/**
 * Turns parsed entries into a linked graph (products ↔ listings ↔ reports ↔ marketplaces ↔
 * sellers ↔ hazards) with metrics attached, and decides what is public.
 *
 * Pure: the site (via astro:content) and the Node scripts (via fs-data) both feed it.
 */
import {
  type Action,
  type Correction,
  type Hazard,
  type Listing,
  type Marketplace,
  type Photo,
  type Product,
  type Regulation,
  type Report,
  type Response,
  type Seller,
  type Severity,
  type SeverityEntry,
  type Verification,
  type VerificationLevelEntry,
  type CategoryEntry,
  SEVERITIES,
  VERIFICATION_LEVELS,
} from './schema.ts';
import { youTube, youTubeId } from './youtube.ts';
import { CHECK_CURRENT_DAYS } from './check-age.ts';
import { listingMetrics, minDate, median, type ListingMetrics, daysBetween } from './metrics.ts';

export interface Entry<T> {
  id: string;
  data: T;
  body?: string;
  filePath?: string;
}

export interface ParsedData {
  marketplaces: Entry<Marketplace>[];
  sellers: Entry<Seller>[];
  listings: Entry<Listing>[];
  products: Entry<Product>[];
  reports: Entry<Report>[];
  hazards: Entry<Hazard>[];
  regulations: Entry<Regulation>[];
  responses: Entry<Response>[];
  corrections: Entry<Correction>[];
  /** Labels and explanations: read by src/lib/format.ts (via levels.ts), not the model. */
  severities: Entry<SeverityEntry>[];
  'verification-levels': Entry<VerificationLevelEntry>[];
  categories: Entry<CategoryEntry>[];
}

export interface ModelOptions {
  /** Include drafts and unreviewed reports (dev server, previews). */
  showDrafts: boolean;
  /** YYYY-MM-DD the counters are computed for. */
  today: string;
}

export interface PhotoRef extends Photo {
  reportId: string;
  /** Path relative to the data directory, e.g. reports/2026/2026-11-20-ab12/photos/01.jpg */
  path: string;
}

export interface RegulationView {
  id: string;
  data: Regulation;
  hazards: HazardView[];
}

export interface HazardView {
  id: string;
  data: Hazard;
  regulations: RegulationView[];
  products: ProductView[];
}

/** How a hazard reads as a check that passed: "Plug marked BS 1363", not "Plug does not meet BS 1363". */
export const checkTitle = (h: Pick<HazardView, 'data'>) => h.data.check?.title ?? h.data.title;
/** "No earth connection" → "no earth connection" (but "UKCA…" stays as it is). */
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
/**
 * A hazard as said about a product: "Reported: no earth connection". Findings rest on what
 * buyers reported and photographed, not on tests, so against a product or seller a hazard is
 * always worded as reported. The plain title is for the hazard explainer pages.
 */
export const reportedTitle = (h: Pick<HazardView, 'data'>) => `Reported: ${lowerFirst(h.data.title)}`;
/** "reported no earth connection", for use inside a sentence. */
export const reportedPhrase = (h: Pick<HazardView, 'data'>) => `reported ${lowerFirst(h.data.title)}`;

export interface FindingView {
  hazard: HazardView;
  description: string;
  photos: PhotoRef[];
}

export interface ActionView extends Action {
  screenshotPhoto?: PhotoRef;
}

/** A report's YouTube video. `watch` is rebuilt from the ID, so the page links nothing else. */
export interface VideoRef {
  reportId: string;
  /** The YouTube video ID. */
  id: string;
  caption: string;
  watch: string;
}

export interface ReportView {
  id: string;
  year: string;
  data: Report;
  body: string;
  title: string;
  listing: ListingView;
  product: ProductView;
  photos: PhotoRef[];
  video?: VideoRef;
  findings: FindingView[];
  /** Checks that found nothing wrong. */
  passed: FindingView[];
  /** No findings: a "checked: no problems found" report. */
  noProblems: boolean;
  /** When the product was checked: the purchase date if given, else the submission date. */
  checkedOn: string;
  actions: ActionView[];
  public: boolean;
  draft: boolean;
}

export interface ResponseView {
  id: string;
  data: Response;
  body: string;
}

export interface CorrectionView {
  id: string;
  data: Correction;
  products: ProductView[];
}

export interface MarketplaceStats {
  products: number;
  listings: number;
  liveListings: number;
  liveAfterReport: number;
  removedListings: number;
  reports: number;
  safetyReportsToMarketplace: number;
  refusedReports: number;
  ignoredReports: number;
  medianDaysToRemoval?: number;
}

export interface QuoteView {
  date: string;
  quote: string;
  outcome: Action['outcome'];
  organisation: string;
  report: ReportView;
  product: ProductView;
}

export interface MarketplaceView {
  id: string;
  data: Marketplace;
  listings: ListingView[];
  products: ProductView[];
  reports: ReportView[];
  sellers: SellerView[];
  stats: MarketplaceStats;
  quotes: QuoteView[];
  responses: ResponseView[];
}

export interface SellerView {
  id: string;
  marketplaceId: string;
  nativeId: string;
  data: Seller;
  marketplace: MarketplaceView;
  listings: ListingView[];
  products: ProductView[];
  sameAs: SellerView[];
  responses: ResponseView[];
  public: boolean;
}

export interface ListingView {
  id: string;
  marketplaceId: string;
  nativeId: string;
  data: Listing;
  marketplace: MarketplaceView;
  seller?: SellerView;
  product: ProductView;
  /** Public reports only, both kinds. */
  reports: ReportView[];
  /** Public reports that found problems. */
  problemReports: ReportView[];
  /** At least one public report found problems. Only these count anywhere problems are counted. */
  hasProblems: boolean;
  /** The latest public "no problems found" report, and whether it's recent enough to count. */
  lastChecked?: { date: string; report: ReportView; current: boolean };
  /** Reported with problems, then a later check found none: the date of that check. */
  fixedSince?: string;
  hazards: HazardView[];
  firstReported?: string;
  metrics: ListingMetrics;
  relistedFrom?: ListingView;
  public: boolean;
  draft: boolean;
}

/** A listing reported with problems that was on sale when last checked, and not found fixed since. */
export const problemOnSale = (l: ListingView): boolean => l.hasProblems && l.metrics.status === 'live' && !l.fixedSince;

export type ProductStatus = 'on-sale' | 'removed' | 'unknown';

export interface TimelineEvent {
  date: string;
  kind: 'purchased' | 'action' | 'check' | 'submitted';
  title: string;
  detail?: string;
  quote?: string;
  outcome?: Action['outcome'] | Listing['checks'][number]['status'];
  report?: ReportView;
  listing?: ListingView;
}

/** "problems": at least one listing was reported with problems. "checked": only "no problems found" reports. */
export type ProductKind = 'problems' | 'checked';

export interface ProductView {
  id: string;
  data: Product;
  kind: ProductKind;
  /** Public listings only. */
  listings: ListingView[];
  /** Public reports only. */
  reports: ReportView[];
  hazards: HazardView[];
  worstSeverity?: Severity;
  marketplaces: MarketplaceView[];
  sellers: SellerView[];
  status: ProductStatus;
  firstReported?: string;
  /** Earliest first-report date among listings that are still live. */
  onSaleSince?: string;
  daysOnSaleSinceReported?: number;
  verification: Verification;
  heroPhoto?: PhotoRef;
  /** The video of the report named by `hero_video`, when that report is public and has one. */
  heroVideo?: VideoRef;
  timeline: TimelineEvent[];
  /** Right-of-reply responses about this product, its listings or its sellers. */
  responses: ResponseView[];
  corrections: CorrectionView[];
  public: boolean;
  draft: boolean;
}

export interface SiteStats {
  /** Products with problems (the "checked" ones are counted separately). */
  products: number;
  listings: number;
  /**
   * Listings with problems that were on sale when last checked and not since found fixed
   * (`problemOnSale`, as the marketplace counts). Narrower than a product's "on sale" status and
   * "N still on sale", which describe every listing of the product, fixed or not.
   */
  liveListings: number;
  /** Of those, the ones already reported to the marketplace or Trading Standards. */
  liveAfterReport: number;
  marketplaces: number;
  reports: number;
  sellers: number;
  /** Products with only "no problems found" reports. */
  checkedProducts: number;
  /** Listings reported with problems that a later check found fixed. */
  fixedListings: number;
}

export interface Model {
  options: ModelOptions;
  /** Without the test shop. */
  marketplaces: MarketplaceView[];
  /** The test shop (`test: true`): only its link rules are used, by the listing index. */
  testMarketplaces: MarketplaceView[];
  sellers: SellerView[];
  listings: ListingView[];
  products: ProductView[];
  reports: ReportView[];
  hazards: HazardView[];
  regulations: RegulationView[];
  responses: ResponseView[];
  corrections: CorrectionView[];
  /** Products merged into another: old slug → canonical slug. */
  redirects: { from: string; to: string }[];
  stats: SiteStats;
  /** Broken references found while linking. The validator reports these with more context. */
  problems: string[];
  byId: {
    marketplace: Map<string, MarketplaceView>;
    seller: Map<string, SellerView>;
    listing: Map<string, ListingView>;
    product: Map<string, ProductView>;
    report: Map<string, ReportView>;
    hazard: Map<string, HazardView>;
    regulation: Map<string, RegulationView>;
  };
}

/** A "no problems found" check counts as current for this long (src/lib/check-age.ts). */
export { CHECK_CURRENT_DAYS };

export const severityRank = (s: Severity) => SEVERITIES.indexOf(s);
export const verificationRank = (v: Verification) => VERIFICATION_LEVELS.indexOf(v);

/** Actions that count as "reported" for the days-on-sale counter. */
const REPORTING_TARGETS = new Set<Action['to']>(['marketplace', 'trading-standards']);

export function reportYear(reportId: string): string {
  return reportId.slice(0, 4);
}

export function photoPath(reportId: string, file: string): string {
  return `reports/${reportYear(reportId)}/${reportId}/photos/${file}`;
}

/** A report's file, relative to the data directory. */
export function reportFile(reportId: string): string {
  return `reports/${reportYear(reportId)}/${reportId}/report.md`;
}

function byDateAsc<T>(get: (t: T) => string | undefined) {
  return (a: T, b: T) => (get(a) ?? '').localeCompare(get(b) ?? '');
}

/** Follow `merged_into` to the canonical product, guarding against cycles. */
export function canonicalProductId(id: string, products: Map<string, Entry<Product>>): string {
  const seen = new Set<string>();
  let cur = id;
  while (products.get(cur)?.data.merged_into && !seen.has(cur)) {
    seen.add(cur);
    cur = products.get(cur)!.data.merged_into!;
  }
  return cur;
}

export function buildModel(input: ParsedData, options: ModelOptions): Model {
  const problems: string[] = [];
  const { showDrafts, today } = options;

  // --- regulations & hazards -----------------------------------------------------------------
  const regulation = new Map<string, RegulationView>();
  for (const e of input.regulations) regulation.set(e.id, { id: e.id, data: e.data, hazards: [] });

  const hazard = new Map<string, HazardView>();
  for (const e of input.hazards) {
    const regs: RegulationView[] = [];
    for (const r of e.data.regulations) {
      const rv = regulation.get(r);
      if (rv) regs.push(rv);
      else problems.push(`hazard ${e.id}: unknown regulation "${r}"`);
    }
    const hv: HazardView = { id: e.id, data: e.data, regulations: regs, products: [] };
    hazard.set(e.id, hv);
    for (const rv of regs) rv.hazards.push(hv);
  }

  // --- marketplaces & sellers ----------------------------------------------------------------
  const marketplace = new Map<string, MarketplaceView>();
  for (const e of input.marketplaces) {
    marketplace.set(e.id, {
      id: e.id,
      data: e.data,
      listings: [],
      products: [],
      reports: [],
      sellers: [],
      quotes: [],
      responses: [],
      stats: emptyStats(),
    });
  }

  const seller = new Map<string, SellerView>();
  for (const e of input.sellers) {
    const [mpId, nativeId] = e.id.split('/') as [string, string];
    const mp = marketplace.get(mpId);
    if (!mp) {
      problems.push(`seller ${e.id}: unknown marketplace "${mpId}"`);
      continue;
    }
    seller.set(e.id, {
      id: e.id,
      marketplaceId: mpId,
      nativeId,
      data: e.data,
      marketplace: mp,
      listings: [],
      products: [],
      sameAs: [],
      responses: [],
      public: false,
    });
  }
  for (const s of seller.values()) {
    for (const ref of s.data.same_as) {
      const other = seller.get(ref);
      if (other) s.sameAs.push(other);
      else problems.push(`seller ${s.id}: same_as "${ref}" not found`);
    }
  }

  // --- products ------------------------------------------------------------------------------
  const productEntries = new Map(input.products.map((e) => [e.id, e]));
  const product = new Map<string, ProductView>();
  const redirects: Model['redirects'] = [];
  for (const e of input.products) {
    if (e.data.merged_into) {
      const to = canonicalProductId(e.id, productEntries);
      if (!productEntries.has(to) || to === e.id) problems.push(`product ${e.id}: merged_into "${e.data.merged_into}" not found`);
      else redirects.push({ from: e.id, to });
      continue;
    }
    product.set(e.id, {
      id: e.id,
      data: e.data,
      kind: 'checked',
      listings: [],
      reports: [],
      hazards: [],
      marketplaces: [],
      sellers: [],
      status: 'unknown',
      verification: 'pending',
      timeline: [],
      responses: [],
      corrections: [],
      public: false,
      draft: e.data.draft,
    });
  }

  // --- listings ------------------------------------------------------------------------------
  const listing = new Map<string, ListingView>();
  for (const e of input.listings) {
    const [mpId, nativeId] = e.id.split('/') as [string, string];
    const mp = marketplace.get(mpId);
    const prod = product.get(canonicalProductId(e.data.product, productEntries));
    if (!mp) problems.push(`listing ${e.id}: unknown marketplace "${mpId}"`);
    if (!prod) problems.push(`listing ${e.id}: product "${e.data.product}" not found`);
    if (!mp || !prod) continue;
    let s: SellerView | undefined;
    if (e.data.seller) {
      s = seller.get(e.data.seller);
      if (!s) problems.push(`listing ${e.id}: seller "${e.data.seller}" not found`);
    }
    listing.set(e.id, {
      id: e.id,
      marketplaceId: mpId,
      nativeId,
      data: e.data,
      marketplace: mp,
      seller: s,
      product: prod,
      reports: [],
      problemReports: [],
      hasProblems: false,
      hazards: [],
      metrics: { status: 'unknown' },
      public: false,
      draft: e.data.draft,
    });
  }
  for (const l of listing.values()) {
    if (l.data.relisted_from) {
      l.relistedFrom = listing.get(l.data.relisted_from);
      if (!l.relistedFrom) problems.push(`listing ${l.id}: relisted_from "${l.data.relisted_from}" not found`);
    }
  }

  // --- reports -------------------------------------------------------------------------------
  const report = new Map<string, ReportView>();
  for (const e of [...input.reports].sort(byDateAsc((r) => r.data.submitted))) {
    const l = listing.get(e.data.listing);
    if (!l) {
      problems.push(`report ${e.id}: listing "${e.data.listing}" not found`);
      continue;
    }
    const photos = new Map<string, PhotoRef>();
    for (const p of e.data.photos) photos.set(p.file, { ...p, reportId: e.id, path: photoPath(e.id, p.file) });
    const photoOrProblem = (file: string, where: string) => {
      const p = photos.get(file);
      if (!p) problems.push(`report ${e.id}: ${where} uses photo "${file}", which is not in its photos list`);
      return p;
    };
    const findings: FindingView[] = [];
    for (const f of e.data.findings) {
      const h = hazard.get(f.hazard);
      if (!h) {
        problems.push(`report ${e.id}: unknown hazard "${f.hazard}"`);
        continue;
      }
      findings.push({
        hazard: h,
        description: f.description,
        photos: f.photos.map((file) => photoOrProblem(file, `finding "${f.hazard}"`)).filter((p): p is PhotoRef => !!p),
      });
    }
    const passed: FindingView[] = [];
    for (const c of e.data.passed) {
      const h = hazard.get(c.hazard);
      if (!h) {
        problems.push(`report ${e.id}: passed check for unknown hazard "${c.hazard}"`);
        continue;
      }
      passed.push({
        hazard: h,
        description: c.description,
        photos: c.photos.map((file) => photoOrProblem(file, `passed check "${c.hazard}"`)).filter((p): p is PhotoRef => !!p),
      });
    }
    const actions: ActionView[] = [...e.data.actions].sort(byDateAsc((a) => a.date)).map((a) => ({
      ...a,
      screenshotPhoto: a.screenshot ? photoOrProblem(a.screenshot, `action on ${a.date}`) : undefined,
    }));
    const isPublic = showDrafts || (!e.data.draft && e.data.verification !== 'pending');
    const videoId = e.data.video ? youTubeId(e.data.video.url) : undefined;
    report.set(e.id, {
      id: e.id,
      year: reportYear(e.id),
      data: e.data,
      body: e.body ?? '',
      title: e.data.title ?? `${l.product.data.name}, bought on ${l.marketplace.data.name}`,
      listing: l,
      product: l.product,
      photos: [...photos.values()],
      video: videoId ? { reportId: e.id, id: videoId, caption: e.data.video!.caption, watch: youTube.watch(videoId) } : undefined,
      findings,
      passed,
      noProblems: e.data.findings.length === 0,
      checkedOn: e.data.purchased ?? e.data.submitted,
      actions,
      public: isPublic,
      draft: e.data.draft || e.data.verification === 'pending',
    });
  }

  // --- visibility, roll-ups & metrics ---------------------------------------------------------
  for (const r of report.values()) if (r.public) r.listing.reports.push(r);

  for (const l of listing.values()) {
    l.public = l.reports.length > 0 && (showDrafts || !l.draft);
    l.problemReports = l.reports.filter((r) => !r.noProblems);
    l.hasProblems = l.problemReports.length > 0;
    l.firstReported = minDate(
      l.problemReports.flatMap((r) => r.actions.filter((a) => REPORTING_TARGETS.has(a.to)).map((a) => a.date)),
    );
    l.metrics = listingMetrics(l.data.checks, l.firstReported, today);
    l.hazards = uniqueHazards(l.problemReports.flatMap((r) => r.findings.map((f) => f.hazard)));
    const lastCheck = l.reports.filter((r) => r.noProblems).sort(byDateAsc((r) => r.checkedOn)).at(-1);
    if (lastCheck) {
      l.lastChecked = { date: lastCheck.checkedOn, report: lastCheck, current: daysBetween(lastCheck.checkedOn, today) <= CHECK_CURRENT_DAYS };
      const lastProblem = l.problemReports.map((r) => r.checkedOn).sort().at(-1);
      if (lastProblem && lastCheck.checkedOn > lastProblem) {
        l.fixedSince = lastCheck.checkedOn;
        // Fixed: no longer "still on sale after being reported".
        delete l.metrics.daysOnSaleSinceReported;
      }
    }
  }

  for (const p of product.values()) {
    p.listings = [...listing.values()].filter((l) => l.public && l.product === p);
    p.public = p.listings.length > 0 && (showDrafts || !p.draft);
    if (!p.public) continue;
    p.kind = p.listings.some((l) => l.hasProblems) ? 'problems' : 'checked';
    p.reports = p.listings.flatMap((l) => l.reports).sort(byDateAsc((r) => r.data.submitted));
    p.hazards = uniqueHazards(p.reports.flatMap((r) => r.findings.map((f) => f.hazard)));
    p.worstSeverity = p.hazards[0]?.data.severity;
    p.marketplaces = unique(p.listings.map((l) => l.marketplace));
    // Sellers are named only for listings with problems.
    p.sellers = unique(p.listings.flatMap((l) => (l.seller && l.hasProblems ? [l.seller] : [])));
    const live = p.listings.filter((l) => l.metrics.status === 'live');
    p.status = live.length > 0 ? 'on-sale' : p.listings.every((l) => l.metrics.status === 'removed') ? 'removed' : 'unknown';
    p.firstReported = minDate(p.listings.map((l) => l.firstReported));
    p.onSaleSince = minDate(live.map((l) => l.firstReported));
    p.daysOnSaleSinceReported = p.onSaleSince ? Math.max(0, daysBetween(p.onSaleSince, today)) : undefined;
    p.verification = p.reports.reduce<Verification>(
      (best, r) => (verificationRank(r.data.verification) > verificationRank(best) ? r.data.verification : best),
      'pending',
    );
    p.heroPhoto = pickHero(p, report);
    p.heroVideo = p.data.hero_video ? p.reports.find((r) => r.id === p.data.hero_video)?.video : undefined;
    p.timeline = buildTimeline(p);
    for (const h of p.hazards) h.products.push(p);
  }

  const publicListings = [...listing.values()].filter((l) => l.public);
  // Marketplaces, sellers and every count are about problems: listings only checked are left out,
  // and nobody is named for selling something that passed.
  const problemListings = publicListings.filter((l) => l.hasProblems);
  for (const l of problemListings) {
    l.marketplace.listings.push(l);
    l.marketplace.reports.push(...l.reports);
    if (l.seller) {
      l.seller.public = true;
      l.seller.listings.push(l);
    }
  }
  for (const s of seller.values()) {
    s.products = unique(s.listings.map((l) => l.product));
    if (s.public) s.marketplace.sellers.push(s);
  }

  for (const mp of marketplace.values()) {
    mp.products = unique(mp.listings.map((l) => l.product));
    mp.reports = mp.reports.filter((r) => !r.noProblems);
    const toMarketplace = mp.reports.flatMap((r) =>
      r.actions.filter((a) => a.to === 'marketplace').map((a) => ({ a, r })),
    );
    mp.quotes = toMarketplace
      .filter(({ a }) => a.quote && (a.outcome === 'declined' || a.outcome === 'ignored'))
      .map(({ a, r }) => ({
        date: a.date,
        quote: a.quote!,
        outcome: a.outcome,
        organisation: a.organisation,
        report: r,
        product: r.product,
      }))
      .sort((x, y) => y.date.localeCompare(x.date));
    const removalDays = mp.listings.flatMap((l) => (l.metrics.daysToRemoval !== undefined ? [l.metrics.daysToRemoval] : []));
    mp.stats = {
      products: mp.products.length,
      listings: mp.listings.length,
      liveListings: mp.listings.filter(problemOnSale).length,
      liveAfterReport: mp.listings.filter((l) => l.metrics.daysOnSaleSinceReported !== undefined).length,
      removedListings: mp.listings.filter((l) => l.metrics.status === 'removed').length,
      reports: mp.reports.length,
      safetyReportsToMarketplace: toMarketplace.length,
      refusedReports: toMarketplace.filter(({ a }) => a.outcome === 'declined').length,
      ignoredReports: toMarketplace.filter(({ a }) => a.outcome === 'ignored').length,
      medianDaysToRemoval: median(removalDays),
    };
  }

  // --- right of reply & corrections -----------------------------------------------------------
  const responses: ResponseView[] = [...input.responses]
    .sort(byDateAsc((r) => r.data.received))
    .map((e) => ({ id: e.id, data: e.data, body: e.body ?? '' }));
  for (const r of responses) {
    const a = r.data.about;
    const targets = new Set<ProductView>();
    for (const id of a.products) {
      const p = product.get(canonicalProductId(id, productEntries));
      if (p) targets.add(p);
      else problems.push(`response ${r.id}: product "${id}" not found`);
    }
    for (const id of a.listings) {
      const l = listing.get(id);
      if (l) targets.add(l.product);
      else problems.push(`response ${r.id}: listing "${id}" not found`);
    }
    for (const id of a.sellers) {
      const s = seller.get(id);
      if (s) {
        s.responses.push(r);
        for (const p of s.products) targets.add(p);
      } else problems.push(`response ${r.id}: seller "${id}" not found`);
    }
    for (const id of a.marketplaces) {
      const m = marketplace.get(id);
      if (m) m.responses.push(r);
      else problems.push(`response ${r.id}: marketplace "${id}" not found`);
    }
    for (const p of targets) p.responses.push(r);
  }

  const corrections: CorrectionView[] = [...input.corrections]
    .sort((a, b) => b.data.date.localeCompare(a.data.date))
    .map((e) => {
      const ps = new Set<ProductView>();
      for (const id of e.data.products) {
        const p = product.get(canonicalProductId(id, productEntries));
        if (p) ps.add(p);
        else problems.push(`correction ${e.id}: product "${id}" not found`);
      }
      for (const id of e.data.reports) {
        const r = report.get(id);
        if (r) ps.add(r.product);
        else problems.push(`correction ${e.id}: report "${id}" not found`);
      }
      const view: CorrectionView = { id: e.id, data: e.data, products: [...ps] };
      for (const p of ps) p.corrections.push(view);
      return view;
    });

  const products = [...product.values()].sort(productOrder);
  const publicProducts = products.filter((p) => p.public && p.kind === 'problems');
  const publicReports = [...report.values()].filter((r) => r.public && !r.noProblems);
  const stats: SiteStats = {
    products: publicProducts.length,
    listings: problemListings.length,
    liveListings: problemListings.filter(problemOnSale).length,
    liveAfterReport: problemListings.filter((l) => l.metrics.daysOnSaleSinceReported !== undefined).length,
    marketplaces: [...marketplace.values()].filter((m) => m.listings.length > 0).length,
    reports: publicReports.length,
    sellers: [...seller.values()].filter((s) => s.public).length,
    checkedProducts: products.filter((p) => p.public && p.kind === 'checked').length,
    fixedListings: publicListings.filter((l) => l.fixedSince).length,
  };

  return {
    options,
    marketplaces: [...marketplace.values()].filter((m) => !m.data.test).sort((a, b) => b.stats.listings - a.stats.listings || a.data.name.localeCompare(b.data.name)),
    testMarketplaces: [...marketplace.values()].filter((m) => m.data.test),
    sellers: [...seller.values()].sort((a, b) => a.data.name.localeCompare(b.data.name)),
    listings: [...listing.values()],
    products,
    reports: [...report.values()].sort((a, b) => b.data.submitted.localeCompare(a.data.submitted)),
    hazards: [...hazard.values()].sort((a, b) => severityRank(a.data.severity) - severityRank(b.data.severity)),
    regulations: [...regulation.values()],
    responses,
    corrections,
    redirects,
    stats,
    problems,
    byId: { marketplace, seller, listing, product, report, hazard, regulation },
  };
}

function emptyStats(): MarketplaceStats {
  return {
    products: 0,
    listings: 0,
    liveListings: 0,
    liveAfterReport: 0,
    removedListings: 0,
    reports: 0,
    safetyReportsToMarketplace: 0,
    refusedReports: 0,
    ignoredReports: 0,
  };
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function uniqueHazards(items: HazardView[]): HazardView[] {
  return unique(items).sort((a, b) => severityRank(a.data.severity) - severityRank(b.data.severity));
}

/** On-sale first, then longest on sale, then most recently reported. */
function productOrder(a: ProductView, b: ProductView): number {
  const live = Number(b.status === 'on-sale') - Number(a.status === 'on-sale');
  if (live) return live;
  const days = (b.daysOnSaleSinceReported ?? -1) - (a.daysOnSaleSinceReported ?? -1);
  if (days) return days;
  return (b.reports.at(-1)?.data.submitted ?? '').localeCompare(a.reports.at(-1)?.data.submitted ?? '');
}

function pickHero(p: ProductView, reports: Map<string, ReportView>): PhotoRef | undefined {
  const chosen = p.data.hero_photo;
  if (chosen) {
    const r = reports.get(chosen.report);
    const photo = r?.public ? r.photos.find((ph) => ph.file === chosen.file) : undefined;
    if (photo) return photo;
  }
  const all = p.reports.flatMap((r) => r.photos);
  return all.find((ph) => ph.kind === 'product') ?? all[0];
}

const OUTCOME_TEXT: Record<Action['outcome'], string> = {
  declined: 'declined to act',
  ignored: 'did not reply',
  acknowledged: 'acknowledged the report',
  refunded: 'refunded the buyer',
  'listing-removed': 'removed the listing',
  pending: 'is still considering it',
  other: 'replied',
};

const TARGET_TEXT: Record<Action['to'], string> = {
  marketplace: 'Reported to the marketplace',
  seller: 'Reported to the seller',
  'trading-standards': 'Reported to Trading Standards',
  manufacturer: 'Reported to the manufacturer',
  other: 'Reported',
};

function buildTimeline(p: ProductView): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  // "Amazon UK", or "Amazon UK (ASIN B0…)" when the product has several listings there.
  const where = (l: ListingView) =>
    p.listings.filter((x) => x.marketplaceId === l.marketplaceId).length > 1
      ? `${l.marketplace.data.name} (${l.marketplace.data.listing_id.label} ${l.nativeId})`
      : l.marketplace.data.name;
  const several = p.reports.length > 1;
  for (const r of p.reports) {
    if (r.data.purchased) {
      events.push({
        date: r.data.purchased,
        kind: 'purchased',
        title: `Bought on ${where(r.listing)}`,
        detail: r.data.price_gbp !== undefined ? `£${r.data.price_gbp.toFixed(2)}` : undefined,
        report: r,
        listing: r.listing,
      });
    }
    for (const a of r.actions) {
      events.push({
        date: a.date,
        kind: 'action',
        title: `${TARGET_TEXT[a.to]}: ${a.organisation}`,
        detail: `${a.organisation} ${OUTCOME_TEXT[a.outcome]}.${a.reference ? ` Reference ${a.reference}.` : ''}`,
        quote: a.quote,
        outcome: a.outcome,
        report: r,
        listing: r.listing,
      });
    }
    events.push({ date: r.data.submitted, kind: 'submitted', title: r.noProblems ? `Checked on ${where(r.listing)}: no problems found` : 'Evidence submitted to Unearthed', ...(several && { detail: `Report ${r.id}` }), report: r, listing: r.listing });
  }
  for (const l of p.listings) {
    for (const c of l.data.checks) {
      events.push({
        date: c.date,
        kind: 'check',
        title:
          c.status === 'live'
            ? `Seen on sale on ${where(l)}`
            : c.status === 'removed'
              ? `Listing removed from ${where(l)}`
              : `Listing unavailable on ${where(l)}`,
        detail: c.price_gbp !== undefined ? `Price £${c.price_gbp.toFixed(2)}` : undefined,
        outcome: c.status,
        listing: l,
      });
    }
  }
  const order: Record<TimelineEvent['kind'], number> = { purchased: 0, action: 1, submitted: 2, check: 3 };
  return events.sort((a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind]);
}
