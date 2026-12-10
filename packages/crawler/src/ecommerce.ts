/**
 * Blueprint Phase 5 — commerce signal extraction (pure parsing half).
 *
 * The Playwright extractor collects bounded raw inputs (JSON-LD script text,
 * microdata fields, meta values, link/button labels, visible text) and this
 * module turns them into the stored `ecommerce` observation payload:
 * structured fields and aggregates only — page text itself is never stored.
 * Parsing is defensive: malformed JSON-LD is counted, never thrown.
 */

export interface RawMicrodataProduct {
  name?: string | null;
  price?: string | null;
  priceCurrency?: string | null;
  availability?: string | null;
  image?: string | null;
  description?: string | null;
  ratingValue?: string | null;
  reviewCount?: string | null;
}

export interface RawEcommerceInput {
  jsonLdTexts: string[];
  microdataProducts: RawMicrodataProduct[];
  meta: {
    ogType?: string | null;
    productPriceAmount?: string | null;
    productPriceCurrency?: string | null;
  };
  links: Array<{ href: string; text: string }>;
  buttons: string[];
  bodyText: string;
}

export interface ProductOffer {
  price: number | null;
  priceCurrency: string | null;
  availability: string | null;
}

export interface ProductData {
  source: 'json-ld' | 'microdata';
  name: string | null;
  imagePresent: boolean;
  descriptionPresent: boolean;
  offers: ProductOffer[];
  aggregateRating: {
    ratingValue: number | null;
    reviewCount: number | null;
    ratingCount: number | null;
  } | null;
}

const MAX_PRODUCTS = 10;
const MAX_OFFERS = 5;
const MAX_VISIBLE_PRICES = 20;
const MAX_LINKS_PER_KIND = 10;

const CURRENCY_MAP: Record<string, string> = {
  '₹': 'INR', 'rs': 'INR', 'rs.': 'INR', 'inr': 'INR',
  '$': 'USD', 'usd': 'USD',
  '€': 'EUR', 'eur': 'EUR',
  '£': 'GBP', 'gbp': 'GBP',
  '¥': 'JPY', 'jpy': 'JPY',
};

