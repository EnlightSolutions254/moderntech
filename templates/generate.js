#!/usr/bin/env node
'use strict';
/**
 * Usage:
 *   node generate.js category data/laptop-batteries.category.json  -> out/shop/laptop-batteries/index.html
 *   node generate.js pdp      data/hp-elitebook-840-g3-g4.pdp.json -> out/<product.url>/index.html
 *   node generate.js all                                            -> generate every *.category.json and *.pdp.json in data/
 *
 * Data files are merged on top of data/shared.json (store info + full nav
 * lists), so each per-page file only needs to describe what's different.
 */

const fs = require('fs');
const path = require('path');
const { render } = require('./lib/engine.js');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const OUT_DIR = path.join(ROOT, 'out');
// One level up from templates/ is the repo root that GitHub Pages actually
// serves (index.html, css/, js/, shop/, brand/ at the top level).
const SITE_ROOT = path.resolve(ROOT, '..');

function loadJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function deepMerge(base, override) {
  if (Array.isArray(override)) return override;
  if (typeof override !== 'object' || override === null) return override;
  const out = Object.assign({}, base);
  for (const key of Object.keys(override)) {
    if (
      typeof base[key] === 'object' && base[key] !== null && !Array.isArray(base[key]) &&
      typeof override[key] === 'object' && override[key] !== null && !Array.isArray(override[key])
    ) {
      out[key] = deepMerge(base[key], override[key]);
    } else {
      out[key] = override[key];
    }
  }
  return out;
}

function buildNav(shared, activePartSlug, activeBrandSlug) {
  const nav_parts = shared.parts.map(p => ({ slug: p.slug, name: p.name, url: p.url, icon: p.icon, active: p.slug === activePartSlug }));
  const nav_brands = shared.brands.map(b => ({ slug: b.slug, name: b.name, url: b.url, active: b.slug === activeBrandSlug }));
  return { nav_parts, nav_brands, brands: shared.brands.map(b => ({ slug: b.slug, name: b.name })) };
}

// ---------------------------------------------------------------------------
// Deploy: copy everything generated into templates/out/ up into the repo
// root, which is what GitHub Pages actually serves. `node generate.js all`
// only ever writes to templates/out/ (a git-ignored scratch folder) — it
// never touches the real index.html / css / js / shop / brand at the repo
// root, so a plain "generate + push" silently leaves the live site stale.
// `node generate.js deploy` (or `publish`, which runs generate + deploy in
// one shot) closes that gap.
// ---------------------------------------------------------------------------

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

// ---------------------------------------------------------------------------
// Sitemap + robots.txt, built from the pages that were actually generated, so
// the list can never drift out of date. Orphan product pages (not linked from
// any category page) are left out and reported.
// ---------------------------------------------------------------------------
// lastmod per URL = the date its data file was last edited, so Google can
// tell which pages really changed (instead of every page getting today's date).
function sitemapLastmods() {
  const simple = {
    'home.json': '/', 'about.json': '/about.html', 'faq.json': '/faq.html',
    'technicians.json': '/technicians.html', 'contact.json': '/contact.html',
    'repair-help.json': '/repair-help/', 'laptop-repair.json': '/laptop-repair/',
    'privacy.json': '/privacy.html', 'terms.json': '/terms.html',
  };
  const map = {};
  const set = (url, d) => { if (url && (!map[url] || d > map[url])) map[url] = d; };
  for (const f of fs.readdirSync(DATA_DIR)) {
    if (!f.endsWith('.json')) continue;
    const full = path.join(DATA_DIR, f);
    const d = fs.statSync(full).mtime.toISOString().slice(0, 10);
    if (simple[f]) { set(simple[f], d); continue; }
    let j; try { j = loadJson(full); } catch (e) { continue; }
    if (f.endsWith('.pdp.json') && j.product) {
      set(j.product.url, d);
      if (j.product.brand_slug) set('/brand/' + j.product.brand_slug + '/', d);
    }
    if (f.endsWith('.category.json') && j.category) set(j.category.url, d);
  }
  return map;
}

