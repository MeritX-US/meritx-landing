import { createHash } from 'crypto';
import { casePlaybooks, type CasePlaybook } from './caseTools';
import type { PilotState } from './store';

export const ANALYSIS_SCORES = [
  'intakeCompleteness', 'documentCompleteness', 'evidenceSufficiency',
  'criterionCoverage', 'finalMeritsStrength', 'filingReadiness',
] as const;
export type AnalysisScoreId = typeof ANALYSIS_SCORES[number];
export type AnalysisScore = { score: number | null; reasoning: string; basis: 'playbook_rule' | 'ai_estimate' };
export interface StoredPlaybookAnalysis {
  generatedAt: string;
  playbookId: string;
  scenario: string;
  materialIds: string[];
  includeTranscript: boolean;
  sourceFingerprint: string;
  facts: Record<string, { value: unknown; confidence: 'high' | 'medium' | 'low'; materialIds: string[]; answerIds: string[] }>;
  documents: Array<{ id: string; required: boolean; status: 'provided' | 'missing' | 'needs_supplementation' | 'not_applicable'; materialIds: string[]; reason: string }>;
  evidence: Array<{ category: string; type: string; materialIds: string[]; strength: 'high' | 'medium' | 'low' }>;
  scores: Record<AnalysisScoreId, AnalysisScore>;
  riskFlags: Array<{ id: string; severity: string; label: string; message: string; action: string; basis: 'playbook_rule' | 'ai_signal'; materialIds: string[]; answerIds: string[]; sourceFactIds: string[]; sourceEvidenceIds: string[] }>;
  followUps: Array<{ id: string; question: string; reason: string; priority: 'critical' | 'high' | 'medium' | 'low' }>;
  timelineConflict: { detected: boolean; details: string };
}

const record = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
const text = (value: unknown, limit = 1000) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const ids = (value: unknown, allowed: Set<string>) => Array.isArray(value)
  ? [...new Set(value.filter((id): id is string => typeof id === 'string' && allowed.has(id)))].slice(0, 50) : [];
function conditionSatisfied(conditionFact: string | undefined, facts: StoredPlaybookAnalysis['facts']) {
  if (!conditionFact) return false;
  const condition = conditionFact.match(/^(.*)\.(count_gt_0)$/);
  const value = facts[condition?.[1] ?? conditionFact]?.value;
  if (condition?.[2] !== 'count_gt_0')
    return value === true || (typeof value === 'string' && ['true', 'yes', 'below_guideline'].includes(value.trim().toLowerCase()));
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'number') return value > 0;
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    return Number(record.count ?? 0) > 0 || record.count_gt_0 === true;
  }
  return false;
}

function factValue(facts: StoredPlaybookAnalysis['facts'], id: string): unknown {
  const dotted = id.match(/^(.*)\.count_gt_0$/);
  const value = facts[dotted?.[1] ?? id]?.value;
  if (dotted) {
    if (Array.isArray(value)) return value.length;
    if (typeof value === 'number') return value;
    if (value && typeof value === 'object') return Number((value as Record<string, unknown>).count ?? 0);
  }
  return value;
}

function truthyFact(value: unknown): boolean {
  if (value === true) return true;
  if (value === false || value == null) return false;
  if (typeof value === 'number') return value !== 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value as object).length > 0;
  const normalized = String(value).trim().toLowerCase();
  return !['', 'no', 'false', 'none', 'null', 'n/a', '0', '[]'].includes(normalized);
}

function evidenceItems(evidence: StoredPlaybookAnalysis['evidence'], id: string) {
  return evidence.filter(item => item.category === id || item.type === id || item.type.toLowerCase().includes(id.toLowerCase()));
}

function numericEvidenceValue(items: StoredPlaybookAnalysis['evidence'], valueType?: string): number | null {
  const candidates = valueType ? items.filter(item => item.type.toLowerCase().includes(valueType.toLowerCase())) : items;
  for (const item of candidates) {
    const matches = item.type.match(/\b\d[\d,]*(?:\.\d+)?\b/g);
    if (matches?.length) return Number(matches[matches.length - 1].replaceAll(',', ''));
  }
  return null;
}

