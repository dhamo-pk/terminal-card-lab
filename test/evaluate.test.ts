import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../src/evaluate.ts';
import { findScenario } from '../src/scenarios.ts';

test('approved passes on succeeded', () => {
  const v = evaluate(findScenario('approved').expected, { status: 'succeeded' });
  assert.equal(v.pass, true);
  assert.deepEqual(v.diffs, []);
});

test('approved fails when the charge was declined', () => {
  const v = evaluate(findScenario('approved').expected, { status: 'requires_payment_method', code: 'card_declined' });
  assert.equal(v.pass, false);
  assert.match(v.diffs[0], /status: expected succeeded, got requires_payment_method/);
});

test('expired needs the expired_card code', () => {
  const ok = evaluate(findScenario('expired').expected, { status: 'requires_payment_method', code: 'expired_card' });
  assert.equal(ok.pass, true);
  const wrong = evaluate(findScenario('expired').expected, { status: 'requires_payment_method', code: 'card_declined', declineCode: 'generic_decline' });
  assert.equal(wrong.pass, false);
  assert.match(wrong.diffs[0], /error code: expected expired_card, got card_declined/);
});

test('insufficient_funds checks the decline_code', () => {
  const v = evaluate(findScenario('insufficient_funds').expected, { status: 'requires_payment_method', code: 'card_declined', declineCode: 'lost_card' });
  assert.equal(v.pass, false);
  assert.match(v.diffs[0], /decline_code: expected insufficient_funds, got lost_card/);
});

test('generic decline does not care which decline_code came back', () => {
  const v = evaluate(findScenario('declined').expected, { status: 'requires_payment_method', code: 'card_declined', declineCode: 'generic_decline' });
  assert.equal(v.pass, true);
});

test('PIN scenarios check the cardholder verification method', () => {
  const v = evaluate(findScenario('offline_pin').expected, { status: 'succeeded', cvm: 'signature' });
  assert.equal(v.pass, false);
  assert.match(v.diffs[0], /cardholder verification: expected offline_pin, got signature/);
});

test('refund_fail needs the refund to fail', () => {
  const pending = evaluate(findScenario('refund_fail').expected, { status: 'succeeded', refundStatus: 'succeeded' });
  assert.equal(pending.pass, false);
  const failed = evaluate(findScenario('refund_fail').expected, { status: 'succeeded', refundStatus: 'failed' });
  assert.equal(failed.pass, true);
});
