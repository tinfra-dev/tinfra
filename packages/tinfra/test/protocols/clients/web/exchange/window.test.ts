import { describe, expect, it } from 'vitest';
import type {
  ExchangeCapture,
  ExchangeListener,
} from '../../../../../src/protocols/clients/web/driver';
import { observer, reservedBytes } from '../../../../../src/protocols/clients/web/exchange';

const ping = { method: 'GET', path: '/ping', responses: { 204: undefined } } as const;
const idle = () => undefined;
const never = <A>() => new Promise<A>(() => undefined);

const released = { [Symbol.asyncDispose]: () => Promise.resolve() };

/** A page whose first `arm` is `first`; later ones work, and `exchange` answers the ping. */
function site(first: () => Promise<AsyncDisposable>) {
  let heard: ExchangeListener | undefined;
  let arms = 0;
  const capture: ExchangeCapture = {
    bodies: { request: true, response: true },
    arm: (listener) => {
      heard = listener;
      arms += 1;
      return arms === 1 ? first() : Promise.resolve(released);
    },
  };
  const page = observer({ capture, origin: 'http://fixture.test' });
  const exchange = () => {
    const slot = heard?.started({ method: 'GET', url: 'http://fixture.test/ping', headers: {} });
    slot?.complete({ status: 204, source: 'network', responseBody: new Uint8Array() });
  };
  const works = async () => {
    expect((await page.observe(ping, exchange)).status).toBe(204);
    expect(reservedBytes()).toBe(0);
  };
  return { page, exchange, works };
}

describe('an observation over a browser call that never settles', () => {
  it('ends at the deadline when arm hangs, and frees the page', async () => {
    const { page, works } = site(never);
    await expect(page.observe(ping, idle, { timeoutMs: 100 })).rejects.toThrow('did not complete');
    expect(reservedBytes()).toBe(0);
    await works();
  }, 10_000);

  it('ends with the reason of an abort when arm hangs', async () => {
    const { page, works } = site(never);
    const stop = new AbortController();
    const reason = new Error('stop');
    const pending = page.observe(ping, idle, { signal: stop.signal });
    setTimeout(() => stop.abort(reason), 50);
    await expect(pending).rejects.toBe(reason);
    await works();
  }, 10_000);

  it('disposes a capture that arm returns late', async () => {
    let arrive: (capture: AsyncDisposable) => void = idle;
    const { page } = site(() => new Promise((resolve) => (arrive = resolve)));
    await expect(page.observe(ping, idle, { timeoutMs: 100 })).rejects.toThrow('did not complete');
    const disposed = new Promise<void>((resolve) =>
      arrive({ [Symbol.asyncDispose]: () => Promise.resolve(resolve()) }),
    );
    await disposed;
  }, 10_000);

  it('bounds a disposer that hangs, and reports it as a failed release', async () => {
    const stuck = { [Symbol.asyncDispose]: never<void> };
    const deadline = site(() => Promise.resolve(stuck));
    await expect(deadline.page.observe(ping, idle, { timeoutMs: 100 })).rejects.toMatchObject({
      message: 'observe: the capture could not be released, after a failure',
      cause: { name: 'TimeoutError' },
    });
    await deadline.works();
    const success = site(() => Promise.resolve(stuck));
    await expect(success.page.observe(ping, success.exchange)).rejects.toMatchObject({
      message: 'observe: the capture could not be released',
    });
    await success.works();
  }, 10_000);
});

describe('a map of operations', () => {
  it.each(['capture', 'request', 'match'])('takes no %s, and does not act', async (name) => {
    const { page } = site(() => Promise.resolve(released));
    let calls = 0;
    const options: object = { [name]: name === 'capture' ? 'metadata' : {} };
    await expect(page.observe({ ping }, () => void (calls += 1), options)).rejects.toThrow(
      new TypeError(`observe: a map of operations takes no ${name}`),
    );
    expect(calls).toBe(0);
  });
});
