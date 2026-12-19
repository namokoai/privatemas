import test from 'node:test';
import assert from 'node:assert/strict';
import { AGE_BANDS, canChooseTarget, isSameSafeCohort, targetAcceptsAge, canPairAgeTargets, normalizeAlias, normalizeText, validEmail, hashPassword, verifyPassword, randomToken, randomCode } from '../src/core.js';

test('age bands are teen/adult separated', () => {
  assert.deepEqual(Object.keys(AGE_BANDS), ['teen_13_17','adult_18_25','adult_26_plus']);
  assert.equal(canChooseTarget('teen_13_17','teen_13_17'), true);
  assert.equal(canChooseTarget('teen_13_17','adult_all'), false);
  assert.equal(canChooseTarget('adult_18_25','adult_26_plus'), true);
  assert.equal(isSameSafeCohort('teen_13_17','adult_18_25'), false);
  assert.equal(isSameSafeCohort('adult_18_25','adult_26_plus'), true);
  assert.equal(targetAcceptsAge('adult_18_25','adult_18_25'), true);
  assert.equal(targetAcceptsAge('adult_18_25','adult_26_plus'), false);
  assert.equal(canPairAgeTargets('adult_26_plus','adult_18_25','adult_18_25','adult_26_plus'), true);
  assert.equal(canPairAgeTargets('adult_26_plus','adult_18_25','adult_18_25','adult_18_25'), false);
  assert.equal(canPairAgeTargets('teen_13_17','teen_13_17','adult_18_25','adult_all'), false);
});

test('input normalization and validation', () => {
  assert.equal(normalizeAlias('  A\n<lice>  '), 'Alice');
  assert.equal(normalizeText('  hi\u0000 there  ', 10), 'hi there');
  assert.equal(validEmail('person@example.com'), true);
  assert.equal(validEmail('bad@'), false);
});

test('security tokens are random-format values', () => {
  assert.match(randomToken(24), /^[a-f0-9]{48}$/);
  assert.match(randomCode(8), /^[A-Z2-9]{8}$/);
});

test('password hashes verify and reject a different password', async () => {
  const stored = await hashPassword('correct horse battery');
  assert.match(stored, /^pbkdf2_sha256\$210000\$/);
  assert.equal(await verifyPassword('correct horse battery', stored), true);
  assert.equal(await verifyPassword('wrong password', stored), false);
});
