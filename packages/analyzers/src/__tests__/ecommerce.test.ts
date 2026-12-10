import { describe, it, expect } from 'vitest';
import {
  Category,
  FindingStatus,
  ObservationType,
  PageStatus,
  Severity,
  type PageContext,
  type RuleContext,
} from '@siteiq/shared';
import { createDefaultRegistry, computeScores } from '../index.js';
import { ecommerceRules } from '../rules/ecommerce.js';

function makePage(payload: Record<string, unknown> | null, url = 'https://shop.example.com/products/shoes'): PageContext {
  return {
    id: `page-${url}`,
    url,
    statusCode: 200,
    status: PageStatus.OK,
    depth: 0,
    loadMs: 200,
    observations: payload
      ? [{ id: 'obs-ecom', type: ObservationType.ECOMMERCE, schemaVersion: 1, payload }]
      : [],
  };
}

function makeCtx(pages: PageContext[]): RuleContext {
  return { scanId: 'scan-1', projectId: 'proj-1', targetUrl: 'https://shop.example.com', pages, siteObservations: [] };
}

const cleanProduct = {
  source: 'json-ld',
  name: 'Trail Shoes',
  imagePresent: true,
  descriptionPresent: true,
  offers: [{ price: 1999, priceCurrency: 'INR', availability: 'InStock' }],
  aggregateRating: { ratingValue: 4.5, reviewCount: 128, ratingCount: null },
};

function productPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    detection: { commerceDetected: true, isProductPage: true, signals: ['product-structured-data', 'add-to-cart'] },
    products: [cleanProduct],
    ogType: 'product',
    visiblePrices: [{ amount: 1999, currency: 'INR', raw: '₹1,999' }],
    hasAddToCart: true,
    hasBuyNow: false,
    cartLinks: [{ href: 'https://shop.example.com/cart', text: 'Cart' }],
    checkoutLinks: [{ href: 'https://shop.example.com/checkout', text: 'Checkout' }],
    shippingPolicyLinks: [{ href: 'https://shop.example.com/shipping-policy', text: 'Shipping Policy' }],
    returnsPolicyLinks: [{ href: 'https://shop.example.com/returns-policy', text: 'Returns Policy' }],
    paymentMentions: ['UPI'],
    visibleOutOfStock: false,
    visibleInStock: true,
    visibleReviewCount: 128,
    ...overrides,
  };
}

function runAll(ctx: RuleContext) {
  return ecommerceRules.flatMap((rule) => rule.evaluate(ctx));
}

function ruleIds(ctx: RuleContext): string[] {
  return runAll(ctx).map((f) => f.ruleId);
}

