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

`.env.local` is git-ignored — never commit your key.

## Deploy
Any Node host. On Render: new Web Service, root `zara-pex`, build `npm install && npm run build`, start `npm start` (serves on `$PORT`/4100), and set `NVIDIA_API_KEY`.

## Note on image generation
Chat, Research, Plan and Mail work on NVIDIA out of the box. **Image** depends on
NVIDIA's hosted image models (`ai.api.nvidia.com`), which are gated per account
and were unresponsive during initial testing for this key. If images time out,
either the account needs an image-model (FLUX / SDXL) enabled, or swap the
provider — `lib/nvidia.js#generateImage` is the only place to change, and the
model is `NVIDIA_IMAGE_MODEL`. (Replicate or OpenAI are easy drop-ins.)
