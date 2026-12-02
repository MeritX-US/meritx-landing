import { createHash } from 'crypto';
import { casePlaybooks, type CasePlaybook } from './caseTools';
import type { PilotState } from './store';

export const ANALYSIS_SCORES = [
  'intakeCompleteness', 'documentCompleteness', 'evidenceSufficiency',
  'criterionCoverage', 'finalMeritsStrength', 'filingReadiness',
] as const;
export type AnalysisScoreId = typeof ANALYSIS_SCORES[number];
export type AnalysisScore = { score: number | null; reasoning: string };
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
  riskFlags: Array<{ id: string; severity: string; label: string; message: string; action: string; materialIds: string[] }>;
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

  const evidenceMap = record(playbook.rules?.evidence_map);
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
    }];
  })) as StoredPlaybookAnalysis['scores'];

  const flags = Array.isArray(playbook.rules?.escalation_flags) ? playbook.rules!.escalation_flags as any[] : [];
  const knownFlags = new Map(flags.map(flag => [flag.id, flag]));
  const riskFlags = (Array.isArray(data.riskFlags) ? data.riskFlags : []).flatMap((raw: unknown) => {
    const item = record(raw), flag = knownFlags.get(item.id);
    if (!flag) return [];
    return [{ id: flag.id, severity: text(flag.severity, 40), label: text(flag.label, 300),
      message: text(flag.message, 1000), action: text(flag.action, 200), materialIds: ids(item.materialIds, allowedMaterials) }];
  }).slice(0, 50);

  const followUps = (Array.isArray(data.followUps) ? data.followUps : []).flatMap((raw: unknown, index: number) => {
    const item = record(raw), question = text(item.question, 500);
    if (!question) return [];
    const priority = ['critical', 'high', 'medium', 'low'].includes(String(item.priority).toLowerCase())
      ? String(item.priority).toLowerCase() as StoredPlaybookAnalysis['followUps'][number]['priority'] : 'medium';
    return [{ id: `analysis-${index + 1}`, question, reason: text(item.reason, 500), priority }];
  }).slice(0, 50);
  const conflict = record(data.timelineConflict);
  return { facts, documents, evidence, scores, riskFlags, followUps,
    timelineConflict: { detected: conflict.detected === true, details: text(conflict.details, 2000) } };
}
