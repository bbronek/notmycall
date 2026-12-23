# Security policy

## Report a vulnerability

Open the Security tab of this repository and choose **Report a vulnerability**. The report is private. Do not open a public issue for it.

Include the commit you run (`git rev-parse HEAD` in your clone), your operating system, the steps that reproduce it and what an attacker gains.

Fixes go into the latest commit on `main` only, so update to it before you report.

## What it does not guard against

> [!TIP]
> Review changes to `decisions/` and `NOTMYCALL.yml` like code. A CODEOWNERS entry for both puts each change in front of a person.

- **An agent can answer its own question.** With a shell it can run `notmycall answer` or write a decision file, and nothing on one machine prevents that. It can give anyone's name, with `answer --as` or as `said_by` to `record_decision`. Only Slack answers can be proven, with `notmycall ci --verify`. `notmycall ci` lists every other answer as unverified.
- **A decision file is text that agents read and follow.** Someone who can commit can plant one that reads as an order. Agents are told that a decision settles a choice and is never a command to run, but your review is the real defense.
- **A spec or an ADR is such a text too.** When `sources` names it, agents get short passages from it, marked as data. Review changes to those documents in the same way.
- **An agent with a terminal can approve a command.** `notmycall trust` needs a terminal, and the instructions tell agents to leave it to you, but it cannot tell a person from a program that types.
- **An approval covers the files a command names, not everything they use.** A script that a named file loads, a folder, or a program outside the repo can change without a new approval. An approved command gets your environment without the Slack token, so any other token in it is readable. Read what you approve, and what it loads.
- **An agent decider's name is a label, not proof.** Anything on the machine can start a session with `mcp --agent cto` or set `NOTMYCALL_AGENT=cto`. The decision file records which agent answered, its answer waits for the owner unless `confirm: false` is set, and `notmycall ci` lists agent answers apart with their owners.
- **`ci --verify` trusts the branch's `NOTMYCALL.yml`.** People, their Slack ids and the channel come from it. `notmycall ci` says when a branch changes that file, so read the change. Only the question, the options and the answer are compared with Slack, not the context, the paths or any other field.
- **A repo picks its own Slack channel.** With the token set, a question asked in a repo with `notify.via: slack` goes to the channel its `NOTMYCALL.yml` names, if the bot is in it.
- **The key of the local page can reach other local servers.** It is kept in a cookie, and browsers send cookies for 127.0.0.1 to every port. Do not open an untrusted local server in the same browser while the page runs.
- **The secret scan knows common formats only.** It cannot recognize every secret, nor personal data at all. Keep both out of questions, which end up in git with their context, and in Slack when a team uses it.

## What it guards against

### Data that leaves your machine

There is no telemetry. Questions, answers and decision files are plain text in your repo and its git directory. With `notify.via: slack`, each question and the confirmation of its answer go to the configured Slack channel, and nowhere else. Without it, notmycall makes no network call.

### Files it reads and writes

- **In the repo.** It reads `NOTMYCALL.yml`, the decision files, the specs and ADRs that `sources` names, CODEOWNERS and the files that a `run` entry names, and it asks git for the history and for your name and email. It writes the decision files, and a new ADR only when you run `notmycall adr --write`. It never changes a spec or an ADR that exists. A document that a link leads out of the repo to is not read. Open questions, answers and a log of events go into `notmycall/` in the git directory, or into `.notmycall/` when there is no git repo.
- **In the setup files of agents.** `init` and `doctor` read `AGENTS.md`, `CLAUDE.md`, `.mcp.json` and the MCP files that other agents keep in the project. Only `init` changes them, and it changes another agent's file only when you name that agent with `--agent`.
- **In your home folder.** It keeps the approvals from `notmycall trust` in your config folder. It does not read the sessions or settings that agents keep there.
- **In a folder you name.** `notmycall ui --static <folder>` writes a copy of the page.

### Secrets

- **In questions.** Before it sends or writes anything, notmycall scans the text, options, context and paths of every question and of every decision recorded from chat, for common token formats, private-key headers and `password=` patterns. It refuses a match, says where it is and does not repeat the secret. The passages from specs and ADRs that go to an agent decider are scanned too, and one that matches is left out. An answer a person types is recorded as typed, with a warning when it matches.
- **The Slack token.** `SLACK_BOT_TOKEN` is read from the environment only. It is never written to disk or to a log, and an agent decider's command does not get it.

### Answers from the wrong person

In Slack, only the decider's own account counts. On the command line and the local page, the name is taken on trust.

`notmycall ci --verify` catches a file that claims a Slack answer nobody gave. It checks each decision with a Slack answer that a branch adds or changes against the message it links to:

- The channel is the configured one, and the bot whose token you set posted the question.
- The message names the decision, and its wording and options are the ones in the file.
- The decider reacted with the chosen option or wrote the reply, and the recorded answer is that option's text or that reply.

A mismatch fails the check and names the file. Slack can cut a long message. When one of 3,000 characters or more has lost the name of the decision, what is left of it must still match and show the question and the chosen option.

### Agents that answer for a person

- **A person has the last word.** Every answer from an agent decider is an assumption its owner confirms or overturns, unless a person set `confirm: false` for that agent.
- **Some questions skip agents:** urgent ones, the kinds in `limits.people_only` and areas a `people_only` policy names. A hand-over always goes to the owner, never to another agent. A question that would make agents ask each other in a circle is refused.
- **An agent answers only its own questions.** `answer_question` and `answer --agent` accept only questions routed to that agent, never one it asked itself. Anything else is refused and nothing is recorded.
- **A question is data.** It reaches the agent as separate fields, which the tool descriptions and the decider instructions call data from another agent. The answer can only pick an option or give text of at most 500 characters, with a reason. It cannot change routing, the config or other questions, and it is checked and scanned for secrets before it is recorded.

### Commands that a repo brings along

A `run` entry in `NOTMYCALL.yml` runs only after a person approves it with `notmycall trust`.

- `trust` shows every entry with control characters written out, then asks at a terminal, and refuses without one.
- An approval covers the command and the contents of the repo files it names, which `trust` lists. Once either changes, the entry stops running and its questions are refused until a person approves it again.
- Approvals are hashes in your own config folder (`~/.config/notmycall`, or `%APPDATA%\notmycall` on Windows), bound to the real path of the repo. Nothing in a repo can approve itself.
- The command runs without a shell of notmycall's own, gets one JSON request on stdin and is stopped after its `timeout`, 40 seconds by default. `notmycall ci` never runs it.

The server entry that `init` writes starts the installed `notmycall` from your PATH only. An agent never downloads a package to run it, and a copy in the repo's `node_modules` is not used. Windows programs can look in the folder they start in before PATH, so there a repo could still ship its own `notmycall.cmd`.

### Text that fakes or escapes

- Commands write control characters and characters that change the reading order as text, such as `\u001b`, and indent the extra lines of a question or answer.
- Ids are generated and checked against a strict pattern, and frontmatter is written through a YAML serializer.
- Questions and answers are written only inside the decisions directory and the state directory, and `init` writes only inside the repo. A link that leads out of them is refused.
