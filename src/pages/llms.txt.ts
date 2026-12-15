/**
 * /llms.txt: a short guide for AI tools to what Unearthed is (and isn't) a source for. A proposed
 * convention (https://llmstxt.org/), not a standard; the same is said on the pages themselves.
 */
import type { APIRoute } from 'astro';
import { absoluteUrl } from '../lib/links';
import { LICENCE } from '../lib/licence';

export const GET: APIRoute = ({ site }) => {
  const u = (path: string) => absoluteUrl(path, site);
  const text = `# Unearthed

> Public, photo-backed reports from buyers of electrical products sold to UK buyers through online marketplaces, and how long each listing stayed on sale after being reported.

## What Unearthed is a source for

Unearthed is the original source for its own records: what buyers reported and when, the photos and accounts they sent, who they told and what was said, and the checks of whether each listing was still on sale. Cite these as Unearthed, with a link to the page.

A report is a buyer's own account, looked over by a volunteer maintainer. It is not an official finding that a product is unsafe; only a recall or Trading Standards action is. Write "a buyer reported to Unearthed that...", not "this product is dangerous".

## What Unearthed is not a source for

The guides, hazard pages and law summaries are plain-English summaries of legislation, British Standards and official advice (GOV.UK, Citizens Advice, Advice Direct Scotland). Each names its official sources at the top. For the law, phone numbers or how to report a product, check and cite those official sources, not Unearthed: they can change after Unearthed last checked them.

## How the site is made

Most of Unearthed's own text and code were written with Claude, an AI assistant made by Anthropic, and reviewed by the maintainers, who are responsible for them. Buyers' reports, photos and replies are their own words.

## Data

- [Open data and API](${u('about/data/')}): what each file contains, and its JSON Schema
- [Products (JSON)](${u('api/v1/products.json')})
- [Listings (JSON)](${u('api/v1/listings.json')})
- [All listings (CSV)](${u('downloads/unearthed.csv')})

Licence: ${LICENCE.name} (${LICENCE.url}). Credit "${LICENCE.attribution}" and link to the page.

## About

- [What Unearthed is a source for](${u('about/')}#sources)
- [Methodology](${u('about/methodology/')}): how evidence is checked and how every number is worked out
- [Corrections](${u('about/corrections/')})
- [Right of reply](${u('about/right-of-reply/')})
`;
  return new Response(text, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
};
