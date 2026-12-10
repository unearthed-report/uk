import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { youTube, youTubeId } from '../../src/lib/youtube.ts';
import { validateData } from '../../scripts/lib/validate-data.ts';
import { fixtureModel, fixtureWithOverlay } from './helpers.ts';

describe('YouTube links', () => {
  it('takes the video ID from the usual links, and nothing else from them', () => {
    const id = 'Ab3_dE-fGh1';
    for (const url of [
      `https://www.youtube.com/watch?v=${id}`,
      `https://youtube.com/watch?v=${id}&t=42s&list=PL123`,
      `https://m.youtube.com/watch?v=${id}`,
      `https://youtu.be/${id}?si=abc`,
      `https://www.youtube.com/shorts/${id}`,
      `https://www.youtube.com/embed/${id}`,
      `https://www.youtube.com/live/${id}`,
    ]) {
      expect(youTubeId(url), url).toBe(id);
    }
    expect(youTube.watch(id)).toBe(`https://www.youtube.com/watch?v=${id}`);
    expect(youTube.embed(id)).toMatch(/^https:\/\/www\.youtube-nocookie\.com\/embed\/Ab3_dE-fGh1\?/);
  });

  it('refuses anything that is not one YouTube video', () => {
    for (const url of [
      'https://www.youtube.com/@SomeChannel',
      'https://www.youtube.com/playlist?list=PL123',
      'https://www.youtube.com/watch?v=short',
      'https://youtube.com.evil.example/watch?v=Ab3_dE-fGh1',
      'https://evil.example/?u=https://youtu.be/Ab3_dE-fGh1',
      'https://vimeo.com/123456',
      'javascript:alert(1)',
      'not a url',
      'https://youtu.be/Ab3_dE-fGh1/extra',
    ]) {
      expect(youTubeId(url), url).toBeUndefined();
    }
  });

  it('shows a report’s video, and the one a product names with hero_video', async () => {
    const m = await fixtureModel();
    const r = m.byId.report.get('2026-10-01-test1')!;
    // The tracking parameter in the data isn't kept.
    expect(r.video).toEqual({ reportId: r.id, id: 'Ab3_dE-fGh1', caption: 'The continuity test on the earth pin.', watch: 'https://www.youtube.com/watch?v=Ab3_dE-fGh1' });
    expect(m.byId.product.get('example-metal-desk-lamp')!.heroVideo).toBe(r.video);
    expect(m.byId.product.get('example-travel-adaptor')!.heroVideo).toBeUndefined();
  });

  it('validates the video URL and hero_video', async () => {
    const dir = fixtureWithOverlay();
    try {
      const report = path.join(dir, 'reports/2026/2026-10-01-test1/report.md');
      const lamp = path.join(dir, 'products/example-metal-desk-lamp.yaml');
      const adaptor = path.join(dir, 'products/example-travel-adaptor.yaml');
      const errors = async () => (await validateData(dir, { checkPhotos: false })).issues.filter((i) => i.level === 'error').map((i) => i.message);

      expect(await errors()).toEqual([]);
      // Another product's report.
      fs.appendFileSync(adaptor, 'hero_video: 2026-10-01-test1\n');
      expect(await errors()).toEqual([expect.stringContaining('hero_video: report 2026-10-01-test1 is about another product')]);
      fs.writeFileSync(adaptor, fs.readFileSync(adaptor, 'utf8').replace('hero_video: 2026-10-01-test1\n', ''));
      // A report with no video, then no such report.
      fs.writeFileSync(lamp, fs.readFileSync(lamp, 'utf8').replace('hero_video: 2026-10-01-test1', 'hero_video: 2026-11-02-test2'));
      expect(await errors()).toEqual(['hero_video: report 2026-11-02-test2 has no video']);
      fs.writeFileSync(lamp, fs.readFileSync(lamp, 'utf8').replace('hero_video: 2026-11-02-test2', 'hero_video: 2026-11-02-none'));
      expect(await errors()).toEqual(['hero_video: no report 2026-11-02-none']);
      // A channel, not a video.
      fs.writeFileSync(report, fs.readFileSync(report, 'utf8').replace('https://youtu.be/Ab3_dE-fGh1?si=tracking', 'https://www.youtube.com/@SomeChannel'));
      expect((await errors()).some((e) => e.includes('must be a link to one YouTube video'))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
