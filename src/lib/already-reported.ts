/**
 * "Is it already on Unearthed?": a listing link → whether we've recorded that listing, and where.
 *
 * Runs in the browser against /listing-index.json (src/pages/listing-index.json.ts), so the link
 * someone pastes is never sent anywhere; the page only reports the outcome and the website's name
 * (worker/src/events.ts). No Node dependencies.
 */
import { parseListingUrl, type MarketplaceRules } from './marketplaces.ts';
import type { ListingStatus } from './metrics.ts';

export interface ListingIndexEntry {
  /** The product's slug and name. */
  product: string;
  name: string;
  /** The listing on the product's page (a path on this site, with the base path). */
  page: string;
  /** Public reports about this listing. */
  reports: number;
  status: ListingStatus;
  /** YYYY-MM-DD of the latest check, if any. */
  lastChecked?: string;
  /** False when every report on it found no problems. Missing means true (older indexes). */
  problems?: boolean;
  /** The latest "no problems found" report: its date, and whether it's under a year old. */
  noProblemsFound?: { date: string; current: boolean };
  /** Reported with problems, then a later check found none. */
  fixedSince?: string;
}

export interface ListingIndex {
  marketplaces: MarketplaceRules[];
  /** By `<marketplace>/<listing id>`. */
  listings: Record<string, ListingIndexEntry>;
}

interface Identified {
  /** The link's hostname, lower case. */
  host: string;
  /** `<marketplace>/<listing id>` */
  key: string;
  marketplace: string;
  /** e.g. "ASIN", "item number" */
  label: string;
  listingId: string;
  /** The listing's clean link: just the listing ID, none of the tracking in what was pasted. */
  canonicalUrl: string;
}

export type CheckResult =
  | ({ kind: 'recorded'; entry: ListingIndexEntry } & Identified)
  | ({ kind: 'new' } & Identified)
  | { kind: 'problem'; reason: 'empty' | 'invalid-url' | 'short-link' | 'unknown-marketplace' | 'no-id'; message: string; host: string };

export function checkListingLink(input: string, index: ListingIndex): CheckResult {
  const text = input.trim();
  if (!text) return { kind: 'problem', reason: 'empty', message: 'Paste the link to the listing first.', host: '' };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  const host = (() => {
    try {
      return new URL(withScheme).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  const parsed = parseListingUrl(withScheme, index.marketplaces);
  if (!parsed.ok) {
    const message = {
      'invalid-url': 'That isn’t a web address. Paste the full link to the listing, starting https://',
      'short-link': parsed.message,
      'unknown-marketplace': `We don’t cover ${host || 'that site'} yet, so nothing from it is on Unearthed. You can still search by the product’s name or model code.`,
      'no-id': 'That doesn’t look like a link to one listing. Open the product’s own page and copy the address from your browser’s address bar.',
    }[parsed.reason];
    return { kind: 'problem', reason: parsed.reason, message, host: parsed.reason === 'invalid-url' ? '' : host };
  }
  const rules = index.marketplaces.find((m) => m.id === parsed.marketplace)!;
  const id: Identified = {
    host,
    key: `${parsed.marketplace}/${parsed.id}`,
    marketplace: rules.data.name,
    label: rules.data.listing_id.label,
    listingId: parsed.id,
    canonicalUrl: parsed.canonicalUrl,
  };
  const entry = index.listings[id.key];
  return entry ? { kind: 'recorded', entry, ...id } : { kind: 'new', ...id };
}

/**
 * The online form with the listing's clean link handed over in the fragment (never sent to a server),
 * and, if given, the route (problems or none) and the product it's another listing of.
 */
export const submitLinkFor = (submitPage: string, canonicalUrl: string, route?: 'problems' | 'none', product?: string) =>
  `${submitPage}#${new URLSearchParams({ url: canonicalUrl, ...(route && { route }), ...(product && { product }) })}`;

/** GitHub's evidence form (an issue form) with the listing link filled in: GitHub fills fields from the query. */
export const githubFormLink = (formUrl: string, canonicalUrl: string) => `${formUrl}&${new URLSearchParams({ listing_url: canonicalUrl })}`;

/** The anchor of a listing's card on its product page. */

export const listingAnchor = (marketplaceId: string, listingId: string) => `listing-${marketplaceId}-${listingId}`;
