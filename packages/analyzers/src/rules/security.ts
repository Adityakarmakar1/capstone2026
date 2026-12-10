import {
  Category,
  ConfidenceClass,
  ObservationType,
  PageStatus,
  Severity,
  type Rule,
  type RuleContext,
  type RuleFindingInput,
} from '@siteiq/shared';
import { buildFinding, getHeader, getPageObservation, getSiteObservation } from '../helpers.js';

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
    owasp: { wstg: ['WSTG-CLNT-01'], asvs: ['ASVS-14.4'] },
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
    remediation: 'Add Strict-Transport-Security (HTTPS), X-Frame-Options (or CSP frame-ancestors), X-Content-Type-Options: nosniff, Referrer-Policy, and Permissions-Policy.',
    docsUrl: 'https://owasp.org/www-project-secure-headers/',
    codeExample: 'X-Content-Type-Options: nosniff\nX-Frame-Options: DENY\nReferrer-Policy: strict-origin-when-cross-origin\nPermissions-Policy: camera=(), microphone=(), geolocation=()',
    owasp: { wstg: ['WSTG-CONF-07', 'WSTG-CLNT-09'], asvs: ['ASVS-14.4'] },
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

      if (!getHeader(headers, 'permissions-policy')) {
        out.push(buildFinding(this.metadata, {
          severity: Severity.LOW,
          title: 'Missing Permissions-Policy header',
          description: `Page ${page.url} does not set a Permissions-Policy header restricting powerful browser features.`,
          evidence: { observationId: obs.id, type: ObservationType.RESPONSE_HEADERS, excerpt: 'Missing permissions-policy', data: { missingHeader: 'permissions-policy' } },
          page,
          fingerprintKey: 'site:missing-permissions-policy',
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
    owasp: { wstg: ['WSTG-SESS-02'], asvs: ['ASVS-3.4'] },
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
    owasp: { wstg: ['WSTG-SESS-02'], asvs: ['ASVS-3.4'] },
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
    owasp: { wstg: ['WSTG-CRYP-03'], asvs: ['ASVS-9.1', 'ASVS-14.4'] },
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
    owasp: { wstg: ['WSTG-CRYP-03'], asvs: ['ASVS-9.1'] },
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
    name: 'Third-party scripts without Subresource Integrity',
    category: Category.SECURITY,
    defaultSeverity: Severity.LOW,
    rationale: 'Third-party scripts execute with full DOM privileges; compromising a third-party CDN compromises your site.',
    remediation: 'Host critical scripts on your own origin or add Subresource Integrity (integrity="sha384-...") + crossorigin="anonymous".',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/Security/Subresource_Integrity',
    owasp: { wstg: ['WSTG-CLNT-06'], asvs: ['ASVS-14.2'] },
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

      const scripts = (obs.payload.scripts as Array<{ src: string | null; integrity?: string | null }>) ?? [];
      const thirdParty = scripts.filter((s) => {
        if (!s.src || s.integrity) return false;
        try {
          return new URL(s.src).origin !== pageOrigin;
        } catch {
          return false;
        }
      });

      if (thirdParty.length > 0) {
        out.push(buildFinding(this.metadata, {
          description: `${thirdParty.length} third-party script(s) loaded without an integrity attribute on ${page.url}.`,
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

// ─── 7. Cookie SameSite ──────────────────────────────────
export const cookieSameSiteRule: Rule = {
  metadata: {
    id: 'sec.cookie.samesite',
    name: 'Cookie SameSite attribute missing or unsafe',
    category: Category.SECURITY,
    defaultSeverity: Severity.MEDIUM,
    rationale: 'SameSite controls whether cookies ride along on cross-site requests; SameSite=None without Secure is rejected by browsers and weakens CSRF defence.',
    remediation: 'Set SameSite=Lax (or Strict for sensitive cookies); use SameSite=None only with Secure when cross-site sending is required.',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Cookies#samesite',
    codeExample: 'Set-Cookie: session=...; Path=/; Secure; HttpOnly; SameSite=Lax',
    owasp: { wstg: ['WSTG-SESS-02', 'WSTG-SESS-05'], asvs: ['ASVS-3.4'] },
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const out: RuleFindingInput[] = [];
    for (const page of ctx.pages) {
      if (page.status !== PageStatus.OK) continue;
      const obs = getPageObservation(page, ObservationType.COOKIES);
      if (!obs) continue;
      const cookies = (obs.payload.cookies as Array<{ name: string; domain: string; secure: boolean; sameSite?: string }>) ?? [];

      for (const c of cookies) {
        const sameSite = (c.sameSite ?? '').trim();
        if (/^none$/i.test(sameSite) && !c.secure) {
          out.push(buildFinding(this.metadata, {
            severity: Severity.HIGH,
            title: 'Cookie SameSite=None without Secure',
            description: `Cookie "${c.name}" (${c.domain}) sets SameSite=None without the Secure flag.`,
            evidence: {
              observationId: obs.id,
              type: ObservationType.COOKIES,
              excerpt: `Cookie ${c.name}: sameSite=None, secure=false`,
              data: { name: c.name, domain: c.domain, sameSite, secure: false },
            },
            page,
            fingerprintKey: `cookie-samesite-none-insecure:${c.name}:${c.domain}`,
          }));
        } else if (!sameSite) {
          // Browsers default to Lax, so this is potential, not confirmed.
          out.push(buildFinding(this.metadata, {
            severity: Severity.LOW,
            confidence: 0.6,
            confidenceClass: ConfidenceClass.POTENTIAL,
            title: 'Cookie without explicit SameSite attribute',
            description: `Cookie "${c.name}" (${c.domain}) does not declare SameSite; behaviour depends on the browser default.`,
            evidence: {
              observationId: obs.id,
              type: ObservationType.COOKIES,
              excerpt: `Cookie ${c.name}: sameSite not set`,
              data: { name: c.name, domain: c.domain, sameSite: null },
            },
            page,
            fingerprintKey: `cookie-samesite-missing:${c.name}:${c.domain}`,
          }));
        }
      }
    }
    return out;
  },
};

// ─── 8. TLS certificate & protocol ───────────────────────
interface TlsPayload {
  host?: string;
  connected?: boolean;
  error?: string | null;
  authorized?: boolean | null;
  authorizationError?: string | null;
  hostnameMatches?: boolean | null;
  protocol?: string | null;
  cipher?: string | null;
  certificate?: {
    subject?: string | null;
    issuer?: string | null;
    subjectAltName?: string | null;
    validFrom?: string | null;
    validTo?: string | null;
    daysRemaining?: number | null;
    selfSigned?: boolean;
  } | null;
}

export const tlsCertificateRule: Rule = {
  metadata: {
    id: 'sec.tls.certificate',
    name: 'TLS certificate or protocol problem',
    category: Category.SECURITY,
    defaultSeverity: Severity.HIGH,
    rationale: 'Expired, mismatched, untrusted or weak-protocol TLS breaks the confidentiality and authenticity guarantees users expect from HTTPS. Issuer identity alone is never treated as a verdict.',
    remediation: 'Serve a CA-issued certificate matching the hostname, renew before expiry, and disable protocols below TLS 1.2.',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/Security/Transport_Layer_Security',
    owasp: { wstg: ['WSTG-CRYP-01'], asvs: ['ASVS-9.1'] },
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const obs = getSiteObservation(ctx, ObservationType.TLS);
    if (!obs) return [];
    const payload = obs.payload as TlsPayload;
    const out: RuleFindingInput[] = [];
    const host = payload.host ?? ctx.targetUrl;
    const cert = payload.certificate ?? null;
    const evidence = (excerpt: string, data: Record<string, unknown>) => ({
      observationId: obs.id,
      type: ObservationType.TLS,
      excerpt,
      data,
    });

    if (!payload.connected) {
      if (ctx.targetUrl.startsWith('https://')) {
        out.push(buildFinding(this.metadata, {
          confidence: 0.8,
          confidenceClass: ConfidenceClass.STRONG_EVIDENCE,
          title: 'TLS handshake failed',
          description: `Could not complete a TLS handshake with ${host}: ${payload.error ?? 'unknown error'}.`,
          evidence: evidence(payload.error ?? 'TLS handshake failed', { host, error: payload.error ?? null }),
          fingerprintKey: `tls-handshake-failed:${host}`,
        }));
      }
      return out;
    }

    if (cert?.daysRemaining != null && cert.daysRemaining < 0) {
      out.push(buildFinding(this.metadata, {
        severity: Severity.CRITICAL,
        title: 'TLS certificate expired',
        description: `Certificate for ${host} expired on ${cert.validTo} (${Math.abs(cert.daysRemaining)} day(s) ago).`,
        evidence: evidence(`validTo ${cert.validTo}`, { host, validTo: cert.validTo, daysRemaining: cert.daysRemaining, issuer: cert.issuer }),
        fingerprintKey: `tls-expired:${host}`,
      }));
    } else if (cert?.daysRemaining != null && cert.daysRemaining <= 30) {
      out.push(buildFinding(this.metadata, {
        severity: cert.daysRemaining <= 7 ? Severity.HIGH : Severity.MEDIUM,
        title: 'TLS certificate expiring soon',
        description: `Certificate for ${host} expires on ${cert.validTo} (${cert.daysRemaining} day(s) remaining).`,
        evidence: evidence(`validTo ${cert.validTo}`, { host, validTo: cert.validTo, daysRemaining: cert.daysRemaining, issuer: cert.issuer }),
        fingerprintKey: `tls-expiring:${host}`,
      }));
    }

    if (payload.hostnameMatches === false) {
      out.push(buildFinding(this.metadata, {
        severity: Severity.CRITICAL,
        title: 'TLS certificate hostname mismatch',
        description: `Certificate presented by ${host} does not cover that hostname (subject: ${cert?.subject ?? 'unknown'}, SAN: ${cert?.subjectAltName ?? 'none'}).`,
        evidence: evidence(`SAN ${cert?.subjectAltName ?? 'none'}`, { host, subject: cert?.subject, subjectAltName: cert?.subjectAltName }),
        fingerprintKey: `tls-hostname-mismatch:${host}`,
      }));
    }

    if (payload.authorized === false) {
      out.push(buildFinding(this.metadata, {
        title: cert?.selfSigned ? 'Self-signed TLS certificate' : 'TLS certificate not trusted',
        description: `Certificate chain for ${host} did not validate${payload.authorizationError ? `: ${payload.authorizationError}` : ''}.`,
        evidence: evidence(payload.authorizationError ?? 'unauthorized', { host, issuer: cert?.issuer, selfSigned: !!cert?.selfSigned }),
        fingerprintKey: `tls-untrusted:${host}`,
      }));
    }

    if (payload.protocol && /^(SSLv|TLSv1(\.0|\.1)?$)/i.test(payload.protocol.trim())) {
      out.push(buildFinding(this.metadata, {
        title: 'Weak TLS protocol negotiated',
        description: `${host} negotiated ${payload.protocol}; TLS 1.2 or higher is required.`,
        evidence: evidence(`protocol ${payload.protocol}`, { host, protocol: payload.protocol, cipher: payload.cipher }),
        fingerprintKey: `tls-weak-protocol:${host}:${payload.protocol}`,
      }));
    }

    return out;
  },
};

// ─── 9. HTTP -> HTTPS transport ──────────────────────────
interface TransportPayload {
  checkedUrl?: string;
  targetProtocol?: string;
  statusCode?: number | null;
  location?: string | null;
  redirectsToHttps?: boolean;
  servesOverHttp?: boolean;
  error?: string | null;
}

export const httpsRedirectRule: Rule = {
  metadata: {
    id: 'sec.transport.https-redirect',
    name: 'Site serves content over plain HTTP',
    category: Category.SECURITY,
    defaultSeverity: Severity.HIGH,
    rationale: 'Serving pages over HTTP exposes traffic to interception and tampering; HTTP should only redirect to HTTPS.',
    remediation: 'Redirect all HTTP requests to the HTTPS equivalent (301) and enable HSTS once HTTPS is enforced everywhere.',
    docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Strict-Transport-Security',
    owasp: { wstg: ['WSTG-CONF-07', 'WSTG-CRYP-03'], asvs: ['ASVS-9.1', 'ASVS-14.4'] },
  },
  evaluate(ctx: RuleContext): RuleFindingInput[] {
    const obs = getSiteObservation(ctx, ObservationType.TRANSPORT);
    if (!obs) return [];
    const payload = obs.payload as TransportPayload;
    if (!payload.servesOverHttp || payload.redirectsToHttps) return [];

    const targetIsHttps = payload.targetProtocol === 'https' || ctx.targetUrl.startsWith('https://');
    return [buildFinding(this.metadata, {
      severity: targetIsHttps ? Severity.MEDIUM : Severity.HIGH,
      title: targetIsHttps ? 'HTTP version does not redirect to HTTPS' : 'Site is served over HTTP without HTTPS redirect',
      description: `${payload.checkedUrl ?? ctx.targetUrl} returned HTTP ${payload.statusCode} instead of redirecting to HTTPS.`,
      evidence: {
        observationId: obs.id,
        type: ObservationType.TRANSPORT,
        excerpt: `${payload.checkedUrl} -> ${payload.statusCode}`,
        data: { checkedUrl: payload.checkedUrl, statusCode: payload.statusCode, location: payload.location ?? null },
      },
      fingerprintKey: `http-no-https-redirect:${payload.checkedUrl ?? ctx.targetUrl}`,
    })];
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
  cookieSameSiteRule,
  tlsCertificateRule,
  httpsRedirectRule,
];
