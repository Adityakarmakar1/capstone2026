import {
  Category,
  ObservationType,
  PageStatus,
  Severity,
  type Rule,
  type RuleContext,
  type RuleFindingInput,
} from '@siteiq/shared';
import { buildFinding, getHeader, getPageObservation } from '../helpers.js';

// ─── 1. Missing or Weak CSP ──────────────────────────────
export const cspRule: Rule = {
  metadata: {
    id: 'sec.csp.missing',
    name: 'Missing Content-Security-Policy header',
    category: Category.SECURITY,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Content-Security-Policy (CSP) mitigates Cross-Site Scripting (XSS) and data injection attacks by restricting allowed script, style, and resource origins.',
    remediation: 'Configure a strict Content-Security-Policy response header restricting default-src and script-src.',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/CSP',
    codeExample: "Content-Security-Policy: default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self';",
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.RESPONSE_HEADERS);
      if (!obs) continue;
      const headers = obs.payload.headers as Record<string, unknown>;
      const csp = getHeader(headers, 'content-security-policy');
      if (!csp) {
        out.push(buildFinding(this.metadata, {
          description: `Response for ${page.url} is missing a content-security-policy header.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.RESPONSE_HEADERS,
            excerpt: 'Missing header: content-security-policy',
            data: { missingHeader: 'content-security-policy' },
          },
          page,
          fingerprintKey: 'site:missing-csp',
        }));
      } else if (/unsafe-inline|unsafe-eval|\*/i.test(csp)) {
        out.push(buildFinding(this.metadata, {
          severity: Severity.MEDIUM,
          title: 'Weak Content-Security-Policy directives',
          description: `CSP on ${page.url} allows unsafe directives (unsafe-inline, unsafe-eval, or wildcard *).`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.RESPONSE_HEADERS,
            excerpt: csp.slice(0, 200),
            data: { csp },
          },
          page,
          fingerprintKey: `weak-csp:${csp.slice(0, 80)}`,
        }));
      }
    }
    return out;
  },
};

// ─── 2. Security Headers (HSTS, XFO, XCTO, Referrer-Policy) ──
export const securityHeadersRule: Rule = {
  metadata: {
    id: 'sec.headers.hardening',
    name: 'Missing HTTP security headers',
    category: Category.SECURITY,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Standard HTTP security headers defend against clickjacking, MIME-sniffing, protocol downgrade, and referrer leaks.',
    remediation: 'Add Strict-Transport-Security (HTTPS), X-Frame-Options (or CSP frame-ancestors), X-Content-Type-Options: nosniff, and Referrer-Policy.',
    docsUrl: 'https://owasp.org/www-project-secure-headers/',
    codeExample: 'X-Content-Type-Options: nosniff\nX-Frame-Options: DENY\nReferrer-Policy: strict-origin-when-cross-origin',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.RESPONSE_HEADERS);
      if (!obs) continue;
      const headers = obs.payload.headers as Record<string, unknown>;
      const csp = getHeader(headers, 'content-security-policy') || '';

      if (page.url.startsWith('https://') && !getHeader(headers, 'strict-transport-security')) {
        out.push(buildFinding(this.metadata, {
          title: 'Missing Strict-Transport-Security (HSTS) header',
          description: `HTTPS page ${page.url} does not send a Strict-Transport-Security header.`,
          evidence: { observationId: obs.id, type: ObservationType.RESPONSE_HEADERS, excerpt: 'Missing strict-transport-security', data: { missingHeader: 'strict-transport-security' } },
          page,
          fingerprintKey: 'site:missing-hsts',
        }));
      }

      if (!getHeader(headers, 'x-frame-options') && !/frame-ancestors/i.test(csp)) {
        out.push(buildFinding(this.metadata, {
          title: 'Missing clickjacking protection (X-Frame-Options / frame-ancestors)',
          description: `Page ${page.url} lacks X-Frame-Options and CSP frame-ancestors.`,
          evidence: { observationId: obs.id, type: ObservationType.RESPONSE_HEADERS, excerpt: 'Missing x-frame-options', data: { missingHeader: 'x-frame-options' } },
          page,
          fingerprintKey: 'site:missing-xfo',
        }));
      }

      if ((getHeader(headers, 'x-content-type-options') || '').toLowerCase() !== 'nosniff') {
        out.push(buildFinding(this.metadata, {
          severity: Severity.LOW,
          title: 'Missing X-Content-Type-Options: nosniff',
          description: `Page ${page.url} does not set X-Content-Type-Options: nosniff.`,
          evidence: { observationId: obs.id, type: ObservationType.RESPONSE_HEADERS, excerpt: 'Missing x-content-type-options', data: { missingHeader: 'x-content-type-options' } },
          page,
          fingerprintKey: 'site:missing-xcto',
        }));
      }

      if (!getHeader(headers, 'referrer-policy')) {
        out.push(buildFinding(this.metadata, {
          severity: Severity.LOW,
          title: 'Missing Referrer-Policy header',
          description: `Page ${page.url} does not set a Referrer-Policy header.`,
          evidence: { observationId: obs.id, type: ObservationType.RESPONSE_HEADERS, excerpt: 'Missing referrer-policy', data: { missingHeader: 'referrer-policy' } },
          page,
          fingerprintKey: 'site:missing-referrer-policy',
        }));
      }

      const xPoweredBy = getHeader(headers, 'x-powered-by');
      if (xPoweredBy) {
        out.push(buildFinding(this.metadata, {
          severity: Severity.INFO,
          title: 'Server technology leaked via X-Powered-By',
          description: `Response exposes X-Powered-By: ${xPoweredBy}.`,
          evidence: { observationId: obs.id, type: ObservationType.RESPONSE_HEADERS, excerpt: `X-Powered-By: ${xPoweredBy}`, data: { xPoweredBy } },
          page,
          fingerprintKey: `site:server-leak:${xPoweredBy}`,
        }));
      }
    }
    return out;
  },
};

// ─── 3. Insecure Cookies (no Secure / no HttpOnly / SameSite) ──
export const insecureCookiesRule: Rule = {
  metadata: {
    id: 'sec.cookie.insecure',
    name: 'Cookie missing Secure flag',
    category: Category.SECURITY,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Cookies without the Secure flag can be transmitted over unencrypted HTTP connections and intercepted.',
    remediation: 'Set the Secure attribute on all cookies (especially session and auth cookies).',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Cookies#restrict_access_to_cookies',
    codeExample: 'Set-Cookie: session=...; Path=/; Secure; HttpOnly; SameSite=Lax',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.COOKIES);
      if (!obs) continue;
      const cookies = (obs.payload.cookies as Array<{ name: string; domain: string; secure: boolean; httpOnly: boolean; sameSite?: string }>) ?? [];

      for (const c of cookies) {
        if (!c.secure) {
          out.push(buildFinding(this.metadata, {
            description: `Cookie "${c.name}" (${c.domain}) does not have the Secure flag set.`,
            evidence: {
              observationId: obs.id,
              type: ObservationType.COOKIES,
              excerpt: `Cookie ${c.name}: secure=false`,
              data: { name: c.name, domain: c.domain, secure: false },
            },
            page,
            fingerprintKey: `cookie-insecure:${c.name}:${c.domain}`,
          }));
        }
      }
    }
    return out;
  },
};

export const noHttpOnlyCookiesRule: Rule = {
  metadata: {
    id: 'sec.cookie.no-httponly',
    name: 'Cookie missing HttpOnly flag',
    category: Category.SECURITY,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'Cookies without HttpOnly can be read by client-side JavaScript, making session hijacking trivial if XSS occurs.',
    remediation: 'Set the HttpOnly flag on session and sensitive cookies.',
    docsUrl: 'https://owasp.org/www-community/HttpOnly',
    codeExample: 'Set-Cookie: session=...; Path=/; Secure; HttpOnly; SameSite=Lax',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.COOKIES);
      if (!obs) continue;
      const cookies = (obs.payload.cookies as Array<{ name: string; domain: string; secure: boolean; httpOnly: boolean; sameSite?: string }>) ?? [];

      for (const c of cookies) {
        if (!c.httpOnly) {
          out.push(buildFinding(this.metadata, {
            description: `Cookie "${c.name}" (${c.domain}) does not have the HttpOnly flag set.`,
            evidence: {
              observationId: obs.id,
              type: ObservationType.COOKIES,
              excerpt: `Cookie ${c.name}: httpOnly=false`,
              data: { name: c.name, domain: c.domain, httpOnly: false },
            },
            page,
            fingerprintKey: `cookie-no-httponly:${c.name}:${c.domain}`,
          }));
        }
      }
    }
    return out;
  },
};

// ─── 4. Mixed Content ────────────────────────────────────
export const mixedContentRule: Rule = {
  metadata: {
    id: 'sec.mixed-content',
    name: 'Insecure HTTP subresource (mixed content)',
    category: Category.SECURITY,
    defaultSeverity: Severity.HIGH,
    rationale: 'Loading scripts, stylesheets, or images over unencrypted HTTP exposes users to tampering and eavesdropping.',
    remediation: 'Serve all subresources (scripts, stylesheets, images) over HTTPS.',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/Security/Mixed_content',
    codeExample: '<img src="https://cdn.example.com/image.jpg" alt="..." />',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;

      let pageOrigin = '';
      try {
        pageOrigin = new URL(page.url).origin;
      } catch { /* ignore */ }
      const isHttpsPage = page.url.startsWith('https://');

      const flagAsset = (src: string | null | undefined, kind: string, obsId: string, obsType: ObservationType) => {
        if (!src || !src.startsWith('http://')) return;
        let isExternal = false;
        try {
          isExternal = new URL(src).origin !== pageOrigin;
        } catch { /* ignore */ }
        if (!isHttpsPage && !isExternal) return;

        out.push(buildFinding(this.metadata, {
          description: `Page ${page.url} references insecure HTTP ${kind}: ${src}.`,
          evidence: {
            observationId: obsId,
            type: obsType,
            excerpt: src,
            data: { kind, src },
          },
          page,
          fingerprintKey: `mixed-content:${src}`,
        }));
      };

      const imgObs = getPageObservation(page, ObservationType.IMAGES);
      if (imgObs) {
        const images = (imgObs.payload.images as Array<{ src: string }>) ?? [];
        for (const img of images) flagAsset(img.src, 'image', imgObs.id, ObservationType.IMAGES);
      }

      const scriptObs = getPageObservation(page, ObservationType.SCRIPTS);
      if (scriptObs) {
        const scripts = (scriptObs.payload.scripts as Array<{ src: string | null }>) ?? [];
        for (const s of scripts) flagAsset(s.src, 'script', scriptObs.id, ObservationType.SCRIPTS);
      }

      const cssObs = getPageObservation(page, ObservationType.STYLESHEETS);
      if (cssObs) {
        const sheets = (cssObs.payload.stylesheets as Array<{ href: string | null }>) ?? [];
        for (const st of sheets) flagAsset(st.href, 'stylesheet', cssObs.id, ObservationType.STYLESHEETS);
      }
    }
    return out;
  },
};

// ─── 5. Insecure Forms & Password Fields ─────────────────
export const insecureFormsRule: Rule = {
  metadata: {
    id: 'sec.form.insecure',
    name: 'Form submits over HTTP or contains password on non-HTTPS page',
    category: Category.SECURITY,
    defaultSeverity: Severity.HIGH,
    rationale: 'Submitting credentials or form data over plain HTTP exposes user input in cleartext on the network.',
    remediation: 'Serve pages with forms over HTTPS and ensure form action URLs use https://.',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/Security/Insecure_passwords',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.FORMS);
      if (!obs) continue;
      const forms = (obs.payload.forms as Array<{ action: string; method: string; inputs: Array<{ type: string }> }>) ?? [];

      for (const form of forms) {
        const hasPassword = form.inputs?.some((i) => i.type === 'password');
        const postsToHttp = form.action?.startsWith('http://') && page.url.startsWith('https://');
        if (postsToHttp || (hasPassword && !page.url.startsWith('https://') && !page.url.startsWith('http://127.0.0.1'))) {
          out.push(buildFinding(this.metadata, {
            description: `Form on ${page.url} (${form.method} ${form.action || 'self'}) transmits data insecurely.`,
            evidence: {
              observationId: obs.id,
              type: ObservationType.FORMS,
              excerpt: `<form method="${form.method}" action="${form.action}">`,
              data: { action: form.action, method: form.method, hasPassword },
            },
            page,
            fingerprintKey: `insecure-form:${form.action || page.url}`,
          }));
        }
      }
    }
    return out;
  },
};

// ─── 6. Third-party Scripts Without SRI ──────────────────
export const thirdPartySriRule: Rule = {
  metadata: {
    id: 'sec.scripts.no-sri',
    name: 'External third-party scripts loaded',
    category: Category.SECURITY,
    defaultSeverity: Severity.INFO,
    rationale: 'Third-party scripts execute with full DOM privileges; compromising a third-party CDN compromises your site.',
    remediation: 'Host critical scripts on your own origin or add Subresource Integrity (integrity="sha384-...") + crossorigin="anonymous".',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/Security/Subresource_Integrity',
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.SCRIPTS);
      if (!obs) continue;
      let pageOrigin = '';
      try {
        pageOrigin = new URL(page.url).origin;
      } catch { /* ignore */ }

      const scripts = (obs.payload.scripts as Array<{ src: string | null }>) ?? [];
      const thirdParty = scripts.filter((s) => {
        if (!s.src) return false;
        try {
          return new URL(s.src).origin !== pageOrigin;
        } catch {
          return false;
        }
      });

      if (thirdParty.length > 0) {
        out.push(buildFinding(this.metadata, {
          description: `${thirdParty.length} third-party script(s) loaded on ${page.url}.`,
          evidence: {
            observationId: obs.id,
            type: ObservationType.SCRIPTS,
            excerpt: thirdParty.slice(0, 3).map((s) => s.src).join(', '),
            data: { count: thirdParty.length, scripts: thirdParty.slice(0, 5).map((s) => s.src) },
          },
          page,
          fingerprintKey: `third-party-scripts:${thirdParty[0].src}`,
        }));
      }
    }
    return out;
  },
};

export const securityRules: Rule[] = [
  cspRule,
  securityHeadersRule,
  insecureCookiesRule,
  noHttpOnlyCookiesRule,
  mixedContentRule,
  insecureFormsRule,
  thirdPartySriRule,
];
