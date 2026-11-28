"""Bring your own key: the visitor's key goes to the provider for one request, nowhere else. No network (MockTransport)."""
import json
import logging

import httpx
import pytest
from fastapi.testclient import TestClient

from vauban_agent import llm
from vauban_agent.api import RateLimiter, create_app
from vauban_agent.config import PROVIDERS
from vauban_agent.data import Hotspots
from vauban_agent.knowledge import HashEmbedder
from conftest import FIXTURES, ScriptedModel, make_settings, say

KEY = "sk-visitor-SECRET-1234567890"
SERVER_KEY = "server-key-NOT-FOR-VISITORS"
H = {"X-LLM-Key": KEY, "X-LLM-Provider": "openai"}


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    monkeypatch.setattr(llm.time, "sleep", lambda s: None)


def ok(text="from provider"):
    return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": text}}]})


def client(handler=None, model=None, **kw):
    seen = []

    def h(req):
        seen.append(req)
        return handler(req) if handler else ok()

    app = create_app(make_settings(**kw), model=model, embedder=HashEmbedder(), hotspots=Hotspots.from_files(FIXTURES),
                     byok_transport=httpx.MockTransport(h))
    return TestClient(app), seen


def ask(c, headers=H, **body):
    return c.post("/api/chat", json={"message": "hi", "lang": "en", **body}, headers=headers)


def test_header_key_is_used_not_the_server_key():
    server = ScriptedModel(say("from server"))
    c, seen = client(model=server, llm_api_key=SERVER_KEY)
    r = ask(c)
    assert r.status_code == 200 and r.json()["answer"] == "from provider"
    assert server.sent == []
    req = seen[0]
    assert req.headers["authorization"] == f"Bearer {KEY}"
    assert str(req.url) == "https://api.openai.com/v1/chat/completions"
    assert json.loads(req.content)["model"] == PROVIDERS["openai"].default_model


def test_without_headers_the_server_model_is_used():
    c, seen = client(model=ScriptedModel(say("from server")))
    assert ask(c, headers={}).json()["answer"] == "from server" and seen == []


def test_byok_works_when_server_has_no_key():
    c, _ = client()
    assert c.get("/api/health").json()["llm"] is False
    assert ask(c).status_code == 200
    assert ask(c, headers={}).status_code == 503


def test_model_override_and_provider_url():
    c, seen = client()
    assert ask(c, headers={**H, "X-LLM-Provider": "groq", "X-LLM-Model": "llama-3.3-70b-versatile"}).status_code == 200
    assert str(seen[0].url).startswith("https://api.groq.com/openai/v1/")
    assert json.loads(seen[0].content)["model"] == "llama-3.3-70b-versatile"


@pytest.mark.parametrize("model", ["a b", "x;y", "m" * 101, "a\\b"])
def test_unsafe_model_is_400(model):
    c, seen = client()
    r = ask(c, headers={**H, "X-LLM-Model": model})
    assert r.status_code == 400 and KEY not in r.text and seen == []


def test_unknown_provider_is_400():
    c, seen = client()
    r = ask(c, headers={**H, "X-LLM-Provider": "evil"})
    assert r.status_code == 400 and "Unknown" in r.json()["detail"] and seen == []


@pytest.mark.parametrize("headers", [{"X-LLM-Key": KEY}, {"X-LLM-Provider": "groq"}])
def test_key_and_provider_go_together(headers):
    c, seen = client()
    r = ask(c, headers=headers)
    assert r.status_code == 400 and KEY not in r.text and seen == []


def test_custom_base_url_is_impossible():
    c, seen = client()
    assert ask(c, headers={**H, "X-LLM-Provider": "http://127.0.0.1:1/v1"}).status_code == 400
    r = ask(c, headers={**H, "X-LLM-Base-Url": "http://127.0.0.1:1/v1"}, base_url="http://127.0.0.1:1/v1")
    assert r.status_code == 200
    assert {req.url.host for req in seen} == {"api.openai.com"}
    assert all(p.base_url.startswith("https://") for p in PROVIDERS.values())