function generateSitemap() {
  const shared = loadJson(path.join(DATA_DIR, 'shared.json'));
  const base = 'https://' + shared.store.domain;
  const reachable = reachableProductUrls();
  const today = new Date().toISOString().slice(0, 10);
  const lastmod = sitemapLastmods();
  const esc = u => u.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const urls = [], orphans = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!/\.html$/i.test(e.name)) continue;
      let url = '/' + path.relative(OUT_DIR, full).split(path.sep).join('/');
      url = url.replace(/index\.html$/, '');
      const isProduct = /^\/shop\/[^/]+\/[^/]+\/$/.test(url);
      if (isProduct && reachable.size && !reachable.has(url)) { orphans.push(url); continue; }
      urls.push(url);
    }
  })(OUT_DIR);
  urls.sort((a, b) => (a === '/' ? -1 : b === '/' ? 1 : a.localeCompare(b)));
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map(u => `  <url><loc>${esc(base + u)}</loc><lastmod>${lastmod[u] || today}</lastmod></url>`).join('\n') + '\n</urlset>\n';
  fs.writeFileSync(path.join(OUT_DIR, 'sitemap.xml'), xml, 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`, 'utf8');
  console.log(`sitemap  -> sitemap.xml (${urls.length} URLs) + robots.txt`);
  if (orphans.length) {
    console.log(`WARNING  -> ${orphans.length} product page(s) are not listed on any category page, so they are NOT in the sitemap or search:`);
    orphans.forEach(u => console.log('             ' + u));
    console.log('           Add them to a *.category.json, or delete their *.pdp.json.');
  }
}

function deploy() {
  if (!fs.existsSync(OUT_DIR)) {
    console.log('deploy   -> SKIPPED (templates/out/ is empty — run `node generate.js all` first)');
    return;
  }
  let fileCount = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else fileCount++;
    }
  };
  walk(OUT_DIR);

  copyRecursive(OUT_DIR, SITE_ROOT);
  console.log(`deploy   -> copied ${fileCount} files from templates/out/ to ${SITE_ROOT}`);
  // Old hand-made pages in the site root are never rebuilt, so they keep old text and prices.
  const stale = fs.readdirSync(SITE_ROOT).filter(f => /\.html$/i.test(f) && !fs.existsSync(path.join(OUT_DIR, f)));
  if (stale.length) {
    console.log('WARNING  -> these root pages are NOT produced by the generator and may be out of date:');
    stale.forEach(f => console.log('             ' + f));
  }
  console.log('           review with `git status`, then git add / commit / push as usual.');
}

function writeOut(relUrl, html) {
  // Render the copyright year at build time so it shows even without JavaScript
  html = html.replace('<span id="footer-year"></span>', `<span id="footer-year">${new Date().getFullYear()}</span>`);
  // Directory-style URL, e.g. "/shop/laptop-batteries/" -> out/shop/laptop-batteries/index.html
  // Literal file URL, e.g. "/about.html" -> out/about.html (no wrapping folder)
  if (relUrl.endsWith('.html')) {
    const clean = relUrl.replace(/^\//, '');
    const file = path.join(OUT_DIR, clean);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html, 'utf8');
    return file;
  }
  const clean = relUrl.replace(/^\//, '').replace(/\/$/, '');
  const dir = path.join(OUT_DIR, clean);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'index.html');
  fs.writeFileSync(file, html, 'utf8');
  return file;
}

// ---------------------------------------------------------------------------
// Helpers for the product and category pages
// ---------------------------------------------------------------------------

// Reads a template and pulls in shared pieces: {{> shop-header}} loads
// partials/shop-header.html.
function loadTemplate(name) {
  return fs.readFileSync(path.join(ROOT, name), 'utf8')
    .replace(/\{\{> ([\w-]+)\}\}/g, (_, p) => fs.readFileSync(path.join(ROOT, 'partials', p + '.html'), 'utf8'));
}

const priceNumber = p => Number(String(p || '').replace(/[^\d.]/g, '')) || 0;

// "HP EliteBook 840 G7 – Core i7, 16GB" -> title "HP EliteBook 840 G7", spec "Core i7, 16GB"
function splitName(name) {
  const i = String(name || '').indexOf(' – ');
  return i > 0 ? { title: name.slice(0, i), spec: name.slice(i + 3) } : { title: name || '', spec: '' };
}

// Adds the display fields the card markup needs to a product card.
function toCard(p) {
  const { title, spec } = splitName(p.name);
  const tags = [].concat(p.tags || []).join(', ') + (p.tag_overflow ? ', ' + p.tag_overflow : '');
  return {
    ...p, title,
    spec: spec || tags,
    flag: p.badge_label === 'In Stock' ? '' : p.badge_label,
    button: p.stock === 'out_of_stock' ? 'Ask' : 'Order',
    price_num: priceNumber(p.price),
  };
}

let brandNamesCache = null;
function brandNames() {
  if (brandNamesCache) return brandNamesCache;
  const names = {};
  loadAllPdpPages().forEach(p => { if (p.product && p.product.brand_slug) names[p.product.brand_slug] = p.product.brand_name; });
  loadJson(path.join(DATA_DIR, 'shared.json')).brands.forEach(b => { names[b.slug] = b.name; });
  names.universal = 'Other';
  names.generic = 'Other';
  return (brandNamesCache = names);
}

// Brands that really have products in this category, biggest first.
function brandFilter(products) {
  const names = brandNames(), counts = {};
  products.forEach(p => { if (p.brand_slug) counts[p.brand_slug] = (counts[p.brand_slug] || 0) + 1; });
  const list = Object.keys(counts).map(slug => ({ slug, name: names[slug] || slug, count: counts[slug] }));
  list.sort((a, b) => (a.name === 'Other') - (b.name === 'Other') || b.count - a.count || a.name.localeCompare(b.name));
  return list.length > 1 ? list : [];
}

// Main and alt photo are often the same file: show it once. Alt photos that
// are not in the assets folder yet are left out.
function distinctImages(images) {
  const seen = [];
  return (images || []).filter(img => img && img.src).filter((img, i) => {
    const file = path.join(SITE_ROOT, img.src);
    if (!fs.existsSync(file)) return i === 0;
    const data = fs.readFileSync(file);
    if (seen.some(s => s.equals(data))) return false;
    seen.push(data);
    return true;
  });
}

// Four listed products from the same category, closest in price. Another brand
// counts as a quarter of the price further away, so the same brand comes first.
const SIMILAR_LABELS = { laptops: 'laptops', monitors: 'monitors and desktops', 'phones-tablets': 'phones and tablets' };
function similarProducts(page) {
  const file = path.join(DATA_DIR, page.category.slug + '.category.json');
  if (!SIMILAR_LABELS[page.category.slug] || !fs.existsSync(file)) return [];
  const price = priceNumber(page.product.price);
  const distance = p => Math.abs(priceNumber(p.price) - price) + (p.brand_slug === page.product.brand_slug ? 0 : price / 4);
  return (loadJson(file).products || [])
    .filter(p => p.url !== page.product.url && p.stock === 'in_stock')
    .sort((a, b) => distance(a) - distance(b))
    .slice(0, 4).map(toCard);
}

function generateCategory(dataFile) {
  const shared = loadJson(path.join(DATA_DIR, 'shared.json'));
  const page = loadJson(dataFile);
  const tpl = loadTemplate('category.template.html');

  // Pagination: real numbered pages instead of "Load More". PER_PAGE products
  // show per page; page_num/extra are computed here (not stored in the data
  // file) so a category's product list is the only thing authors maintain.
  // extra stays true for every product past page 1 -- it still drives the
  // template's `hidden` attribute, same as the old Load More markup did.
  const PER_PAGE = 24;
  const products = page.products || [];
  // Always show the real number of listed products, never a hand-typed count.
  page.category.result_count = products.length;
  products.forEach((p, i) => {
    p.page_num = Math.floor(i / PER_PAGE) + 1;
    p.extra = p.page_num > 1;
  });
  const totalPages = Math.max(1, Math.ceil(products.length / PER_PAGE));
  page.pagination = {
    per_page: PER_PAGE,
    total_pages: totalPages,
    has_multiple: totalPages > 1,
    pages: Array.from({ length: totalPages }, (_, i) => ({ num: i + 1, active: i === 0 }))
  };

  page.products = products.map(toCard);
  page.brand_filter = brandFilter(products);
  page.has_unavailable = products.some(p => p.stock !== 'in_stock');

  const nav = buildNav(shared, page.category.slug, null);
  const context = deepMerge({ store: shared.store }, {
    store: shared.store,
    ...nav,
    ...page,
  });

  const html = render(tpl, context);
  const outFile = writeOut(page.category.url, html);
  console.log('category ->', outFile);
}

function generatePdp(dataFile) {
  const shared = loadJson(path.join(DATA_DIR, 'shared.json'));
  const page = loadJson(dataFile);
  const tpl = loadTemplate('pdp.template.html');

  // Related products: auto-fill with other products from the same brand +
  // category (e.g. other HP keyboards) so every PDP gets a populated
  // "Customers Who Bought This Also Needed" carousel with no manual curation
  // needed. A PDP that already has a manually curated `related` list (e.g. a
  // specific backlit/non-backlit pairing) keeps it as-is -- this only fills
  // in when the field is missing or empty.
  if (!page.product.related || page.product.related.length === 0) {
    const brandSlug = page.product.brand_slug;
    const catSlug = page.category.slug;
    const selfUrl = page.product.url;
    const MAX_RELATED = 6;
    page.product.related = loadAllPdpPages()
      .filter(p => p.product && p.product.brand_slug === brandSlug
        && p.category && p.category.slug === catSlug
        && p.product.url !== selfUrl)
      .map(mapPdpToProductCard)
      .slice(0, MAX_RELATED);
  }

  const product = page.product;
  Object.assign(product, splitName(product.name));
  product.status = (product.badges || []).map(b => b.label).join(', ');
  product.images = distinctImages(product.images);
  product.many_images = product.images.length > 1;
  product.fits = [].concat(product.compatible_models || []).filter(m => !/no compatibility check/i.test(m));
  product.related = product.related.map(toCard);
  product.similar = similarProducts(page);
  product.similar_label = SIMILAR_LABELS[page.category.slug];

  const nav = buildNav(shared, page.category.slug, page.product.brand_slug);
  const context = deepMerge({ store: shared.store }, {
    store: shared.store,
    ...nav,
    ...page,
  });

  const html = render(tpl, context);
  const outFile = writeOut(page.product.url, html);
  console.log('pdp      ->', outFile);
}

// ---------------------------------------------------------------------------
// Brand pages: auto-derived from the existing *.pdp.json files, no separate
// data files to author/maintain. Groups every product belonging to a brand
// into sections by part-type category, per
// laptop-parts-kenya-blueprint.md ("Brand pages -> all PDPs under that
// brand, grouped by part type").
// ---------------------------------------------------------------------------

function loadAllPdpPages() {
  return fs.readdirSync(DATA_DIR)
    .filter(f => f.endsWith('.pdp.json'))
    .map(f => loadJson(path.join(DATA_DIR, f)))
    // "hidden": true keeps a product off brand pages, search and related
    // links until it is ready (e.g. photos still missing).
    .filter(p => !p.hidden);
}

function stockInfoFromBadges(badges) {
  const stockBadge = (badges || []).find(b => /badge--(in-stock|low-stock|out-of-stock)/.test(b.class));
  if (!stockBadge) return { stock: 'in_stock', badge_class: 'badge--in-stock', badge_label: 'In Stock' };
  let stock = 'in_stock';
  if (stockBadge.class.includes('low-stock')) stock = 'low_stock';
  else if (stockBadge.class.includes('out-of-stock')) stock = 'out_of_stock';
  return { stock, badge_class: stockBadge.class, badge_label: stockBadge.label };
}

function mapPdpToProductCard(page) {
  const product = page.product;
  const { stock, badge_class, badge_label } = stockInfoFromBadges(product.badges);
  const cover = (product.images && product.images[0]) || {};
  const cta_class = stock === 'out_of_stock' ? 'btn--secondary' : 'btn--whatsapp';
  const cta_label = stock === 'out_of_stock' ? 'Ask About Restock' : 'Order on WhatsApp';
  return {
    name: product.name,
    url: product.url,
    image: cover.src || '',
    alt: cover.alt || product.name,
    badge_class,
    badge_label,
    stock,
    tags: (product.compatible_models || []).slice(0, 2),
    price: product.price,
    cta_class,
    cta_label,
    whatsapp_text: product.order_whatsapp_text,
  };
}

function buildBrandSections(shared, brandSlug) {
  const pages = loadAllPdpPages().filter(p => p.product && p.product.brand_slug === brandSlug);
  const byCategory = new Map(); // slug -> { slug, name, category_url, products: [] }

  for (const page of pages) {
    const catSlug = page.category.slug;
    if (!byCategory.has(catSlug)) {
      byCategory.set(catSlug, {
        slug: catSlug,
        name: page.category.name,
        category_url: page.category.url,
        products: [],
      });
    }
    byCategory.get(catSlug).products.push(mapPdpToProductCard(page));
  }

  // Order sections to match the canonical nav order in shared.json, not
  // file-scan order, so every brand page reads in the same category sequence.
  const ordered = [];
  for (const part of shared.parts) {
    if (byCategory.has(part.slug)) ordered.push(byCategory.get(part.slug));
  }
  return ordered;
}

function generateBrand(brandSlug) {
  const shared = loadJson(path.join(DATA_DIR, 'shared.json'));
  const brandInfo = shared.brands.find(b => b.slug === brandSlug);
  if (!brandInfo) {
    console.log('brand    -> SKIPPED (unknown brand slug in shared.json):', brandSlug);
    return;
  }

  const sections = buildBrandSections(shared, brandSlug);
  if (sections.length === 0) {
    console.log('brand    -> SKIPPED (no products found for brand):', brandSlug);
    return;
  }

  const resultCount = sections.reduce((sum, s) => sum + s.products.length, 0);
  // Show the first few of each category; the link opens the category page
  // already filtered to this brand.
  const PER_SECTION = 8;
  sections.forEach(s => {
    s.all_url = s.category_url + '?brand=' + brandSlug;
    s.all_label = s.products.length > PER_SECTION ? `All ${s.products.length} ${brandInfo.name} products` : 'See in shop';
    s.products = s.products.slice(0, PER_SECTION).map(toCard);
  });
  const tpl = loadTemplate('brand.template.html');
  const nav = buildNav(shared, null, brandSlug);

  const context = {
    store: shared.store,
    ...nav,
    meta: {
      title: `${brandInfo.name} Laptop Parts in Kenya | ${shared.store.name}`,
      description: `Replacement ${brandInfo.name} laptop parts — batteries, chargers, screens, keyboards, hinges, fans and casings. In-stock pricing in KES, order on WhatsApp.`,
    },
    og: {
      title: `${brandInfo.name} Laptop Parts | ${shared.store.name}`,
      description: `${brandInfo.name} laptop parts, in-stock pricing, order on WhatsApp.`,
    },
    brand: {
      slug: brandInfo.slug,
      name: brandInfo.name,
      url: brandInfo.url,
      description: `${resultCount} ${brandInfo.name} products, grouped by category, with prices and compatible models.`,
      result_count: resultCount,
      section_count: sections.length,
      sections,
    },
    technician_cta: {
      heading: 'Trade prices',
      body: 'Volume pricing, priority stock holds and credit terms for repair shops and businesses.',
      cta_label: 'Ask for trade prices',
      whatsapp_text: `Hi%2C%20I%27m%20a%20technician%20interested%20in%20bulk%20pricing%20on%20${encodeURIComponent(brandInfo.name)}%20parts.`,
    },
    faq_heading: `${brandInfo.name} questions`,
    faqs: [
      { question: `How do I know this part fits my ${brandInfo.name} laptop?`, answer: "Each listing shows exact compatible models. If you're unsure of your laptop's exact model, send us a photo of the sticker under your laptop on WhatsApp and we'll confirm." },
      { question: 'Are these genuine or compatible parts?', answer: "Each product page states whether a part is a genuine original or a quality compatible replacement, so you always know what you are buying." },
    ],
    sticky_whatsapp: {
      text: `Hi%2C%20I%27d%20like%20to%20order%20a%20${encodeURIComponent(brandInfo.name)}%20laptop%20part.`,
    },
  };

  const html = render(tpl, context);
  const outFile = writeOut(brandInfo.url, html);
  console.log('brand    ->', outFile, `(${resultCount} products, ${sections.length} categories)`);
}

function generateAllBrands() {
  const shared = loadJson(path.join(DATA_DIR, 'shared.json'));
  for (const brand of shared.brands) {
    generateBrand(brand.slug);
  }
}

// Homepage products are picked in data/home.json, but prices and counts come from
// the category files, so they always match the shop. A pick that is no longer
// listed in its category is left out.
function fillHome(home) {
  const listed = new Map(), counts = {};
  fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.category.json')).forEach(f => {
    const products = loadJson(path.join(DATA_DIR, f)).products || [];
    counts[f.replace('.category.json', '')] = products.length;
    products.forEach(p => listed.set(p.url, p));
  });
  const fill = p => {
    const card = listed.get(p.url);
    if (!card) { console.warn('home     !! not listed any more, left out: ' + p.url); return null; }
    const text = `Hi, I'd like to order: ${p.name}, ${p.spec} (KES ${card.price}).`;
    return { ...p, price: card.price, alt: p.name.replace(/"/g, '&quot;'), whatsapp_text: encodeURIComponent(text).replace(/'/g, '%27') };
  };
  return {
    ...home,
    hero: fill(home.hero) || {},
    sections: home.sections.map(s => ({
      ...s,
      all_url: '/shop/' + s.category + '/',
      all_label: s.all_label.replace('{count}', counts[s.category] || ''),
      products: s.products.map(fill).filter(Boolean),
    })),
    categories: home.categories.map(c => ({
      ...c,
      url: '/shop/' + c.slug + '/',
      note: counts[c.slug] > 4 ? counts[c.slug] + ' products' : 'View range',
    })),
  };
}

function generateHome(dataFile) {
  const shared = loadJson(path.join(DATA_DIR, 'shared.json'));
  const page = loadJson(dataFile);
  page.home = fillHome(page.home);
  const tpl = fs.readFileSync(path.join(ROOT, 'home.template.html'), 'utf8');

  // No part/brand is "active" in nav on the homepage.
  const nav = buildNav(shared, null, null);
  const context = deepMerge({ store: shared.store }, {
    store: shared.store,
    ...nav,
    ...page,
  });

  const html = render(tpl, context);
  const outFile = writeOut('/', html);
  console.log('home     ->', outFile);
}

// ---------------------------------------------------------------------------
// Simple company pages: About, FAQ, Technicians, Contact, Repair Help, Laptop Repair.
// None of these are data-driven across many instances the way categories/
// PDPs/brands are -- each is a single page -- but they reuse the exact same
// shared.json + template-engine pipeline so header/nav/footer stay in sync
// with the rest of the site automatically.
// ---------------------------------------------------------------------------

function renderSimplePage({ dataFile, templateName, outUrl, label }) {
  const shared = loadJson(path.join(DATA_DIR, 'shared.json'));
  const page = loadJson(dataFile);
  const tpl = loadTemplate(templateName);

  // None of these pages correspond to a part/brand in the nav.
  const nav = buildNav(shared, null, null);
  const context = deepMerge({ store: shared.store }, {
    store: shared.store,
    ...nav,
    ...page,
  });

  const html = render(tpl, context);
  const outFile = writeOut(outUrl, html);
  console.log(`${label.padEnd(8)} ->`, outFile);
}

function generateAbout(dataFile) {
  renderSimplePage({ dataFile, templateName: 'about.template.html', outUrl: '/about.html', label: 'about' });
}

function generateTechnicians(dataFile) {
  renderSimplePage({ dataFile, templateName: 'technicians.template.html', outUrl: '/technicians.html', label: 'technicians' });
}

function generateContact(dataFile) {
  renderSimplePage({ dataFile, templateName: 'contact.template.html', outUrl: '/contact.html', label: 'contact' });
}

function generateRepairHelp(dataFile) {
  renderSimplePage({ dataFile, templateName: 'repair-help.template.html', outUrl: '/repair-help/', label: 'repair-help' });
}

function generateLaptopRepair(dataFile) {
  renderSimplePage({ dataFile, templateName: 'laptop-repair.template.html', outUrl: '/laptop-repair/', label: 'laptop-repair' });
}

function generateLegal() {
  [['privacy', '/privacy.html'], ['terms', '/terms.html']].forEach(([name, url]) => {
    const f = path.join(DATA_DIR, name + '.json');
    if (fs.existsSync(f)) renderSimplePage({ dataFile: f, templateName: 'legal.template.html', outUrl: url, label: name });
  });
}

function generateFaq(dataFile) {
  const shared = loadJson(path.join(DATA_DIR, 'shared.json'));
  const page = loadJson(dataFile);
  const tpl = loadTemplate('faq.template.html');

  // Flatten the grouped FAQ items into one flat list for the FAQPage
  // structured-data block -- the template only needs `groups` for display,
  // but the JSON-LD schema wants every question/answer pair in one array.
  const faq_schema = (page.groups || []).flatMap(group =>
    (group.items || []).map(item => ({ q: item.q, a: item.a }))
  );

  const nav = buildNav(shared, null, null);
  const context = deepMerge({ store: shared.store }, {
    store: shared.store,
    ...nav,
    ...page,
    faq_schema,
  });

  const html = render(tpl, context);
  const outFile = writeOut('/faq.html', html);
  console.log('faq      ->', outFile);
}

// URLs of every product that is actually listed on a category page. A product
// page that is not in this set is an "orphan": it exists but nothing links to it.
function reachableProductUrls() {
  const set = new Set();
  fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.category.json')).forEach(f => {
    (loadJson(path.join(DATA_DIR, f)).products || []).forEach(p => p.url && set.add(p.url));
  });
  return set;
}

