import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCENARIOS, SETS, amountFor, findScenario, resolveSelection } from '../src/scenarios.ts';

test('scenario names are unique', () => {
  const names = SCENARIOS.map((s) => s.name);
  assert.equal(new Set(names).size, names.length);
});

test('card-driven scenarios carry a card, amount-driven ones a two-digit ending', () => {
  for (const s of SCENARIOS) {
    if (s.driver === 'card') assert.match(s.card ?? '', /^\d{13,19}$/, s.name);
    else assert.match(s.amountEnding ?? '', /^\d{2}$/, s.name);
  }
});

test('amountFor replaces the last two digits only for amount-driven scenarios', () => {
  assert.equal(amountFor(findScenario('approved'), 1000), 1000);
  assert.equal(amountFor(findScenario('phys_generic_decline'), 1000), 1005);
  assert.equal(amountFor(findScenario('phys_pin_try_exceeded'), 2599), 2575);
  assert.equal(amountFor(findScenario('phys_approved'), 2599), 2500);
});

test('resolveSelection accepts names, sets and mixes, dropping duplicates', () => {
  assert.deepEqual(resolveSelection('expired,declined').map((s) => s.name), ['expired', 'declined']);
  assert.deepEqual(resolveSelection('physical_auto').map((s) => s.name), SETS.physical_auto);
  const mixed = resolveSelection('approved,simulated').map((s) => s.name);
  assert.equal(mixed.length, SETS.simulated.length);
  assert.equal(mixed[0], 'approved');
});

test('resolveSelection rejects unknown names', () => {
  assert.throws(() => resolveSelection('nope'), /Unknown scenario "nope"/);
});

test('sets partition cleanly', () => {
  assert.equal(SETS.simulated.length + SETS.physical.length, SETS.all.length);
  assert.ok(SETS.physical_auto.every((n) => SETS.physical.includes(n)));
  assert.ok(SETS.declines.includes('expired'));
  assert.ok(!SETS.declines.includes('approved'));
});