function evaluateTrigger(trigger: Record<string, any>, context: {
  facts: StoredPlaybookAnalysis['facts']; evidence: StoredPlaybookAnalysis['evidence']; evidenceMap: Record<string, any>; scenario: string;
  timelineConflict: boolean;
}): { matched: boolean; materialIds: string[]; sourceFactIds: string[]; sourceEvidenceIds: string[] } {
  if (Array.isArray(trigger.and_scenario_in) && !trigger.and_scenario_in.includes(context.scenario))
    return { matched: false, materialIds: [], sourceFactIds: [], sourceEvidenceIds: [] };
  const condition = String(trigger.condition ?? '');
  let matched = false;
  let sourceFactIds: string[] = [];
  const sourceEvidenceIds = [trigger.evidence_category, trigger.and?.evidence_item]
    .filter((id): id is string => typeof id === 'string');
  let supportingEvidence: StoredPlaybookAnalysis['evidence'] = [];

  if (typeof trigger.fact === 'string') {
    const value = factValue(context.facts, trigger.fact);
    const exists = Object.hasOwn(context.facts, trigger.fact.replace(/\.count_gt_0$/, ''));
    sourceFactIds = exists ? [trigger.fact.replace(/\.count_gt_0$/, '')] : [];
    if (condition === 'is_true') matched = value === true || ['true', 'yes'].includes(String(value).toLowerCase());
    else if (condition === 'is_false') matched = exists && (value === false || ['false', 'no'].includes(String(value).toLowerCase()));
    else if (condition === 'is_empty') matched = exists && (value == null || value === '' || (Array.isArray(value) && value.length === 0) || value === 0);
    else if (condition === 'is_present') matched = truthyFact(value);
    else if (condition === 'any_adverse_present') {
      const normalized = String(value ?? '').toLowerCase();
      matched = truthyFact(value) && !['no adverse', 'no criminal history', 'none'].some(term => normalized.includes(term));
    } else if (condition === 'internal_conflict_detected') matched = value === true || context.timelineConflict;
    else if (condition === 'duration_lt_2yr') {
      const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
      matched = Number.isFinite(timestamp) && Date.now() - timestamp < 2 * 365.25 * 24 * 60 * 60 * 1000;
    } else if (condition === 'below_125pct_poverty_for_household') {
      const normalized = String(value ?? '').trim().toLowerCase();
      const amount = typeof value === 'number' ? value : Number((value as any)?.annualIncome ?? (value as any)?.amount);
      const threshold = Number((value as any)?.threshold125Percent);
      matched = value === true || ['below_guideline', 'below_125_percent', 'below 125%'].includes(normalized) ||
        (Number.isFinite(amount) && Number.isFinite(threshold) && amount < threshold);
    }
  }

  if (typeof trigger.evidence_category === 'string' && condition === 'count_lt_min_items') {
    const categoryItems = context.evidence.filter(item => item.category === trigger.evidence_category);
    supportingEvidence = categoryItems;
    const minItems = Number(trigger.min_items ?? context.evidenceMap[trigger.evidence_category]?.min_items ?? 1);
    matched = categoryItems.length < minItems;
  }
  if (trigger.and && typeof trigger.and === 'object' && !Array.isArray(trigger.and)) {
    const nested = trigger.and as Record<string, any>;
    const items = evidenceItems(context.evidence, String(nested.evidence_item ?? ''));
    supportingEvidence = items;
    const threshold = Number(nested.threshold);
    if (nested.condition === 'count_lt') matched = matched && items.length < threshold;
    else if (nested.condition === 'value_lt') {
      const value = numericEvidenceValue(items, nested.value_type);
      matched = matched && (value === null || value < threshold);
    } else matched = false;
  }
  const materialIds = [...new Set(supportingEvidence.flatMap(item => item.materialIds))];
  return { matched, materialIds, sourceFactIds, sourceEvidenceIds };
}

export function playbookAnalysisFingerprint(state: PilotState, materialIds: string[], includeTranscript: boolean) {
  const source = {
    playbook: state.playbook ?? null,
    playbookDefinition: casePlaybooks(state).find(playbook => playbook.id === state.playbook?.id) ?? null,
    questionnaire: state.questionnaire,
    selectedMaterialIds: materialIds,
    materials: state.materials.map(material => ({
      id: material.id, filename: material.filename, mimeType: material.mimeType,
      uploadedAt: material.uploadedAt, checklistDocuments: material.checklistDocuments ?? {},
    })),
    transcript: includeTranscript ? state.caseTools?.consultation?.transcript ?? '' : '',
  };
  return createHash('sha256').update(JSON.stringify(source)).digest('hex');
}

