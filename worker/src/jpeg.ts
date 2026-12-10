/**
 * Strip metadata from a JPEG without re-encoding (Workers can't run sharp). The browser already
 * re-encodes photos through a canvas, which drops EXIF; this is the server-side guarantee, so it
 * keeps only what a decoder needs (an allowlist) rather than dropping what's known to be metadata:
 *
 * - Kept: frame headers (SOF0–SOF15), Huffman, quantisation and arithmetic tables, restart
 *   interval, the scans and their entropy-coded data, DNL and the hierarchical-mode markers; APP0
 *   only as a bare JFIF 1.x header straight after SOI (any thumbnail removed); APP14 only as
 *   Adobe's 12-byte colour transform header.
 * - Dropped: every other segment, wherever it is, between progressive scans included (EXIF, XMP,
 *   ICC, IPTC, MPF, vendor data, comments, JFXX thumbnails, reserved markers), and everything after
 *   the first end-of-image marker (phones store further images there, each with its own metadata).
 *
 * Throws on anything that isn't a well-formed JPEG; never returns part of one.
 */

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const isRestart = (m: number) => m >= 0xd0 && m <= 0xd7;

/** Segments a decoder needs, besides APP0 and APP14 (handled below). */
function needed(marker: number): boolean {
  if (marker >= 0xc0 && marker <= 0xcf) return marker !== 0xc8; // SOFn, DHT (C4), DAC (CC); not JPG (C8)
  return marker === 0xdb || marker === 0xdd || marker === SOS || marker === 0xdc || marker === 0xde || marker === 0xdf; // DQT, DRI, SOS, DNL, DHP, EXP
}

const ascii = (buf: Uint8Array, at: number, text: string) => [...text].every((c, k) => buf[at + k] === c.charCodeAt(0));

/**
 * APP0: a JFIF header without its thumbnail, or nothing. `seg` is the whole segment, marker
 * included. JFIF allows one, straight after SOI, at version 1.x; any other is dropped.
 */
function jfifHeader(seg: Uint8Array, first: boolean): Uint8Array | null {
  // FF E0, length, "JFIF\0", version (2), units (1), densities (4), thumbnail width and height (2).
  if (!first || seg.length < 18 || !ascii(seg, 4, 'JFIF\0') || seg[9] !== 1) return null;
  const out = seg.slice(0, 18);
  out[2] = 0;
  out[3] = 16;
  out[16] = 0;
  out[17] = 0;
  return out;
}

/** APP14: Adobe's colour transform header (it says how to read the colour channels), or nothing. */
function adobeHeader(seg: Uint8Array): Uint8Array | null {
  return seg.length === 16 && ascii(seg, 4, 'Adobe') ? seg : null;
}

export function stripJpegMetadata(buf: Uint8Array): Uint8Array {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== SOI) throw new Error('not a JPEG file');
  const keep: Uint8Array[] = [buf.subarray(0, 2)];
  let i = 2;
  let scans = 0;
  for (;;) {
    if (i + 1 >= buf.length) throw new Error('JPEG ended unexpectedly');
    if (buf[i] !== 0xff) throw new Error('corrupt JPEG');
    let marker = buf[i + 1]!;
    while (marker === 0xff) {
      // Fill bytes before a marker.
      i++;
      if (i + 1 >= buf.length) throw new Error('JPEG ended unexpectedly');
      marker = buf[i + 1]!;
    }
    if (marker === EOI) {
      if (!scans) throw new Error('JPEG has no image data');
      keep.push(buf.subarray(i, i + 2));
      break; // anything after the first end-of-image marker is dropped
    }
    if (isRestart(marker) || marker === 0x01) {
      // Restart markers (normally inside scan data, handled below) and TEM carry no data.
      keep.push(buf.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (marker === 0x00 || marker === SOI) throw new Error('corrupt JPEG');
    if (i + 3 >= buf.length) throw new Error('JPEG ended unexpectedly');
    const len = (buf[i + 2]! << 8) | buf[i + 3]!;
    if (len < 2 || i + 2 + len > buf.length) throw new Error('corrupt JPEG segment');
    const seg = buf.subarray(i, i + 2 + len);
    const kept = marker === 0xe0 ? jfifHeader(seg, i === 2) : marker === 0xee ? adobeHeader(seg) : needed(marker) ? seg : null;
    if (kept) keep.push(kept);
    i += 2 + len;
    if (marker === SOS) {
      // Entropy-coded data, up to the next marker: in it, FF 00 is a data byte and FF D0–D7 a
      // restart marker; any other FF starts a marker (FF FF: fill bytes before one).
      scans++;
      const start = i;
      while (i + 1 < buf.length && !(buf[i] === 0xff && buf[i + 1] !== 0x00 && !isRestart(buf[i + 1]!))) i++;
      if (i + 1 >= buf.length) throw new Error('JPEG has no end marker');
      keep.push(buf.subarray(start, i));
    }
  }
  const out = new Uint8Array(keep.reduce((n, b) => n + b.length, 0));
  let o = 0;
  for (const b of keep) {
    out.set(b, o);
    o += b.length;
  }
  return out;
}
