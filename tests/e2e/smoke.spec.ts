/**
 * Smoke tests. Run against a build of the test fixture (tests/fixtures/valid), so the content
 * is known. They check pages render, links work under the base path, and the JS bits behave.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiSchemas, type ApiName } from '../../src/lib/api.ts';

function trackErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
}

test('home shows counters, latest reports and the scoreboard', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Still on sale');
  await expect(page.getByText('listings on sale when last checked')).toBeVisible();
  await expect(page.getByRole('table', { name: 'Marketplace scoreboard' }).getByRole('link', { name: 'Amazon UK' })).toBeVisible();
  await page.getByRole('heading', { name: 'Latest reports' }).scrollIntoViewIfNeeded();
  await page.getByRole('link', { name: /Black metal desk lamp/ }).first().click();
  await expect(page).toHaveURL(/products\/example-metal-desk-lamp\/$/);
  expect(errors).toEqual([]);
});

test('product page shows the evidence and the on-sale counter', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('products/example-metal-desk-lamp/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Black metal desk lamp/i);
  await expect(page.getByText('days since first reported')).toBeVisible();
  // The counter is updated in the browser, so it is at least the build-time value.
  const days = Number(await page.locator('[data-days-since]').first().textContent());
  expect(days).toBeGreaterThanOrEqual(67);
  await expect(page.getByRole('heading', { name: 'Seen on' })).toBeVisible();
  await expect(page.getByText(/As this item is sold by a third-party seller/).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Right of reply' })).toBeVisible();

  // The main photo isn't repeated as evidence when it backs up no finding; evidence photos say
  // what to look at.
  await expect(page.locator('[data-gallery] img[alt*="The lamp as delivered"]')).toHaveCount(0);
  await expect(page.locator('[data-gallery] img').first()).toHaveAttribute('alt', /Rating label.+Reported: /);

  // Zoomable gallery.
  await page.locator('[data-gallery] a').first().click();
  await expect(page.locator('.pswp')).toBeVisible();
  await expect(page.locator('.pswp__custom-caption')).toContainText('Rating label');
  await expect(page.locator('.pswp.pswp--ui-visible')).toBeVisible();
  await page.waitForTimeout(400); // let the opening animation finish
  await page.keyboard.press('Escape');
  await expect(page.locator('.pswp')).toBeHidden();
  expect(errors).toEqual([]);
});

test('a product’s video loads nothing from YouTube until it is played; a report links its video', async ({ page }) => {
  const errors = trackErrors(page);
  const youTube: string[] = [];
  await page.route(/youtube(-nocookie)?\.com|youtu\.be|ytimg\.com/, (route) => {
    youTube.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>player</title>' });
  });
  await page.goto('products/example-metal-desk-lamp/');
  const play = page.getByRole('link', { name: /^Play the video\s*: The continuity test on the earth pin\. Plays from YouTube$/ });
  await expect(play).toBeVisible();
  await expect(page.getByRole('link', { name: /^Video: The continuity test on the earth pin\./ })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=Ab3_dE-fGh1');
  expect(youTube).toEqual([]);

  await play.click();
  const frame = page.locator('[data-video-player] iframe');
  await expect(frame).toHaveAttribute('src', /^https:\/\/www\.youtube-nocookie\.com\/embed\/Ab3_dE-fGh1\?/);
  await expect(frame).toHaveAttribute('title', 'The continuity test on the earth pin.');
  await expect.poll(() => youTube.length).toBeGreaterThan(0);
  expect(youTube.every((u) => u.startsWith('https://www.youtube-nocookie.com/'))).toBe(true);
  expect(page.url()).toMatch(/products\/example-metal-desk-lamp\/$/);
  expect(errors).toEqual([]);
});

test('a product with several reports and listings groups them', async ({ page }) => {
  await page.goto('products/example-metal-desk-lamp/');
  await expect(page.getByText('3 reports from 3 buyers, 7 photos')).toBeVisible();
  await expect(page.locator('[data-buyer-count]')).toHaveText(/3\s*buyers have reported it/);
  await expect(page.getByRole('heading', { level: 2, name: 'Buyers’ reports (3)' })).toBeVisible();
  await expect(page.getByRole('link', { name: '3 listings on 2 marketplaces, 2 still on sale' })).toBeVisible();
  // Two listings on Amazon UK, one on eBay UK.
  await expect(page.getByRole('heading', { level: 3, name: /^Amazon UK · 2 listings, 1 still on sale$/ })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: /^eBay UK · 1 listing$/ })).toBeVisible();
  // One finding card per hazard, however many reports found it.
  const earth = page.locator('#findings + ul > li').filter({ hasText: 'Found in 3 reports' });
  await expect(earth).toHaveCount(1);
  await expect(earth.getByRole('link', { name: /^report / })).toHaveText(['report 2026-10-01-test1', 'report 2026-11-02-test2', 'report 2026-11-20-test4']);
  // Findings are worded as reported, never as fact; the timeline never claims "today".
  await expect(page.getByRole('heading', { name: 'What buyers reported' })).toBeVisible();
  await expect(page.locator('section[aria-labelledby="findings"]').getByText(/Reported: /).first()).toBeVisible();
  await expect(page.locator('#timeline ~ ol')).not.toContainText('Today');
  // Photos grouped by report; the same file name in two reports keeps its own label.
  await expect(page.locator('#evidence-2026-11-02-test2 [data-gallery] li').first()).not.toContainText('no earth connection');
  await expect(page.locator('#evidence-2026-11-20-test4 [data-gallery] li').first()).toContainText('Reported: no earth connection');
  // A report links to its listing, and the listing back to the report.
  await page.locator('#report-2026-11-20-test4').getByRole('link', { name: 'Amazon UK (ASIN B0TEST0003)' }).click();
  await expect(page).toHaveURL(/#listing-amazon-uk-B0TEST0003$/);
  await page.locator('#listing-amazon-uk-B0TEST0003').getByRole('link', { name: '2026-11-20-test4' }).click();
  await expect(page).toHaveURL(/#report-2026-11-20-test4$/);
});

test('a merged product redirects to the surviving record', async ({ page }) => {
  await page.goto('products/example-old-duplicate/');
  await expect(page).toHaveURL(/products\/example-metal-desk-lamp\/$/);
});

test('marketplace, seller and hazard pages render', async ({ page }) => {
  await page.goto('marketplaces/amazon-uk/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Amazon UK/i);
  await expect(page.getByText('What Amazon UK told buyers', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Example Lighting Store' }).first().click();
  await expect(page).toHaveURL(/sellers\/amazon-uk\/A1EXAMPLE0001\/$/);
  await expect(page.getByText('Also trades as')).toBeVisible();
  await page.goto('hazards/no-earth-connection/');
  await expect(page.getByRole('heading', { name: 'How to check safely' })).toBeVisible();
  await expect(page.getByText('Unplugged only')).toBeVisible();
});

const pages = [
  'products/',
  'marketplaces/',
  'sellers/',
  'hazards/',
  'guides/',
  'guides/check-your-product/',
  'guides/own-one/',
  'guides/report-it/',
  'guides/submit/',
  'guides/evidence-standard/',
  'about/',
  'about/methodology/',
  'about/right-of-reply/',
  'about/corrections/',
  'about/privacy/',
  'about/legal/',
  'about/data/',
];
for (const path of pages) {
  test(`renders ${path}`, async ({ page }) => {
    const errors = trackErrors(page);
    const res = await page.goto(path);
    expect(res?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test('search finds products and has filters', async ({ page }) => {
  await page.goto('search/?q=lamp');
  await expect(page.locator('.pagefind-ui__result-link').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.pagefind-ui__result-link', { hasText: 'Black metal desk lamp' })).toBeVisible();
  await expect(page.locator('.pagefind-ui__filter-name', { hasText: 'Marketplace' })).toBeVisible();
});

test('dark mode toggle persists', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('./');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: /light and dark/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('unknown pages get the 404 page', async ({ page }) => {
  const res = await page.goto('no-such-page/');
  expect(res?.status()).toBe(404);
  await expect(page.getByText('Nothing connected here')).toBeVisible();
});

test.describe('machine-readable outputs', () => {
  const names: ApiName[] = ['stats', 'products', 'listings', 'listing-index', 'marketplaces', 'sellers', 'hazards'];
  for (const name of names) {
    test(`api/v1/${name}.json matches its published schema`, async ({ request }) => {
      const res = await request.get(`api/v1/${name}.json`);
      expect(res.ok()).toBe(true);
      const body = await res.json();
      const r = apiSchemas[name].safeParse(body);
      expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    });
  }

  test('product JSON and photo URLs resolve', async ({ request }) => {
    const res = await request.get('api/v1/products/example-metal-desk-lamp.json');
    const body = apiSchemas.product.parse(await res.json());
    const photo = body.product.reports[0]!.photos[0]!.url;
    const img = await request.get(new URL(photo).pathname);
    expect(img.ok()).toBe(true);
    expect(img.headers()['content-type']).toContain('image/webp');
  });

  test('JSON Schema, CSV and RSS are published', async ({ request }) => {
    expect((await request.get('schema/reports.json')).ok()).toBe(true);
    expect((await request.get('schema/api/products.json')).ok()).toBe(true);
    const csv = await (await request.get('downloads/unearthed.csv')).text();
    expect(csv.split('\r\n')[0]).toContain('product_slug,product_name');
    const rss = await (await request.get('feed.xml')).text();
    expect(rss).toContain('<rss');
    expect(rss).toContain('Black metal desk lamp');
  });
});

test('"Bought this?": the check says the listing will be added to that product, and hands the product on', async ({ page }) => {
  await page.route('**/api/submissions', (r) => r.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { submissions: [] } }));
  await page.route('**/api/events/listing-check', (r) => r.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' } }));
  // The guide page, as the product page links there when online submission is off.
  await page.goto('guides/submit/#product=example-metal-desk-lamp');
  const check = page.getByRole('region', { name: 'Is it already on Unearthed?' });
  await expect(check.getByRole('link', { name: 'Black metal desk lamp sold as "X100"' })).toBeVisible();
  const result = check.getByRole('status');

  await check.getByLabel('Listing link').fill('https://www.ebay.co.uk/itm/999999999999');
  await check.getByRole('button', { name: 'Check' }).click();
  await expect(result).toContainText('A new listing of this product.');
  await expect(result).toContainText('Your report will add it to “Black metal desk lamp sold as "X100"”.');
  await expect(result).not.toContainText('Not on Unearthed yet.');
  const send = result.getByRole('link', { name: /I found a problem|Send your evidence/ });
  if (await check.getAttribute('data-online')) await expect(send).toHaveAttribute('href', /&route=problems&product=example-metal-desk-lamp$/);

  // A listing already recorded under another product: says so.
  await check.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0TEST0002');
  await check.getByRole('button', { name: 'Check' }).click();
  await expect(result).toContainText('Yes, it’s on Unearthed.');
  await expect(result).toContainText('That’s not “Black metal desk lamp sold as "X100"”.');
});

