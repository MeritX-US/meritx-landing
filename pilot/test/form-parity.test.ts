import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const repoRoot = path.resolve(process.cwd(), '..');
const legacySource = fs.readFileSync(path.join(repoRoot, 'app/server/index.ts'), 'utf8');
const pilotSource = fs.readFileSync(path.join(process.cwd(), 'src/formFields.ts'), 'utf8');

test('pilot full USCIS form field manifests stay aligned with the legacy MVP', () => {
  for (const name of ['G28_FIELD_DEFS', 'I140_FIELD_DEFS', 'I765_FIELD_DEFS', 'I485_FIELD_DEFS']) {
    const declaration = (source: string) => source.match(new RegExp(`const ${name}:[^=]*=\\s*\\[[\\s\\S]*?\\n\\];`))?.[0];
    const legacy = declaration(legacySource);
    const pilot = declaration(pilotSource);
    assert.ok(legacy, `legacy ${name} declaration exists`);
    assert.ok(pilot, `pilot ${name} declaration exists`);
    assert.equal(pilot!.replace(/\s/g, ''), legacy!.replace(/\s/g, ''), `${name} drifted`);
  }
});

test('pilot semantic autofill mappings preserve every legacy field mapping', () => {
  const entries = (source: string) => {
    const body = source.match(/AUTOFILL_FIELD_SEMANTIC_MAP[^=]*=\s*\{([\s\S]*?)\};/)?.[1];
    assert.ok(body, 'semantic map exists');
    return new Map([...body!.matchAll(/(\w+)\s*:\s*'([^']*)'/g)].map(([, key, value]) => [key, value]));
  };
  const legacy = entries(legacySource), pilot = entries(pilotSource);
  for (const [fieldId, semantic] of legacy) assert.equal(pilot.get(fieldId), semantic, `${fieldId} mapping drifted`);
});

test('USCIS PDF templates are byte-for-byte identical between legacy and pilot', () => {
  for (const form of ['g-28', 'i-140', 'i-485', 'i-765']) {
    const digest = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    assert.equal(
      digest(path.join(process.cwd(), 'uscis-forms', `${form}.pdf`)),
      digest(path.join(repoRoot, 'app/server/uscis-forms', `${form}.pdf`)),
      `${form}.pdf drifted`,
    );
  }
});
