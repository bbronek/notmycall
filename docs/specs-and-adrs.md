# Work with specs and ADRs

Your specs and ADRs stay where they are and stay in charge. notmycall reads them, tells agents what they settle, and tracks each question they leave open until the document has the answer.

You need notmycall in the repo first: [Install and set up](setup.md).

## Name your documents

`notmycall init` looks for the usual folders and adds what it finds to `NOTMYCALL.yml`. If you already have that file, `notmycall doctor` prints the lines to add. You can also write them yourself, as globs from the root of the repo:

```yaml
people:
  alex: { name: Alex, email: alex@example.com, role: tech-lead }
  priya: { name: Priya, email: priya@example.com, role: product }

roles:
  product: [scope, ux, copy, pricing]
  tech-lead: [architecture, db-schema, dependencies, security]

default: alex

sources:
  adrs: ["docs/adr/*.md"]
  specs: ["docs/specs/**/*.md"]
```

| Kind | Folders that `init` knows |
| --- | --- |
| ADRs | `docs/adr`, `docs/adrs`, `doc/adr`, `docs/decisions`, `docs/architecture/decisions`, and the folder in `.adr-dir` |
| Specs | `specs` and `docs/specs`, and the layouts of spec-kit, OpenSpec and Kiro |

The documents need no change. notmycall reads the status, the date and the decision of an ADR in the formats of adr-tools and MADR. `validate` names each ADR it cannot read, and fails:

```console
$ notmycall validate
NOTMYCALL.yml is valid.
Sources: ADRs 2, specs 2.
```

A file in these folders that has `question` and `decision` at the top is a decision file, not an ADR. That still works when `decisions_dir` names your ADR folder.

Without `sources`, nothing else on this page happens.

## What agents get before they ask

`find_decision`, and `notmycall log` in a shell, return passages from the documents next to decisions:

```console
$ notmycall log "queue for background jobs"
docs/adr/0001-run-background-jobs-from-postgres.md:13   ADR   accepted   2026-03-01
Run background jobs from Postgres > Decision
The queue for background jobs is a table in Postgres. We run no message broker.
```

`ask_decider` makes the same search. When a passage looks like the answer, the agent gets it back and nobody is asked. The agent can still ask with `confirm_new`.

- **An accepted ADR and a spec settle a question.** So does a decision.
- **A proposed ADR does not,** nor does a passage that says it is open. The agent sees both, marked as such.
- **A rejected, deprecated or superseded ADR is left out.** The ADR that replaced it counts.

**When two of them disagree,** notmycall does not pick one. It shows both with their dates and tells the agent to ask the owner which holds.

`notmycall why <path>` also lists the specs and ADRs that name that path. An [agent that answers for a person](agent-deciders.md) gets the passages with each question.

## List what a document leaves open

```console
$ notmycall gaps
docs/adr/0002-send-invoices-as-pdf.md:7   proposed ADR   nobody was asked
Send invoices as PDF
alex decides, because nothing claims this, so it goes to the default.

docs/specs/export.md:7   open question   nobody was asked
Open questions > Who can export the orders?
alex decides, because nothing claims this, so it goes to the default.
```

Each entry says who would decide it and whether anyone was asked. Agents get the same list from `list_gaps`. Give a path to see one document, or the documents about a part of the code.

| It counts as open | Example |
| --- | --- |
| A spec-kit marker | `[NEEDS CLARIFICATION: which currencies?]` |
| TBD or TODO in capitals | `Retention: TBD` |
| An item under a heading such as Open questions | `- Do we keep the export?` |
| An ADR with the status proposed | |

A finished item (`- [x]`), a code block and an HTML comment do not count.

## Tie a question to its document

An agent names the document in the `origin` field of `ask_decider`, or of `record_decision` for something a person said in chat. In a shell it is `--origin`. A path is enough, and `#heading` or `:line` makes it exact:

```console
$ notmycall ask "Who can export the orders?" --title "order export access" --option "Admins only" --option "All staff" --recommend 1 --kind scope --origin docs/specs/export.md:7
Asked priya: product decides scope, and priya is first with that role.
Assumption recorded in decisions/2026/11/2026-11-24-order-export-access.md

$ notmycall why docs/specs/export.md
Decisions that cover docs/specs/export.md:

2026-11-24-order-export-access   assumed on 2026-11-24   waits for priya
Q: Who can export the orders?
A: Admins only
Completes docs/specs/export.md:7

Latest commits behind docs/specs/export.md:
  8f36c7e  2026-11-20  Alex  Write the specs
```

`why` with a document shows every question and answer that completes it.

## Bring the answer back

notmycall never edits a spec or an ADR. It gives you the line to add, and lists the answer until the document links to it:

```console
$ notmycall gaps docs/specs/invoices.md
The specs and ADRs mark nothing as open.

Answered, but not yet in the document:

docs/specs/invoices.md#numbering   2026-11-23-invoice-numbers
Add to it: - Do invoice numbers start again each year? Yes, with the year in front ([2026-11-23-invoice-numbers](../../decisions/2026/11/2026-11-23-invoice-numbers.md))
```

Put the line wherever it fits, in your own words if you like. Only the link to the decision file, or its id, matters. If the document needs no change, a person closes the entry with `notmycall resolve <id> --document`.

`notmycall ci` lists such answers for the branch, and passes. To fail on them, add this to `NOTMYCALL.yml`:

```yaml
people:
  alex: { name: Alex, email: alex@example.com }

default: alex

ci:
  require_documented: true
```

## Draft an ADR from an answer

Some answers deserve an ADR. This one writes the next number in the format of your newest ADR, with the status proposed and a link to the decision:

```console
$ notmycall adr 2026-11-23-invoice-numbers --write
Wrote docs/adr/0003-invoice-numbers.md with the status proposed. Complete it, then accept it as you do with any ADR.
```

Without `--write` it only prints the draft. A person adds the consequences and accepts it.

## What it cannot do

- **It compares words, not meaning.** On our own sample of 12 ADRs and 5 specs, `ask_decider` returned the document for 29 of 35 questions that one answered, and wrongly for 1 of 35 that none did. With 369 unrelated documents added, that was 29 and 4. A passage in other words is missed, so an agent has to read the spec it works from.
- **It cannot tell that a document is out of date.** An accepted ADR counts until someone changes its status.
- **It does not see a gap that nobody marked.** An agent that notices one has to ask.
- **It does not look for contradictions.** It shows them only when one search finds both sides.
- **It reads Markdown files in the repo.** Confluence, Notion and other formats are not read, nor is a file over 1 MiB.
- **It takes longer in a large repo.** With 366 documents, a search or a question took about a quarter of a second.

The exact rules are in [the protocol](../PROTOCOL.md#sources).
