# deekim/.github

Default community health templates (`.github/ISSUE_TEMPLATE/` and `.github/pull_request_template.md`) automatically inherited by `deekim/*` repositories that do not define their own.

Repositories override these locally only when they need project-specific scopes, environments, or verification checklists.

## Reusable AI PR Review Workflow

`.github/workflows/ai-review.yml` + `review/` provide a label-triggered, cross-model adversarial PR review engine (`gemini`, `claude`, `codex`, `deepseek`, `qwen`, `openrouter`) with diff-hunk validation, mechanical-only bailout, and collapsed low-severity notes.

Example caller in a repository's `.github/workflows/ai-review.yml`:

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
