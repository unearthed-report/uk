/**
 * The online submission form, against a stubbed submission Worker at https://submit.test
 * (build with SUBMIT_API=https://submit.test).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const API = 'https://submit.test';
const PHOTO = 'tests/fixtures/valid/reports/2026/2026-11-02-test2/photos/01-plug-face.jpg';
const PHOTO_2 = 'tests/fixtures/valid/reports/2026/2026-10-01-test1/photos/01-as-delivered.jpg';

const SUBMISSION = {
  id: '2026-12-07-ab12',
  title: 'Retro lamp sold as T1004',
  listing: 'amazon-uk/B0WEBLAMP1',
  submittedBy: 'anonymous',
  createdAt: '2026-12-07T10:00:00Z',
  updatedAt: '2026-12-07T10:00:00Z',
};
const OPENED = { ...SUBMISSION, state: 'open', pr: { number: 9, url: 'https://github.com/example/unearthed/pull/9' } };

async function stubApi(
  page: Page,
  onSubmit: (body: Buffer) => void = () => {},
  opts: { open?: boolean; submitError?: boolean; alreadySubmitted?: boolean; details?: Record<string, unknown>; newAccount?: boolean; suggest?: Record<string, unknown> } = {},
) {
  let submitted = false;
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Content-Type': 'application/json' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (path === '/api/status')
      return route.fulfill({
        headers,
        body: JSON.stringify(
          opts.open === false
            ? { open: false, reason: 'busy', message: 'Online submission is very busy right now.', fallbackUrl: 'https://github.com/example/unearthed/issues/new?template=submit-evidence.yml' }
            : { open: true, fallbackUrl: 'https://github.com/example/unearthed/issues/new?template=submit-evidence.yml' },
        ),
      });
    if (path === '/api/submissions/2026-12-07-ab12') return route.fulfill({ headers, body: JSON.stringify({ submission: OPENED }) });
    if (path === '/api/submissions')
      return route.fulfill({
        headers,
        body: JSON.stringify({
          submissions: [
            { ...SUBMISSION, id: '2026-12-07-zz99', state: 'queued', submittedBy: '@someone' },
            // Busy: booked a slot three hours from now.
            { ...SUBMISSION, id: '2026-12-07-yy88', state: 'queued', expectedAt: new Date(Date.now() + 3 * 3_600_000).toISOString() },
            { ...OPENED, state: 'open' },
          ],
        }),
      });
    const signedIn = req.headers()['authorization'] === 'Bearer good-token';
    if (!signedIn) return route.fulfill({ status: 401, headers, body: JSON.stringify({ error: { code: 'signed-out', message: 'Please sign in.' } }) });
    if (path === '/api/me')
      return route.fulfill({
        headers,
        body: JSON.stringify({
          login: 'octo',
          name: 'Octo',
          ...(opts.newAccount && {
            notice: {
              code: 'account-too-new',
              message: 'Your GitHub account is too new to submit online. To keep out throwaway accounts, online submission needs an account at least 30 days old.',
              fallbackUrl: 'https://github.com/example/unearthed/issues/new?template=submit-evidence.yml',
            },
          }),
        }),
      });
    if (path === '/api/me/submissions')
      return route.fulfill({
        headers,
        body: JSON.stringify({
          submissions: submitted ? [OPENED] : [],
          pullRequests: [{ number: 3, url: 'https://github.com/example/unearthed/pull/3', title: 'Fix a typo', state: 'merged', createdAt: '2026-12-01T00:00:00Z' }],
        }),
      });
    if (path === '/api/lookup')
      return route.fulfill({
        headers,
        body: JSON.stringify({
          marketplace: 'amazon-uk',
          marketplaceName: 'Amazon UK',
          listingId: 'B0WEBLAMP1',
          canonicalUrl: 'https://www.amazon.co.uk/dp/B0WEBLAMP1',
          details: opts.details ?? {
            title: 'Retro Lamp E27 40W T1004, Industrial Desk Light',
            sellerName: 'Lamp Shop',
            sellerId: 'A9LAMPSHOP',
            soldBy: 'third-party',
            fulfilledBy: 'marketplace',
            priceGbp: 45.99,
            brand: 'Retrolux',
            modelNumber: 'RL-100',
          },
          seller: { businessName: 'LAMP SHOP TRADING LTD', businessAddress: '1 Example Road, Hong Kong', vatNumber: 'GB123456789' },
          // Optional AI help comes with the lookup; without `suggest` there's none, and the form carries on.
          ...(opts.suggest && { suggestion: opts.suggest }),
          ...(opts.alreadySubmitted && { yourSubmission: OPENED }),
        }),
      });
    if (path === '/api/submit') {
      onSubmit(req.postDataBuffer()!);
      if (opts.submitError)
        return route.fulfill({
          status: 503,
          headers,
          body: JSON.stringify({ error: { code: 'busy', message: 'Online submission is very busy right now. Nothing was sent.', fallbackUrl: 'https://github.com/example/unearthed/issues/new?template=submit-evidence.yml' } }),
        });
      submitted = true;
      return route.fulfill({
        status: 202,
        headers,
        body: JSON.stringify({ reportId: SUBMISSION.id, submission: { ...SUBMISSION, state: 'queued' }, statusUrl: 'https://example.org/submissions/#2026-12-07-ab12' }),
      });
    }
    return route.fulfill({ status: 404, headers, body: '{}' });
  });
}

test.beforeEach(async ({ request }) => {
  // Checked without loading the page: a later goto to `#session=…` would only change the fragment.
  const html = await (await request.get('guides/submit/online/')).text();
  test.skip(!html.includes('id="submit-app"'), 'built without SUBMIT_API');
});

test('signed out: offers GitHub sign-in and hides the form', async ({ page }) => {
  await page.goto('guides/submit/online/');
  await expect(page.getByRole('link', { name: 'Sign in with GitHub' })).toHaveAttribute('href', `${API}/auth/login`);
  await expect(page.locator('#submit-form')).toBeHidden();
});

test('shows a sign-in error from the Worker and clears the URL fragment', async ({ page }) => {
  await page.goto('guides/submit/online/#error=Sign-in%20expired.');
  await expect(page.getByRole('alert')).toHaveText('Sign-in expired.');
  expect(new URL(page.url()).hash).toBe('');
});

test('fills in from the listing and submits evidence with a cleaned photo', async ({ page }) => {
  let sent = '';
  await stubApi(page, (b) => (sent = b.toString('latin1')));
  await page.goto('guides/submit/online/#session=good-token');
  await expect(page.getByText('Signed in as octo')).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');

  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByText('new to Unearthed. We filled in')).toBeVisible();
  await expect(page.getByLabel('Listing title, exactly as shown')).toHaveValue('Retro Lamp E27 40W T1004, Industrial Desk Light');
  await expect(page.getByLabel('Seller name, as shown after “Sold by”')).toHaveValue('Lamp Shop');
  // The looked-up marketplace's own hint (data/marketplaces/amazon-uk.yaml: seller_id_hint).
  await expect(page.getByText('The part after “seller=” in the seller’s page address.')).toBeVisible();
  await expect(page.getByLabel('Business name on the seller’s profile (optional)')).toHaveValue('LAMP SHOP TRADING LTD');
  await expect(page.getByLabel('Business address on the seller’s profile (optional)')).toHaveValue('1 Example Road, Hong Kong');
  await expect(page.getByLabel('Who stored and shipped it?')).toHaveValue('marketplace');
  await expect(page.getByLabel('Short, neutral product name')).toHaveValue('Retro Lamp E27 40W T1004');
  await expect(page.getByLabel('Category')).toHaveValue('lamp');
  await expect(page.getByLabel('One plain sentence describing it')).toHaveValue('Retro Lamp E27 40W T1004, sold on Amazon UK under the Retrolux brand.');
  await expect(page.getByLabel('Model codes (optional, comma-separated)')).toHaveValue('RL-100, T1004');
  await expect(page.getByLabel('Brand names (optional, comma-separated)')).toHaveValue('Retrolux');
  await expect(page.getByLabel('Price paid in £ (optional)')).toHaveValue('45.99');
  await page.getByLabel('Short, neutral product name').fill('Retro lamp sold as T1004');

  await page.getByRole('radio', { name: /I found a problem/ }).check();
  await page.getByRole('checkbox', { name: /No earth connection/i }).check();
  await page.getByLabel('What you saw or measured: No earth connection', { exact: true }).fill('The earth pin is plastic.');

  await page.getByLabel('Add photos').setInputFiles(PHOTO);
  await expect(page.getByText(/location data removed/)).toBeVisible();
  await page.getByLabel('What does it show?').fill('The plug face.');
  await page.getByLabel('Kind').selectOption('plug');
  // A channel isn't a video.
  await page.getByLabel('A video on YouTube (optional)').fill('https://www.youtube.com/@SomeChannel');

  await page.getByRole('button', { name: 'Add someone you told' }).click();
  await page.getByLabel('Organisation').fill('Amazon UK customer service');

  await page.getByRole('button', { name: 'Submit evidence' }).click();
  await expect(page.getByText(/Please tick the box/)).toBeVisible();
  await page.getByRole('checkbox', { name: /I understand this becomes a public pull request/ }).check();
  await page.getByRole('button', { name: 'Submit evidence' }).click();
  await expect(page.getByText(/The video link must be to one YouTube video/)).toBeVisible();
  await page.getByLabel('A video on YouTube (optional)').fill('https://youtu.be/Ab3_dE-fGh1');
  await page.getByLabel('What does the video show?').fill('The continuity test.');
  await page.getByRole('button', { name: 'Submit evidence' }).click();
  await expect(page.getByText('Tell us what happened under “In your own words”.')).toBeVisible();
  await page.getByLabel('What you bought, what you found, and what happened next').fill('I bought it and opened the plug.');
  await page.getByLabel('Email me about this submission (optional)').fill('buyer@example.com');
  await page.getByRole('button', { name: 'Submit evidence' }).click();

  // The form is replaced by a thank-you panel that follows the submission until its pull request opens.
  await expect(page.getByRole('heading', { name: 'Thank you' })).toBeVisible();
  await expect(page.locator('#submit-form')).toBeHidden();
  await expect(page.getByText('2026-12-07-ab12').first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'View your pull request on GitHub' })).toHaveAttribute('href', 'https://github.com/example/unearthed/pull/9');
  await expect(page.getByRole('link', { name: 'Pull request #9 on GitHub' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Fix a typo' })).toBeVisible();
  await page.getByRole('button', { name: 'Submit more evidence' }).click();
  await expect(page.getByLabel('Listing link')).toHaveValue('');
  await expect(page.getByLabel('Listing link')).toBeFocused();

  const json = JSON.parse(sent.match(/name="data"\r\n\r\n(.*?)\r\n--/s)![1]!);
  expect(json).toMatchObject({
    listingUrl: 'https://www.amazon.co.uk/dp/B0WEBLAMP1',
    video: { url: 'https://youtu.be/Ab3_dE-fGh1', caption: 'The continuity test.' },
    listing: {
      title: 'Retro Lamp E27 40W T1004, Industrial Desk Light',
      soldBy: 'third-party',
      fulfilledBy: 'marketplace',
      sellerName: 'Lamp Shop',
      sellerId: 'A9LAMPSHOP',
      sellerBusinessName: 'LAMP SHOP TRADING LTD',
      sellerBusinessAddress: '1 Example Road, Hong Kong',
      sellerNotes: expect.stringContaining('VAT number GB123456789'),
    },
    product: { name: 'Retro lamp sold as T1004', category: 'lamp', modelCodes: ['RL-100', 'T1004'], brands: ['Retrolux'] },
    priceGbp: 45.99,
    findings: [{ hazard: 'no-earth-connection', description: 'The earth pin is plastic.', photos: [0] }],
    photos: [{ caption: 'The plug face.', kind: 'plug' }],
    actions: [{ to: 'marketplace', organisation: 'Amazon UK customer service', outcome: 'declined' }],
    credit: 'anonymous',
    confirmPublic: true,
  });
  // The address goes as its own field, never inside the submission.
  expect(sent).toContain('name="notifyEmail"\r\n\r\nbuyer@example.com');
  expect(JSON.stringify(json)).not.toContain('buyer@example.com');
  expect(sent).toContain('filename="photo-1.jpg"');
  expect(sent).toContain('name="previews"; filename="photo-1-preview.jpg"');
  expect(sent).not.toContain('Exif');
});

test('the signed-in form has no detectable accessibility violations', async ({ page }) => {
  await stubApi(page);
  await page.goto('guides/submit/online/#session=good-token');
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();
  await page.getByRole('radio', { name: /I found a problem/ }).check();
  await page.getByRole('checkbox', { name: /No earth connection/i }).check();
  await page.getByRole('button', { name: 'Add someone you told' }).click();
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    const summary = results.violations.map((v) => `${v.id}: ${v.help} — ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    expect(summary, summary.join('\n')).toEqual([]);
  }
});

test('when GitHub is busy, says so up front and links to the GitHub form', async ({ page }) => {
  await stubApi(page, () => {}, { open: false });
  await page.goto('guides/submit/online/#session=good-token');
  await expect(page.getByText(/very busy right now/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Use the GitHub form instead' })).toHaveAttribute('href', /issues\/new\?template=submit-evidence\.yml/);
});

test('tells a new GitHub account up front that it can’t submit online, and links to the GitHub form', async ({ page }) => {
  await stubApi(page, () => {}, { newAccount: true });
  await page.goto('guides/submit/online/#session=good-token');
  await expect(page.getByText(/too new to submit online/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Use the GitHub form instead' })).toHaveAttribute('href', /issues\/new\?template=submit-evidence\.yml/);
});

test('if a submission fails, offers the GitHub form and copies the answers', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'clipboard permissions');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await stubApi(page, () => {}, { submitError: true });
  await page.goto('guides/submit/online/#session=good-token');
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByLabel('Short, neutral product name')).not.toHaveValue('');
  await page.getByRole('radio', { name: /I found a problem/ }).check();
  await page.getByRole('checkbox', { name: /No earth connection/i }).check();
  await page.getByLabel('What you saw or measured: No earth connection', { exact: true }).fill('The earth pin is plastic.');
  await page.getByRole('checkbox', { name: /I understand this becomes a public pull request/ }).check();
  await page.getByRole('button', { name: 'Submit evidence' }).click();
  await expect(page.getByText(/needs at least one photo/)).toBeVisible();
  await page.getByLabel('Add photos').setInputFiles(PHOTO);
  await page.getByLabel('What does it show?').fill('The plug face.');
  await page.getByLabel('What you bought, what you found, and what happened next').fill('I bought it.');
  await page.getByRole('button', { name: 'Submit evidence' }).click();
  await expect(page.getByText(/Nothing was sent/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the GitHub form' })).toHaveAttribute('href', /submit-evidence\.yml/);
  await page.getByRole('button', { name: 'Copy my answers' }).click();
  await expect(page.getByText(/^Copied\./)).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('Listing: https://www.amazon.co.uk/dp/B0WEBLAMP1');
  expect(copied).toContain('What I saw: The earth pin is plastic.');
});

test('suggests a product already on Unearthed and adds the new listing to it', async ({ page }) => {
  let sent = '';
  await stubApi(page, (b) => (sent = b.toString('latin1')), {
    details: { title: 'Lumexample X100 Adjustable Black Metal Desk Lamp', soldBy: 'marketplace', fulfilledBy: 'marketplace', brand: 'Lumexample' },
  });
  await page.goto('guides/submit/online/#session=good-token');
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();

  const group = page.getByRole('group', { name: 'Is it one of these products already on Unearthed?' });
  await expect(group).toBeVisible();
  const match = group.getByRole('radio', { name: /Black metal desk lamp sold as "X100"/ });
  await expect(group.getByText(/same model code X100; same brand Lumexample/)).toBeVisible();
  await expect(group.getByRole('link', { name: 'Black metal desk lamp sold as "X100"' })).toHaveAttribute('href', /\/products\/example-metal-desk-lamp\/$/);
  await expect(group.getByRole('radio', { name: 'No, it’s a different product' })).toBeChecked();
  await expect(page.getByLabel('Short, neutral product name')).toBeVisible();
  await match.check();
  await expect(page.getByLabel('Short, neutral product name')).toBeHidden();

  await page.getByRole('radio', { name: /I found a problem/ }).check();
  await page.getByRole('checkbox', { name: /No earth connection/i }).check();
  await page.getByLabel('What you saw or measured: No earth connection', { exact: true }).fill('No earth wire inside.');
  await page.getByLabel('Add photos').setInputFiles(PHOTO);
  await page.getByLabel('What does it show?').fill('Inside the base.');
  await page.getByLabel('What you bought, what you found, and what happened next').fill('Same lamp, another listing.');
  await page.getByRole('checkbox', { name: /I understand this becomes a public pull request/ }).check();
  await page.getByRole('button', { name: 'Submit evidence' }).click();
  await expect(page.getByRole('heading', { name: 'Thank you' })).toBeVisible();

  const json = JSON.parse(sent.match(/name="data"\r\n\r\n(.*?)\r\n--/s)![1]!);
  expect(json.existingProduct).toBe('example-metal-desk-lamp');
  expect(json.product).toBeUndefined();
  expect(json.heroPhoto).toBeUndefined();
  expect(json.listing).toMatchObject({ title: 'Lumexample X100 Adjustable Black Metal Desk Lamp', soldBy: 'marketplace' });
});

test('"Bought this?" on a product page adds the new listing to that product, through sign-in', async ({ page }) => {
  let sent = '';
  // A title that matches nothing: the product comes from the link, not from suggestions.
  await stubApi(page, (b) => (sent = b.toString('latin1')), { details: { title: 'Oil Filled Radiator Heater 2kW', soldBy: 'marketplace', fulfilledBy: 'seller' } });
  await page.goto('products/example-metal-desk-lamp/');
  await page.getByRole('link', { name: 'Add your report' }).click();
  await expect(page).toHaveURL(/\/guides\/submit\/online\/$/);
  const pinned = page.getByRole('status').filter({ hasText: 'Your report will be added to' });
  await expect(pinned.getByRole('link', { name: 'Black metal desk lamp sold as "X100"' })).toBeVisible();

  // Back from GitHub sign-in (a new page load): still pinned.
  await page.goto('guides/submit/online/?back#session=good-token');
  await expect(pinned).toBeVisible();
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByLabel('Listing title, exactly as shown')).toHaveValue('Oil Filled Radiator Heater 2kW');
  await expect(page.getByLabel('Short, neutral product name')).toBeHidden();
  await expect(page.getByRole('group', { name: 'Is it one of these products already on Unearthed?' })).toBeHidden();

  await page.getByRole('radio', { name: /I found a problem/ }).check();
  await page.getByRole('checkbox', { name: /No earth connection/i }).check();
  await page.getByLabel('What you saw or measured: No earth connection', { exact: true }).fill('No earth wire inside.');
  await page.getByLabel('Add photos').setInputFiles(PHOTO);
  await page.getByLabel('What does it show?').fill('Inside the base.');
  await page.getByLabel('What you bought, what you found, and what happened next').fill('Same lamp, another listing.');
  await page.getByRole('checkbox', { name: /I understand this becomes a public pull request/ }).check();
  await page.getByRole('button', { name: 'Submit evidence' }).click();
  await expect(page.getByRole('heading', { name: 'Thank you' })).toBeVisible();
  await expect(pinned).toBeHidden();

  const json = JSON.parse(sent.match(/name="data"\r\n\r\n(.*?)\r\n--/s)![1]!);
  expect(json.existingProduct).toBe('example-metal-desk-lamp');
  expect(json.product).toBeUndefined();
  expect(json.listing).toMatchObject({ title: 'Oil Filled Radiator Heater 2kW', soldBy: 'marketplace' });
});

test('"It’s a different product" drops the product from the link and asks for its details', async ({ page }) => {
  await stubApi(page, () => {}, { details: { title: 'Oil Filled Radiator Heater 2kW', soldBy: 'marketplace', fulfilledBy: 'seller' } });
  await page.goto('guides/submit/online/#product=example-metal-desk-lamp&session=good-token');
  await page.getByRole('button', { name: 'It’s a different product' }).click();
  await expect(page.getByText('Your report will be added to')).toBeHidden();
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByLabel('Short, neutral product name')).toBeVisible();
});

test('"Your submissions": a button under the check, sign-in that comes back to the page, and the list', async ({ page }) => {
  await stubApi(page);
  await page.goto('guides/submit/');
  await page.getByRole('region', { name: 'Is it already on Unearthed?' }).getByRole('link', { name: 'Your submissions' }).click();
  await expect(page).toHaveURL(/\/submissions\/mine\/$/);
  await expect(page.getByRole('heading', { name: 'Your submissions', level: 1 })).toBeVisible();
  // Signed out: sign-in asks the Worker to come back here.
  await expect(page.getByRole('link', { name: 'Sign in with GitHub' })).toHaveAttribute('href', `${API}/auth/login?to=mine`);

  // Back from sign-in.
  await page.goto('submissions/mine/?back#session=good-token');
  await expect(page).toHaveURL(/\/submissions\/mine\/\?back$/);
  await expect(page.getByText('Signed in as octo.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Fix a typo' })).toBeVisible();
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

  // The same session works on the form, which links back.
  await page.goto('guides/submit/online/');
  await page.getByRole('link', { name: 'Your submissions' }).click();
  await expect(page.getByText('Signed in as octo.')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('link', { name: 'Sign in with GitHub' })).toBeVisible();
});

test('a new product: the submitter chooses its main photo', async ({ page }) => {
  let sent = '';
  await stubApi(page, (b) => (sent = b.toString('latin1')));
  await page.goto('guides/submit/online/#session=good-token');
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByText('new to Unearthed. We filled in')).toBeVisible();

  await page.getByRole('radio', { name: /I found a problem/ }).check();
  await page.getByRole('checkbox', { name: /No earth connection/i }).check();
  await page.getByLabel('What you saw or measured: No earth connection', { exact: true }).fill('The earth pin is plastic.');

  const hint = page.getByText('Choose its main photo');
  const main = page.getByRole('radio', { name: 'Use as the product’s main photo' });
  await page.getByLabel('Add photos').setInputFiles(PHOTO);
  // With one photo there's nothing to choose.
  await expect(hint).toBeHidden();
  await expect(main).toBeHidden();
  await page.getByLabel('Add photos').setInputFiles(PHOTO_2);
  await expect(hint).toBeVisible();
  await expect(main).toHaveCount(2);
  await page.getByLabel('What does it show?').nth(0).fill('The plug face.');
  await page.getByLabel('What does it show?').nth(1).fill('The whole lamp.');
  // Until the submitter picks one, it follows the site's own choice: the first photo of the product.
  await expect(main.nth(0)).toBeChecked();
  await page.getByLabel('Kind').nth(0).selectOption('plug');
  await expect(main.nth(1)).toBeChecked();
  // Once picked, it stays.
  await main.nth(0).check();
  await page.getByLabel('Kind').nth(1).selectOption('packaging');
  await expect(main.nth(0)).toBeChecked();

  await page.getByLabel('What you bought, what you found, and what happened next').fill('I bought it and opened the plug.');
  await page.getByRole('checkbox', { name: /I understand this becomes a public pull request/ }).check();
  await page.getByRole('button', { name: 'Submit evidence' }).click();
  await expect(page.getByRole('heading', { name: 'Thank you' })).toBeVisible();
  const json = JSON.parse(sent.match(/name="data"\r\n\r\n(.*?)\r\n--/s)![1]!);
  expect(json.heroPhoto).toBe(0);
  expect(json.photos).toEqual([
    { caption: 'The plug face.', kind: 'plug' },
    { caption: 'The whole lamp.', kind: 'packaging' },
  ]);
});

test('suggests nothing for a product it doesn’t know, and asks for its details', async ({ page }) => {
  await stubApi(page, () => {}, { details: { title: 'Oil Filled Radiator Heater 2kW', soldBy: 'marketplace', fulfilledBy: 'seller' } });
  await page.goto('guides/submit/online/#session=good-token');
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByLabel('Short, neutral product name')).toHaveValue('Oil Filled Radiator Heater 2kW');
  await expect(page.getByRole('group', { name: 'Is it one of these products already on Unearthed?' })).toBeHidden();
  // Typing a known model code brings up the suggestion.
  await page.getByLabel('Model codes (optional, comma-separated)').fill('X100');
  await expect(page.getByRole('radio', { name: /Black metal desk lamp sold as "X100"/ })).toBeVisible();
});

test('takes AI suggestions in place of its own guesses only, and similar products as hints', async ({ page }) => {
  const suggest = { name: 'Oil filled warmer', category: 'heater', similar: ['example-travel-adaptor', 'not-a-product'] };
  await stubApi(page, () => {}, { details: { title: 'Portable Oil Filled Warmer 2kW, 7 Fins', soldBy: 'marketplace', fulfilledBy: 'seller' }, suggest });
  await page.goto('guides/submit/online/#session=good-token');
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByLabel('Short, neutral product name')).toHaveValue('Oil filled warmer');
  await expect(page.getByLabel('Category')).toHaveValue('heater');
  await expect(page.getByLabel('One plain sentence describing it')).toHaveValue('Oil filled warmer, sold on Amazon UK.');
  const group = page.getByRole('group', { name: 'Is it one of these products already on Unearthed?' });
  await expect(group.getByRole('radio', { name: /EU-to-UK travel adaptor with no fuse/ })).toBeVisible();
  await expect(group.getByText('similar description')).toBeVisible();
  await expect(group.getByRole('radio')).toHaveCount(2); // that one and "No, it's a different product"
});

test('keeps what you changed yourself, and never asks the AI from the browser', async ({ page }) => {
  const suggest = { name: 'Oil filled warmer', category: 'heater', similar: [] };
  await stubApi(page, () => {}, { details: { title: 'Portable Oil Filled Warmer 2kW, 7 Fins', soldBy: 'marketplace', fulfilledBy: 'seller' }, suggest });
  const calls: string[] = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.origin === API && r.method() === 'POST') calls.push(url.pathname);
  });
  await page.goto('guides/submit/online/#session=good-token');
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByLabel('Short, neutral product name')).toHaveValue('Oil filled warmer');
  await page.getByLabel('Short, neutral product name').fill('My own name');
  await page.getByLabel('Category').selectOption('other');
  await page.getByLabel('Listing title, exactly as shown').fill('Portable Oil Filled Warmer 2kW, 9 Fins');
  await page.getByLabel('Listing title, exactly as shown').blur();
  // Another lookup brings the same suggestion; what was changed by hand stays.
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP2');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect.poll(() => calls).toEqual(['/api/lookup', '/api/lookup']);
  await page.waitForTimeout(200);
  await expect(page.getByLabel('Short, neutral product name')).toHaveValue('My own name');
  await expect(page.getByLabel('Category')).toHaveValue('other');
});

test('warns when you already have a submission in progress for the listing', async ({ page }) => {
  await stubApi(page, () => {}, { alreadySubmitted: true });
  await page.goto('guides/submit/online/#session=good-token');
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByText(/You already sent evidence for this listing/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'its pull request' })).toHaveAttribute('href', 'https://github.com/example/unearthed/pull/9');
});

test('the listing check mentions evidence for it that’s waiting to be checked, and counts the check without the link', async ({ page }) => {
  await stubApi(page);
  const events: string[] = [];
  await page.route(`${API}/api/events/listing-check`, (route) => {
    events.push(route.request().postData() ?? '');
    return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.goto('guides/submit/');
  const check = page.getByRole('region', { name: 'Is it already on Unearthed?' });
  await expect(check.getByRole('link', { name: 'privacy' })).toBeVisible();
  await check.getByLabel('Listing link').fill('https://www.amazon.co.uk/Lamp/dp/B0WEBLAMP1?tag=someone-21&order=203-1234567');
  await check.getByRole('button', { name: 'Check' }).click();
  const result = check.getByRole('status');
  await expect(result).toContainText('Not on Unearthed yet.');
  await expect(result).toContainText('waiting to be checked');
  await expect(result.getByRole('link', { name: 'submission 2026-12-07-zz99' })).toHaveAttribute('href', /submissions\/#2026-12-07-zz99$/);
  await expect.poll(() => events.length).toBe(1);
  expect(JSON.parse(events[0]!)).toEqual({ outcome: 'new', host: 'www.amazon.co.uk', listing: 'amazon-uk/B0WEBLAMP1' });
  expect(events[0]).not.toMatch(/https|tag=|order/);

  // Sending evidence: the form gets the clean link (in the fragment, never sent to a server), keeps
  // it through sign-in, and looks it up.
  const send = result.getByRole('link', { name: 'No problems found' });
  await expect(send).toHaveAttribute('href', /guides\/submit\/online\/#url=https%3A%2F%2Fwww\.amazon\.co\.uk%2Fdp%2FB0WEBLAMP1&route=none$/);
  await send.click();
  await expect(page.getByRole('link', { name: 'Sign in with GitHub' })).toBeVisible();
  await expect(page).toHaveURL(/guides\/submit\/online\/$/);
  await page.goto('about:blank');
  await page.goto('guides/submit/online/#session=good-token'); // back from GitHub
  await expect(page.getByLabel('Listing link')).toHaveValue('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  // …and the route chosen on the check.
  await expect(page.getByRole('radio', { name: /No problems found/ })).toBeChecked();
  await expect(page.getByRole('group', { name: /Checks you made/ })).toBeVisible();
  await expect(page.getByText('Amazon UK B0WEBLAMP1: new to Unearthed.', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Seller name')).toHaveValue('Lamp Shop');
});

test('lists submissions in progress, highlighting one linked by reference', async ({ page }) => {
  await stubApi(page);
  await page.goto('submissions/#2026-12-07-ab12');
  await expect(page.getByRole('heading', { name: 'Not yet on GitHub (2)' })).toBeVisible();
  await expect(page.getByText('by @someone')).toBeVisible();
  // When busy, when to expect it.
  await expect(page.locator('[id="2026-12-07-yy88"]')).toContainText(/waiting its turn: it should open on GitHub at about \d\d:\d\d/);
  await expect(page.locator('[id="2026-12-07-zz99"]')).not.toContainText('waiting its turn');
  await expect(page.locator('[id="2026-12-07-ab12"]')).toHaveClass(/ring-2/);
  await expect(page.getByRole('link', { name: 'Pull request #9 on GitHub' })).toBeVisible();
});

test('sends a "checked: no problems found" report: at least three checks, each with a photo', async ({ page }) => {
  let sent = '';
  await stubApi(page, (b) => (sent = b.toString('latin1')));
  await page.goto('guides/submit/online/#session=good-token');
  await page.getByLabel('Listing link').fill('https://www.amazon.co.uk/dp/B0WEBLAMP1');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByText('new to Unearthed. We filled in')).toBeVisible();

  // Nothing after the choice shows until one is made.
  await expect(page.getByLabel('Add photos')).toBeHidden();
  await page.getByRole('radio', { name: /No problems found/ }).check();
  await expect(page.getByText(/Tick at least 3 checks you made/)).toBeVisible();
  // A shorter route: nobody to tell, and the notes are optional.
  await expect(page.getByRole('group', { name: /Who you told/ })).toBeHidden();
  await expect(page.getByRole('group', { name: /Checks you made/ })).toBeVisible();
  const checks = [
    ['Plug marked BS 1363', 'Moulded plug marked BS 1363/A.'],
    ['Live and neutral pins sleeved', 'Live and neutral pins are sleeved.'],
    ['Earth wire connected to the earth pin', 'Earth wire connected; continuity 0.1 ohm.'],
  ] as const;
  // Checks are worded as passes, and a photo can't show something never overheats.
  await expect(page.getByRole('checkbox', { name: /Plug does not meet BS 1363/ })).toBeHidden();
  await expect(page.getByRole('checkbox', { name: /Overheating/ })).toBeHidden();
  for (const [name, text] of checks.slice(0, 2)) {
    await page.getByRole('checkbox', { name: new RegExp(name, 'i') }).first().check();
    await page.getByLabel(new RegExp(`What you checked, and what you saw: ${name}`, 'i')).fill(text);
  }
  await page.getByRole('checkbox', { name: /I understand this becomes a public pull request/ }).check();
  await expect(page.getByLabel('Anything else to add (optional)')).toBeVisible();
  await page.getByRole('button', { name: 'Submit evidence' }).click();
  await expect(page.getByText('Tick at least 3 checks under “Checks you made”.')).toBeVisible();

  const [name, text] = checks[2];
  await page.getByRole('checkbox', { name: new RegExp(name, 'i') }).first().check();
  await page.getByLabel(new RegExp(`What you checked, and what you saw: ${name}`, 'i')).fill(text);
  await page.getByLabel('Add photos').setInputFiles(PHOTO);
  await expect(page.getByText('Which checks does it show?')).toBeVisible();
  await page.getByLabel('What does it show?').fill('The plug face and the meter.');
  for (const [n] of checks) await page.locator('[data-slot="photo-hazards"]').getByRole('checkbox', { name: new RegExp(n, 'i') }).check();
  await page.getByRole('button', { name: 'Submit evidence' }).click();

  await expect(page.getByRole('heading', { name: 'Thank you' })).toBeVisible();
  const json = JSON.parse(sent.match(/name="data"\r\n\r\n(.*?)\r\n--/s)![1]!);
  expect(json.findings).toBeUndefined();
  expect(json.passed).toHaveLength(3);
  expect(json.passed[0]).toMatchObject({ photos: [0] });
  expect(json).toMatchObject({ actions: [], account: '' });
});
