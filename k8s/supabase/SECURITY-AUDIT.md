# Supabase security audit

Date: 2026-11-23. Scope: Supabase stack in namespace `supabase` on the VPS (k3s), read-only checks plus safe live tests against the public API. No values of secrets are recorded here.

## Summary

The public API (`supabase.autoclipr.com`) is reachable from the internet and the Studio UI is on its own host. Anonymous clients can write to the database today, because table grants are too broad and three tables have no row-level security. This needs fixing before the app stores data.

## Critical

1. **`anon` and `authenticated` have INSERT, UPDATE, DELETE, TRUNCATE on every public table.** The default Supabase grants are unchanged. A PATCH with a no-match filter returned 204 on `clip_publications`, `processing_jobs`, and `profiles`, so anonymous writes are allowed. Inserts and deletes are not yet tested but are granted.
2. **TRUNCATE is not controlled by row-level security.** Even tables with deny-all policies can be emptied by `anon`.
3. **Three tables have no RLS:** `clip_publications`, `platform_connections`, `processing_jobs`. Anyone with the public anon key can read and write them.

## High

4. **SECURITY DEFINER trigger function callable over the API:** `handle_new_user` is executable by `anon` and `public`.
5. **CORS reflects any origin:** a request with `Origin: https://evil.example` receives that origin in `Access-Control-Allow-Origin`.
6. **No NetworkPolicies in the namespace:** any pod in the cluster can connect to the database on 5432.
7. **No rate limiting** on the public auth or REST endpoints.

## Medium

8. **Superuser-level password in several services:** `POSTGRES_PASSWORD` is set in auth, rest, storage, and Studio. Each service should have its own role and password.
9. **Service-role key in several pods:** `SERVICE_ROLE_KEY` is set in the gateway and Studio, and `SERVICE_KEY` in storage.
10. **Broad `pg_hba` rule:** password logins are accepted from `0.0.0.0/0` and `::0/0`, not just the pod network `10.42.0.0/16`.
11. **Pods are not hardened:** no `runAsNonRoot`, no `readOnlyRootFilesystem`, no `allowPrivilegeEscalation: false`, and all pods mount a service-account token.
12. **Open signup without email confirmation:** `ENABLE_EMAIL_SIGNUP=true`, but SMTP is not configured, so new accounts cannot be verified.
13. **Studio login is weak:** one shared account, username `supabase` (guessable), no lockout.
14. **Storage gaps:** `storage.objects` has RLS enabled and no policies, so client uploads are blocked. `videos`, `clips`, and `exports` have no size limit.
15. **Long-lived JWT keys:** anon and service-role keys expire in 2036. Rotating them requires rotating `JWT_SECRET`, which invalidates all sessions.

## Low / informational

16. `pg_net` lets SQL make outbound HTTP requests. Keep it only if the app needs it.
17. Images are pinned to versions, but have not been scanned for CVEs.
18. No backups exist yet for the Supabase database, the k3s datastore, RustFS, or Gitea.

## Verified good

- Auth admin endpoints return 403 to the anon key.
- Email autoconfirm and anonymous sign-in are disabled. The phone provider is disabled.
- JWT expiry is 3600 seconds.
- `JWT_SECRET` (48 chars), `POSTGRES_PASSWORD` (40), `SECRET_KEY_BASE` (64), and the other generated secrets are long and not default values.
- RLS is enabled on `storage.objects`.
- The database is cluster-internal only.
- Studio is on `studio.autoclipr.com` behind basic auth with a fixed realm. The `/pg/` route is removed from the public host.
- TLS 1.3 with a valid Let's Encrypt certificate.
- k3s encrypts Secrets at rest (`secrets-encryption: true`).

## Suggested fix order

1. Revoke INSERT, UPDATE, DELETE, and TRUNCATE from `anon` and `authenticated`, then grant back only what the app needs under RLS. Enable RLS with policies on `clip_publications`, `platform_connections`, and `processing_jobs`. Revoke EXECUTE on `handle_new_user` from `anon` and `public`.
2. Restrict CORS to `https://app.autoclipr.com`.
3. Add NetworkPolicies so only the services that need the database can reach port 5432.
4. Narrow `pg_hba` to `10.42.0.0/16`, and create per-service database roles and passwords.
5. Decide on open signup: configure SMTP, or disable signup.
6. Add pod security contexts, a stronger and less guessable Studio login, rate limits, and storage size limits.
