import type { ExchangeLimits, ExchangeListener } from './exchange';
import type { NetworkHandlers, NetworkSession } from './capture-events';
import {
  bodiless,
  contentLength,
  contentType,
  finished,
  redirected,
  sentWhole,
  whileOpen,
  type Hop,
} from './capture-hop';

/** What is known about one native request ID; redirects reuse it. */
interface Native {
  /** Wire statuses not yet taken by a hop, oldest first. */
  readonly wire: number[];
  /** Wire statuses still to arrive for hops that ended before them. */
  owed: number;
  /** The latest `content-length` the request went out with. */
  length?: number | undefined;
  hop?: Hop | undefined;
}

class Capture implements NetworkHandlers {
  private readonly ids = new Map<string, Native>();
  private done = false;

  constructor(
    private readonly session: NetworkSession,
    private readonly listener: ExchangeListener,
    private readonly limits: ExchangeLimits,
  ) {}

  stop(): void {
    this.done = true;
    this.ids.clear();
  }

  private native(id: string): Native {
    const known = this.ids.get(id);
    if (known) return known;
    this.evict();
    const made: Native = { wire: [], owed: 0 };
    this.ids.set(id, made);
    return made;
  }

  // Only requests nobody claimed are dropped, oldest first: claimed ones are bounded by the slots.
  private evict(): void {
    if (this.ids.size < this.limits.maxPendingEvents) return;
    for (const [id, native] of this.ids)
      if (!native.hop) {
        this.ids.delete(id);
        return;
      }
  }

  requestWillBeSent: NetworkHandlers['requestWillBeSent'] = (event) => {
    if (this.done) return;
    const { requestId, request, redirectResponse } = event;
    const native = this.native(requestId);
    if (redirectResponse) this.redirect(native, redirectResponse, event.redirectHasExtraInfo);
    const claimed = this.listener.started(request);
    if (!claimed) return;
    const slot = whileOpen(claimed, () => !this.done);
    const type = contentType(request.headers);
    native.hop = {
      slot,
      hasPostData: request.hasPostData === true,
      postData: slot.request ? sentWhole(request.postDataEntries) : undefined,
      bytes: 0,
      ...(type ? { requestContentType: type } : {}),
    };
  };

  private redirect(
    native: Native,
    response: Parameters<typeof redirected>[1],
    hasExtra: boolean | undefined,
  ): void {
    const wire = hasExtra ? native.wire.shift() : undefined;
    if (hasExtra && wire === undefined) native.owed += 1;
    const { hop } = native;
    native.hop = undefined;
    if (hop) redirected(hop, response, wire);
  }

  requestWillBeSentExtraInfo: NetworkHandlers['requestWillBeSentExtraInfo'] = (event) => {
    if (!this.done) this.native(event.requestId).length = contentLength(event.headers);
  };

  requestServedFromCache: NetworkHandlers['requestServedFromCache'] = ({ requestId }) => {
    const hop = this.ids.get(requestId)?.hop;
    if (hop) hop.servedFromCache = true;
  };

  responseReceived: NetworkHandlers['responseReceived'] = (event) => {
    const hop = this.ids.get(event.requestId)?.hop;
    if (!hop) return;
    hop.response = event.response;
    hop.expectsExtra = event.hasExtraInfo === true;
  };

  responseReceivedExtraInfo: NetworkHandlers['responseReceivedExtraInfo'] = (event) => {
    if (this.done) return;
    const native = this.native(event.requestId);
    if (native.owed > 0) native.owed -= 1;
    else {
      native.wire.push(event.statusCode);
      this.settle(event.requestId);
    }
  };

  dataReceived: NetworkHandlers['dataReceived'] = ({ requestId, dataLength }) => {
    const native = this.ids.get(requestId);
    const hop = native?.hop;
    if (!native || !hop?.slot.response) return;
    hop.bytes += dataLength;
    if (hop.bytes <= this.limits.maxBodyBytes) return;
    native.hop = undefined;
    hop.slot.fail(new Error(`the response body exceeds ${this.limits.maxBodyBytes} bytes`));
  };

  loadingFinished: NetworkHandlers['loadingFinished'] = ({ requestId }) => {
    const hop = this.ids.get(requestId)?.hop;
    if (!hop) {
      this.ids.delete(requestId);
      return;
    }
    hop.finished = true;
    this.settle(requestId);
  };

  loadingFailed: NetworkHandlers['loadingFailed'] = (event) => {
    const hop = this.ids.get(event.requestId)?.hop;
    // Chromium cancels a load the page never reads; a response without content was complete.
    if (event.canceled && hop?.response && bodiless(hop.response)) {
      this.loadingFinished(event);
      return;
    }
    this.ids.delete(event.requestId);
    const blocked = event.blockedReason ? ` (blocked: ${event.blockedReason})` : '';
    hop?.slot.fail(new Error(`the browser reported ${event.errorText}${blocked}`));
  };

  private settle(requestId: string): void {
    const native = this.ids.get(requestId);
    const hop = native?.hop;
    if (!native || !hop?.finished) return;
    if (hop.expectsExtra && !native.wire.length) return;
    this.ids.delete(requestId);
    const reading = {
      session: this.session,
      requestId,
      maxBytes: this.limits.maxBodyBytes,
      declared: native.length,
    };
    void finished(hop, native.wire.shift(), reading);
  }
}

/**
 * Captures through one DevTools session until disposed; nothing is re-fetched, patched or
 * intercepted.
 *
 * A response is bounded while it arrives. A request body comes with its event up to the limit, and
 * is not asked for when its `content-length` is over it. Without that header the size is unknown
 * until the browser answers, and an upload over the limit is held here whole before it is refused.
 */
export async function captureNetwork(
  session: NetworkSession,
  listener: ExchangeListener,
  limits: ExchangeLimits,
): Promise<AsyncDisposable> {
  const capture = new Capture(session, listener, limits);
  const dispose = async () => {
    capture.stop();
    await session.detach();
  };
  try {
    session.listen(capture, (reason) => listener.lost(new Error(`observe: ${reason}`)));
    await session.enable({
      maxResourceBufferSize: limits.bufferBytes,
      // Room for the other requests of the page, so that they do not evict a claimed one.
      maxTotalBufferSize: limits.bufferBytes * (limits.slots + 4),
      maxPostDataSize: limits.maxBodyBytes,
    });
  } catch (error) {
    await dispose().catch((release: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      throw new AggregateError([error, release], `${message}; releasing the session failed too`, {
        cause: error,
      });
    });
    throw error;
  }
  return { [Symbol.asyncDispose]: dispose };
}
