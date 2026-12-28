import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { answer, api, inProject, keyed, lastCall, problem, run } from './helpers.js';

const ID = '00000000000000000000000000000001';
const CHECK = '00000000000000000000000000000002';
const NEXT = '00000000000000000000000000000003';
const ONE = `/api/monitors/${ID}`;
const monitor = {
  id: ID,
  name: null,
  status: 'active',
  pause_reason: null,
  endpoint: '/web/scrape',
  parameters: { url: 'https://example.com' },
  interval_minutes: 1440,
};
const check = {
  id: CHECK,
  state: 'succeeded',
  changed: true,
  baseline: false,
  billed: true,
  error_code: null,
  scheduled_at: 'x',
  completed_at: '2026-01-02',
};
const text = { type: 'text', added: ['b'], removed: ['a'], unified: '@@ -1 +1 @@\n-a\n+b', truncated: false };

test('create sends a page, or an endpoint with its parameters', async () => {
  api.answers['/api/monitors'] = [[201, monitor]];
  const { code, out, stdout } = await run(['monitors', 'create', 'example.com', '--every', '1d', '--yes'], keyed);
  assert.equal(code, 0, out);
  assert.match(stdout, new RegExp(`Created ${ID}  active  every 1d  https://example\\.com[^]*monitors changes ${ID}`));
  assert.deepEqual(lastCall().body, { url: 'https://example.com', interval_minutes: 1440 });
  assert.match(lastCall().idempotency, /^.{16,128}$/);

  writeFileSync(inProject('compare.json'), '{"fields":["organic_results[*].link"]}');
  const options = ['--endpoint', 'google/search', '--param', 'q=x', '--name', 'Mine', '--notify-on', 'change,error'];
  const json = ['--compare', '@compare.json', '--condition', '{"path":"a","operator":"less_than","value":5}'];
  await answer([
    'monitors',
    'create',
    ...options,
    ...json,
    '--webhook',
    'https://example.com/h',
    '--every',
    '6h',
    '--yes',
    '--idempotency-key',
    'monitor-key-00001',
  ]);
  assert.deepEqual(lastCall().body, {
    endpoint: '/google/search',
    parameters: { q: 'x' },
    name: 'Mine',
    interval_minutes: 360,
    compare: { fields: ['organic_results[*].link'] },
    condition: { path: 'a', operator: 'less_than', value: 5 },
    notify_on: ['change', 'error'],
    webhook_url: 'https://example.com/h',
  });
  assert.equal(lastCall().idempotency, 'monitor-key-00001');
});

test('a retried create keeps its key', async () => {
  api.answers['/api/monitors'] = [[0], [503, {}, { 'Retry-After': '0.01' }], [201, monitor]];
  await answer(['monitors', 'create', 'example.com', '--every', '1d', '--yes']);
  assert.equal(new Set(api.calls.map((call) => call.idempotency)).size, 1);
  assert.equal(api.calls.length, 3);
});

test('what costs credits or deletes needs a yes, and --dry-run sends nothing', async () => {
  const actions = [
    ['create', 'example.com', '--every', '15m'],
    ['resume', ID],
    ['check', ID],
    ['delete', ID],
  ];
  for (const args of actions) {
    const error = await problem(['monitors', ...args]);
    assert.equal(error.exit, 2);
    assert.equal(error.code, 'confirmation_needed');
    assert.match(error.next_command, / --yes$/);
    if (args[0] === 'create')
      assert.match(error.message, /2,880 times in 30 days[^]*Every successful check uses credits/);
  }
  for (const args of [...actions, ['pause', ID], ['update', ID, '--every', '1h']]) {
    const plan = await answer(['monitors', ...args, '--dry-run'], {});
    assert.equal(plan.dry_run, true);
    assert.match(plan.path, /^\/api\/monitors/);
  }
  assert.deepEqual(api.calls, []);
});

