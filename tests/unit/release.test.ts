import { describe, expect, it } from 'vitest';
import { nextVersion, releaseKind } from '../../scripts/lib/release.ts';

describe('nextVersion', () => {
  it('starts each day at 1', () => {
    expect(nextVersion('2026-12-10', [])).toBe('v2026.12.10.1');
    expect(nextVersion('2026-12-11', ['v2026.12.10.1', 'v2026.12.10.2'])).toBe('v2026.12.11.1');
  });
  it('follows the highest number that day, not the count', () => {
    expect(nextVersion('2026-12-10', ['v2026.12.10.1', 'v2026.12.10.3'])).toBe('v2026.12.10.4');
    expect(nextVersion('2026-12-10', ['v2026.12.10.9', 'v2026.12.10.10'])).toBe('v2026.12.10.11');
  });
  it('ignores tags that only look alike', () => {
    expect(nextVersion('2026-12-10', ['v2026.12.10.x', 'v2026.12.10.2-rc', 'x2026.12.10.5', 'v2026.12.1.7'])).toBe('v2026.12.10.1');
  });
  it('refuses a day that is not a date', () => {
    expect(() => nextVersion('10/12/2026', [])).toThrow();
  });
});

describe('releaseKind', () => {
  it('is code with no previous release', () => {
    expect(releaseKind(null)).toBe('code');
  });
  it('is empty when nothing changed', () => {
    expect(releaseKind([])).toBe('empty');
  });
  it('is data when only evidence data changed', () => {
    expect(releaseKind(['data/reports/2026/2026-12-01-abc/report.md', 'data/listings/ebay-uk/1.yaml', 'data/corrections.yaml'])).toBe('data');
  });
  it('is code when anything else changed, including the lists the code depends on', () => {
    expect(releaseKind(['data/reports/2026/2026-12-01-abc/report.md', 'src/pages/index.astro'])).toBe('code');
    expect(releaseKind(['data/marketplaces/ebay-uk.yaml'])).toBe('code');
    expect(releaseKind(['data/hazards.yaml'])).toBe('code');
  });
});
