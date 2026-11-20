import type { Rule, ObservationResponse, Finding } from '@siteiq/shared';

/**
 * Analyzer Registry — Phase 2+ hook.
 *
 * Rules are registered here and run against stored observations.
 * The crawler stores reusable observations (not findings),
 * so analyzers can re-run on stored evidence without re-crawling.
 *
 * Usage (Phase 2):
 *   registry.register(new MetaDescriptionRule());
 *   const findings = await registry.runAll(observations);
 */

export class AnalyzerRegistry {
  private rules: Map<string, Rule> = new Map();

  register(rule: Rule): void {
    if (this.rules.has(rule.id)) {
      throw new Error(`Rule ${rule.id} is already registered`);
    }
    this.rules.set(rule.id, rule);
  }

  unregister(ruleId: string): void {
    this.rules.delete(ruleId);
  }

  getRule(ruleId: string): Rule | undefined {
    return this.rules.get(ruleId);
  }

  getAllRules(): Rule[] {
    return Array.from(this.rules.values());
  }

  getRulesByCategory(category: string): Rule[] {
    return this.getAllRules().filter((r) => r.category === category);
  }

  async runAll(observations: ObservationResponse[]): Promise<Finding[]> {
    const findings: Finding[] = [];

    for (const rule of this.rules.values()) {
      try {
        const ruleFindings = await rule.run(observations);
        findings.push(...ruleFindings);
      } catch (error) {
        console.error(`Rule ${rule.id} failed:`, error);
      }
    }

    return findings;
  }

  async runRule(ruleId: string, observations: ObservationResponse[]): Promise<Finding[]> {
    const rule = this.rules.get(ruleId);
    if (!rule) throw new Error(`Rule ${ruleId} not found`);
    return rule.run(observations);
  }
}

// Singleton registry
export const registry = new AnalyzerRegistry();
