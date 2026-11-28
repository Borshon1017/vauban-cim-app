"""HTTP API for the app: POST /api/chat, GET /api/health.

Run locally:  uv run uvicorn vauban_agent.api:app --reload --port 8000
"""
import logging
import re
import threading
import time
from collections import defaultdict, deque
from dataclasses import asdict

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from . import agent
from .config import MODEL_PATTERN, PROVIDERS, Settings
from .data import Hotspots, load_categories, load_layers
from .geo import load_ring
from .knowledge import KnowledgeIndex, app_info_chunks, markdown_chunks
from .llm import ChatClient, EmbeddingClient, LLMAuthError, LLMError, LLMModelError, LLMQuotaError, RateLimited
from .tools import Context, nominatim

log = logging.getLogger("vauban_agent")


class Turn(BaseModel):
    role: str
    content: str = Field(max_length=4000)


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=500)
    history: list[Turn] = Field(default_factory=list, max_length=12)
    lang: str = "fr"


class RateLimiter:
    """Per visitor: N per minute and M per day. Plus one budget for everyone, to cap the API bill."""

    def __init__(self, per_minute: int, per_day: int, daily_budget: int, byok_per_day: int | None = None):
        self.per_minute, self.per_day, self.budget = per_minute, per_day, daily_budget
        self.byok_per_day = byok_per_day if byok_per_day is not None else per_day
        self._hits: dict[str, deque] = defaultdict(deque)
        self._day, self._spent = time.strftime("%Y-%m-%d"), 0
        self._lock = threading.Lock()

    def check(self, who: str, now: float | None = None, byok: bool = False) -> str | None:
        """byok: the visitor pays with their own key, so their questions skip the shared budget (own counters and cap)."""
        now = now or time.time()
        if byok:
            who = "byok:" + who
        with self._lock:
            today = time.strftime("%Y-%m-%d", time.localtime(now))
            if today != self._day:
                self._day, self._spent = today, 0
            q = self._hits[who]
            while q and now - q[0] > 86400:
                q.popleft()
            if not byok and self._spent >= self.budget:
                return "budget"
            if len(q) >= (self.byok_per_day if byok else self.per_day):
                return "day"
            if sum(1 for t in q if now - t < 60) >= self.per_minute:
                return "minute"
            q.append(now)
            if not byok:
                self._spent += 1
            return None


def build_context(settings: Settings, embedder=None, hotspots: Hotspots | None = None) -> Context:
    app_dir = settings.app_dir
    docs = (app_info_chunks(app_dir / "src" / "i18n.js")
            + markdown_chunks(app_dir / "docs" / "MAP-DATA-AND-API.md", "map data documentation"))
    knowledge = KnowledgeIndex(embedder)      # no embedder = lexical search; if the embedder fails it falls back by itself
    try:
        knowledge.set_docs(docs)
    except Exception:                          # never let retrieval stop the app from starting
        log.exception("could not index the docs; starting with lexical search")
        knowledge = KnowledgeIndex(None)
        knowledge.set_docs(docs)
    log.info("retrieval: %s over %d chunks", knowledge.mode, len(docs))
    ring = load_ring(app_dir / "src" / "vauban.js")
    if hotspots is None:
        hotspots = Hotspots.from_supabase(settings.supabase_url, settings.supabase_anon_key, settings.hotspot_ttl_s)
    xs, ys = [p[0] for p in ring], [p[1] for p in ring]
    geocode = nominatim({"w": min(xs), "s": min(ys), "e": max(xs), "n": max(ys)},
                        "vauban-map-agent (JUNIA student project)") if settings.use_nominatim else None
    return Context(load_layers(settings.data_dir), hotspots, knowledge,
                   load_categories(app_dir / "src" / "i18n.js"), ring, geocode)


MESSAGES = {
    "fr": {"minute": "Doucement ! Attends une minute avant de poser une autre question.",
           "day": "Tu as atteint la limite de questions pour aujourd’hui. Reviens demain !",
           "budget": "L’assistant a atteint sa limite du jour. Reviens demain !",
           "llm": "L’assistant ne répond pas pour le moment. Réessaie dans un instant.",
           "key": "Ta clé IA est refusée par le fournisseur. Vérifie-la ou retire-la.",
           "quota": "Le quota de ta clé IA est atteint. Réessaie plus tard ou utilise une autre clé.",
           "model": "Le fournisseur ne connaît pas ce modèle. Vérifie le nom du modèle ou garde celui par défaut.",
           "provider": "Fournisseur IA inconnu.",
           "byok_incomplete": "Pour utiliser ta propre clé, indique le fournisseur et la clé.",
           "key_format": "Clé IA invalide (format).",
           "model_format": "Nom de modèle invalide.",
           "byok_llm": "Le fournisseur de ta clé IA ne répond pas. Réessaie dans un instant."},
    "en": {"minute": "Easy! Wait a minute before asking another question.",
           "day": "You have reached today’s question limit. Come back tomorrow!",
           "budget": "The assistant has reached its limit for today. Come back tomorrow!",
           "llm": "The assistant is not answering right now. Try again in a moment.",
           "key": "Your AI key was rejected by the provider. Check it or remove it.",
           "quota": "The quota of your AI key is reached. Try again later or use another key.",
           "model": "The provider does not know this model. Check the model name or keep the default.",
           "provider": "Unknown AI provider.",
           "byok_incomplete": "To use your own key, give both the provider and the key.",
           "key_format": "Invalid AI key (format).",
           "model_format": "Invalid model name.",
           "byok_llm": "The provider of your AI key is not answering. Try again in a moment."},
}


