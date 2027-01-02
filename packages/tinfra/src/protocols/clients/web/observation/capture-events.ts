/** The part of the DevTools `Network` domain that passive capture reads. */
export interface NetworkResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly fromDiskCache?: boolean;
  readonly fromServiceWorker?: boolean;
  readonly fromPrefetchCache?: boolean;
}

interface Of {
  readonly requestId: string;
}

export interface NetworkHandlers {
  readonly requestWillBeSent: (
    event: Of & {
      readonly request: {
        readonly url: string;
        readonly method: string;
        readonly headers: Readonly<Record<string, string>>;
        readonly hasPostData?: boolean;
        /** The exact bytes, base64, when the body is within `maxPostDataSize`. */
        readonly postDataEntries?: readonly { readonly bytes?: string }[];
      };
      readonly redirectResponse?: NetworkResponse;
      readonly redirectHasExtraInfo?: boolean;
    },
  ) => void;
  /** The headers as they went on the wire. */
  readonly requestWillBeSentExtraInfo: (
    event: Of & { readonly headers: Readonly<Record<string, string>> },
  ) => void;
  readonly requestServedFromCache: (event: Of) => void;
  readonly responseReceived: (
    event: Of & { readonly response: NetworkResponse; readonly hasExtraInfo?: boolean },
  ) => void;
  readonly responseReceivedExtraInfo: (event: Of & { readonly statusCode: number }) => void;
  readonly dataReceived: (event: Of & { readonly dataLength: number }) => void;
  readonly loadingFinished: (event: Of) => void;
  readonly loadingFailed: (
    event: Of & {
      readonly errorText: string;
      readonly canceled?: boolean;
      readonly blockedReason?: string;
    },
  ) => void;
}

/** One DevTools session of one page, owned by one observation. */
export interface NetworkSession {
  /** Subscribes before `enable`, including to the loss of the page. */
  listen(handlers: NetworkHandlers, lost: (reason: string) => void): void;
  enable(buffers: {
    readonly maxResourceBufferSize: number;
    readonly maxTotalBufferSize: number;
    readonly maxPostDataSize: number;
  }): Promise<unknown>;
  responseBody(requestId: string): Promise<{ body: string; base64Encoded: boolean }>;
  requestBody(requestId: string): Promise<{ postData: string; base64Encoded?: boolean }>;
  /** Unsubscribes and detaches. */
  detach(): Promise<void>;
}
