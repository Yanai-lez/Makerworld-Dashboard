# Access control (protects api.sh credits)

The Worker URL is public (it is in the page source), so anyone could call it. Every request that can
spend api.sh credits or read the stored data needs a valid dashboard session.

## How a session is created (Stage 5, Test)

1. The owner opens the Admin Center and approves the dashboard on the Connect page. The Admin Center
   issues a one-time handoff code, valid for 60 seconds.
2. The dashboard signs that code with a key pair kept in the browser's IndexedDB. The private key is
   not exportable. The public key is registered with the Admin Center.
3. The dashboard Worker exchanges code plus signature with the Admin Center. The Admin creates a separate
   `dashboard` family linked to the owner's Admin family. Only a `dashboard` family is accepted; any other kind (for example a device family) is refused. The Worker then sets a cookie:
   `mw_dash`, with `HttpOnly; Secure; SameSite=Strict; Path=/`.
4. The browser holds only that cookie. No bearer token is stored in localStorage, sessionStorage or
   the page, and no `Authorization` or `X-Dashboard-Token` header is sent.

## Cookie rules

- The cookie is signed with the Worker secret `SESSION_SECRET` (HMAC-SHA256). It is separate from
  any other secret and is not used as a bearer token.
- Sliding expiry: 15 minutes. When a data request finds the session expired, the page renews it once
  (nonce plus signature) and retries. There is no background timer.
- Absolute limit: 12 hours from the handoff. After that the owner must hand off again.
- Renewal uses a single-use nonce from the Admin Center, signed with the browser's private key.
- Logout (`POST /auth/logout`, same-origin only) clears the cookie and revokes the family at the
  Admin Center immediately.

## Separate logins (decision 1)

- Logging out of the dashboard ends only the dashboard family. The Admin Center stays logged in.
- Logging out of the Admin Center ends the linked dashboard family too: a dashboard family is live only while its parent Admin family is live.

## Revocation

- The Admin Center can revoke a family. The dashboard Worker checks that the family is still live
  through a Service Binding (`SVC_ADMIN`), not through the public internet.
- The check is cached per Worker instance for up to 5 minutes. A revocation made outside the
  browser therefore takes effect within 5 minutes. Logout from the browser is immediate.
- If the Admin Center cannot be reached, the check fails closed: the request is refused.

## Secrets (Test)

- `SESSION_SECRET` on `makerworld-likes-test`: signs cookies. At least 32 characters.
- `SERVICE_TOKEN` on `makerworld-likes-test` and `makerworld-admin-test`: the same value on both.
  It authorizes the Service Binding calls only. Missing or short values fail closed.
- `API_KEY` on `makerworld-likes-test`: the upstream api.sh key.
- `DASHBOARD_TOKEN` may still exist on `makerworld-likes-test`. It is no longer read by any code path.
  Deleting it needs an explicit owner decision.

The deploy workflows never create or overwrite these Secrets. They only check that the names exist.

## Rules that stay in place

- Everything that can call api.sh (refresh, first fill of the cache, `/sync`, `/sync-comments`) needs
  a valid session.
- Reading cached data also needs a session. Without one the response is `401 token_required` and
  no data, even if it is cached. If renewal fails too, the page shows the Admin Center button.
- In Test mode (`TEST_MODE=true`) `/sync` and `/sync-comments` return `403 disabled_in_test`.
- Fails closed: missing `SESSION_SECRET` or `SERVICE_TOKEN` means nothing is issued and nothing is served.

## Status

Implemented on the Test branch `feat/stage5-device-handoff-test` (Draft PR #6 and Admin Draft PR #1).
Not merged to `main`. Not deployed to Production.
