/** Automated accessibility checks (WCAG 2.2 A and AA rules from axe-core), light and dark. */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const pages = [
  './',
  'products/',
  'products/example-metal-desk-lamp/',
  'products/example-usb-charger/',
  'checked/',
  'alerts/',
  'marketplaces/',
  'marketplaces/amazon-uk/',
  'sellers/amazon-uk/A1EXAMPLE0001/',
  'hazards/',
  'hazards/no-earth-connection/',
  'guides/check-your-product/',
  'guides/evidence-standard/',
  'guides/submit/',
  'submissions/mine/',
  'about/methodology/',
  'search/',
];

for (const theme of ['light', 'dark'] as const) {
  for (const path of pages) {
    test(`${path} has no detectable accessibility violations (${theme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      const summary = results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n  ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join('\n  ')}`);
      expect(summary, summary.join('\n')).toEqual([]);
    });
  }
}
