/**
 * Deterministic in-page quick checks (Phase 9).
 *
 * These run locally in the current tab's DOM and are deliberately
 * labelled "quick local checks" — they are NOT a SiteIQ scan. The full
 * evidence-backed assessment is the server-side crawl triggered with
 * "Run full scan". No page content leaves the browser for quick checks.
 */

export interface PageSnapshot {
  url: string;
  title: string;
  metaDescription: string | null;
  h1Count: number;
  imagesTotal: number;
  imagesMissingAlt: number;
  hasViewport: boolean;
  lang: string | null;
  canonical: string | null;
}

export type QuickCheckStatus = 'pass' | 'warn' | 'fail';

export interface QuickCheck {
  id: string;
  label: string;
  status: QuickCheckStatus;
  detail: string;
}

/** Minimal document surface the extractor needs (real Document satisfies it). */
export interface DocumentLike {
  title: string;
  documentElement: { getAttribute(name: string): string | null };
  querySelector(selector: string): { getAttribute(name: string): string | null } | null;
  querySelectorAll(selector: string): ArrayLike<{ getAttribute(name: string): string | null }>;
}

export function extractSnapshot(doc: DocumentLike, url: string): PageSnapshot {
  const images = Array.from(doc.querySelectorAll('img'));
  return {
    url,
    title: doc.title ?? '',
    metaDescription:
      doc.querySelector('meta[name="description"]')?.getAttribute('content') ?? null,
    h1Count: doc.querySelectorAll('h1').length,
    imagesTotal: images.length,
    // Missing alt attribute only; alt="" (decorative) is legitimate.
    imagesMissingAlt: images.filter((img) => img.getAttribute('alt') === null).length,
    hasViewport: doc.querySelector('meta[name="viewport"]') !== null,
    lang: doc.documentElement.getAttribute('lang'),
    canonical: doc.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? null,
  };
}

export function evaluateQuickChecks(snapshot: PageSnapshot): QuickCheck[] {
  const checks: QuickCheck[] = [];

  const title = snapshot.title.trim();
  checks.push({
    id: 'title',
    label: 'Page title',
    status: title.length === 0 ? 'fail' : title.length > 70 ? 'warn' : 'pass',
    detail:
      title.length === 0
        ? 'No <title> text'
        : `${title.length} chars${title.length > 70 ? ' (over ~70, may truncate in results)' : ''}`,
  });

  const description = (snapshot.metaDescription ?? '').trim();
  checks.push({
    id: 'meta-description',
    label: 'Meta description',
    status: description.length === 0 ? 'fail' : description.length > 170 ? 'warn' : 'pass',
    detail:
      description.length === 0
        ? 'Missing meta description'
        : `${description.length} chars${description.length > 170 ? ' (over ~170, may truncate)' : ''}`,
  });

  checks.push({
    id: 'h1',
    label: 'H1 heading',
    status: snapshot.h1Count === 1 ? 'pass' : snapshot.h1Count === 0 ? 'fail' : 'warn',
    detail:
      snapshot.h1Count === 1
        ? 'Exactly one H1'
        : snapshot.h1Count === 0
          ? 'No H1 on the page'
          : `${snapshot.h1Count} H1 elements`,
  });

  checks.push({
    id: 'image-alt',
    label: 'Image alt text',
    status:
      snapshot.imagesTotal === 0 || snapshot.imagesMissingAlt === 0
        ? 'pass'
        : snapshot.imagesMissingAlt === snapshot.imagesTotal
          ? 'fail'
          : 'warn',
    detail:
      snapshot.imagesTotal === 0
        ? 'No images on the page'
        : `${snapshot.imagesMissingAlt} of ${snapshot.imagesTotal} images missing alt`,
  });

  checks.push({
    id: 'viewport',
    label: 'Viewport meta',
    status: snapshot.hasViewport ? 'pass' : 'fail',
    detail: snapshot.hasViewport ? 'Viewport declared' : 'No viewport meta (mobile layout risk)',
  });

  const lang = (snapshot.lang ?? '').trim();
  checks.push({
    id: 'lang',
    label: 'HTML lang',
    status: lang ? 'pass' : 'warn',
    detail: lang ? `lang="${lang}"` : 'No lang attribute on <html>',
  });

  checks.push({
    id: 'canonical',
    label: 'Canonical link',
    status: snapshot.canonical ? 'pass' : 'warn',
    detail: snapshot.canonical ? snapshot.canonical : 'No canonical link declared',
  });

  return checks;
}
