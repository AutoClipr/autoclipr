# AutoClipr on k3s: design

Current design for running `web`, `api`, and `workers` in the `autoclipr` namespace of the k3s cluster. `README.md` in this directory has the deploy steps and prerequisites. This file explains why the pieces are the way they are.

## Components

| Workload | Image | Port | Exposure | Config source |
|---|---|---:|---|---|
| `web` | `localhost:5000/autoclipr/web:master` | 3000 | Ingress `app.autoclipr.com` | secret `autoclipr-web-env` |
| `api` | `localhost:5000/autoclipr/api:master` | 8080 | Ingress `api-dev.autoclipr.com` | secret `autoclipr-api-env` |
| `workers` | `localhost:5000/autoclipr/workers:master` | 8080 (health only) | none | secret `autoclipr-worker-env` |

Backing services, all in-cluster except Supabase's public API:

- Postgres: Supabase's `db` service in namespace `supabase` (`db.supabase.svc.cluster.local:5432`), database `postgres`.
- Supabase API gateway: `https://supabase.autoclipr.com`.
- Redis: `redis.redis.svc.cluster.local:6379`, no password.
- Object storage: Supabase Storage. RustFS is not wired in.

## Config layout

Each workload reads one secret and nothing else. There is no ConfigMap.

- `autoclipr-worker-env` holds exactly the keys in `apps/workers/.env`. The worker reads only these.
- `autoclipr-api-env` holds the keys `apps/api` reads, including the Supabase and OAuth settings.
- `autoclipr-web-env` holds the `NEXT_PUBLIC_*` values the web app reads at runtime, plus `ADMIN_EMAILS` and `YOUTUBE_API_KEY`.

Templates live in `k8s/secrets/autoclipr-<service>-env.example.yaml`. The filled copies are gitignored (`k8s/secrets/autoclipr-*-env.yaml`). Never commit a filled copy.

`NEXT_PUBLIC_*` values are also baked into the web image at build time by `build/web.yaml`. Those build-time values must match the web secret.

## Storage

- **Worker scratch space:** `workers-work` PVC, 2Gi, `longhorn`, `ReadWriteOnce`, mounted at `/tmp/autoclipr`. `WORK_DIR` points there. Each job writes its source video, audio, and clips under its own folder, and the worker removes the folder when the job finishes.
- The workers deployment uses `strategy: Recreate`. A `ReadWriteOnce` claim can only attach to one pod at a time, so the old pod has to release it before the new one starts. This means a short outage on each workers rollout.
- The 2Gi size is small for long source videos. Watch disk use, or raise the claim size if jobs fail with `ENOSPC`.

## Images and registry

- The in-cluster registry is a plain-HTTP, no-auth service at `10.43.182.184:5000`.
- The node mirror in `k8s/node/registries.yaml` maps `localhost:5000` to that service. Pods pull `localhost:5000/...`, and that is what the deployments reference.
- The build jobs in `build/` push to `10.43.182.184:5000` directly. They clone `master` from Gitea, so the code in the image is whatever is on `master` at build time.
- Apply each build job by hand, watch it finish, then roll out its deployment. Build jobs are not in `kustomization.yaml`, so a routine `kubectl apply -k` never reruns them.

## Health and rollout

- `api` and `workers` expose `/health`. `workers` uses it only for readiness and liveness, because it has no HTTP traffic.
- Changing a secret does not restart pods. After a secret changes, run `kubectl -n autoclipr rollout restart deployment/<name>`.
- Roll back with `kubectl -n autoclipr rollout undo deployment/<name>`.

## Operations and checks

- Workers: `kubectl -n autoclipr logs deploy/workers`. Look for `JOB start`, `JOB done`, and `JOB failed` lines. The New Relic agent logs `EACCES` on `newrelic_agent.log` at startup. It is harmless, but it is noise.
- Backups: see `k8s/node/BACKUPS.md`. The Longhorn backup target is set in the cluster and is not defined in this directory.
- The yt-dlp proxy in `YTDLP_PROXY` must list several exit IPs, comma-separated. A single IP fails outright when YouTube flags it.

## Open items

- **App database schema:** Supabase's `public` schema must be migrated from `supabase/migrations/` before the API works. Skip `002_youtube_channels.sql`, which duplicates `001`.
- **Storage buckets:** `videos`, `clips`, `exports`, and `avatars` must exist in Supabase Storage.
- **Domains:** the old ConfigMap used `app.autoclipr.com` and `api-dev.autoclipr.com`, while the worker's `APP_URL` is `dev.autoclipr.com`. Confirm the intended values before go-live.
- **Empty secret values:** the Dodo product IDs, `RESEND_WEBHOOK_SECRET`, `ADMIN_EMAILS`, and `YOUTUBE_API_KEY` are still empty in the cluster secrets.
- **Rotation:** credentials that appeared in a session transcript need rotating before this goes to production. See the list in the session notes.
