import {
  Category,
  ConfidenceClass,
  ObservationType,
  PageStatus,
  Severity,
  type PageContext,
  type Rule,
  type RuleContext,
  type RuleFindingInput,
} from '@siteiq/shared';
import { buildFinding, getPageObservation } from '../helpers.js';

/**
 * Blueprint Phase 5 e-commerce rules.
 *
 * Gating is the core contract: every rule first checks the commerce
 * detection stored in the `ecommerce` observation. Product rules only run
 * on product-like pages, site rules only when commerce was detected
 * somewhere in the scan. A blog/portfolio scan produces zero e-commerce
 * findings. Read-only: nothing here submits a purchase or touches checkout.
 */

interface ProductOffer {
  price: number | null;
  priceCurrency: string | null;
  availability: string | null;
}

interface ProductData {
  source: string;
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

interface EcommercePayload {
  detection?: { commerceDetected?: boolean; isProductPage?: boolean; signals?: string[] };
  products?: ProductData[];
  ogType?: string | null;
  metaPrice?: { amount: number; currency: string | null } | null;
  visiblePrices?: Array<{ amount: number; currency: string; raw: string }>;
  hasAddToCart?: boolean;
  hasBuyNow?: boolean;
  cartLinks?: Array<{ href: string; text: string }>;
  checkoutLinks?: Array<{ href: string; text: string }>;
  shippingPolicyLinks?: Array<{ href: string; text: string }>;
  returnsPolicyLinks?: Array<{ href: string; text: string }>;
  paymentMentions?: string[];
  visibleOutOfStock?: boolean;
  visibleInStock?: boolean;
  visibleReviewCount?: number | null;
}

interface CommercePage {
  page: PageContext;
  obsId: string;
  payload: EcommercePayload;
}

function commercePages(ctx: RuleContext): CommercePage[] {
  const out: CommercePage[] = [];
  for (const page of ctx.pages) {
    if (page.status !== PageStatus.OK) continue;
    const obs = getPageObservation(page, ObservationType.ECOMMERCE);
    if (!obs) continue;
    out.push({ page, obsId: obs.id, payload: obs.payload as EcommercePayload });
  }
  return out;
}

function productPages(ctx: RuleContext): CommercePage[] {
  return commercePages(ctx).filter((c) => c.payload.detection?.isProductPage);
}

export function scanHasCommerce(ctx: RuleContext): boolean {
  return commercePages(ctx).some((c) => c.payload.detection?.commerceDetected);
}

function evidence(c: CommercePage, excerpt: string, data: Record<string, unknown>) {
  return {
    observationId: c.obsId,
    type: ObservationType.ECOMMERCE,
    excerpt,
    data: { signals: c.payload.detection?.signals ?? [], ...data },
  };
}

// ─── 1. Product page missing Product structured data ─────
export const productSchemaMissingRule: Rule = {
  metadata: {
    id: 'ecommerce.product-schema.missing',
    name: 'Product page missing Product structured data',
    category: Category.ECOMMERCE,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Without Product structured data, search engines cannot show price, availability or rating rich results for the product.',
    remediation: 'Add schema.org/Product JSON-LD with name, image, description and an Offer (price, priceCurrency, availability) matching the visible page.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    return productPages(ctx)
      .filter((c) => (c.payload.products ?? []).length === 0)
      .map((c) => buildFinding(this.metadata, {
        description: `Product-like page ${c.page.url} has commerce signals (${(c.payload.detection?.signals ?? []).join(', ')}) but no Product structured data (JSON-LD or microdata).`,
        evidence: evidence(c, 'No Product structured data on product-like page', { ogType: c.payload.ogType ?? null }),
        page: c.page,
        fingerprintKey: `product-schema-missing:${c.page.url}`,
      }));
  },
};

// ─── 2. Offer missing price / currency / availability ────
export const offerIncompleteRule: Rule = {
  metadata: {
    id: 'ecommerce.offer.incomplete',
    name: 'Product offer missing price, currency or availability',
    category: Category.ECOMMERCE,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Incomplete Offer data makes the product ineligible for rich results and can show wrong or missing prices in search.',
    remediation: 'Complete every Offer with price, priceCurrency (ISO 4217) and availability (e.g. https://schema.org/InStock), kept in sync with the visible page.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const c of productPages(ctx)) {
      for (const product of c.payload.products ?? []) {
        const missing = new Set<string>();
        if (product.offers.length === 0) {
          missing.add('offers');
        }
        for (const offer of product.offers) {
          if (offer.price === null) missing.add('price');
          if (!offer.priceCurrency) missing.add('priceCurrency');
          if (!offer.availability) missing.add('availability');
        }
        if (missing.size === 0) continue;
        out.push(buildFinding(this.metadata, {
          description: `Product "${product.name ?? '(unnamed)'}" on ${c.page.url} has incomplete offer data: missing ${[...missing].join(', ')}.`,
          evidence: evidence(c, `Offer missing: ${[...missing].join(', ')}`, {
            productName: product.name,
            missing: [...missing],
            offers: product.offers,
          }),
          page: c.page,
          fingerprintKey: `offer-incomplete:${c.page.url}:${product.name ?? 'unnamed'}`,
        }));
      }
    }
    return out;
  },
};

