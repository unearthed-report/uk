/**
 * worker/src/jpeg.ts: the server-side guarantee that uploaded photos carry no metadata. Property-based
 * fuzzing with fast-check: random bytes, real JPEGs with random segments, fill bytes, appended images
 * and trailing data inserted, and real JPEGs corrupted at random. Every property must hold for every
 * input; a failure prints the smallest input that breaks it.
 *
 * FUZZ_RUNS sets how many inputs each property tries (the weekly Fuzz workflow runs many more).
 */
import fc from 'fast-check';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { stripJpegMetadata } from '../../worker/src/jpeg.ts';

const RUNS = Number(process.env.FUZZ_RUNS) || 300;
const SLOW_RUNS = Math.max(20, Math.round(RUNS / 10)); // properties that decode with sharp

// --- An independent, strict reader of JPEG structure ---------------------------------------------

interface Walk {
  /** Every segment's marker, in order, scans' data skipped. */
  markers: number[];
  /** APP0 segments' lengths. */
  app0Lengths: number[];
  /** Bytes after the first end-of-image marker; -1 if there's none. */
  afterEnd: number;
}

/** Reads a JPEG's segments the way the standard defines them. Written separately from jpeg.ts. */
function walk(b: Uint8Array): Walk {
  const markers: number[] = [];
  const app0Lengths: number[] = [];
  let i = 2;
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) throw new Error(`not a marker at ${i}`);
    let m = b[i + 1]!;
    while (m === 0xff && i + 2 < b.length) m = b[++i + 1]!;
    if (m === 0xd9) return { markers, app0Lengths, afterEnd: b.length - (i + 2) };
    markers.push(m);
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) {
      i += 2;
      continue;
    }
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (m === 0xe0) app0Lengths.push(len);
    i += 2 + len;
    if (m === 0xda) {
      while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1]! >= 0xd0 && b[i + 1]! <= 0xd7))) i++;
    }
  }
  return { markers, app0Lengths, afterEnd: -1 };
}

/** What a stripped JPEG may contain: frame headers, tables, scans, restarts, DNL, hierarchical, APP0, APP14. */
const allowed = (m: number) =>
  (m >= 0xc0 && m <= 0xcf && m !== 0xc8) || [0xdb, 0xdd, 0xda, 0xdc, 0xde, 0xdf, 0xe0, 0xee, 0x01].includes(m) || (m >= 0xd0 && m <= 0xd7);

/** The checks every stripped JPEG passes. */
function expectClean(out: Uint8Array) {
  expect(out[0]).toBe(0xff);
  expect(out[1]).toBe(0xd8);
  const w = walk(out);
  expect(w.afterEnd).toBe(0); // ends at its first end-of-image marker
  expect(w.markers.filter((m) => !allowed(m))).toEqual([]);
  expect(w.app0Lengths.every((n) => n === 16)).toBe(true); // a bare JFIF header: no thumbnail
  expect(w.app0Lengths.length).toBeLessThanOrEqual(1);
  if (w.app0Lengths.length) expect(w.markers[0]).toBe(0xe0); // and only straight after SOI
}

// --- Inputs --------------------------------------------------------------------------------------

/** Real JPEGs from sharp: noisy (so their scan data holds FF 00 stuffing), baseline and progressive. */
let bases: Buffer[] = [];
beforeAll(async () => {
  const noisy = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 60 } } });
  bases = await Promise.all([
    noisy(48, 32).jpeg({ quality: 90 }).toBuffer(),
    noisy(40, 24).jpeg({ progressive: true }).toBuffer(),
    noisy(33, 17).jpeg({ mozjpeg: true }).toBuffer(),
    sharp({ create: { width: 16, height: 16, channels: 3, background: '#fff' } }).jpeg().toBuffer(),
  ]);
});

/** A JPEG's pieces: SOI, then each segment (a scan with its data), then EOI. */
function pieces(b: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2;
  for (;;) {
    const m = b[i + 1]!;
    if (m === 0xd9) return [...out, b.subarray(i, i + 2)];
    const start = i;
    i += 2 + ((b[i + 2]! << 8) | b[i + 3]!);
    if (m === 0xda) while (!(b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1]! >= 0xd0 && b[i + 1]! <= 0xd7))) i++;
    out.push(b.subarray(start, i));
  }
}

const concat = (parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))));

