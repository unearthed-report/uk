// @ts-check
import path from 'node:path';
import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import sitemap from '@astrojs/sitemap';
import { satteri } from '@astrojs/markdown-satteri';
import { safeMarkdownPlugin } from './src/lib/safe-markdown.ts';
import pruneUnreferencedImages from './integrations/prune-unreferenced-images.mjs';
import { loadRawData } from './src/lib/fs-data.ts';
import { testShopIds, testShopPagePaths } from './src/lib/test-shop-data.ts';

/**
 * Environment:
 *   BASE_PATH    where the site is served, e.g. "/unearthed" for org.github.io/unearthed (default "/")
 *   SITE_URL     the public origin (default "https://unearthed.org.uk"; used for canonical links, RSS, sitemap)
 *   DATA_DIR     data directory (default "data"; tests build from tests/fixtures/valid)
 *   SHOW_DRAFTS  "1" to publish drafts and unreviewed reports (always on in `astro dev`)
 *   PHOTOS_URL   where the photos' sizes are served (src/lib/images.ts; the build reads sizes.json there)
 */
const base = process.env.BASE_PATH || '/';
const site = process.env.SITE_URL || 'https://unearthed.org.uk';
const dataDir = path.resolve(process.env.DATA_DIR || 'data');
// The test shop's pages (src/lib/test-shop.ts) and the products and sellers merged from it
// (src/lib/test-shop-data.ts) stay out of the sitemap.
const testPages = ['/test-products/', ...testShopPagePaths(testShopIds(loadRawData(dataDir).data))];
// Pages marked noindex stay out of the sitemap too.
const noindexPages = ['/search/', '/alerts/'];

export default defineConfig({
  site,
  base,
  trailingSlash: 'ignore',
  build: { format: 'directory' },
  // Listen on IPv4 localhost: the dev container's port forwarding connects to 127.0.0.1, and
  // Node otherwise may bind only to IPv6 ::1, which shows up as ERR_EMPTY_RESPONSE in the browser.
  server: { host: '127.0.0.1', port: 4321 },
  integrations: [sitemap({ filter: (page) => ![...testPages, ...noindexPages].some((p) => page.includes(p)) }), pruneUnreferencedImages()],
  // Report and response bodies are contributors' words: Markdown only, no HTML, and only safe links
  // (src/lib/safe-markdown.ts).
  markdown: { processor: satteri({ mdastPlugins: [safeMarkdownPlugin] }) },
  vite: {
    plugins: [tailwindcss()],
    resolve: { alias: { '@data': dataDir } },
    server: { fs: { allow: ['.', dataDir] } },
  },
});
