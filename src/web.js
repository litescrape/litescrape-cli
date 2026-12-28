import { fetchText, markdownOf, refused, succeeded } from './api.js';
import { mistake } from './failure.js';
import { endpoint, parameters } from './input.js';
import { submitJob } from './jobs.js';
import { busy, result } from './output.js';
import { ask, hasKey, refusedKey } from './store.js';
import { markdown } from './style.js';

const FREE = {
  search: (process.env.LITESCRAPE_SEARCH_URL || 'https://search.litescrape.com') + '/?q=',
  scrape: (process.env.LITESCRAPE_SCRAPE_URL || 'https://scrape.litescrape.com') + '/?url=',
};
const BUSY = { search: 'Searching the web', scrape: 'Reading the page' };
// The API allows a call 100 seconds, and may take a little longer to answer.
const TIMEOUT = 130;

const FREE_CODES = { 400: 'invalid_request', 403: 'free_calls_refused', 422: 'nothing_found', 429: 'free_limit' };

/** The free hosts answer in Markdown, also when something is wrong. */
async function free(kind, target) {
  const { status, text, headers, retryAfter, requestId } = await busy(
    BUSY[kind],
    fetchText(FREE[kind] + encodeURIComponent(target), { timeout: 60 }),
  );
  if (status === 0) throw refused({ status, body: JSON.parse(text) });
  if (status !== 200) {
    const error =
      text
        .replace(/^# Error\s*/, '')
        .replace(/\n+---\n[^]*$/, '')
        .trim() || undefined;
    const failure = refused({ status, body: { error, error_code: FREE_CODES[status] }, retryAfter, requestId });
    if (status === 429 || status === 403) failure.details.next_command = 'litescrape login';
    throw failure;
  }
  const count = (name) => (headers.has(name) ? Number(headers.get(name)) : null);
  const [limit, remaining] = [count('x-litescrape-free-limit'), count('x-litescrape-free-remaining')];
  result(
    { source: 'free', [kind === 'search' ? 'query' : 'url']: target, markdown: text, free_calls: { limit, remaining } },
    text,
    markdown,
  );
}

async function paid(path, body, values, doing = `Getting ${path.slice(1)}`) {
  if (values.webhook && !values.async) throw mistake('--webhook needs --async.');
  if (values['idempotency-key'] && !values.async) throw mistake('--idempotency-key needs --async.');
  if (values.async) return submitJob(path, body, values);
  const answer = await busy(doing, ask(`/api${path}`, { body, timeout: TIMEOUT }));
  if (succeeded(answer)) return answer.body;
  const failure = refusedKey(answer);
  if (answer.status === 0) failure.message += '\nThe call may still have run and used credits.';
  throw failure;
}

async function read(kind, target, path, body, values) {
  if (values.free && values.async) throw mistake('--async needs a key and credits, so it cannot be used with --free.');
  if (values.free || (!values.async && !values.webhook && !hasKey())) return free(kind, target);
  const answer = await paid(path, body, values, BUSY[kind]);
  if (answer) result(answer, markdownOf(answer), markdown);
}

export async function search(words, values) {
  const q = words.join(' ').trim();
  if (!q) throw mistake('Say what to search for.');
  // With --json a person or program wants the fields, not Markdown inside JSON.
  await read('search', q, '/google/search', values.json ? { q } : { q, format: 'markdown' }, values);
}

export async function scrape([address], values) {
  if (!address) throw mistake('Name the page to scrape.');
  const url = address.includes('://') ? address : `https://${address}`;
  await read('scrape', url, '/web/scrape', { url, respond_with: 'content', remove_overlay: true }, values);
}

export async function call([name], values) {
  if (!name) throw mistake('Name an endpoint, such as google/search.');
  const answer = await paid(endpoint(name), parameters(values), values);
  if (answer) result(answer);
}