function generateSearchIndex() {
  const shared = loadJson(path.join(DATA_DIR, 'shared.json'));
  const dec = s => String(s || '').replace(/&amp;/g, '&');
  const reachable = reachableProductUrls();
  const items = loadAllPdpPages()
    .filter(p => p.product && p.category)
    .filter(p => !reachable.size || reachable.has(p.product.url))   // never offer orphan pages in search
    .map(p => ({
      n: dec(p.product.name), u: p.product.url, c: dec(p.category.name), cs: p.category.slug,
      b: p.product.brand_slug || '', p: p.product.price || '',
      k: (p.product.compatible_models || []).join(' ')
    }));
  // Also index products that appear on category pages, so search finds them even without a product page
  const byUrl = new Map(items.map(i => [i.u, i]));
  const pageUrls = new Set(loadAllPdpPages().filter(p => p.product).map(p => p.product.url));
  fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.category.json')).forEach(f => {
    const cat = loadJson(path.join(DATA_DIR, f));
    const cname = dec((cat.category && cat.category.name) || ''), cslug = (cat.category && cat.category.slug) || '';
    (cat.products || []).forEach(pr => {
      const tags = (pr.tags || []).join(' ');
      const hit = byUrl.get(pr.url);
      if (hit) { if (tags && !hit.k.includes(tags)) hit.k = (hit.k + ' ' + tags).trim(); return; }
      if (!pageUrls.has(pr.url)) return;   // listed on a category page but has no product page yet: a 404 in search
      const it = { n: dec(pr.name), u: pr.url, c: cname, cs: cslug, b: pr.brand_slug || '', p: pr.price || '', k: tags };
      items.push(it); byUrl.set(pr.url, it);
    });
  });
  shared.parts.forEach(pt => items.push({ n: dec(pt.name), u: pt.url, c: 'Category', cs: pt.slug, b: '', p: '', k: '' }));
  shared.brands.forEach(b => items.push({ n: b.name + ' laptop parts', u: b.url, c: 'Brand', cs: '', b: b.slug, p: '', k: '' }));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'search-index.json'), JSON.stringify(items));
  console.log('search   -> search-index.json (' + items.length + ' entries)');
}

