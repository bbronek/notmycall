<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo-light.svg" alt="A speech bubble with two eyes that look up at a green dot, the person who decides" width="112">
</picture>

# notmycall

### Your coding agents make decisions you never see.

**With notmycall they ask the right person once, and everyone remembers the answer.**

[![CI](https://img.shields.io/github/actions/workflow/status/bbronek/notmycall/ci.yml?branch=main&style=flat-square&label=CI&labelColor=10151D)](https://github.com/bbronek/notmycall/actions/workflows/ci.yml)
[![Status: alpha](https://img.shields.io/badge/status-alpha-FFCB57?style=flat-square&labelColor=10151D)](#status)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/demo.png">
  <img src="assets/demo.gif" alt="A coding agent types a price into src/pricing/plans.ts and says: the ticket has no price, so I'll assume 11.90. It stops, deletes the guess and asks: how much is the family plan? Priya picks 14.90 a week on a local page, and the agent puts that in the code. A second agent asks for the price and gets the same answer at once. Then every other agent has it too." width="840">
</picture>

</div>

## Try it in a minute

```bash
git clone https://github.com/bbronek/notmycall.git "$HOME/.notmycall"
cd "$HOME/.notmycall"
npm ci
npm run demo
```

[Loaf](examples/loaf) is a made-up bakery, and you own its deliveries. An agent asks you one question, you answer it, and the next agent gets your answer without asking. You need Node.js 22 or newer and git. Your own repos are not read.

## Give this to your agent

Open your coding agent in your project and paste:

```text
Clone https://github.com/bbronek/notmycall to ~/.notmycall,
then follow its AGENTS-INSTALL.md to set up notmycall in this project.
```

It installs notmycall, checks that it works and tells you what changed. It commits nothing, and you need no account. [Read the steps](AGENTS-INSTALL.md) before you paste them if you like.

<details>
<summary><b>Or do it by hand</b></summary>

Once per machine, after the demo above:

```bash
cd "$HOME/.notmycall"
npm link
```

Then in each project:

```bash
notmycall init
notmycall doctor
```

`init` writes `NOTMYCALL.yml`, `.mcp.json`, a `decisions/` folder and a few rules in `AGENTS.md` (and in `CLAUDE.md` if you have one). Start a new agent session to load the tools. If something fails, see [Install and set up](docs/setup.md).

</details>

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/how-dark.svg">
  <img src="assets/how-light.svg" alt="One agent asks how much the family plan is. Priya decides once: 14.90 a week. Three other agents already know the answer." width="840">
</picture>

Think of CODEOWNERS, for decisions. `NOTMYCALL.yml` says who makes which call:

```yaml
areas:
  - { name: refunds,  owner: priya,  paths: ["src/refunds/**"] }
  - { name: pricing,  owner: priya,  paths: ["src/pricing/**"] }
  - { name: delivery, owner: sam,    paths: ["src/delivery/**"] }
  - { name: database, owner: jordan, paths: ["db/**"] }
```

notmycall adds rules to your repo. They tell the agent to stop before a choice that is not its own, such as a price the ticket leaves out, and to look for an answer. If there is none, it asks the owner, with options to pick from. It waits only when a wrong guess would be expensive. Otherwise it goes on, and the owner can still change the answer.

Every answer is a markdown file in your repo. Any agent that supports MCP can read it: Claude Code needs no extra setup, and there are [entries for Codex CLI, Cursor, Gemini CLI and others](docs/setup.md#set-up-your-agent).

## Why is it like this?

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/why-dark.svg">
  <img src="assets/why-light.svg" alt="A line of code refuses a refund while a loaf is baking. git blame says Alex wrote it. notmycall why says Priya decided it, and gives the reason: the flour is used, and nobody else can buy a loaf baked to order." width="840">
</picture>

Every codebase has a line nobody dares to touch. `git blame` tells you who wrote it. `why` tells you who decided it, and what they said:

```console
$ notmycall why src/refunds/policy.ts
Decisions that cover src/refunds/policy.ts:

2026-10-06-refund-loaf-oven   decided by priya on 2026-10-06
Q: Refund a loaf in the oven?
A: No, the flour is used
Note: We bake to order, so nobody else can buy it.

Latest commits behind src/refunds/policy.ts:
  1524444  2026-10-06  Alex  Refuse a refund while the loaf bakes   (2026-10-06-refund-loaf-oven)
```

Your agent can run it too, before it "fixes" that line. [More about why](docs/history.md#see-why-the-code-is-the-way-it-is)

## With your specs and ADRs

A spec says what to build. An ADR (architecture decision record) keeps a big technical decision and the reasons for it. Neither settles everything, and an agent finds the gaps when it reaches them in the code. That is where notmycall comes in. It works next to your specs and ADRs and does not replace them.

Say the spec of the family plan asks for a price and gives none. The agent asks Priya, who owns pricing. Her answer, 14.90 a week, becomes a file in `decisions/`, and the next agent finds it instead of asking her again. When the question names the spec as one of its paths, `why docs/specs/family-plan.md` shows the answer too.

notmycall does not read specs or ADRs on its own, and it never writes an answer back into them. Copy it there yourself if it belongs there. To let agents find an ADR before they ask, put its question and decision at the top:

```yaml
---
question: Where do we keep the job queue?
decision: In Postgres, with no message broker
decided_by: priya
decided_at: 2026-03-02
paths: [src/queue]
---
```

Then keep the ADR in `decisions/`, or set `decisions_dir: docs/adr` in `NOTMYCALL.yml`, and new answers go there too. If the top already has a `status`, as in MADR, make it `decided`. [How notmycall compares](docs/status.md#how-it-compares)

## What else it does

- **[A check before merge](docs/teams.md#check-decisions-before-merge).** Hold a pull request while one of its decisions waits for an answer.
- **[Agents that answer](docs/agent-deciders.md).** Let an agent answer first for a role. A named person confirms or overturns it.
- **[Slack and Discord](docs/chat.md).** Answer in chat. Slack is built in, and Discord goes through an MCP server your agent already has. Neither has been tried in a real workspace yet.

More: [teams and owners](docs/teams.md), [history and the local page](docs/history.md), [limits, security and roadmap](docs/status.md), [the protocol](PROTOCOL.md).

## Status

**Alpha. Use it with caution on a repo that matters.** The loop in the demo works and is tested on Linux, macOS and Windows. Commands and file formats will still change. Most agent setups besides Claude Code have not been tried yet. [What is tested](docs/status.md#what-is-tested) has the details.

Built with coding agents, directed by a person.

## Contribute

Contributors are welcome. The most useful thing today: try it with your agent and [tell us what happened](https://github.com/bbronek/notmycall/issues). To change the code, [CONTRIBUTING.md](CONTRIBUTING.md) takes you from a clone to a green test run in fifteen minutes.

Would you rather be asked? Star this repo. It takes a second and helps the next team find it.

## License

[MIT](LICENSE), for the code and for the protocol.
