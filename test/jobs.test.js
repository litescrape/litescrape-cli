import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answer, api, keyed, lastCall, problem, run } from './helpers.js';

const ID = (number) => String(number).padStart(32, '0');
const job = (number, state, more) => ({ job_id: ID(number), state, status_code: null, response: null, ...more });
const soon = { 'Retry-After': '0.01' };
const SUBMIT = '/api/google/search/async';

test('--async submits once, and prints the job ID', async () => {
  api.answers[SUBMIT] = [[0], [503, { error_code: 'queue_busy' }, soon], [202, job(1, 'queued')]];
  const { code, stdout, stderr } = await run(
    ['search', 'x', '--async', '--webhook', 'https://example.com/hook'],
    keyed,
  );
  assert.equal(code, 0, stderr);
  assert.equal(stdout, `${ID(1)}\n`);
  assert.match(stderr, new RegExp(`litescrape jobs wait ${ID(1)}`));
  assert.deepEqual(lastCall().body, { q: 'x', format: 'markdown', webhook_url: 'https://example.com/hook' });
  const keys = api.calls.map((call) => call.idempotency);
  assert.equal(keys.length, 3);
  assert.equal(new Set(keys).size, 1);
  assert.match(keys[0], /^.{16,128}$/);
});

test('an unknown outcome gives the key to try again with', async () => {
  api.answers[SUBMIT] = [[503, { error_code: 'service_unavailable' }, soon]];
  const error = await problem(['call', 'google/search', '--param', 'q=a b', '--async']);
  assert.equal(error.exit, 1);
  assert.equal(error.idempotency_key, lastCall().idempotency);
  assert.match(error.message, /not known whether/);
  assert.match(
    error.next_command,
    new RegExp(
      `^litescrape call google/search --param ['"]q=a b['"] --async --json --idempotency-key ${error.idempotency_key}$`,
    ),
  );

  api.answers[SUBMIT] = [[0], [402, { error_code: 'insufficient_credits' }]];
  const later = await problem(['search', 'x', '--async']);
  assert.equal(later.exit, 4);
  assert.equal(later.idempotency_key, lastCall().idempotency);

  api.answers[SUBMIT] = [[202, job(1, 'queued')]];
  await answer(['search', 'x', '--async', '--idempotency-key', 'my-own-key-000001']);
  assert.equal(lastCall().idempotency, 'my-own-key-000001');
  assert.equal((await problem(['search', 'x', '--async', '--idempotency-key', 'short'])).exit, 2);
});

test('--async needs a key and cannot be free, and a webhook without a plan is explained', async () => {
  const error = await problem(['search', 'x', '--async'], {});
  assert.equal(error.exit, 3);
  assert.equal(error.next_command, 'litescrape login');
  assert.match(error.message, /2,500 free credits/);
  assert.equal((await problem(['search', 'x', '--async', '--free'])).exit, 2);
  assert.deepEqual(api.calls, []);
  api.answers[SUBMIT] = [[403, { error: 'Webhooks are included with monthly plans.', error_code: 'plan_required' }]];
  const plan = await problem(['search', 'x', '--async', '--webhook', 'https://example.com']);
  assert.equal(plan.exit, 4);
  assert.match(plan.message, /monthly plan.*Polling works without one/s);
  assert.equal(api.calls.length, 1);
});

test('jobs get shows every state, in bulk', async () => {
  api.answers['/api/batch/jobs/status'] = [
    [200, { jobs: [job(1, 'succeeded', { status_code: 200 }), job(2, 'failed', { status_code: 503 })] }],
  ];
  const { code, stdout } = await run(['jobs', 'get', ID(1), ID(2), ID(1)], keyed);
  assert.equal(code, 0);
  assert.equal(stdout, `${ID(1)}  succeeded\n${ID(2)}  failed  (status 503)\n`);
  assert.deepEqual(lastCall().body, { job_ids: [ID(1), ID(2)] });
  api.answers['/api/batch/jobs/status'] = [
    [200, { jobs: [{ job_id: ID(3), error_code: 'job_not_found', status_code: 404 }] }],
  ];
  const unknown = await run(['jobs', 'get', ID(3)], keyed);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stdout, /job not found/);
});

