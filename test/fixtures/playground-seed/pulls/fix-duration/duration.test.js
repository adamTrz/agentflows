import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration } from './duration.js';

test('parses minutes', () => {
  assert.equal(parseDuration('45m'), 45);
});

test('parses hours as minutes', () => {
  assert.equal(parseDuration('2h'), 120);
});

test('adds hours and minutes', () => {
  assert.equal(parseDuration('1h30m'), 90);
});

test('rejects text that is not a duration', () => {
  assert.throws(() => parseDuration('soon'));
});
