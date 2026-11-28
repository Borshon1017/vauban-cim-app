"""The OpenAI-compatible client against a fake server (httpx MockTransport): no network."""
import httpx
import pytest

from vauban_agent import llm
from vauban_agent.llm import ChatClient, EmbeddingClient, LLMError, RateLimited


def fake(client, handler):
    client._api._http = httpx.Client(base_url="https://x.test/v1", transport=httpx.MockTransport(handler))
    return client


def ok(text="hi"):
    return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": text}}]})


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    monkeypatch.setattr(llm.time, "sleep", lambda s: None)


def test_default_is_groq_and_sends_standard_body():
    seen = []

    def handler(req):
        seen.append(req)
        return ok()

    c = fake(ChatClient("k", "openai/gpt-oss-120b", reasoning_effort="low"), handler)
    assert llm.GROQ_URL == "https://api.groq.com/openai/v1"
    msg = c.chat([{"role": "user", "content": "q"}], [{"type": "function", "function": {"name": "f"}}])
    assert msg["content"] == "hi"
    body = __import__("json").loads(seen[0].content)
    assert body["model"] == "openai/gpt-oss-120b" and body["tool_choice"] == "auto" and body["reasoning_effort"] == "low"
    assert set(body) == {"messages", "temperature", "tools", "tool_choice", "model", "reasoning_effort"}
    assert seen[0].url.path.endswith("/chat/completions")


def test_reasoning_effort_only_for_gpt_oss():
    bodies = []
    c = fake(ChatClient("k", "mistral-small-latest", reasoning_effort="low"),
             lambda r: (bodies.append(r.content), ok())[1])
    c.chat([{"role": "user", "content": "q"}])
    assert b"reasoning_effort" not in bodies[0] and b"tools" not in bodies[0]


def test_429_falls_over_to_next_model():
    models = []

    def handler(req):
        m = __import__("json").loads(req.content)["model"]
        models.append(m)
        return httpx.Response(429, text="slow down") if m == "a" else ok("from b")

    c = fake(ChatClient("k", "a", fallbacks=("b",)), handler)
    assert c.chat([{"role": "user", "content": "q"}])["content"] == "from b"
    assert models == ["a", "b"]


def test_429_everywhere_raises_rate_limited_after_retries():
    calls = []
    c = fake(ChatClient("k", "a"), lambda r: (calls.append(1), httpx.Response(429, text="no"))[1])
    with pytest.raises(RateLimited):
        c.chat([{"role": "user", "content": "q"}])
    assert len(calls) == 4


def test_billing_error_is_an_llm_error():
    c = fake(ChatClient("k", "a"), lambda r: httpx.Response(402, text="billing"))
    with pytest.raises(LLMError, match="402"):
        c.chat([{"role": "user", "content": "q"}])


def test_broken_tool_call_is_retried():
    answers = [httpx.Response(400, text='{"error":{"code":"tool_use_failed"}}'), ok("fine")]
    c = fake(ChatClient("k", "a"), lambda r: answers.pop(0))
    assert c.chat([{"role": "user", "content": "q"}])["content"] == "fine"


def test_timeout_becomes_llm_error():
    def handler(req):
        raise httpx.ReadTimeout("slow")

    with pytest.raises(LLMError):
        fake(ChatClient("k", "a"), handler).chat([{"role": "user", "content": "q"}])


def test_embeddings_client():
    def handler(req):
        return httpx.Response(200, json={"data": [{"index": 1, "embedding": [0, 1]}, {"index": 0, "embedding": [1, 0]}]})

    e = EmbeddingClient("https://x.test/v1", "k", "m")
    e._api._http = httpx.Client(base_url="https://x.test/v1", transport=httpx.MockTransport(handler))
    assert e.embed(["a", "b"]).tolist() == [[1, 0], [0, 1]]
