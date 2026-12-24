import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const { build } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

// Windows finds an earlier install by this id. electron-builder made it from the first app id, so
// it is written down here: without it, 0.2.2 and older would stay installed next to the new one.
test('the Windows installer still replaces the versions made under the first app id', () => {
  assert.equal(build.appId, 'io.github.conflab-app.conflab');
  assert.equal(build.nsis.guid, '00de1137-66e6-59be-ad8c-a7256b4fa5c2');
});
