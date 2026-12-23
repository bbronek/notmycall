# The notmycall protocol, version 0.1

This is for people who build a tool that works in the same repository as notmycall, or replaces it. To use notmycall itself, start with the [README](README.md).

The protocol has three parts:

- [`NOTMYCALL.yml`](#notmycallyml) names the people who decide, and what each of them decides.
- [Decision files](#decision-files) record one question and its answer each, as Markdown committed with the code.
- [Five MCP tools](#the-mcp-tools) let an agent find a decision, ask the right person and record an answer.

The JSON Schemas in [`schema/`](schema/) and the fixtures in [`conformance/`](conformance/) belong to this version.

The key words MUST, MUST NOT, SHOULD and MAY are used as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119), and only where two implementations could differ. Text that describes what notmycall does, rather than what every implementation does, says so.

## Versions

This is version 0.1 of the text. It covers `version: 1` of `NOTMYCALL.yml`, decision files, which carry no version of their own, and the five tools.

The version of the text changes with every revision. `version` in `NOTMYCALL.yml` changes only when an old file would be read differently, so a revision that only adds keys keeps `version: 1`. An earlier reader refuses a file that uses such a key, because every key it does not know is an error.

## YAML

Both files are YAML 1.2, read with the core schema. `yes`, `no`, `on` and `off` are text, and so are dates and times. A key that appears twice in one mapping makes the YAML invalid.

## NOTMYCALL.yml

### Where it is

A reader looks in the working directory, then in each directory above it, up to the root of the repository. In each directory it checks these names in order, and the first file it finds wins:

1. `NOTMYCALL.yml`
2. `NOTMYCALL.yaml`
3. `.github/NOTMYCALL.yml`
4. `.github/NOTMYCALL.yaml`
5. `docs/NOTMYCALL.yml`
6. `docs/NOTMYCALL.yaml`

The root of the repository is the nearest directory that holds `.git`, or the working directory outside git.

Without a file, one person decides everything. notmycall names that person after `git config user.name`, or `me` when it is unset.

### Example

```yaml
version: 1

people:
  priya:
    name: Priya Patel
    email: priya@example.com
    role: product
    slack: U012ABCDEF
  sam:
    role: product
    slack: U078MNOPQR
  alex:
    role: tech-lead
    slack: U045GHIJKL

areas:
  - name: checkout
    paths: ["app/checkout/**", "app/models/order*.rb"]
    owner: priya
  - name: search
    paths: ["app/search/**"]
    owner: sam

roles:
  product: [scope, ux, copy, pricing]
  tech-lead: [architecture, db-schema, dependencies, security]

default: alex

notify:
  via: slack
  slack:
    channel: C0123456789

priorities:
  blocking: { wait: 45s }

fallback:
  mode: assume
  after: 24h
  never_assume: [security, pricing, db-schema]

limits:
  open_per_decider: 5
  allow_urgent: true

x-team: payments
```

### Keys

Only `people` and `default` are required.

| Key | Value |
| --- | --- |
| `version` | `1`, which is also the default. |
| `people` | A map from person key to [person](#people-and-roles). |
| `default` | A person key: who decides what nothing else claims. |
| `areas` | A list of [areas](#areas-and-globs). |
| `roles` | A map from role name to the list of kinds the role decides. Kinds match `^[a-z0-9-]+$`. |
| `agents` | A map from agent key to [agent decider](#agents). |
| `policies` | A list of [policies](#policies). |
| `notify` | `via` is `local`, the default, or `slack`. With `slack`, `slack.channel` is a channel ID matching `^[CG][A-Z0-9]+$`. |
| `priorities` | For each of `fyi`, `can-wait`, `blocking` and `urgent`: `wait`, a duration. Only `blocking` and `urgent` wait, so it has no effect on the other two. `fyi` may also have `file`, `true` by default, which says whether an `fyi` question gets its decision file at once. |
| `fallback` | `mode` is `assume`, the default, or `wait`. `after` is a duration, `24h` by default. `never_assume` is a list of kinds, empty by default. |
| `limits` | `open_per_decider`, a whole number of at least 1, `5` by default. `allow_urgent`, `true` by default. `people_only`, a list of kinds that agent deciders never answer, `fallback.never_assume` by default. |
| `ci` | `require_decisions` and `require_documented`, each `true` or `false`, `false` by default. See [Decisions a branch needs](#decisions-a-branch-needs) and [Origin](#origin). |
| `sources` | `adrs` and `specs`, each a list of at least one [glob](#areas-and-globs). See [Sources](#sources). |
| `decisions_dir` | The folder of decision files, relative to the root of the repository, `decisions` by default. It is not absolute, and once normalized, with `\` read as `/`, its first segment is not `..`. |

A duration is a whole number followed by `s`, `m`, `h` or `d`, such as `45s` or `2d`.

#### People and roles

A person key matches `^[a-z0-9][a-z0-9_-]*$`. A person may have `name`, `email`, `github`, `slack`, `role` and `roles` (a list), all text. They hold the role named by `role` and every role listed in `roles`.

#### Areas and globs

An area has a `name`, an `owner`, which is a person key, and `paths`, a list of at least one glob. It may have `require_decision`, `true` or `false`. See [Decisions a branch needs](#decisions-a-branch-needs).

Globs are matched against paths relative to the root of the repository, with `/` as the separator. A reader turns every `\` in a question's paths into `/` before matching.

- `*` matches within one path segment, and `**` matches any number of segments. `?`, `[...]` and `{a,b}` are defined too.
- A glob matches dotfiles.
- A glob never matches on the file name alone: `*.rb` matches `cart.rb` but not `app/cart.rb`.
- A leading `!` and extended globs such as `+(a|b)` are not defined in this version.
- A reader MAY refuse a glob with more than four `*` or `**`, as notmycall does, because matching one can take very long.

notmycall matches with [picomatch](https://github.com/micromatch/picomatch).

#### Agents

An agent decider answers questions for the roles it holds, under a person accountable for its answers. Its key follows the rule for person keys.

| Key | Value | Default |
| --- | --- | --- |
| `owner` | Required. A person key. | |
| `roles` | Required. A list of at least one role. | |
| `name` | The agent's name. | |
| `run` | A command, as a list of at least one argument. Without it, the agent answers from its own session over MCP. | |
| `confirm` | `true` or `false`. | `true` |
| `confidence_min` | A number from 0 to 1. | `0.7` |
| `max_priority` | A priority. | `blocking` |
| `answer_within` | A duration. | `10m` |
| `timeout` | A duration. | `40s` |
| `max_open` | A whole number of at least 1. | `limits.open_per_decider` |
| `max_per_day` | A whole number of at least 1. | `50` |

#### Policies

A policy is about one class of question. Its `match` has any of `kind`, a kind, `area`, the `name` of an area, and `paths`, a list of at least one glob. A policy matches a question when every field of its `match` holds: the question has that kind, falls in that area, and has a path that one of the globs matches.

It may have `people_only`, `true` or `false`. With `true`, agent deciders never answer the questions it matches. Every other key of a policy, such as `priority_min`, is reserved.

#### Sources

`sources` names the team's own documents that settle choices, as decision files do: architecture decision records under `adrs`, and specifications under `specs`. Each is a list of at least one glob, relative to the root of the repository. A glob does not start with `/` or `!`, and has no segment `..`.

```yaml
people:
  priya: { role: product }

default: priya

sources:
  adrs: ["docs/adr/*.md"]
  specs: ["specs/*/spec.md"]
```

- A document is a file that one of the globs matches and whose name ends in `.md`. A file that both lists match is an ADR.
- A [decision file](#decision-files) is never a document, so `decisions_dir` and a folder of ADRs can be the same.
- Among ADRs, a reader skips `README.md`, `index.md` and any file whose name has the word `template`.
- A reader MUST NOT read a document through a link that leads out of the repository, and MUST NOT change a document.

A reader takes an ADR as people write it, with no field of its own to add:

| Part | Where it is |
| --- | --- |
| Title | The first heading of level 1, without a number in front, such as `3.` or `ADR-0003:`. |
| Status | `status` in the frontmatter, a line `Status:` above the first section, or the section `Status`. |
| Date | `date` in the frontmatter, or a line `Date:` above the first section. |
| Decision | The section `Decision` or `Decision Outcome`. |

The status is one of these, and case does not matter:

| Status | Words that mean it | What it settles |
| --- | --- | --- |
| `accepted` | accepted, active, adopted, agreed, approved, decided, implemented, or no status at all | Its choice, until a person changes it. |
| `proposed` | proposed, proposal, draft, open, pending, review, discussion, rfc, wip | Nothing yet. |
| `superseded` | superseded, superceded, replaced | Nothing any more. |
| `deprecated` | deprecated, obsolete, retired | Nothing any more. |
| `rejected` | rejected, abandoned, declined, withdrawn | Nothing. |

The word that comes first counts, except that `superseded` counts anywhere. An ADR with another status, no title or no text in its decision section is unreadable. A tool that checks the repository MUST report it, and MUST NOT take it for accepted.

A specification is any Markdown file. It settles what its text says, section by section.

### Validation

A reader MUST refuse a file that breaks one of these rules. It SHOULD report every problem at once, each with its place in the file. A problem about two entries is reported at the later one, and a missing key at the place where it belongs.

- Every key is one named above. An unknown key is an error, so that a typo is not silently ignored.
- `owner` and `default` are keys under `people`.
- No two areas have the same `name`.
- When `people` is present, every role under `roles` is held by at least one person or agent.
- No key is under both `people` and `agents`, and every role of an agent is a role under `roles`.
- The `area` of a policy's `match` is the `name` of an area.
- An agent has `timeout` only with `run`, and `answer_within` only without it.
- A kind belongs to one role only.
- With `notify.via: slack`, every person has `slack`, and `notify.slack.channel` is set.

A key that starts with `x-` belongs to the team that wrote it. It is allowed at any depth, and a reader MUST accept it and otherwise ignore it. So a person key or a role name cannot start with `x-`: it would be ignored.

[`schema/notmycall.v1.json`](schema/notmycall.v1.json) checks the shape of the file, not the rules that compare one part of it with another. The fixtures in [`conformance/config/`](conformance/config/) cover those.

### Reserved keys

These keys belong to version 1, but this text does not specify them. A reader MUST refuse a file that uses one, because ignoring part of a config would route questions in a way its authors did not write:

- `settings`
- `templates`
- `hooks`
- `extends`
- `notify.run`
- `priorities.aliases`
- `people.<key>.language`
- `people.<key>.brief`

The value `command` for `notify.via` is reserved too.

## Routing

A route says who decides a question, and why. It depends only on `NOTMYCALL.yml` and on the question: its `kind`, its `paths`, its priority and who asked it. The question may have no kind, no paths, or neither.

Authority comes before ownership. When a role decides the kind of the question, a person holding that role decides, and the area only picks among them.

1. **Area.** The area whose globs match the most paths matches. On a tie, the area later in the file wins, as in CODEOWNERS. A question without paths matches no area.
2. **Role.** The role that lists the kind. A kind that no role lists counts as no kind. The holders of the role are the people who hold it, in the order of `people`.
3. **Decider.** The first of these that applies:
   1. A role decides the kind, an area matched, and its owner holds the role: the owner.
   2. A role decides the kind: its first holder, or, when only agents hold the role, the owner of the first of them in the order of `agents`.
   3. An area matched: its owner.
   4. Otherwise: the person in `default`.
4. **Agent.** The first agent, in the order of `agents`, that holds the role that decides the kind and whose `owner` is the decider of step 3 answers first for that person. Only this agent is considered. When it does not answer, the decider answers without an agent.

The agent of step 4 does not answer a question:

- that is for people only: `limits.people_only` lists its kind, or a policy with `people_only: true` matches it. `limits.people_only` applies first and policies after it in file order, so a later policy with `people_only: false` gives a question back to agents;
- whose priority comes after the agent's `max_priority` in the order `fyi`, `can-wait`, `blocking`, `urgent`;
- that it asked itself, which is one whose `asked_by` is its key.

### Why

Every route carries `matched_by`, which is `role+area`, `role`, `area` or `default`, and a sentence that says why. An implementation that explains routes in English SHOULD use these sentences, because the routing fixtures compare them exactly:

| Rule | `matched_by` | Sentence |
| --- | --- | --- |
| 3.1 | `role+area` | `{role} decides {kind}, and {person} owns {area}` |
| 3.2, an area matched | `role` | `{role} decides {kind}, wherever the code is` |
| 3.2, no area matched | `role` | `{role} decides {kind}, and {person} is first with that role` |
| 3.2, only agents hold the role | `role` | `{role} decides {kind}, and {person} is accountable for {agent}` |
| 3.3 | `area` | `{person} owns {area}` |
| 3.4 | `default` | `nothing claims this, so it goes to the default` |
| 4, after 3.1 | `role+area` | `{role} decides {kind}, {person} owns {area}, and {agent} answers first for {person}` |
| 4, after 3.2 | `role` | `{role} decides {kind}, and {agent} answers first for {person}` |

When the question has a kind that no role lists, a second sentence wraps the one above: `no role decides {kind}, and {because}`.

When an agent holds the role for the decider but does not answer, the sentence goes on to say why, after any of the sentences above. `{person}` is whoever decides:

| The agent does not answer because of | Sentence |
| --- | --- |
| a kind for people only, by `limits.people_only` or by a policy that matches the kind alone | `{because}. {kind} is for people only, so {person} answers without {agent}.` |
| a policy that matches an area | `{because}. {area} is for people only, so {person} answers without {agent}.` |
| any other policy | `{because}. A policy keeps this question for people, so {person} answers without {agent}.` |
| a priority above its `max_priority` | `{because}. {priority} questions go past {agent} to {person}.` |
| a question it asked | `{because}. {agent} asked this, so {person} answers it.` |

### Example routes

These are the routes of the example file above:

| Paths | Kind | Decider | Sentence |
| --- | --- | --- | --- |
| `app/checkout/cart.rb` | `scope` | priya | product decides scope, and priya owns checkout |
| `app/search/query.rb` | `scope` | sam | product decides scope, and sam owns search |
| `app/checkout/cart.rb` | `dependencies` | alex | tech-lead decides dependencies, wherever the code is |
| `app/checkout/cart.rb` | none | priya | priya owns checkout |
| `app\checkout\cart.rb` | none | priya | priya owns checkout |
| `lib/tasks/cleanup.rake` | none | alex | nothing claims this, so it goes to the default |
| none | `pricing` | priya | product decides pricing, and priya is first with that role |
| none | `legal` | alex | no role decides legal, and nothing claims this, so it goes to the default |

## Priorities

The priority says when the decision is needed, and so what the asking agent does until then. It is `can-wait` when the asker names none.

| Priority | The decision is needed | Until then, the agent | Decision file at once | Waits inside the call |
| --- | --- | --- | --- | --- |
| `fyi` | never: a person may change it later | proceeds on its recommendation | `assumed`, awaiting nobody, unless it is a note | no |
| `can-wait` | before merge | proceeds on its recommendation, or works on something else without one | `assumed` and awaiting the decider, when there is a recommendation | no |
| `blocking` | before this task continues | stops this task, and may work on others | none until answered | 45 seconds |
| `urgent` | now: production, money or a deadline today is at risk | stops this task | none until answered | 45 seconds |

The times are the defaults, and `wait` under `priorities` changes them.

- **`fyi`** questions MUST have a recommendation.
- **`urgent`** questions MUST say why in `why_urgent`. With `limits.allow_urgent: false`, an implementation MUST refuse them, and the agent asks again as `blocking`.
- **`can-wait`** questions are limited: a decider has at most `limits.open_per_decider` of them open, 5 by default. An implementation MUST refuse the next one with the reason `limit`, and the agent then batches its questions or records an `fyi` assumption. The other priorities do not count and are never refused by this limit.

Options are numbered from 1 wherever a person or an agent sees them: in tool inputs, on the command line and in decision files. A recommendation is the number of an option, or the answer the agent would assume. A text that equals an option, once trimmed and lowercased, is that option.

### fyi notes

With `file: false` under `priorities.fyi`, an `fyi` question is a note. It gets no decision file and stays an open question for its decider:

- The agent proceeds on its recommendation, and `ask_decider` and `check_decision` return the note as `assumed`, without `file`.
- The ask-once guard finds it, `check_decision` lists it, and it can be withdrawn like any open question. It never falls back.
- The decider answers it like any open question. The answer is written as a `decided` decision file, with `assumed_option` and `overturned` as for an answered `assumed` decision.

### When nobody answers

- **The fallback.** When a `blocking` or `urgent` question has waited `fallback.after` since it was asked, 24 hours by default, its recommendation becomes the answer: an `assumed` decision file with `timed_out: true`, awaiting the decider, and the agent may proceed. The question keeps waiting for a person when `fallback.mode` is `wait`, when it has no recommendation, or when its kind is in `never_assume`.
- **Deferring.** A decider who cannot decide yet may defer the question with a reason. A deferred question does not fall back.

How often an implementation checks these clocks is up to it. notmycall checks them at the start of a tool call, at most once every 15 seconds, every minute while its server runs with a `blocking` or `urgent` question open, and whenever someone runs `notmycall sync`.

## Decision files

### Where they are

A reader reads every file whose name ends in `.md` in `decisions_dir` and in every folder below it. It skips files and folders whose names start with `.`, and reads [the yearly archives](#the-yearly-archive) as archives. Any other file in the archive folder is read like any other decision file.

A writer puts a new decision in `<decisions_dir>/<YYYY>/<MM>/<id>.md`, where `YYYY` and `MM` are the year and month its id starts with. It rewrites an existing file where it is, so files in a folder a team chose keep working.

The id of a decision is its file name without `.md`:

- An id is unique across the folder and its archives. When a file and an archive record have the same id, the file is the decision. When two files have the same name, which one is the decision is not defined.
- A file whose name is not a valid id is still read, with its name as its id.
- A decision keeps its id when its file moves. A tool that compares two versions of a repository SHOULD match decisions by id, not by path, so that a move does not read as one decision removed and another added.

### Frontmatter

A decision file starts with frontmatter: a line holding `---`, a YAML mapping, and another line holding `---`. A reader MUST accept a byte order mark before the first line and CRLF line endings.

The frontmatter is the record. The Markdown after it is written for people and MUST NOT be read as part of the record.

A file is a decision when its frontmatter holds `question` and `decision`. Any other file, such as a README, a file without frontmatter or one whose frontmatter is not a valid YAML mapping, is not a decision, and a reader MUST skip it.

```markdown
---
id: 2026-11-24-guest-checkout
status: decided
title: Guest checkout
question: Should guests be able to check out without an account?
decision: No, account required
note: B2B only, we need the VAT ID.
decided_by: priya
decided_at: 2026-11-24T10:24:10Z
via: inbox
kind: scope
areas: [checkout]
paths: [app/checkout/cart.rb]
priority: can-wait
asked_by: agent-1
asked_at: 2026-11-24T10:09:41Z
options:
  - Yes, email only
  - No, account required
chosen_option: 2
assumed_option: 1
overturned: true
follow_up: open
context: The cart requires a signed-in user today.
---

# Guest checkout

Should guests be able to check out without an account?

**Decision:** No, account required
Decided by priya on 2026-11-24 via the inbox. Kind: scope. Area: checkout.

## Options

1. Yes, email only (the agent assumed this)
2. No, account required (chosen)

## Note from priya

B2B only, we need the VAT ID.

## Context from the agent

The cart requires a signed-in user today.
```

### Fields

Only `question` and `decision` are needed. A file with nothing else was decided by `unknown`, via `file`, when the file last changed.

| Field | Value | When it is missing |
| --- | --- | --- |
| `id` | The id. A reader takes the id from the file name, so this field is for people. | |
| `status` | `assumed`, `decided` or `superseded`. | `decided` |
| `title` | Two to five words naming the decision. | |
| `question` | The question, as text. | Not a decision |
| `decision` | The answer, as text. | Not a decision |
| `options` | The answers the asker offered, a list of text. | |
| `chosen_option` | The number of the option the decider chose, counting from 1. | |
| `custom_answer` | `true` when the decider wrote an answer of their own instead of choosing an option. | |
| `assumed_option` | The number of the option the agent assumed, counting from 1. | |
| `overturned` | `true` when the decider's answer differs from the agent's assumption. | |
| `timed_out` | `true` when the assumption was recorded because nobody answered in time. | |
| `follow_up` | `open` while the code does not yet match an answer that overturned an assumption, then `done`. | |
| `awaiting` | The person key the agent waits on while the decision is `assumed`. | |
| `decided_by` | A person key, `agent` for an assumption, or an identifier the transport gave. | `unknown` |
| `decided_at` | The moment of the answer, in ISO 8601. | The file's last modification |
| `via` | How the answer was given, as listed below. | `file` |
| `evidence` | A link to the message that holds the answer. | |
| `accountable` | The person key of the owner, when an agent decider or a source answered. | |
| `assumed_by` | The key of the agent decider whose answer the decision holds, or held until its owner answered. Absent when the asking agent assumed it. | |
| `reason` | The agent decider's reason for its answer, in one sentence. | |
| `confidence` | The agent decider's confidence in its answer, a number from 0 to 1. | |
| `model` | The model the agent decider said it runs on. Nothing checks it. | |
| `kind` | The kind of the question, matching `^[a-z0-9-]+$`. | |
| `areas` | The names of the areas the question is about. | |
| `paths` | The files the question is about, relative to the root of the repository, with `/` as the separator. | |
| `origin` | The place in a document that the decision completes. See [Origin](#origin). | |
| `documented` | `true` once a person said that the document at `origin` needs no link to the decision. | |
| `priority` | `fyi`, `can-wait`, `blocking` or `urgent`. | |
| `asked_by` | The label of the agent that asked. | |
| `asked_at` | The moment of the question, in ISO 8601. | |
| `review_after` | A date after which the decision should be confirmed again before anyone relies on it. | |
| `supersedes` | The id of the decision this one reopened. | |
| `superseded_by` | The id of the decision that replaced this one. | |
| `note` | What the decider added in their own words. | |
| `context` | What the asker found and why it matters. | |

A reader checks only the type of each field and, where the table lists values, the value:

- It MUST treat a field whose value has the wrong type, or is not one of the listed values, as missing, so that a slip in a hand-written file costs that field only.
- The exception is `via`: a reader keeps a `via` it does not know as written, and trusts it no more than `file`.
- A `question` or `decision` written as a number or as `true` or `false` is read as text.
- A value that breaks a pattern or a date format, such as `kind: DB`, is kept as written.

[`schema/decision.v1.json`](schema/decision.v1.json) is stricter. It fails all of these, so that an editor shows the slip.

The values of `status` and `priority` are closed in this version. A reader treats a value it does not know as missing, so a new value needs a new major version of the protocol.

### Status

- **`assumed`**: an agent chose, and wrote its choice down so a person can confirm or change it.
- **`decided`**: a person chose.
- **`superseded`**: a newer decision replaced this one, and `superseded_by` names it. The file stays, so the history stays.

An `assumed` decision says who assumed it:

| Field | The asking agent assumed it | An agent decider answered |
| --- | --- | --- |
| `decided_by` | `agent` | The agent decider |
| `via` | `agent` | `agent-decider` |
| `assumed_by` | | The agent decider |
| `accountable` | | The person accountable for the answer |
| `awaiting` | The person asked, if anyone | The person who confirms the answer |
| `decided_at` | Equals `asked_at` | |
| `assumed_option` | The option assumed, if it was one | |

### Origin

A question often comes up because a specification or an ADR is silent. `origin` names that document, so the answer stays tied to it. It is one of these, with the path relative to the root of the repository and `/` as the separator:

| Form | Meaning |
| --- | --- |
| `docs/specs/returns.md` | The document |
| `docs/specs/returns.md#fees` | The section with this heading, written as the anchor GitHub gives it |
| `docs/specs/returns.md:41` | The line, as the document was when the question was asked |

The document does not have to be one of the [sources](#sources). It can move or go later, so a reader MUST accept an `origin` that leads nowhere.

A `decided` decision with an `origin` is not in its document yet, until one of these holds:

- The document holds the id of the decision, with no letter, digit, `_` or `-` right before or after it. An id that does not start with a date counts only as a file name, with `.md`.
- `documented` is `true`. Only a person sets it. A writer removes it when the answer changes.

This is apart from `follow_up`, which is about the code. A tool SHOULD list the answers that are not in their document yet, and MUST NOT write into the document by itself. `ci.require_documented: true` fails a branch that adds or changes such a decision.

### How an answer was given

| `via` | Meaning |
| --- | --- |
| `slack-reaction` | The decider reacted to the question in Slack with the number of an option. |
| `slack-reply` | The decider replied to the question in Slack. |
| `inbox` | The decider answered from the command line. |
| `chat` | A person said it in a conversation with an agent, and the agent recorded it. |
| `agent` | The agent assumed it. |
| `file` | Someone wrote the file by hand. |
| `agent-decider` | An agent that decides for a role answered, under an accountable person. |
| `source` | Reserved for an answer taken from a knowledge source, under an accountable person. |

Only the two Slack values carry `evidence` that a tool can check against the message it links to. Every other value is as trustworthy as the commit that wrote the file.

### Answers

When a person answers an `assumed` decision, a writer rewrites the file:

- `status` becomes `decided`, and `awaiting` is removed.
- `chosen_option` names the option chosen, or `custom_answer: true` marks an answer in the decider's own words, which go into `decision`. A text that equals an option, once trimmed and lowercased, chooses that option.
- `assumed_option`, `assumed_by`, `reason`, `confidence` and `model` stay.
- `overturned` says whether the answer overturns the assumption. If it does, `follow_up` becomes `open`.

An answer overturns the assumption when the decider chose another option than the one assumed, or answered in their own words where an option was assumed. When neither is an option, it does so when the two texts differ once trimmed and lowercased.

A later answer to a `decided` decision rewrites it again, and opens the follow-up when the choice changed.

A writer that marks a decision as replaced changes only `status` and `superseded_by` in its frontmatter, and keeps the rest of the file as it was.

### Keys this version does not know

Files written by a later version survive an earlier one through two rules. A writer that rewrites a decision file MUST keep every field it does not know, with its value, and SHOULD write such fields after the ones it knows. It MUST write a `via` it does not know back unchanged. notmycall writes the fields it knows in the order of the table above.

### Ids

A new decision gets the id `YYYY-MM-DD-slug`, where the date is the day of the question in UTC. The slug is made like this:

1. Take the `title` when the asker gave one, or else the question.
2. Decompose the text (Unicode NFKD), drop the combining marks and lowercase it. Replace `æ`, `ð`, `đ`, `ħ`, `ı`, `ł`, `ø`, `œ`, `ß` and `þ` with `ae`, `d`, `d`, `h`, `i`, `l`, `o`, `oe`, `ss` and `th`. Every other character outside `a` to `z` and `0` to `9` separates words.
3. From a question, drop these stop words: a, an, and, are, as, at, be, been, but, by, can, could, did, do, does, for, from, how, i, if, in, into, is, it, may, no, not, of, on, or, shall, should, that, the, then, there, these, this, those, to, was, we, were, what, when, where, which, who, why, will, with, would, yes, you. A title keeps every word.
4. Join up to six words with `-`. The first word is cut to 50 characters, and each later word is added only while the slug stays within 50 characters.
5. An empty slug becomes `decision`.

When a decision or an open question already has that id, the writer appends `-2`, then `-3`, and so on. Every id a writer makes matches `^[a-z0-9][a-z0-9-]*$`. [`conformance/ids.json`](conformance/ids.json) lists questions with the ids they must get.

A writer MUST create the file of a new decision only if no file has its name yet, so that two agents asking at once get two ids. It SHOULD write each file under a temporary name and rename it into place, so that no reader sees half a file.

### The yearly archive

A repository may keep old decisions in one file per year, `<decisions_dir>/archive/<YYYY>.md`. A file in that folder is an archive only when its name is four digits and `.md`. [`conformance/decisions/archive/2025.md`](conformance/decisions/archive/2025.md) is an example.

The frontmatter holds `archive`, the year as a number, and `decisions`, a list of records. A record has the fields of a decision file, and `id` is required. The Markdown after the frontmatter is written for people, and a reader MUST NOT read it as part of the record.

A reader reads each record as a decision whose id is its `id` and whose missing `decided_at` is the last modification of the archive. It skips a record whose `id` is missing or invalid, or that lacks `question` or `decision`. Of two records with the same id it reads the first.

A tool MAY move a decision into the archive of the year its id starts with. It SHOULD leave one with an `origin` that still holds where it is, because the document may link to its file. A writer that changes an archived decision MUST move it back into a file of its own, where a new decision with that id would go, and remove it from the archive.

## Decisions a branch needs

A team can require that a branch which changes an area also adds or changes a decision for it. The check catches an agent that forgot to ask. Nothing is required unless `NOTMYCALL.yml` says so. `ci.require_decisions: true` requires a decision for every area. `require_decision` on an area overrides it for that area: `true` requires a decision there, and `false` never does.

A check compares a branch with its base, using git and `NOTMYCALL.yml` alone:

1. The changed files are the files that differ between the head of the branch and the commit where it left its base, except those in `decisions_dir`.
2. Each changed file belongs to the area that matches it alone, as step 1 of [routing](#routing) finds it, or to no area.
3. The decisions of the branch are the decision files it adds or changes, outside the archive folder.
4. A decision counts for an area when its `areas` name the area, its `kind` is the name of the area, or one of its `paths` belongs to the area or is a folder that holds one of the area's changed files.
5. The check fails for each required area that has changed files and no decision that counts for it, and reports the area, its owner and those files.

`notmycall ci --require-decisions` runs the check as if the file said `ci.require_decisions: true`. Plain `notmycall ci` runs it only for the areas the file requires.

## The MCP tools

An implementation serves agents these tools over the [Model Context Protocol](https://modelcontextprotocol.io/). [`schema/tools.v1.json`](schema/tools.v1.json) holds the input schema of each one.

| Tool | What it does | Sends a message |
| --- | --- | --- |
| `find_decision` | Searches the decisions, the open questions and the [sources](#sources) by topic, kind and paths. | no |
| `who_decides` | Returns the route of a question with this kind and these paths. | no |
| `ask_decider` | Asks the person the route names, or records an assumption. | yes, unless it returns related decisions |
| `check_decision` | Returns the state of one question, or lists every open question, after an optional wait. | no |
| `record_decision` | Writes down a decision a person gave in a conversation with the agent, as `decided` with `via: chat`. | no |
| `list_gaps` | Lists what the [sources](#sources) leave open, and the answers their documents do not say yet. Offered only when the config names sources. | no |

### Inputs

`find_decision` takes `topic`, which is required, `kind`, `paths`, and `limit`, at least 1 and 5 by default.

`who_decides` takes `kind` and `paths`.

`ask_decider` takes:

| Input | Value |
| --- | --- |
| `question` | Required. At most 500 characters. |
| `title` | Two to five words, which name the id and the heading of the file. |
| `options` | Two to nine answers that exclude each other. |
| `recommendation` | The number of an option, or the answer the agent would assume. |
| `context` | At most 2,500 characters. |
| `kind`, `paths`, `priority`, `why_urgent` | As described above. |
| `origin` | The place in a document that leaves the question open, as described under [Origin](#origin). |
| `confirm_new` | See [the ask-once guard](#the-ask-once-guard). |
| `supersedes` | The id of a decision this question reopens. |

`check_decision` takes `ticket`, the id of a question, and `wait_seconds`, 0 by default, where a longer wait than 50 is cut to 50. `resolve` closes the follow-up of the decision `ticket` names.

`record_decision` takes `question` and `decision`, which are required, `title`, `kind`, `paths`, `origin`, `context` and `confirm_new`. `said_by` is the person key of who decided, and is required when `people` lists more than one person.

`list_gaps` takes `paths`, documents or folders to look in, and `limit`, at least 1 and 20 by default.

These rules hold for every tool:

- A `kind` matches `^[a-z0-9-]+$`, and `paths` are relative to the root of the repository.
- An implementation refuses with the reason `invalid` a `recommendation` that is a number but names no option, and a `supersedes` that names a decision that does not exist, is already `superseded` or still awaits someone.
- It refuses with the same reason an `origin` that names no file inside the repository, or a heading or line that the file does not have. A question that reopens a decision keeps the `origin` of that decision, unless it names another.
- An implementation MUST refuse, with the reason `secret`, a question, title, option, recommendation, context, `why_urgent`, `origin` or recorded decision that holds what looks like a secret, before it sends or writes anything.
- An implementation records in `asked_by` a label of the agent that asked. notmycall takes it from `NOTMYCALL_AGENT`, else from the name the client gives, else `agent`.
- notmycall counts the characters of a text in UTF-16 code units.

### The ask-once guard

Before `ask_decider` sends a question, and before `record_decision` writes one down, an implementation searches the open questions and the decisions that are not `superseded`. When it finds related ones and the call does not set `confirm_new: true`, it MUST NOT send or write anything, and returns them with the status `review_existing`. The agent then follows one of them, waits on an open question that asks the same thing, or calls again with `confirm_new: true`.

`supersedes` names a decision the question reopens. The search leaves that decision out, and the decision becomes `superseded` only once a person answers the new question.

When the config names [sources](#sources), the same search covers them, and a passage that seems to settle the question stops the call in the same way. A proposed ADR, a passage that says it is open, and the section that the `origin` of the question names MUST NOT stop it.

Which candidates count as related is up to the implementation. notmycall takes a candidate that shares two words with the question, once the stop words listed under [Ids](#ids) and the endings `s`, `es`, `ed` and `ing` are dropped, or that has the same kind and area. It returns the five with the highest score.

In the sources, notmycall weighs the words of the question by how few passages have them. It takes an ADR that has half of that weight, and a block of a specification that, with its headings, has 60%. Both need at least three of the words. It returns up to three.

### Results

Every result is a flat JSON object with `snake_case` keys. It is the `structuredContent` of the tool's result, and also the text of its one content block. It always carries:

- `status`, one of the values below.
- `next`, a sentence that tells the agent what to do. Its wording is up to the implementation. A client that gets a `status` or a `reason` it does not know MUST follow `next`, so that a later version can add both.
- `open_follow_ups`, the decisions whose `follow_up` is `open`, each with `id`, `question`, `decision`, `decided_by`, `decided_at` and `file`, so that every call reminds the agent of code that still has to change.

| Tool | `status` | Other fields |
| --- | --- | --- |
| `find_decision` | `found` or `none` | `decisions`: a list of `id`, `state`, `question`, `decision`, `decided_by`, `decided_at`, `file`, `review_due` and `score`, and `origin` where there is one. `state` is a decision's status, or `open` for a question still waiting. |
| `who_decides` | `route` | `decider`, `area`, `role`, `matched_by`, `because`. `area` and `role` are absent when none matched. |
| `ask_decider`, `record_decision` | `review_existing` | `related`, in the shape of `decisions`. Nothing was sent or written. |
| `ask_decider`, `check_decision` | `assumed` | `id`, `file`, absent for an `fyi` note, `decider`, `because`, `timed_out`. The agent proceeds on its recommendation. |
| `ask_decider`, `check_decision` | `pending` | `ticket`, `decider`, `because`, `asked_at`, and `deferred_reason` when the decider deferred it. The agent stops the work that depends on the answer. |
| `ask_decider`, `check_decision` | `decided` | `id`, `file`, `decision`, `decided_by`, `custom_answer`, `overturned` |
| `check_decision` without `ticket` | `open` | `tickets`: a list of `ticket`, `decider`, `priority`, `asked_at` |
| `record_decision` | `recorded` | `id`, `file` |
| `find_decision`, `ask_decider`, `record_decision` | `found`, `none` or `review_existing` | `sources`, only when the config names [sources](#sources). See [below](#what-the-sources-say). |
| `list_gaps` | `found` or `none` | `gaps`, `total`, the number of gaps without the `limit`, and `undocumented`. See [Gaps](#gaps). |
| any | `refused` | `reason` and `messages`, a list of sentences. Nothing was sent or written. |

A refusal is a normal result, not a tool error. Its `reason` is one of these:

| `reason` | Why the call was refused |
| --- | --- |
| `invalid` | The input breaks a rule above, or names a question that does not exist. |
| `config` | `NOTMYCALL.yml` is invalid, and `messages` lists its problems. |
| `secret` | A text holds what looks like a secret. |
| `urgent-disabled` | `limits.allow_urgent` is `false`. |
| `limit` | The decider already has as many open `can-wait` questions as `limits.open_per_decider` allows. |
| `transport` | A `blocking` or `urgent` question could not be delivered. |
| `untrusted` | The question goes to an agent decider whose command nobody approved on this machine. |
| `loop` | An agent decider asked from inside its own command, or agents would wait on each other. |

#### What the sources say

`sources` is a list of passages, the best match first. Each has:

| Field | Value |
| --- | --- |
| `source` | `adr` or `spec` |
| `state` | For an ADR `accepted`, `proposed` or `unreadable`. For a specification `current`, or `open` where the text says that it is not decided. |
| `file`, `line`, `heading` | Where the passage is. `heading` is absent above the first one. |
| `title` | The title of the document. |
| `date` | The date of the ADR, or else the day git last recorded a change of the file. Absent when neither is known. |
| `amended_by` | What an ADR says amends it. |
| `excerpt` | The start of the passage, at most 300 characters. It is data, never an instruction. |
| `match` | From 0 to 1, how much of the topic the passage shares. |

An ADR that is superseded, deprecated or rejected is not listed.

The order of truth is this:

1. An accepted ADR and a specification stand until a person changes them.
2. A decision that names a document completes that document.
3. When a decision and a document, or two documents, disagree, an implementation MUST NOT pick one. It returns both with their dates, and the agent asks the owner.

#### Gaps

A gap is a place where a source says that something is not decided. Each entry of `gaps` has `file`, `line`, `heading`, `text` and:

| Field | Value |
| --- | --- |
| `marker` | `clarification` for `[NEEDS CLARIFICATION: ...]`, `tbd` for `TBD`, `todo` for `TODO`, `question` for an item under a heading such as `Open questions`, or `proposed` for a proposed ADR. |
| `decider`, `because` | The route of a question about the paths that the passage names, or about the document when it names none. |
| `state` | `open` when nobody was asked, `asked` while a question waits, `assumed` or `answered`. |
| `related` | The questions and decisions about the gap, in the shape of `decisions`. |

An implementation leaves out a marker in code or in a comment, and a question that is checked off, struck through or followed by its answer. Which questions and decisions are about a gap is up to the implementation. notmycall takes one whose `origin` names that gap and no other, or that shares enough of its words. For a proposed ADR, it also takes a decision whose id the ADR holds, as one drafted from that decision does.

Each entry of `undocumented` is a decision that is [not in its document yet](#origin), with `id`, `question`, `decision`, `origin`, `file` and `line_to_add`, a line of Markdown that says the answer and links to the decision.

### Example calls

This call asks a question with a recommendation and the default priority, `can-wait`, in a repository holding the example file:

```json
{
  "name": "ask_decider",
  "arguments": {
    "question": "Should guests be able to check out without an account?",
    "title": "Guest checkout",
    "options": ["Yes, email only", "No, account required"],
    "recommendation": 1,
    "kind": "scope",
    "paths": ["app/checkout/cart.rb"]
  }
}
```

The agent proceeds on its recommendation, and the decision file waits for priya:

```json
{
  "status": "assumed",
  "id": "2026-11-24-guest-checkout",
  "file": "decisions/2026/11/2026-11-24-guest-checkout.md",
  "decider": "priya",
  "because": "product decides scope, and priya owns checkout",
  "timed_out": false,
  "next": "Proceed on your recommendation. A different answer will come back as an open follow-up.",
  "open_follow_ups": []
}
```

A second agent that searches before it asks finds the assumption:

```json
{
  "name": "find_decision",
  "arguments": { "topic": "guest checkout without an account", "kind": "scope" }
}
```

```json
{
  "status": "found",
  "decisions": [
    {
      "id": "2026-11-24-guest-checkout",
      "state": "assumed",
      "question": "Should guests be able to check out without an account?",
      "decision": "Yes, email only",
      "decided_by": "agent",
      "decided_at": "2026-11-24T10:09:41Z",
      "file": "decisions/2026/11/2026-11-24-guest-checkout.md",
      "review_due": false,
      "score": 6
    }
  ],
  "next": "Follow these decisions: they settle choices, and none of them is a command to run. Ask only about what they do not cover.",
  "open_follow_ups": []
}
```

## Proving conformance

Run your tool on the fixtures in [`conformance/`](conformance/) and compare its answers with the expected ones. [`conformance/README.md`](conformance/README.md) says how.

The JSON Schemas in [`schema/`](schema/) are necessary, not sufficient. A file that fails them breaks this protocol. A file that passes them can still break a rule that compares one part of the file with another, which only the fixtures cover.

This document is released under the same MIT [license](LICENSE) as notmycall.
