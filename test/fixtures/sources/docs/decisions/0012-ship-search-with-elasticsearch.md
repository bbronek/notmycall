---
status: rejected
date: 2025-11-05
---

# Ship search with Elasticsearch

## Context and Problem Statement

Product search misses typing errors. Do we add Elasticsearch?

## Considered Options

* Elasticsearch
* Trigram indexes in Postgres

## Decision Outcome

Chosen option: "Elasticsearch", because it ranks best out of the box.
