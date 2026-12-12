"""Live LLM connectivity check (no patient data, no fallback, prints no secrets).

Usage (from ai-service/, with LLM_PROVIDER / LLM_API_KEY / LLM_MODEL set in the environment or .env):
    python -m scripts.llm_smoke
Exit code 0 = the configured live provider answered; 1 = not configured or failed.
"""

import asyncio
import json
import sys

from app.config import get_settings
from app.services.llm import build_provider, self_test


def main() -> int:
    settings = get_settings()
    provider, status = build_provider(settings)
    result = {**status.public(), **asyncio.run(self_test(provider, settings.llm_total_timeout_seconds))}
    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
