import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compareVersion,
  decimalToNumber,
  isPlainDecimal,
  isVersionString,
  numberToPlainDecimal,
  sameNumericValue,
} from '../../src/sync/decimal';

describe('client decimal serialization', () => {
  it('expands tiny exponents to plain decimals without exponential notation', () => {
    assert.equal(numberToPlainDecimal(1e-7), '0.0000001');
    assert.equal(numberToPlainDecimal(1.5e-7), '0.00000015');
    assert.equal(numberToPlainDecimal(-1.2e-5), '-0.000012');
    assert.equal(numberToPlainDecimal(0.0000012345678901234567), '0.0000012345678901234567');
    assert.equal(numberToPlainDecimal(1e21), '1000000000000000000000');
    assert.equal(numberToPlainDecimal(-0), '0');
  });

  it('rejects NaN, Infinity and out-of-bounds values', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.throws(() => numberToPlainDecimal(value), /finite/);
    }
    assert.throws(() => numberToPlainDecimal(1e35), /integer digits/);
  });

  it('keeps the widened 324-digit fractional bound on the wire', () => {
    assert.equal(isPlainDecimal(`0.${'1'.repeat(324)}`), true);
    assert.equal(isPlainDecimal(`0.${'1'.repeat(325)}`), false);
    assert.equal(isPlainDecimal(`${'1'.repeat(30)}.1`), true);
    assert.equal(isPlainDecimal(`${'1'.repeat(31)}.1`), false);
    assert.equal(isPlainDecimal('1e3'), false);
    assert.equal(isPlainDecimal('01'), false);
  });

  it('converts server strings to the local REAL model and compares exactly', () => {
    assert.equal(decimalToNumber('1.2300'), 1.23);
    assert.equal(sameNumericValue(1.23, '1.2300'), true);
    assert.equal(sameNumericValue(1.23 + Number.EPSILON, '1.23'), false);
    assert.equal(sameNumericValue(null, '1.23'), false);
  });

  it('compares int64 versions as strings', () => {
    assert.equal(compareVersion('9007199254740993', '9007199254740992'), 1);
    assert.equal(compareVersion('10', '10'), 0);
    assert.equal(isVersionString('0'), true);
    assert.equal(isVersionString('01'), false);
    assert.equal(isVersionString('1.5'), false);
  });
});
