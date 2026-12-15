const VALID_VERDICTS = new Set(["clean", "concerns", "block"]);
const VALID_SIDES = new Set(["RIGHT", "LEFT"]);
const VALID_SEVERITIES = new Set(["blocker", "high", "medium", "low"]);
const VALID_CATEGORIES = new Set([
  "race-condition",
  "unbounded-growth",
  "over-engineering",
  "security-auth",
  "data-integrity",
  "lifecycle-cleanup",
  "correctness",
  "repo-guardrail",
]);

const CATEGORY_ALIASES = {
  "sqlite-integrity": "data-integrity",
};

const SEVERITY_BADGES = {
  blocker: "🔴 blocker",
  high: "🟠 high",
  medium: "🟡 medium",
  low: "🔵 low",
};

const VERDICT_BADGES = {
  block: "🔴 Block",
  concerns: "🟠 Concerns",
  clean: "✅ Clean",
};

export const DEFAULT_OMITTED_EXACT_PATHS = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "Cargo.lock",
  "uv.lock",
  "poetry.lock",
  "go.sum",
  "Gemfile.lock",
]);

export const DEFAULT_OMITTED_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".woff2",
  ".ttf",
  ".snap",
];

const DEFAULT_RISKY_AREAS = {
  "Auth / security": ["auth", "token", "oauth", "keyring", "secret", "session"],
  "Database / migrations": ["storage/", "db/", "sqlite", "postgres", "migration", "schema"],
  "CI & release automation": [".github/", "scripts/release/"],
};

/**
 * Normalize a git diff or model-reported path to a clean repo-relative path.
 */
export function normalizePath(rawPath) {
  if (typeof rawPath !== "string") return "";
  let p = rawPath.trim();
  if (p.startsWith('"') && p.endsWith('"') && p.length >= 2) {
    p = p
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\")
      .replace(/\\t/g, "\t")
      .replace(/\\n/g, "\n");
  }
  if (p === "/dev/null") return "/dev/null";
  if (p.startsWith("a/") || p.startsWith("b/")) {
    p = p.slice(2);
  }
  while (p.startsWith("./")) {
    p = p.slice(2);
  }
  return p;
}

function parseDiffGitHeader(line) {
  const quotedMatch = line.match(/^diff --git ("[^"]+"|\S+) ("[^"]+"|\S+)$/);
  if (!quotedMatch) return null;
  return {
    leftPath: normalizePath(quotedMatch[1]),
    rightPath: normalizePath(quotedMatch[2]),
  };
}

/**
 * Parse a unified git diff into per-file line sets, hunk boundaries, and line counts.
 */
