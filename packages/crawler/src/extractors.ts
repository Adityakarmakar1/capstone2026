import type { Page as PlaywrightPage } from 'playwright';

/**
 * Per-page capture extractors.
 * Each extractor returns an observation payload that gets stored as a PageObservation.
 */

// ─── Meta ────────────────────────────────────────────────

export async function extractMeta(page: PlaywrightPage) {
  return page.evaluate(() => {
    const getMeta = (name: string) => {
      const el = document.querySelector(`meta[name="${name}"], meta[property="${name}"]`);
      return el?.getAttribute('content') || null;
    };

    const canonical = document.querySelector('link[rel="canonical"]');

    return {
      title: document.title || null,
      description: getMeta('description'),
      keywords: getMeta('keywords'),
      ogTitle: getMeta('og:title'),
      ogDescription: getMeta('og:description'),
      ogImage: getMeta('og:image'),
      ogType: getMeta('og:type'),
      ogUrl: getMeta('og:url'),
      twitterCard: getMeta('twitter:card'),
      twitterTitle: getMeta('twitter:title'),
      twitterDescription: getMeta('twitter:description'),
      canonical: canonical?.getAttribute('href') || null,
      viewport: getMeta('viewport'),
      robots: getMeta('robots'),
      charset: document.characterSet || null,
      lang: document.documentElement.lang || null,
    };
  });
}

// ─── Headings ────────────────────────────────────────────

export async function extractHeadings(page: PlaywrightPage) {
  return page.evaluate(() => {
    const headings: Array<{ level: number; text: string }> = [];
    document.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((el) => {
      headings.push({
        level: parseInt(el.tagName[1]),
        text: (el.textContent || '').trim().slice(0, 500),
      });
    });
    return { headings };
  });
}

// ─── Links ───────────────────────────────────────────────

export async function extractLinks(page: PlaywrightPage, maxLinks: number = 500) {
  return page.evaluate((max) => {
    const links: Array<{
      href: string;
      text: string;
      rel: string | null;
      isExternal: boolean;
    }> = [];

    const currentOrigin = window.location.origin;
    const anchors = document.querySelectorAll('a[href]');

    for (let i = 0; i < Math.min(anchors.length, max); i++) {
      const a = anchors[i] as HTMLAnchorElement;
      let isExternal = false;
      try {
        const url = new URL(a.href);
        isExternal = url.origin !== currentOrigin;
      } catch { /* skip */ }

      links.push({
        href: a.href,
        text: (a.textContent || '').trim().slice(0, 200),
        rel: a.getAttribute('rel'),
        isExternal,
      });
    }

    return { links, totalFound: anchors.length, capped: anchors.length > max };
  }, maxLinks);
}

// ─── Images ──────────────────────────────────────────────

export async function extractImages(page: PlaywrightPage) {
  return page.evaluate(() => {
    const images: Array<{
      src: string;
      alt: string | null;
      naturalWidth: number;
      naturalHeight: number;
      renderedWidth: number;
      renderedHeight: number;
      loading: string | null;
    }> = [];

    document.querySelectorAll('img').forEach((img) => {
      images.push({
        src: img.src,
        alt: img.getAttribute('alt'),
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        renderedWidth: img.clientWidth,
        renderedHeight: img.clientHeight,
        loading: img.getAttribute('loading'),
      });
    });

    return { images };
  });
}

// ─── Forms ───────────────────────────────────────────────

export async function extractForms(page: PlaywrightPage) {
  return page.evaluate(() => {
    const forms: Array<{
      action: string;
      method: string;
      inputs: Array<{
        type: string;
        name: string | null;
        id: string | null;
        hasLabel: boolean;
        autocomplete: string | null;
        required: boolean;
      }>;
    }> = [];

    document.querySelectorAll('form').forEach((form) => {
      const inputs: typeof forms[0]['inputs'] = [];

      form.querySelectorAll('input, select, textarea').forEach((input) => {
        const el = input as HTMLInputElement;
        const id = el.id;
        const hasLabel = !!(
          id && document.querySelector(`label[for="${id}"]`) ||
          el.closest('label') ||
          el.getAttribute('aria-label') ||
          el.getAttribute('aria-labelledby')
        );

        inputs.push({
          type: el.type || el.tagName.toLowerCase(),
          name: el.name || null,
          id: id || null,
          hasLabel,
          autocomplete: el.getAttribute('autocomplete'),
          required: el.required,
        });
      });

      forms.push({
        action: form.action,
        method: (form.method || 'GET').toUpperCase(),
        inputs,
      });
    });

    return { forms };
  });
}

// ─── Scripts ─────────────────────────────────────────────

export async function extractScripts(page: PlaywrightPage) {
  return page.evaluate(() => {
    const scripts: Array<{
      src: string | null;
      isInline: boolean;
      async: boolean;
      defer: boolean;
      type: string | null;
    }> = [];

    document.querySelectorAll('script').forEach((script) => {
      scripts.push({
        src: script.src || null,
        isInline: !script.src,
        async: script.async,
        defer: script.defer,
        type: script.getAttribute('type'),
      });
    });

    return { scripts };
  });
}

// ─── Stylesheets ─────────────────────────────────────────

export async function extractStylesheets(page: PlaywrightPage) {
  return page.evaluate(() => {
    const stylesheets: Array<{
      href: string | null;
      rel: string;
      media: string | null;
    }> = [];

    document.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
      stylesheets.push({
        href: (link as HTMLLinkElement).href || null,
        rel: link.getAttribute('rel') || 'stylesheet',
        media: link.getAttribute('media'),
      });
    });

    return { stylesheets, inlineStyleCount: document.querySelectorAll('style').length };
  });
}
