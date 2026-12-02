import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { casePlaybooks } from '../src/caseTools';
import { normalizePlaybookAnalysis } from '../src/playbookAnalysis';
import { makeApp, agents } from './helpers';
import { type FetchLike } from '../src/ai/provider';

function promptsFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mx-analysis-'));
  const file = path.join(dir, 'prompts.json');
  fs.writeFileSync(file, JSON.stringify({ assessment: { system: 'TEST SYSTEM', user: 'Analyze {{playbook}} {{questionnaire}}' } }));
  return { dir, file };
}

test('canonical legacy playbooks supply the pilot checklist, facts, and attorney review rules', () => {
  const [book] = casePlaybooks({} as any);
  assert.equal(book.id, 'eb1a_v1');
  assert.ok(book.documents.some(document => document.id === 'beneficiary_passport'));
  assert.ok(book.facts && Object.hasOwn(book.facts, 'ieee_senior_member_status'));
  assert.ok(book.rules && Object.hasOwn(book.rules, 'evidence_map'));
});

test('canonical playbooks expose executable rule flags or explicitly labeled AI advisory signals', () => {
  const books = casePlaybooks({} as any);
  for (const book of books) {
    const flags = book.rules?.escalation_flags as any[] ?? [];
    assert.ok(flags.every(flag => flag.id && flag.trigger?.condition), `${book.id} deterministic flags must be executable`);
  }
  const l1a = books.find(book => book.id === 'l1a_multinational_executive')!;
  const signals = l1a.rules?.ai_signal_flags as any[];
  assert.equal(signals.length, 5);
  assert.ok(signals.every(flag => flag.id && flag.keywords.length && flag.action === 'attorney_review_required'));
});

test('L-1A advisory signals require cited sources and are labeled separately from deterministic rules', () => {
  const book = casePlaybooks({} as any).find(item => item.id === 'l1a_multinational_executive')!;
  const flagId = 'ambiguous_job_duties';
  const withSource = normalizePlaybookAnalysis({
    riskFlags: [{ id: flagId, materialIds: ['duties-letter'] }],
  }, book, 'New_Office_Petition', ['duties-letter'], [], Object.keys(book.facts ?? {}));
  assert.equal(withSource.riskFlags[0]?.basis, 'ai_signal');
  assert.deepEqual(withSource.riskFlags[0]?.materialIds, ['duties-letter']);
  assert.deepEqual(normalizePlaybookAnalysis({ riskFlags: [{ id: flagId, materialIds: [] }] }, book,
    'New_Office_Petition', ['duties-letter'], [], Object.keys(book.facts ?? {})).riskFlags, []);
});

test('normalization drops unsupported IDs and ungrounded claims, bounds scores, and marks missing scores unscored', () => {
  const book = casePlaybooks({} as any)[0];
  const normalized = normalizePlaybookAnalysis({
    facts: {
      ieee_senior_member_status: { value: 'Yes', confidence: 'high', answerIds: ['membership'], materialIds: [] },
      patent_names: { value: 'Uncited assertion', answerIds: ['forged-answer'], materialIds: [] },
      made_up_fact: { value: 'No', answerIds: ['membership'] },
    },
    documents: [
      { id: 'beneficiary_passport', status: 'provided', materialIds: [], reason: 'No cited file' },
      { id: 'fake_document', status: 'provided', materialIds: ['file-1'] },
    ],
    scores: { filingReadiness: { score: 140, reasoning: 'synthetic' } },
  }, book, 'I140_Only', ['file-1'], ['membership'], Object.keys(book.facts ?? {}));

  assert.deepEqual(Object.keys(normalized.facts), ['ieee_senior_member_status']);
  assert.equal(normalized.documents.find(item => item.id === 'beneficiary_passport')?.status, 'missing');
  assert.ok(!normalized.documents.some(item => item.id === 'fake_document'));
  assert.equal(normalized.scores.filingReadiness.score, 100);
  assert.equal(normalized.scores.documentCompleteness.score, 0);
  assert.equal(normalized.scores.documentCompleteness.basis, 'playbook_rule');
});