test('checks whether a listing is already on Unearthed, and links to it', async ({ page }) => {
  const errors = trackErrors(page);
  // Built with a submission API, the check also asks it about evidence waiting to be checked, and counts the check.
  await page.route('**/api/submissions', (r) => r.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { submissions: [] } }));
  await page.route('**/api/events/listing-check', (r) => r.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.goto('guides/check-your-product/');
  const check = page.getByRole('region', { name: 'Is it already on Unearthed?' });
  const link = check.getByLabel('Listing link');
  const result = check.getByRole('status');

  await link.fill('https://www.amazon.co.uk/Examplux-Desk-Lamp/dp/B0TEST0001/ref=sr_1_1?keywords=lamp');
  await check.getByRole('button', { name: 'Check' }).click();
  await expect(result).toContainText('Yes, it’s on Unearthed.');
  await expect(result).toContainText('Amazon UK ASIN B0TEST0001');
  await expect(result.getByRole('link', { name: 'Add your evidence' })).toBeVisible();
  const axe = await new AxeBuilder({ page }).include('[data-already-reported]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

  await link.fill('https://www.ebay.co.uk/itm/999999999999');
  await link.press('Enter');
  await expect(result).toContainText('Not on Unearthed yet.');
  await expect(result.getByRole('link', { name: 'search by its name or model code' })).toHaveAttribute('href', /search\/$/);
  // Hands the clean link to the submission form.
  // Both routes through the form, each with the link and the route.
  await expect(result.getByRole('link', { name: 'No problems found' })).toHaveAttribute('href', /#url=https%3A%2F%2Fwww\.ebay\.co\.uk%2Fitm%2F999999999999&route=none$/);
  await expect(result.getByRole('link', { name: 'I found a problem' })).toHaveAttribute('href', /#url=https%3A%2F%2Fwww\.ebay\.co\.uk%2Fitm%2F999999999999&route=problems$/);

  await link.fill('https://shop.example.com/lamp');
  await link.press('Enter');
  await expect(result).toContainText('We don’t cover shop.example.com yet');

  await link.fill('www.amazon.co.uk/dp/B0TEST0001');
  await link.press('Enter');
  await result.getByRole('link', { name: 'See the evidence' }).click();
  await expect(page).toHaveURL(/products\/example-metal-desk-lamp\/#listing-amazon-uk-B0TEST0001$/);
  await expect(page.locator('#listing-amazon-uk-B0TEST0001')).toBeInViewport();
  expect(errors).toEqual([]);
});

test('a product only ever checked is listed as "no problems found", never as safe, and kept apart', async ({ page, request }) => {
  const errors = trackErrors(page);
  await page.goto('checked/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Checked');
  await expect(page.getByText(/not a list of safe products/i)).toBeVisible();
  await page.getByRole('link', { name: /White USB plug charger/ }).first().click();
  await expect(page).toHaveURL(/products\/example-usb-charger\/$/);
  await expect(page.getByText('Checked: no problems found', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(/not a safety certificate/i).filter({ visible: true }).first()).toBeVisible();
  // Each check is worded as what passed, not as the problem.
  const checked = page.getByRole('region', { name: 'What was checked' });
  await expect(checked.getByText(/Plug marked BS 1363$/)).toBeVisible();
  await expect(checked).not.toContainText('Plug does not meet BS 1363');
  // The seller isn't named.
  await expect(page.getByText('Example Lamps UK')).toHaveCount(0);
  await expect(page.getByText('A third-party seller').filter({ visible: true }).first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/\bsafe product\b/i);

  // Kept out of the list of reported products.
  await page.goto('products/');
  await expect(page.getByRole('link', { name: /White USB plug charger/ })).toHaveCount(0);

  // The listing check says what was found.
  await page.route('**/api/submissions', (r) => r.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { submissions: [] } }));
  await page.route('**/api/events/listing-check', (r) => r.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.goto('guides/check-your-product/');
  const check = page.getByRole('region', { name: 'Is it already on Unearthed?' });
  await check.getByLabel('Listing link').fill('https://www.ebay.co.uk/itm/987654321098');
  await check.getByRole('button', { name: 'Check' }).click();
  await expect(check.getByRole('status')).toContainText('Checked: no problems found.');
  await expect(check.getByRole('link', { name: 'See what was checked' })).toBeVisible();

  const product = await (await request.get('api/v1/products/example-usb-charger.json')).json();
  expect(product.product).toMatchObject({ kind: 'checked', sellers: [] });
  expect(product.product.listings[0]).toMatchObject({ has_problems: false, seller: null });
  expect(errors).toEqual([]);
});

test('pages about named products, sellers and marketplaces say whose evidence it is and what was checked', async ({ page }) => {
  for (const path of ['products/example-metal-desk-lamp/', 'sellers/amazon-uk/A1EXAMPLE0001/', 'marketplaces/amazon-uk/']) {
    await page.goto(path);
    const note = page.locator('[data-evidence-note]');
    await expect(note).toContainText('reports are buyers’ own photos and accounts');
    await expect(note.getByRole('link', { name: 'How we check' })).toHaveAttribute('href', /about\/methodology\/#verification$/);
  }
  // Named sellers are linked to reported products, not called sellers of dangerous ones.
  await page.goto('sellers/amazon-uk/A1EXAMPLE0001/');
  await expect(page.locator('main')).not.toContainText(/dangerous/i);
  await page.goto('about/legal/');
  await expect(page.getByRole('heading', { name: 'What maintainers check, and what they don’t' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'If you think something here is wrong or unlawful' })).toBeVisible();
  // Every complaint and change goes through the correction form; nowhere offers the contact address for them.
  for (const path of ['about/legal/', 'about/corrections/', 'about/right-of-reply/']) {
    await page.goto(path);
    await expect(page.locator('main a[href^="mailto:"]')).toHaveCount(0);
    await expect(page.locator('main').getByText(/correction form/i).first()).toBeVisible();
  }
});
