import { describe, it, expect } from 'vitest';
import {
  parseEcommerceObservation,
  parseJsonLdProducts,
  parseVisiblePrices,
  type RawEcommerceInput,
} from '../ecommerce.js';

function raw(overrides: Partial<RawEcommerceInput> = {}): RawEcommerceInput {
  return {
    jsonLdTexts: [],
    microdataProducts: [],
    meta: {},
    links: [],
    buttons: [],
    bodyText: '',
    ...overrides,
  };
}

const productJsonLd = JSON.stringify({
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'WebPage', name: 'Shoes' },
    {
      '@type': 'Product',
      name: 'Trail Shoes',
      image: 'https://example.com/shoes.jpg',
      description: 'Lightweight trail shoes.',
      offers: [
        { '@type': 'Offer', price: '1,999.00', priceCurrency: 'inr', availability: 'https://schema.org/InStock' },
      ],
      aggregateRating: { '@type': 'AggregateRating', ratingValue: '4.5', reviewCount: '128' },
    },
  ],
});

describe('ecommerce parser (Phase 5)', () => {
  it('parses Product JSON-LD inside @graph with offers and rating', () => {
    const { products, parseErrors } = parseJsonLdProducts([productJsonLd]);
    expect(parseErrors).toBe(0);
    expect(products).toHaveLength(1);
    expect(products[0].name).toBe('Trail Shoes');
    expect(products[0].offers[0]).toEqual({ price: 1999, priceCurrency: 'INR', availability: 'InStock' });
    expect(products[0].aggregateRating).toEqual({ ratingValue: 4.5, reviewCount: 128, ratingCount: null });
  });

  it('parses array-root JSON-LD and AggregateOffer lowPrice', () => {
    const { products } = parseJsonLdProducts([JSON.stringify([
      { '@type': ['Product'], name: 'Mug', offers: { '@type': 'AggregateOffer', lowPrice: 499, priceCurrency: 'INR' } },
    ])]);
    expect(products[0].offers[0].price).toBe(499);
  });

  it('counts malformed JSON-LD without throwing', () => {
    const { products, parseErrors } = parseJsonLdProducts(['{not json', productJsonLd]);
    expect(parseErrors).toBe(1);
    expect(products).toHaveLength(1);
  });

  it('parses visible prices across currencies and dedupes', () => {
    const prices = parseVisiblePrices('Now ₹1,999 (was ₹2,499) or $25 / 30 EUR. Again ₹1,999.');
    expect(prices).toEqual([
      { amount: 1999, currency: 'INR', raw: '₹1,999' },
      { amount: 2499, currency: 'INR', raw: '₹2,499' },
      { amount: 25, currency: 'USD', raw: '$25' },
      { amount: 30, currency: 'EUR', raw: '30 EUR' },
    ]);
  });

  it('detects a product page from schema + add-to-cart', () => {
    const payload = parseEcommerceObservation(raw({
      jsonLdTexts: [productJsonLd],
      buttons: ['Add to Cart'],
      bodyText: 'Trail Shoes ₹1,999 In stock 128 customer reviews',
      links: [
        { href: 'https://example.com/checkout', text: 'Checkout' },
        { href: 'https://example.com/shipping-policy', text: 'Shipping Policy' },
        { href: 'https://example.com/returns', text: 'Returns Policy' },
      ],
    }), 'https://example.com/products/trail-shoes') as any;
    expect(payload.detection.commerceDetected).toBe(true);
    expect(payload.detection.isProductPage).toBe(true);
    expect(payload.hasAddToCart).toBe(true);
    expect(payload.visibleReviewCount).toBe(128);
    expect(payload.shippingPolicyLinks).toHaveLength(1);
    expect(payload.returnsPolicyLinks).toHaveLength(1);
  });

  it('does NOT detect commerce on a blog that merely mentions prices', () => {
    const payload = parseEcommerceObservation(raw({
      bodyText: 'The hardcover cost $20 at my local store, and the paperback was $12.',
      links: [{ href: 'https://example.com/about', text: 'About' }],
    }), 'https://example.com/blog/books') as any;
    expect(payload.detection.commerceDetected).toBe(false);
    expect(payload.detection.isProductPage).toBe(false);
    expect(payload.visiblePrices.length).toBeGreaterThan(0);
  });

  it('supports microdata products', () => {
    const payload = parseEcommerceObservation(raw({
      microdataProducts: [{
        name: 'Mug', price: '499', priceCurrency: 'INR',
        availability: 'https://schema.org/OutOfStock', image: 'x.jpg', description: 'A mug',
        ratingValue: null, reviewCount: null,
      }],
      bodyText: 'Mug ₹499 Out of stock',
    }), 'https://example.com/product/mug') as any;
    expect(payload.products[0].source).toBe('microdata');
    expect(payload.products[0].offers[0].availability).toBe('OutOfStock');
    expect(payload.detection.isProductPage).toBe(true);
    expect(payload.visibleOutOfStock).toBe(true);
  });
});
