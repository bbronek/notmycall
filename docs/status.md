# Status, limits and roadmap

notmycall is alpha. The loop from a question to an answer in git works today. Some other parts have run only in automated tests.

- **Things will break before 1.0.** Commands, `NOTMYCALL.yml`, decision files and [the protocol](../PROTOCOL.md) can all still change.
- **You run it from a clone.** To update, you pull and build, as [Install and set up](setup.md#fix-update-or-remove) shows.
- **Your decisions are plain files in git.** You can read, review and revert each one, and notmycall commits nothing unless you ask it to.

## What is tested

The test suite runs on Linux, macOS and Windows. It also runs the commands shown in the README and in these pages and compares what they print.

| Part | Covered by tests | Not tried yet |
| --- | --- | --- |
| Command line, routing, decision files, `ci`, local page | Yes | |
| MCP server | Yes, and used with Claude Code | [The other agents](setup.md#set-up-your-agent) |
| [Specs and ADRs](specs-and-adrs.md) | With sample documents in the formats of spec-kit, adr-tools and MADR | A real project that works from specs |
| Slack, built in | With a fake Slack client | A real workspace, the Slack mobile app |
| Slack or Discord through your agent | Only notmycall's half | A real chat server |
| [Agents that answer](agent-deciders.md) | With stand-ins for the agents | A real agent |

If you try something from the last column, please [say how it went](https://github.com/bbronek/notmycall/issues).

## What it cannot do

- **It cannot make an agent ask.** `init` writes rules for agents, and rules are not enforcement. An agent that does not notice it is guessing will not ask.
- **It can miss an earlier decision.** It searches by words, paths and kind, not with a model, so a question worded very differently may not match. The same goes for [specs and ADRs](specs-and-adrs.md#what-it-cannot-do).
- **It does not write your specs and ADRs.** It says which line an answer belongs to, and a person or an agent adds it.
- **It does not notify you without Slack.** Questions wait until someone runs `notmycall inbox` or opens the page.
- **It does not control what an agent does.** It approves, blocks and sandboxes nothing.
- **It has no hosted service.** Everything runs on your machines and in your repo.

## Security

notmycall runs in your repo. It needs no account and makes no network call unless you turn on Slack, and then it talks only to Slack. It does not read the sessions of your agents.

It also has real gaps: an agent with a shell can answer its own question, and someone who can commit can plant a decision. So review `decisions/` and `NOTMYCALL.yml` like code. [SECURITY.md](../SECURITY.md) lists the files it reads and writes, what it guards against, what it does not, and how to report a vulnerability privately.

## How it compares

| Tool | What it does | What notmycall does differently |
| --- | --- | --- |
| Question prompts built into an agent, such as AskUserQuestion in Claude Code or MCP elicitation | Ask the person in that session | Asks whoever owns that part of the code, and keeps the answer after the session |
| Ask-a-human MCP servers | Ask one configured person or channel, and wait a few minutes | Picks the person by area and role, waits as long as it takes, and keeps answers in git |
| Slack-native agents | Work and ask in a chat thread | Keeps the record in the repo, works with any agent that supports MCP, and needs no chat |
| Decision records, such as adr-tools and MADR | Keep decisions that people write | Has agents read them before they act, and drafts a new one from an answer |
| Spec-driven development, such as spec-kit, OpenSpec and Kiro | Has an agent write a spec, a plan and tasks, and build from them | Sends what the spec leaves open to its owner, and tracks the answer until the spec has it |
| Approval layers | Approve or deny an agent's tool calls | Is about questions, not permissions |

## An open protocol

Another tool, in any language, can read and write the same files, next to notmycall or instead of it. [PROTOCOL.md](../PROTOCOL.md) says how, [`schema/`](../schema) has the JSON Schemas, and [`conformance/`](../conformance/README.md) has test cases to run it against. All of it is under the same MIT license as the code.

## Roadmap

None of this is built yet. If you want to build one of these, open an issue first so we can agree on its shape.

1. **A Claude Code plugin.**
2. **Release 0.2: customizing and pull requests.** Replace any default, sentence, policy or delivery path from the config, a template or a command, with no fork. A GitHub Action keeps one comment on each pull request with its open decisions.
3. **Release 0.3: an organization file and sources outside the repo.** Repos can share one organization file, and a wiki can settle a question as [specs and ADRs](specs-and-adrs.md) do today.
