# Anime Garment & Identity Studio

Kai King's AI Studio app. Upload a portrait plus garment photos (underwear, thongs, apparel) and it generates high-fidelity anime art that keeps your face, locs and hair structure, and the exact garment details: silhouette, color, print and fabric.

Live on Cloud Run in the `my-battle-buddie` Google Cloud project (region `europe-west1`):
https://kai-kings-google-ai-studio-git-455761433689.europe-west1.run.app

## Stack

- React 19 + Vite + Tailwind CSS 4 frontend (`src/`)
- Express server in TypeScript run with `tsx` (`server.ts`, `server/`)
- Google Gen AI SDK (`@google/genai`), via a Gemini API key or Vertex AI

## How it works

1. `POST /api/analyze-features` sends the photos to the text model, which returns JSON describing facial features, hair and each garment.
2. The image models generate the anime render using the locked AnimeLock prompt plus those features. Models in `IMAGE_MODELS` are tried in order.
3. If Google safety-blocks a render, `server/safetyRetry.ts` retries with a softened prompt. After that come optional fallbacks: Fal (`server/falFallback.ts`, only when `FAL_KEY` is set) and Hugging Face Spaces (`server/hfFallback.ts`).

## Run locally

Needs Node 22.

```bash
npm install
cp .env.example .env   # then fill in GEMINI_API_KEY
npm run dev            # http://localhost:3000
```

| Script | What it does |
| --- | --- |
| `npm run dev` / `npm start` | Start the Express server (serves the API and the app) |
| `npm run build` | Vite production build into `dist/` |
| `npm run lint` | TypeScript type check |
| `npm run clean` | Remove build output |

## Environment

All keys live in `.env` locally or in Cloud Run env vars and secrets. Never commit them.

| Variable | Needed | Notes |
| --- | --- | --- |
| `GEMINI_API_KEY` | Yes, unless using Vertex | Gemini API key |
| `APP_URL` | Optional | Public URL of the app |
| `GOOGLE_GENAI_USE_VERTEXAI` | Optional | `true` to use Vertex AI with the Cloud Run service account |
| `GOOGLE_CLOUD_PROJECT` / `GOOGLE_CLOUD_LOCATION` | With Vertex | e.g. `my-battle-buddie` / `global` |
| `GOOGLE_CLOUD_IMAGE_LOCATION` | Optional | Vertex location for image calls, default `global` |
| `IMAGE_MODELS` | Optional | Comma-separated image models, tried in order |
| `TEXT_MODEL` | Optional | Model for feature and garment analysis |
| `ANIMELOCK_PROMPT` | Optional | Replaces the built-in AnimeLock prompt. Keep private prompts here, not in git |
| `FAL_KEY`, `FAL_IMAGE_MODEL` | Optional | Fal image-edit fallback |
| `HF_TOKEN`, `HF_SPACES` | Optional | Hugging Face Spaces fallback |

See [docs/VERTEX_AI_SETUP.md](docs/VERTEX_AI_SETUP.md) for the Vertex AI setup.

## Deploy

The `Dockerfile` builds the production image. The Cloud Build trigger runs `docker build . -f Dockerfile` and deploys to Cloud Run on port 8080. Keys are read from the environment at request time and are never baked into the image.

## Checks

`.github/workflows/webpack.yml` (Build check) runs `npm ci`, the type check and the Vite build on every push and PR to `main`.

## Test scripts

`scripts/` has quick manual checks for the fallbacks and image input: `test-fal.ts`, `test-hf.ts`, `test-image-input.ts`, `test-safety.ts`. Run one with `npx tsx scripts/<name>.ts`.
