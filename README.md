# Code-Lens-CLI
LLM-Powered Git Diff Code Reviewer



CLI tool that watches git diff and streams an LLM code review inline: explains bugs and flags anti-patterns with
reasoning. Runs fully offline via Ollama (llama3/mistral) with a Gemini free-tier fallback, zero subscription needed.
• Pluggable provider interface to swap models
