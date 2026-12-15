import fs from 'node:fs';
import { MAX_EDGE } from '../../src/lib/photo-limits.ts';
import path from 'node:path';
import sharp from 'sharp';

export const NORMALISED = { maxEdge: MAX_EDGE, quality: 82 };

/**
 * Rotate upright, shrink to at most MAX_EDGE px, re-encode as JPEG and drop ALL metadata
 * (EXIF, GPS, XMP, IPTC, comments). sharp strips metadata unless told to keep it.
 */
export async function normaliseImage(input: Buffer): Promise<Buffer> {
  return sharp(input, { failOn: 'error' })
    .rotate() // apply EXIF orientation before the EXIF is thrown away
    .resize({ width: NORMALISED.maxEdge, height: NORMALISED.maxEdge, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: NORMALISED.quality, mozjpeg: true })
    .toBuffer();
}

/** A safe, lower-case file name: "IMG_2041 (1).HEIC" -> "img-2041-1.jpg". */
export function normalisedName(file: string): string {
  const base = path
    .basename(file, path.extname(file))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${base || 'photo'}.jpg`;
}

export const INPUT_EXTENSIONS = /\.(jpe?g|png|webp|heic|heif|tiff?|avif)$/i;

export interface NormaliseResult {
  from: string;
  to: string;
  bytesBefore: number;
  bytesAfter: number;
}

/** Normalise one file in place (renaming to .jpg if needed). */
export async function normaliseFile(file: string): Promise<NormaliseResult> {
  const input = fs.readFileSync(file);
  const output = await normaliseImage(input);
  const target = path.join(path.dirname(file), normalisedName(file));
  fs.writeFileSync(target, output);
  if (path.resolve(target) !== path.resolve(file)) fs.rmSync(file);
  return { from: file, to: target, bytesBefore: input.length, bytesAfter: output.length };
}

/**
 * A wordless placeholder (the dev container has no fonts): hazard stripes and a camera outline.
 * The site labels placeholder-*.jpg files "Photo needed", and the validator refuses to publish them.
 */
export async function placeholderImage(seed = 0): Promise<Buffer> {
  const w = 1200;
  const h = 900;
  const hue = [48, 40, 56, 44][seed % 4];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <pattern id="s" width="80" height="80" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="40" height="80" fill="hsl(${hue} 100% 52%)"/><rect x="40" width="40" height="80" fill="#151515"/>
    </pattern>
  </defs>
  <rect width="${w}" height="${h}" fill="#e9e6df"/>
  <rect width="${w}" height="40" fill="url(#s)"/><rect y="${h - 40}" width="${w}" height="40" fill="url(#s)"/>
  <g fill="none" stroke="#151515" stroke-width="22" stroke-linejoin="round" transform="translate(${w / 2 - 170} ${h / 2 - 130})">
    <path d="M20 70 h70 l30 -50 h100 l30 50 h70 v190 h-300 z"/>
    <circle cx="170" cy="160" r="62"/>
  </g>
</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 70 }).toBuffer();
}

/** Create any missing `placeholder-*.jpg` files named in a report's photos list. */
export async function ensurePlaceholders(photosDir: string, files: string[]): Promise<string[]> {
  fs.mkdirSync(photosDir, { recursive: true });
  const made: string[] = [];
  let i = 0;
  for (const f of files) {
    if (!f.startsWith('placeholder-')) continue;
    const target = path.join(photosDir, f);
    // "wx": only if it isn't there, in one step, so a file that appears meanwhile is never replaced.
    try {
      fs.writeFileSync(target, await placeholderImage(i), { flag: 'wx' });
      made.push(target);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    i++;
  }
  return made;
}

/** Image files in a folder (sorted), or the file itself. Ignores anything that isn't a photo. */
export function findImages(target: string): string[] {
  if (!fs.existsSync(target)) return [];
  if (fs.statSync(target).isDirectory()) {
    return fs
      .readdirSync(target)
      .filter((f) => INPUT_EXTENSIONS.test(f) && !f.startsWith('.'))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .map((f) => path.join(target, f));
  }
  return INPUT_EXTENSIONS.test(target) ? [target] : [];
}

/** Normalise a photo into `destDir/name`, leaving the original where it is. */
export async function importPhoto(source: string, destDir: string, name: string): Promise<NormaliseResult> {
  const input = fs.readFileSync(source);
  const output = await normaliseImage(input);
  fs.mkdirSync(destDir, { recursive: true });
  const target = path.join(destDir, name);
  fs.writeFileSync(target, output);
  return { from: source, to: target, bytesBefore: input.length, bytesAfter: output.length };
}
