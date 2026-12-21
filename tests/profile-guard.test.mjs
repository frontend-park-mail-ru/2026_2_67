import test from 'node:test';
import assert from 'node:assert/strict';
import { requiresAuthentication } from '../public/js/shared/route-guards.ts';

test('profile requires a restored session', () => {
  assert.equal(requiresAuthentication('/profile', null), true);
  assert.equal(requiresAuthentication('/profile', { userId: '42' }), false);
});
