# Litescrape CLI

Search the web, read pages as Markdown, get structured data from hundreds of sites and watch pages for changes, from your terminal or your coding agent. Made by [Litescrape](https://litescrape.com).

## Quickstart

No account needed:

```sh
npx litescrape search "best coffee grinders"
npx litescrape scrape https://example.com
```

Works on Windows, macOS and Linux with Node.js 20 or later. It has no dependencies. To drop the `npx`, run `npm install -g litescrape`.

For everything else, create an account. New accounts get 2,500 free credits, once per email:

```sh
npx litescrape login
npx litescrape call google/maps --param q="cafes in Lisbon"
```

To let your coding agent use it:

```sh
npx litescrape setup
```

## Commands

Run `litescrape` by itself for a start screen where you can search, read a page or set things up.

| Command | What it does |
| --- | --- |
| `search QUERY` | Searches the web. Prints Markdown. |
| `scrape URL` | Reads a page. Prints Markdown. |
| `call ENDPOINT` | Runs any [endpoint](https://litescrape.com/docs). Prints JSON. |
| `jobs get`, `wait`, `results` | Follows calls made with `--async`. |
| `monitors ACTION` | Checks a page or an endpoint on a schedule and shows what changed. |
| `login`, `status`, `logout` | Manages your key on this computer. |
| `env [FILE]` | Writes your key to `.env` for your project. |
| `setup` | Adds Litescrape to your coding agents. |

`litescrape COMMAND --help` shows every option.

### Free and paid

Without a key, `search` and `scrape` use a free service: one call at a time, with a daily limit. With a key they use the paid API, and a successful call uses credits. `--free` uses the free service even with a key. A failed call never switches from one to the other.

### Parameters

```sh
litescrape call google/search --param q="coffee grinders" --param num=5
litescrape call google/search --params @search.json
```

`--param` sends text, and the API reads numbers and booleans in it. A list or an object is written as JSON: `--param 'urls=["a","b"]'`. Use `--params` when a type must be exact. Leave out the first slash of an endpoint: Git Bash on Windows would turn it into a folder.

### Output

- Results go to stdout. Progress and errors go to stderr.
- `--json` prints JSON. An error is one line, `{"error": {...}}`, with `code`, `message`, `retryable` and, where known, `retry_after`, `request_id` and `next_command`. Progress is one JSON object per line too.
- `-o FILE` saves the result. It never overwrites a file, and it checks that before it makes a call.
- In a terminal, results are laid out for reading. A pipe, a file and `--json` get them unchanged. `NO_COLOR` turns colors off.
- Keys are never printed.

| Exit code | Meaning |
| --- | --- |
| 0 | Done |
| 1 | Failed |
| 2 | Wrong input |
| 3 | Sign-in needed |
| 4 | Out of credits, not in your plan, or a rate limit |

## Jobs

```sh
litescrape search "coffee grinders" --async      # prints a job ID
litescrape jobs wait JOB_ID --timeout 10m
litescrape jobs results JOB_ID
```

- Most endpoints accept only text, numbers and booleans with `--async`, not lists or objects.
- Stopping `jobs wait` does not cancel a job. Run it again to go on waiting.
- Each submission has an idempotency key, so a retry cannot start a second job. If it is unknown whether one was accepted, the error gives you the command to try again safely.
- `jobs wait` and `jobs results` exit with 1 if a job failed. Failed jobs are not charged.

## Monitors

```sh
litescrape monitors create https://example.com --every 1d
litescrape monitors create --endpoint google/search --param q="espresso machine" \
  --every 6h --compare '{"fields":["organic_results[*].link"],"ignore_order":true}'
litescrape monitors changes MONITOR_ID            # checks that found a change
litescrape monitors changes MONITOR_ID CHECK_ID   # what changed
litescrape monitors changes MONITOR_ID --follow   # new changes, until Ctrl+C
```

**Every successful check is billed like one normal request, whether or not it finds a change**, until you pause or delete the monitor. A daily monitor makes about 30 checks in 30 days, one that runs every 15 minutes about 2,880. So `create`, `resume`, `check` and `delete` ask first. Scripts must add `--yes`. `--dry-run` shows the request without sending it.

[What counts as a change](https://litescrape.com/docs/monitors#compare) explains `--compare` and `--condition`.

## Webhooks

`--webhook URL` on an `--async` call or a monitor calls your `https` URL when something happens. Webhooks need a monthly plan. Without one, `jobs wait` and `monitors changes --follow` do the same by polling.

A finished job sends:

```json
{
  "event": "job.completed",
  "job_id": "00000000000000000000000000000001",
  "state": "succeeded",
  "status_code": 200,
  "completed_at": "2026-01-01T00:00:12Z",
  "result_url": "https://api.litescrape.com/api/batch/jobs/00000000000000000000000000000001"
}
```

A monitor sends `monitor.changed`, or `monitor.failed` with `--notify-on error`:

```json
{
  "event": "monitor.changed",
  "monitor_id": "00000000000000000000000000000001",
  "check_id": "00000000000000000000000000000002",
  "completed_at": "2026-01-02T00:00:09.000Z",
  "check_url": "https://api.litescrape.com/api/monitors/00000000000000000000000000000001/checks/00000000000000000000000000000002"
}
```

- **Do not trust the payload.** It is not signed and has no result in it. Take the ID from it and fetch the result from `api.litescrape.com` with your key. Never send your key to any other address.
- It can arrive twice or not at all. Ignore an ID you have already handled, and poll now and then for what you missed.
- Answer with a 2xx status within 5 seconds.

## Coding agents

`litescrape setup` finds your agents and adds a short [skill](skill/SKILL.md) that tells them when and how to use this CLI. It shows every change and asks first.

| Agent | `--client` | Skill | MCP server, with `--mcp` |
| --- | --- | --- | --- |
| Claude Code | `claude-code` | `~/.claude/skills` | `claude mcp add` |
| Codex | `codex` | `~/.agents/skills` | `codex mcp add` |
| Gemini CLI | `gemini` | `~/.agents/skills` | `gemini mcp add`. Works only in folders you have trusted |
| OpenCode | `opencode` | `~/.agents/skills` | `opencode mcp add` |
| Pi | `pi` | `~/.agents/skills` | `pi mcp add`, in versions that have it |

- `--project` adds the skill to the current project instead.
- `--mcp` also adds our MCP server, `https://mcp.litescrape.com/mcp`, which has a free allowance. `--mcp-key` makes the agent send the `LITESCRAPE_API_KEY` in its environment. The key itself is not written to its settings.
- `litescrape setup status` shows what is set up. `litescrape setup undo` removes what setup added, and nothing else.
- Files and servers that setup did not add, or that you changed since, are left alone.

## Your key

- `litescrape login` makes a new key, named after your computer. It is saved in `%APPDATA%\litescrape` on Windows, and in `$XDG_CONFIG_HOME/litescrape` or `~/.config/litescrape` elsewhere.
- **No browser here?** Open the printed link on any device. If the command stops before you approve, run it again within 15 minutes to continue.
- **Have a key already?** `litescrape login --with-key` asks for it, or reads it from stdin.
- `LITESCRAPE_API_KEY`, if set, is used instead of the saved key. `litescrape status` says which one is in use.
- `litescrape env` never replaces a different key unless you add `--overwrite`. In a Git repository it makes sure that Git ignores the file first, and refuses a file that Git tracks.
- `litescrape logout` does not revoke the key. Do that in [your dashboard](https://litescrape.com/dashboard#keys).

## Help

Email [support@litescrape.com](mailto:support@litescrape.com), also to report a security problem.

## License

[MIT](LICENSE)
