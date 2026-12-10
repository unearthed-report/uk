/**
 * The online submission form (/guides/submit/online/). Talks to the submission Worker:
 * sign-in comes back as `#session=…`, kept in sessionStorage and sent as a Bearer token.
 * Photos are re-encoded through a canvas here, which shrinks them and drops EXIF/GPS. Each is sent
 * twice: the full image (kept in Cloudflare R2) and a 512px preview (kept in git).
 * Submissions are queued: after sending, the form is replaced by a "thank you" panel that follows
 * the submission until its pull request opens.
 */
import { listingAnchor } from '../lib/already-reported';
import { youTubeId } from '../lib/youtube';
import { guessCategory, guessModelCodes, shortTitle } from '../../scripts/lib/listing-page';
import { findProductMatches, withSimilar, type ProductCandidate } from '../lib/product-match';
import { isPending, list as listOf, pullRequestItem, STATE_LABEL, STATE_TONE, submissionItem, type OwnPullRequest, type PublicSubmission } from './submissions';

const SESSION_KEY = 'unearthed-session';
/** A listing link handed over by the "Is it already on Unearthed?" check (`#url=`), kept through sign-in. */
const LINK_KEY = 'unearthed-listing-link';
/** The route chosen on the check (`#route=none|problems`), kept through sign-in like the link. */
const ROUTE_KEY = 'unearthed-route';
/** A product handed over by its page ("Bought this?", `#product=`): the report goes to it. Kept through sign-in. */
const PRODUCT_KEY = 'unearthed-product';
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_PHOTOS = 12;
const MAX_EDGE = 2000;
const MAX_BYTES = 950_000;
/** Matches PREVIEW in scripts/lib/photo-store.ts. */
const PREVIEW_EDGE = 512;
const PREVIEW_QUALITY = 0.68;

interface Options {
  kinds: { value: string; label: string }[];
  /** `check`: the wording when it passes; hazards without one can't be passed checks. */
  hazards: { value: string; label: string; check?: string }[];
  /** Ticks needed for a "no problems found" report. */
  minPassed: number;
}
interface Photo {
  id: number;
  blob: Blob;
  preview: Blob;
  url: string;
  el: HTMLLIElement;
}
interface Lookup {
  marketplace: string;
  marketplaceName: string;
  listingId: string;
  existing?: { product: string; productName?: string };
  details?: {
    title?: string;
    priceGbp?: number;
    sellerName?: string;
    sellerId?: string;
    soldBy?: string;
    fulfilledBy?: string;
    brand?: string;
    modelNumber?: string;
    ean?: string;
  };
  seller?: { businessName?: string; businessAddress?: string; businessType?: string; vatNumber?: string; tradeRegisterNumber?: string; weeeNumber?: string };
  detailsError?: string;
  /** Optional AI help from the page's title (worker/src/ai.ts): only ever replaces our own guesses. */
  suggestion?: { name?: unknown; category?: unknown; similar?: unknown };
  /** This person already has a submission in progress for the listing. */
  yourSubmission?: PublicSubmission;
}

const $ = <T extends Element = HTMLElement>(root: ParentNode, sel: string) => root.querySelector<T & Element>(sel) as T | null;
const slot = (root: ParentNode, name: string) => $<HTMLElement>(root, `[data-slot="${name}"]`)!;

/** Text only: messages can include things from the URL or the API. */
function status(el: HTMLElement, text: string, tone: 'info' | 'error' | 'ok' = 'info') {
  el.hidden = !text;
  el.dataset.tone = tone;
  el.textContent = text;
}

async function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('could not encode'))), 'image/jpeg', quality));
}

function draw(bitmap: ImageBitmap, scale: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Upright, at most 2000px, JPEG under ~1 MB, no metadata; plus a 512px preview. */
async function compress(file: File): Promise<{ full: Blob; preview: Blob }> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const longest = Math.max(bitmap.width, bitmap.height);
  const preview = await toBlob(draw(bitmap, Math.min(1, PREVIEW_EDGE / longest)), PREVIEW_QUALITY);
  let scale = Math.min(1, MAX_EDGE / longest);
  for (;;) {
    const canvas = draw(bitmap, scale);
    for (const q of [0.82, 0.72, 0.62]) {
      const blob = await toBlob(canvas, q);
      if (blob.size <= MAX_BYTES) return { full: blob, preview };
    }
    scale *= 0.8;
  }
}