describe('e-commerce rules (Phase 5)', () => {
  it('clean product page produces zero e-commerce findings', () => {
    expect(runAll(makeCtx([makePage(productPayload())]))).toEqual([]);
  });

  it('non-commerce page produces zero findings and no ecommerce score category', async () => {
    const blog = makePage({
      detection: { commerceDetected: false, isProductPage: false, signals: ['visible-price'] },
      products: [],
      visiblePrices: [{ amount: 20, currency: 'USD', raw: '$20' }],
      hasAddToCart: false,
      hasBuyNow: false,
      cartLinks: [],
      checkoutLinks: [],
      shippingPolicyLinks: [],
      returnsPolicyLinks: [],
    }, 'https://blog.example.com/books');
    expect(runAll(makeCtx([blog]))).toEqual([]);

    const output = await createDefaultRegistry().evaluateContext(makeCtx([blog]));
    expect(output.findings.filter((f) => f.category === Category.ECOMMERCE)).toEqual([]);
    expect(output.scores.byCategory.ecommerce).toBeUndefined();
  });

  it('commerce scan scores the ecommerce category', async () => {
    const output = await createDefaultRegistry().evaluateContext(
      makeCtx([makePage(productPayload({ products: [] }))])
    );
    expect(output.scores.byCategory.ecommerce).toBeLessThan(100);
  });

  it('flags product-like page without structured data', () => {
    const ids = ruleIds(makeCtx([makePage(productPayload({ products: [] }))]));
    expect(ids).toContain('ecommerce.product-schema.missing');
  });

  it('flags incomplete offers', () => {
    const ids = ruleIds(makeCtx([makePage(productPayload({
      products: [{ ...cleanProduct, offers: [{ price: null, priceCurrency: null, availability: null }] }],
    }))]));
    expect(ids).toContain('ecommerce.offer.incomplete');
  });

  it('flags visible vs structured price mismatch, not a match', () => {
    const mismatch = ruleIds(makeCtx([makePage(productPayload({
      visiblePrices: [{ amount: 1499, currency: 'INR', raw: '₹1,499' }],
    }))]));
    expect(mismatch).toContain('ecommerce.price.mismatch');
    expect(ruleIds(makeCtx([makePage(productPayload())]))).not.toContain('ecommerce.price.mismatch');
  });

  it('flags availability contradiction', () => {
    const ids = ruleIds(makeCtx([makePage(productPayload({ visibleOutOfStock: true, visibleInStock: false }))]));
    expect(ids).toContain('ecommerce.availability.mismatch');
  });

  it('flags rating without review count and unmarked visible reviews', () => {
    const noCount = ruleIds(makeCtx([makePage(productPayload({
      products: [{ ...cleanProduct, aggregateRating: { ratingValue: 4.5, reviewCount: null, ratingCount: null } }],
    }))]));
    expect(noCount).toContain('ecommerce.rating.incomplete');

    const unmarked = ruleIds(makeCtx([makePage(productPayload({
      products: [{ ...cleanProduct, aggregateRating: null }],
    }))]));
    expect(unmarked).toContain('ecommerce.rating.incomplete');
  });

  it('flags missing product name/image/description', () => {
    const ids = ruleIds(makeCtx([makePage(productPayload({
      products: [{ ...cleanProduct, imagePresent: false, descriptionPresent: false }],
    }))]));
    expect(ids).toContain('ecommerce.product-content.incomplete');
  });

  it('flags buyable product page without buy action, not when out of stock', () => {
    const ids = ruleIds(makeCtx([makePage(productPayload({ hasAddToCart: false }))]));
    expect(ids).toContain('ecommerce.buy-action.missing');

    const oos = ruleIds(makeCtx([makePage(productPayload({
      hasAddToCart: false,
      visibleOutOfStock: true,
      visibleInStock: false,
      products: [{ ...cleanProduct, offers: [{ price: 1999, priceCurrency: 'INR', availability: 'OutOfStock' }] }],
    }))]));
    expect(oos).not.toContain('ecommerce.buy-action.missing');
  });

  it('flags missing policy links once per site, only for commerce', () => {
    const findings = runAll(makeCtx([
      makePage(productPayload({ shippingPolicyLinks: [], returnsPolicyLinks: [] })),
      makePage(productPayload({ shippingPolicyLinks: [], returnsPolicyLinks: [] }), 'https://shop.example.com/products/hat'),
    ])).filter((f) => f.ruleId === 'ecommerce.policy-links.missing');
    expect(findings).toHaveLength(1);
  });

  it('flags HTTP checkout links', () => {
    const ids = ruleIds(makeCtx([makePage(productPayload({
      checkoutLinks: [{ href: 'http://shop.example.com/checkout', text: 'Checkout' }],
    }))]));
    expect(ids).toContain('ecommerce.checkout.insecure');
  });

  it('scoring: ecommerce absent when not applicable, weighted when applicable', () => {
    const findings = [{
      category: Category.ECOMMERCE,
      severity: Severity.HIGH,
      status: FindingStatus.OPEN,
      affectedCount: 1,
    }];
    const notApplicable = computeScores(findings, 1);
    expect(notApplicable.byCategory.ecommerce).toBeUndefined();
    expect(notApplicable.overall).toBe(100);

    const applicable = computeScores(findings, 1, { applicableCategories: [Category.ECOMMERCE] });
    expect(applicable.byCategory.ecommerce).toBe(85);
    expect(applicable.overall).toBeLessThan(100);
  });
});
