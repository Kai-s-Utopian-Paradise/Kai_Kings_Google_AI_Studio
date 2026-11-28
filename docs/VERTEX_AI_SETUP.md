# Switch Gemini calls to Vertex AI (use my-battle-buddie's $300 credits)

## Why
- Today `server.ts` calls the **Gemini Developer API with `GEMINI_API_KEY`** (an AI Studio key).
- Google Cloud Free Trial ($300 Welcome) credits **cannot** pay for Gemini API / AI Studio usage
  for accounts opened after March 2, 2026 (https://aistudio.google.com/docs/billing).
- Free Trial credits **can** pay for Vertex AI (Gemini platform) if the trial was started / the
  account was upgraded **before November 16, 2026** (https://docs.cloud.google.com/free/docs/free-cloud-features).
  The my-battle-buddie credits expire Dec 29, 2026, so the trial began around Sept 30, 2026, which is eligible.
- **Do NOT upgrade the billing account to paid now**: upgrading on/after Nov 16, 2026 makes the credits
  ineligible for Vertex AI.

## What this branch changes
Opt-in only. With no new env vars, behavior is identical to `main` (API key path).
Setting `GOOGLE_GENAI_USE_VERTEXAI=true` makes the server use Vertex AI with the Cloud Run
service account (no API key). The startup log prints which backend is active.

## Commands (run in Cloud Shell as project Owner)
```bash
PROJECT=my-battle-buddie
REGION=europe-west1
SERVICE=kai-kings-google-ai-studio-git

# 1. Enable Vertex AI API
gcloud services enable aiplatform.googleapis.com --project=$PROJECT

# 2. Find the service's runtime service account (blank = default compute SA)
SA=$(gcloud run services describe $SERVICE --region=$REGION --project=$PROJECT \
  --format='value(spec.template.spec.serviceAccountName)')
SA=${SA:-455761433689-compute@developer.gserviceaccount.com}; echo $SA

# 3. Let it call Vertex AI
gcloud projects add-iam-policy-binding $PROJECT \
  --member="serviceAccount:$SA" --role=roles/aiplatform.user

# 4. After this branch is merged and deployed, turn Vertex on
gcloud run services update $SERVICE --region=$REGION --project=$PROJECT \
  --update-env-vars=GOOGLE_GENAI_USE_VERTEXAI=true,GOOGLE_CLOUD_PROJECT=$PROJECT,GOOGLE_CLOUD_LOCATION=global

# Rollback (back to API key)
gcloud run services update $SERVICE --region=$REGION --project=$PROJECT \
  --update-env-vars=GOOGLE_GENAI_USE_VERTEXAI=false
```

## Verify
- Cloud Run logs show `Gemini backend: Vertex AI`.
- Billing > Reports, filter Service = Vertex AI: cost should be offset by "Free Trial" credits.
- If a model returns 404 on Vertex, check the model ID in Vertex AI Model Garden for `global`.
- Recommended: Billing > Budgets & alerts, add a budget (e.g. $250) on the billing account.
