import { randomUUID } from 'crypto';
import type { Response, Router } from 'express';
import { allow, type AuthedRequest } from './auth';
import { casePlaybooks } from './caseTools';
import { playbookAnalysisFingerprint } from './playbookAnalysis';
import { hasCurrentConsent, type ConsentDocument } from './consent';
import type { DocumentRequest, Store } from './store';

export function mountDocumentRequests(router: Router, storeFor: (res: Response) => Store,
  consent: ConsentDocument | undefined, audit: (req: AuthedRequest, action: string, outcome?: 'ok', resource?: string) => unknown) {
  router.get('/document-requests', allow('lawyer', 'employee'), (_req, res) => {
    res.json({ requests: storeFor(res).read().documentRequests ?? [], closed: res.locals.matterStatus === 'closed' });
  });

  router.post('/document-requests', allow('lawyer'), (req: AuthedRequest, res) => {
    if (res.locals.matterStatus === 'closed') return res.status(409).json({ error: 'This case is closed' });
    const { title, instructions, checklistItem } = req.body ?? {};
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 120 ||
        typeof instructions !== 'string' || instructions.trim().length > 1000)
      return res.status(400).json({ error: 'Enter a document name and brief instructions' });
    const store = storeFor(res);
    const state = store.read();
    if ((state.documentRequests?.length ?? 0) >= 100)
      return res.status(409).json({ error: 'This case has reached its document request limit' });
    let link: DocumentRequest['checklistItem'];
    if (checklistItem !== undefined) {
      const selection = state.playbook;
      if (!selection || checklistItem?.playbookId !== selection.id || checklistItem?.scenario !== selection.scenario)
        return res.status(409).json({ error: 'The selected playbook changed. Reload the checklist.' });
      const playbook = casePlaybooks(state).find(item => item.id === selection.id);
      const document = playbook?.documents.find(item =>
        item.id === checklistItem.documentId && item.scenarios.includes(selection.scenario));
      if (!document) return res.status(400).json({ error: 'Select an item from the current checklist' });
      const analysis = state.playbookAnalysis;
      const analysisCurrent = !!analysis && analysis.playbookId === selection.id && analysis.scenario === selection.scenario &&
        analysis.sourceFingerprint === playbookAnalysisFingerprint(state, analysis.materialIds, analysis.includeTranscript);
      const needsSupplementation = analysisCurrent && analysis!.documents.some(item => item.id === document.id && item.status === 'needs_supplementation');
      if (!needsSupplementation && state.materials.some(file => file.checklistDocuments?.[selection.id] === document.id))
        return res.status(409).json({ error: 'This checklist item already has a linked file' });
      if (state.documentRequests?.some(request => ['requested', 'submitted', 'returned'].includes(request.status) &&
          request.checklistItem?.playbookId === selection.id && request.checklistItem.documentId === document.id))
        return res.status(409).json({ error: 'This checklist item already has an open request' });
      link = { playbookId: selection.id, scenario: selection.scenario, documentId: document.id };
    }
    const row: DocumentRequest = { id: randomUUID(), title: title.trim(), instructions: instructions.trim(),
      ...(link ? { checklistItem: link } : {}), status: 'requested', materialIds: [],
      revision: randomUUID(), updatedAt: new Date().toISOString() };
    store.update(state => { (state.documentRequests ??= []).push(row); });
    audit(req, 'document.request.send', 'ok', row.id);
    res.status(201).json(row);
  });

  router.put('/document-requests/:id/submit', allow('employee'), (req: AuthedRequest, res) => {
    if (res.locals.matterStatus === 'closed') return res.status(409).json({ error: 'This case is closed' });
    const { materialIds, revision } = req.body ?? {};
    if (!Array.isArray(materialIds) || !materialIds.length || materialIds.length > 10 ||
        !materialIds.every(id => typeof id === 'string') || new Set(materialIds).size !== materialIds.length)
      return res.status(400).json({ error: 'Select between 1 and 10 of your uploaded files' });
    const store = storeFor(res);
    const state = store.read();
    const employee = req.account!.id;
    if (!hasCurrentConsent(state, consent, employee)) return res.status(412).json({ error: 'Review the case consent before submitting files' });
    const row = state.documentRequests?.find(request => request.id === req.params.id);
    if (!row) return res.status(404).json({ error: 'Document request unavailable' });
    if (row.revision !== revision || !['requested', 'returned'].includes(row.status))
      return res.status(409).json({ error: 'This request changed. Refresh the document requests and try again.' });
    if (!materialIds.every(id => state.materials.some(file => file.id === id && file.ownerId === employee)))
      return res.status(400).json({ error: 'Select files you uploaded to this case' });
    const updated: DocumentRequest = { ...row, status: 'submitted', materialIds, revision: randomUUID(), updatedAt: new Date().toISOString() };
    store.update(current => {
      current.documentRequests = current.documentRequests!.map(request => request.id === row.id ? updated : request);
    });
    audit(req, 'document.request.submit', 'ok', row.id);
    res.json(updated);
  });

  router.put('/document-requests/:id/review', allow('lawyer'), (req: AuthedRequest, res) => {
    if (res.locals.matterStatus === 'closed') return res.status(409).json({ error: 'This case is closed' });
    const { decision, feedback, revision } = req.body ?? {};
    if (decision !== 'accepted' && decision !== 'returned' && decision !== 'canceled')
      return res.status(400).json({ error: 'Choose accept, return or cancel' });
    if (decision === 'returned' && (typeof feedback !== 'string' || !feedback.trim() || feedback.trim().length > 1000))
      return res.status(400).json({ error: 'Explain what the employee should change' });
    const store = storeFor(res);
    const state = store.read();
    const row = state.documentRequests?.find(request => request.id === req.params.id);
    if (!row) return res.status(404).json({ error: 'Document request unavailable' });
    const allowed = decision === 'canceled' ? row.status === 'requested' || row.status === 'returned' : row.status === 'submitted';
    if (!allowed || row.revision !== revision)
      return res.status(409).json({ error: 'This request changed. Refresh the document requests and try again.' });
    const link = decision === 'accepted' ? row.checklistItem : undefined;
    if (link) {
      const playbook = casePlaybooks(state).find(item => item.id === link.playbookId);
      if (!playbook?.documents.some(item => item.id === link.documentId && item.scenarios.includes(link.scenario)))
        return res.status(409).json({ error: 'The linked checklist item changed. Return the request and send a new one from the checklist.' });
      const files = state.materials.filter(file => row.materialIds.includes(file.id));
      if (files.length !== row.materialIds.length)
        return res.status(409).json({ error: 'A submitted file is no longer available. Return the request for a replacement.' });
      if (files.some(file => {
        const existing = file.checklistDocuments?.[link.playbookId];
        return existing && existing !== link.documentId;
      })) return res.status(409).json({ error: 'A file is linked to another checklist item. Update that link or return the request.' });
    }
    const updated: DocumentRequest = { ...row, status: decision,
      feedback: decision === 'returned' ? feedback.trim() : undefined, revision: randomUUID(), updatedAt: new Date().toISOString() };
    store.update(current => {
      current.documentRequests = current.documentRequests!.map(request => request.id === row.id ? updated : request);
      if (link) for (const file of current.materials) {
        if (row.materialIds.includes(file.id)) (file.checklistDocuments ??= {})[link.playbookId] = link.documentId;
      }
    });
    audit(req, 'document.request.' + decision, 'ok', row.id);
    res.json(updated);
  });
}
