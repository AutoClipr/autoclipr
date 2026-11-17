# Local run tasks

Checklist to run AutoClipr on this machine. Ordered; check items off as you go.

## 0. Current state

Already done on this machine/cluster:

- [x] k8s namespace `autoclipr` with Postgres, Redis, RustFS (NodePorts in `.info`)
- [x] `psql` and `redis-cli` installed
- [x] All SQL migrations applied to the k8s Postgres (23 tables)
- [x] RustFS credentials generated and stored in secret `rustfs-credentials`

Still missing:

- [ ] Node.js 20+ / npm
- [ ] ffmpeg / ffprobe / yt-dlp
- [ ] `.env` files
- [ ] App dependencies installed
- [ ] **Supabase Auth + Storage** (see step 2 — required)

> Important: `supabase/migrations/000_supabase_shim.sql` only makes the *SQL* run on
> vanilla Postgres. It does **not** provide Supabase Auth, Storage, or PostgREST.
> The web app signs in through Supabase Auth, and the API stores media through the
> Supabase Storage API. RustFS is S3-only and is **not** used by the current code.

## 1. Install tooling

```bash
# Node 20
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y nodejs

# Media tools
apt-get install -y ffmpeg python3-pip
curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp \
  -o /usr/local/bin/yt-dlp && chmod +x /usr/local/bin/yt-dlp

# Optional: Supabase CLI only if you choose the fully local path (step 2B)
npm install -g supabase
```

Verify: `node -v`, `npm -v`, `ffmpeg -version`, `ffprobe -version`, `yt-dlp --version`.

## 2. Choose the Auth/Storage backend

### Option A — Hosted Supabase (fastest; recommended)

- [ ] Create/open a Supabase project (e.g. `mkwbdscwxpisrazqegtw`).
- [ ] Keep app data in the k8s Postgres (already migrated) or switch `DATABASE_URL`
      to Supabase's pooler.
- [ ] Collect from Supabase → Settings → API: `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
      `SUPABASE_SERVICE_ROLE_KEY` (and `SUPABASE_JWT_SECRET` if shown).
- [ ] Create storage buckets `videos`, `clips`, `exports`, `avatars`.
- [ ] Auth → URL Configuration: Site URL `http://localhost:3000`,
      redirect `http://localhost:3000/**`.
- [ ] Enable the Google provider if you need YouTube login/posting.

### Option B — Fully local Supabase (`supabase start`)

- [ ] Docker running (already installed).
- [ ] `supabase start` — uses `supabase/config.toml` ports 54321/54322/54323.
- [ ] `supabase status` → copy API URL and anon/service keys into `.env`.
- [ ] **Do not apply `000_supabase_shim.sql` to a real Supabase DB** — it replaces
      Supabase's `auth.uid()` and creates a stub `auth.users`.
- [ ] **`002_youtube_channels.sql` is redundant with `001`** (same table/index/policy),
      so `supabase db reset` will fail on it. Skip/rename it (or make it idempotent)
      before resetting.

## 3. Root `.env` (API + workers)

```bash
cp .env.example .env
```

Fill at minimum:

| Variable | Local value |
|----------|-------------|
| `DATABASE_URL` | `postgresql://postgres:REPLACE_WITH_POSTGRES_PASSWORD@duo.lab.local:31227/autoclipr` (or Supabase pooler) |
| `REDIS_URL` | `redis://duo.lab.local:30296` (or `redis://localhost:6379`) |
| `SUPABASE_URL` | from Supabase (`http://127.0.0.1:54321` for Option B) |
| `SUPABASE_ANON_KEY` | from Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | from Supabase (server only) |
| `SUPABASE_JWT_SECRET` | from Supabase if available |
| `JWT_SECRET` | any long random string (32+ chars) |
| `API_PUBLIC_URL` | `http://localhost:8080` |
| `WEB_APP_URL` | `http://localhost:3000` |
| `ALLOWED_ORIGINS` | `http://localhost:3000` |
| `STORAGE_BUCKET_VIDEOS` | `videos` |
| `STORAGE_BUCKET_CLIPS` | `clips` |
| `STORAGE_BUCKET_EXPORTS` | `exports` |
| `STORAGE_BUCKET_AVATARS` | `avatars` |
| `OPENAI_API_KEY` | real key (Whisper captions) |
| `LLM_PROVIDER` | `deepseek` |
| `DEEPSEEK_API_KEY` | real key (hook analysis) |
| `FFMPEG_PATH` / `FFPROBE_PATH` / `YTDLP_PATH` | `ffmpeg` / `ffprobe` / `yt-dlp` |

