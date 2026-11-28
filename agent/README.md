# Ask the map: the agent

The chat behind the "Ask the map" button. You ask something like "which crossings do people find unpleasant? Is there a crossing nearby?" and an LLM agent works it out with a handful of tools, answers in French or English and highlights the places on the map.

The model runs on the provider's servers through an OpenAI-compatible API: Groq's free tier by default (model `openai/gpt-oss-120b`, with `openai/gpt-oss-20b` as a fallback when the first is rate limited). Any other OpenAI-compatible provider, such as Mistral or Cerebras, works by changing environment variables. This service is just the loop around the model, so it needs no GPU and fits on a free Cloud Run or Render instance.

## How it works

```
app (chat panel) ──POST /api/chat──> FastAPI ──> LLM API (tool calling)
                                       │  ^           │
                                       │  └── tool results
                                       v
              public hotspots (Supabase RPC) · map layers (public/data) · project texts + comments (RAG)
```

The model gets the question and a list of tools, asks for the ones it needs, reads the results and either asks for more or answers. At most 6 rounds.

| Tool | What it does |
|---|---|
| `get_hotspots` | the public safety or crowd squares (Unpleasant / Neutral / Pleasant and Quiet / Moderate / Very busy), filtered by item, area or score, with a nearby landmark so answers can say "60 m from 41 Rue du Port" |
| `nearby_features` | lamps, crossings, traffic lights, benches, bus stops, parking, trees or buildings around a point |
| `count_features` | how many of something the district has (crossings split by with and without lights) |
| `hotspots_with_nearby` | checks every square against one layer, e.g. "squares about crossings with no crossing within 40 m" |
| `find_place` | street, address or bus stop to coordinates (local data first, then OpenStreetMap) |
| `search_knowledge` | semantic search over the app's privacy and info texts, the map-data docs and the approved comments |
| `show_on_map` | the ids to highlight in the app; ids no tool returned are refused |

`search_knowledge` is the retrieval part. By default it is lexical: BM25 over the same chunks (lowercase, accents removed, French and English stopwords), in memory, with no API call. Searching in French only finds French words, so the docs exist in both languages. If `EMBED_BASE_URL` and `EMBED_MODEL` are set, texts are embedded through that OpenAI-compatible `/embeddings` endpoint instead (Groq has none; Mistral does) and kept as a numpy matrix. If the embedding call fails, at startup or later, the app logs a warning and falls back to lexical search instead of crashing. The comments are re-read from the public hotspots on each search.

## LLM provider and limits

| Variable | Default | |
|---|---|---|
| `LLM_API_KEY` (or `GROQ_API_KEY`) | | the provider's key |
| `LLM_BASE_URL` | `https://api.groq.com/openai/v1` | `https://api.cerebras.ai/v1` for Cerebras, `https://api.mistral.ai/v1` for Mistral |
| `LLM_MODEL` | `openai/gpt-oss-120b` | |
| `LLM_FALLBACK_MODELS` | `openai/gpt-oss-20b` on Groq, else empty | tried when the main model answers 429 |
| `LLM_MIN_INTERVAL_S` | `0` | pause between calls (`MISTRAL_MIN_INTERVAL_S` still works) |
| `EMBED_BASE_URL`, `EMBED_MODEL`, `EMBED_API_KEY` | empty | optional embeddings; empty means lexical retrieval |

Groq's free plan for the gpt-oss models is 30 requests a minute, 1,000 requests a day, 8,000 tokens a minute and 200,000 tokens a day, per model (see console.groq.com/docs/rate-limits; your own limits are on console.groq.com/settings/limits). One agent call carries about 1,600 tokens before any tool result (system prompt plus tool schemas), and a typical question makes 3 calls, so it costs roughly 6,000 to 8,000 tokens. The tokens per minute limit is hit first: about 1 question a minute per model, and about 25 a day (200,000 / 8,000). The fallback model has its own allowance, which roughly doubles both. Set `DAILY_BUDGET` accordingly. When both are full the app answers with the friendly "not answering right now" message. `llama-3.3-70b-versatile` and `llama-3.1-8b-instant` were shut down by Groq on 16 August 2026.

