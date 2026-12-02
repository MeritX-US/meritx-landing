import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = path.join(root, 'app/server/playbooks');
const outputFile = path.join(root, 'pilot/src/playbookDefinitions.json');
const checkOnly = process.argv.includes('--check');

const definitions = readdirSync(sourceDir).filter(file => file.endsWith('.json')).sort().map(file => {
  const definition = JSON.parse(readFileSync(path.join(sourceDir, file), 'utf8'));
  if (!definition.playbook_id || !definition.case_type || !definition.scenarios ||
      !Array.isArray(definition.required_facts) || !definition.required_documents ||
      !definition.evidence_map || !Array.isArray(definition.escalation_flags)) {
    throw new Error(`Invalid canonical playbook: ${file}`);
  }
  return definition;
});

const ids = definitions.map(definition => definition.playbook_id);
if (new Set(ids).size !== ids.length) throw new Error('Duplicate playbook IDs in app/server/playbooks');
const output = JSON.stringify(definitions, null, 2) + '\n';

if (checkOnly) {
  let current = '';
  try { current = readFileSync(outputFile, 'utf8'); } catch {}
  if (current !== output) {
    console.error('pilot/src/playbookDefinitions.json is out of date. Run `npm run sync:pilot-playbooks` from the repository root.');
    process.exitCode = 1;
  }
} else {
  writeFileSync(outputFile, output);
}
