import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { AGENTS, canAdd, canRemove, detected, KEY_NAME, MCP_URL, run, server, SERVER } from './agents.js';
import { Failure, mistake } from './failure.js';
import { confirm } from './input.js';
import { remove } from './jsonc.js';
import { note, result } from './output.js';
import { jsonFile } from './store.js';
import { good, table } from './style.js';

const SKILL = readFileSync(new URL('../skill/SKILL.md', import.meta.url), 'utf8');
const hash = (text) => createHash('sha256').update(text).digest('hex');
const readText = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined);

// What setup added, so that a second run changes nothing and undo removes nothing else.
// skills: { [file]: { hash, agents, made } }, where `made` is the first folder that had to be made for it.
// servers: { [client]: { url, auth, keyed } }, as the agent's own settings had it right after.
const record = jsonFile('setup.json');
const state = { skills: {}, servers: {}, ...record.read() };
const save = () => record.save(state);

/** The outermost folder that has to be made for this one to exist. */
function firstMissing(folder) {
  if (existsSync(folder)) return undefined;
  return firstMissing(dirname(folder)) ?? folder;
}

function skillFile(agent, project) {
  const shared = { user: join(homedir(), '.agents', 'skills'), project: '.agents/skills' };
  const { user, project: inProject } = agent.skills ?? shared;
  return join(project ? resolve(inProject) : user, SERVER, 'SKILL.md');
}

const same = (one, other) => Boolean(one && other) && one.url === other.url && one.auth === other.auth;
const names = (clients) => clients.map((client) => AGENTS[client].name).join(', ');

function chosen({ client }, fallback) {
  if (client === undefined) return fallback();
  const clients = [...new Set(client.split(',').map((name) => name.trim()))];
  const wrong = clients.find((name) => !Object.hasOwn(AGENTS, name));
  if (wrong !== undefined)
    throw mistake(`"${wrong}" is not an agent we support. Use: ${Object.keys(AGENTS).join(', ')}`);
  return clients;
}

// A step is { text } for something to know, or also has `run` for something to do.

function skillSteps(clients, project) {
  const files = new Map();
  for (const client of clients) {
    const file = skillFile(AGENTS[client], project);
    files.set(file, [...(files.get(file) ?? []), client]);
  }
  return [...files].flatMap(([file, users]) => {
    const there = readText(file);
    const ours = state.skills[file];
    const who = names(users);
    if (there !== undefined && ours?.hash !== hash(there)) {
      const why = ours ? 'was edited after setup made it' : 'was not made by setup';
      return [{ text: `Leave ${file} as it is: it ${why}. (${who})`, conflict: true }];
    }
    const agents = [...new Set([...(there === undefined ? [] : ours.agents), ...users])];
    const write = there !== SKILL;
    if (!write && agents.length === ours.agents.length)
      return [{ text: `The skill is already there: ${file} (${who})` }];
    const text = write
      ? `${there === undefined ? 'Write' : 'Update'} the skill: ${file} (${who})`
      : `Also use ${file} for ${who}`;
    const run = () => {
      const made = firstMissing(dirname(file)) ?? ours?.made;
      mkdirSync(dirname(file), { recursive: true });
      if (write) writeFileSync(file, SKILL);
      state.skills[file] = { hash: hash(SKILL), agents, made };
    };
    const shared = users.some((client) => !AGENTS[client].skills);
    return [
      { text, run },
      ...(shared && write ? [{ text: 'Other agents that read .agents/skills will see this skill too.' }] : []),
    ];
  });
}

const commandLine = (agent, action, args) =>
  [agent.command, 'mcp', action, ...args.map((word) => (/[\s${}]/.test(word) ? `'${word}'` : word))].join(' ');

/** What to do by hand, for an agent whose settings cannot be changed safely from here. */
function byHand(agent, keyed, why) {
  const command = commandLine(agent, 'add', agent.add(keyed));
  return { text: `${agent.name}: ${why} To add the MCP server yourself, run: ${command}`, conflict: true };
}

