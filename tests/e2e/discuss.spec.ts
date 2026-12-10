/**
 * Links from a product page to GitHub: "Discuss on GitHub" (against a stubbed Worker at
 * https://submit.test) and each report's file. Build with REPO_URL=https://github.com/example/unearthed.
 */
import { expect, test, type Page } from '@playwright/test';

const API = 'https://submit.test';
const REPO = 'https://github.com/example/unearthed';
const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Content-Type': 'application/json' };

async function stubDiscuss(page: Page, reply: { status?: number; json: unknown }) {
  const seen: unknown[] = [];
  await page.route(`${API}/api/discuss`, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    seen.push(route.request().postDataJSON());
    return route.fulfill({ status: reply.status ?? 200, headers, body: JSON.stringify(reply.json) });
  });
  return seen;
}

test('"Discuss on GitHub" asks for the product’s discussion and goes there', async ({ page }) => {
  const discussion = `${REPO}/discussions/7`;
  const seen = await stubDiscuss(page, { json: { url: discussion } });
  await page.route(discussion, (route) => route.fulfill({ contentType: 'text/html', body: '<title>The discussion</title>' }));
  await page.goto('products/example-metal-desk-lamp/');
  const box = page.getByRole('region', { name: 'Talk about it' });
  await box.getByRole('link', { name: 'Discuss on GitHub' }).click();
  await expect(page).toHaveURL(discussion);
  expect(seen).toEqual([{ product: 'example-metal-desk-lamp' }]);
});

test('says why when the discussion can’t be opened, and offers the search instead', async ({ page }) => {
  await stubDiscuss(page, { status: 503, json: { error: 'unavailable', message: 'Discussions aren’t available at the moment. Try again later.' } });
  await page.goto('products/example-metal-desk-lamp/');
  const box = page.getByRole('region', { name: 'Talk about it' });
  const link = box.getByRole('link', { name: 'Discuss on GitHub' });
  // Without JavaScript, or opened in a new tab: a search of the repository's discussions.
  await expect(link).toHaveAttribute('href', `${REPO}/discussions?discussions_q=example-metal-desk-lamp`);
  await link.click();
  await expect(box.getByRole('status')).toContainText('Discussions aren’t available at the moment.');
  await expect(box.getByRole('status').getByRole('link', { name: 'discussions on GitHub' })).toHaveAttribute('href', `${REPO}/discussions?discussions_q=example-metal-desk-lamp`);
  await expect(link).toHaveText('Discuss on GitHub');
  expect(page.url()).toMatch(/products\/example-metal-desk-lamp\/$/);
});

test('each report links to its file on GitHub', async ({ page }) => {
  await page.goto('products/example-metal-desk-lamp/');
  await expect(page.locator('#report-2026-11-20-test4').getByRole('link', { name: /^View on GitHub\s*: report 2026-11-20-test4$/ })).toHaveAttribute(
    'href',
    `${REPO}/blob/main/data/reports/2026/2026-11-20-test4/report.md`,
  );
});
