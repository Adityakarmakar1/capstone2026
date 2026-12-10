import { describe, expect, it } from 'vitest';
import { evaluateQuickChecks, extractSnapshot, type DocumentLike } from '../quick-checks.ts';

function fakeDoc(opts: {
  title?: string;
  description?: string | null;
  h1?: number;
  alts?: Array<string | null>;
  viewport?: boolean;
  lang?: string | null;
  canonical?: string | null;
}): DocumentLike {
  const el = (attrs: Record<string, string | null>) => ({
    getAttribute: (name: string) => attrs[name] ?? null,
  });
  return {
    title: opts.title ?? '',
    documentElement: el({ lang: opts.lang ?? null }),
    querySelector: (selector: string) => {
      if (selector.includes('description'))
        return opts.description == null ? null : el({ content: opts.description });
      if (selector.includes('viewport')) return opts.viewport ? el({}) : null;
      if (selector.includes('canonical'))
        return opts.canonical == null ? null : el({ href: opts.canonical });
      return null;
    },
    querySelectorAll: (selector: string) => {
      if (selector === 'h1') return Array.from({ length: opts.h1 ?? 0 }, () => el({}));
      if (selector === 'img') return (opts.alts ?? []).map((alt) => el({ alt }));
      return [];
    },
  };
}

const byId = (checks: ReturnType<typeof evaluateQuickChecks>, id: string) =>
  checks.find((c) => c.id === id)!;

describe('extension quick checks', () => {
  it('passes a well-formed page', () => {
    const snapshot = extractSnapshot(
      fakeDoc({
        title: 'Example Domain',
        description: 'A short description.',
        h1: 1,
        alts: ['logo', ''],
        viewport: true,
        lang: 'en',
        canonical: 'https://example.com/',
      }),
      'https://example.com/'
    );
    const checks = evaluateQuickChecks(snapshot);
    expect(checks.every((c) => c.status === 'pass')).toBe(true);
    expect(snapshot.imagesMissingAlt).toBe(0); // alt="" is decorative, not missing
  });

  it('fails missing title, description, h1, viewport', () => {
    const checks = evaluateQuickChecks(
      extractSnapshot(fakeDoc({ alts: [null, null] }), 'https://example.com/')
    );
    expect(byId(checks, 'title').status).toBe('fail');
    expect(byId(checks, 'meta-description').status).toBe('fail');
    expect(byId(checks, 'h1').status).toBe('fail');
    expect(byId(checks, 'viewport').status).toBe('fail');
    expect(byId(checks, 'image-alt').status).toBe('fail');
    expect(byId(checks, 'lang').status).toBe('warn');
    expect(byId(checks, 'canonical').status).toBe('warn');
  });

  it('warns on multiple h1, long title, partial alt coverage', () => {
    const checks = evaluateQuickChecks(
      extractSnapshot(
        fakeDoc({
          title: 'x'.repeat(80),
          description: 'ok',
          h1: 3,
          alts: ['a', null],
          viewport: true,
          lang: 'en',
          canonical: 'https://example.com/',
        }),
        'https://example.com/'
      )
    );
    expect(byId(checks, 'title').status).toBe('warn');
    expect(byId(checks, 'h1').status).toBe('warn');
    expect(byId(checks, 'h1').detail).toContain('3');
    expect(byId(checks, 'image-alt').status).toBe('warn');
    expect(byId(checks, 'image-alt').detail).toContain('1 of 2');
  });
});
