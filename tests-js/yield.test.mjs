import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBudget, yieldToBrowser } from '../src/client/core/yield.js';

test('yieldToBrowser resolves on the next macrotask', async () => {
  let flag = 'before';
  const p = yieldToBrowser().then(() => { flag = 'after'; });
  // synchronous code after the await initiator should still see 'before'
  assert.equal(flag, 'before');
  await p;
  assert.equal(flag, 'after');
});

test('makeBudget resets after the elapsed time exceeds the limit', async () => {
  const b = makeBudget(20);
  assert.equal(b.exceeded(), false);
  // Burn ~25ms wall-clock
  const start = Date.now();
  while (Date.now() - start < 25) { /* spin */ }
  assert.equal(b.exceeded(), true);
  b.reset();
  assert.equal(b.exceeded(), false);
});