export function parsePriceValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[^0-9.,-]/g, '').replace(/,/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function parseCount(value: unknown): number | null {
  const num = parsePriceValue(value);
  return num === null ? null : Math.round(num);
}

function normalizeAvailability(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const tail = value.trim().split('/').pop() ?? value.trim();
  return tail || null;
}

function isProductNode(node: Record<string, unknown>): boolean {
  const type = node['@type'];
  if (typeof type === 'string') return type.toLowerCase() === 'product';
  if (Array.isArray(type)) return type.some((t) => typeof t === 'string' && t.toLowerCase() === 'product');
  return false;
}

function collectProductNodes(node: unknown, out: Array<Record<string, unknown>>, depth = 0): void {
  if (depth > 6 || out.length >= MAX_PRODUCTS || node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectProductNodes(item, out, depth + 1);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (isProductNode(obj)) out.push(obj);
  if (Array.isArray(obj['@graph'])) {
    for (const item of obj['@graph']) collectProductNodes(item, out, depth + 1);
  }
}

function normalizeOffers(raw: unknown): ProductOffer[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  return list.slice(0, MAX_OFFERS).map((entry) => {
    const offer = (entry ?? {}) as Record<string, unknown>;
    return {
      price: parsePriceValue(offer.price ?? offer.lowPrice),
      priceCurrency: typeof offer.priceCurrency === 'string' ? offer.priceCurrency.toUpperCase() : null,
      availability: normalizeAvailability(offer.availability),
    };
  });
}

function normalizeRating(raw: unknown): ProductData['aggregateRating'] {
  if (!raw || typeof raw !== 'object') return null;
  const rating = raw as Record<string, unknown>;
  return {
    ratingValue: parsePriceValue(rating.ratingValue),
    reviewCount: parseCount(rating.reviewCount),
    ratingCount: parseCount(rating.ratingCount),
  };
}

export function parseJsonLdProducts(texts: string[]): { products: ProductData[]; parseErrors: number } {
  const products: ProductData[] = [];
  let parseErrors = 0;
  for (const text of texts.slice(0, 20)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parseErrors++;
      continue;
    }
    const nodes: Array<Record<string, unknown>> = [];
    collectProductNodes(parsed, nodes);
    for (const node of nodes) {
      if (products.length >= MAX_PRODUCTS) break;
      products.push({
        source: 'json-ld',
        name: typeof node.name === 'string' ? node.name.slice(0, 200) : null,
        imagePresent: Boolean(node.image),
        descriptionPresent: typeof node.description === 'string' && node.description.trim().length > 0,
        offers: normalizeOffers(node.offers),
        aggregateRating: normalizeRating(node.aggregateRating),
      });
    }
  }
  return { products, parseErrors };
}

export function parseVisiblePrices(text: string): Array<{ amount: number; currency: string; raw: string }> {
  const out: Array<{ amount: number; currency: string; raw: string }> = [];
  const seen = new Set<string>();
  const pattern = /(₹|Rs\.?|INR|\$|USD|€|EUR|£|GBP|¥|JPY)\s?([0-9][0-9,]*(?:\.[0-9]{1,2})?)|([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s?(INR|USD|EUR|GBP|JPY|Rs\.?)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null && out.length < MAX_VISIBLE_PRICES) {
    const symbol = (match[1] ?? match[4] ?? '').toLowerCase();
    const currency = CURRENCY_MAP[symbol];
    const amount = parsePriceValue(match[2] ?? match[3]);
    if (!currency || amount === null || amount <= 0) continue;
    const key = `${currency}:${amount}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ amount, currency, raw: match[0].slice(0, 40) });
  }
  return out;
}

const CART_RE = /\b(cart|basket|bag)\b/i;
const CHECKOUT_RE = /\b(checkout|check-out)\b/i;
const SHIPPING_RE = /\b(shipping|delivery)\b/i;
const RETURNS_RE = /\b(returns?|refund|exchange)\b/i;
const POLICY_HINT_RE = /(polic|info|help|faq|terms)/i;

function classifyLinks(links: Array<{ href: string; text: string }>) {
  const cart: typeof links = [];
  const checkout: typeof links = [];
  const shipping: typeof links = [];
  const returns: typeof links = [];
  for (const link of links.slice(0, 500)) {
    let path = '';
    try { path = new URL(link.href).pathname; } catch { path = link.href; }
    const haystack = `${path} ${link.text}`;
    const entry = { href: link.href.slice(0, 500), text: link.text.slice(0, 120) };
    if (CHECKOUT_RE.test(haystack) && checkout.length < MAX_LINKS_PER_KIND) checkout.push(entry);
    else if (CART_RE.test(haystack) && cart.length < MAX_LINKS_PER_KIND) cart.push(entry);
    if ((SHIPPING_RE.test(haystack) && (POLICY_HINT_RE.test(haystack) || SHIPPING_RE.test(link.text))) && shipping.length < MAX_LINKS_PER_KIND) shipping.push(entry);
    if ((RETURNS_RE.test(haystack) && (POLICY_HINT_RE.test(haystack) || RETURNS_RE.test(link.text))) && returns.length < MAX_LINKS_PER_KIND) returns.push(entry);
  }
  return { cart, checkout, shipping, returns };
}

const PAYMENT_TERMS: Array<[RegExp, string]> = [
  [/\bvisa\b/i, 'Visa'],
  [/\bmastercard\b/i, 'Mastercard'],
  [/\bamex\b|american express/i, 'Amex'],
  [/\bpaypal\b/i, 'PayPal'],
  [/\bupi\b/i, 'UPI'],
  [/cash on delivery|\bcod\b/i, 'Cash on delivery'],
  [/\brazorpay\b/i, 'Razorpay'],
  [/\bstripe\b/i, 'Stripe'],
  [/secure checkout|ssl secure/i, 'Secure checkout'],
];

export function parseEcommerceObservation(raw: RawEcommerceInput, pageUrl: string): Record<string, unknown> {
  const { products: jsonLdProducts, parseErrors } = parseJsonLdProducts(raw.jsonLdTexts ?? []);
  const microdataProducts: ProductData[] = (raw.microdataProducts ?? []).slice(0, MAX_PRODUCTS).map((p) => ({
    source: 'microdata' as const,
    name: p.name?.slice(0, 200) ?? null,
    imagePresent: Boolean(p.image),
    descriptionPresent: Boolean(p.description?.trim()),
    offers: [{
      price: parsePriceValue(p.price),
      priceCurrency: p.priceCurrency?.toUpperCase() ?? null,
      availability: normalizeAvailability(p.availability),
    }],
    aggregateRating: p.ratingValue || p.reviewCount
      ? { ratingValue: parsePriceValue(p.ratingValue), reviewCount: parseCount(p.reviewCount), ratingCount: null }
      : null,
  }));
  const products = [...jsonLdProducts, ...microdataProducts].slice(0, MAX_PRODUCTS);

  const bodyText = (raw.bodyText ?? '').slice(0, 100_000);
  const lower = bodyText.toLowerCase();
  const buttonText = (raw.buttons ?? []).join(' | ').toLowerCase();
  const visiblePrices = parseVisiblePrices(bodyText);
  const links = classifyLinks(raw.links ?? []);

  const hasAddToCart = /add to (cart|bag|basket)/.test(buttonText) || /add to (cart|bag|basket)/.test(lower);
  const hasBuyNow = /\bbuy now\b/.test(buttonText);
  const ogTypeProduct = (raw.meta?.ogType ?? '').toLowerCase() === 'product';
  const metaPrice = parsePriceValue(raw.meta?.productPriceAmount);
  const visibleOutOfStock = /\b(out of stock|sold out|currently unavailable|notify me when available)\b/.test(lower);
  const visibleInStock = /\bin stock\b/.test(lower);
  const reviewMatch = lower.match(/([0-9][0-9,]*)\s+(?:customer\s+|verified\s+)?reviews?\b/);
  const visibleReviewCount = reviewMatch ? parseCount(reviewMatch[1]) : null;
  const paymentMentions = PAYMENT_TERMS.filter(([re]) => re.test(bodyText)).map(([, label]) => label);

  let pathname = '';
  try { pathname = new URL(pageUrl).pathname.toLowerCase(); } catch { /* keep empty */ }
  const productUrlPattern = /\/(products?|item|dp|p)\//.test(pathname) || /\/products?$/.test(pathname);

  const signals: string[] = [];
  if (products.length > 0) signals.push('product-structured-data');
  if (ogTypeProduct) signals.push('og-type-product');
  if (hasAddToCart) signals.push('add-to-cart');
  if (hasBuyNow) signals.push('buy-now');
  if (links.cart.length > 0) signals.push('cart-link');
  if (links.checkout.length > 0) signals.push('checkout-link');
  if (visiblePrices.length > 0) signals.push('visible-price');
  if (metaPrice !== null) signals.push('product-price-meta');

  const isProductPage =
    products.length > 0 ||
    ogTypeProduct ||
    ((hasAddToCart || hasBuyNow) && visiblePrices.length > 0) ||
    (productUrlPattern && (visiblePrices.length > 0 || hasAddToCart || hasBuyNow));

  // A lone price mention (blog post, pricing article) is NOT commerce.
  const commerceDetected =
    isProductPage ||
    hasAddToCart ||
    hasBuyNow ||
    links.cart.length > 0 ||
    links.checkout.length > 0 ||
    (visiblePrices.length > 0 && (links.shipping.length > 0 || links.returns.length > 0 || paymentMentions.length > 0));

  return {
    detection: { commerceDetected, isProductPage, signals },
    products,
    jsonLdScriptCount: (raw.jsonLdTexts ?? []).length,
    jsonLdParseErrors: parseErrors,
    ogType: raw.meta?.ogType ?? null,
    metaPrice: metaPrice !== null
      ? { amount: metaPrice, currency: raw.meta?.productPriceCurrency?.toUpperCase() ?? null }
      : null,
    visiblePrices,
    hasAddToCart,
    hasBuyNow,
    cartLinks: links.cart,
    checkoutLinks: links.checkout,
    shippingPolicyLinks: links.shipping,
    returnsPolicyLinks: links.returns,
    paymentMentions,
    visibleOutOfStock,
    visibleInStock,
    visibleReviewCount,
  };
}
