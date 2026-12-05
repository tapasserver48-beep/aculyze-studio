# Zara Pex Chat

A standalone, mobile-first, ChatGPT-style app. Just type — it **auto-detects**
what you want (a "＋" menu can force a mode). Attach files/images, paste from the
clipboard, or use the 🎤 mic.

- 💬 **Chat** — streaming AI chat with visible step-by-step reasoning; **sees
  attached images** (vision) and **reads attached PDF/DOCX/TXT/CSV**
- 🔎 **Research** — web research with cited sources (DuckDuckGo-first, spam/adult blocklist, authority-aware ranking)
- 🗂️ **Plan** — turns a goal into a structured step-by-step checklist
- ✉️ **Mail** — drafts/polishes an email (**draft only — nothing is sent**)
- 🖼️ **Image** — image generation via NVIDIA (live progress; no daily-token cost)
- 📊 **PPT** — "make a deck about X" → outline + download **.pptx**
- 📄 **Export** — turn any answer into **PDF** or **DOCX** (one click)

Documents are generated server-side with pure-JS libraries (pdf-lib, docx,
pptxgenjs) and streamed to your device — nothing is stored.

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

## Device-only — the server stores nothing
By design there are **no accounts and no server-side storage** (no funds for a
database). The server is a pure, stateless API in front of NVIDIA.
- **Your data lives on your device.** Profile, chat history, theme, and the daily
  token count are all kept in the browser's local storage. Nothing is uploaded.
- **Daily token budget:** **220,000 tokens per device per day** (resets at
  midnight), tracked and enforced on the device. See it in the profile panel.
- **Reasoning:** Chat streams the model's real step-by-step thinking into a
  collapsible **Thinking** block above the answer.
- **Context window:** history is trimmed to the most recent turns server-side so
  long chats never overflow the model.
- **Rate limiting:** in-memory, per-IP, per-feature (chat 30/min, plan &amp; mail
  20/min, research 10/min, image 8/min) to protect the API — ephemeral RAM, not
  stored. Returns `429` when exceeded.
- **Caching:** in-memory, 1h TTL for identical **research** and **image**
  requests (ephemeral RAM).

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
