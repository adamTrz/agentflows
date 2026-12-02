import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration } from '../duration.js';

test('adds hours and minutes', () => {
  assert.equal(parseDuration('1h30m'), 90);
});
