# deekim/.github

Default community health templates (`.github/ISSUE_TEMPLATE/` and `.github/pull_request_template.md`) automatically inherited by `deekim/*` repositories that do not define their own.

Repositories override these locally only when they need project-specific scopes, environments, or verification checklists.

## Reusable AI PR Review Workflow

`.github/workflows/ai-review.yml` + `review/` provide a label-triggered, cross-model adversarial PR review engine with diff-hunk validation, mechanical-only bailout, and collapsed low-severity notes. Third-party actions are pinned to commit SHAs and updated monthly via Dependabot.

### Supported Labels & Secrets

| Label | Provider | Required secret |
|---|---|---|
| `gemini` | Google Gemini CLI | `GEMINI_API_KEY` |
| `claude` / `claude-review` | Anthropic Claude Code | `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` |
| `codex` | OpenAI Codex CLI | `OPENAI_API_KEY` |
| `deepseek` | DeepSeek via OpenRouter | `OPENROUTER_API_KEY` |
| `qwen` | Qwen Coder via OpenRouter | `OPENROUTER_API_KEY` |
| `openrouter` | Configurable OpenRouter model | `OPENROUTER_API_KEY` |

### Optional Repository Config (`config_path`)

Repositories can pass a JSON file via `config_path` to customize diff filtering, sizing, and focus tagging:

- `extraOmitDiffPaths`: array of file paths or trailing-slash prefixes to omit from the model diff (e.g., generated code).
- `extraMechanicalPaths`: array of paths/prefixes treated as mechanical (PRs touching only mechanical files skip the LLM call).
- `riskyAreas`: map of `"Area Label": ["prefix/", "substring"]` patterns to highlight high-risk changes.
- `maxFiles` / `maxChangedLines`: override the default oversized-PR warning thresholds (`20` files / `800` lines).

### Example Caller (`.github/workflows/ai-review.yml`)

```yaml
name: AI adversarial review

on:
  pull_request:
    types: [labeled]

concurrency:
  group: ai-review-${{ github.event.pull_request.number }}-${{ github.event.label.name }}
  cancel-in-progress: true

permissions:
  contents: read
  pull-requests: write
  issues: write
  id-token: write

jobs:
  review:
    uses: deekim/.github/.github/workflows/ai-review.yml@main
    with:
      prompt_path: .github/review/adversarial-prompt.md # optional repo override
      config_path: .github/review/config.json         # optional path/risk rules
    secrets:
      GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}
      ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
      CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
      OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
      OPENROUTER_API_KEY: ${{ secrets.OPENROUTER_API_KEY }}
```
