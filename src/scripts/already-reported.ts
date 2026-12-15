/**
 * The "Is it already on Unearthed?" check (src/components/AlreadyReported.astro). The listing index
 * is loaded on first use; submissions still waiting to be checked come from the API, if there is
 * one. Everything shown is built as text nodes.
 *
 * With an API, each check is counted (worker/src/events.ts): the outcome, the website's name and,
 * on marketplaces we cover, the listing. Never the link itself.
 */
import { checkListingLink, githubFormLink, submitLinkFor, type CheckResult, type ListingIndex } from '../lib/already-reported';
import type { ProductCandidate } from '../lib/product-match';
import { CHECK_CURRENT_FOR } from '../lib/check-age';

interface PendingSubmission {
  id: string;
  state: string;
  listing: string;
  createdAt: string;
  pr?: { url: string };
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const date = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
/** Only ever link to our own pages. */
const ownPage = (href: string) => {
  try {
    return new URL(href, location.href).origin === location.origin ? href : null;
  } catch {
    return null;
  }
};

/** Count a check: outcome, website, listing; never the link. */
function record(api: string | undefined, r: CheckResult) {
  if (!api || !navigator.sendBeacon) return;
  if (r.kind === 'problem' && r.reason === 'empty') return;
  const event = r.kind === 'problem' ? { outcome: r.reason, host: r.host } : { outcome: r.kind, host: r.host, listing: r.key };
  try {
    navigator.sendBeacon(`${api}/api/events/listing-check`, JSON.stringify(event));
  } catch {
    // Counting is best effort.
  }
}

function statusLine(r: Extract<CheckResult, { kind: 'recorded' }>): string {
  const when = r.entry.lastChecked ? ` on ${date(r.entry.lastChecked)}` : '';
  switch (r.entry.status) {
    case 'removed':
      return `It was found taken down${when}.`;
    case 'live':
      return `It was still on sale when we last checked${when}.`;
    case 'unavailable':
      return `It was unavailable when we last checked${when}.`;
    default:
      return '';
  }
}

function setUp(root: HTMLElement) {
  const form = root.querySelector<HTMLFormElement>('[data-slot="form"]')!;
  const input = form.querySelector<HTMLInputElement>('input')!;
  const out = root.querySelector<HTMLElement>('[data-slot="result"]')!;
  const d = root.dataset;
  let index: Promise<ListingIndex> | null = null;
  /** Which check is showing, so a slow answer about an earlier link isn't added to a later one. */
  let run = 0;
  const loadIndex = () =>
    (index ??= fetch(d.index!).then((r) => {
      if (!r.ok) throw new Error(String(r.status));
      return r.json() as Promise<ListingIndex>;
    }));
  input.addEventListener('focus', () => void loadIndex().catch(() => (index = null)), { once: true });

  // From a product page's "Bought this?" (`#product=`): the listing is another one of it.
  let product: ProductCandidate | undefined;
  const slug = new URLSearchParams(location.hash.slice(1)).get('product');
  const productReady =
    slug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && d.products
      ? fetch(d.products)
          .then((r) => (r.ok ? (r.json() as Promise<{ products?: ProductCandidate[] }>) : { products: [] }))
          .then((b) => {
            product = (b.products ?? []).find((p) => p.slug === slug);
            if (!product) return;
            // Its page here, not the index's absolute link to the live site.
            const page = `${d.productBase}${product.slug}/`;
            const note = root.querySelector<HTMLElement>('[data-slot="product-note"]')!;
            note.replaceChildren('Adding a listing of ', el('a', { href: page, textContent: product.name }), '. Paste the link to the listing you bought it from.');
            note.hidden = false;
          })
          .catch(() => undefined)
      : Promise.resolve();
  /** Where to send evidence for this listing: the online form, GitHub's form, or the ways to submit. */
  const evidence = (canonicalUrl: string, route?: 'problems' | 'none') =>
    d.online ? submitLinkFor(d.submit!, canonicalUrl, route, product?.slug) : d.github ? githubFormLink(d.submit!, canonicalUrl) : d.submit!;

  const show = (tone: 'error' | null, ...nodes: (Node | string)[]) => {
    if (tone) out.dataset.tone = tone;
    else delete out.dataset.tone;
    out.replaceChildren(...nodes);
    out.hidden = false;
  };

  /** Someone's evidence for this listing that hasn't been published yet. */
  async function pending(key: string): Promise<PendingSubmission | undefined> {
    if (!d.api) return undefined;
    try {
      const r = await fetch(`${d.api}/api/submissions`);
      if (!r.ok) return undefined;
      const { submissions } = (await r.json()) as { submissions: PendingSubmission[] };
      return submissions.find((s) => s.listing === key && ['queued', 'waiting', 'open'].includes(s.state));
    } catch {
      return undefined;
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const thisRun = ++run;
    let idx: ListingIndex;
    try {
      idx = await loadIndex();
    } catch {
      index = null;
      return show('error', 'Couldn’t load the list of listings just now. Please try again, or ', el('a', { href: d.search!, textContent: 'search Unearthed' }), ' instead.');
    }
    await productReady;
    const r = checkListingLink(input.value, idx);
    record(d.api, r);
    if (r.kind === 'problem') {
      const extra = r.reason === 'unknown-marketplace' ? [' ', el('a', { href: d.search!, textContent: 'Search Unearthed' })] : [];
      return show('error', r.message, ...extra);
    }
    const what = `${r.marketplace} ${r.label} ${r.listingId}`;

    if (r.kind === 'recorded' && r.entry.problems === false && r.entry.noProblemsFound) {
      const page = ownPage(r.entry.page);
      const c = r.entry.noProblemsFound;
      return show(
        null,
        el(
          'p',
          {},
          el('strong', { textContent: c.current ? 'Checked: no problems found.' : `Checked over ${CHECK_CURRENT_FOR} ago: no problems found then.` }),
          ` A buyer checked ${what} (“${r.entry.name}”) on ${date(c.date)} and found nothing wrong. That’s not a safety certificate: sellers can change what they ship.`,
        ),
        el(
          'p',
          { className: 'mt-3 flex flex-wrap gap-2' },
          ...(page ? [el('a', { className: 'btn btn-primary', href: page, textContent: 'See what was checked' })] : []),
          el('a', { className: 'btn btn-secondary', href: evidence(r.canonicalUrl, 'problems'), textContent: 'Found a problem? Send evidence' }),
        ),
      );
    }

    if (r.kind === 'recorded') {
      const page = ownPage(r.entry.page);
      const reports = `${r.entry.reports} report${r.entry.reports === 1 ? '' : 's'}`;
      const other = product && r.entry.product !== product.slug;
      return show(
        null,
        el('p', {}, el('strong', { textContent: 'Yes, it’s on Unearthed.' }), ` ${what} is recorded under “${r.entry.name}”, with ${reports}. ${statusLine(r)}`.trimEnd()),
        ...(other
          ? [el('p', { className: 'mt-2' }, `That’s not “${product!.name}”. Your report will be added to “${r.entry.name}”; if you think they’re the same product, say so in your report.`)]
          : []),
        ...(r.entry.fixedSince ? [el('p', { className: 'mt-2' }, el('strong', { textContent: 'Since fixed?' }), ` A later check, on ${date(r.entry.fixedSince)}, found no problems. The original report is still shown.`)] : []),
        el(
          'p',
          { className: 'mt-3 flex flex-wrap gap-2' },
          ...(page ? [el('a', { className: 'btn btn-primary', href: page, textContent: 'See the evidence' })] : []),
          el('a', { className: 'btn btn-secondary', href: evidence(r.canonicalUrl), textContent: 'Add your evidence' }),
        ),
        el('p', { className: 'mt-2 text-sm', textContent: 'Bought one too? Your photos and what the seller told you still help: more reports are harder to ignore.' }),
      );
    }

    const submitHere = evidence(r.canonicalUrl, 'problems');
    show(
      null,
      ...(product
        ? [el('p', {}, el('strong', { textContent: 'A new listing of this product.' }), ` We haven’t recorded ${what} yet. Your report will add it to “${product.name}”.`)]
        : [
            el('p', {}, el('strong', { textContent: 'Not on Unearthed yet.' }), ` We haven’t recorded ${what}.`),
            el(
              'p',
              { className: 'mt-2' },
              'The same product is often sold under other listings and brand names, so also ',
              el('a', { href: d.search!, textContent: 'search by its name or model code' }),
              '.',
            ),
          ]),
      d.next === 'checks'
        ? el('p', { className: 'mt-2' }, 'Do the checks below. If it fails any of them, please ', el('a', { href: submitHere, textContent: 'send your evidence' }), '.')
        : el('p', { className: 'mt-2' }, 'Haven’t checked it yet? ', el('a', { href: d.checks!, textContent: 'Do the unplugged checks' }), ' first.'),
      d.online
        ? el(
            'p',
            { className: 'mt-3 flex flex-wrap gap-2' },
            // The two routes through the form, as on the form itself.
            el('a', { className: 'btn btn-ok', href: evidence(r.canonicalUrl, 'none'), textContent: 'No problems found' }),
            el('a', { className: 'btn btn-primary', href: evidence(r.canonicalUrl, 'problems'), textContent: 'I found a problem' }),
          )
        : el('p', { className: 'mt-3 flex flex-wrap gap-2' }, el('a', { className: d.next === 'checks' ? 'btn btn-secondary' : 'btn btn-primary', href: submitHere, textContent: 'Send your evidence' })),
    );
    const waiting = await pending(r.key);
    if (waiting && thisRun === run) {
      out.append(
        el(
          'p',
          { className: 'mt-2' },
          `Someone sent evidence for this listing on ${date(waiting.createdAt)}, and it’s waiting to be checked: `,
          el('a', { href: `${d.submissions}#${waiting.id}`, textContent: `submission ${waiting.id}` }),
          '. You can still send yours.',
        ),
      );
    }
  });
}

export function startAlreadyReported() {
  document.querySelectorAll<HTMLElement>('[data-already-reported]').forEach(setUp);
}