export function parseUnifiedDiff(diffText) {
  const files = new Map();
  if (typeof diffText !== "string" || !diffText.trim()) {
    return files;
  }

  const lines = diffText.split(/\r?\n/);
  let currentPath = null;
  let leftHeaderPath = null;
  let rightHeaderPath = null;
  let currentHunk = null;
  let leftLine = 0;
  let rightLine = 0;

  const ensureFile = (filePath) => {
    if (!filePath || filePath === "/dev/null") return null;
    if (!files.has(filePath)) {
      files.set(filePath, {
        rightLines: new Set(),
        leftLines: new Set(),
        hunks: [],
        addedCount: 0,
        deletedCount: 0,
      });
    }
    return files.get(filePath);
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      currentHunk = null;
      const parsed = parseDiffGitHeader(line);
      leftHeaderPath = parsed ? parsed.leftPath : null;
      rightHeaderPath = parsed ? parsed.rightPath : null;
      currentPath = rightHeaderPath && rightHeaderPath !== "/dev/null" ? rightHeaderPath : leftHeaderPath;
      ensureFile(currentPath);
      continue;
    }

    if (line.startsWith("rename to ")) {
      const renamedTo = normalizePath(line.slice("rename to ".length));
      if (renamedTo) {
        if (currentPath && files.has(currentPath) && currentPath !== renamedTo) {
          const existing = files.get(currentPath);
          files.delete(currentPath);
          files.set(renamedTo, existing);
        }
        currentPath = renamedTo;
        ensureFile(currentPath);
      }
      continue;
    }

    if (line.startsWith("--- ") && currentHunk === null) {
      const p = normalizePath(line.slice(4));
      if (p && p !== "/dev/null") {
        leftHeaderPath = p;
      }
      continue;
    }

    if (line.startsWith("+++ ") && currentHunk === null) {
      const p = normalizePath(line.slice(4));
      if (p && p !== "/dev/null") {
        if (currentPath && currentPath !== p && files.has(currentPath)) {
          const existing = files.get(currentPath);
          files.delete(currentPath);
          files.set(p, existing);
        }
        currentPath = p;
        rightHeaderPath = p;
        ensureFile(currentPath);
      } else if (p === "/dev/null" && leftHeaderPath) {
        currentPath = leftHeaderPath;
        ensureFile(currentPath);
      }
      continue;
    }

    if (line.startsWith("@@ ")) {
      const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (!match) continue;
      const fileEntry = ensureFile(currentPath);
      if (!fileEntry) continue;

      const leftStart = Number(match[1]);
      const leftCount = match[2] !== undefined ? Number(match[2]) : 1;
      const rightStart = Number(match[3]);
      const rightCount = match[4] !== undefined ? Number(match[4]) : 1;

      currentHunk = {
        leftStart,
        leftEnd: leftStart + Math.max(leftCount - 1, 0),
        rightStart,
        rightEnd: rightStart + Math.max(rightCount - 1, 0),
        rightLines: new Set(),
        leftLines: new Set(),
      };
      fileEntry.hunks.push(currentHunk);
      leftLine = leftStart;
      rightLine = rightStart;
      continue;
    }

    if (!currentHunk) continue;

    const fileEntry = files.get(currentPath);
    if (!fileEntry) continue;

    if (line.startsWith("\\")) {
      continue;
    }

    if (line.startsWith("+")) {
      fileEntry.rightLines.add(rightLine);
      currentHunk.rightLines.add(rightLine);
      fileEntry.addedCount += 1;
      rightLine += 1;
      continue;
    }

    if (line.startsWith("-")) {
      fileEntry.leftLines.add(leftLine);
      currentHunk.leftLines.add(leftLine);
      fileEntry.deletedCount += 1;
      leftLine += 1;
      continue;
    }

    if (line.startsWith(" ")) {
      fileEntry.rightLines.add(rightLine);
      currentHunk.rightLines.add(rightLine);
      fileEntry.leftLines.add(leftLine);
      currentHunk.leftLines.add(leftLine);
      leftLine += 1;
      rightLine += 1;
      continue;
    }

    currentHunk = null;
  }

  return files;
}

function matchesPathRule(filePath, rule) {
  if (!rule) return false;
  if (rule.endsWith("/")) return filePath.startsWith(rule);
  return filePath === rule || filePath.endsWith(`/${rule}`);
}

