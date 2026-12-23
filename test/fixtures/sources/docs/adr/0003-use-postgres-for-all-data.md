# 3. Use Postgres for all data

Date: 2025-02-17

## Status

Accepted

Amended by [8. Keep money as integer cents](0008-keep-money-as-integer-cents.md)

## Context

Orders, customers and the catalog refer to each other. Two databases would need two backups, two upgrade plans and two sets of credentials. The team knows SQL well and has run Postgres in production before.

## Decision

We will keep all application data in one Postgres 16 database. We will not add a document store or a second relational database. Large files such as product photos go to object storage, and the database holds only their keys.

## Consequences

Reports can join everything. The database is a single point of failure, so it needs a standby and tested backups.