function main() {
  const [, , cmd, arg] = process.argv;
  // start every full build from an empty out/ folder, so deleted products cannot come back from an old build
  if (cmd === 'all' || cmd === 'publish') fs.rmSync(OUT_DIR, { recursive: true, force: true });

  if (cmd === 'category' && arg) {
    generateCategory(path.resolve(arg));
  } else if (cmd === 'pdp' && arg) {
    generatePdp(path.resolve(arg));
  } else if (cmd === 'home') {
    generateHome(path.resolve(arg || path.join(DATA_DIR, 'home.json')));
  } else if (cmd === 'about') {
    generateAbout(path.resolve(arg || path.join(DATA_DIR, 'about.json')));
  } else if (cmd === 'faq') {
    generateFaq(path.resolve(arg || path.join(DATA_DIR, 'faq.json')));
  } else if (cmd === 'technicians') {
    generateTechnicians(path.resolve(arg || path.join(DATA_DIR, 'technicians.json')));
  } else if (cmd === 'contact') {
    generateContact(path.resolve(arg || path.join(DATA_DIR, 'contact.json')));
  } else if (cmd === 'repair-help') {
    generateRepairHelp(path.resolve(arg || path.join(DATA_DIR, 'repair-help.json')));
  } else if (cmd === 'laptop-repair') {
    generateLaptopRepair(path.resolve(arg || path.join(DATA_DIR, 'laptop-repair.json')));
  } else if (cmd === 'brand' && arg) {
    generateBrand(arg);
  } else if (cmd === 'brand') {
    generateAllBrands();
  } else if (cmd === 'all') {
    if (fs.existsSync(path.join(DATA_DIR, 'home.json'))) generateHome(path.join(DATA_DIR, 'home.json'));
    if (fs.existsSync(path.join(DATA_DIR, 'about.json'))) generateAbout(path.join(DATA_DIR, 'about.json'));
    generateLegal();
    if (fs.existsSync(path.join(DATA_DIR, 'faq.json'))) generateFaq(path.join(DATA_DIR, 'faq.json'));
    if (fs.existsSync(path.join(DATA_DIR, 'technicians.json'))) generateTechnicians(path.join(DATA_DIR, 'technicians.json'));
    if (fs.existsSync(path.join(DATA_DIR, 'contact.json'))) generateContact(path.join(DATA_DIR, 'contact.json'));
    if (fs.existsSync(path.join(DATA_DIR, 'repair-help.json'))) generateRepairHelp(path.join(DATA_DIR, 'repair-help.json'));
    if (fs.existsSync(path.join(DATA_DIR, 'laptop-repair.json'))) generateLaptopRepair(path.join(DATA_DIR, 'laptop-repair.json'));
    for (const f of fs.readdirSync(DATA_DIR)) {
      if (f.endsWith('.category.json')) generateCategory(path.join(DATA_DIR, f));
      if (f.endsWith('.pdp.json')) generatePdp(path.join(DATA_DIR, f));
    }
    // Brand pages are derived from the *.pdp.json files above, so they must
    // be generated after the loop, once every product has been read.
    generateAllBrands();
    generateSearchIndex();
    generateSitemap();
  } else if (cmd === 'sitemap') {
    generateSitemap();
  } else if (cmd === 'searchindex') {
    generateSearchIndex();
  } else if (cmd === 'deploy') {
    deploy();
  } else if (cmd === 'publish') {
    if (fs.existsSync(path.join(DATA_DIR, 'home.json'))) generateHome(path.join(DATA_DIR, 'home.json'));
    if (fs.existsSync(path.join(DATA_DIR, 'about.json'))) generateAbout(path.join(DATA_DIR, 'about.json'));
    generateLegal();
    if (fs.existsSync(path.join(DATA_DIR, 'faq.json'))) generateFaq(path.join(DATA_DIR, 'faq.json'));
    if (fs.existsSync(path.join(DATA_DIR, 'technicians.json'))) generateTechnicians(path.join(DATA_DIR, 'technicians.json'));
    if (fs.existsSync(path.join(DATA_DIR, 'contact.json'))) generateContact(path.join(DATA_DIR, 'contact.json'));
    if (fs.existsSync(path.join(DATA_DIR, 'repair-help.json'))) generateRepairHelp(path.join(DATA_DIR, 'repair-help.json'));
    if (fs.existsSync(path.join(DATA_DIR, 'laptop-repair.json'))) generateLaptopRepair(path.join(DATA_DIR, 'laptop-repair.json'));
    for (const f of fs.readdirSync(DATA_DIR)) {
      if (f.endsWith('.category.json')) generateCategory(path.join(DATA_DIR, f));
      if (f.endsWith('.pdp.json')) generatePdp(path.join(DATA_DIR, f));
    }
    generateAllBrands();
    generateSearchIndex();
    generateSitemap();
    deploy();
  } else {
    console.log('Usage:');
    console.log('  node generate.js home [data/home.json]');
    console.log('  node generate.js about [data/about.json]');
    console.log('  node generate.js faq [data/faq.json]');
    console.log('  node generate.js technicians [data/technicians.json]');
    console.log('  node generate.js contact [data/contact.json]');
    console.log('  node generate.js repair-help [data/repair-help.json]');
    console.log('  node generate.js laptop-repair [data/laptop-repair.json]');
    console.log('  node generate.js category <data-file.category.json>');
    console.log('  node generate.js pdp <data-file.pdp.json>');
    console.log('  node generate.js brand <brand-slug>   e.g. node generate.js brand hp');
    console.log('  node generate.js brand                generates every brand in data/shared.json');
    console.log('  node generate.js all                  generates every page (into templates/out/ only)');
    console.log('  node generate.js searchindex          builds out/search-index.json for the site search');
    console.log('  node generate.js deploy                copies templates/out/ up into the repo root (index.html, css/, js/, shop/, brand/)');
    console.log('  node generate.js publish               runs "all" then "deploy" in one shot -- use this before git add/commit/push');
    process.exit(1);
  }
}

main();