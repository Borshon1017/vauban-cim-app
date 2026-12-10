"""Settings, read from the environment (and agent/.env when running locally)."""
import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

from .llm import GROQ_URL

AGENT_DIR = Path(__file__).resolve().parent.parent
REPO_DIR = AGENT_DIR.parent
load_dotenv(AGENT_DIR / ".env")   # optional per-agent overrides, read first so they win
load_dotenv(REPO_DIR / ".env")    # the one project config file (see .env.example at the repo root)


def _int(name: str, default: int) -> int:
    return int(os.getenv(name, default))


def _env(*names: str, default: str = "") -> str:
    """First of these environment variables that is set and not empty."""
    for n in names:
        if os.getenv(n):
            return os.environ[n]
    return default


GROQ_MODEL = "openai/gpt-oss-120b"
GROQ_FALLBACK = "openai/gpt-oss-20b"


def _base_url() -> str:
    return _env("LLM_BASE_URL", default=GROQ_URL).rstrip("/")


def _fallbacks() -> tuple[str, ...]:
    if "LLM_FALLBACK_MODELS" in os.environ:
        raw = os.environ["LLM_FALLBACK_MODELS"]
    else:   # the Groq free plan limits EACH model separately, so a second model doubles the room
        raw = GROQ_FALLBACK if _base_url() == GROQ_URL and not os.getenv("LLM_MODEL") else ""
    return tuple(m.strip() for m in raw.split(",") if m.strip())


@dataclass(frozen=True)
class Provider:
    id: str
    label: str
    base_url: str          # fixed on purpose: visitors can never point the server at another address (SSRF)
    default_model: str     # must support tool calling
    key_url: str           # where a visitor gets a key
    reasoning_effort: str = ""   # sent only to gpt-oss models, only where the provider accepts it


# Bring your own key: the visitor picks one of these; the base URL is never taken from the request.
PROVIDERS: dict[str, Provider] = {p.id: p for p in (
    Provider("groq", "Groq (free)", GROQ_URL, GROQ_MODEL, "https://console.groq.com/keys", "low"),
    Provider("openai", "OpenAI", "https://api.openai.com/v1", "gpt-4.1-mini", "https://platform.openai.com/api-keys"),
    Provider("mistral", "Mistral (free tier)", "https://api.mistral.ai/v1", "mistral-small-latest",
             "https://console.mistral.ai/api-keys"),
    Provider("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "openai/gpt-oss-120b",
             "https://openrouter.ai/keys"),
    Provider("cerebras", "Cerebras (free)", "https://api.cerebras.ai/v1", "gpt-oss-120b",
             "https://cloud.cerebras.ai/platform/", "low"),
    Provider("google", "Google Gemini (free tier)", "https://generativelanguage.googleapis.com/v1beta/openai",
             "gemini-2.5-flash-lite", "https://aistudio.google.com/apikey"),
)}
MODEL_PATTERN = r"[A-Za-z0-9._:/-]{1,100}"


@dataclass(frozen=True)
class Settings:
    # any OpenAI-compatible provider: Groq (default), Cerebras https://api.cerebras.ai/v1, Mistral https://api.mistral.ai/v1 ...
    llm_base_url: str = field(default_factory=_base_url)
    llm_api_key: str = field(default_factory=lambda: _env("LLM_API_KEY", "GROQ_API_KEY"))
    chat_model: str = field(default_factory=lambda: _env("LLM_MODEL", default=GROQ_MODEL))
    # when one model is rate limited we try the next (comma separated, empty = off)
    fallback_models: tuple[str, ...] = field(default_factory=_fallbacks)
    reasoning_effort: str = field(default_factory=lambda: _env("LLM_REASONING_EFFORT", default="low"))  # gpt-oss models only
    # embeddings are optional: without EMBED_BASE_URL and EMBED_MODEL retrieval is lexical (BM25) and needs no API
    embed_base_url: str = field(default_factory=lambda: _env("EMBED_BASE_URL").rstrip("/"))
    embed_model: str = field(default_factory=lambda: _env("EMBED_MODEL"))
    embed_api_key: str = field(default_factory=lambda: _env("EMBED_API_KEY", "LLM_API_KEY", "GROQ_API_KEY"))
    # the same public values the web app uses: the agent only ever sees what the public map shows
    supabase_url: str = field(default_factory=lambda: _env("SUPABASE_URL", "VITE_SUPABASE_URL"))
    supabase_anon_key: str = field(default_factory=lambda: _env("SUPABASE_ANON_KEY", "VITE_SUPABASE_ANON_KEY"))
    # where the map layers, translations and docs are; in Docker they are copied next to the code
    data_dir: Path = field(default_factory=lambda: Path(os.getenv("DATA_DIR", REPO_DIR / "public" / "data")))
    app_dir: Path = field(default_factory=lambda: Path(os.getenv("APP_DIR", REPO_DIR)))
    allowed_origins: tuple[str, ...] = field(default_factory=lambda: tuple(
        o.strip() for o in os.getenv("ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if o.strip()))
    # the endpoint is public and every question costs an LLM call, so it is rate limited
    rate_per_minute: int = field(default_factory=lambda: _int("RATE_PER_MINUTE", 6))
    rate_per_day: int = field(default_factory=lambda: _int("RATE_PER_DAY", 60))
    byok_rate_per_day: int = field(default_factory=lambda: _int("BYOK_RATE_PER_DAY", 300))  # visitor's own key: higher cap
    daily_budget: int = field(default_factory=lambda: _int("DAILY_BUDGET", 2000))  # all visitors together
    min_interval_s: float = field(default_factory=lambda: float(_env("LLM_MIN_INTERVAL_S", "MISTRAL_MIN_INTERVAL_S", default="0")))
    llm_timeout_s: float = field(default_factory=lambda: float(os.getenv("LLM_TIMEOUT_S", "45")))
    max_steps: int = field(default_factory=lambda: _int("MAX_STEPS", 6))
    hotspot_ttl_s: int = field(default_factory=lambda: _int("HOTSPOT_TTL_S", 60))
    use_nominatim: bool = field(default_factory=lambda: os.getenv("USE_NOMINATIM", "1") == "1")
