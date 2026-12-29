import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balanceText, headline } from '../src/lib/proof.ts';

test('a balance that was not read or has no entry is never shown as zero', () => {
  assert.equal(balanceText(undefined, 7), 'Unavailable');
  assert.equal(balanceText(null, 7), 'No entry');
  assert.equal(balanceText(0n, 7), '0.00');
  // unrounded: one raw unit of a 5 decimal share still shows
  assert.equal(balanceText(1n, 5), '0.00001');
});

test('a repo is called finished only when its status says it was bought back', () => {
  assert.match(headline(4n, 1, 'Repurchased'), /finished, the shares came back/);
  for (const [status, label] of [[0, 'Open'], [3, 'Defaulted'], [4, 'Rolled'], [5, 'Returning'], [6, 'Unwound']] as const) {
    const text = headline(4n, status, label);
    assert.doesNotMatch(text, /finished|came back/);
    assert.match(text, new RegExp(label));
  }
});