// ─── 3. Visible price vs structured price mismatch ───────
export const priceMismatchRule: Rule = {
  metadata: {
    id: 'ecommerce.price.mismatch',
    name: 'Visible price does not match structured price',
    category: Category.ECOMMERCE,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'When the price shoppers see differs from the price in structured data, search results mislead buyers and can trigger rich-result penalties.',
    remediation: 'Make the Offer price match the visible selling price for the same variant/currency, and update both together when prices change.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const c of productPages(ctx)) {
      const visible = c.payload.visiblePrices ?? [];
      if (visible.length === 0) continue;
      for (const product of c.payload.products ?? []) {
        for (const offer of product.offers) {
          if (offer.price === null || !offer.priceCurrency) continue;
          const sameCurrency = visible.filter((v) => v.currency === offer.priceCurrency);
          if (sameCurrency.length === 0) continue;
          const matches = sameCurrency.some((v) => Math.abs(v.amount - (offer.price as number)) <= 0.01);
          if (matches) continue;
          out.push(buildFinding(this.metadata, {
            confidence: 0.75,
            confidenceClass: ConfidenceClass.POTENTIAL,
            description: `Product "${product.name ?? '(unnamed)'}" on ${c.page.url} declares ${offer.priceCurrency} ${offer.price} in structured data, but visible ${offer.priceCurrency} prices are ${sameCurrency.map((v) => v.amount).join(', ')}. Variants or sale pricing may explain this — verify.`,
            evidence: evidence(c, `Structured ${offer.priceCurrency} ${offer.price} vs visible ${sameCurrency.map((v) => v.raw).join(', ')}`, {
              productName: product.name,
              structuredPrice: offer.price,
              currency: offer.priceCurrency,
              visiblePrices: sameCurrency,
            }),
            page: c.page,
            fingerprintKey: `price-mismatch:${c.page.url}:${product.name ?? 'unnamed'}`,
          }));
        }
      }
    }
    return out;
  },
};

// ─── 4. Availability mismatch ────────────────────────────
export const availabilityMismatchRule: Rule = {
  metadata: {
    id: 'ecommerce.availability.mismatch',
    name: 'Structured availability contradicts visible stock state',
    category: Category.ECOMMERCE,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Declaring InStock for a sold-out product (or OutOfStock for a buyable one) misleads shoppers arriving from search.',
    remediation: 'Sync Offer availability with real stock state, and remove or disable buy actions when the product is out of stock.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const c of productPages(ctx)) {
      for (const product of c.payload.products ?? []) {
        for (const offer of product.offers) {
          const availability = (offer.availability ?? '').toLowerCase();
          const schemaInStock = availability === 'instock';
          const schemaOutOfStock = availability === 'outofstock' || availability === 'soldout';
          const contradiction =
            (schemaInStock && c.payload.visibleOutOfStock) ||
            (schemaOutOfStock && (c.payload.visibleInStock || c.payload.hasAddToCart || c.payload.hasBuyNow));
          if (!contradiction) continue;
          out.push(buildFinding(this.metadata, {
            confidence: 0.8,
            confidenceClass: ConfidenceClass.STRONG_EVIDENCE,
            description: `Product "${product.name ?? '(unnamed)'}" on ${c.page.url} declares availability "${offer.availability}" but the page ${c.payload.visibleOutOfStock ? 'shows out-of-stock text' : 'shows in-stock / buy actions'}.`,
            evidence: evidence(c, `Availability ${offer.availability} vs visible stock state`, {
              productName: product.name,
              availability: offer.availability,
              visibleOutOfStock: Boolean(c.payload.visibleOutOfStock),
              visibleInStock: Boolean(c.payload.visibleInStock),
              hasAddToCart: Boolean(c.payload.hasAddToCart),
            }),
            page: c.page,
            fingerprintKey: `availability-mismatch:${c.page.url}:${product.name ?? 'unnamed'}`,
          }));
        }
      }
    }
    return out;
  },
};