function removeServer(agent, file) {
  if (!canRemove(agent)) return writeFileSync(file, remove(readText(file), agent.group, SERVER));
  const { ok, out } = run(agent, ['mcp', 'remove', ...agent.remove]);
  if (!ok) throw new Error(out.trim());
}

function serverSteps(client, keyed) {
  const agent = AGENTS[client];
  const extra = agent.note ? [{ text: agent.note }] : [];
  let current;
  try {
    current = server(agent);
  } catch (error) {
    return [byHand(agent, keyed, `its settings could not be read (${error.message}).`), ...extra];
  }
  const ours = state.servers[client];
  if (current && !same(current, ours)) {
    return [
      {
        text: `${agent.name}: it already has an MCP server called "${SERVER}" (${current.url}), which setup did not add. It is left alone.`,
        conflict: true,
      },
    ];
  }
  if (current && ours.keyed === keyed) return [{ text: `${agent.name}: the MCP server is already there.` }, ...extra];
  if (!canAdd(agent)) {
    return [byHand(agent, keyed, `its command "${agent.command}" is missing, or too old to add one.`), ...extra];
  }
  const text = `run ${commandLine(agent, 'add', agent.add(keyed))}`;
  const install = () => {
    if (current) removeServer(agent, current.file);
    const { ok, out } = run(agent, ['mcp', 'add', ...agent.add(keyed)]);
    if (!ok) throw new Error(out.trim());
    const added = server(agent);
    if (added?.url !== MCP_URL) throw new Error('the server is not in its settings afterwards.');
    state.servers[client] = { url: added.url, auth: added.auth, keyed };
  };
  return [{ text: `${agent.name}: ${text}`, run: install, or: () => byHand(agent, keyed, '').text }, ...extra];
}

/** Shows every step, asks, and does them. One that fails does not stop the others. */
async function perform(steps, values, done) {
  const work = steps.filter((step) => step.run);
  const plan = steps.map((step) => `- ${step.text}`).join('\n');
  const report = (more) => ({
    steps: steps.map(({ text, run: does, conflict = false }) => ({ text, change: Boolean(does), conflict })),
    ...more,
  });
  if (values['dry-run'] || !work.length) {
    const title = values['dry-run'] ? 'This would:' : 'Nothing to change:';
    result(report({ dry_run: Boolean(values['dry-run']), changed: false }), `${title}\n${plan}`);
    return;
  }
  note(plan);
  await confirm('These are all the changes.', values);
  const problems = [];
  for (const step of work) {
    try {
      step.run();
    } catch (error) {
      problems.push([`Could not do this: ${step.text}`, error.message, step.or?.()].filter(Boolean).join('\n'));
    }
    save();
  }
  if (problems.length) throw new Failure(problems.join('\n'), { code: 'setup_incomplete' });
  result(report({ dry_run: false, changed: true }), done, good);
}

async function install(values) {
  const { project, mcp, 'mcp-key': keyed } = values;
  const clients = chosen(values, () => Object.keys(AGENTS).filter((client) => detected(AGENTS[client])));
  if (!clients.length) throw mistake(`No agent was found. Name yours with --client: ${Object.keys(AGENTS).join(', ')}`);
  const steps = skillSteps(clients, project);
  if (mcp || keyed) steps.push(...clients.flatMap((client) => serverSteps(client, Boolean(keyed))));
  if (keyed)
    steps.push({
      text: `Start your agents with ${KEY_NAME} in their environment. The key itself is not written anywhere.`,
    });
  await perform(steps, values, `Done for ${names(clients)}. Restart them to use Litescrape.`);
}

function undoSkill(file, clients) {
  const ours = state.skills[file];
  const going = ours.agents.filter((client) => clients.includes(client));
  const left = ours.agents.filter((client) => !clients.includes(client));
  if (!going.length) return [];
  if (left.length)
    return [{ text: `Keep ${file}: ${names(left)} still uses it. (${names(going)})`, run: () => (ours.agents = left) }];
  const forget = () => delete state.skills[file];
  const there = readText(file);
  if (there === undefined) return [{ text: `${file} is already gone.`, run: forget }];
  if (hash(there) !== ours.hash) return [{ text: `Leave ${file}: it was edited after setup made it.`, run: forget }];
  const run = () => {
    rmSync(file);
    forget();
    // The folders setup made go too, as long as nothing else is in them.
    for (let folder = dirname(file); ours.made && folder.startsWith(ours.made); folder = dirname(folder)) {
      try {
        rmdirSync(folder);
      } catch {
        break;
      }
    }
  };
  return [{ text: `Delete ${file} (${names(going)})`, run }];
}

