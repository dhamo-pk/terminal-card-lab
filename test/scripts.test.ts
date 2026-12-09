import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findScenario, SETS } from '../src/scenarios.ts';

const scripts: Record<string, string> = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;

test('every "present" shortcut names a card scenario', () => {
  const presents = Object.values(scripts).map((c) => c.match(/ present (\S+)$/)?.[1]).filter(Boolean) as string[];
  assert.ok(presents.length >= 9);
  for (const name of presents) assert.equal(findScenario(name).driver, 'card', name);
});

test('every suite shortcut names an existing set', () => {
  for (const c of Object.values(scripts)) {
    const set = c.match(/ run --set (\S+)$/)?.[1];
    if (set) assert.ok(SETS[set], set);
  }
});
