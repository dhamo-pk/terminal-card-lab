import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ONLINE_CARD_GROUPS, luhnValid } from '../src/onlineCards.ts';

const all = ONLINE_CARD_GROUPS.flatMap((g) => g.cards);

test('every online card passes the Luhn check except the deliberate "incorrect number" card', () => {
  for (const c of all) {
    if (c.label === 'Incorrect number') assert.equal(luhnValid(c.number), false, c.number);
    else assert.equal(luhnValid(c.number), true, `${c.label} ${c.number}`);
  }
});

test('online card numbers are unique and every group has cards', () => {
  assert.equal(new Set(all.map((c) => c.number)).size, all.length);
  for (const g of ONLINE_CARD_GROUPS) assert.ok(g.cards.length > 0, g.title);
});

test('luhnValid rejects junk', () => {
  assert.equal(luhnValid('4242 4242 4242 4242'), false);
  assert.equal(luhnValid('42'), false);
});

test('the After payment group covers refunds and disputes', () => {
  const after = ONLINE_CARD_GROUPS.find((g) => g.title.startsWith('After payment'));
  assert.ok(after);
  const numbers = after.cards.map((c) => c.number);
  for (const n of ['4000000000005126', '4000000000007726', '4000000000000259', '4000000000002685', '4000000000001976', '4000000000005423']) assert.ok(numbers.includes(n), n);
});
