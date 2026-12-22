# Conformance fixtures

Does your tool read `NOTMYCALL.yml` and decision files the way [the protocol](../PROTOCOL.md) says? Run it on these files and compare its answers with the expected ones. They are YAML, JSON and Markdown, so any language can load them. notmycall runs all of them in `test/conformance.test.ts`.

| Files | Give your tool | It must answer |
| --- | --- | --- |
| `routing/<name>.yml` | Each question in `<name>.routes.json`, with its `kind` and `paths`, either of which may be missing | Its `route`: the `decider`, the `area` and `role` that matched or `null`, `matched_by` and the sentence `because` |
| `config/<name>.yml` | The file | The places in `<name>.problems.json` |
| `decisions/` | The whole folder | For each `.md` file, the records in the `.json` file next to it |
| `ids.json` | The `question`, the `title` if there is one, the moment `at` and the ids already `taken`, if any | The `id` |

## Config problems

Each place is a [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901) into the file. An empty list means the file is valid. The order does not matter, and the wording of each problem is up to you.

## Decision files

Set the modification time of every file to `2026-02-01T09:00:00Z` first, because a file without `decided_at` was decided when it was last changed.

A `.json` file lists the records sorted by id: none for a file that is not a decision, one for a decision file, and one for each decision in an archive. In a record:

- The defaults are filled in.
- Keys and a `via` that this version does not know are kept as written.
- `file` is the path of the file, relative to the folder that holds `decisions/`.

Compare dates as moments in time, not as text.

## JSON Schemas

Passing [the schemas](../schema) is not enough. `notmycall.v1.json` accepts every valid config here and reports problems only at expected places, but it cannot find them all. No schema can see that an area is owned by a person the file does not name, or that a kind belongs to two roles.

`decision.v1.json` is stricter than a reader. It also fails what a reader ignores, turns into text or keeps as written, such as `paths: db/seeds.rb`, `decision: 2`, `kind: DB` or a `via` from a later release. A decision file here passes it exactly when a reader takes every field as written.
