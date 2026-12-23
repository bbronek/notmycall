# 5. Sign in with server sessions

Date: 2025-03-18

## Status

Accepted

## Context

Customers sign in on the web shop. We compared JSON Web Tokens in local storage with sessions kept on the server.

## Decision

A signed-in customer has a session row in the database and an HttpOnly, SameSite=Lax cookie that names it. We do not use JWTs for the web shop. A session ends after 30 days without a visit, and at once when the customer changes the password.

## Consequences

Signing someone out everywhere is one delete. Every request reads the session row.
