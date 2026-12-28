import assert from 'node:assert/strict';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { folders, git, inProject, KEY, read, run, signIn } from './helpers.js';

test('env replaces or adds one line, keeps the rest, and never prints the key', async () => {
  await signIn();
  writeFileSync(inProject('.env'), 'A=1\r\nLITESCRAPE_API_KEY=old\r\nB=2');
  const { code, out } = await run(['env', '--overwrite']);
  assert.equal(code, 0, out);
  assert.ok(!out.includes(KEY));
  assert.equal(read('.env'), `A=1\r\nLITESCRAPE_API_KEY=${KEY}\r\nB=2`);

  writeFileSync(inProject('windows.env'), 'A=1\r\nB=2');
  await run(['env', 'windows.env']);
  assert.equal(read('windows.env'), `A=1\r\nB=2\r\nLITESCRAPE_API_KEY=${KEY}\r\n`);

  await run(['env', 'new.env']);
  assert.equal(read('new.env'), `LITESCRAPE_API_KEY=${KEY}\n`);
  if (process.platform !== 'win32') assert.equal(statSync(inProject('new.env')).mode & 0o777, 0o600);
});

test('env replaces every earlier setting, since the last one wins', async () => {
  await signIn();
  writeFileSync(
    inProject('.env'),
    'export LITESCRAPE_API_KEY=a\nMY_LITESCRAPE_API_KEY=mine\n LITESCRAPE_API_KEY = b\n',
  );
  await run(['env', '--overwrite']);
  assert.equal(read('.env'), `LITESCRAPE_API_KEY=${KEY}\nMY_LITESCRAPE_API_KEY=mine\nLITESCRAPE_API_KEY=${KEY}\n`);
});

test('env has Git ignore the file first', async () => {
  await signIn();
  git('init', '-q');
  writeFileSync(inProject('.gitignore'), 'node_modules');
  for (let time = 0; time < 2; time++) {
    assert.equal((await run(['env'])).code, 0);
    assert.equal(read('.gitignore'), 'node_modules\n.env\n');
  }
  assert.ok(!git('status', '--porcelain', '--untracked-files=all').includes(' .env\n'));
});

test('env writes no key where Git could commit it', async () => {
  await signIn();
  git('init', '-q');
  writeFileSync(inProject('tracked.env'), 'A=1\n');
  git('add', '-f', 'tracked.env');
  const tracked = await run(['env', 'tracked.env']);
  assert.equal(tracked.code, 1);
  assert.match(tracked.out, /Git tracks tracked\.env/);
  assert.equal(read('tracked.env'), 'A=1\n');

  // To Git, a line that starts with # is a comment.
  const comment = await run(['env', '#.env']);
  assert.equal(comment.code, 1);
  assert.match(comment.out, /the key was not written/);
  assert.ok(!existsSync(inProject('#.env')));
});

test('env names a folder that does not exist', async () => {
  await signIn();
  const { code, out } = await run(['env', join('missing', '.env')]);
  assert.equal(code, 2);
  assert.match(out, /There is no folder .*missing/);
});

test('env keeps a different key, and takes an empty value for no key', async () => {
  await signIn();
  for (const value of ['mine', '"mine" # a note', "'mine'"]) {
    const before = `LITESCRAPE_API_KEY=${value}\n`;
    writeFileSync(inProject('.env'), before);
    const { code, out } = await run(['env']);
    assert.equal(code, 0, out);
    assert.match(out, /already has a different LITESCRAPE_API_KEY.*--overwrite/s);
    assert.ok(!out.includes('mine') && !out.includes(KEY));
    assert.equal(read('.env'), before);
  }
  for (const value of ['', '""', "''", '   ', ' # none yet']) {
    writeFileSync(inProject('.env'), `LITESCRAPE_API_KEY=${value}\n`);
    assert.equal((await run(['env'])).code, 0);
    assert.equal(read('.env'), `LITESCRAPE_API_KEY=${KEY}\n`, JSON.stringify(value));
  }
});

test('env leaves text inside a multi-line value alone', async () => {
  await signIn();
  for (const quote of ['"', "'", '`']) {
    const note = `NOTE=${quote}first\nLITESCRAPE_API_KEY=example\nlast${quote}\n`;
    writeFileSync(inProject('.env'), note);
    assert.equal((await run(['env'])).code, 0);
    assert.equal(read('.env'), `${note}LITESCRAPE_API_KEY=${KEY}\n`);
  }
});

test('env writes nothing in a repository when Git is missing or refuses it', async () => {
  await signIn();
  const noGit = { env: { PATH: folders.home, Path: folders.home } };
  assert.equal((await run(['env', 'outside.env'], noGit)).code, 0);
  git('init', '-q');
  const missing = await run(['env'], noGit);
  assert.equal(missing.code, 1);
  assert.match(missing.out, /Git is not installed/);
  // What Git does with a folder that belongs to another user. CI machines trust every folder in their system settings.
  const refused = await run(['env'], { env: { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_NOSYSTEM: '1' } });
  assert.equal(refused.code, 1);
  assert.match(refused.out, /dubious ownership[^]*safe\.directory/);
  assert.ok(!existsSync(inProject('.env')) && !existsSync(inProject('.gitignore')));
});

test('env checks the repository the file is in, whatever GIT_DIR says', async () => {
  await signIn();
  git('init', '-q');
  writeFileSync(inProject('.env'), 'A=1\n');
  git('add', '-f', '.env');
  const other = join(folders.root, 'other');
  git('init', '-q', other);
  const { code, out } = await run(['env'], { env: { GIT_DIR: join(other, '.git') } });
  assert.equal(code, 1, out);
  assert.match(out, /Git tracks \.env/);
  assert.equal(read('.env'), 'A=1\n');
});

test('env --dry-run says what would change and changes nothing', async () => {
  await signIn();
  git('init', '-q');
  const dry = async (...args) => {
    const { code, out, stdout } = await run(['env', '--dry-run', '--json', ...args]);
    assert.equal(code, 0, out);
    assert.ok(!out.includes(KEY) && !out.includes('mine'));
    const { key_present, would_write, would_ignore } = JSON.parse(stdout);
    return [key_present, would_write, would_ignore];
  };
  assert.deepEqual(await dry(), [false, true, true]);
  assert.ok(!existsSync(inProject('.env')) && !existsSync(inProject('.gitignore')));
  writeFileSync(inProject('.env'), 'LITESCRAPE_API_KEY=mine\n');
  assert.deepEqual(await dry(), [true, false, false]);
  assert.deepEqual(await dry('--overwrite'), [true, true, true]);
  assert.equal(read('.env'), 'LITESCRAPE_API_KEY=mine\n');
  await run(['env', '--overwrite']);
  assert.deepEqual(await dry(), [true, false, false]);
});
