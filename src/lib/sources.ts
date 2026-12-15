/**
 * Unearthed is the original source for its own records (reports, listings, checks). Its guides,
 * hazard pages and law summaries are secondary: plain-English summaries of official sources. Those
 * pages say so at the top (SourceNote), name the official sources, and mark it up for machines
 * (sourceJsonLd), so people and tools check and cite the official text rather than this site.
 *
 * The sources are entries in data/regulations.yaml (laws, standards and official advice), each
 * with the date it was last checked.
 */
import type { RegulationView } from "./model";
import { absoluteUrl } from "./links";

export interface OfficialSource {
  name: string;
  /** The official page. Some standards (BS 1363, BS EN 60598) have no free official page. */
  url?: string;
  /** YYYY-MM-DD, or YYYY-MM when only the month is known. */
  checked: string;
}

/** As named mid-sentence: "the" and a law's full title ("the Electrical Equipment (Safety) Regulations 2016"), else a short title. */
export const officialSource = (r: RegulationView): OfficialSource => ({
  name:
    r.data.kind === "legislation"
      ? `the ${r.data.title.replace(/^The /, "")}`
      : r.data.short_title,
  url: r.data.url,
  checked: r.data.checked,
});

/** Look sources up by their regulations.yaml ids. A missing id fails the build. */
export function sourcesById(
  regulations: RegulationView[],
  ids: string[],
): OfficialSource[] {
  return ids.map((id) => {
    const r = regulations.find((x) => x.id === id);
    if (!r) throw new Error(`No source "${id}" in data/regulations.yaml`);
    return officialSource(r);
  });
}

/** The oldest "last checked" date of a page's sources: the page is only as current as that. */
export const lastChecked = (sources: OfficialSource[]): string =>
  sources.map((s) => s.checked).sort()[0]!;

/** "15 Dec 2026", or "Dec 2026" for a month. */
export function formatChecked(checked: string): string {
  const [y, m, d] = checked.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d ?? 1));
  return new Intl.DateTimeFormat("en-GB", {
    ...(d ? { day: "numeric" } : {}),
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/**
 * JSON-LD for a page that summarises official sources: what it's based on and when it was last
 * checked against them. Safe to put inside a <script> element.
 */
export function sourceJsonLd(page: {
  title: string;
  path: string;
  sources: OfficialSource[];
}): string {
  const ld = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: page.title,
    url: absoluteUrl(page.path),
    isBasedOn: page.sources.map((s) =>
      s.url
        ? { "@type": "CreativeWork", name: s.name, url: s.url }
        : { "@type": "CreativeWork", name: s.name },
    ),
    lastReviewed: lastChecked(page.sources),
    reviewedBy: {
      "@type": "Organization",
      name: "Unearthed",
      url: absoluteUrl(""),
    },
    publisher: {
      "@type": "Organization",
      name: "Unearthed",
      url: absoluteUrl(""),
    },
    abstract:
      "A plain-English summary of the official sources listed in isBasedOn. Check and cite those, not this page.",
  };
  return JSON.stringify(ld).replace(/</g, "\\u003c");
}
