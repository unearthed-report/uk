/**
 * npm run new:report
 *
 * Asks for the listing URL, works out the marketplace and listing ID, looks up the listing page
 * for its title, seller and price, reuses an existing listing/product/seller when there is one,
 * imports and cleans the photos, and writes a report that passes validation.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { z } from 'zod';
import { checkbox, confirm, input, number, select } from '@inquirer/prompts';
import { loadRawData, resolveDataDir } from '../src/lib/fs-data.ts';
import { ACTION_OUTCOMES, ACTION_TARGETS, CATEGORIES, MARKINGS, MIN_PASSED_CHECKS, hazardSchema, listingSchema, marketplaceSchema, productSchema, sellerSchema } from '../src/lib/schema.ts';
import { isValidListingId, normaliseListingId, parseListingUrl, type MarketplaceRules } from '../src/lib/marketplaces.ts';
import { todayIso } from '../src/lib/metrics.ts';
import { youTubeId } from '../src/lib/youtube.ts';
import { productSlug, randomSuffix, scaffold, slugify, type ScaffoldAction, type ScaffoldInput, type ScaffoldPhoto } from './lib/scaffold.ts';
import { guessCategory, guessModelCodes, shortTitle, type ListingDetails, type SellerDetails } from './lib/listing-page.ts';
import { credentialsFromEnv, lookUpListing } from './lib/marketplaces/index.ts';
import { askForPhotos, importPhotos } from './lib/photo-prompts.ts';
import { validateData } from './lib/validate-data.ts';

const dataDir = resolveDataDir();
const { data: raw } = loadRawData(dataDir);
const parseAll = <S extends z.ZodType>(entries: { id: string; data: unknown }[], schema: S) =>
  entries.flatMap((e) => {
    const r = schema.safeParse(e.data);
    return r.success ? [{ id: e.id, data: r.data as z.output<S> }] : [];
  });

const marketplaces: MarketplaceRules[] = parseAll(raw.marketplaces, marketplaceSchema);
const listings = parseAll(raw.listings, listingSchema);
const products = parseAll(raw.products, productSchema);
const sellers = parseAll(raw.sellers, sellerSchema);
const hazards = parseAll(raw.hazards, hazardSchema);

const today = todayIso();
const isDate = (v: string) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v) || 'Use YYYY-MM-DD, or leave blank';

const blankToTodo = ' (blank to fill in later)';

console.log('\nNew Unearthed report. Press Ctrl+C to stop at any time; nothing is written until the end.\n');

// 1. Listing --------------------------------------------------------------------------------------
let marketplace = '';
let listingId = '';
let listingUrl = '';
for (;;) {
  const url = await input({ message: 'Listing URL (copy it from the browser address bar):', required: true });
  const r = parseListingUrl(url, marketplaces);
  if (r.ok) {
    ({ marketplace, id: listingId, canonicalUrl: listingUrl } = r);
    break;
  }
  console.log(`  ${r.message}`);
  if (r.reason === 'no-id' && r.marketplace) {
    const m = marketplaces.find((x) => x.id === r.marketplace)!;
    if (await confirm({ message: `Type the ${m.data.listing_id.label} yourself instead?`, default: true })) {
      const id = await input({
        message: `${m.data.listing_id.label}:`,
        validate: (v) => isValidListingId(normaliseListingId(v.trim(), m), m) || `Doesn't look like a ${m.data.listing_id.label}`,
      });
      marketplace = m.id;
      listingId = normaliseListingId(id.trim(), m);
      listingUrl = new URL(url).href;
      break;
    }
  }
}
const mp = marketplaces.find((m) => m.id === marketplace)!;
const existing = listings.find((l) => l.id.toLowerCase() === `${marketplace}/${listingId}`.toLowerCase());
console.log(`\n  ${mp.data.name}, ${mp.data.listing_id.label} ${listingId}`);

const answers: Partial<ScaffoldInput> = { today, suffix: randomSuffix(), marketplace, listingId, listingUrl };
let details: ListingDetails = {};

if (existing) {
  const prod = products.find((p) => p.id === existing.data.product);
  console.log(`  Already recorded: product "${prod?.data.name ?? existing.data.product}". Your report will be added to it.\n`);
  answers.existingListing = true;
  answers.listingId = existing.id.split('/')[1]!;
  answers.product = { slug: existing.data.product };
} else {
  console.log('  New listing.');
  let seller: SellerDetails | undefined;
  if (await confirm({ message: `Look up the listing on ${mp.data.name} to fill in the details?`, default: true })) {
    process.stdout.write('  Fetching… ');
    const r = await lookUpListing(listingUrl, marketplace, listingId, { caller: 'cli', credentials: credentialsFromEnv(process.env) });
    if (r.ok) {
      details = r.details;
      seller = r.seller;
      console.log('found:\n');
      const show = (label: string, v: string | number | undefined) => v !== undefined && v !== '' && console.log(`    ${label.padEnd(14)}${v}`);
      show('Title', details.title);
      show('Brand', details.brand);
      show('Model number', details.modelNumber);
      show('Manufacturer', details.manufacturer);
      show('EAN', details.ean);
      show('Price', details.priceGbp !== undefined ? `£${details.priceGbp.toFixed(2)}` : undefined);
      show('Sold by', details.soldBy === 'marketplace' ? mp.data.name : details.sellerName && `${details.sellerName}${details.sellerId ? ` (${details.sellerId})` : ''}`);
      show('Dispatched by', details.fulfilledBy === 'marketplace' ? mp.data.name : details.fulfilledBy === 'seller' ? 'the seller' : undefined);
      show('Business', seller?.businessName);
      show('Address', seller?.businessAddress);
      show('VAT number', seller?.vatNumber);
      show('WEEE number', seller?.weeeNumber);
      console.log('');
    } else {
      console.log(`no luck: ${r.message}.\n  You'll need to copy the details from the page yourself.\n`);
    }
  } else console.log('');

  // With details from the page, one confirmation replaces the listing and seller questions.
  const haveAll = !!details.title && !!details.soldBy && (details.soldBy === 'marketplace' || !!details.sellerName);
  const accepted = haveAll && (await confirm({ message: 'Use these details?', default: true }));

  const title = accepted ? details.title! : await input({ message: 'Listing title, exactly as shown:', required: true, default: details.title });
  const soldBy = accepted
    ? details.soldBy!
    : await select({
        message: 'Who is it sold by?',
        default: details.soldBy,
        choices: [
          { name: 'A third-party seller ("Sold by …")', value: 'third-party' as const },
          { name: `${mp.data.name} itself`, value: 'marketplace' as const },
        ],
      });
  const fulfilledBy =
    accepted && details.fulfilledBy
      ? details.fulfilledBy
      : await select({
          message: 'Who stored and shipped it? ("Dispatches from" on the listing)',
          default: details.fulfilledBy,
          choices: [
            { name: `${mp.data.name} (e.g. "Fulfilled by Amazon")`, value: 'marketplace' as const },
            { name: 'The seller', value: 'seller' as const },
            { name: "Don't know", value: 'unknown' as const },
          ],
        });
  answers.newListing = { title, soldBy, fulfilledBy };

  // Seller
  if (soldBy === 'third-party') {
    const onMp = sellers.filter((s) => s.id.startsWith(`${marketplace}/`));
    const known = onMp.find(
      (s) =>
        (details.sellerId && s.data.marketplace_seller_id?.toUpperCase() === details.sellerId) ||
        (details.sellerName && s.data.name.toLowerCase() === details.sellerName.toLowerCase()),
    );
    const sellerNotes = seller && [seller.businessType, seller.vatNumber && `VAT number ${seller.vatNumber}`, seller.tradeRegisterNumber && `trade register number ${seller.tradeRegisterNumber}`, seller.weeeNumber && `WEEE producer registration ${seller.weeeNumber}`]
      .filter(Boolean)
      .join('; ');
    const create = (name: string, sellerId: string, businessName: string, businessAddress: string) => {
      const native = (sellerId.trim() || slugify(name) || 'seller').replace(/[^A-Za-z0-9._-]/g, '-');
      const id = `${marketplace}/${native}`;
      answers.seller = sellers.some((s) => s.id === id)
        ? { id }
        : {
            id,
            create: {
              name,
              ...(sellerId.trim() && { marketplaceSellerId: sellerId.trim() }),
              ...(businessName.trim() && { businessName: businessName.trim() }),
              ...(businessAddress.trim() && { businessAddress: businessAddress.trim() }),
              ...(sellerNotes && { notes: `From the seller profile on ${today}: ${sellerNotes}.` }),
            },
          };
    };
    if (accepted && known) {
      console.log(`  Seller already recorded: ${known.data.name}`);
      answers.seller = { id: known.id };
    } else if (accepted) {
      create(details.sellerName!, details.sellerId ?? '', seller?.businessName ?? '', seller?.businessAddress ?? '');
    } else {
      const choice = await select({
        message: 'Seller:',
        default: known?.id ?? '__new',
        choices: [
          { name: 'A new seller', value: '__new' },
          ...onMp.map((s) => ({ name: s.data.name, value: s.id })),
          { name: 'Skip for now', value: '__skip' },
        ],
      });
      if (choice === '__new') {
        const name = await input({ message: 'Seller name, as shown after "Sold by":', required: true, default: details.sellerName });
        const sellerId = await input({
          message: `${mp.data.name} seller ID, if you can find it (on Amazon: the "seller=" part of the seller's page address). Blank to use the name:`,
          default: details.sellerId,
        });
        const businessName = await input({ message: 'Business name on the seller profile (blank if none):', default: seller?.businessName });
        const businessAddress = await input({ message: 'Business address on the seller profile (blank if none):', default: seller?.businessAddress });
        create(name, sellerId, businessName, businessAddress);
      } else if (choice !== '__skip') answers.seller = { id: choice };
    }
  }

  // Product: offer a match only when one looks likely.
  const codesFromPage = [...new Set([details.modelNumber, ...guessModelCodes(title)].filter((c): c is string => !!c))];
  const brandsFromPage = details.brand ? [details.brand] : [];
  const words = new Set([...title.toLowerCase().split(/\W+/).filter((w) => w.length > 2), ...codesFromPage.map((c) => c.toLowerCase())]);
  const score = (p: (typeof products)[number]) =>
    [...p.data.identifiers.model_codes, ...p.data.identifiers.brands, ...p.data.name.split(/\W+/)].filter((w) => words.has(w.toLowerCase())).length;
  const likely = products.filter((p) => !p.data.merged_into && score(p) >= 2).sort((a, b) => score(b) - score(a));
  const prodChoice = likely.length
    ? await select({
        message: 'Is this the same physical product as one already recorded?',
        choices: [{ name: 'No, a new product', value: '__new' }, ...likely.slice(0, 10).map((p) => ({ name: `${p.data.name} (possible match)`, value: p.id }))],
      })
    : '__new';
  if (prodChoice === '__new') {
    const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
    const short = shortTitle(title);
    console.log('\nThe product (press Enter to accept each suggestion)\n');
    const name = await input({ message: 'Short, neutral product name:', required: true, default: short });
    const guessedCategory = guessCategory(title) as (typeof CATEGORIES)[number] | undefined;
    const category = await select({ message: 'Category:', choices: CATEGORIES.map((c) => ({ value: c })), default: guessedCategory });
    const summary = await input({
      message: 'One plain sentence describing it:',
      required: true,
      default: `${short}, sold on ${mp.data.name}${details.brand ? ` under the ${details.brand} brand` : ''}.`,
    });
    const modelCodes = list(
      await input({ message: 'Model codes on the product, box or listing, comma-separated (blank if none):', default: codesFromPage.join(', ') || undefined }),
    );
    const brands = list(await input({ message: 'Brand names it is sold under, comma-separated (blank if none):', default: brandsFromPage.join(', ') || undefined }));
    const slug = productSlug({ brands, modelCodes, title }, (s) => products.some((p) => p.id === s), answers.suffix!);
    answers.product = { slug, create: { name, category, summary, modelCodes, brands, ...(details.ean && { eans: [details.ean] }) } };
  } else answers.product = { slug: prodChoice };
}

// 2. Purchase and findings ------------------------------------------------------------------------
console.log('\nYour purchase\n');
const purchased = await input({ message: 'Order date (YYYY-MM-DD, blank if unsure):', validate: isDate });
const price = await number({ message: 'Price paid in £ (blank if unsure):', required: false, min: 0, step: 'any', default: details.priceGbp });
const markings = await checkbox({ message: 'Markings on the product or its label:', choices: MARKINGS.map((m) => ({ value: m })) });
const noProblems = await select({
  message: 'What did you find?',
  choices: [
    { name: 'At least one problem', value: false },
    { name: `No problems: I made at least ${MIN_PASSED_CHECKS} checks and everything was fine (listed as "checked: no problems found", not as safe)`, value: true },
  ],
});
const found = await checkbox({
  message: noProblems ? `Which checks did you make? (at least ${MIN_PASSED_CHECKS})` : "What's wrong? (space to select, enter when done)",
  choices: noProblems
    ? hazards.filter((h) => h.data.check).map((h) => ({ name: `${h.data.check!.title} — ${h.data.check!.how}`, value: h.id }))
    : hazards.map((h) => ({ name: `${h.data.title} — ${h.data.summary}`, value: h.id })),
  required: true,
  validate: (c) => !noProblems || c.length >= MIN_PASSED_CHECKS || `Choose at least ${MIN_PASSED_CHECKS}.`,
  pageSize: 15,
});
const hazardTitle = (id: string) => {
  const h = hazards.find((x) => x.id === id);
  return (noProblems ? h?.data.check?.title : h?.data.title) ?? h?.data.title ?? id;
};

console.log(
  noProblems
    ? '\nFor each check, say what you looked at and what you saw (e.g. "Moulded plug marked BS 1363/A; pins sleeved."). Each needs a photo.\n'
    : '\nFor each problem, say what you saw or measured, in plain facts (e.g. "The earth pin is plastic. Nothing is connected to it.").\n',
);
const findings: ScaffoldInput['report']['findings'] = [];
const passed: NonNullable<ScaffoldInput['report']['passed']> = [];
for (const h of found) {
  const description = await input({ message: `${hazardTitle(h)}:${blankToTodo}` });
  (noProblems ? passed : findings).push({ hazard: h, description, photos: [] });
}
const checks = [...findings, ...passed];

// 3. Photos ---------------------------------------------------------------------------------------
const picked = await askForPhotos(checks.map((f) => ({ hazard: f.hazard, title: hazardTitle(f.hazard) })));
const photos: ScaffoldPhoto[] = picked.map(({ file, caption, kind }) => ({ file, caption, kind }));
for (const p of picked) for (const f of checks) if (p.shows.includes(f.hazard)) f.photos!.push(p.file);

// A new product's main photo: shown at the top of its page and in lists. Same default as the site.
const newProduct = answers.product?.create;
if (newProduct && picked.length > 1) {
  newProduct.heroPhoto = await select({
    message: "This is a new product. Which photo should be its main one? (ideally the whole product, clearly lit)",
    choices: picked.map((p) => ({ name: `${p.file}  ${p.caption}`, value: p.file })),
    default: (picked.find((p) => p.kind === 'product') ?? picked[0])!.file,
  });
}

// A YouTube video (optional): linked from the report, not hosted here.
let video: ScaffoldInput['report']['video'];
if (await confirm({ message: 'Did you film a test or the product and put it on YouTube (it can be unlisted)?', default: false })) {
  const url = await input({
    message: 'YouTube link:',
    validate: (v) => youTubeId(v.trim()) !== undefined || 'Paste a link to one YouTube video, e.g. https://youtu.be/…',
  });
  const caption = await input({ message: 'What does the video show?', required: true });
  video = { url: url.trim(), caption: caption.trim() };
}

// 4. Who you told ---------------------------------------------------------------------------------
const actions: ScaffoldAction[] = [];
const defaultOrg: Partial<Record<(typeof ACTION_TARGETS)[number], string>> = {
  marketplace: `${mp.data.name} customer service`,
  'trading-standards': 'Citizens Advice consumer helpline',
};
let another = !noProblems && (await confirm({ message: 'Have you reported it to anyone yet (the marketplace, seller, Trading Standards…)?', default: false }));
while (another) {
  const to = await select({ message: 'Who did you tell?', choices: ACTION_TARGETS.map((t) => ({ value: t })) });
  const organisation = await input({ message: 'Organisation (who exactly):', required: true, default: defaultOrg[to] });
  const date = await input({ message: 'When (YYYY-MM-DD):', default: today, validate: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) || 'Use YYYY-MM-DD' });
  const outcome = await select({ message: 'What happened?', choices: ACTION_OUTCOMES.map((o) => ({ value: o })) });
  const quote = await input({ message: 'Their reply, word for word (blank if none):' });
  actions.push({ date, to, organisation, outcome, ...(quote.trim() && { quote: quote.trim() }) });
  another = await confirm({ message: 'Anyone else?', default: false });
}

// 5. Account and credit ---------------------------------------------------------------------------
const account = await input({ message: `In a few sentences: what you bought, what you found, what happened next${blankToTodo}:` });
const submittedBy = await input({ message: 'Credit you as (a name or handle, or "anonymous"):', default: 'anonymous' });

answers.report = {
  ...(purchased && { purchased }),
  ...(price !== undefined && { priceGbp: price }),
  markings,
  findings,
  passed,
  photos,
  ...(video && { video }),
  actions,
  account,
  submittedBy,
};

// 6. Write ----------------------------------------------------------------------------------------
const { files, reportDir, reportId } = scaffold(answers as ScaffoldInput);
for (const f of files) {
  const target = path.join(dataDir, f.path);
  if (fs.existsSync(target)) {
    console.error(`\n${path.relative(process.cwd(), target)} already exists; not overwriting. Nothing was written.`);
    process.exit(1);
  }
}
console.log('');
for (const f of files) {
  const target = path.join(dataDir, f.path);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, f.content);
  console.log(`  + ${path.relative(process.cwd(), target)}`);
}
await importPhotos(picked, path.join(dataDir, reportDir, 'photos'), (n) =>
  confirm({ message: `Delete the ${n} original(s) from inbox/? (They may contain your location.)`, default: true }),
);
fs.mkdirSync(path.join(dataDir, reportDir, 'photos'), { recursive: true });

// 7. Check ----------------------------------------------------------------------------------------
const rel = path.relative(process.cwd(), path.join(dataDir, reportDir));
const result = await validateData(dataDir, { checkPhotos: true });
const ours = result.issues.filter((i) => i.file.includes(reportDir) || files.some((f) => i.file.endsWith(f.path)));
const problems = ours.filter((i) => i.level !== 'notice');
if (problems.length) {
  console.log('\nThe checker found:');
  for (const i of problems) console.log(`  ${i.level === 'error' ? '✖' : '▲'} ${i.file}: ${i.message}`);
} else console.log('\n✔ Your report passes the checks.');

const todos: string[] = [];
const inReport = `in ${rel}/report.md`;
if (!photos.length) todos.push(`Add your photos: put them in inbox/ and run npm run add:photos -- ${reportId}`);
if (findings.some((f) => !f.description?.trim())) todos.push(`Describe each problem (the TODO lines under findings) ${inReport}`);
if (passed.some((f) => !f.description.trim())) todos.push(`Describe each check (the TODO lines under passed) ${inReport}`);
if (!account.trim()) todos.push(`Write your account (the TODO at the bottom) ${inReport}`);
if (!actions.length && !noProblems) todos.push(`When you report it to someone, add it under actions: ${inReport}`);
todos.push('npm run validate', 'npm run dev, and check the page at http://localhost:4321/', 'Open a pull request');
console.log(`\nNext:\n${todos.map((t, n) => `  ${n + 1}. ${t}`).join('\n')}\n`);