/** Payloads that look like the metadata we must drop. */
const metadataPayload = fc.oneof(
  fc.uint8Array({ maxLength: 300 }),
  fc.constantFrom('Exif\0\0', 'http://ns.adobe.com/xap/1.0/\0', 'ICC_PROFILE\0', 'MPF\0', 'Photoshop 3.0\0', 'JFXX\0\x10', 'JFIF\0').chain((id) =>
    fc.uint8Array({ maxLength: 200 }).map((rest) => concat([new TextEncoder().encode(id), rest])),
  ),
);

/** A segment that must never survive: any marker but the allowed ones, or APP0/APP14 that aren't bare headers. */
const unwantedSegment = fc
  .tuple(
    // Not SOI or EOI: they have no length, so they aren't segments.
    fc.integer({ min: 0x02, max: 0xfe }).filter((m) => m !== 0xd8 && m !== 0xd9 && (!allowed(m) || m === 0xe0 || m === 0xee)),
    metadataPayload,
  )
  .filter(([m, p]) => !(m === 0xe0 && p.length === 14 && Buffer.from(p.subarray(0, 5)).toString('latin1') === 'JFIF\0'))
  .filter(([m, p]) => !(m === 0xee && p.length === 12 && Buffer.from(p.subarray(0, 5)).toString('latin1') === 'Adobe'))
  .map(([m, p]) => {
    // A JFIF APP0 with a thumbnail is kept as a bare header; anything else goes.
    const len = p.length + 2;
    return concat([new Uint8Array([0xff, m, len >> 8, len & 0xff]), p]);
  });

/** A real JPEG with unwanted segments at random places (between scans too), fill bytes, and things after its end. */
const taintedJpeg = fc
  .record({
    base: fc.nat(),
    inserts: fc.array(fc.tuple(fc.nat(), unwantedSegment, fc.nat({ max: 3 })), { maxLength: 6 }),
    trailer: fc.oneof(
      fc.constant(new Uint8Array()),
      fc.uint8Array({ minLength: 1, maxLength: 64 }),
      fc.nat().map((n) => new Uint8Array(bases[n % bases.length]!)), // another whole image, as phones store them
    ),
  })
  .map(({ base, inserts, trailer }) => {
    const ps = pieces(bases[base % bases.length]!);
    for (const [at, seg, fill] of inserts) {
      // Anywhere after SOI and before EOI, with optional fill bytes in front.
      const pos = 1 + (at % (ps.length - 1));
      ps.splice(pos, 0, concat([new Uint8Array(fill).fill(0xff), seg]));
    }
    return { input: concat([...ps, trailer]), base: bases[base % bases.length]! };
  });

/** Its message, if `f` threw a plain Error; fails the test on anything else. */
function attempt(f: () => Uint8Array): Uint8Array | string {
  try {
    return f();
  } catch (e) {
    expect(e).toBeInstanceOf(Error);
    return (e as Error).message;
  }
}

// --- Properties ----------------------------------------------------------------------------------

