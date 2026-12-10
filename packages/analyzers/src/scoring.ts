import {
  Category,
  FindingStatus,
  Severity,
  type Finding,
  type ScanScores,
} from '@siteiq/shared';

export const SEVERITY_WEIGHTS: Record<Severity, number> = {
  [Severity.CRITICAL]: 25,
  [Severity.HIGH]: 15,
  [Severity.MEDIUM]: 7,
  [Severity.LOW]: 3,
  [Severity.INFO]: 0,
};

export const CORE_CATEGORIES: Category[] = [
  Category.SEO,
  Category.SECURITY,
  Category.PERFORMANCE,
  Category.ACCESSIBILITY,
  Category.UX,
  Category.CONTENT,
];

const CATEGORY_OVERALL_WEIGHTS: Record<string, number> = {
  [Category.SECURITY]: 0.25,
  [Category.ACCESSIBILITY]: 0.20,
  [Category.SEO]: 0.20,
  [Category.PERFORMANCE]: 0.15,
  [Category.UX]: 0.10,
  [Category.CONTENT]: 0.10,
};

/**
 * Categories that only apply to some sites (Phase 5: e-commerce). They are
 * scored — and weighted into the overall — only when the caller reports
 * them applicable (commerce detected). Otherwise they are absent from
 * byCategory entirely, so a non-commerce site is never dragged down.
 */
export const CONDITIONAL_CATEGORIES: Category[] = [Category.ECOMMERCE];

const CONDITIONAL_CATEGORY_WEIGHTS: Record<string, number> = {
  [Category.ECOMMERCE]: 0.10,
};

/**
 * Compute per-category (0–100) and overall (0–100) scores from aggregated findings.
 *
 * Formula:
 * - Only `open` findings contribute penalties.
 * - Each finding's penalty = severityWeight * (0.5 + 0.5 * min(affectedCount / totalPages, 1))
 *   so site-wide issues carry full weight while isolated single-page issues on large
 *   sites don't disproportionately crush the score.
 * - Category score = clamp(round(100 - sum(penalties)), 0, 100).
 * - Overall score = weighted average of Security (25%), Accessibility (20%), SEO (20%),
 *   Performance (15%), UX (10%) and Content (10%).
 */
export function computeScores(
  findings: Pick<Finding, 'category' | 'severity' | 'status' | 'affectedCount'>[],
  totalPages: number,
  options?: { applicableCategories?: Category[] }
): ScanScores {
  const safePageCount = Math.max(totalPages, 1);

  const applicableConditional = CONDITIONAL_CATEGORIES.filter(
    (cat) => options?.applicableCategories?.includes(cat)
  );
  const penaltiesByCategory: Record<string, number> = {};
  for (const cat of [...CORE_CATEGORIES, ...applicableConditional]) {
    penaltiesByCategory[cat] = 0;
  }

  const countsBySeverity: Record<string, number> = {
    [Severity.CRITICAL]: 0,
    [Severity.HIGH]: 0,
    [Severity.MEDIUM]: 0,
    [Severity.LOW]: 0,
    [Severity.INFO]: 0,
  };

  let openFindings = 0;

  for (const f of findings) {
    if (f.status !== FindingStatus.OPEN) continue;

    openFindings++;
    countsBySeverity[f.severity] = (countsBySeverity[f.severity] ?? 0) + 1;

    const baseWeight = SEVERITY_WEIGHTS[f.severity] ?? 0;
    if (baseWeight === 0) continue;

    const prevalence = Math.min((f.affectedCount || 1) / safePageCount, 1);
    const penalty = baseWeight * (0.5 + 0.5 * prevalence);
    if (!(f.category in penaltiesByCategory)) continue;
    penaltiesByCategory[f.category] += penalty;
  }

  const byCategory: Record<string, number> = {};
  for (const [cat, penalty] of Object.entries(penaltiesByCategory)) {
    byCategory[cat] = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  }

  let overallWeighted = 0;
  let weightSum = 0;
  const weights = { ...CATEGORY_OVERALL_WEIGHTS };
  for (const cat of applicableConditional) {
    weights[cat] = CONDITIONAL_CATEGORY_WEIGHTS[cat] ?? 0;
  }
  for (const [cat, weight] of Object.entries(weights)) {
    const score = byCategory[cat] ?? 100;
    overallWeighted += score * weight;
    weightSum += weight;
  }

  const overall = weightSum > 0 ? Math.round(overallWeighted / weightSum) : 100;

  return {
    overall,
    byCategory,
    countsBySeverity,
    totalFindings: openFindings,
  };
}
