import {
  confidenceClassFor,
  generateFingerprint,
  ObservationType,
  type ObservationRecord,
  type PageContext,
  type RuleContext,
  type RuleFindingInput,
  type RuleMetadata,
  type FindingEvidence,
} from '@siteiq/shared';

export function getPageObservation(page: PageContext, type: ObservationType | string): ObservationRecord | undefined {
  return page.observations.find((o) => o.type === type);
}

export function getSiteObservation(ctx: RuleContext, type: ObservationType | string): ObservationRecord | undefined {
  return ctx.siteObservations.find((o) => o.type === type);
}

export function getHeader(headers: Record<string, unknown> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && v != null) {
      return Array.isArray(v) ? v.join(', ') : String(v);
    }
  }
  return undefined;
}

export function buildFinding(
  meta: RuleMetadata,
  params: {
    severity?: RuleFindingInput['severity'];
    confidence?: number;
    confidenceClass?: RuleFindingInput['confidenceClass'];
    title?: string;
    description: string;
    evidence: FindingEvidence;
    page?: PageContext;
    fingerprintKey?: string;
  }
): RuleFindingInput {
  const fingerprint = generateFingerprint(
    meta.id,
    params.fingerprintKey ?? 'site',
    meta.id
  );

  const severity = params.severity ?? meta.defaultSeverity;
  const confidence = params.confidence ?? 0.95;
  return {
    ruleId: meta.id,
    category: meta.category,
    severity,
    confidence,
    confidenceClass: params.confidenceClass ?? confidenceClassFor(confidence, severity),
    title: params.title ?? meta.name,
    description: params.description,
    evidence: params.evidence,
    fix: {
      summary: meta.remediation,
      docsUrl: meta.docsUrl,
      codeExample: meta.codeExample,
    },
    pageId: params.page?.id ?? null,
    pageUrl: params.page?.url ?? null,
    fingerprint,
  };
}
