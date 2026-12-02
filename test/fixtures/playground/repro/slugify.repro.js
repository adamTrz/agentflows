import test from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from '../slugify.js';

test('strips punctuation and trims the ends', () => {
  assert.equal(slugify('  Hello, World!  '), 'hello-world');
});

test('collapses repeated separators into one dash', () => {
  assert.equal(slugify('a  -  b'), 'a-b');
});