// ─── 5. Rating schema incomplete / reviews not marked up ─
export const ratingIncompleteRule: Rule = {
  metadata: {
    id: 'ecommerce.rating.incomplete',
    name: 'Product rating data incomplete',
    category: Category.ECOMMERCE,
    defaultSeverity: Severity.LOW,
    rationale: 'Aggregate ratings without a review count are ineligible for star rich results, and visible reviews without markup waste that trust signal.',
    remediation: 'Include aggregateRating with ratingValue and reviewCount that match the reviews actually shown; never mark up ratings that are not visible.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const c of productPages(ctx)) {
      for (const product of c.payload.products ?? []) {
        const rating = product.aggregateRating;
        const missingCount = rating !== null && rating.ratingValue !== null &&
          rating.reviewCount === null && rating.ratingCount === null;
        const visibleButUnmarked = rating === null && (c.payload.visibleReviewCount ?? 0) > 0;
        if (!missingCount && !visibleButUnmarked) continue;
        out.push(buildFinding(this.metadata, {
          description: missingCount
            ? `Product "${product.name ?? '(unnamed)'}" on ${c.page.url} declares ratingValue ${rating?.ratingValue} without reviewCount/ratingCount.`
            : `Product "${product.name ?? '(unnamed)'}" on ${c.page.url} shows ${c.payload.visibleReviewCount} reviews but has no aggregateRating structured data.`,
          evidence: evidence(c, missingCount ? 'aggregateRating without review count' : 'Visible reviews without aggregateRating', {
            productName: product.name,
            aggregateRating: rating,
            visibleReviewCount: c.payload.visibleReviewCount ?? null,
          }),
          page: c.page,
          fingerprintKey: `rating-incomplete:${c.page.url}:${product.name ?? 'unnamed'}`,
        }));
      }
    }
    return out;
  },
};

// ─── 6. Product content incomplete (name/image/description)
export const productContentIncompleteRule: Rule = {
  metadata: {
    id: 'ecommerce.product-content.incomplete',
    name: 'Product structured data missing name, image or description',
    category: Category.ECOMMERCE,
    defaultSeverity: Severity.LOW,
    rationale: 'Product rich results and shopping listings need a name, image and description; missing fields reduce eligibility and click quality.',
    remediation: 'Add name, image and description to the Product structured data, matching the visible product content.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const c of productPages(ctx)) {
      for (const product of c.payload.products ?? []) {
        const missing: string[] = [];
        if (!product.name) missing.push('name');
        if (!product.imagePresent) missing.push('image');
        if (!product.descriptionPresent) missing.push('description');
        if (missing.length === 0) continue;
        out.push(buildFinding(this.metadata, {
          description: `Product structured data on ${c.page.url} is missing: ${missing.join(', ')}.`,
          evidence: evidence(c, `Product data missing: ${missing.join(', ')}`, {
            productName: product.name,
            missing,
          }),
          page: c.page,
          fingerprintKey: `product-content-incomplete:${c.page.url}:${product.name ?? 'unnamed'}`,
        }));
      }
    }
    return out;
  },
};

