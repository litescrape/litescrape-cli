import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { api, KEY, run, signIn } from './helpers.js';

test('a saved key is never sent to another API', async () => {
  await signIn();
  const elsewhere = { env: { LITESCRAPE_API_URL: api.url.replace('127.0.0.1', 'localhost') } };
  api.calls = [];
  for (const command of ['status', 'env']) {
    assert.match((await run([command], elsewhere)).out, /needs an API key/);
  }
  assert.deepEqual(api.calls, []);
});

test('status shows the account and its calls', async () => {
  await signIn();
  assert.match((await run(['status'])).out, /saved key\. Signed in as a@example\.com\. 2,500 calls remaining/);
  assert.equal(api.calls.at(-1).authorization, `Bearer ${KEY}`);
  api.answers['/api/keys/status'] = [[200, { remaining_calls: 0, unlimited_credits: true }]];
  assert.match((await run(['status'])).out, /Unlimited calls remaining/);
});

test('logout forgets the key, and commands that need one say what to run', async () => {
  await signIn();
  assert.equal((await run(['logout'])).code, 0);
  assert.match((await run(['logout'])).out, /Not signed in/);
  for (const command of ['status', 'env']) {
    const { code, out } = await run([command]);
    assert.equal(code, 3);
    assert.match(out, /2,500 free credits[^]*Next: litescrape login/);
  }
});

test('the next command fits how this one was run', async () => {
  assert.match((await run(['status'], { env: { npm_command: 'exec' } })).out, /Next: npx litescrape login/);
});

test('help and version work, and a mistake says where the help is', async () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal((await run(['--version'])).out, `${version}\n`);
  for (const args of [[], ['--help']]) {
    const { code, out } = await run(args);
    assert.equal(code, 0);
    assert.match(out, /^Usage: litescrape <command>/);
  }
  for (const args of [['nonsense'], ['toString'], ['login', '--nope'], ['status', 'extra'], ['env', 'a', 'b']]) {
    const { code, out } = await run(args);
    assert.equal(code, 2, args.join(' '));
    assert.match(out, /Next: litescrape .*--help/);
  }
});
