/**
 * Everything `npm run validate` checks. Kept separate from the CLI so tests can call it.
 */
import { TODO_ACCOUNT, TODO_DESCRIPTION } from './scaffold.ts';
import { PREVIEW, PREVIEW_TOLERANCE, cachedPhoto, sha256Hex } from './photo-store.ts';
import fs from 'node:fs';
import path from 'node:path';
import sharp, { type Metadata } from 'sharp';
import exifr from 'exifr';
import type { z } from 'zod';
import {
  CATEGORIES,
  COLLECTIONS,
  LIST_COLLECTIONS,
  MARKDOWN_COLLECTIONS,
  type CollectionName,
  NATIVE_ID_RE,
  REPORT_ID_RE,
  SEVERITIES,
  SLUG_RE,
  VERIFICATION_LEVELS,
} from '../../src/lib/schema.ts';
import { markdownProblems } from '../../src/lib/safe-markdown.ts';
import { displayPath, listReportPhotos, loadRawData, type RawEntry } from '../../src/lib/fs-data.ts';
import { buildModel, canonicalProductId, type Entry, type ParsedData } from '../../src/lib/model.ts';
import { isValidListingId, normaliseListingId, parseListingUrl, type MarketplaceRules } from '../../src/lib/marketplaces.ts';
import { isCode, normCode } from '../../src/lib/product-match.ts';
import { todayIso } from '../../src/lib/metrics.ts';

export type Level = 'error' | 'warning' | 'notice';
export interface Issue {
  level: Level;
  file: string;
  message: string;
}

/** Distinctive phrases from the scaffolder's TODO text, caught even if "TODO" is deleted. */
const PLACEHOLDERS = [TODO_DESCRIPTION, TODO_ACCOUNT.split('\n')[0]!].map((t) => t.replace(/^TODO:\s*/, '').replace(/\.$/, ''));

export const PHOTO_LIMITS = {
  /** Larger files fail. Run `npm run images:normalise` to fix. */
  maxBytes: 1_000_000,
  /** Larger files pass with a warning. */
  warnBytes: 600_000,
  maxEdge: 2400,
};

export interface ValidationResult {
  issues: Issue[];
  parsed: ParsedData;
  errorCount: number;
}

