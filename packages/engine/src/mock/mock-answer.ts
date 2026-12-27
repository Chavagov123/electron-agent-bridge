import {
  BridgeError,
  MOCK_BODY_CHARS,
  type MockAddParams,
  type MockFailure,
} from '@electron-agent-bridge/core';

/** One response header as CDP `Fetch` takes it. */
export interface Header {
  readonly name: string;
  readonly value: string;
}

/** What a rule sends: a response (body base64-encoded) or a network error. */
export type Answer =
  | {
      readonly kind: 'respond';
      readonly status: number;
      readonly headers: readonly Header[];
      readonly body: string;
    }
  | { readonly kind: 'fail'; readonly reason: MockFailure };

/** The answer a rule sends, built once: headers with a content type, the body base64-encoded. */
export function answerOf(params: MockAddParams): Answer {
  if (params.respond === undefined) return { kind: 'fail', reason: params.fail ?? 'failed' };
  const { status, headers = {}, contentType, body, json } = params.respond;
  const text = json === undefined ? (body ?? '') : JSON.stringify(json);
  if (text.length > MOCK_BODY_CHARS) {
    throw new BridgeError('BUDGET_EXCEEDED', `a mock body is at most ${MOCK_BODY_CHARS} characters`);
  }
  const list: Header[] = Object.entries(headers).map(([name, value]) => ({ name, value }));
  if (headerValue(list, 'content-type') === undefined) {
    const type = contentType ?? (json === undefined ? 'text/plain' : 'application/json');
    list.push({ name: 'Content-Type', value: /charset=/i.test(type) ? type : `${type}; charset=utf-8` });
  }
  return { kind: 'respond', status: status ?? 200, headers: list, body: base64(text) };
}

/** The page's origin may read the fake answer (unless the rule set its own CORS headers). */
export function withCors(headers: readonly Header[], origin: string | undefined): Header[] {
  if (origin === undefined || headerValue(headers, 'access-control-allow-origin') !== undefined)
    return [...headers];
  const exposed = headers.map((header) => header.name).join(', ');
  return [
    ...headers,
    { name: 'Access-Control-Allow-Origin', value: origin },
    { name: 'Access-Control-Allow-Credentials', value: 'true' },
    ...(exposed === '' ? [] : [{ name: 'Access-Control-Expose-Headers', value: exposed }]),
    { name: 'Vary', value: 'Origin' },
  ];
}

/** The answer to the preflight of a request a rule will answer: allowed for the page's origin. */
export function preflightHeaders(
  origin: string | undefined,
  method: string,
  requested: string | undefined,
): Header[] {
  return [
    { name: 'Access-Control-Allow-Origin', value: origin ?? '*' },
    { name: 'Access-Control-Allow-Credentials', value: 'true' },
    { name: 'Access-Control-Allow-Methods', value: method },
    ...(requested === undefined ? [] : [{ name: 'Access-Control-Allow-Headers', value: requested }]),
    { name: 'Vary', value: 'Origin' },
  ];
}

export function headerValue(headers: readonly Header[], name: string): string | undefined {
  return headers.find((header) => header.name.toLowerCase() === name)?.value;
}

/** A request header by lower-case name (CDP keeps the page's casing). */
export function headerOf(headers: Record<string, unknown> | undefined, name: string): string | undefined {
  if (headers === undefined) return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name && typeof value === 'string') return value;
  }
  return undefined;
}

/** `connectionRefused` → `ConnectionRefused` (CDP `Network.ErrorReason`). */
export function capitalised(reason: MockFailure): string {
  return `${reason.charAt(0).toUpperCase()}${reason.slice(1)}`;
}

export function byteLength(base64Text: string): number {
  const padding = base64Text.endsWith('==') ? 2 : base64Text.endsWith('=') ? 1 : 0;
  return (base64Text.length / 4) * 3 - padding;
}

/** UTF-8 then base64, without Node's Buffer (the engine runs wherever the runtime does). */
function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const CHUNK = 0x8000;
  for (let index = 0; index < bytes.length; index += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(index, index + CHUNK));
  }
  return btoa(binary);
}

/**
 * Request types a rule may answer with a response: data and assets, which run no code. Documents,
 * scripts, workers and anything else continue to the network (they can still be failed): a fake one
 * would run code in the app, which only `eval` allows. Lower case, as compared.
 */
export const ANSWERABLE_TYPES: ReadonlySet<string> = new Set([
  'xhr',
  'fetch',
  'image',
  'media',
  'font',
  'stylesheet',
  'texttrack',
  'eventsource',
  'ping',
  'cspviolationreport',
]);

export function answerable(resourceType: string): boolean {
  return ANSWERABLE_TYPES.has(resourceType.toLowerCase());
}
