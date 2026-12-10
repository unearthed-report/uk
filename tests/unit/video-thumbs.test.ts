import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { videoThumb } from '../../src/lib/video-thumbs.ts';

const jpeg = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#888' } }).jpeg().toBuffer();

describe('video thumbnails', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('falls back to hqdefault, and crops its 4:3 frame to 16:9', async () => {
    const hq = await jpeg(480, 360);
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      urls.push(u);
      return u.includes('maxresdefault') ? new Response('', { status: 404 }) : new Response(hq, { headers: { 'content-type': 'image/jpeg' } });
    });
    const bytes = await videoThumb('Thumb_test1');
    expect(urls).toEqual(['https://i.ytimg.com/vi/Thumb_test1/maxresdefault.jpg', 'https://i.ytimg.com/vi/Thumb_test1/hqdefault.jpg']);
    const meta = await sharp(bytes!).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 960, 540]);
  });

  it('gives up quietly: an error, a timeout, or only YouTube’s small "no thumbnail" image', async () => {
    const tiny = await jpeg(120, 90);
    vi.stubGlobal('fetch', async (u: string) => {
      if (u.includes('maxresdefault')) throw new Error('offline');
      return new Response(tiny, { headers: { 'content-type': 'image/jpeg' } });
    });
    expect(await videoThumb('Thumb_test2')).toBeUndefined();
  });
});
