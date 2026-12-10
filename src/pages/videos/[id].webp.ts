/** The thumbnails of products' videos, served from this site (src/lib/video-thumbs.ts). */
import type { APIRoute, GetStaticPaths } from 'astro';
import { getModel, getTestShop } from '../../lib/site-data';
import { videoThumb } from '../../lib/video-thumbs';

export const getStaticPaths: GetStaticPaths = async () => {
  const [model, testShop] = await Promise.all([getModel(), getTestShop()]);
  const ids = new Set([...model.products, ...testShop.products].flatMap((p) => (p.public && p.heroVideo ? [p.heroVideo.id] : [])));
  const paths = [];
  for (const id of ids) {
    const bytes = await videoThumb(id);
    if (bytes) paths.push({ params: { id }, props: { bytes } });
  }
  return paths;
};

export const GET: APIRoute = ({ props }) => new Response((props as { bytes: Uint8Array<ArrayBuffer> }).bytes, { headers: { 'Content-Type': 'image/webp' } });
