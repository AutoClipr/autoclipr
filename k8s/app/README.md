# AutoClipr on k3s — deployment notes

Current state of this directory. `PLAN.md` is the original design document and
predates the Supabase operator; use this file for what the manifests now target.

## What it deploys

| Workload | Image | Service | Ingress host |
|---|---|---|---|
| `web` | `localhost:5000/autoclipr/web:master` | `web:3000` | `https://app.autoclipr.com` |
| `api` | `localhost:5000/autoclipr/api:master` | `api:8080` | none (cluster-internal only) |
| `workers` | `registry.ci.svc.cluster.local:5000/autoclipr/workers:master` | none | — |

Backing services:

- Supabase: `https://supabase.autoclipr.com` (namespace `supabase`, operator-managed)
- Postgres: `autoclipr-db-postgres.supabase.svc.cluster.local:5432/postgres`
- Redis: `redis.redis.svc.cluster.local:6379`
- Object storage: RustFS via Supabase Storage (`STORAGE_BACKEND=s3`)

`api.autoclipr.com` is deliberately not used — it points at Railway production.

## Prerequisites (not in this repo)

1. **DNS** — add A records to `155.133.198.137`:

   - `app.autoclipr.com`

   Let's Encrypt HTTP-01 will fail until these resolve.

2. **In-cluster registry is plain HTTP.** k3s must be told it is insecure.
   Create `/etc/rancher/k3s/registries.yaml` on every node and restart k3s:

   ```yaml
   mirrors:
     registry.ci.svc.cluster.local:5000:
       endpoint:
         - http://registry.ci.svc.cluster.local:5000
   configs:
     registry.ci.svc.cluster.local:5000:
       tls:
         insecure_skip_verify: true
   ```

3. **Secrets in namespace `autoclipr`** (create once, never commit):

   ```bash
   # Pull secret for the in-cluster registry (copied from namespace ci).
   # The ci secret stores key "config.json"; imagePullSecrets need
   # type kubernetes.io/dockerconfigjson with key ".dockerconfigjson".
   kubectl -n ci get secret registry-docker-config -o jsonpath='{.data.config\.json}' \
     | base64 -d > /tmp/config.json
   kubectl -n autoclipr create secret generic registry-pull \
     --type=kubernetes.io/dockerconfigjson \
     --from-file=.dockerconfigjson=/tmp/config.json

   # Gitea clone credentials for the in-cluster build jobs.
   kubectl -n ci get secret gitea-clone-token -o yaml \
     | sed 's/namespace: ci/namespace: autoclipr/' \
     | kubectl apply -f -

   # App runtime secrets.
   # One secret per service. Copy each template, fill in every CHANGE_ME value,
   # and keep the filled copies out of git (they match k8s/secrets/autoclipr-*-env.yaml in .gitignore).
   for s in worker api web; do
     cp ../secrets/autoclipr-$s-env.example.yaml ../secrets/autoclipr-$s-env.yaml
     kubectl apply -f ../secrets/autoclipr-$s-env.yaml
   done
   ```

   Values that already exist in the cluster and should be copied rather than
   retyped:

   | Target key (secret `autoclipr-worker-env`, `-api-env`, or `-web-env`) | Source |
   |---|---|
   | `SUPABASE_ANON_KEY` (web: `NEXT_PUBLIC_SUPABASE_ANON_KEY`) | `autoclipr-prod-jwt` / `anon-key` (namespace `supabase`) |
   | `SUPABASE_SERVICE_ROLE_KEY` | `autoclipr-prod-jwt` / `service-key` |
   | `SUPABASE_JWT_SECRET` | `autoclipr-prod-jwt` / `jwt-secret` |
   | `DATABASE_URL` password | `autoclipr-db-postgres-auth` / `password` |

## Not done yet

These are required for a working app but are **not** part of the manifests:

- **App schema is not migrated.** `public` currently has 0 tables in the
  Supabase Postgres. Apply `supabase/migrations/001_initial_schema.sql` then
  `003`–`031`. Skip `002_youtube_channels.sql` and `RUN_youtube_channels.sql`
  (002 duplicates 001). No `000_supabase_shim.sql` exists any more.
- **Storage buckets are missing.** Only `admin` and `master` exist. Create
  `videos`, `clips`, `exports`, `avatars` (010 creates `avatars`).
- **No images built.** The registry only holds `autoclipr/api:latest`; `web`
  and `workers` have never been built.

## Build and deploy

`kustomization.yaml` covers runtime workloads only. Build jobs are applied
individually so they are never re-run by a routine `kubectl apply -k`.

```bash
# 1. Build images (each is a one-shot Job).
kubectl apply -f k8s/app/build/api.yaml
kubectl apply -f k8s/app/build/web.yaml
kubectl apply -f k8s/app/build/workers.yaml
kubectl -n autoclipr wait --for=condition=complete job/build-api job/build-web job/build-workers --timeout=30m

# 2. Deploy runtime workloads.
kubectl apply -k k8s/app
kubectl -n autoclipr rollout status deploy/api
kubectl -n autoclipr rollout status deploy/workers
kubectl -n autoclipr rollout status deploy/web

# 3. Verify.
kubectl -n autoclipr port-forward svc/api 8080:8080 &
curl -fsS http://127.0.0.1:8080/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://app.autoclipr.com
```

To pick up a new build, restart the deployment: images use the mutable
`:master` tag with `imagePullPolicy: Always`, so `kubectl -n autoclipr rollout
restart deploy/api` is enough.

## Supabase Auth

`k8s/supabase-operator/components.yaml` sets the Auth site URL to
`https://app.autoclipr.com` and allows `https://app.autoclipr.com/**` redirects.
Re-apply the Auth component after changing it:

```bash
kubectl apply -f k8s/supabase-operator/components.yaml
```

## Known gaps

- `k8s/supabase.yaml` is the old hand-written Supabase stack and is superseded
  by the operator. It is not referenced by anything here.
- The registry has htpasswd auth and no public ingress; builds push and kubelet
  pulls stay inside the cluster.
