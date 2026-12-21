# SiteIQ — Live Link Deployment Guide (free, ~20 minutes)

Teacher wants a live link. This package puts **everything in ONE free
Render web service** (API + scan worker + web UI in a single container),
with a free MongoDB Atlas database and free Upstash Redis queue.
No card needed anywhere. You deploy it yourself from your accounts —
**never paste any password/key/connection string in chat.**

---

## Environment variables — the full list, up front

| Variable | Required? | Where it comes from |
|---|---|---|
| `MONGODB_URI` | **Yes — you paste** | MongoDB Atlas (Step 2) |
| `REDIS_URL` | **Yes — you paste** | Upstash Redis (Step 3) |
| `SITEIQ_JWT_SECRET` | Yes — automatic | Render generates it (in `render.yaml`) |
| `SITEIQ_GITHUB_TOKEN_SECRET` | Automatic | Render generates it |
| `SITEIQ_AI_API_KEY` | **Optional** | Your separate SiteIQ Groq key. Leave blank = AI explanations honestly show "not configured". Add later anytime: Render → your service → Environment |
| Everything else (`NODE_ENV`, scan limits, concurrency, `CORS_ORIGIN`, `WEB_DIST_PATH`) | Automatic | Already set in `render.yaml` — don't touch |

That's it: **you only ever paste 2 values** (3rd optional).

---

## Step 1 — Upload the files to GitHub (2 min)

1. Unzip `SiteIQ_Live_Deploy.zip`.
2. Open github.com/Adityakarmakar1/capstone2026 → **Add file → Upload files**.
3. Drag in **everything inside** the unzipped folder (root files
   `Dockerfile.render`, `render.yaml`, this guide, plus the `apps/`,
   `packages/`, `scripts/` folders). GitHub replaces the changed files
   and adds the new ones.
4. Commit message: `feat: single-service Render deployment (live link)` → **Commit changes**.

## Step 2 — MongoDB Atlas free database (5 min)

1. Go to mongodb.com/cloud/atlas → sign up / log in (Google login is fine).
2. **Create** a cluster → choose **M0 FREE** → provider AWS → region
   **Mumbai (ap-south-1)** → name it `siteiq` → Create.
3. Security Quickstart: create a database user — username `siteiq`,
   click **Autogenerate Secure Password**, copy and save that password
   somewhere private → **Create User**.
4. "Where would you like to connect from?" → **My Local Environment** →
   in IP Access List add **`0.0.0.0/0`** (Render's IP changes, so this
   is required) → Finish.
5. Wait ~1 min for the cluster → **Connect** → **Drivers** → copy the
   connection string. It looks like:
   `mongodb+srv://siteiq:<password>@siteiq.xxxxx.mongodb.net/?retryWrites=true...`
6. Replace `<password>` with your saved password, and add `/siteiq`
   right before the `?`:
   `mongodb+srv://siteiq:YOURPASS@siteiq.xxxxx.mongodb.net/siteiq?retryWrites=true&w=majority`
   → This whole string is your **`MONGODB_URI`**. Keep it private.

## Step 3 — Upstash Redis free queue (3 min)

1. Go to console.upstash.com → sign up / log in (GitHub login is fine).
2. **Create Database** → Redis → name `siteiq` → region **ap-south-1 (Mumbai)**
   → leave TLS enabled → Create.
3. On the database page, find the connection URL — it starts with
   **`rediss://default:...@...upstash.io:6379`**. Copy it.
   → This is your **`REDIS_URL`**. Keep it private.
   (The code now correctly handles the username/password/TLS in this URL.)

## Step 4 — Render Blueprint deploy (5 min + build wait)

1. Go to dashboard.render.com → **New +** → **Blueprint**.
2. Connect your GitHub and select the **capstone2026** repository.
   Render reads `render.yaml` automatically — one free web service
   named `siteiq`, Docker, Singapore region.
3. It will ask for the secret values:
   - `MONGODB_URI` → paste from Step 2
   - `REDIS_URL` → paste from Step 3
   - `SITEIQ_AI_API_KEY` → paste your SiteIQ Groq key, or leave blank
4. Click **Apply / Create**. First build takes ~5–10 minutes
   (it downloads the Playwright/Chromium image — that's what makes
   real scans work hosted, unlike the local 0-pages problem).
5. When it says **Live**, your link is at the top:
   `https://siteiq-xxxx.onrender.com` ← **this is the teacher's link.**
   Check `https://siteiq-xxxx.onrender.com/health` — should show
   `"status":"ok"` with db and queue connected.

## Step 5 — First account + teacher demo (3 min)

1. Open your live link → **Register** with your email + a strong password.
   (First registration adopts the seeded dev account, so nothing is lost.)
2. Create a project → run a test scan on `https://example.com`
   (max pages 5) → confirm pages crawl and findings appear.
   **Do this test before showing the teacher.**
3. Optional but recommended: register a second account for the teacher
   (e.g. `teacher@siteiq.demo` + a password you share with them) and
   run one scan in it, so they open the link and immediately see results.
   Never share your own password.

## Honest free-tier limits — know these before the demo

- **Cold start:** free service sleeps after ~15 min idle; first open
  takes ~50 seconds. **Open the link yourself 2 minutes before**
  showing the teacher so it's awake.
- **512MB RAM** shared by API + worker + Chromium. Scans are capped at
  **10 pages by default, 15 max, 1 page at a time** (set in
  `render.yaml`). Small/medium sites are fine; a huge heavy site may
  fail or restart the service — demo with a modest site.
- **Registration is open** to anyone with the link (that's how the
  teacher gets in). Use strong passwords; don't put anything private in it.
- Atlas M0 = 512MB storage, Upstash free = generous command quota —
  both far beyond demo needs.
- If a scan stays "queued": check Render → Logs for worker errors
  (usually a wrong `REDIS_URL`). If `/health` shows db disconnected:
  re-check `MONGODB_URI` password and the `0.0.0.0/0` network rule.

## What changed in the code (for your viva)

- `Dockerfile.render` + `scripts/render-entrypoint.sh` — one container:
  worker in background (auto-restart), API in foreground, Chromium
  bundled via the official Playwright image.
- `render.yaml` — Render Blueprint: free plan, health check `/health`,
  generated secrets, free-tier scan limits.
- API serves the web build same-origin (`apps/api/src/app.ts`), binds
  `0.0.0.0:$PORT` (`apps/api/src/index.ts`) — one URL for UI + API.
- **Bug fixed:** Redis connection parsing dropped username/password/TLS,
  so managed Redis (Upstash `rediss://`) could never connect. Now
  `redisConnectionFromUrl` in `packages/shared/src/redis.ts` (unit-tested)
  is used by both API and worker.
- Worker concurrency is env-controlled (`WORKER_CRAWL_CONCURRENCY=1`
  on free tier). Local docker-compose setup is untouched.