test('conditional checklist requirements only activate when their cited condition is established', () => {
  const book = casePlaybooks({} as any).find(item => item.id === 'marriage_gc_v1')!;
  const id = 'prior_divorce_or_death_certs';
  const input = {
    facts: { prior_marriages: { value: { count: 2 }, confidence: 'high', answerIds: ['notes'] } },
    documents: [{ id, status: 'not_applicable', required: false, materialIds: [] }],
  };
  const withPriorMarriage = normalizePlaybookAnalysis(input, book, 'USC_AOS', [], ['notes'], Object.keys(book.facts ?? {}));
  const requiredItem = withPriorMarriage.documents.find(item => item.id === id);
  assert.equal(requiredItem?.required, true);
  assert.equal(requiredItem?.status, 'missing');

  const withoutPriorMarriage = normalizePlaybookAnalysis({ facts: {}, documents: [] }, book, 'USC_AOS', [], [], Object.keys(book.facts ?? {}));
  const optionalItem = withoutPriorMarriage.documents.find(item => item.id === id);
  assert.equal(optionalItem?.required, false);
  assert.equal(optionalItem?.status, 'not_applicable');
});

test('scenario-required facts create deterministic follow-ups when analysis omits them', () => {
  const book = casePlaybooks({} as any).find(item => item.id === 'marriage_gc_v1')!;
  const result = normalizePlaybookAnalysis({ facts: {
    petitioner_immigration_status: { value: 'USC', confidence: 'high', answerIds: ['intake'] },
  } }, book, 'USC_AOS', [], ['intake'], Object.keys(book.facts ?? {}));
  assert.ok(result.followUps.some(item => item.id === 'required-petitioner_identity'));
  assert.ok(!result.followUps.some(item => item.id === 'required-petitioner_immigration_status'));
});

test('playbook facts, document and evidence threshold scores are calculated and labeled by basis', () => {
  const book = casePlaybooks({} as any).find(item => item.id === 'marriage_gc_v1')!;
  const requiredFacts = book.requiredFacts!.USC_AOS.length;
  const result = normalizePlaybookAnalysis({
    facts: { petitioner_identity: { value: 'Synthetic', confidence: 'high', answerIds: ['intake'] } },
    documents: [{ id: 'beneficiary_passport', status: 'provided', materialIds: ['passport'] }],
    evidence: [
      { category: 'bona_fide_marriage', type: 'joint lease', strength: 'high', materialIds: ['lease'] },
      { category: 'cohabitation', type: 'joint utility', strength: 'medium', materialIds: ['utility'] },
    ],
    scores: { filingReadiness: { score: 70, reasoning: 'Synthetic estimate' } },
  }, book, 'USC_AOS', ['passport', 'lease', 'utility'], ['intake'], Object.keys(book.facts ?? {}));
  assert.equal(result.scores.intakeCompleteness.basis, 'playbook_rule');
  assert.equal(result.scores.intakeCompleteness.score, Math.round(100 / requiredFacts));
  assert.equal(result.scores.documentCompleteness.basis, 'playbook_rule');
  assert.ok(result.scores.documentCompleteness.score! > 0 && result.scores.documentCompleteness.score! < 100);
  assert.equal(result.scores.evidenceSufficiency.basis, 'playbook_rule');
  assert.equal(result.scores.evidenceSufficiency.score, 42);
  assert.equal(result.scores.filingReadiness.basis, 'ai_estimate');
  assert.equal(result.scores.filingReadiness.score, 70);
});

