import { describe, expect, it } from 'vitest';
import { captureNetwork } from '../../../../../src/protocols/clients/web/observation/capture';
import type { NetworkHandlers } from '../../../../../src/protocols/clients/web/observation/capture-events';

const maxBodyBytes = 8;
const unset = () => undefined;

interface Found {
  readonly body?: Uint8Array | undefined;
  readonly failed?: string;
}

interface Sent {
  readonly declared?: number;
  readonly entries?: readonly { readonly bytes?: string }[];
}

/** One POST through a fake session: what the capture gave, and how often it asked for the body. */
async function upload({ declared, entries }: Sent) {
  let handlers: NetworkHandlers | undefined;
  let asked = 0;
  let end: (found: Found) => void = unset;
  let lose: (error: Error) => void = unset;
  const done = new Promise<Found>((resolve, reject) => {
    end = resolve;
    lose = reject;
  });
  await captureNetwork(
    {
      listen: (given) => void (handlers = given),
      enable: () => Promise.resolve(),
      detach: () => Promise.resolve(),
      responseBody: () => Promise.reject(new Error('no response body was wanted')),
      requestBody: () => {
        asked += 1;
        return Promise.resolve({ postData: 'asked' });
      },
    },
    {
      started: () => ({
        request: true,
        response: false,
        complete: (exchange) => end({ body: exchange.requestBody }),
        fail: (error) => end({ failed: error.message }),
      }),
      lost: (error) => lose(error),
    },
    { maxBodyBytes, slots: 1, maxPendingEvents: 8, bufferBytes: 64 },
  );
  const requestId = '1';
  const length: Record<string, string> =
    declared === undefined ? {} : { 'Content-Length': String(declared) };
  handlers?.requestWillBeSentExtraInfo({ requestId, headers: length });
  handlers?.requestWillBeSent({
    requestId,
    request: {
      url: 'http://fixture.test/',
      method: 'POST',
      headers: {},
      hasPostData: true,
      ...(entries ? { postDataEntries: entries } : {}),
    },
  });
  handlers?.responseReceived({ requestId, response: { status: 200, headers: {} } });
  handlers?.loadingFinished({ requestId });
  return { ...(await done), asked };
}

describe('a captured request body', () => {
  it('is not asked for when its declared length is over the limit', async () => {
    const found = await upload({ declared: maxBodyBytes + 1 });
    expect(found.failed).toContain(`within ${maxBodyBytes} bytes`);
    expect(found.asked).toBe(0);
  });

  it('is taken from the event when the browser sent it whole', async () => {
    const bytes = Buffer.from([255, 0, 65]);
    const found = await upload({ entries: [{ bytes: bytes.toString('base64') }] });
    expect(Buffer.from(found.body ?? [])).toEqual(bytes);
    expect(found.asked).toBe(0);
  });

  it('is asked for when the event left it out, or holds only part of it', async () => {
    for (const sent of [{ declared: 5 }, { entries: [{}] }])
      expect(await upload(sent)).toMatchObject({ asked: 1, body: Buffer.from('asked') });
  });
});
