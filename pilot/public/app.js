// Minimal vanilla UI for the private pilot. All authorization is enforced server-side;
// this file only renders what the API returns for the signed-in role.
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => (k.startsWith('on') ? n.addEventListener(k.slice(2), v) : n.setAttribute(k, v)));
    kids.flat().forEach((k) => n.append(k instanceof Node ? k : document.createTextNode(String(k ?? ''))));
    return n;
  };
  async function api(method, url, body, isForm) {
    const opts = { method, credentials: 'same-origin', headers: {} };
    if (body && !isForm) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    if (isForm) opts.body = body;
    const r = await fetch(url, opts);
    const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
    if (!r.ok) throw Object.assign(new Error((data && data.error) || r.statusText), { status: r.status });
    // Any change in a guided trial can complete a walkthrough step, so refresh the guide.
    if (method !== 'GET' && trialRole && !url.startsWith('/trial/')) void loadTrialProgress();
    return data;
  }
  let trialRole = null;
  const STATUSES = ['invited', 'intake', 'in_review', 'documents_needed', 'drafting', 'filed', 'closed'];
  const roleLabels = { enterprise: 'HR', lawyer: 'Attorney', employee: 'Employee', admin: 'Administrator' };
  const trialToken = () => new URLSearchParams(location.hash.slice(1)).get('trial');
  const caseStatusLabels = {
    invited: 'Invitation pending', intake: 'Collecting information', in_review: 'Attorney review',
    documents_needed: 'Documents requested', drafting: 'Preparing application', filed: 'Filed', closed: 'Closed',
  };

  function questionnaireView(q, empty = 'No questionnaire answers yet.') {
    const titles = new Map(q.questions.map(question => [question.id, question.text]));
    const answers = Object.entries(q.answers).filter(([, answer]) => answer.trim());
    return el('div', {},
      el('p', { class: 'muted' }, q.submittedAt ? 'Submitted ' + new Date(q.submittedAt).toLocaleString() :
        answers.length ? 'Saved by the employee. Awaiting submission.' : empty),
      answers.length ? el('dl', { class: 'questionnaire-answers' }, answers.map(([id, answer]) =>
        el('div', {}, el('dt', {}, titles.get(id) || id.replace(/[_-]/g, ' ')), el('dd', {}, answer)))) :
        q.submittedAt ? el('p', { class: 'muted' }, 'No answers were provided.') : '');
  }

  function taskButton(text, run, feedback, attrs = {}) {
    const button = el('button', { type: 'button', ...attrs, onclick: async () => {
      button.disabled = true;
      feedback.textContent = '';
      try { await run(); }
      catch (error) { feedback.textContent = error.message; }
      finally { button.disabled = false; }
    } }, text);
    return button;
  }

  function autoRefreshWhenIdle(region, refresh) {
    let stopped = false;
    let refreshing = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    const check = () => {
      if (!region.isConnected) return stop();
      if (refreshing || document.hidden || region.contains(document.activeElement)) return;
      refreshing = true;
      Promise.resolve(refresh()).finally(() => { refreshing = false; });
    };
    const onVisibility = () => {
      if (!document.hidden) check();
    };
    const timer = setInterval(check, 20000);
    document.addEventListener('visibilitychange', onVisibility);
  }

  function consentPanel(base, consent, refresh) {
    const panel = el('section', { class: 'card' }, el('h3', {}, 'Case consent'));
    const document = consent.document;
    if (!document) {
      panel.append(el('p', { class: 'notice' }, 'Your attorney has not made the consent document available yet. Contact them to continue.'));
      return panel;
    }
    const feedback = el('p', { role: 'alert' });
    const agree = el('button', { class: 'button-primary', type: 'button', onclick: async () => {
      agree.disabled = true;
      try {
        await api('POST', base + '/consent', { agree: true, digest: document.digest });
        await refresh();
      } catch (error) { feedback.textContent = error.message; }
      finally { agree.disabled = false; }
    } }, 'I have read and agree');
    panel.append(el('p', { class: 'muted' }, document.preview ? 'Sample consent for the fictional preview' : 'Version ' + document.version),
      el('div', { class: 'consent-text' }, document.text), agree, feedback);
    return panel;
  }

  async function boot(trialTarget) {
    try {
      const me = await api('GET', '/api/me');
      if (trialToken() !== null) return;
      $('#login').hidden = true; $('#app').hidden = false;
      $('#account').hidden = false;
      $('#synthetic-demo').hidden = !me.syntheticDemo;
      $('#who').textContent = `${me.name} · ${roleLabels[me.role] || me.role}`;
      $('#trial-roles').hidden = !me.guidedTrial;
      $('#logout').textContent = me.guidedTrial ? 'End trial' : 'Sign out';
      if (!me.guidedTrial) { trialFeedbackPrompted = false; $('#trial-feedback-status').textContent = ''; }
      trialRole = me.guidedTrial ? me.role : null;
      if (me.guidedTrial) renderTrialRoles(me.role);
      try { await render(me, false, me.guidedTrial ? trialTarget : undefined); }
      catch (e) { $('#view').replaceChildren(el('p', { class: 'notice error', role: 'alert' }, e.message)); }
      if (me.guidedTrial) await loadTrialProgress();
    } catch (e) {
      if (trialToken() !== null) return;
      $('#app').hidden = true; $('#login').hidden = false;
      $('#account').hidden = true;
      $('#trial-roles').hidden = true;
      trialRole = null;
      $('#view').replaceChildren();
    }
  }

  async function switchTrialRole(role, target) {
    if (role !== trialRole) await api('POST', '/trial/role', { role });
    await boot(target);
    if (!target) $('#trial-role-buttons [aria-pressed="true"]')?.focus();
  }

  let trialProgressRequest = 0;
  async function loadTrialProgress() {
    const request = ++trialProgressRequest;
    let progress;
    try { progress = await api('GET', '/trial/progress'); }
    catch { return; }
    if (request !== trialProgressRequest || !trialRole) return;
    const done = progress.steps.filter(step => step.done).length;
    $('#trial-count').textContent = `(${done} of ${progress.steps.length} done)`;
    $('#trial-steps').replaceChildren(...progress.steps.map(step => el('li', { class: step.done ? 'done' : '' },
      el('span', { class: 'trial-step-role' }, roleLabels[step.role]), ' ', step.title,
      step.done ? el('span', { class: 'visually-hidden' }, ' (done)') : '')));
    const next = progress.next;
    const box = $('#trial-next');
    if (!next) box.replaceChildren(el('p', {}, el('strong', {}, 'Walkthrough complete. '),
      'You followed the case from HR request to accepted documents. Feel free to keep exploring.'));
    else {
      const feedback = $('#trial-role-error');
      const current = next.role === trialRole;
      const target = { step: next.id, matterId: progress.matterId };
      const label = current ? trialActionLabels[next.id] : 'Switch to ' + roleLabels[next.role];
      box.replaceChildren(el('p', {}, el('strong', {}, current ? 'Your next step: ' : 'Next step for ' + roleLabels[next.role] + ': '), next.title + '.'),
        taskButton(label, () => switchTrialRole(next.role, target), feedback, { class: 'button-primary' }));
    }
    $('#trial-expiry').textContent = 'Trial ends ' + new Date(progress.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '.';
    const stuck = $('#trial-stuck');
    const chosen = stuck.value;
    stuck.replaceChildren(el('option', { value: 'none' }, 'Nowhere'),
      ...progress.steps.map(step => el('option', { value: step.id }, roleLabels[step.role] + ': ' + step.title)));
    stuck.value = [...stuck.options].some(option => option.value === chosen) ? chosen : 'none';
    if (progress.feedbackSent && !$('#trial-feedback-status').textContent)
      $('#trial-feedback-status').textContent = 'Feedback sent. You can send an update at any time.';
    if (!next && !progress.feedbackSent && !trialFeedbackPrompted) {
      trialFeedbackPrompted = true;
      $('#trial-feedback').open = true;
    }
  }
  let trialFeedbackPrompted = false;

  $('#trial-feedback-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    const submit = form.querySelector('button[type=submit]');
    const status = $('#trial-feedback-status');
    submit.disabled = true;
    status.textContent = '';
    try {
      await api('POST', '/trial/feedback', { ease: Number(data.get('ease')), stuck: data.get('stuck'), comment: data.get('comment') });
      status.textContent = 'Thank you. Your organizer can now see your feedback.';
    } catch (error) { status.textContent = error.message; }
    finally { submit.disabled = false; }
  });

  // Starting over discards the trial case, so the first click only asks for confirmation.
  const resetTrial = $('#trial-reset');
  let resetArmed = null;
  function disarmReset() {
    clearTimeout(resetArmed);
    resetArmed = null;
    resetTrial.textContent = 'Start over';
    resetTrial.classList.remove('button-danger');
  }
  resetTrial.addEventListener('click', async () => {
    const status = $('#trial-reset-status');
    if (!resetArmed) {
      resetTrial.textContent = 'Discard this trial case and start over';
      resetTrial.classList.add('button-danger');
      status.textContent = 'Select again to confirm. Your feedback is kept.';
      resetArmed = setTimeout(() => { disarmReset(); status.textContent = ''; }, 8000);
      return;
    }
    disarmReset();
    resetTrial.disabled = true;
    status.textContent = '';
    try {
      await api('POST', '/trial/reset');
      await boot();
      status.textContent = 'A new trial case is ready. You are signed in as HR.';
      $('#trial-role-buttons [aria-pressed="true"]')?.focus();
    } catch (error) { status.textContent = error.message; }
    finally { resetTrial.disabled = false; }
  });

  function renderTrialRoles(current) {
    const options = ['enterprise', 'lawyer', 'employee'];
    const feedback = $('#trial-role-error');
    feedback.textContent = '';
    const buttons = options.map(role => el('button', { type: 'button', 'aria-pressed': String(role === current),
      ...(role === current ? { class: 'button-primary' } : {}), onclick: async () => {
        if (role === current) return;
        buttons.forEach(button => { button.disabled = true; });
        feedback.textContent = '';
        try { await switchTrialRole(role); }
        catch (error) { feedback.textContent = error.message; }
        finally { buttons.forEach(button => { button.disabled = false; }); }
      } }, roleLabels[role]));
    $('#trial-role-buttons').replaceChildren(...buttons);
  }

  const trialActionLabels = {
    hr_request: 'Open case request form', hr_revise: 'Open returned request', hr_progress: 'View case progress',
    attorney_accept: 'Open HR request', attorney_invite: 'Open employee invitation',
    attorney_documents: 'Open document request form', attorney_review: 'Review submitted document',
    employee_accept: 'Find case invitation', employee_consent: 'Open case consent',
    employee_questionnaire: 'Open questionnaire', employee_documents: 'Open document requests',
  };

  const startTrial = $('#trial-start');
  function showTrialLink() {
    if (trialToken() === null) return false;
    $('#login').hidden = $('#app').hidden = $('#account').hidden = true;
    $('#trial-error').textContent = '';
    $('#trial-welcome').hidden = false;
    startTrial.focus();
    return true;
  }

  function closeTrialLink() {
    history.replaceState(history.state, '', location.pathname + location.search);
    $('#trial-welcome').hidden = true;
    return boot();
  }

  startTrial.addEventListener('click', async () => {
    const token = trialToken();
    startTrial.disabled = $('#trial-back').disabled = true;
    $('#trial-error').textContent = '';
    try {
      await api('POST', '/trial/redeem', { token });
      if (token !== trialToken()) return;
      await closeTrialLink();
      $('#trial-role-buttons [aria-pressed="true"]')?.focus();
    } catch (error) {
      if (token === trialToken())
        $('#trial-error').textContent = error.status === 404 ? 'Trial links are unavailable here. Ask your organizer for help.' : error.message;
    } finally { startTrial.disabled = $('#trial-back').disabled = false; }
  });
  $('#trial-back').addEventListener('click', closeTrialLink);
  window.addEventListener('hashchange', () => {
    if (!showTrialLink() && !$('#trial-welcome').hidden) {
      $('#trial-welcome').hidden = true;
      void boot();
    }
  });
  $('#trial-link-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.target;
    const buttons = [...form.querySelectorAll('button[type=submit]')];
    const feedback = $('#trial-link-status');
    const data = new FormData(form);
    const key = data.get('key');
    const activity = event.submitter?.value === 'activity';
    form.reset();
    buttons.forEach(button => { button.disabled = true; });
    $('#trial-share').hidden = true;
    feedback.textContent = '';
    try {
      if (activity) {
        renderTrialActivity(await api('POST', '/trial/activity', { key }));
        feedback.textContent = 'Trial activity updated ' + new Date().toLocaleTimeString() + '.';
        return;
      }
      const link = await api('POST', '/trial/links', { key, note: data.get('note') });
      $('#trial-share-url').value = new URL(link.path, location.origin).href;
      $('#trial-share').hidden = false;
      feedback.textContent = 'Link expires ' + new Date(link.expiresAt).toLocaleString() + '.';
      $('#trial-share-url').select();
    } catch (error) { feedback.textContent = error.message; }
    finally { buttons.forEach(button => { button.disabled = false; }); }
  });

  const trialStepTitles = {
    hr_request: 'HR: start a case request', attorney_accept: 'Attorney: accept the request',
    attorney_invite: 'Attorney: invite the employee', employee_accept: 'Employee: accept the invitation',
    employee_consent: 'Employee: review consent', employee_questionnaire: 'Employee: submit the questionnaire',
    attorney_documents: 'Attorney: request a document', employee_documents: 'Employee: submit a document',
    attorney_review: 'Attorney: accept the document', hr_progress: 'HR: check progress',
  };
  function renderTrialActivity(rows) {
    const box = $('#trial-activity');
    box.hidden = false;
    const when = value => value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
    box.replaceChildren(el('h3', {}, 'Trial activity'),
      el('p', { class: 'muted' }, 'Activity resets when the demo restarts. Links stay valid until they expire.'),
      ...(rows.length ? rows.map(row => {
        const completed = row.total > 0 && row.done === row.total;
        const expired = Date.parse(row.expiresAt) <= Date.now();
        const status = completed ? 'Completed' : row.openedAt ? 'In progress' : 'Not started';
        const session = row.active ? 'Session active' : row.openedAt ? 'Session ended' : '';
        const card = el('article', { class: 'trial-activity-row' },
          el('div', { class: 'enterprise-request-heading' }, el('h4', {}, row.note || 'Link ' + row.id),
            el('span', { class: 'status-pill', 'data-status': completed ? 'closed' : row.openedAt ? 'in_review' : 'idle' }, status)),
          el('p', {}, row.total ? `${row.done} of ${row.total} steps done` : 'No steps yet',
            row.resets ? ` · started over ${row.resets} ${row.resets === 1 ? 'time' : 'times'}` : ''),
          el('p', { class: 'muted' }, [session, expired && 'Link expired', row.createdAt && 'Created ' + when(row.createdAt), row.lastActiveAt && 'Last active ' + when(row.lastActiveAt),
            'Link expires ' + when(row.expiresAt)].filter(Boolean).join(' · ')));
        if (row.feedback) card.append(el('blockquote', { class: 'trial-activity-feedback' },
          el('strong', {}, `Ease ${row.feedback.ease} of 5`),
          ' · Needed help: ' + (row.feedback.stuck === 'none' ? 'nowhere' : trialStepTitles[row.feedback.stuck] || row.feedback.stuck),
          row.feedback.comment ? el('p', {}, row.feedback.comment) : ''));
        return card;
      }) : [el('p', { class: 'muted' }, 'No trial links yet.')]));
  }
  $('#trial-copy').addEventListener('click', async () => {
    const input = $('#trial-share-url');
    try {
      await navigator.clipboard.writeText(input.value);
      $('#trial-link-status').textContent = 'Link copied.';
    } catch { input.select(); }
  });

  $('#login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    const submit = ev.target.querySelector('button[type=submit]');
    submit.disabled = true;
    $('#login-error').textContent = '';
    try { await api('POST', '/auth/login', { email: f.get('email'), password: f.get('password') }); ev.target.reset(); await boot(); }
    catch (e) { $('#login-error').textContent = e.status === 429 ? 'Too many attempts. Wait a moment and try again.' :
      e.status === 401 ? 'Check your email and password, then try again.' : 'Sign-in is unavailable. Try again in a moment.'; }
    finally { submit.disabled = false; }
  });
  $('#logout').addEventListener('click', async () => { await api('POST', '/auth/logout'); boot(); });

  function materialsTable(list, lawyer, base = '/api') {
    if (!list.length) return el('p', { class: 'muted' }, 'No materials uploaded.');
    const filenameEdits = new Map();
    const columns = lawyer ? ['File name', 'Uploaded', 'Category', 'Download'] : ['File', 'Uploaded', 'Download'];
    const rows = list.map((m) => {
      const filename = lawyer ? el('input', { 'aria-label': `File name for ${m.filename}`, maxlength: 200, value: m.filename }) : m.filename;
      if (lawyer) filenameEdits.set(m.id, { material: m, input: filename, original: m.filename });
      return el('tr', {},
        el('td', {}, filename), el('td', {}, new Date(m.uploadedAt).toLocaleString()),
        lawyer ? [el('td', {}, el('input', { 'aria-label': `Category for ${m.filename}`, value: m.category || '', onchange: (e) => api('PUT', `/api/materials/${m.id}/category`, { category: e.target.value }) }))] : [],
        el('td', {}, el('button', { type: 'button', 'aria-label': 'Download ' + m.filename, onclick: async () => {
          // short-lived signed URL, bound to this session
          const { url } = await api('POST', `${base}/materials/${m.id}/download-url`); window.location.assign(url);
        } }, 'Download')));
    });
    const table = el('table', {}, el('thead', {}, el('tr', {}, columns.map(column => el('th', { scope: 'col' }, column)))), el('tbody', {}, rows));
    if (!lawyer) return el('div', { class: 'table-scroll' }, table);
    const feedback = el('p', { role: 'status' });
    const save = taskButton('Save changed file names', async () => {
      const changes = [...filenameEdits].flatMap(([id, row]) => row.input.value.trim() !== row.original
        ? [{ id, expectedFilename: row.original, filename: row.input.value.trim() }] : []);
      if (!changes.length) throw new Error('Change at least one filename first.');
      const result = await api('PUT', base + '/materials/filenames', { changes });
      for (const renamed of result.renamed) {
        const row = filenameEdits.get(renamed.id);
        if (row) { row.original = renamed.filename; row.material.filename = renamed.filename; row.input.value = renamed.filename; }
      }
      feedback.textContent = `${result.renamed.length} filename${result.renamed.length === 1 ? '' : 's'} updated.`;
    }, feedback);
    return el('div', {}, el('div', { class: 'table-scroll' }, table), save, feedback);
  }
  function uploadForm(after, base = '/api') {
    const input = el('input', { type: 'file', 'aria-label': 'File to upload' });
    const feedback = el('p', { role: 'status' });
    return el('div', {}, input, taskButton('Upload file', async () => {
      if (!input.files[0]) throw new Error('Choose a file to upload.');
      const uploaded = input.files[0].name;
      await uploadMaterial(base, input.files[0]);
      input.value = '';
      await after();
      feedback.textContent = uploaded + ' uploaded.';
    }, feedback, { class: 'button-primary' }), feedback);
  }

  function uploadMaterial(base, file) {
    const form = new FormData();
    form.append('file', file);
    return api('POST', base + '/materials', form, true);
  }

  async function renderPlaybookChecklist(panel, base, requestItem) {
    const url = base + '/playbook-checklist';
    panel.replaceChildren(el('h3', {}, 'Playbook checklist'),
      el('p', { class: 'muted' }, 'Choose a playbook and filing scenario to see which documents to collect.'));
    const feedback = el('p', { role: 'status' });
    panel.append(feedback);
    try {
      const { catalog, selection, documents, materials, classifyAvailable, openRequests = [], closed,
        analysis, analysisCurrent, analysisAvailable, hasTranscript } = await api('GET', url);
      const playbook = el('select', { required: '' }, el('option', { value: '' }, 'Select a playbook'),
        catalog.map(p => el('option', { value: p.id }, p.caseType === 'unknown' ? 'General intake' : p.caseType)));
      const scenario = el('select', { required: '' });
      function updateScenarios() {
        const selected = catalog.find(p => p.id === playbook.value);
        scenario.replaceChildren(el('option', { value: '' }, 'Select a scenario'),
          ...Object.entries(selected?.scenarios || {}).map(([id, name]) => el('option', { value: id }, name)));
      }
      playbook.value = selection?.id || '';
      updateScenarios();
      scenario.value = selection?.scenario || '';
      playbook.addEventListener('change', updateScenarios);
      const save = el('button', {}, 'Apply playbook');
      panel.append(el('form', { onsubmit: async ev => {
        ev.preventDefault();
        save.disabled = true;
        try {
          await api('PUT', url, { id: playbook.value, scenario: scenario.value });
          await renderPlaybookChecklist(panel, base, requestItem);
        } catch (e) { feedback.textContent = e.message; }
        finally { save.disabled = false; }
      } }, el('label', {}, 'Playbook', playbook), el('label', {}, 'Scenario', scenario), save));
      if (!selection || !documents.length) return;

      if (analysisAvailable || analysis) {
        const analysisCard = el('section', { class: 'analysis-card', 'aria-label': 'Structured case analysis' },
          el('h4', {}, 'Structured case analysis'));
        const analysisStatus = el('p', { class: 'muted', role: 'status' });
        if (analysis && !analysisCurrent) analysisStatus.textContent = 'Case inputs changed since this analysis. Rerun it before using its findings.';
        else if (analysis) analysisStatus.textContent = 'AI-supported attorney draft · Generated ' + new Date(analysis.generatedAt).toLocaleString();
        if (analysisAvailable) {
          const choices = materials.filter(material => material.analyzable).map(material => {
            const checked = el('input', { type: 'checkbox', checked: '' });
            return { id: material.id, checked, row: el('label', {}, checked, ' ', material.filename) };
          });
          const withTranscript = el('input', { type: 'checkbox', ...(hasTranscript ? { checked: '' } : {}), disabled: !hasTranscript });
          const run = el('button', { type: 'button', class: 'button-primary', onclick: async () => {
            run.disabled = true;
            analysisStatus.textContent = 'Analyzing selected case materials…';
            try {
              await api('POST', base + '/playbook-analysis', {
                materialIds: choices.filter(choice => choice.checked.checked).map(choice => choice.id),
                includeTranscript: withTranscript.checked,
              });
              await renderPlaybookChecklist(panel, base, requestItem);
            } catch (error) { analysisStatus.textContent = error.message; }
            finally { run.disabled = false; }
          } }, 'Run structured analysis');
          analysisCard.append(el('p', { class: 'muted' }, 'Reviews selected files and questionnaire answers against this playbook. Results are a draft for attorney review.'),
            el('fieldset', {}, el('legend', {}, 'Files to include'), choices.map(choice => choice.row),
              el('label', {}, withTranscript, ' Include saved consultation transcript')),
            run);
        } else if (!analysis) {
          analysisStatus.textContent = 'Structured analysis is unavailable until the attorney has current case consent and a verified AI provider is configured.';
        }
        analysisCard.append(analysisStatus);
        if (analysis && analysisCurrent) {
          const scoreRows = Object.entries(analysis.scores).map(([id, value]) => el('div', {},
            el('dt', {}, id.replace(/[A-Z]/g, letter => ' ' + letter).replace(/^./, letter => letter.toUpperCase())),
            el('dd', {}, value.score === null ? 'Not scored' : value.score + '/100',
              el('span', { class: 'muted' }, ' · ' + (value.basis === 'playbook_rule' ? 'Playbook rule' : 'AI estimate')),
              ' · ' + value.reasoning)));
          analysisCard.append(el('h5', {}, 'Readiness scores'), el('dl', { class: 'analysis-scores' }, scoreRows));
          if (analysis && analysisCurrent && analysis.riskFlags.length) analysisCard.append(el('h5', {}, 'Attorney review flags'),
            el('ul', {}, analysis.riskFlags.map(flag => {
              const sources = [
                ...(flag.sourceFactIds || []).map(id => 'Fact: ' + id.replaceAll('_', ' ')),
                ...(flag.sourceEvidenceIds || []).map(id => 'Evidence category: ' + id.replaceAll('_', ' ')),
                ...(flag.answerIds || []).map(id => 'Questionnaire: ' + id),
                ...(flag.materialIds || []).map(id => materials.find(material => material.id === id)?.filename || 'Selected file'),
              ];
              return el('li', {}, el('strong', {}, flag.severity + ' · ' + (flag.basis === 'ai_signal' ? 'AI signal: ' : 'Rule: ') + flag.label), ' — ', flag.message,
                sources.length ? el('div', { class: 'muted' }, 'Triggered by: ' + sources.join(', ')) : '');
            })));
          if (analysis && analysisCurrent && analysis.evidence.length) analysisCard.append(el('h5', {}, 'Evidence map'), el('ul', {}, analysis.evidence.map(item =>
            el('li', {}, item.category + ' · ' + item.type + ' · ' + item.strength + ' · ' +
              item.materialIds.map(id => materials.find(material => material.id === id)?.filename || 'Selected file').join(', ')))));
          if (analysis && analysisCurrent && Object.keys(analysis.facts).length) {
            const factRows = Object.entries(analysis.facts).map(([id, fact]) => el('li', {}, el('strong', {}, id.replaceAll('_', ' ') + ': '),
              typeof fact.value === 'string' ? fact.value : JSON.stringify(fact.value), ' · ', fact.confidence, ' · ',
              [...fact.materialIds.map(source => materials.find(material => material.id === source)?.filename || 'Selected file'),
                ...fact.answerIds.map(source => 'Questionnaire: ' + source)].join(', ')));
            analysisCard.append(el('details', {}, el('summary', {}, 'Extracted facts and sources'), el('ul', {}, factRows)));
          }
          if (analysis && analysisCurrent && analysis.followUps.length) analysisCard.append(el('h5', {}, 'Follow-up questions'), el('ul', {}, analysis.followUps.map(item =>
            el('li', {}, el('strong', {}, item.priority.toUpperCase() + ': '), item.question, item.reason ? ' — ' + item.reason : ''))));
          if (analysis && analysisCurrent && analysis.timelineConflict.detected) analysisCard.append(el('p', { class: 'notice' },
            'Possible timeline conflict · ' + analysis.timelineConflict.details));
        }
        panel.append(analysisCard);
      }

      const outstanding = documents.filter(d => d.required &&
        (['missing', 'needs_supplementation'].includes(d.analysisStatus) ||
          (!d.analysisStatus && !materials.some(m => m.documentId === d.id)))).length;
      panel.append(el('p', {}, outstanding + ' required checklist items awaiting a linked file.'),
        el('ul', {}, documents.map(d => {
          const linked = materials.filter(m => m.documentId === d.id).map(m => m.filename);
          const pending = openRequests.find(request => request.documentId === d.id);
          const status = pending && {
            requested: 'Requested from employee', submitted: 'Ready for attorney review', returned: 'Replacement requested',
          }[pending.status];
          return el('li', {}, d.label, ' (' + (d.required ? 'required' : 'optional') + ')',
            linked.length ? ' · ' + linked.join(', ') : ' · No file linked',
            d.analysisStatus ? el('p', { class: 'muted' }, 'Analysis: ' + d.analysisStatus.replaceAll('_', ' ') + (d.analysisReason ? ' · ' + d.analysisReason : '')) : '',
            status ? el('p', { class: 'muted' }, status) : '',
            requestItem && !closed && !pending && (!linked.length || d.analysisStatus === 'needs_supplementation') ? el('p', {},
              el('button', { type: 'button', onclick: () => requestItem(d, selection),
                'aria-label': 'Request ' + d.label }, 'Request this document')) : '');
        })));
      if (!materials.length) return;
      const file = el('select', {}, materials.map(m => el('option', { value: m.id }, m.filename)));
      const item = el('select', {}, el('option', { value: '' }, 'No linked item'),
        documents.map(d => el('option', { value: d.id }, d.label)));
      function showLink() {
        item.value = materials.find(m => m.id === file.value).documentId || '';
        if (item.selectedIndex < 0) item.value = '';
      }
      file.addEventListener('change', showLink);
      showLink();
      const link = el('button', {}, 'Save file link');
      panel.append(el('form', { onsubmit: async ev => {
        ev.preventDefault();
        link.disabled = true;
        try {
          await api('PUT', url + '/materials/' + file.value, {
            playbookId: selection.id, scenario: selection.scenario, documentId: item.value || null,
          });
          await renderPlaybookChecklist(panel, base, requestItem);
        } catch (e) { feedback.textContent = e.message; }
        finally { link.disabled = false; }
      } }, el('label', {}, 'Uploaded file', file), el('label', {}, 'Checklist item', item), link));
      if (classifyAvailable && materials.some(m => m.classifiable)) {
        const candidates = materials.filter(m => m.classifiable).map(m => {
          const input = el('input', { type: 'checkbox' });
          return { id: m.id, input, label: el('label', {}, input, ' ', m.filename) };
        });
        const suggestions = el('div');
        const classify = el('button', { type: 'button', onclick: async () => {
          classify.disabled = true;
          try {
            const materialIds = candidates.filter(candidate => candidate.input.checked).map(candidate => candidate.id);
            const result = await api('POST', base + '/case-tools/ai/classify', { materialIds });
            suggestions.replaceChildren(...result.links.map(proposal => {
              const material = materials.find(m => m.id === proposal.materialId);
              const doc = documents.find(d => d.id === proposal.documentId);
              const apply = el('button', { type: 'button', onclick: async () => {
                apply.disabled = true;
                try {
                  await api('PUT', url + '/materials/' + material.id, {
                    playbookId: selection.id, scenario: selection.scenario, documentId: doc.id,
                  });
                  apply.textContent = 'Applied';
                  refresh.disabled = false;
                } catch (error) { feedback.textContent = error.message; }
                finally { apply.disabled = apply.textContent === 'Applied'; }
              } }, 'Apply link');
              return el('p', {}, material.filename + ' → ' + doc.label, ' ', apply);
            }));
            if (!result.links.length) suggestions.textContent = 'No matching checklist items suggested.';
          } catch (error) { feedback.textContent = error.message; }
          finally { classify.disabled = false; }
        } }, 'Suggest file classifications');
        const refresh = el('button', { type: 'button', disabled: '', onclick: () => renderPlaybookChecklist(panel, base, requestItem) }, 'Refresh checklist');
        panel.append(el('fieldset', {}, el('legend', {}, 'Files to send for classification'), candidates.map(candidate => candidate.label),
          classify, suggestions, refresh));
      }
    } catch (e) { feedback.textContent = e.message; }
  }

  async function openPetition(panel, base) {
    const url = base + '/petition';
    panel.replaceChildren(el('h3', {}, 'Petition preparation'));
    const feedback = el('p', { role: 'status' });
    panel.append(feedback);
    const reload = () => openPetition(panel, base);
    const action = (text, run) => {
      const button = el('button', { type: 'button', onclick: async () => {
        button.disabled = true;
        feedback.textContent = '';
        try { await run(); } catch (e) { feedback.textContent = e.message; }
        finally { button.disabled = false; }
      } }, text);
      return button;
    };
    try {
      const draft = await api('GET', url);
      const { questions } = await api('GET', base + '/questionnaire');
      const sources = [
        ...draft.materials.map(file => [file.id, file.filename]),
        ...questions.map(question => ['answer:' + question.id, 'Questionnaire: ' + question.text]),
        ['consultation', 'Consultation transcript'],
      ];
      if (draft.analysisStale) panel.append(el('p', { class: 'notice' }, 'Structured analysis is stale. Rerun it from the materials checklist before importing findings.'));
      if (draft.analysisImport) {
        const analysis = draft.analysisImport;
        const factChoices = Object.entries(analysis.facts).filter(([id]) => Object.hasOwn(draft.fields, id)).map(([id, fact]) => {
          const input = el('input', { type: 'checkbox', value: id });
          const citations = [...fact.materialIds.map(sourceId => draft.materials.find(file => file.id === sourceId)?.filename || 'Case material'),
            ...fact.answerIds.map(sourceId => 'Questionnaire: ' + (questions.find(question => question.id === sourceId)?.text || sourceId))];
          return { input, label: el('label', {}, input, ' ', el('strong', {}, draft.fields[id]), ': ',
            typeof fact.value === 'string' ? fact.value : JSON.stringify(fact.value),
            el('small', {}, 'Source: ' + citations.join(' · '))) };
        });
        const followUpChoices = analysis.followUps.map(item => {
          const input = el('input', { type: 'checkbox', value: item.id });
          return { input, label: el('label', {}, input, ' ', item.priority.toUpperCase() + ': ' + item.question,
            item.reason ? el('small', {}, item.reason) : '') };
        });
        const importButton = action('Import selected findings into petition draft', async () => {
          const result = await api('POST', url + '/import-analysis', {
            generatedAt: analysis.generatedAt,
            factIds: factChoices.filter(choice => choice.input.checked).map(choice => choice.input.value),
            followUpIds: followUpChoices.filter(choice => choice.input.checked).map(choice => choice.input.value),
          });
          feedback.textContent = `Imported ${result.importedFactIds.length} facts and ${result.importedFollowUpCount} follow-ups. Existing facts were kept.`;
          await reload();
        });
        importButton.disabled = true;
        const updateImportButton = () => { importButton.disabled = ![...factChoices, ...followUpChoices].some(choice => choice.input.checked); };
        [...factChoices, ...followUpChoices].forEach(choice => choice.input.addEventListener('change', updateImportButton));
        panel.append(el('section', { class: 'analysis-card', 'aria-label': 'Import structured analysis into petition' },
          el('h4', {}, 'Review structured analysis for petition'),
          el('p', { class: 'muted' }, 'Select the sourced facts and follow-ups to add. Existing petition facts will not be overwritten; review the imported draft before using it.'),
          factChoices.length ? el('fieldset', {}, el('legend', {}, 'Facts and sources'), factChoices.map(choice => choice.label)) : '',
          followUpChoices.length ? el('fieldset', {}, el('legend', {}, 'Follow-up questions'), followUpChoices.map(choice => choice.label)) : '',
          importButton));
      }
      const factInputs = Object.entries(draft.fields).map(([id, title]) => {
        const value = el('input', { value: draft.facts[id]?.value || '', maxlength: 2000 });
        const source = el('select', {}, el('option', { value: '' }, 'Attorney entry'),
          sources.map(([key, name]) => el('option', { value: key }, name)), el('option', { value: '__other' }, 'Other source'));
        const other = el('input', { maxlength: 300 });
        let sourceIds = draft.facts[id]?.sourceIds ?? [];
        const otherLabel = el('label', { hidden: '' }, 'Describe the source', other);
        source.addEventListener('change', () => { sourceIds = []; otherLabel.hidden = source.value !== '__other'; });
        function setSource(reference) {
          const known = sources.some(([key]) => key === reference);
          source.value = known ? reference : reference && reference !== 'Attorney entry' ? '__other' : '';
          other.value = source.value === '__other' ? reference : '';
          otherLabel.hidden = source.value !== '__other';
        }
        setSource(draft.facts[id]?.source);
        const box = el('div', {}, el('label', {}, title, value), el('label', {}, 'Source for ' + title, source), otherLabel);
        return { id, value, setSource, getSource: () => (source.value === '__other' ? other.value.trim() : source.value) || 'Attorney entry',
          getSourceIds: () => sourceIds, box };
      });
      const followUps = el('textarea', { rows: 4 }, draft.followUps.join('\n'));
      const letter = el('textarea', { rows: 12, maxlength: 50000 }, draft.letter);
      function choices(title, items, selected) {
        const inputs = items.map(m => {
          const input = el('input', { type: 'checkbox', value: m.id });
          input.checked = selected.includes(m.id);
          return { input, label: el('label', {}, input, ' ', m.filename) };
        });
        return { box: el('fieldset', {}, el('legend', {}, title), inputs.length ? inputs.map(row => row.label) :
          el('p', { class: 'muted' }, 'No supported files are available for selection.')),
          values: () => inputs.filter(row => row.input.checked).map(row => row.input.value) };
      }
      if (draft.aiAvailable) {
        const inputs = choices('Files to send to the configured AI provider',
          draft.materials.filter(m => m.packageSupported), []);
        const useTranscript = el('input', { type: 'checkbox' });
        panel.append(inputs.box, el('label', {}, useTranscript, ' Include saved consultation transcript'), action('Extract draft facts and letter', async () => {
          const result = await api('POST', url + '/extract', { materialIds: inputs.values(), includeTranscript: useTranscript.checked });
          for (const field of factInputs) {
            const fact = result.facts[field.id];
            if (!fact) continue;
            field.value.value = fact.value;
            field.setSource(fact.source);
          }
          followUps.value = result.followUps.join('\n');
          letter.value = result.letter;
          feedback.textContent = 'Draft populated. Review the sources and save the changes.';
        }));
      }
      const exhibits = choices('Exhibits in the package', draft.materials.filter(m => m.packageSupported), draft.exhibitIds);
      const includedForms = draft.signedOffFormKeys || [];
      panel.append(el('p', { class: 'muted' }, includedForms.length
        ? 'The final PDF will include currently signed-off forms: ' + includedForms.join(', ') + '. Forms edited after sign-off are excluded until reviewed again.'
        : 'No USCIS forms are currently signed off. The final PDF will include the petition letter and selected exhibits.'),
        el('details', {}, el('summary', {}, 'Facts and sources'),
        el('p', { class: 'muted' }, 'Choose a source for each fact you enter.'),
        factInputs.map(row => row.box)),
        el('label', {}, 'Follow-up questions, one per line', followUps),
        el('label', {}, 'Petition letter draft', letter), exhibits.box);
      if (draft.aiAvailable) {
        const instruction = el('input', { maxlength: 5000 });
        const tools = base + '/case-tools/ai/';
        panel.append(el('label', {}, 'AI revision instructions', instruction),
          action('Rewrite selected passage', async () => {
            const start = letter.selectionStart;
            const end = letter.selectionEnd;
            const original = letter.value;
            if (start === end) throw new Error('Select a passage in the petition letter first.');
            const result = await api('POST', tools + 'refine', { text: original.slice(start, end), instruction: instruction.value });
            if (letter.value !== original) throw new Error('The letter changed while the rewrite was running.');
            letter.setRangeText(result.text, start, end, 'select');
            feedback.textContent = 'Review the rewritten passage before saving.';
          }),
          action('Regenerate letter from saved facts', async () => {
            if (letter.value !== draft.letter && !window.confirm('Replace unsaved changes to the letter?')) return;
            const original = letter.value;
            const result = await api('POST', tools + 'regenerate', { instruction: instruction.value });
            if (letter.value !== original) throw new Error('The letter changed while regeneration was running.');
            letter.value = result.text;
            feedback.textContent = 'Review the replacement letter before saving.';
          }));
      }
      function edits() {
        const facts = Object.fromEntries(factInputs.filter(row => row.value.value.trim()).map(row =>
          [row.id, { value: row.value.value.trim(), source: row.getSource(), ...(row.getSourceIds().length ? { sourceIds: row.getSourceIds() } : {}) }]));
        return { revision: draft.revision, facts, letter: letter.value,
          followUps: followUps.value.split('\n').map(line => line.trim()).filter(Boolean), exhibitIds: exhibits.values() };
      }
      const initialEdits = JSON.stringify(edits());
      panel.append(action('Save petition draft', async () => { await api('PUT', url, edits()); await reload(); }));
      const blockingFlags = (draft.riskFlags || []).filter(flag => flag.action === 'block_petition_assembly');
      const reviewFlags = (draft.riskFlags || []).filter(flag => flag.action === 'attorney_review_required');
      if (draft.analysisStale) panel.append(el('p', { class: 'notice' }, 'Structured analysis is stale. Rerun it before signing off on the package.'));
      if (blockingFlags.length) panel.append(el('div', { class: 'notice' },
        el('strong', {}, 'Package sign-off is blocked'), el('ul', {}, blockingFlags.map(flag => el('li', {}, flag.label + ' — ' + flag.message)))));
      const acknowledgements = reviewFlags.map(flag => {
        const checkbox = el('input', { type: 'checkbox' });
        return { id: flag.id, checkbox, row: el('label', {}, checkbox, ' I reviewed ', flag.label, ': ', flag.message) };
      });
      if (acknowledgements.length) panel.append(el('fieldset', {}, el('legend', {}, 'Required attorney review'), acknowledgements.map(item => item.row)));
      if (draft.letter.trim()) panel.append(action('Sign off on saved package', async () => {
        if (blockingFlags.length) throw new Error('Resolve the blocking playbook flags and rerun the analysis before package sign-off.');
        if (acknowledgements.some(item => !item.checkbox.checked)) throw new Error('Acknowledge each attorney-review flag before package sign-off.');
        if (JSON.stringify(edits()) !== initialEdits) throw new Error('Save your package edits before signing off.');
        await api('POST', url + '/review', { revision: draft.revision,
          acknowledgedFlagIds: acknowledgements.filter(item => item.checkbox.checked).map(item => item.id) }); await reload();
      }));
      if (draft.reviewed) panel.append(el('a', { href: url + '/pdf' }, 'Download reviewed package PDF'));

      const formKey = el('select', { 'aria-label': 'USCIS form' }, draft.formKeys.map(key => el('option', { value: key }, key)));
      const formPanel = el('div');
      panel.append(el('h4', {}, 'USCIS forms'), formKey, action('Open form', () => showForm(formKey.value)), formPanel);
      let formRequest = 0;
      async function showForm(key) {
        const request = ++formRequest;
        const openGroups = new Set(Array.from(formPanel.querySelectorAll('details[open] summary'), node => node.textContent));
        const formUrl = url + '/forms/' + key;
        const data = await api('GET', formUrl);
        if (request !== formRequest) return;
        const fields = data.rows.map(row => {
          const options = row.type === 'toggle' ? [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] : row.options;
          const input = options
            ? el('select', {}, el('option', { value: '' }, 'Blank'), options.map(option => el('option', { value: option.value }, option.label)))
            : el('input', { maxlength: 2000 });
          input.value = row.value;
          if (row.required !== false) input.setAttribute('aria-required', 'true');
          return { row, input, label: el('label', {}, row.part + ' · ' + row.name + (row.required !== false ? ' *' : ''), input,
            row.source ? el('small', {}, row.source) : '') };
        });
        const groups = new Map();
        for (const field of fields) {
          const name = field.row.part.split(',')[0];
          if (!groups.has(name)) groups.set(name, []);
          groups.get(name).push(field.label);
        }
        const formFeedback = el('p', { role: 'alert' });
        const sections = Array.from(groups, ([name, rows]) => el('details',
          openGroups.has(name) ? { open: '' } : {}, el('summary', {}, name), rows));
        if (sections.length && !openGroups.size) sections[0].open = true;
        formPanel.replaceChildren(el('h4', {}, key), el('p', {}, 'Review all fields. An asterisk marks a field required for sign-off.'),
          ...sections,
          action('Save form edits', async () => {
            const changes = Object.fromEntries(fields.filter(({ row, input }) => row.value !== input.value).map(({ row, input }) => [row.fieldId, input.value]));
            await api('PUT', formUrl, { revision: data.revision, changes }); await showForm(key);
          }),
          action('Sign off on saved form', async () => {
            formFeedback.textContent = '';
            const missing = fields.find(({ row, input }) => row.required !== false && !input.value.trim());
            if (missing) {
              missing.input.closest('details').open = true;
              missing.input.setAttribute('aria-invalid', 'true');
              formFeedback.textContent = 'Complete the required form fields before sign-off. Start with ' + missing.row.name + '.';
              missing.input.focus();
              return;
            }
            if (fields.some(({ row, input }) => row.value !== input.value)) {
              formFeedback.textContent = 'Save your form edits before signing off.';
              return;
            }
            try { await api('POST', formUrl + '/review', { revision: data.revision }); await showForm(key); }
            catch (error) { formFeedback.textContent = error.message; }
          }),
          formFeedback,
          data.reviewed ? el('a', { href: formUrl + '/pdf' }, 'Download reviewed ' + key + ' PDF') : '');
      }
    } catch (e) { feedback.textContent = e.message; }
  }

  function petitionPanel(base) {
    const panel = el('section', { id: 'petition-tools', class: 'card', tabindex: '-1' });
    panel.append(el('h3', {}, 'Petition preparation'),
      el('button', { type: 'button', onclick: () => openPetition(panel, base) }, 'Open petition preparation'));
    return panel;
  }

  function playbookForm(book) {
    const id = el('input', { required: '', maxlength: 80, pattern: '[a-zA-Z0-9_][a-zA-Z0-9_\\-]{0,79}', value: book.id });
    const caseType = el('input', { required: '', maxlength: 500, value: book.caseType });
    const scenarios = Object.entries(book.scenarios).map(([key, name]) => ({ key, name }));
    const documents = book.documents.map(doc => ({ ...doc, scenarios: [...doc.scenarios] }));
    const facts = Object.entries(book.facts || {}).map(([key, name]) => ({ key, name }));
    const rules = el('textarea', { rows: 8, 'aria-label': 'Advanced rules JSON' }, JSON.stringify(book.rules || {}, null, 2));
    const scenarioRows = el('div');
    const documentRows = el('div');
    const factRows = el('div');
    const input = (value, save, maxlength = 500) => el('input', { value, maxlength, required: '', oninput: event => save(event.target.value) });
    const remove = callback => el('button', { type: 'button', onclick: callback }, 'Remove');
    function renderDocuments() {
      documentRows.replaceChildren(...documents.map((doc, index) => {
        const required = el('input', { type: 'checkbox', onchange: event => { doc.required = event.target.checked; } });
        required.checked = doc.required;
        const applicability = scenarios.map(entry => {
          const checked = el('input', { type: 'checkbox', onchange: event => {
            doc.scenarios = event.target.checked ? [...doc.scenarios, entry.key] : doc.scenarios.filter(key => key !== entry.key);
          } });
          checked.checked = doc.scenarios.includes(entry.key);
          return el('label', {}, checked, ' ', entry.name || entry.key);
        });
        return el('fieldset', { class: 'playbook-row' }, el('legend', {}, 'Document ' + (index + 1)),
          el('label', {}, 'Document name', input(doc.label, name => { doc.label = name; })),
          el('label', {}, 'Document ID', input(doc.id, value => { doc.id = value; }, 80)),
          el('label', {}, required, ' Required'), el('p', {}, 'Applies to'), applicability,
          remove(() => { documents.splice(index, 1); renderDocuments(); }));
      }));
    }
    function renderScenarios() {
      scenarioRows.replaceChildren(...scenarios.map((entry, index) => el('div', { class: 'playbook-inline' },
        el('label', {}, 'Scenario name', input(entry.name, name => { entry.name = name; })),
        remove(() => {
          scenarios.splice(index, 1);
          for (const doc of documents) doc.scenarios = doc.scenarios.filter(key => key !== entry.key);
          renderScenarios();
          renderDocuments();
        }))));
    }
    scenarioRows.addEventListener('change', renderDocuments);
    function renderFacts() {
      factRows.replaceChildren(...facts.map((entry, index) => el('div', { class: 'playbook-inline' },
        el('label', {}, 'Fact name', input(entry.name, name => { entry.name = name; })),
        el('label', {}, 'Fact ID', input(entry.key, key => { entry.key = key; }, 80)),
        remove(() => { facts.splice(index, 1); renderFacts(); }))));
    }
    const add = (text, run) => el('button', { type: 'button', onclick: run }, text);
    renderScenarios();
    renderDocuments();
    renderFacts();
    const view = el('form', { onsubmit: event => event.preventDefault() },
      el('label', {}, 'Playbook ID', id), el('label', {}, 'Case type', caseType),
      el('details', {}, el('summary', {}, 'Scenarios'), scenarioRows, add('Add scenario', () => {
        scenarios.push({ key: 'scenario_' + crypto.randomUUID().slice(0, 8), name: '' });
        renderScenarios();
        renderDocuments();
        scenarioRows.querySelector('div:last-child input')?.focus();
      })),
      el('details', {}, el('summary', {}, 'Document checklist'), documentRows, add('Add document', () => {
        documents.push({ id: 'document_' + crypto.randomUUID().slice(0, 8), label: '', required: true, scenarios: scenarios.map(entry => entry.key) });
        renderDocuments();
      })),
      el('details', {}, el('summary', {}, 'Facts to collect'), factRows, add('Add fact', () => {
        facts.push({ key: 'fact_' + crypto.randomUUID().slice(0, 8), name: '' });
        renderFacts();
      })),
      el('details', {}, el('summary', {}, 'Advanced rules'), el('label', {}, 'Rules JSON', rules)));
    function read() {
      const invalid = view.querySelector(':invalid');
      if (invalid instanceof HTMLInputElement) {
        const detail = invalid.closest('details');
        if (detail) detail.open = true;
        invalid.reportValidity();
        throw new Error('Complete the highlighted playbook field.');
      }
      if (!scenarios.length) throw new Error('Add at least one scenario.');
      if (new Set(documents.map(doc => doc.id)).size !== documents.length || new Set(facts.map(fact => fact.key)).size !== facts.length)
        throw new Error('Document and fact IDs must be unique.');
      const missing = documents.find(doc => !doc.scenarios.length);
      if (missing) throw new Error('Select at least one scenario for ' + missing.label + '.');
      return { id: id.value.trim(), caseType: caseType.value.trim(), scenarios: Object.fromEntries(scenarios.map(entry => [entry.key, entry.name.trim()])),
        documents: documents.map(doc => ({ ...doc, label: doc.label.trim() })),
        facts: Object.fromEntries(facts.map(entry => [entry.key.trim(), entry.name.trim()])), rules: JSON.parse(rules.value) };
    }
    return { view, read, focusId: () => id.focus() };
  }

  function caseToolsPanel(base, refreshChecklist) {
    const panel = el('section', { id: 'case-tools', class: 'card', tabindex: '-1' });
    panel.append(el('h3', {}, 'Consultation and playbooks'),
      el('button', { type: 'button', onclick: load }, 'Open consultation and playbook tools'));
    const url = base + '/case-tools';
    async function load() {
      const feedback = el('p', { role: 'status' });
      panel.replaceChildren(el('h3', {}, 'Consultation and playbook tools'), feedback);
      const button = (text, run) => {
        const control = el('button', { type: 'button', onclick: async () => {
          control.disabled = true;
          feedback.textContent = '';
          try { await run(); } catch (error) { feedback.textContent = error.message; }
          finally { control.disabled = false; }
        } }, text);
        return control;
      };
      const ai = (task, body) => api('POST', url + '/ai/' + task, body);
      try {
        const data = await api('GET', url);
        const transcript = el('textarea', { rows: 8, maxlength: 90000 }, data.consultation?.transcript || '');
        const summary = el('textarea', { rows: 4, maxlength: 20000 }, data.consultation?.summary || '');
        const audioFile = el('input', { type: 'file', accept: '.wav,.mp3' });
        const recordings = data.materials.filter(file => file.mimeType.startsWith('audio/'));
        const audio = el('select', {}, el('option', { value: '' }, 'Select a recording'),
          recordings.map(file => el('option', { value: file.id }, file.filename)));
        audio.value = recordings.some(file => file.id === data.consultation?.transcriptAudioId) ? data.consultation.transcriptAudioId : '';
        const player = el('audio', { controls: true, preload: 'metadata' });
        const segmentList = el('ol', { class: 'transcript-segments' });
        let transcriptSegments = data.consultation?.transcriptSegments || [];
        const showSegments = () => {
          segmentList.replaceChildren(...transcriptSegments.map(segment => {
            const jump = button((segment.speaker ? segment.speaker + ': ' : '') + segment.text + ' (' +
              Math.floor(segment.startMs / 60000) + ':' + String(Math.floor(segment.startMs / 1000) % 60).padStart(2, '0') + ')', async () => {
              player.currentTime = segment.startMs / 1000;
              try { await player.play(); } catch { /* Playback can require a direct user gesture. */ }
            });
            return el('li', {}, jump);
          }));
          segmentList.hidden = !transcriptSegments.length;
        };
        const loadRecording = () => {
          player.removeAttribute('src');
          if (audio.value) {
            player.src = url + '/audio/' + encodeURIComponent(audio.value);
            player.load();
          }
          if (audio.value !== data.consultation?.transcriptAudioId) {
            transcriptSegments = [];
            showSegments();
          }
        };
        audio.addEventListener('change', loadRecording);
        loadRecording();
        showSegments();
        const consultation = el('details', {}, el('summary', {}, 'Consultation'),
          el('label', {}, 'Upload MP3 or WAV', audioFile), button('Save recording to case', async () => {
            if (!audioFile.files[0]) throw new Error('Select a recording.');
            const form = new FormData();
            form.append('audio', audioFile.files[0]);
            const uploaded = await api('POST', url + '/audio', form, true);
            audio.append(el('option', { value: uploaded.id }, audioFile.files[0].name));
            audio.value = uploaded.id;
            audioFile.value = '';
            refreshChecklist();
          }), el('label', {}, 'Saved recording', audio), player,
          el('p', { class: 'muted' }, 'Transcript timestamps are approximate utterance positions; review them against the recording.'), segmentList,
          el('label', {}, 'Transcript', transcript), el('label', {}, 'Summary', summary),
          button('Save consultation notes', async () => {
            const response = await api('PUT', url + '/consultation', { revision: data.revision, transcript: transcript.value, summary: summary.value,
              transcriptAudioId: audio.value || undefined, transcriptSegments });
            data.revision = response.revision;
            data.consultation = { transcript: transcript.value, summary: summary.value, transcriptAudioId: audio.value, transcriptSegments };
            feedback.textContent = 'Consultation notes saved.';
          }));
        transcript.addEventListener('input', () => { transcriptSegments = []; showSegments(); });
        if (data.ai && data.consent) {
          if (data.audioAndSearch) consultation.append(button('Transcribe recording', async () => {
            if (!audio.value) throw new Error('Select a recording.');
            const result = await ai('transcribe', { materialIds: [audio.value] });
            transcript.value = result.text;
            transcriptSegments = result.segments || [];
            data.consultation = { ...data.consultation, transcriptAudioId: audio.value };
            showSegments();
          }));
          consultation.append(button('Summarize transcript', async () => {
            if (!transcript.value.trim()) throw new Error('Provide a transcript.');
            summary.value = (await ai('summarize', { text: transcript.value })).text.slice(0, 20000);
          }));
        }
        if (data.phone) {
          const phone = el('input', { type: 'tel', placeholder: '+1…' });
          const agreed = el('input', { type: 'checkbox' });
          const calls = el('ul', {});
          function showCall(call) {
            const item = el('li', {}, new Date(call.startedAt).toLocaleString(), ' ');
            if (call.materialId) item.append('Recording imported');
            else if (call.queued) item.append(button('Import call recording', async () => {
              const result = await api('POST', url + '/calls/' + call.id + '/import');
              audio.append(el('option', { value: result.id }, 'Consultation call'));
              audio.value = result.id;
              item.replaceChildren('Recording imported');
              data.revision = (await api('GET', url)).revision;
              refreshChecklist();
            }));
            else item.append('Call unconfirmed');
            calls.append(item);
          }
          data.calls.forEach(showCall);
          consultation.append(el('label', {}, 'Client phone', phone),
            el('label', {}, agreed, ' All participants agreed to recording'),
            button('Call lawyer and connect client', async () => {
              if (!agreed.checked || !data.consent) throw new Error('Record case consent and confirm recording permission first.');
              const call = await api('POST', url + '/calls', { phone: phone.value.trim(), recordingAgreed: true });
              showCall({ ...call, queued: true, startedAt: new Date().toISOString() });
              data.revision = (await api('GET', url)).revision;
              agreed.checked = false;
            }), calls);
        }
        panel.append(consultation);

        const selected = el('select', {}, data.playbooks.map(book => el('option', { value: book.id }, book.caseType)));
        selected.value = data.selection?.id || selected.value;
        const editorPanel = el('div');
        let editor;
        function editBook(book) {
          editor = playbookForm(book);
          editorPanel.replaceChildren(editor.view);
        }
        const loadBook = () => editBook(data.playbooks.find(book => book.id === selected.value));
        selected.addEventListener('change', loadBook);
        loadBook();
        const playbook = el('details', {}, el('summary', {}, 'Playbook editor'),
          el('label', {}, 'Base playbook', selected),
          button('Create playbook from template', () => {
            const copy = editor.read();
            copy.id = copy.id.slice(0, 65) + '-copy-' + crypto.randomUUID().slice(0, 8);
            editBook(copy);
            editor.focusId();
            feedback.textContent = 'Review the copy and save it to this case.';
          }), editorPanel,
          button('Save playbook to case', async () => {
            const book = editor.read();
            const result = await api('PUT', url + '/playbook', { playbook: book, revision: data.revision });
            data.revision = result.revision;
            const index = data.playbooks.findIndex(entry => entry.id === book.id);
            if (index < 0) {
              data.playbooks.push(book);
              selected.append(el('option', { value: book.id }, book.caseType));
            } else {
              data.playbooks[index] = book;
              Array.from(selected.options).find(option => option.value === book.id).textContent = book.caseType;
            }
            selected.value = book.id;
            refreshChecklist();
            feedback.textContent = 'Playbook saved. Choose it in the checklist to use it.';
          }));
        if (data.ai) {
          const sample = el('textarea', { maxlength: 20000 });
          const request = el('input', { maxlength: 5000 });
          const preview = el('pre');
          playbook.append(el('label', {}, 'Synthetic facts for simulation', sample),
            button('Simulate playbook', async () => {
              preview.textContent = (await ai('simulate', { playbook: editor.read(), text: sample.value })).text;
            }), el('label', {}, 'Copilot instructions', request), button('Suggest playbook changes', async () => {
              const result = await ai('copilot', { playbook: editor.read(), instruction: request.value });
              editBook(result.playbook);
              feedback.textContent = 'Review suggested edits before saving.';
            }), preview);
        }
        panel.append(playbook);
        if (data.ai && data.audioAndSearch) {
          const topic = el('input', { maxlength: 2000 });
          const output = el('div');
          let researchResult;
          panel.append(el('details', {}, el('summary', {}, 'Public research'),
            el('label', {}, 'Public topic (exclude private case details)', topic),
            button('Search public sources', async () => {
              researchResult = await ai('research', { text: topic.value });
              output.replaceChildren(el('pre', {}, researchResult.text), el('ul', {}, researchResult.sources.map(source =>
                el('li', {}, el('a', { href: source.url, target: '_blank', rel: 'noopener noreferrer' }, source.title)))));
              output.append(button('Save sourced report to case files', async () => {
                const saved = await api('POST', url + '/research-report', { topic: topic.value, text: researchResult.text, sources: researchResult.sources });
                output.append(el('p', { role: 'status' }, 'Saved ' + saved.filename + ' to case files.'));
                refreshChecklist();
              }));
            }), output));
        }
      } catch (error) { feedback.textContent = error.message; }
    }
    return panel;
  }

  function questionnaireEditor(q, base) {
    const feedback = el('p', { role: 'status' });
    const state = el('p', { class: 'muted' });
    const showState = () => {
      state.textContent = q.submittedAt ? 'Submitted to your attorney on ' + new Date(q.submittedAt).toLocaleString() + '.' :
        'Save your work and return later, or submit your answers to your attorney.';
      draftButton.hidden = !!q.submittedAt;
      submitButton.textContent = q.submittedAt ? 'Update submitted answers' : 'Submit to attorney';
    };
    const form = el('form', { onsubmit: event => event.preventDefault() }, q.questions.map(question =>
      el('label', {}, question.text, el('textarea', { name: question.id }, q.answers[question.id] || ''))));
    let saving = false;
    const save = submit => async () => {
      if (saving) return;
      saving = true;
      try {
        await api('PUT', base + '/questionnaire', { answers: Object.fromEntries(new FormData(form)), submit });
        const current = await api('GET', base + '/questionnaire');
        q.submittedAt = current.submittedAt;
        showState();
        feedback.textContent = submit ? 'Answers submitted.' : 'Answers saved.';
      } finally { saving = false; }
    };
    const draftButton = taskButton('Save draft', save(false), feedback);
    const submitButton = taskButton('Submit to attorney', save(true), feedback, { class: 'button-primary' });
    showState();
    return el('div', {}, state, form, draftButton, submitButton, feedback);
  }

  function documentRequestsPanel(base, lawyer, files, onFilesChanged, onRequestsChanged) {
    const panel = el('section', { class: 'intake-section', id: 'document-requests', tabindex: '-1' });
    const endpoint = base + '/document-requests';
    const feedback = el('p', { role: 'status' });
    const list = el('div', { class: 'document-requests-list' });
    const chosen = new Map();
    const pendingUploads = new Map();
    const refresh = taskButton('Refresh document requests', async () => {
      if (await load()) {
        feedback.textContent = 'Document requests refreshed.';
        onRequestsChanged?.();
      }
    }, feedback);
    panel.append(el('h2', {}, 'Document requests'), refresh, feedback, list);
    const statusText = { requested: 'Waiting for employee', submitted: 'Waiting for attorney review',
      returned: 'Needs replacement', accepted: 'Accepted', canceled: 'Canceled' };
    async function load() {
      try {
        const [{ requests, closed }, latestFiles] = await Promise.all([
          api('GET', endpoint),
          lawyer ? api('GET', base + '/materials') : files,
        ]);
        files = latestFiles;
        if (lawyer) onFilesChanged(files);
        const items = lawyer ? requests : requests.filter(item => item.status !== 'canceled');
        list.replaceChildren(...(items.length ? items.map(item => renderItem(item, closed)) :
          [el('p', { class: 'muted' }, 'No additional documents requested.')]));
        if (closed) list.prepend(el('p', { class: 'muted' }, 'This case is closed.'));
        sendForm.hidden = !lawyer || closed;
        return true;
      } catch (error) {
        feedback.textContent = error.message;
        return false;
      }
    }
    function renderItem(item, closed) {
      const rowFeedback = el('p', { role: 'status' });
      const state = item.status;
      const card = el('article', { class: 'enterprise-request' },
        el('div', { class: 'enterprise-request-heading' }, el('h3', {}, item.title),
          el('span', { class: 'status-pill', 'data-status': state }, statusText[state])),
        item.instructions ? el('p', {}, item.instructions) : '',
        item.feedback ? el('p', { class: 'notice' }, 'Attorney feedback · ' + item.feedback) : '');
      const submitted = item.materialIds.map(id => files.find(file => file.id === id)).filter(Boolean);
      if (submitted.length && state === 'returned') card.append(el('p', { class: 'muted' }, 'Previously submitted files'));
      if (submitted.length) card.append(el('ul', {}, submitted.map(file =>
        el('li', {}, file.filename, ' ', taskButton('Download', async () => {
          const { url } = await api('POST', base + '/materials/' + file.id + '/download-url');
          window.location.assign(url);
        }, rowFeedback, { 'aria-label': 'Download ' + file.filename })))));
      const needsFile = state === 'requested' || state === 'returned';
      if (lawyer && !closed) {
        const note = el('textarea', { maxlength: 1000 });
        const review = (decision, text, attrs) => taskButton(text, async () => {
          if (decision === 'returned' && !note.value.trim()) { note.focus(); throw new Error('Enter a reason for returning these files.'); }
          await api('PUT', endpoint + '/' + item.id + '/review', { decision, feedback: note.value, revision: item.revision });
          if (await load()) {
            feedback.textContent = decision === 'accepted'
              ? item.checklistItem ? 'Documents accepted and linked to the checklist.' : 'Documents accepted.'
              : decision === 'returned' ? 'Request returned to the employee.' : 'Document request canceled.';
            onRequestsChanged?.();
          }
        }, rowFeedback, attrs);
        if (state === 'submitted') card.append(review('accepted', 'Accept documents', { class: 'button-primary' }),
          el('label', {}, 'Instructions if returning', note), review('returned', 'Return to employee'));
        else if (needsFile) card.append(review('canceled', 'Cancel request'));
      }
      if (!lawyer && needsFile && !closed) {
        const saved = pendingUploads.get(item.id);
        const pending = saved?.revision === item.revision ? saved : { revision: item.revision, queue: [], uploaded: [] };
        pendingUploads.set(item.id, pending);
        const picker = el('input', { type: 'file', multiple: '', 'aria-label': 'Files for ' + item.title, onchange: () => {
          pending.queue = Array.from(picker.files);
          showPending();
        } });
        const pendingStatus = el('p', { class: 'muted', role: 'status' });
        function showPending() {
          pendingStatus.textContent = [
            pending.queue.length && 'Selected: ' + pending.queue.map(file => file.name).join(', '),
            pending.uploaded.length && 'Uploaded, awaiting submission: ' + pending.uploaded.map(file => file.filename).join(', '),
          ].filter(Boolean).join('. ');
          clearSelection.hidden = !pending.uploaded.length && !pending.queue.length;
        }
        const clearSelection = el('button', { type: 'button', onclick: () => {
          pending.queue = [];
          pending.uploaded = [];
          picker.value = '';
          rowFeedback.textContent = 'Selection cleared. Uploaded files remain in Supporting files.';
          showPending();
        } }, 'Clear selection');
        showPending();
        const finish = async (materialIds) => {
          try {
            await api('PUT', endpoint + '/' + item.id + '/submit', { materialIds, revision: item.revision });
          } catch (error) {
            if (error.status === 409 && await load()) feedback.textContent = error.message;
            throw error;
          }
          chosen.delete(item.id);
          pendingUploads.delete(item.id);
          if (await load()) feedback.textContent = 'Files sent to your attorney.';
        };
        const upload = taskButton(state === 'returned' ? 'Upload replacement and submit' : 'Upload and submit', async () => {
          if (!pending.queue.length && !pending.uploaded.length) {
            picker.focus();
            throw new Error('Choose at least one file.');
          }
          controls.disabled = refresh.disabled = true;
          try {
            while (pending.queue.length) {
              const file = await uploadMaterial(base, pending.queue[0]);
              pending.queue.shift();
              pending.uploaded.push(file);
              files = [...files, file];
              onFilesChanged(files);
              showPending();
            }
            picker.value = '';
            await finish(pending.uploaded.map(file => file.id));
          } finally {
            controls.disabled = refresh.disabled = false;
          }
        }, rowFeedback, { class: 'button-primary' });
        const controls = el('fieldset', {}, el('legend', {}, state === 'returned' ? 'Replacement files' : 'Files to send'),
          picker, pendingStatus, upload, clearSelection);
        card.append(controls);
        if (files.length) {
          const selected = chosen.get(item.id) ?? new Set();
          chosen.set(item.id, selected);
          const checks = files.map(file => {
            const input = el('input', { type: 'checkbox', onchange: () => {
              if (input.checked) selected.add(file.id);
              else selected.delete(file.id);
            } });
            input.checked = selected.has(file.id);
            return el('label', {}, input, ' ', file.filename,
              item.materialIds.includes(file.id) ? ' (previously submitted)' : '');
          });
          card.append(el('details', {}, el('summary', {}, 'Use files already uploaded'),
            el('fieldset', {}, el('legend', {}, 'Existing files for ' + item.title), checks),
            taskButton('Submit selected files', async () => {
              if (!selected.size) throw new Error('Select at least one file to submit.');
              await finish([...selected]);
            }, rowFeedback)));
        }
      }
      card.append(rowFeedback);
      return card;
    }
    const title = el('input', { maxlength: 120, required: '' });
    const instructions = el('textarea', { maxlength: 1000 });
    const linkNotice = el('p', { class: 'notice', hidden: '' });
    let checklistItem;
    function resetRequestForm() {
      title.value = instructions.value = '';
      checklistItem = undefined;
      linkNotice.hidden = true;
      sendForm.open = false;
    }
    const sendForm = el('details', { hidden: '' }, el('summary', {}, 'Request a document'),
      linkNotice, el('label', {}, 'Document name', title), el('label', {}, 'Instructions for the employee', instructions),
      taskButton('Send document request', async () => {
        if (!title.value.trim()) { title.focus(); throw new Error('Enter a document name.'); }
        await api('POST', endpoint, { title: title.value, instructions: instructions.value, checklistItem });
        resetRequestForm();
        if (await load()) {
          feedback.textContent = 'Document request sent to the employee.';
          onRequestsChanged?.();
        }
      }, feedback, { class: 'button-primary' }),
      el('button', { type: 'button', onclick: resetRequestForm }, 'Cancel draft'));
    panel.append(sendForm);
    return { panel, load, openRequestForm: (document, selection) => {
      if (sendForm.hidden) return;
      if (document) {
        checklistItem = { playbookId: selection.id, scenario: selection.scenario, documentId: document.id };
        title.value = document.label.slice(0, 120);
        instructions.value = '';
        linkNotice.textContent = 'Accepted files will be linked to: ' + document.label;
        linkNotice.hidden = false;
      }
      sendForm.open = true;
      (document ? instructions : title).focus();
    }, updateFiles: next => { files = next; return load(); } };
  }

  async function openIntake(me, row, trialTarget) {
    const base = '/api/draft-matters/' + row.id + '/intake';
    const panel = el('section', { class: 'card' });
    $('#view').replaceChildren(panel);
    panel.append(el('button', { onclick: () => me.role === 'lawyer' ? openDraftRegister(me, row.id) : render(me) },
      me.role === 'lawyer' ? 'All cases and requests' : 'Back to my cases'), el('h1', {}, row.label));
    if (me.role === 'lawyer') panel.append(workspaceTools(true));
    const refresh = () => openIntake(me, { ...row, task: 'complete_questionnaire' });
    try {
      const consent = await api('GET', base + '/consent');
      if (me.role === 'employee' && !consent.signed) {
        panel.append(el('p', { class: 'muted' }, 'First, review the consent. Then answer the questionnaire and upload any supporting files.'));
        const consentCard = consentPanel(base, consent, refresh);
        consentCard.tabIndex = -1;
        panel.append(consentCard);
        consentCard.focus();
        return;
      }
      const q = await api('GET', base + '/questionnaire');
      const files = await api('GET', base + '/materials');
      const isEmployee = me.role === 'employee';
      const documents = el('div', {}, materialsTable(files, false, base));
      const showFiles = updated => documents.replaceChildren(materialsTable(updated, false, base));
      const checklist = el('section', { id: 'playbook-tools', tabindex: '-1' });
      const updateChecklist = () => renderPlaybookChecklist(checklist, base, requests.openRequestForm);
      const requests = documentRequestsPanel(base, !isEmployee, files, showFiles, isEmployee ? undefined : updateChecklist);
      panel.append(requests.panel, el('section', { class: 'intake-section', id: 'case-questionnaire', tabindex: '-1' },
        el('h2', {}, isEmployee ? 'Questionnaire' : 'Employee questionnaire'),
        isEmployee ? questionnaireEditor(q, base) : questionnaireView(q)),
        el('section', { class: 'intake-section', id: 'supporting-files', tabindex: '-1' }, el('h2', {}, 'Supporting files'),
          isEmployee ? el('p', { class: 'muted' }, 'Upload any files your attorney asked for.') : '', documents,
          isEmployee ? uploadForm(async () => {
            const updated = await api('GET', base + '/materials');
            showFiles(updated);
            await requests.updateFiles(updated);
          }, base) : ''));
      await requests.load();
      const target = { complete_questionnaire: '#case-questionnaire', submit_documents: '#document-requests' }[row.task];
      if (isEmployee && target) panel.querySelector(target).focus();
      if (trialTarget === 'attorney_documents') requests.openRequestForm();
      if (trialTarget === 'attorney_review') requests.panel.focus();
      if (me.role === 'lawyer') {
        panel.append(checklist, petitionPanel(base), caseToolsPanel(base, updateChecklist));
        updateChecklist();
      }
    } catch (e) { panel.append(el('p', { role: 'alert' }, e.message)); }
  }

  const employeeTasks = {
    submit_documents: ['Respond to document requests', count => `${count} document ${count === 1 ? 'request needs' : 'requests need'} your response.`],
    accept_invitation: ['Accept invitation', () => 'Your attorney invited you to this case.'],
    review_consent: ['Review case consent', () => 'Review and agree to the case consent to begin.'],
    complete_questionnaire: ['Continue questionnaire', () => 'Complete your answers and submit them to your attorney.'],
    questionnaire_submitted: ['Open case', () => 'Your attorney can review your submitted questionnaire.'],
    closed: ['Open case', () => 'This case is closed.'],
  };

  async function showInvitations(me, container, trialTarget) {
    const list = el('div', { class: 'case-list' });
    const feedback = el('p', { role: 'status' });
    const taskOrder = Object.keys(employeeTasks);
    let snapshot = '';
    async function update(automatic = false) {
      const rows = await api('GET', '/api/matter-invitations');
      rows.sort((a, b) => taskOrder.indexOf(a.task) - taskOrder.indexOf(b.task));
      const nextSnapshot = JSON.stringify(rows);
      if (nextSnapshot === snapshot) {
        if (!automatic) feedback.textContent = 'Cases are up to date.';
        return;
      }
      const changed = !!snapshot;
      snapshot = nextSnapshot;
      list.replaceChildren(...(rows.length ? rows.map(row => {
        const pending = row.task !== 'questionnaire_submitted' && row.task !== 'closed';
        const [button, message] = employeeTasks[row.task];
        const rowFeedback = el('p', { role: 'status' });
        return el('article', { class: 'enterprise-request', 'data-case-id': row.id }, el('h3', {}, row.label),
          el('p', { class: pending ? 'notice' : 'muted' }, message(row.pendingDocuments)),
          taskButton(button, async () => {
            if (!row.accepted) await api('POST', '/api/matter-invitations/' + row.id + '/accept');
            await openIntake(me, row);
          }, rowFeedback, { 'aria-label': button + ' for ' + row.label, ...(pending ? { class: 'button-primary' } : {}) }), rowFeedback);
      }) : [el('h3', {}, 'No case invitations yet'),
        el('p', { class: 'muted' }, 'When your attorney invites you, the case will appear here.')]));
      if (automatic && changed) feedback.textContent = 'New case activity loaded.';
    }
    const refresh = taskButton('Refresh cases', async () => {
      await update();
      feedback.textContent ||= 'Cases refreshed.';
    }, feedback);
    container.append(refresh, feedback, list);
    try { await update(); } catch (error) { feedback.textContent = error.message; }
    autoRefreshWhenIdle(list, () => update(true).catch(error => { feedback.textContent = error.message; }));
    if (trialTarget) {
      const card = Array.from(list.children).find(item => item.dataset.caseId === trialTarget.matterId);
      const button = card?.querySelector('button');
      if (trialTarget.step === 'employee_accept') button?.focus();
      else button?.click();
    }
  }

  const enterpriseStages = {
    awaiting_firm: ['Awaiting firm review', 'Review the request'],
    returned: ['Returned for changes', 'Update and resubmit the request'],
    accepted: ['Accepted by firm', 'Send the employee invitation'],
    invitation_sent: ['Invitation sent', 'Accept the invitation'],
    employee_intake: ['Employee completing intake', 'Complete the questionnaire and upload any supporting materials'],
    intake_submitted: ['Intake submitted', 'Review the submitted intake'],
    documents_needed: ['Additional documents requested', 'Follow the law firm’s instructions for supplying documents'],
    documents_submitted: ['Documents submitted', 'Review the additional documents'],
    in_review: ['In attorney review', 'Review the case'],
    drafting: ['Preparing application', 'Prepare the application'],
    filed: ['Filed', ''],
    closed: ['Closed', ''],
  };

  async function renderEnterprise(me, trialTarget) {
    const view = $('#view');
    const panel = el('section', { class: 'card', id: 'new-enterprise-request', hidden: '' });
    const requests = el('section', { class: 'card' }, el('h2', {}, 'Case progress'));
    const feedback = el('p', { role: 'status' });
    const title = el('h2', {}, 'New case request');
    const reference = el('input', { required: '', maxlength: 80 });
    const email = el('input', { type: 'email', required: '', maxlength: 254, autocomplete: 'off' });
    if (me.trialEmployeeEmail) email.readOnly = true;
    const summary = el('textarea', { required: '', maxlength: 1000 });
    const send = el('button', { class: 'button-primary' }, 'Send to law firm');
    const list = el('div', { class: 'enterprise-requests' });
    view.replaceChildren(el('header', { class: 'workspace-heading' }, el('h1', {}, 'Enterprise workspace'),
      el('button', { class: 'button-primary', type: 'button', onclick: () => panel.hidden ? edit() : reference.focus() }, 'Start a case')), feedback, requests, panel);
    let revise;
    function edit(row) {
      revise = row;
      panel.hidden = false;
      requests.before(panel);
      title.textContent = row ? 'Revise ' + row.reference : 'New case request';
      send.textContent = row ? 'Resubmit to law firm' : 'Send to law firm';
      reference.value = row?.reference ?? '';
      email.value = row?.email ?? me.trialEmployeeEmail ?? '';
      summary.value = row?.summary ?? '';
      reference.focus();
    }
    function closeForm() {
      panel.hidden = true;
      requests.after(panel);
      revise = undefined;
    }
    const cancel = el('button', { type: 'button', onclick: closeForm }, 'Cancel');
    const endpoint = '/api/enterprise/requests';
    let snapshot = '';
    async function update(automatic = false) {
      const rows = await api('GET', endpoint);
      rows.sort((a, b) => Number(b.next === 'HR') - Number(a.next === 'HR'));
      const nextSnapshot = JSON.stringify(rows);
      if (nextSnapshot === snapshot) {
        if (!automatic) feedback.textContent = 'Case progress is up to date.';
        return;
      }
      const changed = !!snapshot;
      snapshot = nextSnapshot;
      list.replaceChildren(...(rows.length ? rows.map(row => {
        const [stage, task] = enterpriseStages[row.stage];
        const body = el('article', { class: 'enterprise-request', 'data-case-id': row.id, tabindex: '-1' },
          el('div', { class: 'enterprise-request-heading' }, el('h3', {}, row.reference),
            el('span', { class: 'status-pill', 'data-status': row.stage }, stage)),
          el('p', { class: 'muted' }, row.email),
          row.documentsAccepted ? el('p', { class: 'notice' }, 'Requested documents accepted by the law firm.') : '',
          row.next ? el('p', {}, el('strong', {}, row.next === 'HR' ? 'Your next step. ' : row.next + ' next. '), task) : '',
          row.note ? el('p', { class: 'notice' }, el('strong', {}, 'Message from the law firm'), el('br'), row.note) : '',
          row.updatedAt ? el('small', { class: 'muted' }, 'Updated ' + new Date(row.updatedAt).toLocaleString()) : '');
        if (row.decision === 'returned') body.append(el('button', { type: 'button', onclick: () => {
          edit(row);
          reference.focus();
        } }, 'Revise request'));
        return body;
      }) : [el('p', { class: 'muted' }, 'No cases yet. Start a case to send a request to your law firm.')]));
      if (changed) feedback.textContent = automatic ? 'New case activity loaded.' : 'Case progress refreshed.';
    }
    panel.append(title, el('p', { class: 'muted' }, me.guidedTrial ? 'A fictional employee is ready for this trial. Add a short request for the law firm.' :
      'Send the employee’s work email and a short request to the law firm.'),
      el('form', { onsubmit: async event => {
        event.preventDefault();
        send.disabled = true;
        feedback.textContent = '';
        try {
          await api(revise ? 'PUT' : 'POST', revise ? endpoint + '/' + revise.id : endpoint,
            { reference: reference.value, email: email.value, summary: summary.value });
          closeForm();
          feedback.textContent = 'Request sent to the law firm.';
          await update();
        } catch (error) { feedback.textContent = error.message; }
        finally { send.disabled = false; }
      } }, el('label', {}, 'Internal case reference', reference), el('label', {}, me.guidedTrial ? 'Sample employee email' : 'Employee work email', email),
      el('label', {}, 'Brief request', summary), send, cancel));
    const refresh = el('button', { type: 'button', onclick: async () => {
      try { await update(); } catch (error) { feedback.textContent = error.message; }
    } }, 'Refresh progress');
    requests.append(refresh, list);
    await update();
    autoRefreshWhenIdle(requests, () => update(true).catch(error => { feedback.textContent = error.message; }));
    if (trialTarget?.step === 'hr_request') edit();
    if (trialTarget?.matterId) {
      const card = Array.from(list.children).find(item => item.dataset.caseId === trialTarget.matterId);
      if (trialTarget.step === 'hr_revise') card?.querySelector('button')?.click();
      if (trialTarget.step === 'hr_progress') card?.focus();
    }
  }

  async function openDraftRegister(me, matterId, trialTarget) {
    const panel = el('section', { class: 'card' });
    const error = el('p', { role: 'alert' });
    $('#view').replaceChildren(el('header', { class: 'workspace-heading' }, el('h1', {}, 'Attorney workspace'),
      me.originalCaseAccess !== false ? el('button', { type: 'button', onclick: () => render(me, true) }, 'Open original case') : ''), panel);
    panel.append(el('h2', {}, 'Cases and requests'), error);
    try {
      let rows = await api('GET', '/api/draft-matters');
      rows.sort((a, b) => Number(b.request?.decision === 'pending') - Number(a.request?.decision === 'pending'));
      const targetRow = rows.find(row => row.id === matterId);
      if (targetRow && ['attorney_documents', 'attorney_review'].includes(trialTarget))
        return openIntake(me, targetRow, trialTarget);
      const queue = el('p', { class: 'muted' });
      function showQueue() {
        const pending = rows.filter(row => row.request?.decision === 'pending').length;
        queue.textContent = pending ? pending + (pending === 1 ? ' request needs your review.' : ' requests need your review.') :
          rows.length ? 'No new employer requests. Select a case to continue.' : 'No cases yet. Start a case or wait for a request from HR.';
      }
      panel.append(queue);
      const select = el('select', { 'aria-label': 'Draft matter' });
      const status = el('select', { 'aria-label': 'Manual case status' }, STATUSES.map(s => el('option', { value: s }, caseStatusLabels[s])));
      const saveStatus = el('button', {}, 'Save status');
      const edit = el('form', { onsubmit: async ev => {
        ev.preventDefault();
        const row = rows.find(r => r.id === select.value);
        if (!row || saveStatus.hidden) return;
        try {
          const saved = await api('PUT', '/api/draft-matters/' + row.id + '/status', { status: status.value });
          Object.assign(row, saved);
          showSelected();
          error.textContent = 'Status saved for ' + row.label + '.';
        } catch (e) { error.textContent = e.message; }
      } }, el('label', {}, 'Select a case', select), el('details', {},
        el('summary', {}, 'Manual case status'), status, saveStatus));
      const optionLabel = row => row.label + (row.request?.decision === 'pending' ? ' · Request to review' : '');
      function addOption(row) { select.append(el('option', { value: row.id }, optionLabel(row))); }
      function showSelected() {
        error.textContent = '';
        actions.replaceChildren();
        const row = rows.find(r => r.id === select.value);
        edit.hidden = !row;
        const active = row && (!row.request || row.request.decision === 'accepted');
        status.hidden = saveStatus.hidden = status.closest('details').hidden = !active;
        if (!row) return;
        if (active) status.value = row.status;
        if (row.progress) actions.append(el('p', { class: 'notice' },
          'Current progress: ' + enterpriseStages[row.progress.stage][0] +
          (row.progress.documentsAccepted ? '. Requested documents accepted.' : '')));
        if (row.request) {
          actions.append(el('h3', {}, 'Enterprise request'), el('p', {}, row.request.email), el('p', {}, row.request.summary));
          if (row.request.decision === 'returned') {
            actions.append(el('p', { class: 'notice' }, 'Returned to HR · ' + row.request.note));
            return;
          }
          if (row.request.decision === 'pending') {
            const reason = el('textarea', { maxlength: 500 });
            const decision = (value, text) => el('button', { type: 'button', onclick: async () => {
              try {
                const updated = await api('POST', '/api/draft-matters/' + row.id + '/decision', { decision: value, note: reason.value });
                Object.assign(row, updated);
                showQueue();
                Array.from(select.options).find(option => option.value === row.id).textContent = optionLabel(row);
                if (select.value === row.id) showSelected();
              } catch (e) { error.textContent = e.message; }
            } }, text);
            actions.append(decision('accepted', 'Accept enterprise request'),
              el('label', {}, 'Reason for returning to HR', reason), decision('returned', 'Return to HR'));
            return;
          }
          actions.append(el('p', { class: 'muted' }, 'Accepted by law firm'));
        }
        const open = el('button', { class: 'button-primary', onclick: () => openIntake(me, row) }, 'Open case');
        if (row.invitation) {
          const employee = me.invitees.find(person => person.id === row.invitation.employeeId);
          actions.append(el('p', {}, employee?.name || row.invitation.employeeId, ' · ',
            row.invitation.accepted ? 'Invitation accepted' : 'Invitation pending'));
          actions.append(open);
        } else if (row.request && !row.requestedEmployeeId) {
          actions.append(el('p', { class: 'notice' }, 'Ask your workspace administrator to add an employee account for this work email, then reopen the request.'));
        } else if (me.invitees.length) {
          const eligible = row.request ? me.invitees.filter(person => person.id === row.requestedEmployeeId) : me.invitees;
          const invitee = el('select', { required: '' }, el('option', { value: '' }, 'Select an employee'),
            eligible.map(person => el('option', { value: person.id }, person.name)));
          if (eligible.length === 1 && row.request) invitee.value = eligible[0].id;
          const send = el('button', {}, 'Send case invitation');
          actions.append(el('form', { onsubmit: async ev => {
            ev.preventDefault();
            send.disabled = true;
            try {
              const { invitation } = await api('POST', '/api/draft-matters/' + row.id + '/invite', { employeeId: invitee.value });
                row.invitation = invitation;
                if (row.request) row.progress = { stage: 'invitation_sent' };
              showSelected();
            } catch (e) { error.textContent = e.message; }
            finally { send.disabled = false; }
          } }, el('label', {}, 'Employee to invite', invitee), send), open);
        } else {
          actions.append(open);
        }
      }
      const actions = el('div', {});
      rows.forEach(addOption);
      if (rows.some(row => row.id === matterId)) select.value = matterId;
      select.addEventListener('change', showSelected);
      showSelected();
      showQueue();
      const ref = el('input', { required: '', maxlength: 80 });
      const create = el('button', { class: 'button-primary' }, 'Create draft');
      const createForm = el('form', { onsubmit: async ev => {
        ev.preventDefault();
        create.disabled = true;
        try {
          const row = await api('POST', '/api/draft-matters', { label: ref.value });
          rows.push(row); addOption(row); select.value = row.id; ref.value = ''; showSelected(); showQueue();
        } catch (e) { error.textContent = e.message; }
        finally { create.disabled = false; }
      } }, el('label', {}, 'Internal case reference', ref), create);
      panel.append(edit, actions, el('details', {}, el('summary', {}, 'Start a case without an HR request'), createForm));
      const refreshCases = async () => {
        const selected = rows.find(row => row.id === select.value);
        if (ref.value.trim() || actions.querySelector('textarea')?.value.trim() ||
          (selected && status.value !== selected.status) || actions.querySelector('form select')?.value) return;
        const latest = await api('GET', '/api/draft-matters');
        latest.sort((a, b) => Number(b.request?.decision === 'pending') - Number(a.request?.decision === 'pending'));
        if (JSON.stringify(latest) === JSON.stringify(rows)) return;
        rows.splice(0, rows.length, ...latest);
        select.replaceChildren(...rows.map(row => el('option', { value: row.id }, optionLabel(row))));
        select.value = rows.some(row => row.id === selected?.id) ? selected.id : (rows[0]?.id || '');
        showQueue();
        showSelected();
        error.textContent = 'New case activity loaded.';
      };
      autoRefreshWhenIdle(panel, () => refreshCases().catch(e => { error.textContent = e.message; }));
      if (trialTarget === 'attorney_accept') actions.querySelector('button')?.focus();
      if (trialTarget === 'attorney_invite') actions.querySelector('select')?.focus();
      if (me.workspaces?.length) $('#view').append(el('nav', { class: 'card', 'aria-label': 'Other case workspaces' },
        el('h3', {}, 'Other case workspaces'), el('ul', {}, me.workspaces.map(w => el('li', {}, el('a', { href: w.origin, rel: 'noreferrer' }, w.label))))));
    } catch (e) { error.textContent = e.message; }
  }

  function workspaceTools(withRequests = false) {
    return el('nav', { class: 'workspace-tools', 'aria-label': 'Lawyer tools' },
      [...(withRequests ? [['document-requests', 'Document requests']] : []),
        ['playbook-tools', 'Materials checklist'], ['petition-tools', 'Petition and USCIS forms'],
        ['case-tools', 'Consultation and playbooks']].map(([id, text]) =>
        el('a', { href: '#' + id }, text)));
  }

  async function render(me, originalCase = false, trialTarget) {
    const view = $('#view'); view.innerHTML = '';
    if (me.role === 'enterprise' && me.draftRegister) return renderEnterprise(me, trialTarget);
    if (me.role === 'lawyer' && me.draftRegister && !originalCase)
      return openDraftRegister(me, trialTarget?.matterId, trialTarget?.step);
    if (me.role === 'employee' && me.draftRegister && !originalCase) {
      const invitations = el('section', { class: 'card' });
      const header = el('header', { class: 'workspace-heading' }, el('h1', {}, 'My cases'));
      if (me.originalCaseAccess !== false) header.append(el('button', { type: 'button', onclick: () => render(me, true) }, 'Open original case'));
      view.append(header, invitations);
      await showInvitations(me, invitations, trialTarget);
      return;
    }
    const c = await api('GET', '/api/case');
    view.append(el('header', { class: 'workspace-heading' },
      el('h1', {}, me.role === 'admin' ? 'Workspace administration' : me.draftRegister ? 'Original case' : 'Case workspace'),
      el('div', { class: 'case-meta' },
        el('span', { class: 'status-pill', 'data-status': c.status }, caseStatusLabels[c.status]),
        el('p', { class: 'muted' }, el('small', {}, `Updated ${new Date(c.updatedAt).toLocaleString()}`)))));
    const rerender = () => render(me, originalCase);

    if (me.role === 'employee') {
      if (me.draftRegister) {
        view.firstElementChild.append(el('button', { type: 'button', onclick: () => render(me) }, 'Back to my cases'));
      }
      view.append(el('p', { class: 'notice' }, c.disclaimer));
      if (!c.consentSigned) {
        view.append(consentPanel('/api', await api('GET', '/api/consent'), rerender));
        return;
      }
      view.append(el('div', { class: 'card' }, el('h3', {}, 'To do'), c.todos.length ? el('ul', {}, c.todos.map((t) => el('li', {}, t.text))) : el('p', { class: 'muted' }, 'Nothing requested right now.')));
      const q = await api('GET', '/api/questionnaire');
      view.append(el('div', { class: 'card' }, el('h3', {}, 'Background questionnaire'), questionnaireEditor(q, '/api')));
      const documents = el('div', {}, materialsTable(c.materials, false));
      view.append(el('div', { class: 'card' }, el('h3', {}, 'My materials'), documents,
        uploadForm(async () => documents.replaceChildren(materialsTable(await api('GET', '/api/materials'), false)))));
      if (c.assessment) view.append(el('div', { class: 'card' }, el('h3', {}, 'Assessment from your attorney'), el('p', {}, c.assessment.text), el('p', { class: 'muted' }, c.assessment.label)));
    }

    if (me.role === 'lawyer') {
      if (me.draftRegister) view.firstElementChild.append(el('button', { type: 'button', onclick: () => openDraftRegister(me) }, 'All cases and requests'));
      view.append(workspaceTools());
      if (me.workspaces?.length) {
        view.append(el('nav', { class: 'card', 'aria-label': 'Case workspaces' },
          el('h3', {}, 'Case workspaces'), el('ul', {}, me.workspaces.map(w =>
            el('li', {}, el('a', { href: w.origin, rel: 'noreferrer' }, w.label))))));
      }
      view.append(el('p', { class: 'notice' }, c.aiNotice));
      const sel = el('select', { onchange: async (e) => { await api('PUT', '/api/case/status', { status: e.target.value }); rerender(); } }, STATUSES.map(s => {
        const option = el('option', { value: s }, caseStatusLabels[s]);
        option.selected = s === c.status;
        return option;
      }));
      const visa = el('input', { value: c.visaType || '', placeholder: 'Visa type (set by attorney)' });
      view.append(el('div', { class: 'card' }, el('h3', {}, 'Case'), el('label', {}, 'Status', sel), el('label', {}, 'Visa type', visa),
        el('button', { type: 'button', onclick: async () => { await api('PUT', '/api/case/visa-type', { visaType: visa.value }); rerender(); } }, 'Save visa type'),
        el('p', { class: 'muted' }, `Consent: ${c.consent ? 'signed ' + new Date(c.consent.signedAt).toLocaleString() : 'not signed'}`)));
      const q = await api('GET', '/api/questionnaire');
      view.append(el('div', { class: 'card' }, el('h3', {}, 'Employee questionnaire'), questionnaireView(q)));
      view.append(el('div', { class: 'card' }, el('h3', {}, 'All materials'), materialsTable(c.materials, true), uploadForm(rerender)));
      const checklist = el('section', { id: 'playbook-tools', class: 'card', tabindex: '-1' });
      view.append(checklist);
      renderPlaybookChecklist(checklist, '/api');
      view.append(petitionPanel('/api'));
      view.append(caseToolsPanel('/api', () => renderPlaybookChecklist(checklist, '/api')));
      const todo = el('input', { 'aria-label': 'Requested material', placeholder: 'Shown to the employee after publishing' });
      view.append(el('div', { class: 'card' }, el('h3', {}, 'To-dos for employee'),
        el('ul', {}, c.todos.map((t) => el('li', {}, t.text, ' ', t.published ? '(published)' : el('button', { type: 'button', onclick: async () => { await api('PUT', `/api/todos/${t.id}/publish`, { published: true }); rerender(); } }, 'Publish')))),
        todo, el('button', { type: 'button', onclick: async () => { await api('POST', '/api/todos', { text: todo.value }); rerender(); } }, 'Add')));
      const a = c.assessment; const ta = el('textarea', { 'aria-label': 'Eligibility assessment draft' }, a ? a.text : '');
      view.append(el('div', { class: 'card' }, el('h3', {}, 'Eligibility assessment (attorney only until approved)'), ta,
        el('button', { type: 'button', onclick: async () => { await api('PUT', '/api/assessment', { text: ta.value }); rerender(); } }, 'Save (revokes approval)'),
        !me.syntheticDemo ? el('button', { type: 'button', onclick: async () => {
          try { await api('POST', '/api/assessment/generate', { materialIds: c.materials.map((m) => m.id) }); rerender(); }
          catch (e) { alert('AI draft failed: ' + e.message); }
        } }, 'Generate AI draft (attorney review only)') : '',
        a ? (a.approval ? el('button', { type: 'button', onclick: async () => { await api('POST', '/api/assessment/revoke'); rerender(); } }, 'Revoke approval')
                        : el('button', { type: 'button', onclick: async () => { await api('POST', '/api/assessment/approve'); rerender(); } }, 'Approve')) : '',
        el('p', { class: 'muted' }, !c.flags.lawyerApprovedPublish ? 'Assessment sharing is off. Only attorneys can see this draft.' :
          a?.approval ? 'Approved and visible to the employee.' : 'Private draft. Approve it when ready to share with the employee.')));
    }

    if (me.role === 'lawyer' || me.role === 'admin') {
      const feedback = el('p', { role: 'status' });
      const btn = taskButton('Show access log', async () => {
        const rows = await api('GET', '/api/access-log');
        const columns = ['Time', 'Account', 'Action', 'Reference', 'Result'];
        const events = rows.slice(-100).reverse().map(r => r.corrupted_or_tampered
          ? el('tr', { class: 'tampered' }, el('td', { colspan: '5' }, `Line ${r.line}: integrity check failed (${r.reason || 'unknown reason'})`))
          : el('tr', {}, el('td', {}, new Date(r.ts).toLocaleString()), el('td', {}, r.actor), el('td', {}, r.action),
            el('td', {}, r.resource || '—'), el('td', {}, r.outcome)));
        box.replaceChildren(events.length ? el('table', {}, el('thead', {}, el('tr', {},
          columns.map(column => el('th', { scope: 'col' }, column)))), el('tbody', {}, events)) :
          el('p', { class: 'muted' }, 'No activity recorded yet.'));
      }, feedback);
      const box = el('div', { class: 'table-scroll' });
      view.append(el('div', { class: 'card' }, el('h3', {}, 'Access log'), btn, feedback, box));
    }
  }
  if (!showTrialLink()) void boot();
  api('GET', '/healthz').then(status => {
    $('#demo-login-note').hidden = !status.syntheticDemo;
    $('#trial-organizer').hidden = !status.guidedTrialAvailable;
  }).catch(() => {});
})();
