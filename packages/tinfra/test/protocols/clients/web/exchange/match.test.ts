import { describe, expect, it } from 'vitest';
import { selector, selects } from '../../../../../src/protocols/clients/web/exchange/match';

const origin = 'http://fixture.test';
const takes = (path: string, actual: string) =>
  selects(selector({ method: 'GET', path, responses: {} }, origin), {
    method: 'GET',
    url: `${origin}${actual}`,
    headers: {},
  });

describe('adjacent path parameters', () => {
  it('each take at least one character', () => {
    expect(takes('/{a}{b}Z', '/xyZ')).toBe(true);
    expect(takes('/{a}{b}Z', '/xZ')).toBe(false);
    expect(takes('/:a:b', '/xyz')).toBe(true);
  });

  it('refuse a long segment without backtracking over it', () => {
    const path = `/${'a'.repeat(4000)}`;
    const started = performance.now();
    expect(takes('/{a}{b}{c}Z', path)).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
