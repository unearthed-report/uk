/**
 * A product's video shows its YouTube thumbnail before it's played. Readers' browsers mustn't
 * load it from YouTube (the privacy page says nothing loads from other sites until you click), so
 * the build fetches it once, shrinks it, and the site serves its own copy at videos/<id>.webp.
 * Any failure (offline, a timeout, no such video) just means no thumbnail: the player is drawn
 * without one, and nothing else waits on it.
 */
import sharp from 'sharp';

const SOURCES = ['maxresdefault', 'hqdefault'];
const WIDTH = 960;
const cache = new Map<string, Promise<Uint8Array<ArrayBuffer> | undefined>>();

async function fetchThumb(id: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
  for (const name of SOURCES) {
    try {
      const res = await fetch(`https://i.ytimg.com/vi/${id}/${name}.jpg`, { signal: AbortSignal.timeout(8000) });
      if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) continue;
      const img = sharp(Buffer.from(await res.arrayBuffer()));
      const meta = await img.metadata();
      // YouTube's "no thumbnail" image is 120×90.
      if ((meta.width ?? 0) < 320) continue;
      // hqdefault is 4:3 with black bars above and below a 16:9 picture: crop them off.
      const pipeline = meta.width && meta.height && meta.width / meta.height < 1.5 ? img.resize(WIDTH, Math.round((WIDTH * 9) / 16), { fit: 'cover' }) : img.resize(WIDTH);
      return new Uint8Array(await pipeline.webp({ quality: 70 }).toBuffer());
    } catch {
      // Try the next size, then give up quietly.
    }
  }
  return undefined;
}

/** The thumbnail as WebP bytes, or undefined if it couldn't be had. Fetched once per build. */
export function videoThumb(id: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
  let p = cache.get(id);
  if (!p) cache.set(id, (p = fetchThumb(id)));
  return p;
}

export const videoThumbPath = (id: string) => `videos/${id}.webp`;
