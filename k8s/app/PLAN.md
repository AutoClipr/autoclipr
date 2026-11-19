# AutoClipr Kubernetes Deployment Plan

> Historical design document. It predates the Supabase operator and the
> NodePort → Traefik/Ingress move. See `README.md` in this directory for the
> current manifests, hosts, and prerequisites.

Target: run the full AutoClipr app (`web`, `api`, `workers`) on the k3s cluster, using the existing services in the `autoclipr` namespace and credentials from `.info`.

## Decision Needed First

There is an architectural mismatch that determines the deployment path:

- The API reads and writes app data through **Supabase REST**, not the standalone Postgres.
  - See `apps/api/src/modules/users/users.repository.ts:37`.
- Workers use `DATABASE_URL` directly against Postgres.
  - See `apps/workers/src/database/database.service.ts:10`.
- `GET /rest/v1/profiles` currently returns `404` because the app schema exists only in the standalone `autoclipr` Postgres, not in Supabase's database.
- All 23 app tables in the standalone Postgres are **empty**, so there is no app data to preserve.
- Current media code uses **Supabase Storage**, not RustFS directly.
- Current code cannot use the standalone Postgres without a refactor of roughly 16 API repositories plus auth FK/trigger handling.

**Recommended path:** use Supabase's Postgres as the single app database, reuse existing Redis, and use Supabase Storage first. Optionally wire RustFS into Supabase Storage afterward. Leave the standalone Postgres idle.

## Assumptions

- Deploy `master` `af2c9ba` (latest design changes, removes `000_supabase_shim.sql`) or merge `autoclipr/dev01` into it first.
- Keep `.info` and `k8s/` local-only; both are gitignored.
- Expose services using NodePorts, matching the existing `.info` style.
- Initial URLs:
  - Web: `http://duo.lab.local:31002`
  - API: `http://duo.lab.local:31080`
  - Supabase: `http://duo.lab.local:31000`
  - Redis: `redis://redis.autoclipr.svc.cluster.local:6379`

## Phase 1 — Prepare Source and Secrets

1. Resolve branch: switch to `master` or merge `dev01`; do not deploy stale `dev01` accidentally.
2. Collect missing runtime secrets:
   - `OPENAI_API_KEY`
   - `DEEPSEEK_API_KEY`
   - Google OAuth credentials
   - Dodo/Stripe credentials
   - Resend/SMTP credentials
   - `ADMIN_EMAILS`
3. Generate `JWT_SECRET`; take Supabase keys/password from `.info`.
4. Add app values to `.info`: web URL, API URL, NodePorts, Supabase DB choice.
5. Create `k8s/app/` with:
   - `kustomization.yaml`
   - `configmap.yaml`
   - `secret.example.yaml` (no real secrets)
   - deployments
   - services
   - migration job
   - README

## Phase 2 — Migrate App Schema into Supabase

1. Snapshot the Supabase DB PVC first.
2. Run migrations against `db.supabase.svc.cluster.local` as `postgres`.
3. Apply `001` then `003` through `031`.
4. Skip `000_supabase_shim.sql`, `002_youtube_channels.sql`, and `RUN_youtube_channels.sql`.
5. Reload PostgREST schema cache with `NOTIFY pgrst, 'reload schema'`; restart `rest` if needed.
6. Verify `GET /rest/v1/profiles` returns `200` and `[]`, not `404`.
7. Update GoTrue:
   - `GOTRUE_SITE_URL=http://duo.lab.local:31002`
   - `GOTRUE_URI_ALLOW_LIST` includes `http://duo.lab.local:31002/**`
   - Restart `auth`.

## Phase 3 — Build Images

Build from repo root for API/workers; web from `apps/web`.

```bash
docker build -f apps/api/Dockerfile -t autoclipr-api:af2c9ba .
docker build -f apps/workers/Dockerfile -t autoclipr-workers:af2c9ba .
docker build -f apps/web/Dockerfile -t autoclipr-web:af2c9ba apps/web
```

`NEXT_PUBLIC_*` values are baked at build time. The web Dockerfile needs build args added, or a temporary `apps/web/.env.production`, for:

