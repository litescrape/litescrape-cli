import { Failure } from './failure.js';

export const API_URL = (process.env.LITESCRAPE_API_URL || 'https://api.litescrape.com').replace(/\/+$/, '');

const seconds = (header) => {
  const wait = /^[\d.]+$/.test(header ?? '') ? Number(header) : (Date.parse(header) - Date.now()) / 1000;
  return wait >= 0 ? wait : undefined;
};

/** One request. A network problem comes back as status 0, so that a caller can choose to try again. */
export async function fetchText(url, { timeout = 30, ...options } = {}) {
  try {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeout * 1000), ...options });
    const { status, headers } = response;
    return {
      status,
      text: await response.text(),
      headers,
      retryAfter: seconds(headers.get('retry-after')),
      requestId: headers.get('x-request-id') ?? undefined,
    };
  } catch (error) {
    const reason = error.cause?.code || error.message;
    return {
      status: 0,
      text: JSON.stringify({ error: `Could not reach ${new URL(url).origin}: ${reason}`, error_code: 'unreachable' }),
    };
  }
}

export async function request(path, { method, body, key, headers = {}, timeout } = {}) {
  const answer = await fetchText(API_URL + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    timeout,
    headers: {
      Accept: 'application/json',
      ...(body && { 'Content-Type': 'application/json' }),
      ...(key && { Authorization: `Bearer ${key}` }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
  let parsed;
  try {
    parsed = JSON.parse(answer.text);
  } catch {
    parsed = {};
  }
  return { ...answer, body: parsed ?? {} };
}

export const succeeded = ({ status }) => status >= 200 && status < 300;
/** A problem that may be gone next time: the network, a limit on calls, or the API itself. */
export const passing = ({ status }) => status === 0 || status === 429 || status >= 500;

const EXITS = { 400: 2, 413: 2, 401: 3, 402: 4, 429: 4 };
const CODES = { revoked_key: 3, plan_required: 4, monitor_limit: 4 };
const ADVICE = {
  insufficient_credits: 'Add credits at https://litescrape.com/pricing.',
  plan_required:
    'Webhooks need a monthly plan (https://litescrape.com/pricing). Polling works without one: leave out --webhook and use "litescrape jobs wait" or "litescrape monitors changes ID --follow".',
};

/** What the API said, as an error for people and for --json. */
export function refused(answer, extra = {}) {
  const { status, body, retryAfter, requestId } = answer;
  const code = body.error_code ?? `http_${status}`;
  // Some answers only repeat their code.
  const said = body.error && body.error !== code ? body.error : body.error_code?.replaceAll('_', ' ');
  const fields = Array.isArray(body.details)
    ? body.details.map(({ field, message }) => `- ${field ? `${field}: ` : ''}${message}`)
    : [];
  const message = [said ?? `Litescrape answered with status ${status}.`, ...fields, ADVICE[code]]
    .filter(Boolean)
    .join('\n');
  const exit = CODES[code] ?? EXITS[status] ?? 1;
  return new Failure(message, {
    exit,
    code,
    retryable: body.retryable ?? passing(answer),
    retry_after: retryAfter,
    request_id: requestId ?? body.request_id,
    next_command: exit === 3 ? 'litescrape login' : undefined,
    ...extra,
  });
}

/** The Markdown in an answer, if it was asked for as Markdown. */
export const markdownOf = (body) =>
  [body?.content, body?.markdown, body?.text].find((value) => typeof value === 'string' && value.trim());