function shouldOmitDiffPath(filePath, sectionText, extraOmitDiffPaths = []) {
  if (DEFAULT_OMITTED_EXACT_PATHS.has(filePath)) return true;
  if (filePath.endsWith("/Cargo.lock")) return true;
  if (extraOmitDiffPaths.some((rule) => matchesPathRule(filePath, rule))) return true;
  const lower = filePath.toLowerCase();
  if (DEFAULT_OMITTED_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
  if (/^(GIT binary patch|Binary files .+ differ)$/m.test(sectionText)) return true;
  return false;
}

/**
 * Strip noisy lockfiles, snapshots, binaries, and configured generated paths from
 * the diff shown to models while keeping a one-line marker per omitted file.
 */
export function filterDiffForModel(diffText, config = {}) {
  if (typeof diffText !== "string" || !diffText.trim()) return "";
  const extraOmitDiffPaths = Array.isArray(config.extraOmitDiffPaths)
    ? config.extraOmitDiffPaths
    : [];
  const sections = diffText.split(/(?=^diff --git )/m);
  const kept = [];

  for (const section of sections) {
    if (!section.trim()) continue;
    const firstLine = section.split(/\r?\n/, 1)[0];
    const parsed = parseDiffGitHeader(firstLine);
    const targetPath = parsed
      ? parsed.rightPath !== "/dev/null"
        ? parsed.rightPath
        : parsed.leftPath
      : "";

    if (targetPath && shouldOmitDiffPath(targetPath, section, extraOmitDiffPaths)) {
      kept.push(`[omitted from review diff: ${targetPath}]\n`);
    } else {
      kept.push(section.endsWith("\n") ? section : `${section}\n`);
    }
  }

  return kept.join("");
}

function isMechanicalPath(rawPath, extraMechanicalPaths = []) {
  const filePath = normalizePath(rawPath);
  if (!filePath) return true;
  if (DEFAULT_OMITTED_EXACT_PATHS.has(filePath) || filePath.endsWith("/Cargo.lock")) return true;
  if (extraMechanicalPaths.some((rule) => matchesPathRule(filePath, rule))) return true;
  const lower = filePath.toLowerCase();
  if (DEFAULT_OMITTED_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
  if (lower.endsWith(".md") || lower.startsWith("docs/")) return true;
  if (filePath.startsWith(".agents/") || filePath.startsWith(".claude/")) return true;
  return false;
}

/**
 * Check whether a diff is mechanical-only (docs/lockfiles/images/skills) or oversized.
 */
export function analyzeDiffHygiene(
  diffMap,
  { maxFiles = 20, maxChangedLines = 800, extraMechanicalPaths = [] } = {},
) {
  const substantiveFiles = [];
  let substantiveChangedLines = 0;

  for (const [filePath, entry] of diffMap.entries()) {
    if (isMechanicalPath(filePath, extraMechanicalPaths)) continue;
    substantiveFiles.push(filePath);
    substantiveChangedLines += (entry.addedCount || 0) + (entry.deletedCount || 0);
  }

  const mechanicalOnly = diffMap.size === 0 || substantiveFiles.length === 0;
  const oversized =
    substantiveFiles.length > maxFiles || substantiveChangedLines > maxChangedLines;
  const oversizedWarning = oversized
    ? `Oversized PR (${substantiveFiles.length} non-generated files, ~${substantiveChangedLines} changed lines; target <= ${maxFiles} files / <= ${maxChangedLines} lines). AI review recall degrades on large diffs — consider splitting.`
    : "";

  return {
    mechanicalOnly,
    substantiveFileCount: substantiveFiles.length,
    substantiveChangedLines,
    oversized,
    oversizedWarning,
  };
}

/**
 * Identify high-risk domains touched by a list of changed file paths using
 * repository-supplied config rules or generic defaults.
 */
export function detectRiskyAreas(paths, config = {}) {
  const rules =
    config && config.riskyAreas && typeof config.riskyAreas === "object"
      ? config.riskyAreas
      : DEFAULT_RISKY_AREAS;

  const areas = new Set();
  for (const raw of paths) {
    const p = normalizePath(raw);
    if (!p) continue;
    for (const [areaLabel, matchers] of Object.entries(rules)) {
      if (!Array.isArray(matchers)) continue;
      const matched = matchers.some((m) => {
        if (typeof m !== "string" || !m) return false;
        if (m.endsWith("/")) return p.startsWith(m);
        return p === m || p.includes(m);
      });
      if (matched) areas.add(areaLabel);
    }
  }
  return Array.from(areas);
}

function validateAndNormalizeReview(candidate) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return null;
  }
  if (typeof candidate.summary !== "string" || !Array.isArray(candidate.findings)) {
    return null;
  }

  const findings = [];
  for (const item of candidate.findings) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const path = normalizePath(item.path);
    if (!path) continue;

    const lineNum = Number(item.line);
    const line = Number.isInteger(lineNum) && lineNum >= 1 ? lineNum : null;
    const startNum =
      item.start_line === null || item.start_line === undefined ? null : Number(item.start_line);
    const start_line = Number.isInteger(startNum) && startNum >= 1 ? startNum : null;

    const side = VALID_SIDES.has(item.side) ? item.side : "RIGHT";
    const severity = VALID_SEVERITIES.has(item.severity) ? item.severity : "medium";
    const mappedCategory = CATEGORY_ALIASES[item.category] || item.category;
    const category = VALID_CATEGORIES.has(mappedCategory) ? mappedCategory : "correctness";
    const title = typeof item.title === "string" && item.title.trim() ? item.title.trim() : "Finding";
    const body = typeof item.body === "string" ? item.body.trim() : "";
    const suggestion =
      typeof item.suggestion === "string" && item.suggestion.length > 0 ? item.suggestion : null;

    findings.push({
      path,
      line,
      start_line,
      side,
      severity,
      category,
      title,
      body,
      suggestion,
    });
  }

  let verdict = VALID_VERDICTS.has(candidate.verdict) ? candidate.verdict : null;
  if (!verdict) {
    if (findings.some((f) => f.severity === "blocker" || f.severity === "high")) {
      verdict = "block";
    } else if (findings.length > 0) {
      verdict = "concerns";
    } else {
      verdict = "clean";
    }
  }

  const risk_areas_checked = Array.isArray(candidate.risk_areas_checked)
    ? candidate.risk_areas_checked.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim())
    : [];

  return {
    verdict,
    summary: candidate.summary.trim(),
    risk_areas_checked,
    findings,
  };
}

