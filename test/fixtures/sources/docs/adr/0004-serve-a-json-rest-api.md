# 4. Serve a JSON REST API

Date: 2025-03-04

## Status

Accepted

## Context

The mobile app and two partner shops need to read the catalog and place orders. GraphQL was suggested because the app shows many small lists.

## Decision

The public API is REST with JSON bodies, under `/api/v1`. A breaking change gets a new version in the path, and the old version keeps working for twelve months. Lists are paginated with an opaque cursor, never with page numbers. Errors follow RFC 9457 problem details.

## Consequences

Partners can use any HTTP client. The app makes more requests than it would with GraphQL.
