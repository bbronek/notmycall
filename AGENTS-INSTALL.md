# Set up notmycall: steps for a coding agent

notmycall sends an agent's open questions to the person who owns the decision, and keeps each answer as a markdown file in the project. The user asked you to add it to their project.

It writes only these files there and keeps their existing content: `NOTMYCALL.yml`, `.mcp.json`, `decisions/README.md` and a block of rules in `AGENTS.md`, and in `CLAUDE.md` if there is one.

## 1. Check

- `node --version` prints 22 or newer. If not, tell the user and stop.
- `git rev-parse --show-toplevel`, run in the user's project, prints its root. If it is not a git repository, ask before you run `git init`.

## 2. Install, once per machine

Skip this step if `npm ls --global notmycall` already lists it. Skip the first command if the clone already exists. Run the rest in one shell call, because the folder matters:

```bash
git clone https://github.com/bbronek/notmycall.git "$HOME/.notmycall"
cd "$HOME/.notmycall"
npm ci
npm run build
npm link
```

Then check that this lists notmycall. If it does not, stop and fix that first. notmycall is not on the npm registry, so never install it from there or start it with `npx`:

```bash
npm ls --global notmycall
```

- **`npm link` fails with `EACCES`.** Do not use `sudo`. Ask the user if you may run `npm config set prefix "$HOME/.local"`, which gives npm a global folder they own. Then run `npm link` again.
- **`notmycall` is listed but not found.** Add npm's global folder to PATH. `npm prefix --global` prints it, and outside Windows the command is in its `bin` folder.
- **The Node.js version changed.** Run `npm link` in the clone again.

## 3. Set up the project

Run these in the project root, not in the clone:

```bash
notmycall init
notmycall doctor --json
```

The setup is done when `ok` is `true`. A failed check has a `fix` that says what to do.

If the repo has specs or ADRs in a usual folder, `init` names them under `sources` in `NOTMYCALL.yml`. If they are elsewhere, ask the user before you add their globs there. A `suggestions` entry in the output holds lines to add to a config that was there before. Then run `notmycall validate` and tell the user about each ADR it cannot read. Never edit an ADR to make it pass.

If a `fix` says a command is not trusted, stop. Ask the user to read that command and approve it themselves with `notmycall trust`. Never run that for them.

## 4. Connect your agent

- **Claude Code** reads `.mcp.json`, so it needs nothing more.
- **`codex`, `cursor`, `gemini`, `kiro`, `opencode`, `roo`, `windsurf` or `zed`:** run `notmycall init --agent <name>`. It adds the server to that agent's project file, or prints an entry to add by hand. Ask the user before you edit a file outside the project.
- **Any other agent:** register a stdio MCP server with the command `notmycall mcp`, started in the project root.
- **No MCP:** `notmycall guide` explains the same steps for a shell.

## 5. Tell the user

- Which files changed, and that nothing is committed.
- To restart you or reload the MCP servers, so the tools load.
- That every question goes to them until they name more people. Offer to add the ones they tell you.
- That questions wait in `notmycall inbox`, or on a local page with `notmycall ui`.

## Never

- Never run `notmycall trust`. Only the user can approve a command.
- Never invent people, roles or owners. Only a person can say who decides.
- Never overwrite files or use `--force`.
- Never commit or push unless the user asks.
- Never clone into the project or add notmycall to its `package.json`.

More: [docs/setup.md](docs/setup.md).
