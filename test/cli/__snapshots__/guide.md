## What notmycall does

Coding agents ask the person who owns a decision instead of guessing. Every answer is kept as a markdown file in decisions/, so nobody is asked twice. NOTMYCALL.yml says who decides what, by path and by kind. It runs in the repo, with no account and no model.

- Set it up as the setup topic says: install it from a clone of its repo, then run `notmycall init`.
- `ask_decider` asks the owner of a decision, or records an assumption they can overturn.
- `notmycall inbox` lists what waits for you, and `notmycall answer <id> <number or text>` settles it.
- `notmycall why <path>` shows the decisions behind the code.
- `notmycall ci --strict` holds a merge while a decision waits.

Read one topic with `notmycall guide <topic>`: setup, ask, answer, owners, specs, history, merge, tools. `notmycall guide config` says who decides in this repo.

## Set it up in a repo

notmycall runs from a clone of its repo, installed once per machine with Node.js 22 or newer. It needs no account. When `npm ls --global notmycall` does not list it, install it:

```bash
git clone https://github.com/bbronek/notmycall.git "$HOME/.notmycall"
cd "$HOME/.notmycall"
npm ci
npm run build
npm link
```

Then run these from the root of the repo to set up. They ask nothing.

- `notmycall init` writes NOTMYCALL.yml with one person who decides everything, the agent rules in AGENTS.md, and in CLAUDE.md when it exists, the server entry in .mcp.json and decisions/README.md. It never overwrites a file, so a second run is safe.
- `notmycall init --agent <name>` also writes the server entry for an agent that keeps MCP servers in its own file.
- `notmycall doctor --json` checks the setup. It is done when ok is true, and a failed check has a fix that says what to run.

The server runs as `notmycall mcp`, which starts only an installed copy. Agents load its tools in their next session.

## Ask instead of guessing

Before a choice that changes what users see, a public API, a data model, a dependency, security or cost, an agent calls `find_decision` with the topic and paths, and follows what it finds. When nothing is recorded, it calls `ask_decider` with the question, 2 to 9 options, its recommendation, the kind, the paths and a priority. When a recorded decision looks like the answer, that comes back and nobody is asked.

The priority is the cost of a wrong guess:

- fyi: cheap to undo. The recommendation is recorded as an assumption, and the agent goes on.
- can-wait: the agent goes on with its recommendation, and the person confirms or overturns it before merge.
- blocking: work that depends on it stops. The call waits 45 seconds by default, then the agent does something else and calls `check_decision` later.
- urgent: production, money or a deadline today is at risk. It needs `why_urgent`.

`record_decision` writes down what a person decides in chat. `notmycall who <path>` shows who would be asked, and why. People can ask too: `notmycall ask <question> --option <answer> --recommend <number or text>`.

## Answer the questions waiting for you

- `notmycall inbox` lists the questions waiting for you: the person in NOTMYCALL.yml whose email matches git config user.email.
- `notmycall answer <id> <number or text>` settles one. An answer that differs from the assumption opens a follow-up for the agent.
- `notmycall resolve <id>` closes that follow-up once the code matches.
- `notmycall defer <id> <reason>` says a question cannot be decided yet, and `notmycall cancel <id>` withdraws it.
- `notmycall check` lists every open question.
- `notmycall ui --open` shows all of this on a local page.

With `notify: { via: slack }` in NOTMYCALL.yml and SLACK_BOT_TOKEN set, each question goes to the team channel, and the person answers with a number reaction or a reply. `notmycall sync` records the answers.

## Say who owns what

NOTMYCALL.yml names the people, the areas they own and the roles that decide each kind of question. A person decides what goes in it; an agent changes it only as a person says.

```yaml
version: 1

people:
  priya: { name: Priya, email: priya@example.com, role: product }
  sam: { name: Sam, email: sam@example.com, role: tech-lead }

areas:
  - name: backend
    paths: ["app/api/**"]
    owner: sam

roles:
  product: [scope, ux, copy, pricing]
  tech-lead: [architecture, db-schema, dependencies, security]

default: sam
```

- email is what git config user.email gives on their machine.
- A question goes to a person whose role decides its kind, the area owner first when they hold it.
- When no role decides its kind, it goes to the owner of the area it touches.
- default decides what nothing else claims.

After a change, `notmycall validate` checks the file and `notmycall who <path>` shows who decides. `notmycall init --from CODEOWNERS` starts the file from CODEOWNERS.

## Work with specs and ADRs

NOTMYCALL.yml names the documents that settle choices, as globs from the root of the repo:

```yaml
sources:
  adrs: ["docs/adr/*.md"]
  specs: ["specs/*/spec.md"]
```

`notmycall init` writes these lines for the usual folders, and `notmycall doctor` suggests them for a config that has none. The documents need no change. Then:

- `find_decision` and `notmycall log <query>` return what an accepted ADR or a spec says next to decisions, and `ask_decider` returns it instead of asking.
- `list_gaps` and `notmycall gaps` list what the documents leave open: [NEEDS CLARIFICATION: ...], TBD, TODO, open questions and proposed ADRs, with who would decide each.
- `ask_decider`, `record_decision` and `notmycall ask --origin <document>` tie a question to the document that is silent. `notmycall why <document>` shows every answer that completes it.
- An answer stays listed until its document links to it, or until a person runs `notmycall resolve <id> --document`.
- `notmycall adr <id>` drafts an ADR from a decision, and `--write` creates it as proposed.

An accepted ADR and a spec stand until a person changes them. When one disagrees with a decision, the agent gets both and asks the owner. notmycall matches words, not meaning, so read the document you work from as well.

## See why the code is the way it is

Decision files live in git, so history reads the same on every clone.

- `notmycall why <path>` shows the decisions that cover a file or folder, and the commits behind it.
- `notmycall log` lists the decisions, newest first, and `notmycall log <query>` searches them. `--since`, `--by`, `--area` and `--status` filter them.
- `notmycall log <id>` tells the story of one: who asked, what was assumed, who answered and the commits.
- `notmycall log --summary` counts who decided, what was overturned and what still waits.
- `notmycall compact` moves superseded and old fyi decisions into one archive file per year. Their ids still work.

## Check a branch before merge

- `notmycall ci` lists the decisions a branch added or changed by what they still need.
- `notmycall ci --strict` fails while one waits on a person or has an open follow-up.
- `notmycall ci --verify` checks each Slack answer against the message it links to.
- `notmycall ci --require-decisions` fails when an owned area changed with no decision.

## The MCP tools

The MCP server gives agents these tools:

- `find_decision` searches decisions and open questions.
- `who_decides` shows who would decide, and why.
- `ask_decider` asks that person, or records an assumption.
- `check_decision` shows where a question stands, and closes a follow-up.
- `record_decision` writes down a decision a person gave in chat.
- `list_gaps` shows what specs and ADRs leave open. It is there when NOTMYCALL.yml names them.

Every result has a status and a next sentence that says what to do. In a shell, `notmycall log <query>`, `notmycall who`, `notmycall ask <question>` and `notmycall check` do the same, and `--json` prints the same objects.

The resource `notmycall://guide` holds this guide, and `notmycall://config` says who decides in this repo. The prompts are setup (Set up notmycall), add_owner (Add a person or an area owner), and review_assumptions (Review my open assumptions).
