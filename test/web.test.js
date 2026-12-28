import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { answer, api, inProject, KEY, keyed, lastCall, problem, read, run, signIn } from './helpers.js';

const FOOTER = '\n\n---\nExtracted from search.litescrape.com. Litescrape offers 500+ web APIs.\n';
const free = (status, text, headers) => [[status, text, { 'Content-Type': 'text/markdown', ...headers }]];
const noKey = {};

test('search and scrape work without a key, on the free hosts', async () => {
  api.answers['/free-search/'] = free(200, '# Results\n');
  const { code, stdout } = await run(['search', 'coffee', '&', 'tea']);
  assert.equal(code, 0);
  assert.equal(stdout, '# Results\n');
  assert.equal(lastCall().path, '/free-search/?q=coffee%20%26%20tea');
  assert.equal(lastCall().authorization, undefined);

  api.answers['/free-scrape/'] = free(200, 'Page', {
    'X-Litescrape-Free-Limit': '50',
    'X-Litescrape-Free-Remaining': '49',
  });
  assert.deepEqual(await answer(['scrape', 'example.com/?a=1&b=2'], noKey), {
    source: 'free',
    url: 'https://example.com/?a=1&b=2',
    markdown: 'Page',
    free_calls: { limit: 50, remaining: 49 },
  });
  assert.equal(lastCall().path, '/free-scrape/?url=https%3A%2F%2Fexample.com%2F%3Fa%3D1%26b%3D2');
});

test('a free limit is explained, and never becomes a paid call', async () => {
  api.answers['/free-search/'] = free(429, `# Error\n\nOne call at a time.${FOOTER}`, {
    'Retry-After': '5',
    'X-Request-Id': 'r1',
  });
  assert.deepEqual(await problem(['search', 'x', '--free']), {
    exit: 4,
    code: 'free_limit',
    message: 'One call at a time.',
    retryable: true,
    retry_after: 5,
    request_id: 'r1',
    next_command: 'litescrape login',
  });
  assert.deepEqual(
    api.calls.map((call) => call.path),
    ['/free-search/?q=x'],
  );
});

test('with a key, search and scrape use the paid API', async () => {
  api.answers['/api/google/search'] = [[200, { markdown: '# Paid', billed: true }]];
  assert.equal((await run(['search', 'coffee'], keyed)).stdout, '# Paid\n');
  assert.deepEqual(lastCall().body, { q: 'coffee', format: 'markdown' });
  assert.equal(lastCall().authorization, `Bearer ${KEY}`);
  await answer(['search', 'coffee']);
  assert.deepEqual(lastCall().body, { q: 'coffee' });

  api.answers['/api/web/scrape'] = [[200, { url: 'https://example.com', content: '# Page' }]];
  await signIn();
  assert.equal((await run(['scrape', 'https://example.com'])).stdout, '# Page\n');
  assert.deepEqual(lastCall().body, { url: 'https://example.com', respond_with: 'content', remove_overlay: true });
});

test('a paid error keeps what the API said, has its exit code, and never becomes a free call', async () => {
  const cases = [
    [400, { error: 'No.', error_code: 'invalid_request', details: [{ field: 'q', message: 'Too long' }] }, 2],
    [401, { error: 'A valid API key is required.', error_code: 'invalid_key' }, 3],
    [403, { error: 'The API key was revoked.', error_code: 'revoked_key' }, 3],
    [402, { error: 'No calls remaining.', error_code: 'insufficient_credits' }, 4],
    [429, { error: 'Too many calls.', error_code: 'concurrency_busy', retryable: true }, 4],
    [422, { error: 'No such host.', error_code: 'host_not_found', retryable: false }, 1],
    [503, { error: 'Try again.', error_code: 'service_unavailable' }, 1],
    [502, '<html>', 1],
  ];
  for (const [status, body, exit] of cases) {
    api.answers['/api/google/search'] = [[status, body]];
    api.calls = [];
    const error = await problem(['search', 'x']);
    assert.equal(error.exit, exit, `${status}`);
    assert.equal(error.code, body.error_code ?? 'http_502');
    assert.equal(error.retryable, body.retryable ?? status >= 500);
    assert.equal(api.calls.length, 1);
    if (status === 400) assert.equal(error.message, 'No.\n- q: Too long');
    if (exit === 3) assert.match(error.message, /comes from LITESCRAPE_API_KEY/);
  }
});

test('a paid call that lost its connection says that it may have been charged, and is not repeated', async () => {
  api.answers['/api/google/search'] = [[0]];
  const error = await problem(['search', 'x']);
  assert.equal(error.code, 'unreachable');
  assert.match(error.message, /may still have run and used credits/);
  assert.equal(api.calls.length, 1);
});

test('call sends every kind of parameter so that the API reads it right', async () => {
  api.answers['/api/google/search'] = [[200, { organic_results: [] }]];
  writeFileSync(inProject('all.json'), '\uFEFF{"num":10,"fast_mode":true,"viewport":{"width":5},"none":null}');
  const list = [
    '--param',
    'urls=["a","b"]',
    '--param',
    'q=2026',
    '--param',
    'filter=1',
    '--param',
    'tbs=a=b',
    '--param',
    'note=[x',
  ];
  await answer(['call', 'google/search', '--params', '@all.json', ...list]);
  assert.deepEqual(lastCall().body, {
    num: 10,
    fast_mode: true,
    viewport: { width: 5 },
    none: null,
    urls: ['a', 'b'],
    q: '2026',
    filter: '1',
    tbs: 'a=b',
    note: '[x',
  });
  for (const name of ['/google/search', 'api/google/search', '/api/google/search']) {
    await answer(['call', name]);
    assert.equal(lastCall().path, '/api/google/search');
  }
});

test('call refuses what is not a data endpoint, and bad parameters, before any request', async () => {
  const bad = [
    ['keys/rotate'],
    ['/api/account/keys'],
    ['google'],
    ['google/../keys/rotate'],
    ['google/search?q=x'],
    ['google/search/async'],
    ['C:/Program Files/Git/google/search'],
    ['google/search', '--param', 'q'],
    ['google/search', '--param', 'q=a', '--param', 'q=b'],
    ['google/search', '--params', '[1]'],
    ['google/search', '--params', '{'],
    ['google/search', '--params', '@missing.json'],
    ['google/search', '--webhook', 'https://example.com'],
  ];
  for (const args of bad) assert.equal((await problem(['call', ...args])).exit, 2, args.join(' '));
  assert.deepEqual(api.calls, []);
});

test('-o writes a new file, and checks that it can before a paid call', async () => {
  api.answers['/api/google/search'] = [[200, { markdown: 'Text' }]];
  const { code, stdout } = await run(['search', 'x', '-o', 'out.md'], keyed);
  assert.equal(code, 0);
  assert.equal(stdout, '');
  assert.equal(read('out.md'), 'Text\n');
  api.calls = [];
  assert.equal((await problem(['search', 'x', '-o', 'out.md'])).exit, 2);
  assert.equal((await problem(['search', 'x', '-o', 'missing/out.md'])).exit, 2);
  assert.deepEqual(api.calls, []);
  api.answers['/api/google/search'] = [[503, {}]];
  await problem(['search', 'x', '-o', 'later.md']);
  assert.ok(!existsSync(inProject('later.md')));
});

test('a key is never printed, even if an answer repeats it', async () => {
  api.answers['/api/google/search'] = [[200, { markdown: `Your key is ${KEY}` }]];
  assert.equal((await run(['search', 'x'], keyed)).stdout, 'Your key is [hidden]\n');
});
