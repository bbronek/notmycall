# Use it with a team

Alone, you decide everything. In a team, `NOTMYCALL.yml` says whose call each question is.

[Install notmycall](setup.md) and run `notmycall init` in the repo first.

## Say who decides

Name the people, the areas of the code they own, and the kinds of question each role decides:

```yaml
version: 1

people:
  priya: { name: Priya, email: priya@example.com, role: product }
  alex: { name: Alex, email: alex@example.com, role: tech-lead }

areas:
  - name: checkout
    paths: ["app/checkout/**"]
    owner: priya

roles:
  product: [scope, ux, copy, pricing]
  tech-lead: [architecture, db-schema, dependencies, security]

default: alex
```

Then ask who would decide something:

```console
$ notmycall who app/checkout/session.rb
priya decides, because priya owns checkout.

$ notmycall who app/checkout/session.rb --kind dependencies
alex decides, because tech-lead decides dependencies, wherever the code is.

$ notmycall who README.md
alex decides, because nothing claims this, so it goes to the default.
```

A role comes before an area: adding a library to checkout is still the tech lead's call.

Each question waits in one person's `notmycall inbox`. The tool knows who you are by your `email`, which must match `git config user.email`. `notmycall validate` checks the file after you edit it.

## Start from CODEOWNERS

If the repo has a CODEOWNERS file, you already wrote most of this down:

```console
$ notmycall init --from CODEOWNERS
Created NOTMYCALL.yml
Created AGENTS.md
Created .mcp.json
Created decisions/README.md
So that a person reviews every change to who decides and to the decisions, add these lines to .github/CODEOWNERS:
/NOTMYCALL.yml  @alex
/decisions/     @alex
Run notmycall doctor to check the setup.
```

Each rule becomes an area, and its first owner decides. As on GitHub, the last rule that matches a path wins.

Three things are left for you to add: each person's `email`, the roles, and the people behind each GitHub team, which the file marks.

## Ask once, for every agent

All agents in the repo share the `decisions/` folder. Codex already asked about guest emails. Now another agent asks the same thing in other words:

```console
$ notmycall ask "Do we keep a guest's email once the order is delivered?" --title "Guest email retention" --option "Keep it" --option "Delete it after 30 days" --path db/orders.sql
2026-11-24-guest-email   assumed on 2026-11-24
Q: Should guest orders keep the email address after delivery?
A: Delete it after 30 days

These may already answer your question. Use one, or ask again with --confirm-new.
```

Nobody is asked twice, and both agents work on the same answer.

## Check decisions before merge

`notmycall ci` lists what a branch left open. `ci --strict` fails until a person has answered and the code matches:

```console
$ notmycall ci
Decisions this branch added or changed since main:

Waiting for an answer:

2026-11-23-refund-window   assumed on 2026-11-23   waits for alex
Q: How long can a customer ask for a refund?
A: 14 days

$ notmycall answer 2026-11-23-refund-window 2
Recorded decisions/2026/11/2026-11-23-refund-window.md   decided by you
This overturns the assumption (option 1).
Once the code matches your answer, run notmycall resolve 2026-11-23-refund-window.

$ notmycall resolve 2026-11-23-refund-window
Closed the follow-up of decisions/2026/11/2026-11-23-refund-window.md.

$ notmycall ci --strict
Decisions this branch added or changed since main:

Answered outside Slack, so check these in the diff:

2026-11-23-refund-window   decided by alex on 2026-11-24
Q: How long can a customer ask for a refund?
A: 30 days
```

The last list is there because anyone who can commit could have written that answer. Review it like code. With Slack set up, `ci --verify` checks each Slack answer against the message it links to, and fails if they do not match.

**In your CI workflow,** check out the full history, [install notmycall from a clone](setup.md#install) and run `notmycall ci --strict --base <ref>` with the base of the pull request. This repo does the same in [`ci.yml`](../.github/workflows/ci.yml), in the job `decisions`.

**To require a decision** whenever an area changes, set `require_decision: true` on that area, or `ci.require_decisions: true` for all of them.

**To keep specs up to date,** set `ci.require_documented: true`. Then `ci` also fails while an answer is missing from [the spec or ADR it completes](specs-and-adrs.md#bring-the-answer-back).

Next: [answer from Slack or Discord](chat.md), or [let an agent answer first](agent-deciders.md).
