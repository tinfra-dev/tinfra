import { expect, it } from 'vitest';
import { categoryOf, TinfraError } from '../../../src/runtime/errors';
import { ResourceError } from '../../../src/runtime/execution/errors';
import { CheckError } from '../../../src/protocols/checks/errors';

const evidence = { scenarios: [], injections: 0, excused: [], elapsedMs: 0 };
const failed = (cleanup: readonly unknown[]) =>
  new CheckError({ ...evidence, verdict: 'failed', violations: [] }, 'violated', {
    cleanup: [...cleanup],
    traces: [],
  });

it.each([
  ['an unknown error', new Error('fault release')],
  ['a timeout', new TinfraError('timeout', 'fault release')],
  ['a text', 'fault release'],
])('takes %s in a cleanup list for a failed release', (_, thrown) => {
  expect(categoryOf(failed([]))).toBe(1);
  expect(categoryOf(failed([thrown]))).toBe(3);
});

it('finds the release that the bounded projection leaves out', () => {
  const ordinary = Array.from({ length: 40 }, (_, index) => new Error(`case ${index}`));
  const error = new AggregateError([...ordinary, new ResourceError('db', 'release', 'busy')], 'x');
  expect(TinfraError.diagnose(error).truncated).toBe(true);
  expect(categoryOf(error)).toBe(3);
});

it.each(['needs_required', 'invalid_options', 'missing_capability'] as const)(
  'takes %s for a configuration error',
  (code) => {
    expect(categoryOf(new TinfraError(code, 'wrong'))).toBe(2);
  },
);

it('runs no getter of a tag that is not a text', () => {
  let reads = 0;
  const tags = Object.defineProperty([], '0', { get: () => (reads += 1), enumerable: true });
  const value: unknown = Object.create({ [Symbol.for('tinfra.error')]: tags });
  expect(TinfraError.diagnose(value).kind).toBe('unknown');
  expect(categoryOf(value)).toBe(0);
  expect(reads).toBe(0);
});

it('masks a URL password that has an apostrophe', () => {
  const reason = "https://user:hun'ter2@host/x";
  const check = new CheckError({ ...evidence, verdict: 'incomplete', reason }, 'x', {
    cleanup: [],
    traces: [],
  });
  expect(TinfraError.diagnose(check)).toMatchObject({
    report: { reason: 'https://***@host/x' },
  });
});
