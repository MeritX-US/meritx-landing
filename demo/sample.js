(() => {
  const steps = [
    {
      state: 'missing', status: 'Missing file', owner: 'Attorney',
      instruction: 'Send a request from the checklist item. MeritX brings the document name into the request.',
      action: 'Request this document',
    },
    {
      state: 'requested', status: 'Requested from employee', owner: 'Employee',
      instruction: 'Upload the employment letter directly to the request. The attorney’s instructions stay with the file.',
      action: 'Submit sample file',
    },
    {
      state: 'submitted', status: 'Ready for attorney review', owner: 'Attorney',
      instruction: 'Review the submitted letter. Once accepted, it will be linked to the original checklist item.',
      action: 'Accept sample file', file: 'Sample-employment-letter.txt',
    },
    {
      state: 'accepted', status: 'Accepted · Linked to checklist', owner: 'Law firm',
      instruction: 'HR can see that the requested document was accepted and that the law firm has the next action.',
      file: 'Sample-employment-letter.txt',
    },
  ];

  const get = id => document.getElementById(id);
  const status = get('sample-status');
  const owner = get('sample-owner');
  const instruction = get('sample-instruction');
  const file = get('sample-file');
  const next = get('sample-next');
  const reset = get('sample-reset');
  const announcement = get('sample-announcement');
  let index = 0;

  function showStep(announce) {
    const step = steps[index];
    status.dataset.state = step.state;
    status.textContent = step.status;
    owner.textContent = step.owner;
    instruction.textContent = step.instruction;
    file.hidden = !step.file;
    file.textContent = step.file ?? '';
    next.hidden = !step.action;
    next.textContent = step.action ?? '';
    reset.hidden = index === 0;
    if (announce) {
      announcement.textContent = `${step.status}. Next: ${step.owner}. ${step.instruction}`;
      (step.action ? next : reset).focus({ preventScroll: true });
    }
  }

  next.addEventListener('click', () => {
    if (index < steps.length - 1) index++;
    showStep(true);
  });
  reset.addEventListener('click', () => {
    index = 0;
    showStep(true);
  });
  showStep(false);
})();
