// Which exit code a failure asks for. It is read from the whole value: the bounded projection that
// may leave the process can drop the part that decides.
import { field, isOpaque, members, tagsOf } from './read';

/** 1 a failed test or check, 2 configuration, 3 infrastructure; 0 when the value does not say. */
export type Category = 0 | 1 | 2 | 3;

export const higher = (first: Category, second: Category): Category =>
  first > second ? first : second;

// The lifetime of a scope marks what releasing threw.
const released = Symbol.for('tinfra.releaseFailure');
// Far above any real failure; it only bounds a value built to be endless.
const maxValues = 10_000;

const infrastructure = new Set<unknown>([
  'resource_failed',
  'missing_resource',
  'network_busy',
  'unreachable_address',
  'migration_failed',
]);

const configuration = new Set<unknown>([
  'unknown_binding',
  'name_taken',
  'needs_required',
  'scope_violation',
  'invalid_binding',
  'invalid_options',
  'dependency_cycle',
  'missing_binary',
  'missing_capability',
  'capability_registered',
  'missing_schema',
  'missing_output',
  'isolation_unsupported',
  'invalid_network',
  'invalid_compose',
  'invalid_contract',
  'invalid_descriptor',
]);

function ownCategory(value: unknown): Category {
  const tags = tagsOf(value);
  const code = field(value, 'code');
  if (code === 'expectation_failed' || tags.includes('tinfra/CheckError')) return 1;
  if (field(value, released) === true) return 3;
  if (tags.length === 0) return 0;
  if (infrastructure.has(code)) return 3;
  return configuration.has(code) ? 2 : 0;
}

interface Pending {
  readonly value: unknown;
  /** What the place of the value says: whatever a cleanup list holds is a failed release. */
  readonly floor: Category;
}

function below({ value, floor }: Pending): readonly Pending[] {
  const errors = members(field(value, 'errors'), maxValues).items;
  const cleanup = tagsOf(value).length > 0 ? members(field(value, 'cleanup'), maxValues).items : [];
  return [
    ...[field(value, 'cause'), ...errors].map((item) => ({ value: item, floor })),
    ...cleanup.map((item) => ({ value: item, floor: 3 as const })),
  ];
}

/** The highest category among a thrown value, its causes, its members and its cleanup failures. */
export function categoryOf(thrown: unknown): Category {
  const seen = new Set<unknown>();
  const pending: Pending[] = [{ value: thrown, floor: 0 }];
  let found: Category = 0;
  // The list grows while it is read.
  for (const next of pending) {
    if (seen.has(next.value) || seen.size >= maxValues) continue;
    seen.add(next.value);
    found = higher(found, higher(next.floor, ownCategory(next.value)));
    if (isOpaque(next.value)) pending.push(...below(next));
  }
  return found;
}
