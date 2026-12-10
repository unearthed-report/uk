/**
 * YouTube videos on reports: a report links one; a product shows one of its reports' videos.
 * Only the video's ID is kept from the URL, and every link is rebuilt from it, so nothing else in
 * the URL (tracking, a playlist, a start time) reaches the page.
 */

/** A YouTube video ID: 11 characters of A–Z, a–z, 0–9, "_" and "-". */
const ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);

/** The video's ID, or undefined if the URL isn't a link to one YouTube video. */
export function youTubeId(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
  if (!HOSTS.has(u.hostname)) return undefined;
  const parts = u.pathname.split('/').filter(Boolean);
  const id = u.hostname === 'youtu.be' ? parts.length === 1 && parts[0] : parts[0] === 'watch' ? parts.length === 1 && u.searchParams.get('v') : ['shorts', 'embed', 'live'].includes(parts[0] ?? '') && parts.length === 2 && parts[1];
  return id && ID.test(id) ? id : undefined;
}

export const youTube = {
  watch: (id: string) => `https://www.youtube.com/watch?v=${id}`,
  /** The privacy-enhanced player: no YouTube cookies until the viewer plays it. */
  embed: (id: string) => `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`,
};
