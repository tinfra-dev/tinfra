import { Effect } from 'effect';
import { attempt, run } from '../driver';
import type {
  ExchangeCapture,
  ExchangeEnd,
  ExchangeListener,
  ExchangeRequest,
  ExchangeSlot,
} from '../driver';
import { captureLimits } from './limits';
import { routes, selects, type Selector } from './match';
import type { BrowserAction } from './types';

/** One exchange an observation waits for. */
export interface Expected {
  /** For failures: the key, method and contract path. Never a URL or a payload. */
  readonly subject: string;
  readonly selector: Selector;
  readonly request: boolean;
  readonly response: boolean;
}

const unset = () => undefined;

function deferred<A>() {
  let resolve: (value: A) => void = unset;
  let reject: (error: unknown) => void = unset;
  const promise = new Promise<A>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  // Awaited only while the window is open; a later rejection is nobody's.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

type Release = (error: unknown) => void;

/**
 * Waits only so long for the capture to be released. It runs on its own: a fiber that is being
 * interrupted could not time out its finalizer.
 */
function dispose(capture: AsyncDisposable) {
  const duration = captureLimits.releaseTimeoutMs;
  const bounded = attempt(async () => await capture[Symbol.asyncDispose]()).pipe(
    Effect.timeoutOrElse({
      duration,
      orElse: () => Effect.fail(new Error(`disposing did not complete within ${duration}ms`)),
    }),
  );
  return attempt(() => run(bounded));
}

/**
 * The capture `arm` gives, released with the scope. Neither browser call can hold the scope open: a
 * pending `arm` is left behind, and what it returns later is disposed.
 */
function armed(arm: () => Promise<AsyncDisposable>, failed: Release) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const held: { capture?: AsyncDisposable; left?: true } = {};
      const ready = arm().then(async (capture) => {
        // Nobody is left to tell whether a late one could be disposed.
        if (held.left) await capture[Symbol.asyncDispose]();
        else held.capture = capture;
      });
      ready.catch(() => undefined);
      return { held, ready };
    }),
    ({ held }) =>
      Effect.suspend(() => {
        held.left = true;
        return held.capture ? dispose(held.capture) : Effect.void;
      }).pipe(Effect.catch((error) => Effect.sync(() => failed(error)))),
  ).pipe(Effect.andThen(({ ready }) => attempt(() => ready)));
}

/** Admits candidates from native request start until it is sealed. */
export class ObservationWindow implements ExchangeListener {
  private readonly ends = new Map<Expected, ExchangeEnd | undefined>();
  private readonly complete = deferred<void>();
  private readonly failure = deferred<never>();
  private error: Error | undefined;
  private sealed = false;
  private collected = false;
  /** Why releasing the capture failed. */
  readonly unreleased: unknown[] = [];

  /** Origins other than the wanted one that got a fitting method and path. Origins only. */
  private readonly strays = new Map<Expected, string>();

  constructor(private readonly expected: readonly Expected[]) {}

  private stray(request: ExchangeRequest): void {
    for (const one of this.expected) {
      if (!routes(one.selector, request)) continue;
      const { origin } = new URL(request.url);
      if (origin !== one.selector.origin) this.strays.set(one, origin);
    }
  }

  started(request: ExchangeRequest): ExchangeSlot | undefined {
    if (this.sealed) return undefined;
    const found = this.expected.find((one) => selects(one.selector, request));
    if (!found) {
      this.stray(request);
      return undefined;
    }
    if (this.ends.has(found)) {
      this.lost(new Error(`observe: ambiguous, a second request matched ${found.subject}`));
      return undefined;
    }
    this.ends.set(found, undefined);
    return {
      request: found.request,
      response: found.response,
      complete: (end) => this.finish(found, end),
      fail: (error) =>
        this.lost(new Error(`observe: ${found.subject}: ${error.message}`, { cause: error })),
    };
  }

  lost(error: Error): void {
    if (this.sealed) return;
    this.error ??= error;
    this.failure.reject(this.error);
  }

  private finish(found: Expected, end: ExchangeEnd): void {
    if (this.sealed) return;
    this.ends.set(found, end);
    if (this.expected.every((one) => this.ends.get(one))) this.complete.resolve(undefined);
  }

  /** The expected exchanges that have not ended. */
  missing(): string {
    if (this.collected) return '';
    return this.expected
      .filter((one) => !this.ends.get(one))
      .map((one) => one.subject)
      .join(', ');
  }

  /** For the deadline: where requests for the missing exchanges went instead. */
  elsewhere(): string {
    return this.expected
      .filter((one) => !this.ends.has(one) && !this.collected)
      .flatMap((one) => {
        const origin = this.strays.get(one);
        if (!origin) return [];
        return `; a request for ${one.subject} went to ${origin}, which match.origin can name`;
      })
      .join('');
  }

  private seal(): readonly ExchangeEnd[] {
    this.sealed = true;
    if (this.error) throw this.error;
    const ends = this.expected.flatMap((one) => this.ends.get(one) ?? []);
    // A driver may keep a detached session and its listeners: the bodies must not stay with them.
    this.ends.clear();
    this.collected = true;
    return ends;
  }

  /** Arms, calls the action once and seals when it and every exchange have ended. */
  collect(capture: ExchangeCapture, action: BrowserAction) {
    const limits = {
      maxBodyBytes: captureLimits.maxBodyBytes,
      slots: this.expected.length,
      maxPendingEvents: captureLimits.maxPendingEvents,
      bufferBytes: captureLimits.maxBodyBytes * captureLimits.browserBufferFactor,
    };
    const both = Effect.all(
      [attempt(async () => await action()), attempt(() => this.complete.promise)],
      { concurrency: 'unbounded' },
    );
    return armed(
      async () => await capture.arm(this, limits),
      (error) => this.unreleased.push(error),
    ).pipe(
      Effect.andThen(
        Effect.raceFirst(
          attempt(() => this.failure.promise),
          both,
        ),
      ),
      Effect.andThen(Effect.try({ try: () => this.seal(), catch: (error) => error })),
      Effect.ensuring(Effect.sync(() => (this.sealed = true))),
      Effect.scoped,
    );
  }
}