function tryParseCandidate(text) {
  try {
    const parsed = JSON.parse(text);
    return validateAndNormalizeReview(parsed);
  } catch {
    return null;
  }
}

function findBalancedJsonObjects(text) {
  const candidates = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          candidates.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return candidates;
}

/**
 * Extract and validate a structured review JSON object from raw model text,
 * fenced code blocks, or prose-wrapped output.
 */
export function extractReviewJson(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return { ok: false, error: "Empty model output" };
  }

  const trimmed = rawText.trim();
  const direct = tryParseCandidate(trimmed);
  if (direct) {
    return { ok: true, review: direct };
  }

  const fenceRegex = /```(?:json)?\s*\r?\n([\s\S]*?)```/gi;
  for (const match of trimmed.matchAll(fenceRegex)) {
    const inside = match[1].trim();
    const parsed = tryParseCandidate(inside);
    if (parsed) {
      return { ok: true, review: parsed };
    }
  }

  const balanced = findBalancedJsonObjects(trimmed);
  for (let i = balanced.length - 1; i >= 0; i -= 1) {
    const parsed = tryParseCandidate(balanced[i]);
    if (parsed) {
      return { ok: true, review: parsed };
    }
  }

  return { ok: false, error: "Could not locate valid review JSON in model output" };
}

function stripOuterCodeFence(suggestion) {
  const trimmed = suggestion.replace(/\r\n/g, "\n");
  const match = trimmed.match(/^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/);
  return match ? match[1] : trimmed;
}

function formatInlineCommentBody(finding) {
  const badge = SEVERITY_BADGES[finding.severity] || finding.severity;
  const lines = [`**${badge}** · \`${finding.category}\` — **${finding.title}**`];
  if (finding.body) {
    lines.push("", finding.body);
  }
  if (
    finding.suggestion &&
    finding.suggestion.trim() &&
    !finding.path.startsWith(".github/workflows/")
  ) {
    const code = stripOuterCodeFence(finding.suggestion);
    lines.push("", "```suggestion", code, "```");
  }
  return lines.join("\n");
}

/**
 * Partition findings into GitHub-valid inline PR review comments,
 * out-of-diff findings, and collapsed low-severity notes.
 */
export function partitionFindings(
  findings,
  diffMap,
  { maxInline = 30, inlineSeverities = ["blocker", "high", "medium"] } = {},
) {
  const inlineComments = [];
  const outOfDiffFindings = [];
  const lowFindings = [];
  const allowedInlineSeverities = new Set(inlineSeverities);

  for (const finding of findings) {
    if (!allowedInlineSeverities.has(finding.severity)) {
      lowFindings.push(finding);
      continue;
    }

    const fileDiff = diffMap.get(finding.path);
    const hasLine = Number.isInteger(finding.line) && finding.line >= 1;
    let matchedHunk = null;

    if (fileDiff && hasLine) {
      matchedHunk = fileDiff.hunks.find((hunk) => {
        const lineSet = finding.side === "LEFT" ? hunk.leftLines : hunk.rightLines;
        return lineSet.has(finding.line);
      });
    }

    if (matchedHunk && inlineComments.length < maxInline) {
      const lineSet = finding.side === "LEFT" ? matchedHunk.leftLines : matchedHunk.rightLines;
      const validStartLine =
        Number.isInteger(finding.start_line) &&
        finding.start_line >= 1 &&
        finding.start_line < finding.line &&
        lineSet.has(finding.start_line);

      const comment = {
        path: finding.path,
        line: finding.line,
        side: finding.side,
        body: formatInlineCommentBody(finding),
      };
      if (validStartLine) {
        comment.start_line = finding.start_line;
        comment.start_side = finding.side;
      }
      inlineComments.push(comment);
    } else {
      outOfDiffFindings.push(finding);
    }
  }

  return { inlineComments, outOfDiffFindings, lowFindings };
}

function formatFindingLocation(finding) {
  if (!Number.isInteger(finding.line) || finding.line < 1) {
    return `\`${finding.path}\``;
  }
  if (Number.isInteger(finding.start_line) && finding.start_line >= 1 && finding.start_line < finding.line) {
    return `\`${finding.path}:${finding.start_line}-${finding.line}\``;
  }
  return `\`${finding.path}:${finding.line}\``;
}

/**
 * Format the top-level GitHub PR review summary body.
 */
