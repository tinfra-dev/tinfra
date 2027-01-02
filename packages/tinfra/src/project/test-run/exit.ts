// The exit code that `tinfra test` owes to a failure: the CLI reads it off the thrown value.
import { types } from 'node:util';
import { categoryOf, type Category } from '../../runtime/environment';

export type ExitCode = 1 | 2 | 3;

const mark = Symbol.for('tinfra.exitCode');

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !types.isProxy(value);

function marked(value: unknown, depth = 0): number {
  if (!isObject(value) || depth > 3) return 0;
  const own: unknown = Object.getOwnPropertyDescriptor(value, mark)?.value;
  const errors: unknown = Object.getOwnPropertyDescriptor(value, 'errors')?.value;
  const listed = Array.isArray(errors) ? errors.map((item) => marked(item, depth + 1)) : [];
  return Math.max(typeof own === 'number' ? own : 0, ...listed);
}

/** Records on `error` the code it asks for; `reported` is what the workers told about the run. */
export function classified(error: unknown, fallback: ExitCode, reported: Category = 0): unknown {
  const found = Math.max(marked(error), categoryOf(error)) || fallback;
  const value = Math.max(found, reported);
  if (isObject(error)) Reflect.defineProperty(error, mark, { value, configurable: true });
  return error;
}
