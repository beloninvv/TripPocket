import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { evalExpression, optionalAmount } from '../../src/lib/calc';

describe('entry calculator', () => {
  it('distinguishes clearing an optional amount from an invalid edit', () => {
    assert.deepEqual(optionalAmount('  '), { value: null, invalid: false });
    assert.deepEqual(optionalAmount('1 234,50+2'), { value: 1236.5, invalid: false });
    for (const raw of ['10+()2', '1/0', '45 60', '3-4', '0']) {
      assert.deepEqual(optionalAmount(raw), { value: null, invalid: true });
    }
  });

  it('handles decimal keyboards, pasted thousands, precedence and nested groups', () => {
    for (const [source, expected] of [
      ['12,5+3', 15.5], ['12.5 + 3', 15.5], ['.5+0,25', 0.75], ['42,', 42],
      ['1 234 567,89', 1234567.89], ['2\u00a0000 - 1\u202f000,01', 999.99],
      [' 12 + 3 * (4 - (6 / 2)) ', 15], ['2-3', -1], ['(1+2)/7', 0.43],
      ['12500,99 - 0.01', 12500.98], ['8/4/2', 1], ['0', 0], ['2.49*100', 249],
    ] as const) {
      assert.equal(evalExpression(source), expected, source);
    }
  });

  it('never borrows operands across a parenthesis or an empty group', () => {
    for (const source of [
      '1(2+)', '9(2/)', '10+()2', '1(2)*', '10(-2)', '7(5+3*)', '(1)2+',
      '3+(2)*()', '1+2()', '2*()3', '10(2+3)', '((2)3+)', '1+(2*)3',
      '1++2', '2/', '1+', '3/(1-1)', '()', '((1)', '1)', '12x', ' ', '.', '2.1,2',
    ]) {
      assert.equal(evalExpression(source), null, source);
    }
  });

  it('rejects separate values instead of concatenating them as a purchase', () => {
    for (const source of ['12 34', '1 23 456', '2 345 6', '1234 567', '2,5 000', '1\n2', '2\t345']) {
      assert.equal(evalExpression(source), null, source);
    }
  });

  it('rejects amounts that cannot safely keep their cents and nonfinite arithmetic', () => {
    for (const source of ['9'.repeat(35), '9'.repeat(308), '99999999999999*100',
      '9007199254740993-9007199254740990', '99999999999999,99', '1/0']) {
      assert.equal(evalExpression(source), null, source);
    }
  });
});