- `NEXT_PUBLIC_APP_URL`
- `NEXT_PUBLIC_API_URL`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`

Since there is no registry, import each image into both k3s nodes with `ctr -n k8s.io images import`, or set up a local registry. Pin images by SHA tag.

## Phase 4 — Kubernetes Manifests

Create workloads in namespace `autoclipr`:

| Workload | Port | Exposure | Probe | Notes |
|---|---:|---|---|---|
| `web` | 3000 | NodePort `31002` | HTTP `/` | Next standalone |
| `api` | 8080 | NodePort `31080` | HTTP `/health` | NestJS |
| `workers` | 8080 | ClusterIP/none | HTTP `/health` | ffmpeg + yt-dlp, 1 replica |
| `migrate` | — | none | Job | psql + migration ConfigMap |

Recommended resources:

- `web`: 100m/512Mi request, 1 CPU/1Gi limit.
- `api`: 250m/512Mi request, 1 CPU/1Gi limit.
- `workers`: 500m/2Gi request, 2 CPU/4Gi limit; `emptyDir` for `WORK_DIR` with 10–20Gi size limit.

Key env:

```text
NODE_ENV=production
DATABASE_URL=postgresql://postgres.<POOLER_TENANT_ID>:<SUPABASE_DB_PASSWORD>@supavisor.supabase.svc.cluster.local:5432/postgres
DATABASE_SSL=false
REDIS_URL=redis://redis.autoclipr.svc.cluster.local:6379
SUPABASE_URL=http://duo.lab.local:31000
SUPABASE_SERVICE_ROLE_KEY=<from .info>
SUPABASE_JWT_SECRET=<from .info>
SUPABASE_ANON_KEY=<from .info>
WEB_APP_URL=http://duo.lab.local:31002
NEXT_PUBLIC_APP_URL=http://duo.lab.local:31002
API_PUBLIC_URL=http://duo.lab.local:31080
ALLOWED_ORIGINS=http://duo.lab.local:31002
GOOGLE_REDIRECT_URI=http://duo.lab.local:31080/api/v1/platforms/youtube/callback
STORAGE_BUCKET_VIDEOS=videos
STORAGE_BUCKET_CLIPS=clips
STORAGE_BUCKET_EXPORTS=exports
STORAGE_BUCKET_AVATARS=avatars
WORK_DIR=/tmp/autoclipr
```

Use one `Secret` for credentials and one `ConfigMap` for non-secret values. Do not put real keys in tracked files.

## Phase 5 — Deploy and Verify

1. Run migration Job; wait for completion.
2. Deploy `api`, then `workers`, then `web`.
3. Verify:
   - `curl http://duo.lab.local:31080/health` returns `status: ok`
   - `curl http://duo.lab.local:31002` loads the web app
   - Supabase `/rest/v1/profiles` with service role returns `200`
   - Register/login creates a Supabase Auth user and a `profiles` row
   - Upload a small video creates a storage object
   - Worker consumes BullMQ job and generates clips
   - Download a clip
4. Check rollout/rollback:
   - `kubectl -n autoclipr rollout status deploy/api`
   - `kubectl -n autoclipr logs deploy/workers`
   - `kubectl -n autoclipr rollout undo deploy/api` if needed.

## Phase 6 — Optional RustFS Integration

RustFS is not used by app code directly. To use it, configure Supabase Storage API's S3 backend, not the app:

- `STORAGE_BACKEND=s3`
- `GLOBAL_S3_BUCKET=<bucket>`
- `GLOBAL_S3_ENDPOINT=http://rustfs.autoclipr.svc.cluster.local:9000`
- `GLOBAL_S3_PROTOCOL=http`
- `GLOBAL_S3_FORCE_PATH_STYLE=true`
- Use RustFS credentials from existing `rustfs-credentials` secret
- Keep `STORAGE_PUBLIC_URL=http://duo.lab.local:31000`

This is extra risk; the known-good option is to keep Supabase's file backend for the first deployment.

## Choose One Target

- **A. Supabase DB + Supabase file storage** — recommended, no app refactor, fastest to working.
- **B. Supabase DB + RustFS via Supabase Storage S3 backend** — uses RustFS, slightly more setup risk.
- **C. Standalone Postgres as app DB** — requires refactoring API repositories and auth FK/trigger handling; not recommended for this deployment.

No manifests have been applied and no application files have been changed yet.