test('canonical escalation rules are evaluated from cited facts and evidence, not model-selected flag IDs', () => {
  const book = casePlaybooks({} as any).find(item => item.id === 'eb1a_v1')!;
  const missing = normalizePlaybookAnalysis({
    facts: { ieee_senior_member_status: { value: true, confidence: 'high', answerIds: ['membership'] } },
    riskFlags: [],
  }, book, 'I140_Only', [], ['membership'], Object.keys(book.facts ?? {}));
  assert.deepEqual(missing.riskFlags.map(flag => flag.id), ['ieee_senior_member_citations_weak', 'ieee_senior_member_letters_weak']);
  assert.deepEqual(missing.riskFlags[0].sourceFactIds, ['ieee_senior_member_status']);

  const enoughEvidence = normalizePlaybookAnalysis({
    facts: { ieee_senior_member_status: { value: true, confidence: 'high', answerIds: ['membership'] } },
    evidence: [
      { category: 'sustained_acclaim', type: 'citation_record: 75 citations', strength: 'high', materialIds: ['paper'] },
      ...[1, 2, 3].map(index => ({ category: 'sustained_acclaim', type: `expert_reference_letters: letter ${index}`, strength: 'high', materialIds: [`letter-${index}`] })),
    ],
    riskFlags: [{ id: 'no_patents_rfe_risk', materialIds: ['paper'] }],
  }, book, 'I140_Only', ['paper', 'letter-1', 'letter-2', 'letter-3'], ['membership'], Object.keys(book.facts ?? {}));
  assert.deepEqual(enoughEvidence.riskFlags, []);
});

test('marriage playbook evidence thresholds and scenario constraints produce sourced flags', () => {
  const book = casePlaybooks({} as any).find(item => item.id === 'marriage_gc_v1')!;
  const analysis = normalizePlaybookAnalysis({
    facts: { beneficiary_lawful_entry: { value: false, confidence: 'high', answerIds: ['intake'] } },
    evidence: [{ category: 'bona_fide_marriage', type: 'joint lease', strength: 'medium', materialIds: ['lease'] }],
  }, book, 'USC_AOS', ['lease'], ['intake'], Object.keys(book.facts ?? {}));
  assert.ok(analysis.riskFlags.some(flag => flag.id === 'unlawful_entry_aos_bar' && flag.sourceFactIds.includes('beneficiary_lawful_entry')));
  assert.ok(analysis.riskFlags.some(flag => flag.id === 'bona_fide_weak'));
  const outsideScenario = normalizePlaybookAnalysis({
    facts: { beneficiary_lawful_entry: { value: false, confidence: 'high', answerIds: ['intake'] } },
  }, book, 'consular_DS260', [], ['intake'], Object.keys(book.facts ?? {}));
  assert.ok(!outsideScenario.riskFlags.some(flag => flag.id === 'unlawful_entry_aos_bar'));
});