test('jobs are read in pages of the size the API allows', async () => {
  const ids = Array.from({ length: 501 }, (_, number) => ID(number));
  api.answers['/api/batch/jobs/status'] = [[200, { jobs: [] }]];
  api.answers['/api/batch/jobs/results'] = [[200, { jobs: [] }]];
  const sizes = () => api.calls.map((call) => call.body.job_ids.length);
  await answer(['jobs', 'get', ...ids]);
  assert.deepEqual(sizes(), [500, 1]);
  api.calls = [];
  await answer(['jobs', 'results', ...ids.slice(0, 101)]);
  assert.deepEqual(sizes(), [100, 1]);
});

test('jobs wait polls what is unfinished through an outage, and exits with 1 if one failed', async () => {
  api.answers['/api/batch/jobs/status'] = [
    [200, { jobs: [job(1, 'succeeded'), job(2, 'running')] }, soon],
    [503, { error_code: 'service_unavailable' }, soon],
    [200, { jobs: [{ job_id: ID(2), error_code: 'service_unavailable', status_code: 503, retryable: true }] }, soon],
    [200, { jobs: [job(2, 'failed', { status_code: 404 })] }, soon],
  ];
  const { code, stdout } = await run(['jobs', 'wait', ID(1), ID(2)], keyed);
  assert.equal(code, 1);
  assert.equal(stdout, `${ID(1)}  succeeded\n${ID(2)}  failed  (status 404)\n`);
  assert.deepEqual(
    api.calls.map((call) => call.body.job_ids.length),
    [2, 1, 1, 1],
  );
});

test('a wait that runs out says that the job goes on', async () => {
  api.answers['/api/batch/jobs/status'] = [[200, { jobs: [job(1, 'running')] }, { 'Retry-After': '15' }]];
  const error = await problem(['jobs', 'wait', ID(1), '--timeout', '1s']);
  assert.equal(error.code, 'wait_timeout');
  assert.match(error.message, /does not cancel/);
  assert.equal(error.next_command, `litescrape jobs wait ${ID(1)}`);
  assert.equal((await problem(['jobs', 'wait', ID(1), '--timeout', '5'])).exit, 2);
});

// Windows cannot send Ctrl+C to one program.
test('Ctrl+C says that the job goes on', { skip: process.platform === 'win32' }, async () => {
  api.answers['/api/batch/jobs/status'] = [[200, { jobs: [job(1, 'running')] }, { 'Retry-After': '15' }]];
  const { code, stderr } = await run(['jobs', 'wait', ID(1)], { ...keyed, signal: 'SIGINT' });
  assert.equal(code, 1);
  assert.match(stderr, new RegExp(`does not cancel[^]*litescrape jobs wait ${ID(1)}`));
});

test('jobs results prints one result as it is, and a failed job as an error', async () => {
  const results = '/api/batch/jobs/results';
  api.answers[results] = [[200, { jobs: [job(1, 'succeeded', { response: { markdown: '# Hi' } })] }]];
  assert.equal((await run(['jobs', 'results', ID(1)], keyed)).stdout, '# Hi\n');

  api.answers[results] = [
    [
      200,
      { jobs: [job(1, 'failed', { status_code: 404, response: { error: 'Not found.', error_code: 'not_found' } })] },
    ],
  ];
  const failed = await run(['jobs', 'results', ID(1)], keyed);
  assert.equal(failed.code, 1);
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /The job failed: Not found\./);
  const inJson = await run(['jobs', 'results', ID(1), '--json'], keyed);
  assert.equal(inJson.code, 1);
  assert.equal(JSON.parse(inJson.stdout).jobs[0].state, 'failed');

  api.answers[results] = [[200, { jobs: [job(1, 'queued')] }]];
  assert.match((await run(['jobs', 'results', ID(1)], keyed)).stderr, /still queued[^]*jobs wait/);
});

test('a result too large for a page is read by itself', async () => {
  const large = { result_error: { error_code: 'result_page_too_large', status_code: 413 } };
  api.answers['/api/batch/jobs/results'] = [
    [200, { jobs: [job(1, 'succeeded', { response: { a: 1 } }), job(2, 'succeeded', large)] }],
  ];
  api.answers[`/api/batch/jobs/${ID(2)}`] = [[200, job(2, 'succeeded', { response: { b: 2 } })]];
  const { jobs } = await answer(['jobs', 'results', ID(1), ID(2)]);
  assert.deepEqual(
    jobs.map((one) => one.response),
    [{ a: 1 }, { b: 2 }],
  );
});
