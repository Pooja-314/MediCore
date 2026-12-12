# Live LLM setup

The AI assistant runs in one of three **truthfully labelled** modes:

| Mode | When | UI label |
|---|---|---|
| `live` | `LLM_PROVIDER` is a real provider, the key is set, and the provider answered | **Live LLM · provider / model** |
| `mock` | `LLM_PROVIDER=mock` (default), or a live provider is selected but misconfigured (e.g. no key) | **Mock (no LLM configured)** |
| `fallback` / `template` | The provider failed (timeout, auth, rate limit, network…) or the AI service is unreachable | **Fallback** plus the reason |

Mock and fallback answers are never reported as live: not in the API (`mode`, `live` fields), the UI, `AiInteraction.status`, or the audit log.

## 1. Choose a provider (ai-service environment only)
| `LLM_PROVIDER` | Default base URL | Default model | Key needed |
|---|---|---|---|
| `openai` | https://api.openai.com/v1 | gpt-4o-mini | yes |
| `groq` | https://api.groq.com/openai/v1 | llama-3.1-8b-instant | yes |
| `openrouter` | https://openrouter.ai/api/v1 | meta-llama/llama-3.1-8b-instruct | yes |
| `gemini` | https://generativelanguage.googleapis.com/v1beta/openai | gemini-2.0-flash | yes |
| `anthropic` | https://api.anthropic.com/v1 (native Messages API) | claude-haiku-4-5 | yes |
| `ollama` | http://localhost:11434/v1 (use `http://host.docker.internal:11434/v1` from Docker) | llama3.1 | no |
| `openai-compatible` | set `LLM_BASE_URL` | set `LLM_MODEL` | usually |
| `mock` | — | deterministic-template-v1 | no |

`LLM_MODEL` and `LLM_BASE_URL` override the preset. Model names change over time, so confirm the current name in your provider's console. Some providers offer free tiers (for example Groq or Gemini at the time of writing). Check their current terms; MediCore doesn't need any paid service.

## 2. Configure the key (never in code, never in chat)
- **Local:** put `LLM_PROVIDER=…`, `LLM_API_KEY=…` and optionally `LLM_MODEL=…` in `ai-service/.env`, or in the root `.env` for Docker Compose. `.env` files are git-ignored and excluded from Docker images.
- **Production:** inject them with your platform's secret manager into the **ai-service** only. The backend and frontend never receive the key.

## 3. Verify
```bash
cd ai-service && python -m scripts.llm_smoke     # exit 0 = live provider answered; prints no secrets
```
You can also sign in as an administrator, open **Settings → AI assistant status** and click **Run live LLM check**. This calls `GET /api/v1/ai/status?check=true`, which is admin-only and audited. Then ask a question on the AI Assistant page: the badge should read **Live LLM · provider / model**.

Typical `error_kind` values: `auth_error` (wrong key), `model_or_endpoint_not_found` (model name or base URL), `rate_limited`, `timeout`, `network_error`, `not_configured`.

## 4. Behaviour and safeguards
- **Deadlines:** 15 s per HTTP attempt and 25 s overall, with one retry, only on 429, 5xx, timeout or network errors. The backend waits up to `AI_TIMEOUT_MS` (30 s) and does not retry after a timeout.
- **What the model receives:**
  - Role-scoped aggregates and minimised appointment rows (time, department, doctor surname, status). No patient names, initials, MRNs, emails or phone numbers.
  - The question, with identifiers redacted.
  - A versioned system prompt (`ops-assistant/v1.2`).
  - The ai-service drops context keys that are not on its allow-list.
- **What is never sent:** API keys to the frontend, or patient identifiers to the model. Raw question text is not stored. `AiInteraction` keeps the mode, provider, model, latency, sources and a correlation ID.
- **Guardrails** (diagnosis, prescribing, record changes, prompt injection, exfiltration) and **role-based retrieval** run *before* any model call. Refused requests never reach the provider.
- **Disable:** set `AI_ENABLED=false` on the backend. The assistant then answers from deterministic templates, and the rest of the application is unaffected.

## 5. What has been verified
- The provider plumbing (OpenAI-compatible and Anthropic request formats, retries, error classification, deadlines, honest labelling, no key leakage) is covered by automated tests against fake HTTP transports.
- The full chain backend → ai-service → HTTP was exercised against a **local OpenAI-compatible stand-in server**. This proves the wiring, not model quality.
- **A real provider has not been called**, because no API key was available. Live verification requires `LLM_API_KEY` (plus `LLM_PROVIDER`) to be set in the ai-service environment.