function formatZodIssues(err: z.ZodError): string[] {
  return err.issues.map((i) => {
    const where = i.path.length ? i.path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`)).join('').replace(/^\./, '') : '(top level)';
    let msg = i.message;
    if (i.code === 'invalid_type' && i.path[0] === 'photos' && i.path.length === 2 && i.expected === 'object') {
      msg = 'each photo needs a file name and a caption, written like: - { file: photo1.jpg, caption: What the photo shows., kind: plug }';
    }
    if (i.code === 'unrecognized_keys') msg = `unknown field(s): ${i.keys.join(', ')} (check the spelling)`;
    if (i.code === 'invalid_value' && 'values' in i) msg = `must be one of: ${(i.values as unknown[]).join(', ')}`;
    return `${where}: ${msg}`;
  });
}

/** A glob with only `*` (one path segment) as a regular expression: everything else matched literally. */
const globToRegExp = (glob: string) => new RegExp(`^${glob.split('*').map((part) => part.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')).join('[^/]+')}$`);

/** Where every file the data is read from may be (COLLECTIONS' patterns), and report photos. */
const RECORD_FILES = [
  ...Object.values(COLLECTIONS).map((c) => globToRegExp(c.pattern)),
  /^reports\/[^/]+\/[^/]+\/photos\/[^/]+$/,
];

/**
 * Files under the data folder that no record is read from: a misnamed report.md, a photo outside a
 * report's photos/, a photos/ folder with no report beside it, a file in a typo'd folder. Without
 * this the validator would skip them and pass. `.gitkeep` files, and a README.md at the top, are fine.
 */
export function strayFiles(dataDir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || e.name === '.gitkeep') continue;
    const rel = path.relative(dataDir, path.join(e.parentPath, e.name)).split(path.sep).join('/');
    if (rel === 'README.md') continue; // notes on the folder itself
    const photo = /^(reports\/[^/]+\/[^/]+)\/photos\/[^/]+$/.exec(rel);
    const known = RECORD_FILES.some((re) => re.test(rel)) && (!photo || fs.existsSync(path.join(dataDir, photo[1]!, 'report.md')));
    if (!known) out.push(rel);
  }
  return out.sort();
}

/** A file name with any hidden or unusual characters shown. */
const showName = (p: string) => JSON.stringify(p).slice(1, -1).replace(/[^\x21-\x7e]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

function isPublishable(data: { draft?: boolean; verification?: string }): boolean {
  return !data.draft && data.verification !== 'pending';
}

export interface ValidateOptions {
  /** Read the photos: their metadata, sizes, and the full-size ones in the local cache. */
  checkPhotos?: boolean;
  /**
   * What may merge (the merge queue and `main`; CI passes `--verified` there and not on a pull
   * request): every photo has a `sha256` and is preview-sized, and no report is `pending`.
   * `/verify` is what does both, so nothing reaches `main` without it.
   */
  verified?: boolean;
}

export async function validateData(dataDir: string, opts: ValidateOptions = {}): Promise<ValidationResult> {
  const checkPhotos = opts.checkPhotos ?? true;
  const verified = opts.verified ?? false;
  const issues: Issue[] = [];
  const add = (level: Level, file: string, message: string) => issues.push({ level, file, message });
  const fileOf = (e: RawEntry) => displayPath(e.filePath);

  if (!fs.existsSync(dataDir)) {
    add('error', displayPath(dataDir), 'data directory not found');
    return { issues, parsed: emptyParsed(), errorCount: 1 };
  }

  // 1. Read files ------------------------------------------------------------------------------
  const { data: raw, issues: rawIssues } = loadRawData(dataDir);
  for (const i of rawIssues) add('error', i.file, i.message);
  for (const rel of strayFiles(dataDir)) {
    add(
      'error',
      displayPath(path.join(dataDir, rel)),
      `${showName(rel)} isn't part of any record, so nothing reads or publishes it. Check its name and folder: a report is reports/<year>/<YYYY-MM-DD-xxxx>/report.md, ` +
        'with its photos in photos/ beside it. (GitHub\'s website can leave an invisible character in a typed or pasted name: delete the file and add it again.)',
    );
  }

  // 2. Schemas --------------------------------------------------------------------------------
  const parsed = emptyParsed();
  const rawById = new Map<string, RawEntry>();
  for (const name of Object.keys(COLLECTIONS) as CollectionName[]) {
    const schema = COLLECTIONS[name].schema;
    for (const e of raw[name]) {
      rawById.set(`${name}:${e.id}`, e);
      const r = schema.safeParse(e.data);
      if (!r.success) {
        const label = LIST_COLLECTIONS.has(name) ? `entry "${e.id}": ` : '';
        for (const m of formatZodIssues(r.error)) add('error', fileOf(e), label + m);
        continue;
      }
      (parsed[name] as Entry<unknown>[]).push({ id: e.id, data: r.data, body: e.body, filePath: e.filePath });
    }
  }
  const file = (name: CollectionName, id: string) => {
    const e = rawById.get(`${name}:${id}`);
    return e ? fileOf(e) : `${name}/${id}`;
  };

  // 3. IDs and duplicates ----------------------------------------------------------------------
  const mpRules = new Map<string, MarketplaceRules>(parsed.marketplaces.map((m) => [m.id, m]));
  for (const m of raw.marketplaces) {
    if (!SLUG_RE.test(m.id)) add('error', fileOf(m), 'file name must be lower-case words joined by hyphens, e.g. amazon-uk.yaml');
  }

  for (const coll of ['hazards', 'regulations', 'corrections', 'severities', 'verification-levels', 'categories'] as const) {
    const seen = new Set<string>();
    for (const e of raw[coll]) {
      if (seen.has(e.id)) add('error', fileOf(e), `duplicate id "${e.id}"`);
      seen.add(e.id);
    }
  }
  // Every level the schema allows needs its label and explanation (src/lib/format.ts reads them).
  for (const [coll, levels] of [
    ['severities', SEVERITIES],
    ['verification-levels', VERIFICATION_LEVELS],
    ['categories', CATEGORIES],
  ] as const) {
    const have = new Set(raw[coll].map((e) => e.id));
    const missing = levels.filter((l) => !have.has(l));
    if (missing.length) add('error', `${displayPath(path.join(dataDir, COLLECTIONS[coll].pattern))}`, `needs an entry for ${missing.map((m) => `"${m}"`).join(', ')}`);
  }

  const reportIds = new Map<string, RawEntry>();
  for (const r of raw.reports) {
    const m = REPORT_ID_RE.exec(r.id);
    if (!m) {
      add('error', fileOf(r), `report folder "${r.id}" must be named YYYY-MM-DD-xxxx (date, then 4–12 lower-case letters or digits)`);
    } else {
      const folderYear = path.basename(path.dirname(path.dirname(r.filePath)));
      if (folderYear !== m[1]) add('error', fileOf(r), `report folder "${r.id}" must be inside reports/${m[1]}/, not reports/${folderYear}/`);
    }
    const dup = reportIds.get(r.id);
    if (dup) add('error', fileOf(r), `duplicate report ID "${r.id}" (also ${fileOf(dup)})`);
    reportIds.set(r.id, r);
  }

  // The test shop (src/lib/test-shop.ts): its data can be merged, to try the whole process, but the
  // site keeps it apart (src/lib/test-shop-data.ts). Its products mustn't be real ones.
  const testShops = new Set(parsed.marketplaces.filter((m) => m.data.test).map((m) => m.id));
  const realProducts = new Set(parsed.listings.filter((l) => !testShops.has(l.id.split('/')[0]!)).map((l) => l.data.product));
  for (const s of raw.sellers) {
    const [mp, nativeId] = s.id.split('/') as [string, string];
    if (!mpRules.has(mp)) add('error', fileOf(s), `folder "${mp}" is not a marketplace in data/marketplaces/`);
    if (!/^[A-Za-z0-9._-]+$/.test(nativeId)) add('error', fileOf(s), 'file name may only use letters, digits, ".", "_" and "-"');
  }

  // Listings: file name = listing ID; URL must point at the same ID; no duplicates.
  const listingKeys = new Map<string, string>(); // lower-case id -> id
  for (const l of raw.listings) {
    const k = l.id.toLowerCase();
    const prior = listingKeys.get(k);
    if (prior) add('error', fileOf(l), `duplicate listing: same ID as ${file('listings', prior)} (IDs are compared ignoring case)`);
    listingKeys.set(k, l.id);
  }
  const urlOwners = new Map<string, string>();
  for (const l of parsed.listings) {
    const [mpId, nativeId] = l.id.split('/') as [string, string];
    const rules = mpRules.get(mpId);
    const f = file('listings', l.id);
    if (!rules) {
      add('error', f, `folder "${mpId}" is not a marketplace in data/marketplaces/`);
      continue;
    }
    if (testShops.has(mpId)) {
      if (realProducts.has(l.data.product)) add('error', f, `a test shop listing can't be for a real product ("${l.data.product}" has real listings): give it a product of its own`);
      else add('notice', f, 'test shop data: once merged, it is shown only on its own product page, marked as test data, and nowhere else on the site');
    }
    if (!NATIVE_ID_RE.test(nativeId)) add('error', f, 'file name may only use letters, digits, "_" and "-"');
    const normal = normaliseListingId(nativeId, rules);
    if (normal !== nativeId) {
      add('error', f, `listing ID should be written "${normal}" — rename the file to ${mpId}/${normal}.yaml`);
    } else if (!isValidListingId(nativeId, rules)) {
      add('error', f, `"${nativeId}" is not a valid ${rules.data.name} ${rules.data.listing_id.label} (expected ${rules.data.listing_id.pattern})`);
    }
    const parsedUrl = parseListingUrl(l.data.url, [...mpRules.values()]);
    if (parsedUrl.ok) {
      const urlId = `${parsedUrl.marketplace}/${parsedUrl.id}`;
      if (urlId !== l.id) {
        const existing = listingKeys.get(urlId.toLowerCase());
        if (existing && existing !== l.id) {
          add('error', f, `duplicate listing: its URL is ${urlId}, which is already recorded in ${file('listings', existing)}. Add your report to that listing instead.`);
        } else {
          add('error', f, `url points to ${urlId} but the file is ${l.id}. Rename the file to listings/${urlId}.yaml`);
        }
      }
      const owner = urlOwners.get(parsedUrl.canonicalUrl);
      if (owner && owner !== l.id) add('error', f, `same URL as ${file('listings', owner)}`);
      urlOwners.set(parsedUrl.canonicalUrl, l.id);
    } else if (parsedUrl.reason === 'unknown-marketplace' || (parsedUrl.marketplace && parsedUrl.marketplace !== mpId)) {
      add('error', f, `url is not a ${rules.data.name} address: ${parsedUrl.message}`);
    } else {
      add('warning', f, `couldn't read the ${rules.data.listing_id.label} from the url (${parsedUrl.message}). Check the URL, or update listing_id.url_patterns in data/marketplaces/${mpId}.yaml.`);
    }
  }

  for (const p of raw.products) {
    if (!SLUG_RE.test(p.id)) add('error', fileOf(p), 'file name must be lower-case words joined by hyphens, e.g. t1004-metal-desk-lamp.yaml');
  }

  // 4. References ------------------------------------------------------------------------------
  const ids = {
    marketplace: new Set(parsed.marketplaces.map((e) => e.id)),
    seller: new Set(raw.sellers.map((e) => e.id)),
    listing: new Set(raw.listings.map((e) => e.id)),
    product: new Set(raw.products.map((e) => e.id)),
    hazard: new Set(raw.hazards.map((e) => e.id)),
    regulation: new Set(raw.regulations.map((e) => e.id)),
    report: new Set(raw.reports.map((e) => e.id)),
  };
  const productEntries = new Map(parsed.products.map((p) => [p.id, p]));
  /** Hazards a photo can show passing (they have a check: block). */
  const checkable = new Set(parsed.hazards.filter((h) => h.data.check).map((h) => h.id));

  for (const h of parsed.hazards) {
    for (const r of h.data.regulations) {
      if (!ids.regulation.has(r)) add('error', file('hazards', h.id), `hazard "${h.id}": unknown regulation "${r}"`);
    }
  }
  for (const s of parsed.sellers) {
    for (const ref of s.data.same_as) {
      if (!ids.seller.has(ref)) add('error', file('sellers', s.id), `same_as: no seller file sellers/${ref}.yaml`);
    }
  }
  const listingsByProduct = new Map<string, string[]>();
  for (const l of parsed.listings) {
    const f = file('listings', l.id);
    const mpId = l.id.split('/')[0]!;
    if (!ids.product.has(l.data.product)) add('error', f, `product: no product file products/${l.data.product}.yaml`);
    else {
      const canon = canonicalProductId(l.data.product, productEntries);
      listingsByProduct.set(canon, [...(listingsByProduct.get(canon) ?? []), l.id]);
    }
    if (l.data.seller) {
      if (!ids.seller.has(l.data.seller)) add('error', f, `seller: no seller file sellers/${l.data.seller}.yaml`);
      else if (l.data.seller.split('/')[0] !== mpId) add('error', f, `seller: ${l.data.seller} is on a different marketplace from this listing`);
    } else if (!l.data.draft && l.data.sold_by === 'third-party') {
      add('warning', f, 'no seller recorded. Add the "Sold by" seller so the listing can be traced to a business.');
    }
    if (l.data.relisted_from && !ids.listing.has(l.data.relisted_from)) {
      add('error', f, `relisted_from: no listing file listings/${l.data.relisted_from}.yaml`);
    }
    const dates = l.data.checks.map((c) => c.date);
    if (dates.some((d, i) => i > 0 && d < dates[i - 1]!)) add('warning', f, 'checks should be listed oldest first');
    if (dates.some((d) => d > todayIso())) add('error', f, 'checks: a check is dated in the future');
  }

  for (const p of parsed.products) {
    const f = file('products', p.id);
    const to = p.data.merged_into;
    if (to) {
      if (to === p.id) add('error', f, 'merged_into: a product cannot be merged into itself');
      else if (!ids.product.has(to)) add('error', f, `merged_into: no product file products/${to}.yaml`);
      else {
        const canon = canonicalProductId(p.id, productEntries);
        if (canon === p.id || productEntries.get(canon)?.data.merged_into) add('error', f, 'merged_into: products are merged in a loop');
      }
    } else if (!listingsByProduct.has(p.id)) {
      add('warning', f, 'no listing refers to this product yet');
    }
    if (p.data.hero_photo) {
      const r = parsed.reports.find((x) => x.id === p.data.hero_photo!.report);
      if (!r) add('error', f, `hero_photo: no report ${p.data.hero_photo.report}`);
      else if (!r.data.photos.some((ph) => ph.file === p.data.hero_photo!.file)) {
        add('error', f, `hero_photo: report ${r.id} has no photo "${p.data.hero_photo.file}"`);
      }
    }
    if (p.data.hero_video) {
      const r = parsed.reports.find((x) => x.id === p.data.hero_video);
      const listing = r && parsed.listings.find((l) => l.id === r.data.listing);
      if (!r) add('error', f, `hero_video: no report ${p.data.hero_video}`);
      else if (!r.data.video) add('error', f, `hero_video: report ${r.id} has no video`);
      else if (listing && canonicalProductId(listing.data.product, productEntries) !== canonicalProductId(p.id, productEntries)) {
        add('error', f, `hero_video: report ${r.id} is about another product (${listing.data.product})`);
      }
    }
  }

  // Likely duplicates: two products (not merged) with the same EAN or model code.
  const byIdentifier = new Map<string, string[]>();
  for (const p of parsed.products) {
    if (p.data.merged_into) continue;
    const keys = new Set([
      ...p.data.identifiers.eans.map((e) => `EAN ${e}`),
      ...p.data.identifiers.model_codes.map(normCode).filter(isCode).map((c) => `model code ${c}`),
    ]);
    for (const k of keys) byIdentifier.set(k, [...(byIdentifier.get(k) ?? []), p.id]);
  }
  for (const [what, ids] of byIdentifier) {
    if (ids.length < 2) continue;
    const [first, ...rest] = [...ids].sort();
    for (const id of rest) {
      add('warning', file('products', id), `same ${what} as ${file('products', first!)}. If it's the same design, point its listings at ${first} and set merged_into: ${first}.`);
    }
  }

  for (const r of parsed.responses) {
    const f = file('responses', r.id);
    const a = r.data.about;
    for (const id of a.products) if (!ids.product.has(id)) add('error', f, `about.products: no product file products/${id}.yaml`);
    for (const id of a.listings) if (!ids.listing.has(id)) add('error', f, `about.listings: no listing file listings/${id}.yaml`);
    for (const id of a.sellers) if (!ids.seller.has(id)) add('error', f, `about.sellers: no seller file sellers/${id}.yaml`);
    for (const id of a.marketplaces) if (!ids.marketplace.has(id)) add('error', f, `about.marketplaces: no marketplace file marketplaces/${id}.yaml`);
  }
  for (const c of parsed.corrections) {
    const f = file('corrections', c.id);
    for (const id of c.data.products) if (!ids.product.has(id)) add('error', f, `correction "${c.id}": no product file products/${id}.yaml`);
    for (const id of c.data.reports) if (!ids.report.has(id)) add('error', f, `correction "${c.id}": no report ${id}`);
  }

  const listingDraft = new Map(parsed.listings.map((l) => [l.id, l.data.draft]));
  for (const r of parsed.reports) {
    const f = file('reports', r.id);
    if (!ids.listing.has(r.data.listing)) {
      add('error', f, `listing: no listing file listings/${r.data.listing}.yaml. Create it (npm run new:report does this for you).`);
    }
    const listed = new Set(r.data.photos.map((p) => p.file));
    const seen = new Set<string>();
    for (const p of r.data.photos) {
      if (seen.has(p.file)) add('error', f, `photos: "${p.file}" is listed twice`);
      seen.add(p.file);
    }
    r.data.findings.forEach((fd, i) => {
      if (!ids.hazard.has(fd.hazard)) {
        add('error', f, `findings[${i}].hazard: unknown hazard "${fd.hazard}". Use a code from data/hazards.yaml.`);
      }
      for (const ph of fd.photos) {
        if (!listed.has(ph)) add('error', f, `findings[${i}].photos: "${ph}" is not in this report's photos list`);
      }
    });
    r.data.passed.forEach((c, i) => {
      if (!ids.hazard.has(c.hazard)) add('error', f, `passed[${i}].hazard: unknown hazard "${c.hazard}". Use a code from data/hazards.yaml.`);
      else if (!checkable.has(c.hazard)) add('error', f, `passed[${i}].hazard: "${c.hazard}" can't be a passed check: a photo can't show it's absent (it has no check: in data/hazards.yaml).`);
      for (const ph of c.photos) if (!listed.has(ph)) add('error', f, `passed[${i}].photos: "${ph}" is not in this report's photos list`);
    });
    r.data.actions.forEach((a, i) => {
      if (a.screenshot && !listed.has(a.screenshot)) add('error', f, `actions[${i}].screenshot: "${a.screenshot}" is not in this report's photos list`);
      if (a.date > todayIso()) add('error', f, `actions[${i}].date is in the future`);
    });
    if (r.data.submitted > todayIso()) add('error', f, 'submitted date is in the future');
    if (r.data.purchased && r.data.purchased > r.data.submitted) add('error', f, 'purchased is after submitted');

    // Photo files on disk.
    const onDisk = listReportPhotos(r.filePath!);
    for (const p of r.data.photos) {
      if (!onDisk.includes(p.file)) add('error', f, `photos: file photos/${p.file} does not exist`);
    }
    for (const d of onDisk) {
      if (!listed.has(d)) add('error', f, `photos/${d} is not listed in the report's photos: list it, or remove it (an unlisted photo isn't shown, or checked)`);
    }

    // Publish rules: only for reports that will appear on the site.
    if (isPublishable(r.data)) {
      r.data.findings.forEach((fd, i) => {
        if (fd.photos.length === 0) add('error', f, `findings[${i}] ("${fd.hazard}") has no photos. Every published finding must link to the photos that back it up.`);
      });
      for (const p of r.data.photos) {
        if (p.file.startsWith('placeholder-')) add('error', f, `photos: "${p.file}" is a placeholder; replace it with a real photo before publishing`);
      }
      if (listingDraft.get(r.data.listing)) add('warning', f, `ready to publish, but listing ${r.data.listing} is still marked draft`);
    } else if (!r.data.draft && r.data.verification === 'pending' && !verified) {
      add('notice', f, 'verification is "pending": a reviewer sets it by commenting /verify on the pull request. Until then the report is not published.');
    }

    // What may merge: only what /verify has been through.
    if (verified) {
      if (r.data.verification === 'pending') {
        add('error', f, 'verification is "pending", so it can\'t merge: a reviewer comments /verify on the pull request, which sets it.');
      }
      for (const p of r.data.photos) {
        if (!p.sha256) add('error', f, `photos: ${p.file} has no sha256, so it can't merge: a reviewer comments /verify on the pull request, which stores the full photo and puts a preview in its place.`);
      }
    }
  }

  // Bodies are plain Markdown: no HTML, and links only to web pages, email addresses or this site
  // (src/lib/safe-markdown.ts). Checked in drafts too, so it's fixed before anyone reviews it.
  for (const name of MARKDOWN_COLLECTIONS) {
    for (const e of parsed[name] as Entry<unknown>[]) {
      for (const p of markdownProblems(e.body ?? '')) add('error', file(name, e.id), `the text ${p}`);
    }
  }

  // No TODOs left in anything that will be published.
  for (const name of ['listings', 'products', 'reports'] as const) {
    for (const e of parsed[name] as Entry<{ draft?: boolean; verification?: string }>[]) {
      if (!isPublishable(e.data)) continue;
      const text = JSON.stringify(e.data) + (e.body ?? '');
      if (/\bTODO\b/.test(text)) add('error', file(name, e.id), 'still contains "TODO". Fill it in, or mark the file draft: true.');
      else if (PLACEHOLDERS.some((p) => text.includes(p))) add('error', file(name, e.id), 'still contains the example text from new:report. Replace it with your own words.');
    }
  }

  // 5. Photos: metadata, size, dimensions ------------------------------------------------------
  // Files in photos/ are full photos, or previews when the entry has a sha256 (the full photo is in
  // R2; checked here too when it's in the local cache).
  if (checkPhotos) {
    for (const r of parsed.reports) {
      const f = file('reports', r.id);
      const dir = path.join(path.dirname(r.filePath!), 'photos');
      const hashed = new Map(r.data.photos.filter((p) => p.sha256).map((p) => [p.file, p.sha256!]));
      for (const name of listReportPhotos(r.filePath!)) {
        issues.push(...(await checkPhoto(path.join(dir, name), hashed.has(name) ? { preview: true, strict: verified } : {})));
      }
      for (const [name, sha] of hashed) {
        const full = cachedPhoto(sha);
        if (!fs.existsSync(full)) {
          add('notice', f, `photos: the full-size ${name} isn't downloaded, so only its preview was checked (npm run photos:fetch)`);
          continue;
        }
        const buf = fs.readFileSync(full);
        if (sha256Hex(buf) !== sha) add('error', f, `photos: the downloaded full-size ${name} doesn't match its sha256`);
        else issues.push(...(await checkPhoto(full)).map((i) => ({ ...i, file: f, message: `${name} (full size) ${i.message}` })));
      }
    }
  }

  // 6. Safety net: anything the model can't link that the checks above missed.
  if (!issues.some((i) => i.level === 'error')) {
    const model = buildModel(parsed, { showDrafts: true, today: todayIso() });
    for (const p of model.problems) add('error', 'data', p);
  }

  issues.sort((a, b) => a.file.localeCompare(b.file) || levelRank(a.level) - levelRank(b.level));
  return { issues, parsed, errorCount: issues.filter((i) => i.level === 'error').length };
}

function levelRank(l: Level) {
  return l === 'error' ? 0 : l === 'warning' ? 1 : 2;
}

/** `strict`: a preview that isn't preview-sized fails, not just warns (what may merge). */
export async function checkPhoto(filePath: string, opts: { preview?: boolean; strict?: boolean } = {}): Promise<Issue[]> {
  const issues: Issue[] = [];
  const f = displayPath(filePath);
  const fix = `Run: npm run images:normalise -- "${displayPath(path.dirname(filePath))}"`;
  if (!/\.(jpe?g|png)$/i.test(filePath)) {
    issues.push({ level: 'error', file: f, message: `only .jpg and .png photos are allowed. ${fix}` });
    return issues;
  }
  const buf = fs.readFileSync(filePath);
  if (buf.length > PHOTO_LIMITS.maxBytes) {
    issues.push({ level: 'error', file: f, message: `is ${(buf.length / 1e6).toFixed(1)} MB; the limit is ${PHOTO_LIMITS.maxBytes / 1e6} MB. ${fix}` });
  } else if (buf.length > PHOTO_LIMITS.warnBytes) {
    issues.push({ level: 'warning', file: f, message: `is ${Math.round(buf.length / 1000)} KB; aim for under ${PHOTO_LIMITS.warnBytes / 1000} KB` });
  }
  let meta: Metadata;
  try {
    meta = await sharp(buf).metadata();
  } catch (e) {
    issues.push({ level: 'error', file: f, message: `is not a readable image (${(e as Error).message})` });
    return issues;
  }
  const edge = Math.max(meta.width ?? 0, meta.height ?? 0);
  if (opts.preview && edge > PREVIEW.maxEdge * PREVIEW_TOLERANCE) {
    issues.push({
      level: opts.strict ? 'error' : 'warning',
      file: f,
      message: `is a preview (the full photo is stored by its sha256) but is ${meta.width}×${meta.height}px; previews ${opts.strict ? 'must' : 'should'} be at most ${PREVIEW.maxEdge}px`,
    });
  }
  if (edge > PHOTO_LIMITS.maxEdge) {
    issues.push({ level: 'error', file: f, message: `is ${meta.width}×${meta.height}px; the longest side must be at most ${PHOTO_LIMITS.maxEdge}px. ${fix}` });
  }
  if (meta.exif || meta.xmp || meta.iptc) {
    let gps = false;
    try {
      gps = !!(await exifr.gps(buf));
    } catch {
      // unreadable EXIF still counts as EXIF
    }
    const kinds = [meta.exif && 'EXIF', meta.xmp && 'XMP', meta.iptc && 'IPTC'].filter(Boolean).join('/');
    issues.push({
      level: 'error',
      file: f,
      message: `contains ${kinds} metadata${gps ? ', including a GPS location' : ''}, which can identify you. ${fix}`,
    });
  }
  return issues;
}

function emptyParsed(): ParsedData {
  return {
    marketplaces: [],
    sellers: [],
    listings: [],
    products: [],
    reports: [],
    hazards: [],
    regulations: [],
    responses: [],
    corrections: [],
    severities: [],
    'verification-levels': [],
    categories: [],
  };
}
