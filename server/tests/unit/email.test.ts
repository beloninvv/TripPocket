import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { displayNameFromEmail, isValidEmail, normalizeEmail } from '../../src/lib/email.js';

describe('email normalization', () => {
  it('trims and lowercases consistently with Better Auth', () => {
    assert.equal(normalizeEmail('  Friend@Example.COM '), 'friend@example.com');
  });

  it('validates only well-formed addresses after normalization', () => {
    assert.equal(isValidEmail(' friend@example.com '), true);
    assert.equal(isValidEmail('not-an-email'), false);
    assert.equal(isValidEmail('a@b'), false);
    assert.equal(isValidEmail('a b@example.com'), false);
  });

  it('derives a bounded display name without exposing the domain', () => {
    assert.equal(displayNameFromEmail('friend@example.com'), 'friend');
    assert.equal(displayNameFromEmail(`${'x'.repeat(100)}@example.com`).length, 80);
  });
});
