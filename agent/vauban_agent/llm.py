"""Client for any OpenAI-compatible API (Groq by default; Mistral, Cerebras, OpenAI... by changing the base URL).

Chat with tool calling, and optional embeddings. No GPU here; the model runs on the provider's side.
"""
import logging
import time

import httpx
import numpy as np

log = logging.getLogger("vauban_agent")

GROQ_URL = "https://api.groq.com/openai/v1"


class LLMError(RuntimeError):
    pass


class RateLimited(LLMError):
    """The provider answered 429 (this model has used up its requests or tokens for the minute)."""


class LLMAuthError(LLMError):
    """The provider refused the key (401/403)."""


class LLMModelError(LLMError):
    """The provider does not know the model (404, or 400 about the model)."""


class LLMQuotaError(LLMError):
    """The key has no quota or credit left (402, or a 429 that will not clear by waiting)."""


def _model_problem(text: str) -> bool:
    t = text.lower()
    return "model" in t and any(w in t for w in ("not found", "does not exist", "not exist", "decommission",
                                                  "invalid", "unknown", "not supported", "no access", "unavailable"))


class _Http:
    """POST with the same pacing and retries for chat and embeddings."""

    def __init__(self, base_url: str, api_key: str, timeout: float, min_interval_s: float,
                 transport: httpx.BaseTransport | None = None):
        self._key = api_key
        self._http = httpx.Client(base_url=base_url.rstrip("/"), timeout=timeout, transport=transport,
                                  headers={"Authorization": f"Bearer {api_key}"})
        # free plans cap requests per minute: space calls out instead of hitting 429s
        self._min_interval, self._last = min_interval_s, 0.0

    def post(self, path: str, body: dict, fail_fast: bool = False) -> dict:
        r = None
        for attempt in range(4):
            wait = self._min_interval - (time.monotonic() - self._last)
            if wait > 0:
                time.sleep(wait)
            self._last = time.monotonic()
            try:
                r = self._http.post(path, json=body)
            except httpx.TransportError as e:                  # timeout, connection reset...
                if attempt == 3:
                    raise LLMError(f"LLM unreachable: {type(e).__name__}") from e
                time.sleep(2.0 * (attempt + 1))
                continue
            if r.status_code == 429 and fail_fast:               # let the caller try another model right away
                raise RateLimited("rate limited")
            if r.status_code == 400 and "tool_use_failed" in r.text and attempt < 2:
                continue                                         # the model wrote a broken tool call (Groq): just ask again
            if r.status_code == 429 or r.status_code >= 500:   # rate limited or hiccup: back off and retry
                time.sleep(2.0 * (attempt + 1) if r.status_code != 429 else _retry_after(r, 8.0 * (attempt + 1)))
                continue
            if r.status_code >= 400:
                detail = r.text[:300].replace(self._key, "***") if self._key else r.text[:300]
                if r.status_code in (401, 403):
                    raise LLMAuthError(f"LLM {r.status_code}: key refused")
                if r.status_code == 402:
                    raise LLMQuotaError(f"LLM 402: {detail}")
                if r.status_code == 404 or (r.status_code in (400, 422) and _model_problem(r.text)):
                    raise LLMModelError(f"LLM {r.status_code}: {detail}")
                raise LLMError(f"LLM {r.status_code}: {detail}")
            return r.json()
        if r is not None and r.status_code == 429:
            raise RateLimited("rate limited")
        raise LLMError(f"LLM unavailable ({r.status_code if r is not None else 'no answer'})")


def _retry_after(r: httpx.Response, default: float) -> float:
    try:
        return min(float(r.headers["retry-after"]), 20.0)
    except (KeyError, ValueError):
        return default


class ChatClient:
    def __init__(self, api_key: str, chat_model: str, base_url: str = GROQ_URL, timeout: float = 45,
                 min_interval_s: float = 0, fallbacks: tuple[str, ...] = (), reasoning_effort: str = "",
                 transport: httpx.BaseTransport | None = None):
        self.chat_model = chat_model
        self.fallbacks = tuple(fallbacks)
        self.reasoning_effort = reasoning_effort
        self._api = _Http(base_url, api_key, timeout, min_interval_s, transport)

    def close(self) -> None:
        self._api._http.close()

    def chat(self, messages: list[dict], tools: list[dict] | None = None, tool_choice: str = "auto") -> dict:
        """Returns the assistant message: {"role", "content", "tool_calls"?}."""
        body = {"messages": messages, "temperature": 0.2}
        if tools:
            body["tools"], body["tool_choice"] = tools, tool_choice
        models = [self.chat_model, *self.fallbacks]
        for i, model in enumerate(models):
            body["model"] = model
            if self.reasoning_effort and "gpt-oss" in model:    # only these models take it; others reject unknown fields
                body["reasoning_effort"] = self.reasoning_effort
            else:
                body.pop("reasoning_effort", None)
            try:      # every model but the last fails fast on 429, so a full model just hands over to the next one
                return self._api.post("/chat/completions", body, fail_fast=i < len(models) - 1)["choices"][0]["message"]
            except RateLimited:
                if i == len(models) - 1:
                    raise
        raise LLMError("no model configured")


class EmbeddingClient:
    """Optional: only used when EMBED_BASE_URL and EMBED_MODEL are set (Groq has no embeddings endpoint)."""

    def __init__(self, base_url: str, api_key: str, model: str, timeout: float = 45, min_interval_s: float = 0):
        self.model = model
        self._api = _Http(base_url, api_key, timeout, min_interval_s)

    def embed(self, texts: list[str]) -> np.ndarray:
        out = []
        for i in range(0, len(texts), 64):
            data = self._api.post("/embeddings", {"model": self.model, "input": texts[i:i + 64]})["data"]
            out.extend(d["embedding"] for d in sorted(data, key=lambda d: d["index"]))
        return np.asarray(out, dtype=np.float32)