test('update, pause, resume, check and delete send what the API expects', async () => {
  api.answers[ONE] = [[200, monitor]];
  api.answers[`${ONE}/check`] = [[202, { ...check, state: 'running', changed: null }]];
  const sent = async (...args) => {
    await answer(['monitors', ...args]);
    const { method, path, body } = lastCall();
    return [method, path, body];
  };
  assert.deepEqual(await sent('update', ID, '--no-webhook', '--name', '', '--compare', 'null'), [
    'PATCH',
    ONE,
    { name: null, compare: null, webhook_url: null },
  ]);
  assert.deepEqual(await sent('pause', ID), ['PATCH', ONE, { status: 'paused' }]);
  assert.deepEqual(await sent('resume', ID, '--yes'), ['PATCH', ONE, { status: 'active' }]);
  assert.deepEqual(await sent('check', ID, '--yes'), ['POST', `${ONE}/check`, undefined]);
  api.answers[ONE] = [[204, '']];
  assert.deepEqual(await sent('delete', ID, '--yes'), ['DELETE', ONE, undefined]);
});

test('a check whose outcome is unknown is not started twice', async () => {
  api.answers[`${ONE}/check`] = [[0]];
  assert.equal((await problem(['monitors', 'check', ID, '--yes'])).code, 'unreachable');
  assert.equal(api.calls.length, 1);
});

test('mistakes are found before any request', async () => {
  const bad = [
    ['create', 'example.com'],
    ['create', '--every', '1d'],
    ['create', 'example.com', '--every', '14m'],
    ['create', 'example.com', '--every', '31d'],
    ['create', 'example.com', '--every', '1d', '--param', 'q=x'],
    ['create', 'example.com', '--every', '1d', '--follow'],
    ['create', 'example.com', '--every', '1d', '--notify-on', 'all'],
    ['update', ID],
    ['update', ID, '--webhook', 'https://example.com', '--no-webhook'],
    ['get', 'nonsense'],
    ['get'],
    ['nonsense'],
  ];
  for (const args of bad) assert.equal((await problem(['monitors', ...args])).exit, 2, args.join(' '));
  assert.deepEqual(api.calls, []);
});

test('lists are paged, and changes shows only checks that found one', async () => {
  api.answers['/api/monitors'] = [[200, { monitors: [monitor], next_cursor: 'abc' }]];
  const { stdout, stderr } = await run(['monitors', 'list', '--limit', '1'], keyed);
  assert.match(stdout, new RegExp(`^${ID}  active  every 1d`));
  assert.match(stderr, /--cursor abc/);
  assert.equal(lastCall().path, '/api/monitors?limit=1');
  api.answers[`${ONE}/checks`] = [[200, { checks: [check], next_cursor: null }]];
  await answer(['monitors', 'checks', ID, '--cursor', 'abc']);
  assert.equal(lastCall().path, `${ONE}/checks?cursor=abc`);
  assert.match((await run(['monitors', 'changes', ID], keyed)).stdout, /changed  billed/);
  assert.equal(lastCall().path, `${ONE}/checks?changed=true`);
});

test('changes shows the difference one check found', async () => {
  const place = `${ONE}/checks/${CHECK}`;
  api.answers[place] = [[200, { ...check, diff: text }]];
  assert.match((await run(['monitors', 'changes', ID, CHECK], keyed)).stdout, /-a\n\+b\n$/);
  const changes = [
    { path: 'price', before: 13, after: 11 },
    { path: 'link', after: 'new' },
  ];
  api.answers[place] = [[200, { ...check, diff: { type: 'json', changes, truncated: true } }]];
  assert.match(
    (await run(['monitors', 'changes', ID, CHECK], keyed)).stdout,
    /price: 13 -> 11\nlink: \(nothing\) -> "new"\n\(more/,
  );
});

test('changes --follow prints each new change once, and goes on after an outage', async () => {
  const soon = { 'Retry-After': '0.05' };
  const page = (...ids) => [200, { checks: ids.map((id) => ({ ...check, id })) }, soon];
  api.answers[`${ONE}/checks`] = [page(CHECK), [503, {}, soon], page(NEXT, CHECK)];
  api.answers[`${ONE}/checks/${NEXT}`] = [[200, { ...check, id: NEXT, diff: text }]];
  const { stdout } = await run(['monitors', 'changes', ID, '--follow', '--json'], { ...keyed, timeout: 3000 });
  assert.deepEqual(
    stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).id),
    [NEXT],
  );
  api.answers[`${ONE}/checks`] = [[404, { error: 'monitor_not_found', error_code: 'monitor_not_found' }]];
  assert.equal((await problem(['monitors', 'changes', ID, '--follow'])).message, 'monitor not found');
});
