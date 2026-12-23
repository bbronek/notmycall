# 6. Run background jobs on Postgres

Date: 2025-05-06

## Status

Accepted

Supercedes [2. Send email from the web process](0002-send-email-from-the-web-process.md)

## Context

Email, invoices and stock updates must not slow down a request. Redis with Sidekiq, RabbitMQ and a table in Postgres were compared.

## Decision

Background jobs live in a `jobs` table in Postgres and are taken with `SKIP LOCKED`. There is no Redis and no message broker. A failed job is retried five times with a growing delay, then it moves to a dead letter table and the on-call engineer gets an alert. The code is in `app/jobs`.

## Consequences

A job commits together with the order it belongs to. Above a few hundred jobs a second we would have to look at this again.
