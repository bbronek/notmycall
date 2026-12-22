# Decisions

Each file records one decision: the question, the answer, who gave it and when. Agents search these files before they ask. `NOTMYCALL.yml` says who decides what.

You can write one by hand, anywhere in this folder, named after the decision, such as `search-engine.md`. Only `question` and `decision` are required:

```markdown
---
question: Which search engine do we use?
decision: Postgres full-text search until we pass a million rows.
---

We looked at Elasticsearch and Meilisearch. Both mean another service to run.
```

`status: assumed` marks an answer an agent went on with before a person confirmed it. `notmycall inbox` lists the questions waiting for you, and `notmycall answer <id> <number or text>` answers one.
