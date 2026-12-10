import type { Page as PlaywrightPage } from 'playwright';

/**
 * Per-page capture extractors.
 * Each extractor returns an observation payload that gets stored as a PageObservation.
 */

// ─── Meta ────────────────────────────────────────────────

export async function extractMeta(page: PlaywrightPage) {
  return page.evaluate(() => {
    const metaValues: Record<string, string | null> = {};
    for (const name of [
      'description',
      'keywords',
      'og:title',
      'og:description',
      'og:image',
      'og:type',
      'og:url',
      'twitter:card',
      'twitter:title',
      'twitter:description',
      'viewport',
      'robots',
    ]) {
      const el = document.querySelector(`meta[name="${name}"], meta[property="${name}"]`);
      metaValues[name] = el?.getAttribute('content') || null;
    }

    const canonical = document.querySelector('link[rel="canonical"]');

    return {
      title: document.title || null,
      description: metaValues['description'],
      keywords: metaValues['keywords'],
      ogTitle: metaValues['og:title'],
      ogDescription: metaValues['og:description'],
      ogImage: metaValues['og:image'],
      ogType: metaValues['og:type'],
      ogUrl: metaValues['og:url'],
      twitterCard: metaValues['twitter:card'],
      twitterTitle: metaValues['twitter:title'],
      twitterDescription: metaValues['twitter:description'],
      canonical: canonical?.getAttribute('href') || null,
      viewport: metaValues['viewport'],
      robots: metaValues['robots'],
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
      integrity: string | null;
      crossorigin: string | null;
    }> = [];

    document.querySelectorAll('script').forEach((script) => {
      scripts.push({
        src: script.src || null,
        isInline: !script.src,
        async: script.async,
        defer: script.defer,
        type: script.getAttribute('type'),
        integrity: script.getAttribute('integrity'),
        crossorigin: script.getAttribute('crossorigin'),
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


// ─── Content ────────────────────────────────────────────

/**
 * Visible-text statistics for content rules. Stores aggregates and a short
 * hash-friendly sample only — never the full page text.
 */
export async function extractContent(page: PlaywrightPage) {
  return page.evaluate(() => {
    const clone = document.body ? (document.body.cloneNode(true) as HTMLElement) : null;
    if (clone) {
      clone.querySelectorAll('script, style, noscript, svg, nav, header, footer').forEach((el) => el.remove());
    }
    const text = (clone?.innerText || '').replace(/\s+/g, ' ').trim();
    const words = text ? text.split(' ').filter(Boolean) : [];
    const sentences = text.split(/[.!?]+/).map((s) => s.trim()).filter((s) => s.length > 0);
    const longSentences = sentences.filter((s) => s.split(' ').length > 35).length;
    const paragraphs = Array.from(document.querySelectorAll('p'))
      .map((p) => (p.textContent || '').trim())
      .filter((p) => p.length > 0);
    const htmlBytes = document.documentElement.outerHTML.length;
    // Simple deterministic hash of normalized text for duplicate-content checks.
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
    }
    return {
      wordCount: words.length,
      characterCount: text.length,
      sentenceCount: sentences.length,
      averageSentenceWords: sentences.length ? Math.round((words.length / sentences.length) * 10) / 10 : 0,
      longSentenceCount: longSentences,
      paragraphCount: paragraphs.length,
      textToHtmlRatio: htmlBytes ? Math.round((text.length / htmlBytes) * 1000) / 1000 : 0,
      textHash: text ? `h${(hash >>> 0).toString(16)}:${words.length}` : null,
      sample: text.slice(0, 240),
    };
  });
}

// ─── UX signals ─────────────────────────────────────────

/**
 * Layout/interaction signals measurable from the rendered page:
 * horizontal overflow, small tap targets, tiny body text.
 */
export async function extractUx(page: PlaywrightPage) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const viewportWidth = window.innerWidth;
    const scrollWidth = Math.max(doc.scrollWidth, document.body?.scrollWidth || 0);
    const interactive = Array.from(
      document.querySelectorAll('a[href], button, input, select, textarea, [role="button"]')
    ) as HTMLElement[];
    let smallTapTargets = 0;
    const smallExamples: string[] = [];
    for (const el of interactive) {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) continue;
      // WCAG 2.5.8 minimum target size is 24x24 CSS px.
      if (rect.width < 24 || rect.height < 24) {
        smallTapTargets++;
        if (smallExamples.length < 5) {
          smallExamples.push(
            `${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40)}" ${Math.round(rect.width)}x${Math.round(rect.height)}`
          );
        }
      }
    }
    const bodyFontSize = document.body ? parseFloat(window.getComputedStyle(document.body).fontSize) : null;
    return {
      viewportWidth,
      scrollWidth,
      hasHorizontalOverflow: scrollWidth > viewportWidth + 1,
      interactiveCount: interactive.length,
      smallTapTargetCount: smallTapTargets,
      smallTapTargetExamples: smallExamples,
      bodyFontSizePx: bodyFontSize,
    };
  });
}

// ─── E-commerce raw signals (Phase 5) ───────────────────

/**
 * Bounded raw commerce inputs for parseEcommerceObservation(). The raw
 * visible text is transient — only the parsed structured payload is stored.
 */
export async function extractEcommerce(page: PlaywrightPage) {
  return page.evaluate(() => {
    const jsonLdTexts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
      .slice(0, 20)
      .map((s) => (s.textContent || '').slice(0, 50_000));

    const microdataProducts = Array.from(
      document.querySelectorAll('[itemscope][itemtype*="schema.org/Product"]')
    ).slice(0, 10).map((scope) => {
      const prop = (name: string) => {
        const el = scope.querySelector(`[itemprop="${name}"]`);
        if (!el) return null;
        return el.getAttribute('content') || el.getAttribute('href') || (el.textContent || '').trim().slice(0, 200) || null;
      };
      const availabilityEl = scope.querySelector('[itemprop="availability"]');
      return {
        name: prop('name'),
        price: prop('price'),
        priceCurrency: prop('priceCurrency'),
        availability: availabilityEl?.getAttribute('href') || availabilityEl?.getAttribute('content') || prop('availability'),
        image: prop('image'),
        description: prop('description'),
        ratingValue: prop('ratingValue'),
        reviewCount: prop('reviewCount'),
      };
    });

    const metaContent = (selector: string) =>
      document.querySelector(selector)?.getAttribute('content') || null;

    const links = Array.from(document.querySelectorAll('a[href]')).slice(0, 500).map((a) => ({
      href: (a as HTMLAnchorElement).href,
      text: (a.textContent || '').trim().slice(0, 120),
    }));

    const buttons = Array.from(
      document.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]')
    ).slice(0, 200).map((el) =>
      ((el as HTMLInputElement).value || el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 120)
    );

    return {
      jsonLdTexts,
      microdataProducts,
      meta: {
        ogType: metaContent('meta[property="og:type"]'),
        productPriceAmount: metaContent('meta[property="product:price:amount"], meta[property="og:price:amount"]'),
        productPriceCurrency: metaContent('meta[property="product:price:currency"], meta[property="og:price:currency"]'),
      },
      links,
      buttons,
      bodyText: (document.body?.innerText || '').slice(0, 100_000),
    };
  });
}
