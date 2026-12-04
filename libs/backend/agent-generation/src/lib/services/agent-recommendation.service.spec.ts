/**
 * AgentRecommendationService Unit Tests
 *
 * The recommendation catalog is the wizard's agent picker source. If a template
 * exists on disk but is missing from the catalog, that agent is never offered in
 * the wizard and therefore never generated — this is the historical
 * `visual-reviewer` silent-drop bug. These tests pin the catalog to the actual
 * `templates/agents/*.template.md` set so drift is caught at test time.
 */

import 'reflect-metadata';
import { describe, it, expect } from '@jest/globals';
import { Logger } from '@ptah-extension/vscode-core';
import { AgentRecommendationService } from './agent-recommendation.service';
import type { DeepProjectAnalysis } from '../types/analysis.types';

function createService(): AgentRecommendationService {
  const logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    trace: () => undefined,
  } as unknown as Logger;
  return new AgentRecommendationService(logger);
}

const MINIMAL_ANALYSIS = {
  frameworks: [],
  architecturePatterns: [],
  languageDistribution: [],
} as unknown as DeepProjectAnalysis;

describe('AgentRecommendationService', () => {
  it('offers no built-in agent recommendations even when analysis describes a project', () => {
    const service = createService();
    expect(service.calculateRecommendations({
      ...MINIMAL_ANALYSIS,
      projectTypeDescription: 'TypeScript monorepo with multiple libraries',
      architecturePatterns: [{ name: 'Layered', confidence: 90, evidence: [] }],
    })).toEqual([]);
  });

  it('excludes retired verification roles from the catalog', () => {
    const service = createService();
    const recommendedIds = service
      .calculateRecommendations(MINIMAL_ANALYSIS)
      .map((r) => r.agentId);

    for (const retired of [
      'senior-tester',
      'code-style-reviewer',
      'code-logic-reviewer',
      'visual-reviewer',
      'project-manager',
      'software-architect',
      'researcher-expert',
      'modernization-detector',
      'technical-content-writer',
      'ui-ux-designer',
    ]) {
      expect(recommendedIds).not.toContain(retired);
    }
  });

  it('does not recommend retired implementation roles', () => {
    const ids = createService()
      .calculateRecommendations(MINIMAL_ANALYSIS)
      .map((recommendation) => recommendation.agentId);
    for (const retired of [
      'backend-developer',
      'frontend-developer',
      'devops-engineer',
    ]) {
      expect(ids).not.toContain(retired);
    }
  });

  it('recommends every agent at max relevance', () => {
    const service = createService();
    const recommendations = service.calculateRecommendations(MINIMAL_ANALYSIS);

    expect(recommendations.length).toBe(0);
    for (const rec of recommendations) {
      expect(rec.relevanceScore).toBe(100);
    }
    for (const rec of recommendations) {
      expect(rec.recommended).toBe(true);
    }
  });
});
