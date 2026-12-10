/**
 * Machine-readable expectations for fixture sites.
 * Phase 2/3 tests will assert that analyzers produce these findings
 * for each fixture without re-crawling (observations already stored).
 */

export interface Expectation {
  fixture: string;
  ruleId: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  evidencePattern: string;   // substring to match in finding evidence JSON
  description: string;
}

export const expectations: Expectation[] = [
  // ── static-basic ──────────────────────────────────────
  {
    fixture: 'static-basic',
    ruleId: 'seo.meta-description.missing',
    severity: 'medium',
    evidencePattern: '"description":null',
    description: 'Page has no meta description',
  },

  // ── a11y-images ───────────────────────────────────────
  {
    fixture: 'a11y-images',
    ruleId: 'a11y.image-alt.missing',
    severity: 'high',
    evidencePattern: '"alt":null',
    description: 'Images missing alt attributes',
  },

  // ── sec-headers ───────────────────────────────────────
  {
    fixture: 'sec-headers',
    ruleId: 'sec.csp.missing',
    severity: 'medium',
    evidencePattern: 'content-security-policy',
    description: 'Missing Content-Security-Policy header',
  },

  // ── sec-cookie ────────────────────────────────────────
  {
    fixture: 'sec-cookie',
    ruleId: 'sec.cookie.insecure',
    severity: 'medium',
    evidencePattern: '"secure":false',
    description: 'Cookie without Secure flag',
  },
  {
    fixture: 'sec-cookie',
    ruleId: 'sec.cookie.no-httponly',
    severity: 'medium',
    evidencePattern: '"httpOnly":false',
    description: 'Cookie without HttpOnly flag',
  },

  // ── mixed-content ─────────────────────────────────────
  {
    fixture: 'mixed-content',
    ruleId: 'sec.mixed-content',
    severity: 'high',
    evidencePattern: '"src":"http://',
    description: 'HTTP asset on HTTPS-flagged page',
  },

  // ── broken-link ───────────────────────────────────────
  {
    fixture: 'broken-link',
    ruleId: 'seo.link.broken',
    severity: 'medium',
    evidencePattern: '"statusCode":404',
    description: 'Link returns 404',
  },

  // ── perf-image ────────────────────────────────────────
  {
    fixture: 'perf-image',
    ruleId: 'perf.image.oversized',
    severity: 'medium',
    evidencePattern: '"naturalWidth"',
    description: 'Image natural size much larger than rendered size',
  },

  // ── ux-forms ──────────────────────────────────────────
  {
    fixture: 'ux-forms',
    ruleId: 'a11y.form-label.missing',
    severity: 'high',
    evidencePattern: '"hasLabel":false',
    description: 'Form inputs without associated labels',
  },

  // ── ecommerce-issues (Phase 5) ────────────────────────
  {
    fixture: 'ecommerce-issues',
    ruleId: 'ecommerce.product-schema.missing',
    severity: 'medium',
    evidencePattern: 'add-to-cart',
    description: 'Product-like page without Product structured data',
  },
  {
    fixture: 'ecommerce-issues',
    ruleId: 'ecommerce.checkout.insecure',
    severity: 'high',
    evidencePattern: 'http://example.com/checkout',
    description: 'Checkout link over plain HTTP',
  },
  {
    fixture: 'ecommerce-issues',
    ruleId: 'ecommerce.policy-links.missing',
    severity: 'low',
    evidencePattern: 'shipping/delivery policy',
    description: 'No shipping/returns policy links on commerce site',
  },
  // ecommerce-clean and non-commerce-blog must produce ZERO
  // e-commerce findings (asserted in analyzer tests).
];