Leave campaign/retention flags off. Do not commit `.env`.

## 4. `apps/web/.env`

Next.js reads only env files inside `apps/web`:

```bash
cat > apps/web/.env <<'EOF'
NEXT_PUBLIC_APP_URL=http://localhost:3000
NEXT_PUBLIC_API_URL=http://localhost:8080
NEXT_PUBLIC_SUPABASE_URL=<same as SUPABASE_URL>
NEXT_PUBLIC_SUPABASE_ANON_KEY=<same anon key>
NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=
EOF
```

## 5. Database migrations

The k8s DB is already migrated. For a fresh DB:

```bash
export PGPASSWORD=postgres
PSQL="psql -h duo.lab.local -p 31227 -U postgres -d autoclipr -v ON_ERROR_STOP=1"

$PSQL -f supabase/migrations/000_supabase_shim.sql   # vanilla Postgres only
$PSQL -f supabase/migrations/001_initial_schema.sql
# skip 002: duplicate of 001
for f in supabase/migrations/0{03..31}_*.sql supabase/migrations/RUN_youtube_channels.sql; do
  $PSQL -f "$f"
done
```

- [ ] Migrations applied
- [ ] Buckets `videos`, `clips`, `exports`, `avatars` exist in the chosen Supabase storage

## 6. Google OAuth (optional, for YouTube posting)

- [ ] Google Cloud Console → OAuth client redirect:
      `http://localhost:8080/api/v1/platforms/youtube/callback`
- [ ] Enable YouTube Data API v3
- [ ] Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` in `.env`

## 7. Install dependencies

No root workspace; install per app:

```bash
(cd apps/api && npm install)
(cd apps/workers && npm install)
(cd apps/web && npm install)
```

## 8. Run the services

Three terminals (or background them):

```bash
# API  -> http://localhost:8080/health
(cd apps/api && npm run start:dev)

# Workers
(cd apps/workers && npm run start:dev)

# Web -> http://localhost:3000
(cd apps/web && npm run dev)
```

Check:

- [ ] `curl http://localhost:8080/health` returns OK
- [ ] Worker logs show a BullMQ worker connected to Redis
- [ ] `http://localhost:3000` loads

## 9. Smoke test

- [ ] Register / log in (Supabase Auth)
- [ ] Profile sync succeeds (`POST /api/v1/auth/sync`)
- [ ] Connect a YouTube channel (if OAuth configured)
- [ ] Import a video URL and let the worker process it
- [ ] Download a clip
- [ ] Confirm files appear in Supabase Storage buckets

## 10. Troubleshooting

| Symptom | Check |
|---------|-------|
| API warns `DATABASE_URL not set` | root `.env` exists and starts with a single `DATABASE_URL=` line |
| CORS errors in browser | `ALLOWED_ORIGINS` includes `http://localhost:3000` |
| BullMQ connection refused | `REDIS_URL` reachable (`redis-cli -h HOST -p PORT ping`) |
| Supabase auth redirect loop | Site URL / redirect URLs include `http://localhost:3000/**` |
| Upload fails | bucket names match `STORAGE_BUCKET_*`; service role key is the secret one |
| Worker can't find binaries | set `FFMPEG_PATH`, `FFPROBE_PATH`, `YTDLP_PATH` to absolute paths |
| YouTube downloads blocked | set `YTDLP_PROXY` / `YTDLP_COOKIES_FILE` |
| `002` migration fails | expected duplicate of `001`; skip it |
| `000` shim applied to Supabase | restore real Supabase `auth.uid()` (reset local DB) |
