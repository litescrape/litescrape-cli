import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { api, APPROVED, closedApi, folders, KEY, LOGIN, run, signIn, started } from './helpers.js';

test('login waits through a pending answer and an outage, then saves the key without printing it', async () => {
  const { code, out } = await signIn();
  assert.equal(code, 0, out);
  assert.match(out, /https:\/\/litescrape\.com\/cli\?code=BCDF-GHJK/);
  assert.match(out, /Signed in as a@example\.com/);
  assert.ok(!out.includes(KEY) && !out.includes('device-secret'));
  const file = join(folders.home, 'litescrape', 'credentials.json');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).api_key, KEY);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!existsSync(join(folders.home, 'litescrape', 'login.json')));
});

test('login starts nothing new when signed in, unless --new is given or the key was revoked', async () => {
  await signIn();
  assert.match((await signIn()).out, /Already signed in as a@example\.com/);
  assert.equal(started(), 1);
  assert.equal((await run(['login', '--no-browser', '--new'])).code, 0);
  assert.equal(started(), 2);
  api.answers['/api/keys/status'] = [[401, { error: 'Invalid API key.' }]];
  assert.equal((await signIn()).code, 0);
  assert.equal(started(), 3);
});

test('an outage does not start a new login for someone signed in', async () => {
  await signIn();
  api.answers['/api/keys/status'] = [[503, { error: 'Try again later.' }]];
  const { code, out } = await signIn();
  assert.equal(code, 1);
  assert.match(out, /Try again later/);
  assert.equal(started(), 1);
});

test('a login that was cut short continues with the same code', async () => {
  api.answers['/api/cli/logins/key'] = [[202, {}]];
  await run(['login', '--no-browser'], { timeout: 1500 });
  api.answers['/api/cli/logins/key'] = [APPROVED];
  assert.equal((await signIn()).code, 0);
  assert.equal(started(), 1);
});

test('a refused code says why, and the next login starts over', async () => {
  api.answers['/api/cli/logins/key'] = [[404, { error: 'This login code was used or has expired.' }]];
  const { code, out } = await signIn();
  assert.equal(code, 1);
  assert.match(out, /has expired/);
  await signIn();
  assert.equal(started(), 2);
});

test('a login nobody approves ends when its code expires', async () => {
  api.answers['/api/cli/logins'] = [[201, { ...LOGIN, expires_in: 0.2 }]];
  api.answers['/api/cli/logins/key'] = [[202, {}]];
  const { code, out } = await signIn();
  assert.equal(code, 1);
  assert.match(out, /not approved in time/);
});

test('an unreachable API is reported in one line', async () => {
  const { code, out } = await run(['login', '--no-browser'], { env: { LITESCRAPE_API_URL: await closedApi() } });
  assert.equal(code, 1);
  assert.match(out, /^Could not reach http:\/\/127\.0\.0\.1:\d+: ECONNREFUSED\n$/);
});
