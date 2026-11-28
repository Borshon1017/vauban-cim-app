"""Lexical retrieval, the embedding path, and startup that survives a broken embedding service."""
import pytest
from fastapi.testclient import TestClient

from conftest import FIXTURES, make_settings
from vauban_agent.api import build_context, create_app
from vauban_agent.config import Settings
from vauban_agent.data import Hotspots
from vauban_agent.knowledge import Chunk, KnowledgeIndex, tokenize


def chunk(i, text, kind="doc", **meta):
    return Chunk(i, kind, text, meta)


def test_tokenize_french_and_english():
    assert tokenize("Les Passages piétons sont éclairés") == ["passage", "pieton", "eclaire"]
    assert tokenize("The crossings, where is it?") == ["crossing"]


def test_bm25_ranks_the_matching_chunk_first_and_ignores_accents():
    idx = KnowledgeIndex()
    idx.set_docs([chunk("a", "Les voitures ne s’arrêtent pas pour les piétons au passage"),
                  chunk("b", "Street lamps are broken near the bus stop"),
                  chunk("c", "Bike lanes are missing on the main road")])
    assert idx.mode == "lexical"
    assert idx.search("pietons passage")[0][0].id == "a"
    assert idx.search("broken lamp")[0][0].id == "b"
    assert idx.search("zzzz") == []           # no shared word, no hit
    assert idx.search("the and of") == []     # only stopwords


def test_filters_by_kind_and_topic():
    idx = KnowledgeIndex()
    idx.set_docs([chunk("d", "lamp lamp lamp")])
    idx.set_comments([chunk("c1", "a lamp is out", "comment", topic="safety"), chunk("c2", "lamp crowd", "comment", topic="crowd")])
    assert [c.id for c, _ in idx.search("lamp", kind="comment", topic="crowd")] == ["c2"]
    assert {c.id for c, _ in idx.search("lamp", kind="doc")} == {"d"}


def test_real_docs_are_found_without_any_api(ctx):
    assert ctx.knowledge.mode == "lexical"
    hits = ctx.knowledge.search("who can see my reports and exact place", kind="doc")
    assert any(c.id.startswith("doc:info.p3") for c, _ in hits)


class Broken:
    def embed(self, texts):
        raise RuntimeError("HTTP 402 billing_no_api_budget_configured")


class FailsOnQuery:
    def embed(self, texts):
        import numpy as np
        if len(texts) == 1:
            raise RuntimeError("down")
        return np.eye(len(texts), 4, dtype=np.float32)


def test_broken_embedder_falls_back_to_lexical_at_startup():
    idx = KnowledgeIndex(Broken())
    idx.set_docs([chunk("a", "street lamp broken")])
    assert idx.mode == "lexical"
    assert idx.search("lamp")[0][0].id == "a"


def test_embedder_failing_later_falls_back_too():
    idx = KnowledgeIndex(FailsOnQuery())
    idx.set_docs([chunk("a", "street lamp broken"), chunk("b", "bus stop")])
    assert idx.mode == "embeddings"
    assert idx.search("lamp")[0][0].id == "a"
    assert idx.mode == "lexical"


def test_build_context_survives_a_broken_embedder():
    ctx = build_context(make_settings(), Broken(), Hotspots.from_files(FIXTURES))
    assert ctx.knowledge.mode == "lexical" and ctx.knowledge.docs


def test_app_starts_with_embedding_endpoint_configured_but_down(monkeypatch):
    from vauban_agent import llm
    monkeypatch.setattr(llm.time, "sleep", lambda s: None)
    s = make_settings(llm_api_key="k", embed_base_url="http://127.0.0.1:9", embed_model="m", embed_api_key="k")
    app = create_app(s, hotspots=Hotspots.from_files(FIXTURES))     # embeddings unreachable: still starts
    assert TestClient(app).get("/api/health").json() == {"ok": True, "llm": True, "byok": True}


def test_settings_defaults_and_env(monkeypatch):
    for n in ("LLM_BASE_URL", "LLM_API_KEY", "GROQ_API_KEY", "LLM_MODEL", "LLM_FALLBACK_MODELS", "EMBED_BASE_URL",
              "EMBED_MODEL", "LLM_MIN_INTERVAL_S", "MISTRAL_MIN_INTERVAL_S"):
        monkeypatch.delenv(n, raising=False)
    s = Settings()
    assert s.llm_base_url == "https://api.groq.com/openai/v1" and s.chat_model == "openai/gpt-oss-120b"
    assert s.fallback_models == ("openai/gpt-oss-20b",) and s.embed_model == "" and s.min_interval_s == 0
    monkeypatch.setenv("GROQ_API_KEY", "g")
    assert Settings().llm_api_key == "g"
    monkeypatch.setenv("LLM_BASE_URL", "https://api.mistral.ai/v1")
    monkeypatch.setenv("LLM_MODEL", "ministral-14b-2512")
    monkeypatch.setenv("MISTRAL_MIN_INTERVAL_S", "2.1")
    m = Settings()
    assert m.llm_base_url == "https://api.mistral.ai/v1" and m.fallback_models == () and m.min_interval_s == 2.1
