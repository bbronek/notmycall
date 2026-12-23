# 2. Send email from the web process

Date: 2025-02-10

## Status

Superceded by [6. Run background jobs on Postgres](0006-run-background-jobs-on-postgres.md)

## Context

Order confirmations are the only email we send, about forty a day.

## Decision

The web process sends each email itself, inside the request that places the order.

## Consequences

A slow mail server makes checkout slow.