export function formatReviewBody({
  provider,
  modelLabel,
  triggerLabel,
  review,
  inlineCount,
  outOfDiffFindings = [],
  lowFindings = [],
  oversizedWarning = "",
  headSha = "",
  fallbackNote = "",
}) {
  const verdictBadge = VERDICT_BADGES[review.verdict] || review.verdict;
  const counts = { blocker: 0, high: 0, medium: 0, low: 0 };
  for (const f of review.findings) {
    if (counts[f.severity] !== undefined) counts[f.severity] += 1;
  }

  const lines = [
    `### Adversarial Review — \`${modelLabel}\``,
    "",
    `**Verdict:** ${verdictBadge} · **Findings:** ${review.findings.length} (${counts.blocker} blocker, ${counts.high} high, ${counts.medium} medium, ${counts.low} low) · **Inline comments:** ${inlineCount}`,
    "",
  ];

  if (oversizedWarning) {
    lines.push(`> ⚠️ **Large PR:** ${oversizedWarning}`, "");
  }

  lines.push(review.summary || "_No summary provided._");

  if (fallbackNote) {
    lines.push("", `> **Note:** ${fallbackNote}`);
  }

  if (review.risk_areas_checked.length > 0) {
    lines.push("", "**Risk areas checked:** " + review.risk_areas_checked.map((a) => `\`${a}\``).join(", "));
  }

  if (outOfDiffFindings.length > 0) {
    lines.push("", "#### Additional findings (outside diff hunks or inline cap)", "");
    for (const f of outOfDiffFindings) {
      const badge = SEVERITY_BADGES[f.severity] || f.severity;
      lines.push(
        `- **${badge}** · \`${f.category}\` at ${formatFindingLocation(f)} — **${f.title}**`,
        f.body ? `  ${f.body.replace(/\n+/g, "\n  ")}` : "",
      );
    }
  }

  if (lowFindings.length > 0) {
    lines.push(
      "",
      "<details>",
      `<summary>Low-severity notes (${lowFindings.length}) — omitted from inline comments</summary>`,
      "",
    );
    for (const f of lowFindings) {
      const badge = SEVERITY_BADGES[f.severity] || f.severity;
      lines.push(
        `- **${badge}** · \`${f.category}\` at ${formatFindingLocation(f)} — **${f.title}**`,
        f.body ? `  ${f.body.replace(/\n+/g, "\n  ")}` : "",
      );
    }
    lines.push("</details>");
  }

  const shortSha = headSha ? headSha.slice(0, 7) : "unknown";
  lines.push(
    "",
    "<details>",
    "<summary>Audit metadata & re-run</summary>",
    "",
    `- Provider: \`${provider}\``,
    `- Model: \`${modelLabel}\``,
    `- Commit: \`${shortSha}\``,
    `- Re-run: apply the \`${triggerLabel}\` label again (it is removed automatically after each run).`,
    "</details>",
  );

  const result = lines.filter((line) => line !== undefined).join("\n");
  return result.length > 64000 ? `${result.slice(0, 64000)}\n\n…(truncated)` : result;
}

/**
 * Assemble the clean-context prompt file fed to CLI agents and OpenRouter.
 */
export function buildAgentPrompt({
  basePrompt,
  schemaText,
  prNumber,
  prTitle,
  prBody,
  baseRef,
  headSha,
  changedFiles,
  riskyAreas,
  diffFilePath,
}) {
  const filesList =
    changedFiles.length > 0 ? changedFiles.map((f) => `- \`${f}\``).join("\n") : "- (none)";
  const risksList =
    riskyAreas.length > 0
      ? riskyAreas.map((r) => `- ${r}`).join("\n")
      : "- General correctness, concurrency, lifecycle, and repo guardrails";

  return [
    basePrompt.trim(),
    "",
    "---",
    "",
    "## Pull Request Context",
    "",
    `- **PR:** #${prNumber} — ${prTitle || "(no title)"}`,
    `- **Base ref:** \`${baseRef || "main"}\``,
    `- **Head SHA:** \`${headSha || "HEAD"}\``,
    `- **Diff file:** \`${diffFilePath}\``,
    "",
    "### Triggered High-Risk Focus Areas",
    risksList,
    "",
    "### Changed Files",
    filesList,
    "",
    "### PR Description",
    prBody && prBody.trim() ? prBody.trim() : "_No PR description provided._",
    "",
    "### Required JSON Schema",
    "```json",
    schemaText.trim(),
    "```",
    "",
  ].join("\n");
}
