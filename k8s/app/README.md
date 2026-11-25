# AutoClipr on k3s — deployment notes

Current state of this directory, checked against the live cluster on 2026-11-25. `PLAN.md` is the original design document and predates the hand-written Supabase stack in `k8s/supabase/`. Use this file for what is deployed and how to deploy it.

## What it deploys

| Workload | Image | Service | Ingress host |
|---|---|---|---|
| `web` | `localhost:5000/autoclipr/web:master` | `web:3000` | `https://app.autoclipr.com` |
| `api` | `localhost:5000/autoclipr/api:master` | `api:8080` | `https://api-dev.autoclipr.com` |
| `workers` | `localhost:5000/autoclipr/workers:master` | none | — |

Images are pulled through the node mirror in `k8s/node/registries.yaml`, which maps `localhost:5000` to the registry Service (`registry` namespace). All three images are built and in the registry.

Backing services:

- Supabase: `https://supabase.autoclipr.com` (namespace `supabase`, hand-written manifests in `k8s/supabase/`)
- Postgres: `db.supabase.svc.cluster.local:5432/postgres` (Supabase `db` StatefulSet)
- Redis: `redis.redis.svc.cluster.local:6379`, no password
- Object storage: RustFS (namespace `rustfs`) via Supabase Storage (`STORAGE_BACKEND=s3`)

`api.autoclipr.com` is deliberately not used — it points at Railway production.

`k8s/platform/postgres.yaml` is **not** deployed. The app uses the Supabase `db` above. Don't apply that file.

## Prerequisites (not in this repo)

1. **DNS** — add A records to `155.133.198.137`:

   - `app.autoclipr.com`
   - `api-dev.autoclipr.com`

   Let's Encrypt HTTP-01 will fail until these resolve.

2. **Registry and node mirror.** The registry is plain HTTP with no auth. The node's containerd mirror is `k8s/node/registries.yaml`. Restart k3s after changing it. See `k8s/node/REBUILD-PLAN.md`, step 6.

3. **Secrets in namespace `autoclipr`.** Filled copies are git-ignored; never commit them.

   Live secrets (names only): `autoclipr-api-env`, `autoclipr-web-env`, `autoclipr-worker-env`, `registry-pull`, `gitea-clone-token`, plus TLS secrets.

   To create or rotate one, copy the template and apply it:

   ```bash
   for s in worker api web; do
     cp ../secrets/autoclipr-$s-env.example.yaml ../secrets/autoclipr-$s-env.yaml
     # fill every CHANGE_ME, then:
     kubectl apply -f ../secrets/autoclipr-$s-env.yaml
   done
   ```

   The Supabase keys (`SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`) and the Postgres password are defined in the Supabase secret template, `k8s/secrets/supabase-secrets.example.yaml`. Copy the values from the live `supabase` secrets rather than retyping them.

   `registry-pull` and `gitea-clone-token` are needed by the build jobs in `autoclipr-build`. Copies of them and `web-build-env` already exist there.

## Not done yet

- **Storage buckets.** Not checked against the live cluster in this pass. Create `videos`, `clips`, `exports`, `avatars` if they're missing.
- **Schema.** Live `public` has 23 tables, so the migrations are applied. Confirm against `supabase/migrations/` before adding new ones.

## Build and deploy

`kustomization.yaml` covers runtime workloads only. Build jobs are applied individually so they are never re-run by a routine `kubectl apply -k`.

```bash
# 1. Build images (each is a one-shot Job).
kubectl apply -f k8s/app/build/api.yaml
kubectl apply -f k8s/app/build/web.yaml
kubectl apply -f k8s/app/build/workers.yaml
kubectl -n autoclipr-build wait --for=condition=complete job/build-api job/build-web job/build-workers --timeout=30m

# 2. Deploy runtime workloads.
kubectl apply -k k8s/app
kubectl -n autoclipr rollout status deploy/api
kubectl -n autoclipr rollout status deploy/workers
kubectl -n autoclipr rollout status deploy/web

# 3. Verify.
curl -fsS https://api-dev.autoclipr.com/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://app.autoclipr.com
```

To pick up a new build, restart the deployment: images use the mutable `:master` tag with `imagePullPolicy: Always`, so `kubectl -n autoclipr rollout restart deploy/api` is enough.

## Supabase Auth

Auth settings live in the Supabase manifests, not in this directory:

- `SITE_URL` is `https://app.autoclipr.com` in `k8s/supabase/10-config.yaml`.
- The Auth deployment reads it as `GOTRUE_SITE_URL` in `k8s/supabase/30-auth.yaml`.

Apply changes with `kubectl apply -f k8s/supabase/`. No Supabase operator is installed. The `supabase-operator` namespace does not exist.

## Known gaps

- **Drift in `k8s/supabase/`.** These differ from the live cluster, checked 2026-11-25. Review before applying the directory:
  - The live cluster has no `studio-http` Ingress (HTTP to HTTPS redirect for `studio.autoclipr.com`), but `k8s/supabase/36-studio-ingress.yaml` defines one.
  - The repo's `GOOGLE_CLIENT_ID` in the Supabase config is a placeholder. The live value is real. Applying the repo file as-is would break Google sign-in.
- The old `k8s/supabase.yaml` and `k8s/supabase-operator/` references are gone. Nothing in this directory uses them.