test('lawyer structured analysis is consent gated, stored, and drives a document request for supplementation', async t => {
  const prompts = promptsFile();
  t.after(() => fs.rmSync(prompts.dir, { recursive: true, force: true }));
  const answer = {
    facts: {
      ieee_senior_member_status: { value: 'Synthetic answer', confidence: 'high', answerIds: ['notes'] },
      beneficiary_given_name: { value: 'Synthetic', confidence: 'high', materialIds: ['synthetic-file'] },
    },
    documents: [
      { id: 'beneficiary_passport', required: true, status: 'needs_supplementation', materialIds: ['synthetic-file'], reason: 'Unreadable scan' },
    ],
    evidence: [{ category: 'sustained_acclaim', type: 'Synthetic publication', strength: 'medium', materialIds: ['synthetic-file'] }],
    scores: { filingReadiness: { score: 55, reasoning: 'Synthetic attorney review estimate' } },
    riskFlags: [], followUps: [{ question: 'Synthetic follow up?', reason: 'Confirm source', priority: 'high' }],
    timelineConflict: { detected: false, details: '' },
  };
  const calls: any[] = [];
  const fetch: FetchLike = async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ choices: [{ message: { content: JSON.stringify(answer) } }] }) };
  };
  const { app } = makeApp({
    AI_PROVIDER: 'openai', AI_MODEL: 'synthetic-model', AI_API_KEY: 'synthetic-test-key',
    AI_PAID_TIER_VERIFIED: 'true', AI_PROMPTS_FILE: prompts.file,
  }, { fetch });
  const { lawyer, employee } = await agents(app);
  await lawyer.put('/api/playbook-checklist').send({ id: 'eb1a_v1', scenario: 'I140_Only' }).expect(200);
  await lawyer.post('/api/playbook-analysis').send({ materialIds: [], includeTranscript: false }).expect(412);
  await employee.post('/api/consent').send({ agree: true }).expect(200);
  await employee.put('/api/questionnaire').send({ answers: { notes: 'Synthetic member' } }).expect(200);
  const file = await employee.post('/api/materials')
    .attach('file', Buffer.from('%PDF-1.4 synthetic'), { filename: 'synthetic.pdf', contentType: 'application/pdf' }).expect(201);
  await lawyer.put(`/api/playbook-checklist/materials/${file.body.id}`).send({
    playbookId: 'eb1a_v1', scenario: 'I140_Only', documentId: 'beneficiary_passport',
  }).expect(200);
  answer.documents[0].materialIds = [file.body.id];
  answer.evidence[0].materialIds = [file.body.id];
  answer.facts.beneficiary_given_name.materialIds = [file.body.id];

  const result = await lawyer.post('/api/playbook-analysis').send({ materialIds: [file.body.id], includeTranscript: false }).expect(200);
  assert.equal(calls.length, 1);
  assert.match(JSON.stringify(calls[0].messages[1].content), /source of truth/);
  assert.equal(result.body.analysis.facts.ieee_senior_member_status.value, 'Synthetic answer');
  assert.equal(result.body.analysis.documents.find((item: any) => item.id === 'beneficiary_passport').status, 'needs_supplementation');
  assert.equal((await lawyer.get('/api/playbook-checklist')).body.analysisCurrent, true);

  await employee.post('/api/petition/import-analysis').send({ generatedAt: result.body.analysis.generatedAt,
    factIds: ['beneficiary_given_name'], followUpIds: ['analysis-1'] }).expect(403);
  const imported = await lawyer.post('/api/petition/import-analysis').send({ generatedAt: result.body.analysis.generatedAt,
    factIds: ['beneficiary_given_name', 'ieee_senior_member_status'], followUpIds: ['analysis-1'] }).expect(200);
  assert.deepEqual(imported.body.importedFactIds, ['beneficiary_given_name', 'ieee_senior_member_status']);
  const petition = (await lawyer.get('/api/petition')).body;
  assert.equal(petition.facts.beneficiary_given_name.value, 'Synthetic');
  assert.deepEqual(petition.facts.beneficiary_given_name.sourceIds, [file.body.id]);
  assert.match(petition.followUps[0], /Synthetic follow up/);
  const form = await lawyer.get('/api/petition/forms/I-140').expect(200);
  assert.equal(form.body.rows.find((row: any) => row.fieldId === 'I140_BeneGivenName').value, 'Synthetic');
  assert.match(form.body.rows.find((row: any) => row.fieldId === 'I140_BeneGivenName').source, /synthetic.pdf/);
  const duplicateImport = await lawyer.post('/api/petition/import-analysis').send({ generatedAt: result.body.analysis.generatedAt,
    factIds: ['beneficiary_given_name'], followUpIds: ['analysis-1'] }).expect(200);
  assert.deepEqual(duplicateImport.body.skippedFactIds, ['beneficiary_given_name']);
  assert.equal(duplicateImport.body.importedFollowUpCount, 0);

  const request = await lawyer.post('/api/document-requests').send({
    title: 'Supplement passport scan', instructions: 'Upload a clear, complete copy.',
    checklistItem: { playbookId: 'eb1a_v1', scenario: 'I140_Only', documentId: 'beneficiary_passport' },
  }).expect(201);
  assert.equal(request.body.checklistItem.documentId, 'beneficiary_passport');
  assert.equal((await lawyer.get('/api/playbook-checklist')).body.openRequests[0].documentId, 'beneficiary_passport');
  await employee.put('/api/questionnaire').send({ answers: { notes: 'Changed source input' } }).expect(200);
  const stalePetition = await lawyer.get('/api/petition').expect(200);
  assert.equal(stalePetition.body.analysisImport, null);
  assert.equal(stalePetition.body.analysisStale, true);
  await lawyer.post('/api/petition/import-analysis').send({ generatedAt: result.body.analysis.generatedAt,
    factIds: ['beneficiary_given_name'], followUpIds: [] }).expect(409);
});

