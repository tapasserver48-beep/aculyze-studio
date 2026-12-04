# Zara Pex Chat

A standalone, mobile-first, ChatGPT-style app with five modes:

- 💬 **Chat** — streaming AI chat
- 🔎 **Research** — web research with cited sources (DuckDuckGo-first, spam/adult blocklist, authority-aware ranking)
- 🗂️ **Plan** — turns a goal into a structured step-by-step checklist
- ✉️ **Mail** — drafts/polishes an email (**draft only — nothing is sent**)
- 🖼️ **Image** — image generation via NVIDIA

It is **completely independent** of the `aculyze-studio` app in the parent folder — its own Next.js project, its own dependencies, its own deploy.

## Stack
Next.js (App Router, React) with Node route handlers. The model is NVIDIA
(reuses `NVIDIA_API_KEY`); the research engine is plain HTTP (no browser), so it
runs anywhere Node runs.

## Run locally
```bash
cd zara-pex
npm install
# create .env.local with your key:
#   NVIDIA_API_KEY=nvapi-...
npm run dev        # http://localhost:4100
```

## Environment
| var | required | default |
|-----|----------|---------|
| `NVIDIA_API_KEY` | yes | — |
| `NVIDIA_MODEL` | no | `nvidia/nemotron-3.5-super-vl-120b-a12b` |
| `NVIDIA_IMAGE_MODEL` | no | `black-forest-labs/flux.1-schnell` |
| `NVIDIA_IMAGE_BASE_URL` | no | `https://ai.api.nvidia.com/v1/genai` |
| `NVIDIA_IMAGE_TIMEOUT_MS` | no | `45000` |
| `AUTH_SECRET` | no | generated &amp; stored in `data/secret` |
| `ZPEX_DATA_DIR` | no | `./data` |
| `REPLICATE_API_TOKEN` | no | — (enables Replicate for Image) |
| `REPLICATE_MODEL` | no | `black-forest-labs/flux-schnell` |

`.env.local` and the `data/` folder (users, signing secret) are git-ignored —
never commit them. Set a fixed `AUTH_SECRET` in production so sessions survive
redeploys.

## Accounts, rate limiting &amp; caching
- **Sign up / sign in** gates the app. Sessions use a signed, httpOnly cookie
  that lasts **90 days** — you stay signed in across refreshes and restarts, and
  are only logged out when you click **Log out**. Users are stored in
  `data/users.json` (passwords are scrypt-hashed).
- **Rate limiting** is per-user, per-feature (in-memory): chat 30/min, plan &amp;
  mail 20/min, research 10/min, image 8/min, auth ~10/min. Exceeding it returns
  `429`.
- **Caching** (in-memory, 1h TTL) returns identical **research** answers and
  **image** results instantly instead of recomputing.
- These are per-instance (single Node process). For multiple instances, back the
  store with a database and the rate-limiter/cache with Redis.

## Deploy
Any Node host. On Render: new Web Service, root `zara-pex`, build `npm install && npm run build`, start `npm start` (serves on `$PORT`/4100), and set `NVIDIA_API_KEY`.

## Image generation (NVIDIA or Replicate)
Chat, Research, Plan and Mail run on NVIDIA out of the box. For **Image**, the
provider is chosen automatically in `lib/image.js`:

- **Replicate (recommended, reliable).** Set `REPLICATE_API_TOKEN` (free from
  <https://replicate.com/account/api-tokens>) in `.env.local` and restart. It
  runs FLUX (`black-forest-labs/flux-schnell` by default; override with
  `REPLICATE_MODEL`) and returns an image URL — no per-account gating.
- **NVIDIA (fallback).** Used when no Replicate token is set. NVIDIA's hosted
  image endpoint is gated per account and may be unresponsive for some keys.
