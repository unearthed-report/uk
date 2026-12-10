/**
 * Base-path-aware URLs. Every internal link goes through here, so the site works both at
 * https://org.github.io/unearthed/ and at the root of a custom domain.
 */
const BASE = import.meta.env.BASE_URL.replace(/\/?$/, '/');

/** `url('products/x/')` → `/unearthed/products/x/` (or `/products/x/` at the root). */
export function url(path = ''): string {
  return BASE + path.replace(/^\/+/, '');
}

/** Absolute URL for feeds, canonical links and sharing. */
export function absoluteUrl(path = '', site: URL | string | undefined = import.meta.env.SITE): string {
  return new URL(url(path), site).href;
}

export const paths = {
  home: () => url(),
  products: () => url('products/'),
  product: (slug: string) => url(`products/${slug}/`),
  checked: () => url('checked/'),
  marketplaces: () => url('marketplaces/'),
  marketplace: (id: string) => url(`marketplaces/${id}/`),
  sellers: () => url('sellers/'),
  /** Seller IDs are `<marketplace>/<seller-id>`, which maps straight onto the URL. */
  seller: (id: string) => url(`sellers/${id}/`),
  hazards: () => url('hazards/'),
  hazard: (code: string) => url(`hazards/${code}/`),
  report: (productSlug: string, reportId: string) => url(`products/${productSlug}/#report-${reportId}`),
  guide: (name: string) => url(`guides/${name}/`),
  about: (name = '') => url(name ? `about/${name}/` : 'about/'),
  submissions: () => url('submissions/'),
  /** One person's own submissions, after signing in. */
  mySubmissions: () => url('submissions/mine/'),
  search: (q?: string) => url(q ? `search/?q=${encodeURIComponent(q)}` : 'search/'),
  api: (name: string) => url(`api/v1/${name}.json`),
};

/** Where contributions go. Set REPO_URL once the repo is on GitHub. */
export const REPO_URL = (process.env.REPO_URL || '').replace(/\/$/, '');
export const repoLink = (path = '') => (REPO_URL ? `${REPO_URL}/${path.replace(/^\//, '')}` : undefined);
/** A file in data/ as it is on main, e.g. a report's report.md. */
export const dataFileLink = (file: string) => repoLink(`blob/main/data/${file.replace(/^\//, '')}`);
