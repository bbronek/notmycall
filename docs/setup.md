# Install and set up

You install notmycall once per machine, then set up each repo where your agents work with one command. The repo can be in any language, and it gets no new dependency.

An agent can do both for you. Give it the prompt in the [README](../README.md#give-this-to-your-agent).

## Install

You need Node.js 22 or newer, npm and git, on Linux, macOS or Windows.

```bash
git clone https://github.com/bbronek/notmycall.git "$HOME/.notmycall"
cd "$HOME/.notmycall"
npm ci
npm run build
npm link
```

This works in PowerShell too. Keep the folder where you cloned it, because the `notmycall` command runs from there.

Everyone who works in the repo installs it on their own machine. Without it, the MCP server does not start, and nothing else changes.

## Set up a repo

Run these at the root of your repo:

```console
$ notmycall init
Created NOTMYCALL.yml
Created AGENTS.md
Created .mcp.json
Created decisions/README.md
Run notmycall doctor to check the setup.

$ notmycall doctor
ok    config
ok    rules
ok    mcp
ok    server
Ready. Start a new agent session to load the tools.
```

| File | What is in it |
| --- | --- |
| `NOTMYCALL.yml` | Who decides. At first, only you. |
| `AGENTS.md` | Rules that tell agents to look up decisions first and to ask instead of guessing. `CLAUDE.md` gets them too if you have one. |
| `.mcp.json` | The server that gives agents the tools. |
| `decisions/` | Every answer, one markdown file each. |

If the repo has specs or ADRs, `init` also [names them](specs-and-adrs.md#name-your-documents) in `NOTMYCALL.yml`.

`init` asks nothing and never overwrites your files, so you can run it again.

## Try it without an agent

Ask yourself something, then answer it:

```console
$ notmycall ask "Should guests check out without an account?" --title "Guest checkout" --option "Yes, email only" --option "No, account required" --recommend 1
Asked you: nothing claims this, so it goes to the default.
Assumption recorded in decisions/2026/11/2026-11-24-guest-checkout.md

$ notmycall answer 2026-11-24-guest-checkout 2
Recorded decisions/2026/11/2026-11-24-guest-checkout.md   decided by you
This overturns the assumption (option 1).
Once the code matches your answer, run notmycall resolve 2026-11-24-guest-checkout.

$ notmycall log
2026-11-24-guest-checkout   alex   No, account required
```

Your id starts with today's date, so copy the one `ask` prints. `notmycall help` lists every command, and `notmycall <command> --help` its options.

## Set up your agent

**Claude Code** reads the `.mcp.json` that `init` wrote. Start a new session and it has the tools.

```json
{
  "mcpServers": {
    "notmycall": {
      "command": "notmycall",
      "args": [
        "mcp"
      ]
    }
  }
}
```

You can commit this file. It starts the installed copy only and never downloads one.

**The agents below** keep their servers in a file of their own. Give `init` the name of yours:

```console
$ notmycall init --agent cursor
Created NOTMYCALL.yml
Created AGENTS.md
Created .mcp.json
Created .cursor/mcp.json
Created decisions/README.md
Run notmycall doctor to check the setup.
```

| Agent | `--agent` | Where the server goes | |
| --- | --- | --- | --- |
| Cursor | `cursor` | `.cursor/mcp.json` | added for you |
| Gemini CLI | `gemini` | `.gemini/settings.json` | added for you |
| Kiro | `kiro` | `.kiro/settings/mcp.json` | added for you |
| OpenCode | `opencode` | `opencode.json` | added for you |
| Roo Code | `roo` | `.roo/mcp.json` | added for you |
| Codex CLI | `codex` | `.codex/config.toml` | printed for you to paste |
| Windsurf | `windsurf` | `~/.config/devin/mcp_config.json`, or `%AppData%\devin\mcp_config.json` on Windows | printed for you to paste |
| Zed | `zed` | its settings file | printed for you to paste |

- Codex CLI reads that file only in a project you trust.
- Roo Code on Windows needs `"command": "cmd"` with `"args": ["/c", "notmycall", "mcp"]`, according to its docs.
- VS Code, GitHub Copilot CLI and Qwen Code also read `.mcp.json`, according to their docs. The first two may want a `type` field in it.

> [!NOTE]
> Only Claude Code has been tried so far. Everything else here follows each agent's docs. If you use one, [tell us whether it worked](https://github.com/bbronek/notmycall/issues).

## Ask your agent

Your agent can now explain notmycall and change its setup:

- "What can notmycall do?"
- "Make sam the owner of the backend."
- "Which assumptions are waiting for me?"

Many agents also show its prompts as slash commands: `setup`, `add_owner` and `review_assumptions`.

The answers come from two MCP resources: `notmycall://guide`, how to use the tool, and `notmycall://config`, who decides in this repo. In a shell, `notmycall guide` and `notmycall guide config` print them.

## The MCP tools

| Tool | What it does |
| --- | --- |
| `find_decision` | Searches decisions and open questions by topic, kind and paths |
| `who_decides` | Shows who decides a kind of question or a path, and why |
| `ask_decider` | Asks that person, or records an assumption |
| `check_decision` | Shows where one question stands, or lists all open ones |
| `record_decision` | Writes down a decision a person gave in chat |
| `list_gaps` | Lists what [your specs and ADRs](specs-and-adrs.md) leave open. Only there when `NOTMYCALL.yml` names them |

Only `ask_decider` sends anyone a question. If a wrong guess is cheap, the agent records an assumption and keeps going. If not, it waits up to 45 seconds for an answer, then does other work and checks back.

In a shell, `log`, `who`, `ask` and `check` do the same, and `--json` prints the same objects.

## Fix, update or remove

- **`notmycall` is not found.** Run `npm link` in the clone again. Each Node.js version from nvm, mise or a similar tool needs that once. If it is still not found, add npm's global folder to your PATH. `npm prefix --global` prints it, and outside Windows the command is in its `bin` folder.
- **`npm link` stops with `EACCES`.** npm's global folder belongs to the system. Do not use `sudo`. Run `npm config set prefix "$HOME/.local"` to give npm a folder of your own, then `npm link` again.
- **Update.** Run `git pull`, `npm ci` and `npm run build` in the clone.
- **Remove.** Run `npm uninstall --global notmycall` and delete the clone. In each repo, delete the `notmycall` entry from `.mcp.json` and the block between the `notmycall:start` and `notmycall:end` markers in `AGENTS.md` and `CLAUDE.md`. Your decisions stay readable without the tool.

Next: [name the people who decide](teams.md), or [see why the code is the way it is](history.md#see-why-the-code-is-the-way-it-is).