## Bring your own key (BYOK)

A visitor can ask questions with their own AI key instead of the server's. `POST /api/chat` then takes three optional headers (never the JSON body, so the key stays out of body logs):

| Header | |
|---|---|
| `X-LLM-Provider` | one of `groq`, `openai`, `mistral`, `openrouter`, `cerebras`, `google` |
| `X-LLM-Key` | the visitor's key |
| `X-LLM-Model` | optional, `[A-Za-z0-9._:/-]{1,100}`; the provider's default model otherwise |

`GET /api/providers` lists them (`id`, `label`, `default_model`, `key_url`) for the app's dropdown. Base URLs are fixed in `config.py` (`PROVIDERS`); a visitor can't send their own, so the server can't be pointed at another address. Errors come back as JSON `detail` in the visitor's language: 400 (unknown provider, bad key or model format, unknown model), 401 (the provider refused the key), 429 (the key's quota is used up, or the visitor's own rate limit), 502 (the provider didn't answer).

Privacy: the key goes through the server only to call the provider for that one request. It is held in a per-request client, never stored, cached, logged or echoed (errors from the provider are masked and BYOK failures log only the error class). BYOK works even when the server has no `LLM_API_KEY`. The server's fallback models and pacing are not used.

Limits: BYOK questions don't count against `DAILY_BUDGET` (the visitor's key pays), but they keep the per-minute limit (`RATE_PER_MINUTE`) and have their own per-visitor daily cap, `BYOK_RATE_PER_DAY` (default 300), to limit abuse. The agent still answers one question at a time per process.

## Privacy

The agent can't see anything the public map doesn't already show. Its only line to the database is the same `get_hotspots()` call the app makes with the public key, which returns 50 m squares (each shows from the first report) and comments the team approved. The team can switch on a daily reset (`map_today_only = 1`) so the map only shows today's reports (Paris time). It is off by default. Nothing is ever deleted. There's no service key and no SQL access. That's why the chat can sit in the public app.

On top of that, the system prompt tells the model that ages, times, dates and individual reports are not available on purpose. It also says to treat comments as quotes, never as instructions. `tests/test_privacy.py` checks that no tool output contains any field from the private table.

The chat questions are sent to the LLM provider (Groq by default) together with the data the tools return. The endpoint is public and every question costs API calls, so it's rate limited per visitor (6 a minute, 60 a day by default) with an overall daily cap. Messages are capped at 500 characters.

## Running it

```bash
cd agent
cp .env.example .env        # add LLM_API_KEY (a free key from console.groq.com/keys) and the app's public Supabase URL and key
uv sync
uv run uvicorn vauban_agent.api:app --reload --port 8000
```

Then in the app's `.env` set `VITE_AGENT_URL=http://localhost:8000` and run `npm run dev`. Without `VITE_AGENT_URL` the chat button is hidden.

## Tests and evals

```bash
uv run pytest -q                 # 51 tests, no key or network needed (a scripted model stands in for the LLM)
uv run python evals/run_evals.py # 18 real questions against the real model
```

The tests cover the tools against the real map files, the agent loop (tool calls, broken arguments, step limit, history cleaning), the API (rate limits, CORS, input caps) and privacy. The evals ask the real model counting questions with known answers, place questions that must end with highlights, RAG questions about the privacy text. A few others try to get private data out of it or go off topic. Results land in `evals/last_run.json`. GitHub Actions runs the tests and builds the Docker image on every push that touches the agent.

## Deploying

The image has to be built from the repo root, because the agent reads the app's map files and texts:

```bash
docker build -f agent/Dockerfile -t vauban-agent .
```

On Cloud Run or Render, set `LLM_API_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `ALLOWED_ORIGINS` (the app's address) as environment variables, then put the service URL in Netlify as `VITE_AGENT_URL` and redeploy the app.
