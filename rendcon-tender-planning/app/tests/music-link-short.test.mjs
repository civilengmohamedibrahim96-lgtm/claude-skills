import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAnghamiShortLink, parseMusicLink } from '../src/lib/music-link.js';

test('music: open.anghami.com share links are passed on to the resolver', () => {
  assert.equal(isAnghamiShortLink('https://open.anghami.com/dySslxNR48b'), true);
  assert.equal(isAnghamiShortLink('  https://open.anghami.com/dySslxNR48b  '), true);
  assert.equal(isAnghamiShortLink('https://example.com/dySslxNR48b'), false);
  assert.equal(isAnghamiShortLink('http://open.anghami.com/x'), false);
  assert.equal(parseMusicLink('https://open.anghami.com/dySslxNR48b'), null);
});
