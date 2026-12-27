import type { FlowStep } from './flow-schema.js';

type MockRule = Extract<FlowStep, { mock: unknown }>['mock'];

const js = (value: unknown): string => JSON.stringify(value);

/**
 * A mock step as a Playwright route: on the app's context (every window) or on the step's page. The
 * bridge's glob (`*` across slashes too) becomes a regular expression; the rest maps one to one.
 */
export function mockLines(rule: MockRule, scope: string): string[] {
  const checks = [
    ...(rule.method === undefined ? [] : [`route.request().method() !== ${js(rule.method.toUpperCase())}`]),
    ...(rule.resourceType === undefined
      ? []
      : [`route.request().resourceType() !== ${js(rule.resourceType.toLowerCase())}`]),
  ];
  const lines = [
    ...(checks.length === 0 ? [] : [`if (${checks.join(' || ')}) return route.fallback();`]),
    ...(rule.delayMs === undefined
      ? []
      : [`await new Promise((resolve) => setTimeout(resolve, ${rule.delayMs}));`]),
    answerLine(rule),
  ];
  const options = rule.times === undefined ? '' : `, { times: ${rule.times} }`;
  return [
    `await ${scope}.route(${globRegExp(rule.url)}, async (route) => { ${lines.join(' ')} }${options});`,
  ];
}

function answerLine(rule: MockRule): string {
  if (rule.respond === undefined) return `await route.abort(${js((rule.fail ?? 'failed').toLowerCase())});`;
  const { status, headers, contentType, body, json: value } = rule.respond;
  const fields = [
    `status: ${status ?? 200}`,
    ...(headers === undefined ? [] : [`headers: ${js(headers)}`]),
    `contentType: ${js(contentType ?? (value === undefined ? 'text/plain' : 'application/json'))}`,
    `body: ${value === undefined ? js(body ?? '') : `JSON.stringify(${js(value)})`}`,
  ];
  return `await route.fulfill({ ${fields.join(', ')} });`;
}

/** The bridge's URL glob as a RegExp literal (whole URL; `*` any run, `?` one character). */
function globRegExp(glob: string): string {
  const source = glob
    .replace(/[.+^${}()|[\]\\/]/g, '\\$&')
    .replace(/\*+/g, '.*')
    .replace(/\?/g, '.');
  return `/^${source}$/`;
}
