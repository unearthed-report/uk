/**
 * Structured data (schema.org JSON-LD) that helps search engines show the site's name and page paths. Each function returns a string that is safe to put
 * inside a <script type="application/ld+json"> element.
 */
import { absoluteUrl } from './links.ts';
import { SITE } from './site.ts';

const safe = (ld: unknown) => JSON.stringify(ld).replace(/</g, '\\u003c');

/** For the home page: who publishes the site, and the site itself, with its search page. */
export function siteJsonLd(description: string): string {
  const home = absoluteUrl('');
  return safe({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${home}#organization`,
        name: SITE.name,
        url: home,
        logo: absoluteUrl('favicon.svg'),
        description,
        ...(SITE.repoUrl ? { sameAs: [SITE.repoUrl] } : {}),
      },
      {
        '@type': 'WebSite',
        '@id': `${home}#website`,
        name: SITE.name,
        alternateName: 'Unearthed UK',
        url: home,
        inLanguage: 'en-GB',
        publisher: { '@id': `${home}#organization` },
        potentialAction: {
          '@type': 'SearchAction',
          target: { '@type': 'EntryPoint', urlTemplate: `${absoluteUrl('search/')}?q={search_term_string}` },
          'query-input': 'required name=search_term_string',
        },
      },
    ],
  });
}

/** A breadcrumb trail from the home page: each step's name and site-relative path, e.g. `[['Hazards', 'hazards/'], ['No earth connection', 'hazards/x/']]`. */
export function breadcrumbJsonLd(trail: [name: string, path: string][]): string {
  const steps: [string, string][] = [[SITE.name, ''], ...trail];
  return safe({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: steps.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: absoluteUrl(path) })),
  });
}
