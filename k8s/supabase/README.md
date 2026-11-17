# Self-hosted Supabase (k3s)

Local Supabase deployment based on the official `self-hosted/v0.8.4` Docker
stack, adapted to Kubernetes with Kustomize and Longhorn volumes.

The application database in the `autoclipr` namespace is separate. This stack
provides Supabase Auth, REST, Realtime, Storage, Edge Functions, Studio, and the
Supavisor pooler.

## Current setup

| Component | Image | Internal service |
|---|---|---|
| API gateway (Envoy) | `envoyproxy/envoy:v1.39.6` | `api-gw:8000` |
| Auth | `supabase/gotrue:v2.197.0` | `auth:9999` |
| PostgreSQL | `supabase/postgres:17.6.1.136` | `db:5432` |
| REST | `postgrest/postgrest:v14.18` | `rest:3000` |
| Realtime | `supabase/realtime:v2.148.3` | `realtime:4000` |
| Storage | `supabase/storage-api:v1.89.12` | `storage:5000` |
| Image proxy | `darthsim/imgproxy:v4.0.21` | storage pod sidecar `:5001` |
| Postgres Meta | `supabase/postgres-meta:v0.100.0` | `meta:8080` |
| Edge Functions | `supabase/edge-runtime:v1.77.9` | `functions:9000` |
| Studio | `supabase/studio:2026.11.02-sha-a05e7ec` | `studio:3000` |
| Supavisor | `supabase/supavisor:2.9.13` | `supavisor:5432` / `:6543` |

### Access

- API gateway / Studio: `http://duo.lab.local:31000`
- Studio uses HTTP basic auth. Credentials are in the `supabase-secrets`
  secret and in `/root/autoclipr/.info`.
- Session pooler: `duo.lab.local:31543`
- Transaction pooler: `duo.lab.local:31643`
- Pooler username format: `postgres.<POOLER_TENANT_ID>`
- Direct DB is cluster-internal only: `db:5432`

Services are named `api-gw`, `auth`, `db`, `rest`, `realtime`, `storage`,
`meta`, `functions`, `studio`, and `supavisor`. The Envoy CDS config was
adapted to use `realtime` instead of the Docker hostname
`realtime-dev.supabase-realtime`.

### Volumes

| PVC | Size | Purpose |
|---|---|---|
| `supabase-db-data` | 5Gi | PostgreSQL data |
| `supabase-db-config` | 1Gi | PostgreSQL custom config and pgsodium/Vault key |
| `supabase-storage-data` | 5Gi | File storage backend shared by storage + imgproxy |

All PVCs use the `longhorn` storage class and `ReadWriteOnce`. Storage and
imgproxy run in the same pod so they can safely share the RWO volume.

### API keys

The stack uses the legacy HS256 keys from the v0.8.4 default configuration:

- `ANON_KEY`
- `SERVICE_ROLE_KEY`
- `JWT_SECRET`

The newer `sb_` opaque keys and asymmetric JWTs are left empty, so the gateway
runs in its documented legacy API-key mode.

## Deploy

From the repository root:

```sh
kubectl apply -k k8s/supabase
```

Wait for all deployments:

```sh
for d in api-gw auth db functions meta realtime rest storage studio supavisor; do
  kubectl -n supabase rollout status deploy/$d --timeout=180s
done
```

Check pods:

```sh
kubectl -n supabase get pods -o wide
```

## Smoke test

```sh
ANON=$(kubectl -n supabase get secret supabase-secrets -o jsonpath='{.data.ANON_KEY}' | base64 -d)
SR=$(kubectl -n supabase get secret supabase-secrets -o jsonpath='{.data.SERVICE_ROLE_KEY}' | base64 -d)
DASH=$(kubectl -n supabase get secret supabase-secrets -o jsonpath='{.data.DASHBOARD_PASSWORD}' | base64 -d)

curl -H "apikey: $ANON" http://duo.lab.local:31000/auth/v1/health
curl -H "apikey: $SR" http://duo.lab.local:31000/rest/v1/
curl http://duo.lab.local:31000/storage/v1/status
curl -u "supabase:$DASH" http://duo.lab.local:31000/
```

Storage buckets `videos`, `clips`, `exports`, and `avatars` are expected to
exist. Recreate them if needed:

```sh
for b in videos clips exports avatars; do
  curl -sS -X POST http://duo.lab.local:31000/storage/v1/bucket \
    -H "apikey: $SR" -H "Authorization: Bearer $SR" \
    -H "Content-Type: application/json" \
    -d "{\"id\":\"$b\",\"name\":\"$b\",\"public\":false}"
done
```

## Redeploy / update

Apply changed manifests or config files:

```sh
kubectl apply -k k8s/supabase
```

Kubernetes does not restart pods automatically when a mounted ConfigMap changes.
After changing Envoy, database init, pooler, or function configs, restart the
affected deployment:

```sh
kubectl -n supabase rollout restart deploy/api-gw
kubectl -n supabase rollout restart deploy/functions
kubectl -n supabase rollout restart deploy/supavisor
kubectl -n supabase rollout restart deploy/studio
```

For database init config changes, a database re-init is required (see below).

### Full namespace reset

This deletes all Supabase PVCs and data:

```sh
kubectl delete namespace supabase --wait=true
kubectl apply -k k8s/supabase
```

### Database reset only

This wipes the Supabase database but keeps the storage files:

```sh
kubectl -n supabase scale deploy/db --replicas=0
kubectl -n supabase wait --for=delete pod -l app=db --timeout=120s
kubectl -n supabase delete pvc supabase-db-data supabase-db-config --wait=true
kubectl apply -k k8s/supabase
```

The DB runs the official `migrate.sh` and mounted init scripts only on first
initialization. After a reset, it recreates the `supabase_admin`, API roles,
`_supabase` database, `_realtime`, `_supavisor`, `_analytics`, `storage`, and
`auth` schemas.

### Storage files reset only

Deleting the storage PVC removes uploaded files, but bucket metadata remains in
the database. Existing buckets will still be listed in Storage. Use a full
namespace reset if you also want to clear bucket metadata:

```sh
kubectl -n supabase scale deploy/storage --replicas=0
kubectl -n supabase delete pvc supabase-storage-data --wait=true
kubectl apply -k k8s/supabase
```

If the database was reset as well, recreate the buckets with the smoke-test
command above.

## Important implementation notes

- The PostgreSQL image ships defaults in `/etc/postgresql-custom`. Unlike
  Docker named volumes, Kubernetes PVCs are not populated from the image.
  The `prepare-config` init container copies those defaults into
  `supabase-db-config` on first start. Do not remove it, or PostgreSQL fails
  with `configuration file "/etc/postgresql/postgresql.conf" contains errors`.
- The PostgreSQL image defaults `POSTGRES_USER` to `supabase_admin`. Do not
  override it to `postgres`; `migrate.sh` needs `supabase_admin` to exist.
- The database uses `args` rather than `command` so the image entrypoint can
  drop privileges and run initialization scripts.
- Storage and imgproxy share a pod and the same PVC. Storage calls imgproxy at
  `127.0.0.1:5001`.
- Edge Functions source is mounted from the `supabase-functions` ConfigMap into
  an emptyDir by an init container. This avoids Deno resolving ConfigMap
  symlinks incorrectly.
- `hello` is the upstream sample function. It imports cloud-only
  `@supabase/server` modules and returns `503` when invoked in legacy key mode;
  the main functions service itself is healthy.

## Known deviations from upstream defaults

- Analytics (Logflare/Vector) is optional upstream and is not deployed.
- Email autoconfirm is enabled so signup works without a local SMTP server.
- New opaque/asymmetric API keys are not enabled; legacy HS256 keys are used.
- The stack is HTTP-only. Put a TLS reverse proxy in front for non-local use.
- Kong is not used; Envoy is the v0.8.4 default gateway.

## Files

- `kustomization.yaml` - resources and generated ConfigMaps
- `resources.yaml` - Deployments, Services, PVCs, Secret, Namespace
- `envoy/` - Envoy bootstrap, CDS, LDS template, entrypoint
- `db/` - official database init SQL
- `pooler/pooler.exs` - Supavisor tenant bootstrap
- `functions/main/` - Edge Functions main service
- `functions/hello/` - upstream sample function

Credentials and connection strings for local use are kept in `.info` at the
repository root. Do not commit them.