def test_providers_endpoint():
    c, _ = client()
    r = c.get("/api/providers").json()["providers"]
    assert [p["id"] for p in r] == ["groq", "openai", "mistral", "openrouter", "cerebras", "google"]
    assert all(set(p) == {"id", "label", "default_model", "key_url"} and p["key_url"].startswith("https://") for p in r)


@pytest.mark.parametrize("status,code,word", [(401, 401, "rejected"), (403, 401, "rejected"), (429, 429, "quota"),
                                              (402, 429, "quota"), (404, 400, "model"),
                                              (400, 400, "model"), (500, 502, "not answering")])
def test_provider_errors_are_clear_and_never_leak(status, code, word, caplog):
    text = f"model not found {KEY}" if status in (400, 404) else f"bad {KEY}"
    c, _ = client(lambda r: httpx.Response(status, text=text))
    with caplog.at_level(logging.DEBUG):
        r = ask(c)
    assert r.status_code == code and word in r.json()["detail"].lower()
    assert KEY not in r.text and KEY not in caplog.text


def test_error_messages_in_french():
    c, _ = client(lambda r: httpx.Response(401, text="no"))
    assert "refusée" in ask(c, lang="fr").json()["detail"]


def test_network_error_does_not_leak(caplog):
    def boom(req):
        raise httpx.ConnectError(f"cannot reach {req.url} with {req.headers['authorization']}")

    c, _ = client(boom)
    with caplog.at_level(logging.DEBUG):
        r = ask(c)
    assert r.status_code == 502
    assert KEY not in r.text and KEY not in caplog.text


def test_unexpected_exception_does_not_leak(caplog):
    def boom(req):
        raise RuntimeError(f"oops {req.headers['authorization']}")

    c, _ = client(boom)
    with caplog.at_level(logging.DEBUG):
        r = ask(c)
    assert r.status_code == 502 and KEY not in r.text and KEY not in caplog.text


def test_success_does_not_leak(caplog):
    c, _ = client()
    with caplog.at_level(logging.DEBUG):
        r = ask(c)
    assert KEY not in r.text and KEY not in caplog.text and KEY not in json.dumps(dict(r.headers))


def test_llm_error_text_masks_the_key():
    c = llm.ChatClient(KEY, "m", transport=httpx.MockTransport(lambda r: httpx.Response(418, text=f"echo {KEY}")))
    with pytest.raises(llm.LLMError) as e:
        c.chat([{"role": "user", "content": "q"}])
    assert KEY not in str(e.value)


def test_cors_preflight_allows_the_byok_headers():
    c, _ = client()
    r = c.options("/api/chat", headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "POST",
                                        "Access-Control-Request-Headers": "content-type,x-llm-key,x-llm-provider,x-llm-model"})
    assert r.status_code == 200
    allowed = r.headers["access-control-allow-headers"].lower()
    assert all(h in allowed for h in ("x-llm-key", "x-llm-provider", "x-llm-model"))
    bad = c.options("/api/chat", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST",
                                          "Access-Control-Request-Headers": "x-llm-key"})
    assert "access-control-allow-origin" not in bad.headers


def test_byok_does_not_consume_the_daily_budget():
    c, _ = client(model=ScriptedModel(*[say("srv")] * 5), daily_budget=1)
    for _ in range(3):
        assert ask(c).status_code == 200            # own key: budget untouched
    assert ask(c, headers={}).status_code == 200    # the one budgeted question is still available
    assert ask(c, headers={}).status_code == 429


def test_limiter_byok_keeps_per_minute_and_has_own_day_cap():
    rl = RateLimiter(per_minute=2, per_day=1, daily_budget=0, byok_per_day=3)
    t = 1_700_000_000.0
    assert rl.check("a", t, byok=True) is None and rl.check("a", t + 1, byok=True) is None
    assert rl.check("a", t + 2, byok=True) == "minute"
    assert rl.check("a", t + 100, byok=True) is None
    assert rl.check("a", t + 200, byok=True) == "day"
    assert rl.check("a", t + 300) == "budget"       # server-key path still sees budget 0


def test_rate_limit_applies_to_byok_in_the_right_language():
    c, _ = client(rate_per_minute=1)
    assert ask(c).status_code == 200
    r = ask(c)
    assert r.status_code == 429 and "Wait a minute" in r.json()["detail"]