function undoServer(client) {
  const agent = AGENTS[client];
  const forget = () => delete state.servers[client];
  let current;
  try {
    current = server(agent);
  } catch (error) {
    return {
      text: `${agent.name}: its settings could not be read, so its MCP server is left alone. ${error.message}`,
      conflict: true,
    };
  }
  if (!current) return { text: `${agent.name}: the MCP server is already gone.`, run: forget };
  if (!same(current, state.servers[client]))
    return { text: `${agent.name}: the MCP server was changed after setup added it. It is left alone.`, run: forget };
  const text = canRemove(agent)
    ? `run ${commandLine(agent, 'remove', agent.remove)}`
    : `remove "${SERVER}" from ${current.file}`;
  const run = () => {
    removeServer(agent, current.file);
    if (server(agent)) throw new Error('the server is still in its settings.');
    forget();
  };
  return { text: `${agent.name}: ${text}`, run };
}

/** Without --project, everything setup added for the user. With it, only the skill in this project. */
async function undo(values) {
  const clients = chosen(values, () => Object.keys(AGENTS));
  const files = new Set(clients.map((client) => skillFile(AGENTS[client], values.project)));
  const steps = Object.keys(state.skills)
    .filter((file) => files.has(file))
    .flatMap((file) => undoSkill(file, clients));
  if (!values.project) steps.push(...clients.filter((client) => state.servers[client]).map(undoServer));
  if (!steps.length) steps.push({ text: 'Setup added nothing here.' });
  await perform(steps, values, 'Undone.');
}

function skillState(client, project) {
  const file = skillFile(AGENTS[client], project);
  const there = readText(file);
  const ours = state.skills[file];
  if (there === undefined) return { file, state: 'not installed' };
  if (!ours) return { file, state: 'not made by setup' };
  if (hash(there) !== ours.hash) return { file, state: 'edited' };
  if (!ours.agents.includes(client)) return { file, state: 'installed for other agents' };
  return { file, state: there === SKILL ? 'installed' : 'out of date' };
}

function serverState(client) {
  try {
    const current = server(AGENTS[client]);
    if (!current) return { state: 'not added' };
    const ours = same(current, state.servers[client]);
    return { state: ours ? 'added' : 'not added by setup', url: current.url, uses_key: Boolean(current.auth) };
  } catch (error) {
    return { state: 'unknown', error: error.message };
  }
}

function status(values) {
  const agents = chosen(values, () => Object.keys(AGENTS)).map((client) => ({
    client,
    name: AGENTS[client].name,
    detected: detected(AGENTS[client]),
    skill: skillState(client, values.project),
    mcp: serverState(client),
  }));
  const row = (cells) =>
    cells
      .map((cell, place) => cell.padEnd([13, 10, 28, 0][place]))
      .join('')
      .trimEnd();
  const rows = agents.map(({ name, detected: found, skill, mcp }) =>
    row([name, found ? 'yes' : 'no', skill.state, mcp.state + (mcp.uses_key ? ', with a key' : '')]),
  );
  result(
    { agents },
    [row(['Agent', 'Found', values.project ? 'Skill in this project' : 'Skill', 'MCP server']), ...rows].join('\n'),
    table,
  );
}

export async function setup([action], values) {
  if (action === undefined) return install(values);
  if (action !== 'status' && action !== 'undo') throw mistake('Use setup, setup status or setup undo.');
  const wrong = ['mcp', 'mcp-key', ...(action === 'status' ? ['dry-run', 'yes'] : [])].find((name) => values[name]);
  if (wrong) throw mistake(`setup ${action} does not take --${wrong}.`);
  return action === 'status' ? status(values) : undo(values);
}