_KEY_RE = re.compile(r"[\x21-\x7e]{8,400}")   # printable ASCII, no spaces
_MODEL_RE = re.compile(MODEL_PATTERN)


def byok_from_headers(request: Request, lang: str) -> tuple[str, str, str] | None:
    """(provider id, key, model) from X-LLM-* headers, None when the visitor sends none. Errors never include the key."""
    key = request.headers.get("x-llm-key", "").strip()
    pid = request.headers.get("x-llm-provider", "").strip().lower()
    mdl = request.headers.get("x-llm-model", "").strip()
    if not (key or pid or mdl):
        return None
    m = MESSAGES[lang]
    if not (key and pid):
        raise HTTPException(400, m["byok_incomplete"])
    if pid not in PROVIDERS:
        raise HTTPException(400, m["provider"])
    if not _KEY_RE.fullmatch(key):
        raise HTTPException(400, m["key_format"])
    if mdl and not _MODEL_RE.fullmatch(mdl):
        raise HTTPException(400, m["model_format"])
    return pid, key, mdl or PROVIDERS[pid].default_model


def create_app(settings: Settings | None = None, model=None, embedder=None, hotspots: Hotspots | None = None,
               byok_transport: httpx.BaseTransport | None = None) -> FastAPI:
    settings = settings or Settings()
    if model is None and settings.llm_api_key:
        model = ChatClient(settings.llm_api_key, settings.chat_model, settings.llm_base_url, settings.llm_timeout_s,
                           settings.min_interval_s, settings.fallback_models, settings.reasoning_effort)
        if embedder is None and settings.embed_base_url and settings.embed_model:
            embedder = EmbeddingClient(settings.embed_base_url, settings.embed_api_key, settings.embed_model,
                                       settings.llm_timeout_s, settings.min_interval_s)
    ctx = build_context(settings, embedder, hotspots)
    limiter = RateLimiter(settings.rate_per_minute, settings.rate_per_day, settings.daily_budget,
                          settings.byok_rate_per_day)
    lock = threading.Lock()   # one Context per process: answer one question at a time

    app = FastAPI(title="Vauban GO assistant", docs_url="/api/docs", openapi_url="/api/openapi.json")
    app.add_middleware(CORSMiddleware, allow_origins=list(settings.allowed_origins),
                       allow_methods=["GET", "POST"], allow_headers=["Content-Type", "X-LLM-Key", "X-LLM-Provider", "X-LLM-Model"])

    @app.get("/api/health")
    def health():
        return {"ok": True, "llm": model is not None, "byok": True}

    @app.get("/api/providers")
    def providers():
        return {"providers": [{"id": p.id, "label": p.label, "default_model": p.default_model, "key_url": p.key_url}
                              for p in PROVIDERS.values()]}

    @app.post("/api/chat")
    def chat(body: ChatIn, request: Request):
        lang = body.lang if body.lang in MESSAGES else "fr"
        byok = byok_from_headers(request, lang)
        if byok is None and model is None:
            raise HTTPException(503, "The assistant is not configured (no LLM_API_KEY).")
        fwd = request.headers.get("x-forwarded-for", "")
        who = fwd.split(",")[0].strip() or (request.client.host if request.client else "?")
        blocked = limiter.check(who, byok=byok is not None)
        if blocked:
            raise HTTPException(429, MESSAGES[lang][blocked])
        t0 = time.time()
        history = [t.model_dump() for t in body.history]
        if byok is None:
            try:
                with lock:
                    ans = agent.run(model, ctx, body.message.strip(), history, lang, settings.max_steps)
            except LLMError:
                log.exception("LLM call failed")
                raise HTTPException(502, MESSAGES[lang]["llm"])
        else:
            ans = run_byok(byok, body, history, lang)
        log.info("answered in %.1fs with %d tool calls", time.time() - t0, len(ans.steps))
        return {"answer": ans.text, "highlights": ans.highlights, "sources": ans.sources,
                "steps": [asdict(s) for s in ans.steps]}

    def run_byok(byok, body: ChatIn, history: list[dict], lang: str):
        """One short-lived client per request: the key lives in this frame only. No pacing, no server fallbacks.
        Nothing here logs the exception or its traceback: only its class name."""
        pid, key, mdl = byok
        p = PROVIDERS[pid]
        client = ChatClient(key, mdl, p.base_url, settings.llm_timeout_s, 0, (), p.reasoning_effort, byok_transport)
        m = MESSAGES[lang]
        try:
            with lock:
                return agent.run(client, ctx, body.message.strip(), history, lang, settings.max_steps)
        except LLMAuthError:
            log.warning("BYOK refused by %s", pid)
            raise HTTPException(401, m["key"]) from None
        except (LLMQuotaError, RateLimited):
            log.warning("BYOK quota on %s", pid)
            raise HTTPException(429, m["quota"]) from None
        except LLMModelError:
            log.warning("BYOK unknown model on %s", pid)
            raise HTTPException(400, m["model"]) from None
        except Exception as e:   # LLMError, or anything else: never let a traceback (and what it holds) reach the logs
            log.warning("BYOK call failed on %s: %s", pid, type(e).__name__)
            raise HTTPException(502, m["byok_llm"]) from None
        finally:
            client.close()

    return app


def __getattr__(name):   # lazy, so importing this module in tests does not need a key or the network
    if name == "app":
        return create_app()
    raise AttributeError(name)
