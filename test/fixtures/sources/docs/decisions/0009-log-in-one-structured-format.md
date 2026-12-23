---
status: accepted
date: 2025-09-02
decision-makers: Alex, Taylor
---

# Log in one structured format

## Context and Problem Statement

Logs from the web process, the jobs and the proxy look different, so nobody can follow one order through them. Which format do we use, and where do the logs go?

## Considered Options

* Plain text to files
* JSON lines to standard output
* A logging vendor with its own agent

## Decision Outcome

Chosen option: "JSON lines to standard output", because every host can collect them and no library ties us to a vendor. Each line has a time, a level, a request id and an event name. Email addresses, names and card data never go into a log. Logs are deleted after 14 days.

### Consequences

* Good, because one search follows an order across processes.
* Bad, because plain `tail` is harder to read.