export function normalizePlaybookAnalysis(input: unknown, playbook: CasePlaybook, scenario: string,
  materialIds: string[], answerIds: string[], factIds: string[]) {
  const data = record(input);
  const allowedMaterials = new Set(materialIds);
  const allowedAnswers = new Set(answerIds);
  const allowedFacts = new Set(factIds);
  const rawFacts = record(data.facts);
  const facts: StoredPlaybookAnalysis['facts'] = {};
  for (const [id, raw] of Object.entries(rawFacts)) {
    if (!allowedFacts.has(id)) continue;
    const fact = record(raw);
    if (fact.value === undefined || fact.value === null) continue;
    const confidence = ['high', 'medium', 'low'].includes(fact.confidence) ? fact.confidence : 'low';
    const materialIds = ids(fact.materialIds, allowedMaterials);
    const answerIds = ids(fact.answerIds, allowedAnswers);
    if (!materialIds.length && !answerIds.length) continue;
    if (JSON.stringify(fact.value).length > 5000) continue;
    facts[id] = {
      value: fact.value,
      confidence,
      materialIds,
      answerIds,
    };
  }

  const allowedDocuments = new Map(playbook.documents.map(document => [document.id, document]));
  const rawDocuments = Array.isArray(data.documents) ? data.documents : [];
  const documents: StoredPlaybookAnalysis['documents'] = [];
  for (const raw of rawDocuments) {
    const item = record(raw), definition = allowedDocuments.get(item.id);
    if (!definition || !definition.scenarios.includes(scenario)) continue;
    let status = ['provided', 'missing', 'needs_supplementation', 'not_applicable'].includes(item.status) ? item.status : 'missing';
    const materialIds = ids(item.materialIds, allowedMaterials);
    if (status === 'provided' && !materialIds.length) status = 'missing';
    const conditionEstablished = !!definition.conditional && conditionSatisfied(definition.conditionFact, facts);
    const required = definition.required || conditionEstablished;
    if (status === 'not_applicable' && required) status = 'missing';
    documents.push({
      id: definition.id,
      required: status !== 'not_applicable' && required,
      status,
      materialIds,
      reason: text(item.reason),
    });
  }
  const presentDocuments = new Set(documents.map(item => item.id));
  for (const definition of playbook.documents.filter(item => item.scenarios.includes(scenario))) {
    if (!presentDocuments.has(definition.id)) {
      const required = definition.required || (!!definition.conditional && conditionSatisfied(definition.conditionFact, facts));
      documents.push({ id: definition.id, required, status: required ? 'missing' : 'not_applicable', materialIds: [],
        reason: 'No analysis result was returned for this checklist item.' });
    }
  }

  const evidenceMap = record(playbook.rules?.evidence_map) as Record<string, any>;
  const evidence = (Array.isArray(data.evidence) ? data.evidence : []).flatMap((raw: unknown) => {
    const item = record(raw);
    if (typeof item.category !== 'string' || !Object.hasOwn(evidenceMap, item.category)) return [];
    const materialIds = ids(item.materialIds, allowedMaterials);
    if (!materialIds.length) return [];
    const strength = ['high', 'medium', 'low'].includes(item.strength) ? item.strength : 'low';
    return [{ category: item.category, type: text(item.type, 300), materialIds, strength }];
  }).slice(0, 100);

  const rawScores = record(data.scores);
  const scores = Object.fromEntries(ANALYSIS_SCORES.map(id => {
    const item = record(rawScores[id]);
    const score = item.score;
    return [id, {
      score: typeof score === 'number' && Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : null,
      reasoning: text(item.reasoning, 1000) || 'No score returned; attorney review required.',
      basis: 'ai_estimate' as const,
    }];
  })) as StoredPlaybookAnalysis['scores'];

  const asRuleScore = (present: number, total: number, label: string) => ({
    score: Math.round(present / total * 100),
    reasoning: `Playbook rule: ${present} of ${total} ${label} are complete.`,
    basis: 'playbook_rule' as const,
  });
  const requiredFactIds = playbook.requiredFacts?.[scenario] ?? [];
  if (requiredFactIds.length) {
    const present = requiredFactIds.filter(id => Object.hasOwn(facts, id)).length;
    scores.intakeCompleteness = asRuleScore(present, requiredFactIds.length, 'required facts have grounded sources');
  }
  const requiredDocuments = documents.filter(document => document.required);
  if (requiredDocuments.length) {
    const present = requiredDocuments.filter(document => document.status === 'provided').length;
    scores.documentCompleteness = asRuleScore(present, requiredDocuments.length, 'required documents are provided');
  }
  const thresholdCategories = Object.entries(evidenceMap).filter(([category, config]) =>
    Number(config?.min_items) > 0 && (!Array.isArray(config?.applies_to) || config.applies_to.includes(scenario)));
  if (thresholdCategories.length) {
    const ratios = thresholdCategories.map(([category, config]) => {
      const count = evidence.filter(item => item.category === category).length;
      const required = Number(config.min_items);
      return { count, required, category: text(config.label, 200) || category };
    });
    const score = Math.round(ratios.reduce((sum, item) => sum + Math.min(item.count / item.required, 1), 0) / ratios.length * 100);
    scores.evidenceSufficiency = {
      score,
      reasoning: 'Playbook thresholds: ' + ratios.map(item => `${item.category} ${Math.min(item.count, item.required)}/${item.required}`).join('; ') + '.',
      basis: 'playbook_rule',
    };
  }

  const flags = Array.isArray(playbook.rules?.escalation_flags) ? playbook.rules!.escalation_flags as any[] : [];
  const conflict = record(data.timelineConflict);
  const riskFlags = flags.flatMap(flag => {
    if (!flag || typeof flag.id !== 'string' || !flag.trigger || typeof flag.trigger !== 'object') return [];
    const result = evaluateTrigger(record(flag.trigger), { facts, evidence, evidenceMap, scenario, timelineConflict: conflict.detected === true });
    if (!result.matched) return [];
    return [{ id: flag.id, severity: text(flag.severity, 40) || 'review', label: text(flag.label, 300) || flag.id,
      message: text(flag.message, 1000), action: text(flag.action, 200) || 'attorney_review_required',
      basis: 'playbook_rule' as const, materialIds: result.materialIds, answerIds: [],
      sourceFactIds: result.sourceFactIds, sourceEvidenceIds: result.sourceEvidenceIds }];
  }).slice(0, 50);
  const aiSignalFlags = Array.isArray(playbook.rules?.ai_signal_flags) ? playbook.rules!.ai_signal_flags as any[] : [];
  const knownAiSignals = new Map(aiSignalFlags.filter(flag => typeof flag?.id === 'string').map(flag => [flag.id, flag]));
  const suggestedFlags = (Array.isArray(data.riskFlags) ? data.riskFlags : []).flatMap((raw: unknown) => {
    const item = record(raw), flag = knownAiSignals.get(item.id);
    if (!flag) return [];
    const materialIds = ids(item.materialIds, allowedMaterials);
    const answerIds = ids(item.answerIds, allowedAnswers);
    if (!materialIds.length && !answerIds.length) return [];
    return [{ id: flag.id, severity: text(flag.severity, 40) || 'review', label: text(flag.label, 300) || flag.id,
      message: text(flag.message, 1000), action: 'attorney_review_required', basis: 'ai_signal' as const,
      materialIds, answerIds, sourceFactIds: [], sourceEvidenceIds: [] }];
  }).slice(0, 50);
  const combinedRiskFlags: StoredPlaybookAnalysis['riskFlags'] = [...riskFlags, ...suggestedFlags]
    .filter((flag, index, all) => all.findIndex(other => other.id === flag.id) === index).slice(0, 50);

  const followUps = (Array.isArray(data.followUps) ? data.followUps : []).flatMap((raw: unknown, index: number) => {
    const item = record(raw), question = text(item.question, 500);
    if (!question) return [];
    const priority = ['critical', 'high', 'medium', 'low'].includes(String(item.priority).toLowerCase())
      ? String(item.priority).toLowerCase() as StoredPlaybookAnalysis['followUps'][number]['priority'] : 'medium';
    return [{ id: `analysis-${index + 1}`, question, reason: text(item.reason, 500), priority }];
  }).slice(0, 50);
  const requiredFollowUps = (playbook.requiredFacts?.[scenario] ?? []).flatMap(id => {
    if (Object.hasOwn(facts, id)) return [];
    const label = playbook.facts?.[id] ?? id.replaceAll('_', ' ');
    return [{ id: `required-${id}`, question: `Confirm: ${label}`, reason: 'Required for the selected playbook scenario; no grounded answer was found.', priority: 'high' as const }];
  });
  const combinedFollowUps = [...requiredFollowUps, ...followUps]
    .filter((item, index, all) => all.findIndex(other => other.question.toLowerCase() === item.question.toLowerCase()) === index)
    .slice(0, 50);
  return { facts, documents, evidence, scores, riskFlags: combinedRiskFlags, followUps: combinedFollowUps,
    timelineConflict: { detected: conflict.detected === true, details: text(conflict.details, 2000) } };
}