// ─── 7. Product page without buy action ──────────────────
export const buyActionMissingRule: Rule = {
  metadata: {
    id: 'ecommerce.buy-action.missing',
    name: 'Product page has no add-to-cart or buy action',
    category: Category.ECOMMERCE,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'A buyable product page with no visible add-to-cart/buy action blocks the purchase path (or the action only appears after interaction shoppers may miss).',
    remediation: 'Show a clear add-to-cart or buy-now action near the price for in-stock products; if the product is not sold online, say so explicitly.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    return productPages(ctx)
      .filter((c) => {
        if (c.payload.hasAddToCart || c.payload.hasBuyNow) return false;
        if (c.payload.visibleOutOfStock) return false;
        // Only where a product is actually presented for sale.
        return (c.payload.products ?? []).length > 0 || (c.payload.ogType ?? '').toLowerCase() === 'product';
      })
      .map((c) => buildFinding(this.metadata, {
        confidence: 0.75,
        confidenceClass: ConfidenceClass.POTENTIAL,
        description: `Product page ${c.page.url} presents a product but no add-to-cart or buy-now action was observed.`,
        evidence: evidence(c, 'No add-to-cart / buy-now action observed', {
          hasAddToCart: false,
          hasBuyNow: false,
        }),
        page: c.page,
        fingerprintKey: `buy-action-missing:${c.page.url}`,
      }));
  },
};

// ─── 8. Commerce site missing shipping/returns policy ────
export const policyLinksMissingRule: Rule = {
  metadata: {
    id: 'ecommerce.policy-links.missing',
    name: 'Commerce site missing shipping/returns policy links',
    category: Category.ECOMMERCE,
    defaultSeverity: Severity.LOW,
    rationale: 'Shoppers look for shipping and returns terms before buying; missing policy links reduce trust and can breach consumer-disclosure expectations.',
    remediation: 'Link shipping/delivery and returns/refund policy pages from the footer and product pages, with costs and timelines stated plainly.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const pages = commercePages(ctx);
    if (!pages.some((c) => c.payload.detection?.commerceDetected)) return [];
    const hasShipping = pages.some((c) => (c.payload.shippingPolicyLinks ?? []).length > 0);
    const hasReturns = pages.some((c) => (c.payload.returnsPolicyLinks ?? []).length > 0);
    if (hasShipping && hasReturns) return [];
    const missing = [
      ...(!hasShipping ? ['shipping/delivery policy'] : []),
      ...(!hasReturns ? ['returns/refund policy'] : []),
    ];
    const anchor = pages.find((c) => c.payload.detection?.commerceDetected) ?? pages[0];
    return [buildFinding(this.metadata, {
      confidence: 0.8,
      confidenceClass: ConfidenceClass.STRONG_EVIDENCE,
      description: `Commerce was detected in this scan but no ${missing.join(' or ')} link was observed on any crawled page. Policies may exist on pages outside the crawl scope.`,
      evidence: evidence(anchor, `Missing policy links: ${missing.join(', ')}`, {
        missing,
        pagesChecked: pages.length,
      }),
      fingerprintKey: 'policy-links-missing:site',
    })];
  },
};

// ─── 9. Cart/checkout link over plain HTTP ───────────────
export const checkoutInsecureRule: Rule = {
  metadata: {
    id: 'ecommerce.checkout.insecure',
    name: 'Cart/checkout link uses plain HTTP',
    category: Category.ECOMMERCE,
    defaultSeverity: Severity.HIGH,
    rationale: 'Sending shoppers to a plain-HTTP cart or checkout exposes the purchase flow to interception and destroys trust at the payment step.',
    remediation: 'Serve cart and checkout exclusively over HTTPS and update every cart/checkout link to the https:// URL.',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const c of commercePages(ctx)) {
      const insecure = [...(c.payload.cartLinks ?? []), ...(c.payload.checkoutLinks ?? [])]
        .filter((l) => l.href.toLowerCase().startsWith('http://'));
      if (insecure.length === 0) continue;
      out.push(buildFinding(this.metadata, {
        description: `Page ${c.page.url} links to cart/checkout over plain HTTP: ${insecure.map((l) => l.href).join(', ')}.`,
        evidence: evidence(c, `Insecure cart/checkout link: ${insecure[0].href}`, {
          insecureLinks: insecure,
        }),
        page: c.page,
        fingerprintKey: `checkout-insecure:${c.page.url}`,
      }));
    }
    return out;
  },
};

export const ecommerceRules: Rule[] = [
  productSchemaMissingRule,
  offerIncompleteRule,
  priceMismatchRule,
  availabilityMismatchRule,
  ratingIncompleteRule,
  productContentIncompleteRule,
  buyActionMissingRule,
  policyLinksMissingRule,
  checkoutInsecureRule,
];
