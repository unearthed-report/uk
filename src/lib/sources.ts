/**
 * Unearthed is the original source for its own records (reports, listings, checks). Its guides,
 * hazard pages and law summaries are secondary: plain-English summaries of official sources. Those
 * pages say so at the top (SourceNote), name the official sources, and mark it up for machines
 * (sourceJsonLd), so people and tools check and cite the official text rather than this site.
 */
import type { RegulationView } from "./model";
import { absoluteUrl } from "./links";

/**
 * When the guides' and hazard pages' facts were last checked against their official sources
 * (laws, helplines, reporting routes). Change it after the next check, not after every edit.
 */
export const GUIDANCE_CHECKED = "2026-12-15";

export interface OfficialSource {
  name: string;
  /** The official page. Some standards (BS 1363, BS EN 60598) have no free official page. */
  url?: string;
}

export const OFFICIAL = {
  govukReporting: {
    name: "GOV.UK: reporting product safety issues",
    url: "https://www.gov.uk/guidance/consumer-products-reporting-product-safety-issues",
  },
  citizensAdvice: {
    name: "Citizens Advice",
    url: "https://www.citizensadvice.org.uk/consumer/protection-for-the-consumer/trading-standards/",
  },
  adviceDirectScotland: {
    name: "Advice Direct Scotland",
    url: "https://www.consumeradvice.scot/",
  },
  consumerRightsAct: {
    name: "the Consumer Rights Act 2015",
    url: "https://www.legislation.gov.uk/ukpga/2015/15",
  },
  consumerCreditS75: {
    name: "section 75 of the Consumer Credit Act 1974",
    url: "https://www.legislation.gov.uk/ukpga/1974/39/section/75",
  },
  electricalEquipment: {
    name: "the Electrical Equipment (Safety) Regulations 2016",
    url: "https://www.legislation.gov.uk/uksi/2016/1101",
  },
  plugsAndSockets: {
    name: "the Plugs and Sockets etc. (Safety) Regulations 1994",
    url: "https://www.legislation.gov.uk/uksi/1994/1768",
  },
} satisfies Record<string, OfficialSource>;

/** A hazard's laws and standards, as official sources. */
export const regulationSources = (regs: RegulationView[]): OfficialSource[] =>
  regs.map((r) => ({
    name:
      r.data.kind === "standard"
        ? r.data.short_title
        : r.data.title.replace(/^The /, "the "),
    url: r.data.url,
  }));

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
    lastReviewed: GUIDANCE_CHECKED,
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
