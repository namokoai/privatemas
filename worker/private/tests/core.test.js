import test from 'node:test';
import assert from 'node:assert/strict';
import { AGE_BANDS, ageBandForYears, canChooseTarget, isSameSafeCohort, targetAcceptsAge, canPairAgeTargets, normalizeAlias, normalizeText, validEmail, hashPassword, verifyPassword, randomToken, randomCode } from '../src/core.js';

test('exact ages derive safe cohorts and support custom Adult ranges', () => {
  assert.deepEqual(Object.keys(AGE_BANDS), ['teen_13_17','adult_18_25','adult_26_plus']);
  assert.equal(ageBandForYears(13), 'teen_13_17');
  assert.equal(ageBandForYears(17), 'teen_13_17');
  assert.equal(ageBandForYears(18), 'adult_18_25');
  assert.equal(ageBandForYears(40), 'adult_26_plus');
  assert.equal(ageBandForYears(66), 'adult_26_plus');
  assert.equal(ageBandForYears(12), null);
  assert.equal(ageBandForYears(121), null);
  assert.equal(canChooseTarget('teen_13_17',13,17), true);
  assert.equal(canChooseTarget('teen_13_17',18,40), false);
  assert.equal(canChooseTarget('adult_18_25',18,120), true);
  assert.equal(canChooseTarget('adult_26_plus',40,66), true);
  assert.equal(canChooseTarget('adult_26_plus',17,66), false);
  assert.equal(isSameSafeCohort('teen_13_17','adult_18_25'), false);
  assert.equal(isSameSafeCohort('adult_18_25','adult_26_plus'), true);
  assert.equal(targetAcceptsAge(40,66,66), true);
  assert.equal(targetAcceptsAge(40,66,39), false);
  assert.equal(canPairAgeTargets('adult_26_plus',60,70,'adult_26_plus',30,45,40,66), true);
  assert.equal(canPairAgeTargets('adult_26_plus',60,70,'adult_26_plus',18,39,40,66), false);
  assert.equal(canPairAgeTargets('teen_13_17',13,17,'adult_26_plus',13,17,15,40), false);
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