export function startSubmitForm() {
  const app = document.getElementById('submit-app');
  if (!app) return;
  const api = app.dataset.api!;
  const fallbackDefault = app.dataset.fallback || '';
  const productBase = app.dataset.productBase ?? '';
  const options = JSON.parse(app.dataset.options!) as Options;
  const form = document.getElementById('submit-form') as HTMLFormElement;
  const field = <T extends HTMLElement = HTMLInputElement>(name: string) => form.elements.namedItem(name) as T | null;

  // --- Session ------------------------------------------------------------------------------------
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('session')) sessionStorage.setItem(SESSION_KEY, hash.get('session')!);
  if (hash.get('error')) status(slot(app, 'auth-error'), hash.get('error')!, 'error');
  if (hash.has('session') || hash.has('error') || hash.has('url') || hash.has('route') || hash.has('product')) history.replaceState(null, '', location.pathname + location.search);
  const routeHandedOver = hash.get('route');
  if (routeHandedOver === 'none' || routeHandedOver === 'problems') sessionStorage.setItem(ROUTE_KEY, routeHandedOver);
  const productHandedOver = hash.get('product');
  if (productHandedOver && productHandedOver.length <= 120 && SLUG_RE.test(productHandedOver)) sessionStorage.setItem(PRODUCT_KEY, productHandedOver);
  /** The product from "Bought this?": no suggestions or product fields while it's set. */
  let pinned: ProductCandidate | null = null;

  let token = sessionStorage.getItem(SESSION_KEY);
  // A link from the check: remember it, as GitHub sign-in comes back to this page without it.
  const handedOver = hash.get('url');
  if (handedOver && handedOver.length <= 2000 && /^https:\/\//.test(handedOver)) sessionStorage.setItem(LINK_KEY, handedOver);
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${api}${path}`, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { code: string; message: string } };
    if (res.status === 401) signOut();
    return { ok: res.ok, status: res.status, body };
  };
  const showSignedIn = (login: string | null) => {
    app.querySelectorAll<HTMLElement>('[data-when]').forEach((el) => (el.hidden = (el.dataset.when === 'signed-in') !== !!login));
    if (login) slot(app, 'login').textContent = login;
  };
  function signOut() {
    token = null;
    sessionStorage.removeItem(SESSION_KEY);
    showSignedIn(null);
  }
  $(app, '[data-action="sign-out"]')!.addEventListener('click', signOut);

  // --- Can we take submissions right now? --------------------------------------------------------
  const showServiceProblem = (message: string, fallbackUrl?: string) => {
    const box = slot(app, 'service-status');
    slot(app, 'service-message').textContent = `${message} You can still send your evidence through GitHub’s own form.`;
    const link = $<HTMLAnchorElement>(box, '[data-slot="fallback-link"]')!;
    if (fallbackUrl || fallbackDefault) link.href = fallbackUrl || fallbackDefault;
    box.hidden = false;
  };
  fetch(`${api}/api/status`)
    .then((r) => r.json() as Promise<{ open: boolean; message?: string; fallbackUrl?: string }>)
    .then((s) => {
      if (!s.open) showServiceProblem(s.message ?? 'Online submission isn’t available right now.', s.fallbackUrl);
    })
    .catch(() => showServiceProblem('The online submission service isn’t responding.'));
  if (token) {
    call('/api/me')
      .then((r) => {
        if (!r.ok) return signOut();
        showSignedIn(String(r.body.login));
        // Came from the check with a link: look it up straight away.
        if (sessionStorage.getItem(LINK_KEY) && urlInput.value.trim()) void lookup();
        // e.g. an account too new to submit online: say so before they fill in the form.
        const notice = r.body.notice as { message?: string; fallbackUrl?: string } | undefined;
        if (notice?.message) showServiceProblem(notice.message, notice.fallbackUrl);
      })
      .catch(() => status(slot(app, 'auth-error'), 'Couldn’t reach the submission service. Please try again later.', 'error'));
  }

  // --- Listing lookup -----------------------------------------------------------------------------
  const urlInput = field('listingUrl')!;
  const linkHandedOver = sessionStorage.getItem(LINK_KEY);
  if (linkHandedOver && !urlInput.value) urlInput.value = linkHandedOver;
  const lookupStatus = slot(form, 'lookup-status');
  const newListing = slot(form, 'new-listing');
  let looked: { url: string; data: Lookup } | null = null;
  /** Values the form filled in itself (undefined: the person's own), which AI suggestions may replace. */
  let guessed: { productName?: string | undefined; category?: string | undefined; summary?: string | undefined; marketplace: string; brand?: string | undefined } | null = null;
  const summaryFor = (name: string, marketplace: string, brand?: string) => `${name}, sold on ${marketplace}${brand ? ` under the ${brand} brand` : ''}.`;
  let eans: string[] = [];
  const setIfEmpty = (name: string, value: string | number | undefined) => {
    const el = field<HTMLInputElement | HTMLSelectElement>(name);
    if (el && value !== undefined && value !== '' && (!el.value || el instanceof HTMLSelectElement)) el.value = String(value);
  };
  const toggleSeller = () => (slot(form, 'seller-fields').hidden = field<HTMLSelectElement>('soldBy')!.value !== 'third-party');
  field<HTMLSelectElement>('soldBy')!.addEventListener('change', toggleSeller);

  /** The lookup under way: leaving the link box and clicking "Look up" both ask, but only once. */
  let inFlight: { url: string; result: Promise<Lookup | null> } | null = null;
  function lookup(): Promise<Lookup | null> {
    const url = urlInput.value.trim();
    if (inFlight?.url === url) return inFlight.result;
    const result = lookUp(url).finally(() => {
      if (inFlight?.result === result) inFlight = null;
    });
    inFlight = { url, result };
    return result;
  }
  async function lookUp(url: string): Promise<Lookup | null> {
    if (!url) {
      status(lookupStatus, 'Paste the listing link first.', 'error');
      urlInput.focus();
      return null;
    }
    if (looked?.url === url) return looked.data;
    status(lookupStatus, 'Looking it up…');
    const r = await call('/api/lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
    if (!r.ok) {
      status(lookupStatus, r.body.error?.message ?? 'That link didn’t work.', 'error');
      return null;
    }
    const data = r.body as unknown as Lookup;
    looked = { url, data };
    // Both kept through sign-in until now.
    sessionStorage.removeItem(LINK_KEY);
    sessionStorage.removeItem(ROUTE_KEY);
    showYourSubmission(data.yourSubmission);
    if (data.existing) {
      newListing.hidden = true;
      showProductFields();
      const other = pinned && data.existing.product !== pinned.slug ? ` That isn’t “${pinned.name}”: if you think they’re the same product, say so under “In your own words”.` : '';
      status(lookupStatus, `${data.marketplaceName} ${data.listingId} is already on Unearthed as “${data.existing.productName ?? data.existing.product}”. Your report will be added to it.${other}`, 'ok');
      if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.existing.product)) {
        const href = `${productBase}${data.existing.product}/#${listingAnchor(data.marketplace, data.listingId)}`;
        lookupStatus.append(' ', Object.assign(document.createElement('a'), { href, target: '_blank', textContent: 'See it (opens in a new tab)' }));
      }
    } else {
      newListing.hidden = false;
      const d = data.details ?? {};
      setIfEmpty('title', d.title);
      setIfEmpty('sellerName', d.sellerName);
      setIfEmpty('sellerId', d.sellerId);
      setIfEmpty('soldBy', d.soldBy);
      setIfEmpty('fulfilledBy', d.fulfilledBy);
      setIfEmpty('priceGbp', d.priceGbp);
      if (d.title) {
        const short = shortTitle(d.title);
        // Ours if it was empty, or still holds what we filled in last time (a lookup can run twice).
        const ours = (name: 'productName' | 'summary', was: string) => (!was || was === guessed?.[name] ? val(name) : undefined);
        const before = { productName: val('productName'), category: val('category'), summary: val('summary') };
        setIfEmpty('productName', short);
        setIfEmpty('category', guessCategory(d.title));
        setIfEmpty('summary', summaryFor(short, data.marketplaceName, d.brand));
        // What we filled in ourselves, so AI suggestions only ever replace our own guesses.
        guessed = {
          productName: ours('productName', before.productName),
          // A select always has a value; ours unless the person changed it from our guess earlier.
          category: !guessed || before.category === guessed.category ? val('category') : undefined,
          summary: ours('summary', before.summary),
          marketplace: data.marketplaceName,
          brand: d.brand,
        };
        setIfEmpty('modelCodes', [...new Set([d.modelNumber, ...guessModelCodes(d.title)].filter(Boolean))].join(', '));
      }
      setIfEmpty('brands', d.brand);
      const s = data.seller;
      setIfEmpty('sellerBusinessName', s?.businessName);
      setIfEmpty('sellerBusinessAddress', s?.businessAddress);
      const notes = [s?.businessType, s?.vatNumber && `VAT number ${s.vatNumber}`, s?.tradeRegisterNumber && `trade register number ${s.tradeRegisterNumber}`, s?.weeeNumber && `WEEE producer registration ${s.weeeNumber}`].filter(Boolean).join('; ');
      field<HTMLInputElement>('sellerNotes')!.value = notes ? `From the seller profile on ${new Date().toISOString().slice(0, 10)}: ${notes}.` : '';
      eans = d.ean ? [d.ean] : [];
      toggleSeller();
      if (d.title) useSuggestion(d.title, data.suggestion);
      void updateMatches();
      status(
        lookupStatus,
        d.title
          ? `${data.marketplaceName} ${data.listingId}: new to Unearthed. We filled in what we could read from the page; please check it.`
          : `${data.marketplaceName} ${data.listingId}: new to Unearthed. We couldn’t read the page${data.detailsError ? ` (${data.detailsError})` : ''}, so please copy the details from it.`,
        'info',
      );
    }
    return data;
  }
  // --- Is it a product we already have? ----------------------------------------------------------
  // The same design is often sold under many listings and brands: suggest matches from the site's
  // product index, and if one is picked, the new listing is added to it (no product details needed).
  const matchBox = slot(form, 'matches');
  const matchList = slot(form, 'match-list');
  const productFields = slot(form, 'product-fields');
  let candidates: Promise<ProductCandidate[]> | null = null;
  const loadCandidates = () =>
    (candidates ??= fetch(app.dataset.products!)
      .then((r) => (r.ok ? (r.json() as Promise<{ products?: ProductCandidate[] }>) : { products: [] }))
      .then((b) => b.products ?? [])
      .catch(() => []));
  const chosenProduct = () => pinned?.slug ?? form.querySelector<HTMLInputElement>('input[name="existingProduct"]:checked')?.value ?? '';
  const showProductFields = () => {
    productFields.hidden = newListing.hidden || !!chosenProduct();
    refreshHero();
  };
  form.addEventListener('change', (e) => {
    if ((e.target as HTMLInputElement).name === 'existingProduct') showProductFields();
  });
  async function updateMatches() {
    if (newListing.hidden) return;
    if (pinned) {
      matchBox.hidden = true;
      return showProductFields();
    }
    const all = await loadCandidates();
    const matches = withSimilar(
      findProductMatches(
        {
          titles: [val('title'), val('productName')].filter(Boolean),
          modelCodes: list(val('modelCodes')),
          brands: list(val('brands')),
          eans,
        },
        all,
      ),
      all,
      aiSimilar.title === val('title') ? aiSimilar.slugs : [],
    );
    const keep = chosenProduct();
    matchList.replaceChildren(
      ...matches.map((m) => {
        const label = document.createElement('label');
        label.className = 'choice';
        const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'existingProduct', value: m.slug, checked: m.slug === keep });
        const text = document.createElement('span');
        const link = Object.assign(document.createElement('a'), { href: m.page, target: '_blank', rel: 'noopener', textContent: m.name });
        const why = Object.assign(document.createElement('span'), { className: 'block text-sm text-muted', textContent: m.reasons.join('; ') });
        text.append(link, why);
        label.append(input, text);
        return label;
      }),
    );
    if (!matches.some((m) => m.slug === keep)) form.querySelector<HTMLInputElement>('input[name="existingProduct"][value=""]')!.checked = true;
    matchBox.hidden = !matches.length;
    showProductFields();
  }

  const pinBox = slot(app, 'pinned');
  function unpin() {
    pinned = null;
    sessionStorage.removeItem(PRODUCT_KEY);
    pinBox.hidden = true;
    void updateMatches();
  }
  $(pinBox, '[data-action="unpin"]')!.addEventListener('click', unpin);
  const pinnedSlug = sessionStorage.getItem(PRODUCT_KEY);
  if (pinnedSlug) {
    void loadCandidates().then((all) => {
      const p = all.find((c) => c.slug === pinnedSlug);
      if (!p) return unpin();
      pinned = p;
      Object.assign(slot(pinBox, 'pinned-name') as HTMLAnchorElement, { href: p.page, textContent: p.name });
      pinBox.hidden = false;
      void updateMatches();
    });
  }

  // --- Optional AI help (worker/src/ai.ts) --------------------------------------------------------
  // A plainer product name and category than our own guess, and products described alike, sent
  // with the lookup. If there's none, the form simply keeps what it has.
  let aiSimilar: { title: string; slugs: string[] } = { title: '', slugs: [] };
  function useSuggestion(title: string, s: Lookup['suggestion']) {
    if (!s) return;
    const g = guessed;
    if (g && typeof s.name === 'string' && s.name && g.productName !== undefined && val('productName') === g.productName) {
      field('productName')!.value = g.productName = s.name.slice(0, 120);
      if (g.summary !== undefined && val('summary') === g.summary) field('summary')!.value = g.summary = summaryFor(g.productName, g.marketplace, g.brand).slice(0, 300);
    }
    const category = field<HTMLSelectElement>('category')!;
    if (g && typeof s.category === 'string' && g.category !== undefined && category.value === g.category && [...category.options].some((o) => o.value === s.category)) {
      category.value = g.category = s.category;
    }
    if (Array.isArray(s.similar)) {
      aiSimilar = { title: title.trim(), slugs: s.similar.filter((x): x is string => typeof x === 'string').slice(0, 5) };
    }
  }

  let matchTimer: ReturnType<typeof setTimeout> | undefined;
  for (const name of ['title', 'productName', 'modelCodes', 'brands']) {
    field(name)!.addEventListener('input', () => {
      clearTimeout(matchTimer);
      matchTimer = setTimeout(() => void updateMatches(), 300);
    });
  }

  function showYourSubmission(s: PublicSubmission | undefined) {
    const box = slot(form, 'already');
    box.hidden = !s;
    if (!s) return;
    const ref = document.createElement('strong');
    ref.textContent = s.id;
    // Only link to GitHub, whatever the API said.
    let link: Node = document.createTextNode('its pull request once it opens');
    if (s.pr && /^https:\/\/github\.com\//.test(s.pr.url)) {
      const a = document.createElement('a');
      a.href = s.pr.url;
      a.textContent = 'its pull request';
      link = a;
    }
    const p = document.createElement('p');
    p.append('You already sent evidence for this listing (reference ', ref, '). To add more photos or details, comment on ', link, ' instead of sending it again.');
    box.replaceChildren(p);
  }
  $(form, '[data-action="lookup"]')!.addEventListener('click', () => void lookup());
  urlInput.addEventListener('change', () => void lookup());

  // --- Hazards ------------------------------------------------------------------------------------
  /** Which route: 'none' (no problems found: the ticked hazards are checks that passed) or 'problems'. */
  const route = () => form.querySelector<HTMLInputElement>('input[name="outcome"]:checked')?.value as 'none' | 'problems' | undefined;
  const noProblems = () => route() === 'none';
  /** A hazard as the current route words it: the problem, or the check that passed. */
  const hazardLabel = (h: string) => {
    const o = options.hazards.find((x) => x.value === h);
    return (noProblems() ? o?.check : o?.label) ?? o?.label ?? h;
  };
  const showOutcome = () => {
    const mode = noProblems() ? 'none' : 'problems';
    slot(form, 'after-route').hidden = !route();
    form.querySelectorAll<HTMLElement>('[data-when-outcome]').forEach((el) => (el.hidden = el.dataset.whenOutcome !== mode));
    slot(form, 'found-legend').textContent = noProblems() ? 'Checks you made' : 'What’s wrong';
    slot(form, 'account-legend').textContent = noProblems() ? 'Anything else to add?' : 'In your own words';
    slot(form, 'account-label').textContent = noProblems() ? 'Anything else to add (optional)' : 'What you bought, what you found, and what happened next';
    field<HTMLTextAreaElement>('account')!.required = !noProblems();
    // Number the steps that are showing.
    let n = 1;
    form.querySelectorAll<HTMLElement>('fieldset.form-section').forEach((f) => {
      const step = f.querySelector<HTMLElement>(':scope > legend [data-step]');
      if (step && !f.hidden && !f.closest('[hidden]')) step.textContent = String(++n);
    });
    // The label's first text node, so its accessible name stays "<text>: <hazard>".
    form.querySelectorAll<HTMLLabelElement>('[data-desc-label]').forEach((l) => {
      const text = [...l.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue!.trim());
      if (text) text.nodeValue = noProblems() ? 'What you checked, and what you saw' : 'What you saw or measured';
    });
    // Only checks a photo can show passing are offered on the "no problems" route.
    form.querySelectorAll<HTMLElement>('[data-hazard]').forEach((wrap) => {
      const off = noProblems() && !('checkable' in wrap.dataset);
      wrap.hidden = off;
      if (off) {
        $<HTMLInputElement>(wrap, 'input[type="checkbox"]')!.checked = false;
        ($(wrap, '.field') as HTMLElement).hidden = true;
      }
      const sr = wrap.querySelector('[data-desc-label] .sr-only');
      if (sr) sr.textContent = `: ${hazardLabel(wrap.dataset.hazard!)}`;
    });
    for (const p of photos) $(p.el, '[data-slot="photo-hazards-label"]')!.textContent = noProblems() ? 'Which checks does it show?' : 'Which problems does it show?';
    refreshPhotoHazards();
  };
  form.querySelectorAll<HTMLInputElement>('input[name="outcome"]').forEach((r) => r.addEventListener('change', showOutcome));
  const routeFromCheck = sessionStorage.getItem(ROUTE_KEY);
  if (routeFromCheck) {
    const radio = form.querySelector<HTMLInputElement>(`input[name="outcome"][value="${routeFromCheck}"]`);
    if (radio) radio.checked = true;
  }
  const chosenHazards = () => [...form.querySelectorAll<HTMLInputElement>('input[name="hazard"]:checked')].map((i) => i.value);
  form.querySelectorAll<HTMLElement>('[data-hazard]').forEach((wrap) => {
    const box = $<HTMLInputElement>(wrap, 'input[type="checkbox"]')!;
    box.addEventListener('change', () => {
      ($(wrap, '.field') as HTMLElement).hidden = !box.checked;
      refreshPhotoHazards();
    });
  });

  // --- Photos -------------------------------------------------------------------------------------
  const photoList = slot(form, 'photos');
  const photoInput = document.getElementById('f-photos') as HTMLInputElement;
  const photos: Photo[] = [];
  let nextId = 0;
  // A new product's main photo, shown on its page and in lists. Until the submitter picks one, it's
  // the one the site would pick anyway: the first photo of the product itself, or else the first.
  const heroHint = slot(form, 'hero-hint');
  let heroPicked = false;
  const isNewProduct = () => !productFields.hidden;
  const heroInput = (p: Photo) => $<HTMLInputElement>(p.el, 'input[name="heroPhoto"]')!;
  function refreshHero() {
    const show = isNewProduct() && photos.length > 1;
    heroHint.hidden = !show;
    for (const p of photos) ($(p.el, '[data-slot="hero-choice"]') as HTMLElement).hidden = !show;
    if (heroPicked && photos.some((p) => heroInput(p).checked)) return;
    heroPicked = false;
    const kindOf = (p: Photo) => $<HTMLSelectElement>(p.el, 'select[name="ph-kind"]')!.value;
    const best = photos.find((p) => kindOf(p) === 'product') ?? photos[0];
    if (best) heroInput(best).checked = true;
  }
  // The count beside the button, so it's clear photos were added and more can be.
  const photoCount = slot(form, 'photo-count');
  function refreshPhotoCount() {
    const n = photos.length;
    photoCount.textContent = n === 0 ? 'No photos added yet.' : `${n} of ${MAX_PHOTOS} added. Add more with the button.`;
  }
  /** Index of the main photo, when this submission creates the product. */
  const heroIndex = () => (isNewProduct() ? photos.findIndex((p) => heroInput(p).checked) : -1);

  function refreshPhotoHazards() {
    const chosen = chosenHazards();
    for (const p of photos) {
      const box = $(p.el, '[data-slot="photo-hazards"]')!;
      const was = new Set([...box.querySelectorAll<HTMLInputElement>('input:checked')].map((i) => i.value));
      box.replaceChildren(
        ...chosen.map((h) => {
          const label = document.createElement('label');
          label.className = 'choice';
          const input = Object.assign(document.createElement('input'), { type: 'checkbox', value: h, checked: was.has(h) || chosen.length === 1 });
          label.append(input, ` ${hazardLabel(h)}`);
          return label;
        }),
      );
      (box.parentElement as HTMLElement).hidden = chosen.length === 0;
    }
  }

  function addPhotoRow({ full: blob, preview }: { full: Blob; preview: Blob }, name: string) {
    const id = nextId++;
    const el = document.createElement('li');
    el.className = 'card grid gap-4 p-4 sm:grid-cols-[10rem_1fr]';
    const url = URL.createObjectURL(blob);
    el.innerHTML = `
      <img src="${url}" alt="" class="w-40 h-auto border border-line" />
      <div>
        <p class="text-sm text-muted" data-slot="photo-name"></p>
        <div class="field"><label for="ph-cap-${id}">What does it show?</label><input id="ph-cap-${id}" name="ph-caption" required maxlength="500" /></div>
        <div class="field"><label for="ph-kind-${id}">Kind</label><select id="ph-kind-${id}" name="ph-kind">${options.kinds
          .map((k) => `<option value="${k.value}">${k.label}</option>`)
          .join('')}</select></div>
        <div class="field"><span class="label" data-slot="photo-hazards-label">Which problems does it show?</span><div data-slot="photo-hazards"></div></div>
        <div class="field" data-slot="hero-choice" hidden><label class="choice"><input type="radio" name="heroPhoto" value="${id}" /> Use as the product’s main photo</label></div>
        <button type="button" class="mt-2 underline" data-action="remove-photo">Remove photo</button>
      </div>`;
    $(el, '[data-slot="photo-name"]')!.textContent = `${name} · ${Math.round(blob.size / 1000)} KB, location data removed`;
    const cap = $<HTMLInputElement>(el, 'input')!;
    cap.addEventListener('input', () => ($<HTMLImageElement>(el, 'img')!.alt = cap.value));
    $(el, 'select[name="ph-kind"]')!.addEventListener('change', refreshHero);
    $(el, 'input[name="heroPhoto"]')!.addEventListener('change', () => (heroPicked = true));
    $(el, '[data-action="remove-photo"]')!.addEventListener('click', () => {
      URL.revokeObjectURL(url);
      el.remove();
      photos.splice(photos.findIndex((p) => p.id === id), 1);
      refreshHero();
      refreshPhotoCount();
    });
    photoList.append(el);
    photos.push({ id, blob, preview, url, el });
    refreshHero();
    refreshPhotoCount();
    showOutcome();
  }

  photoInput.addEventListener('change', async () => {
    const files = [...(photoInput.files ?? [])];
    photoInput.value = '';
    const submitStatus = slot(form, 'submit-status');
    for (const f of files) {
      if (photos.length >= MAX_PHOTOS) {
        status(submitStatus, `That’s the limit of ${MAX_PHOTOS} photos.`, 'error');
        break;
      }
      try {
        addPhotoRow(await compress(f), f.name);
      } catch {
        status(submitStatus, `Couldn’t open ${f.name}. If it’s a HEIC photo from an iPhone, export it as JPEG first.`, 'error');
      }
    }
    refreshPhotoHazards();
  });

  // --- Actions ------------------------------------------------------------------------------------
  const actionList = slot(form, 'actions');
  const template = document.getElementById('action-template') as HTMLTemplateElement;
  $(form, '[data-action="add-action"]')!.addEventListener('click', () => {
    const row = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
    $<HTMLInputElement>(row, 'input[name="date"]')!.value = new Date().toISOString().slice(0, 10);
    $(row, '[data-action="remove-action"]')!.addEventListener('click', () => row.remove());
    actionList.append(row);
    $<HTMLSelectElement>(row, 'select')!.focus();
  });

  // --- Submit -------------------------------------------------------------------------------------
  const list = (s: string) =>
    s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  const val = (name: string) => field<HTMLInputElement>(name)?.value.trim() ?? '';

  // --- Fallback to the GitHub issue form ---------------------------------------------------------
  function showFallback(url: string) {
    const box = slot(form, 'fallback');
    if (url) $<HTMLAnchorElement>(box, '[data-slot="fallback-submit-link"]')!.href = url;
    box.hidden = !url;
  }
  /** The answers as plain text, to paste into the GitHub issue form. */
  function answersAsText(): string {
    const out: string[] = [];
    const add = (label: string, v: string | undefined) => v && out.push(`${label}: ${v}`);
    add('Listing', urlInput.value.trim());
    add('Listing title', val('title'));
    add('Sold by', val('sellerName'));
    add('Seller ID', val('sellerId'));
    add('Seller business name', val('sellerBusinessName'));
    add('Seller business address', val('sellerBusinessAddress'));
    add('Product', val('productName'));
    add('Model codes', val('modelCodes'));
    add('Brands', val('brands'));
    add('Order date', val('purchased'));
    add('Price paid', val('priceGbp') && `£${val('priceGbp')}`);
    add('Markings', [...form.querySelectorAll<HTMLInputElement>('input[name="markings"]:checked')].map((i) => i.value).join(', '));
    if (noProblems()) out.push('\nI checked it and found no problems.');
    for (const h of chosenHazards()) {
      out.push(`\n${noProblems() ? 'Checked' : 'Problem'}: ${hazardLabel(h)}`);
      add('What I saw', (field<HTMLTextAreaElement>(`desc-${h}`)?.value ?? '').trim());
    }
    photos.forEach((p, i) => add(`Photo ${i + 1}`, $<HTMLInputElement>(p.el, 'input[name="ph-caption"]')!.value.trim()));
    add('Video', [val('videoUrl'), val('videoCaption')].filter(Boolean).join(' · '));
    actionList.querySelectorAll<HTMLElement>('[data-action-row]').forEach((row) => {
      const get = (n: string) => ($<HTMLInputElement>(row, `[name="${n}"]`)?.value ?? '').trim();
      out.push(`\nReported to ${get('organisation')} (${get('to')}) on ${get('date')}: ${get('outcome')}`);
      add('Their reply', get('quote'));
    });
    add('\nIn my own words', val('account'));
    return out.join('\n');
  }
  $(form, '[data-action="copy-answers"]')!.addEventListener('click', async () => {
    const note = slot(form, 'copy-status');
    try {
      await navigator.clipboard.writeText(answersAsText());
      note.textContent = 'Copied. Paste them into the GitHub form, and attach your photos there.';
    } catch {
      note.textContent = 'Couldn’t copy automatically. Select the text in each box and copy it across.';
    }
  });

  // The video's caption is asked for once there's a link.
  const videoCaption = slot(form, 'video-caption');
  field('videoUrl')!.addEventListener('input', () => {
    videoCaption.hidden = !val('videoUrl');
    field<HTMLInputElement>('videoCaption')!.required = !!val('videoUrl');
  });

  showOutcome();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitStatus = slot(form, 'submit-status');
    const button = $<HTMLButtonElement>(form, 'button[type="submit"]')!;
    const hazards = chosenHazards();
    const none = noProblems();
    if (!route()) return status(submitStatus, 'Choose “No problems found” or “I found a problem”.', 'error');
    if (!none && !hazards.length) return status(submitStatus, 'Tick at least one problem under “What’s wrong”.', 'error');
    if (none && hazards.length < options.minPassed) return status(submitStatus, `Tick at least ${options.minPassed} checks under “Checks you made”.`, 'error');
    if (!field<HTMLInputElement>('confirmPublic')!.checked) return status(submitStatus, 'Please tick the box to confirm the submission is public.', 'error');
    const captionless = photos.find((p) => !$<HTMLInputElement>(p.el, 'input[name="ph-caption"]')!.value.trim());
    if (captionless) {
      $<HTMLInputElement>(captionless.el, 'input')!.focus();
      return status(submitStatus, 'Every photo needs a description.', 'error');
    }
    // The same rules a maintainer's /verify checks, so nothing comes back for fixing.
    const undescribed = hazards.find((h) => !(field<HTMLTextAreaElement>(`desc-${h}`)?.value ?? '').trim());
    if (undescribed) {
      field(`desc-${undescribed}`)?.focus();
      return status(submitStatus, `Say what you ${none ? 'checked and saw' : 'saw or measured'} for “${hazardLabel(undescribed)}”.`, 'error');
    }
    const unphotographed = hazards.find((h) => !photos.some((p) => $<HTMLInputElement>(p.el, `[data-slot="photo-hazards"] input[value="${h}"]:checked`)));
    if (unphotographed) {
      (photos[0] ? $<HTMLInputElement>(photos[0].el, '[data-slot="photo-hazards"] input') : photoInput)?.focus();
      return status(
        submitStatus,
        `Every ${none ? 'check' : 'problem'} needs at least one photo that shows it. Tick “${hazardLabel(unphotographed)}” under a photo, or add one.`,
        'error',
      );
    }
    if (val('videoUrl') && !youTubeId(val('videoUrl'))) {
      field('videoUrl')!.focus();
      return status(submitStatus, 'The video link must be to one YouTube video, like https://youtu.be/… or https://www.youtube.com/watch?v=…', 'error');
    }
    if (val('videoUrl') && !val('videoCaption')) {
      field('videoCaption')!.focus();
      return status(submitStatus, 'Say what the video shows.', 'error');
    }
    if (!none && !val('account')) {
      field('account')!.focus();
      return status(submitStatus, 'Tell us what happened under “In your own words”.', 'error');
    }

    button.disabled = true;
    try {
      const found = await lookup();
      if (!found) return status(submitStatus, 'Check the listing link under “The listing”.', 'error');
      const existingProduct = found.existing ? '' : chosenProduct();
      if (!found.existing) {
        for (const name of existingProduct ? ['title'] : ['title', 'productName', 'summary']) {
          if (!val(name)) {
            field(name)!.focus();
            return status(submitStatus, 'Fill in the listing and product details under “The listing”.', 'error');
          }
        }
      }
      const soldBy = val('soldBy');
      const data = {
        listingUrl: urlInput.value.trim(),
        ...(!found.existing && {
          listing: {
            title: val('title'),
            soldBy,
            fulfilledBy: val('fulfilledBy'),
            ...(soldBy === 'third-party' && val('sellerName') && { sellerName: val('sellerName') }),
            ...(soldBy === 'third-party' && val('sellerId') && { sellerId: val('sellerId') }),
            ...(soldBy === 'third-party' && val('sellerBusinessName') && { sellerBusinessName: val('sellerBusinessName') }),
            ...(soldBy === 'third-party' && val('sellerBusinessAddress') && { sellerBusinessAddress: val('sellerBusinessAddress') }),
            ...(soldBy === 'third-party' && val('sellerNotes') && { sellerNotes: val('sellerNotes') }),
          },
          ...(existingProduct
            ? { existingProduct }
            : {
                product: {
                  name: val('productName'),
                  category: val('category'),
                  summary: val('summary'),
                  modelCodes: list(val('modelCodes')),
                  brands: list(val('brands')),
                  eans,
                },
              }),
        }),
        ...(val('purchased') && { purchased: val('purchased') }),
        ...(val('priceGbp') && { priceGbp: Number(val('priceGbp')) }),
        markings: [...form.querySelectorAll<HTMLInputElement>('input[name="markings"]:checked')].map((i) => i.value),
        [none ? 'passed' : 'findings']: hazards.map((h) => ({
          hazard: h,
          description: (field<HTMLTextAreaElement>(`desc-${h}`)?.value ?? '').trim(),
          photos: photos.flatMap((p, i) => ($<HTMLInputElement>(p.el, `[data-slot="photo-hazards"] input[value="${h}"]:checked`) ? [i] : [])),
        })),
        photos: photos.map((p) => ({
          caption: $<HTMLInputElement>(p.el, 'input[name="ph-caption"]')!.value.trim(),
          kind: $<HTMLSelectElement>(p.el, 'select[name="ph-kind"]')!.value,
        })),
        ...(!found.existing && !existingProduct && heroIndex() >= 0 && { heroPhoto: heroIndex() }),
        ...(val('videoUrl') && { video: { url: val('videoUrl'), caption: val('videoCaption') } }),
        // Nobody is told about a product that passed: that route has no "Who you told".
        actions: none ? [] : [...actionList.querySelectorAll<HTMLElement>('[data-action-row]')].map((row) => {
          const get = (n: string) => ($<HTMLInputElement>(row, `[name="${n}"]`)?.value ?? '').trim();
          return { to: get('to'), date: get('date'), organisation: get('organisation'), outcome: get('outcome'), ...(get('quote') && { quote: get('quote') }) };
        }),
        account: val('account'),
        credit: (form.querySelector<HTMLInputElement>('input[name="credit"]:checked')?.value ?? 'anonymous') as 'github' | 'anonymous',
        confirmPublic: true,
      };
      const body = new FormData();
      body.set('data', JSON.stringify(data));
      // Separate from data: the Worker keeps it out of the submission, which becomes public.
      if (val('notifyEmail')) body.set('notifyEmail', val('notifyEmail'));
      photos.forEach((p, i) => {
        body.append('photos', new File([p.blob], `photo-${i + 1}.jpg`, { type: 'image/jpeg' }));
        body.append('previews', new File([p.preview], `photo-${i + 1}-preview.jpg`, { type: 'image/jpeg' }));
      });

      status(submitStatus, 'Sending… this can take a minute with lots of photos.');
      const r = await call('/api/submit', { method: 'POST', body });
      if (!r.ok) {
        const err = r.body.error as { code?: string; message?: string; fallbackUrl?: string } | undefined;
        if (err?.code === 'needs-listing-details') {
          newListing.hidden = false;
          showProductFields();
        }
        if (err?.code === 'already-submitted') showYourSubmission((err as { submission?: PublicSubmission }).submission);
        if (err?.fallbackUrl) showFallback(err.fallbackUrl);
        return status(submitStatus, err?.message ?? `Something went wrong (${r.status}).`, 'error');
      }
      showDone(r.body.submission as PublicSubmission);
      unpin();
    } catch {
      showFallback(fallbackDefault);
      status(submitStatus, 'Couldn’t reach the submission service. Nothing was sent. Try again, or use GitHub’s form.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  // --- After sending: thank you, and follow it until the pull request opens -----------------------
  const done = slot(app, 'done');
  let polling: ReturnType<typeof setTimeout> | undefined;
  function renderDone(s: PublicSubmission) {
    slot(done, 'done-id').textContent = s.id;
    const st = slot(done, 'done-status');
    st.dataset.tone = STATE_TONE[s.state];
    st.replaceChildren(STATE_LABEL[s.state] + '.');
    if (s.pr) {
      const a = Object.assign(document.createElement('a'), { href: s.pr.url, textContent: 'View your pull request on GitHub' });
      st.append(' ', a, '. A maintainer will check it there and may ask you questions.');
    }
  }
  function showDone(s: PublicSubmission) {
    form.reset();
    for (const p of photos.splice(0)) {
      URL.revokeObjectURL(p.url);
      p.el.remove();
    }
    actionList.replaceChildren();
    looked = null;
    form.hidden = true;
    done.hidden = false;
    renderDone(s);
    done.focus();
    const started = Date.now();
    const poll = async () => {
      const r = await fetch(`${api}/api/submissions/${encodeURIComponent(s.id)}`).catch(() => null);
      const latest = r?.ok ? ((await r.json()) as { submission: PublicSubmission }).submission : s;
      renderDone(latest);
      if (isPending(latest.state) && Date.now() - started < 10 * 60_000) polling = setTimeout(poll, 5000);
      else void loadMine();
    };
    polling = setTimeout(poll, 3000);
    void loadMine();
  }
  $(done, '[data-action="submit-another"]')!.addEventListener('click', () => {
    clearTimeout(polling);
    done.hidden = true;
    form.hidden = false;
    for (const name of ['submit-status', 'lookup-status', 'already', 'fallback']) slot(form, name).hidden = true;
    form.querySelectorAll<HTMLElement>('[data-hazard] .field').forEach((f) => (f.hidden = true));
    form.querySelectorAll<HTMLInputElement>('input[name="outcome"]').forEach((r) => (r.checked = false));
    showOutcome();
    newListing.hidden = true;
    matchBox.hidden = true;
    matchList.replaceChildren();
    form.querySelector<HTMLInputElement>('input[name="existingProduct"][value=""]')!.checked = true;
    showProductFields();
    urlInput.focus();
    window.scrollTo({ top: form.offsetTop - 16 });
  });

  // --- Your submissions ---------------------------------------------------------------------------
  const box = slot(app, 'mine');
  async function loadMine() {
    if (!token) return;
    const r = await call('/api/me/submissions').catch(() => null);
    if (!r?.ok) {
      box.textContent = 'Couldn’t load your submissions just now.';
      return;
    }
    const subs = (r.body.submissions ?? []) as PublicSubmission[];
    const prs = (r.body.pullRequests ?? []) as OwnPullRequest[];
    if (!subs.length && !prs.length) {
      box.textContent = 'Nothing yet. What you send through this form will be listed here.';
      return;
    }
    const parts: Node[] = [];
    if (subs.length) parts.push(listOf(subs.map((s) => submissionItem(s))));
    if (prs.length) {
      const h = Object.assign(document.createElement('h3'), { className: 'mt-6', textContent: 'Pull requests you opened on GitHub' });
      parts.push(h, listOf(prs.map(pullRequestItem)));
    }
    box.replaceChildren(...parts);
  }
  if (token) void loadMine();
}