describe('stripJpegMetadata (fuzzed)', () => {
  it('never fails except by refusing a file: any bytes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 512 }), (bytes) => {
        const r = attempt(() => stripJpegMetadata(bytes));
        if (typeof r === 'string') expect(r).toMatch(/JPEG/);
        else expectClean(r);
      }),
      { numRuns: RUNS },
    );
  });

  it('never fails except by refusing a file: real JPEGs corrupted at random', () => {
    fc.assert(
      fc.property(fc.nat(), fc.array(fc.tuple(fc.nat(), fc.integer({ min: 0, max: 255 })), { minLength: 1, maxLength: 8 }), fc.nat(), (n, flips, cut) => {
        const b = new Uint8Array(bases[n % bases.length]!);
        for (const [at, v] of flips) b[at % b.length] = v;
        const bytes = cut % 4 === 0 ? b.subarray(0, cut % b.length) : b;
        const r = attempt(() => stripJpegMetadata(bytes));
        if (typeof r === 'string') expect(r).toMatch(/JPEG/);
        else expectClean(r);
      }),
      { numRuns: RUNS },
    );
  });

  it('leaves no metadata anywhere, and nothing after the end of the image', () => {
    fc.assert(
      fc.property(taintedJpeg, ({ input }) => {
        expectClean(stripJpegMetadata(input));
      }),
      { numRuns: RUNS },
    );
  });

  it('gives the same answer when run again', () => {
    fc.assert(
      fc.property(taintedJpeg, ({ input }) => {
        const once = stripJpegMetadata(input);
        expect(Buffer.from(stripJpegMetadata(once)).equals(Buffer.from(once))).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  it('never changes the picture', async () => {
    await fc.assert(
      fc.asyncProperty(taintedJpeg, async ({ input, base }) => {
        const [want, got] = await Promise.all([sharp(base).raw().toBuffer(), sharp(Buffer.from(stripJpegMetadata(input))).raw().toBuffer()]);
        expect(got.equals(want)).toBe(true);
      }),
      { numRuns: SLOW_RUNS },
    );
  });
});

// --- The cases that once got through (and a few others), as plain tests ------------------------

describe('stripJpegMetadata', () => {
  const text = (b: Uint8Array) => Buffer.from(b).toString('latin1');

  it('drops a second image stored after the first, with its metadata', async () => {
    const second = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
      .jpeg()
      .withExif({ IFD0: { ImageDescription: 'SECOND-IMAGE' } })
      .toBuffer();
    const out = stripJpegMetadata(concat([bases[0]!, second]));
    expect(text(out)).not.toContain('SECOND-IMAGE');
    expect(out.length).toBe(stripJpegMetadata(bases[0]!).length);
    expectClean(out);
  });

  it('drops segments between the scans of a progressive JPEG', () => {
    const ps = pieces(bases[1]!);
    const secondScan = ps.findIndex((p, k) => p[1] === 0xda && ps.slice(0, k).some((q) => q[1] === 0xda));
    expect(secondScan).toBeGreaterThan(0);
    const comment = concat([new Uint8Array([0xff, 0xfe, 0, 10]), new TextEncoder().encode('BETWEEN!')]);
    ps.splice(secondScan, 0, comment);
    const out = stripJpegMetadata(concat(ps));
    expect(text(out)).not.toContain('BETWEEN!');
    expectClean(out);
  });

  it('keeps a JFIF header but not its thumbnail', () => {
    const ps = pieces(bases[3]!);
    const thumb = new Uint8Array(2 * 2 * 3).fill(0x7f);
    const app0 = concat([new Uint8Array([0xff, 0xe0, 0, 16 + thumb.length]), new TextEncoder().encode('JFIF\0'), new Uint8Array([1, 2, 0, 0, 1, 0, 1, 2, 2]), thumb]);
    const out = stripJpegMetadata(concat([ps[0]!, app0, ...ps.slice(1).filter((p) => p[1] !== 0xe0)]));
    expect(walk(out).app0Lengths).toEqual([16]);
    expectClean(out);
  });

  it('drops EXIF with GPS, keeping the picture', async () => {
    const withGps = await sharp(bases[0]!)
      .withExif({ IFD0: { Make: 'PhoneCo' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1' } })
      .jpeg()
      .toBuffer();
    const out = stripJpegMetadata(withGps);
    expect(text(out)).not.toMatch(/Exif|PhoneCo/);
    expect((await sharp(Buffer.from(out)).metadata()).exif).toBeUndefined();
  });

  it('keeps only one JFIF header, straight after the start, at version 1', () => {
    const ps = pieces(bases[0]!);
    const jfif = (major: number) => concat([new Uint8Array([0xff, 0xe0, 0, 16]), new TextEncoder().encode('JFIF\0'), new Uint8Array([major, 1, 0, 0, 1, 0, 1, 0, 0])]);
    const rest = ps.slice(1).filter((p) => p[1] !== 0xe0);
    expect(walk(stripJpegMetadata(concat([ps[0]!, jfif(1), jfif(1), ...rest]))).app0Lengths).toEqual([16]);
    expect(walk(stripJpegMetadata(concat([ps[0]!, jfif(0), ...rest]))).app0Lengths).toEqual([]);
    expect(walk(stripJpegMetadata(concat([ps[0]!, rest[0]!, jfif(1), ...rest.slice(1)]))).app0Lengths).toEqual([]);
  });

  it('refuses what is not a JPEG, or one cut short', () => {
    expect(() => stripJpegMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toThrow(/not a JPEG/);
    expect(() => stripJpegMetadata(bases[0]!.subarray(0, bases[0]!.length - 2))).toThrow(/JPEG/);
    expect(() => stripJpegMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toThrow(/no image data/);
  });
});