test('playbook blocking flags stop package assembly and attorney-review flags require sign-off acknowledgement', async t => {
  const prompts = promptsFile();
  t.after(() => fs.rmSync(prompts.dir, { recursive: true, force: true }));
  const answer: any = {
    facts: {
      beneficiary_lawful_entry: { value: false, confidence: 'high', materialIds: [] },
      criminal_history: { value: true, confidence: 'high', materialIds: [] },
    }, documents: [], evidence: [], scores: {}, riskFlags: [], followUps: [], timelineConflict: { detected: false, details: '' },
  };
  const fetch: FetchLike = async () => ({ ok: true, status: 200, headers: { get: () => null },
    json: async () => ({ choices: [{ message: { content: JSON.stringify(answer) } }] }) });
  const { app } = makeApp({ AI_PROVIDER: 'openai', AI_MODEL: 'synthetic-model', AI_API_KEY: 'synthetic-test-key',
    AI_PAID_TIER_VERIFIED: 'true', AI_PROMPTS_FILE: prompts.file }, { fetch });
  const { lawyer, employee } = await agents(app);
  await lawyer.put('/api/playbook-checklist').send({ id: 'marriage_gc_v1', scenario: 'USC_AOS' }).expect(200);
  await employee.post('/api/consent').send({ agree: true }).expect(200);
  const material = await employee.post('/api/materials').attach('file', Buffer.from('Synthetic attorney-review scenario'),
    { filename: 'history.txt', contentType: 'text/plain' }).expect(201);
  answer.facts.beneficiary_lawful_entry.materialIds = [material.body.id];
  answer.facts.criminal_history.materialIds = [material.body.id];
  const runAnalysis = async () => {
    const response = await lawyer.post('/api/playbook-analysis').send({ materialIds: [material.body.id], includeTranscript: false });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response;
  };
  let result = await runAnalysis();
  assert.ok(result.body.analysis.riskFlags.some((flag: any) => flag.id === 'unlawful_entry_aos_bar'));
  assert.ok(result.body.analysis.riskFlags.some((flag: any) => flag.id === 'criminal_risk'));
  assert.ok(result.body.analysis.riskFlags.some((flag: any) => flag.id === 'bona_fide_weak'));

  let draft = (await lawyer.get('/api/petition').expect(200)).body;
  await lawyer.put('/api/petition').send({ revision: draft.revision, facts: {}, followUps: [], letter: 'Synthetic package', exhibitIds: [material.body.id] }).expect(200);
  draft = (await lawyer.get('/api/petition').expect(200)).body;
  await lawyer.post('/api/petition/review').send({ revision: draft.revision, acknowledgedFlagIds: ['criminal_risk'] })
    .expect(409).expect(response => assert.match(response.body.error, /blocking playbook flag/));

  answer.facts.beneficiary_lawful_entry.value = true;
  answer.evidence = [1, 2, 3].map(index => ({ category: 'bona_fide_marriage', type: `joint record ${index}`,
    strength: 'high', materialIds: [material.body.id] }));
  result = await runAnalysis();
  assert.ok(!result.body.analysis.riskFlags.some((flag: any) => flag.id === 'unlawful_entry_aos_bar'));
  draft = (await lawyer.get('/api/petition').expect(200)).body;
  await lawyer.post('/api/petition/review').send({ revision: draft.revision, acknowledgedFlagIds: [] })
    .expect(409).expect(response => assert.match(response.body.error, /Acknowledge each/));
  await lawyer.post('/api/petition/review').send({ revision: draft.revision, acknowledgedFlagIds: ['criminal_risk'] }).expect(200);
  await lawyer.get('/api/petition/pdf').expect('Content-Type', /pdf/).expect(200);
});
