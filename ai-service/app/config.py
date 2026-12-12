from functools import lru_cache

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEV_TOKEN = "dev-internal-token"

# Provider presets: (default base URL, default model, API key required, wire protocol).
# Every preset except "anthropic" speaks the OpenAI-compatible /chat/completions protocol.
PROVIDER_PRESETS: dict[str, tuple[str, str, bool, str]] = {
    "openai": ("https://api.openai.com/v1", "gpt-4o-mini", True, "openai"),
    "openai-compatible": ("", "", True, "openai"),  # any gateway: set LLM_BASE_URL + LLM_MODEL
    "groq": ("https://api.groq.com/openai/v1", "llama-3.1-8b-instant", True, "openai"),
    "openrouter": ("https://openrouter.ai/api/v1", "meta-llama/llama-3.1-8b-instruct", True, "openai"),
    "gemini": ("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.0-flash", True, "openai"),
    "ollama": ("http://localhost:11434/v1", "llama3.1", False, "openai"),
    "anthropic": ("https://api.anthropic.com/v1", "claude-haiku-4-5", True, "anthropic"),
    "mock": ("", "deterministic-template-v1", False, "mock"),
}


class Settings(BaseSettings):
    # hide_input_in_errors: validation errors must never echo configuration values (API keys, tokens).
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    environment: str = "development"  # development | test | production
    database_url: str | None = None  # read-only access to the system of record (PostgreSQL)
    service_token: str = DEV_TOKEN  # shared secret with the backend; not exposed publicly

    llm_provider: str = "mock"
    llm_base_url: str | None = None  # overrides the preset
    llm_api_key: str | None = None  # NEVER logged or returned
    llm_model: str | None = None  # overrides the preset
    llm_timeout_seconds: float = 15.0  # per HTTP attempt
    llm_total_timeout_seconds: float = 25.0  # overall deadline incl. retries (keep < backend AI_TIMEOUT_MS)
    llm_max_retries: int = 1
    llm_max_tokens: int = 300
    llm_temperature: float = 0.1
    llm_max_concurrency: int = 4
    # Cost/usage budget: live LLM calls stop (deterministic fallback) once this many tokens were used in a UTC day. 0 = unlimited.
    llm_daily_token_budget: int = 0
    # Prompt version pinned by configuration (rollback = set to a previously approved version).
    prompt_version_override: str | None = None

    embedding_provider: str = "mock"  # mock | openai | openai-compatible
    embedding_base_url: str | None = None
    embedding_api_key: str | None = None  # NEVER logged or returned
    embedding_model: str | None = None

    @model_validator(mode="after")
    def _validate(self):
        self.llm_provider = (self.llm_provider or "mock").strip().lower()
        if self.llm_provider not in PROVIDER_PRESETS:
            raise ValueError(f"LLM_PROVIDER must be one of {sorted(PROVIDER_PRESETS)}")
        if self.llm_api_key is not None and not self.llm_api_key.strip():
            self.llm_api_key = None
        if self.environment == "production" and self.service_token == DEV_TOKEN:
            raise ValueError("SERVICE_TOKEN must be set to a strong secret in production")
        return self

    @property
    def preset(self):
        return PROVIDER_PRESETS[self.llm_provider]

    @property
    def resolved_base_url(self) -> str:
        return (self.llm_base_url or self.preset[0]).rstrip("/")

    @property
    def resolved_model(self) -> str:
        return self.llm_model or self.preset[1]

    def live_config_problem(self) -> str | None:
        """Why the configured live provider cannot be used (None when usable or when mock is chosen)."""
        if self.llm_provider == "mock":
            return None
        if self.preset[2] and not self.llm_api_key:
            return "LLM_API_KEY is not set"
        if not self.resolved_base_url:
            return "LLM_BASE_URL is not set"
        if not self.resolved_model:
            return "LLM_MODEL is not set"
        return None


@lru_cache
def get_settings() -> Settings:
    return Settings()
