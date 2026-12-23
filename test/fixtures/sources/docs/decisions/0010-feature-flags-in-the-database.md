---
status: proposed
date: 2026-08-20
decision-makers: Alex
---

# Feature flags in the database

## Context and Problem Statement

We want to turn a feature on for some customers first. Do we buy a flag service or keep flags ourselves?

## Considered Options

* A hosted flag service
* A `flags` table with a small admin screen

## Decision Outcome

Chosen option: "A `flags` table with a small admin screen", because we need fewer than twenty flags and no experiments.
