#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  analyzeDiffHygiene,
  buildAgentPrompt,
  detectRiskyAreas,
  filterDiffForModel,
  parseUnifiedDiff,
} from "./lib.mjs";

const engineDir = path.dirname(fileURLToPath(import.meta.url));
const contextDir = process.env.CONTEXT_DIR || ".ai-review-context";
const diffPath = path.join(contextDir, "pr.diff");
const reviewDiffPath = path.join(contextDir, "pr-review.diff");
const promptOutPath = path.join(contextDir, "prompt.md");
const metaOutPath = path.join(contextDir, "meta.json");

let repoConfig = {};
if (process.env.CONFIG_PATH && fs.existsSync(process.env.CONFIG_PATH)) {
  try {
    repoConfig = JSON.parse(fs.readFileSync(process.env.CONFIG_PATH, "utf8"));
  } catch (err) {
    console.error(`Failed to parse review config at ${process.env.CONFIG_PATH}: ${err.message}`);
    process.exit(1);
  }
}

const promptPath =
  process.env.PROMPT_PATH && fs.existsSync(process.env.PROMPT_PATH)
    ? process.env.PROMPT_PATH
    : path.join(engineDir, "adversarial-prompt.md");

const basePrompt = fs.readFileSync(promptPath, "utf8");
const schemaText = fs.readFileSync(path.join(engineDir, "review-schema.json"), "utf8");
const schemaCompact = JSON.stringify(JSON.parse(schemaText));

const maxFiles = Number(process.env.MAX_FILES || repoConfig.maxFiles || 20);
const maxChangedLines = Number(process.env.MAX_CHANGED_LINES || repoConfig.maxChangedLines || 800);
const extraMechanicalPaths = Array.isArray(repoConfig.extraMechanicalPaths)
  ? repoConfig.extraMechanicalPaths
  : [];

const rawDiff = fs.existsSync(diffPath) ? fs.readFileSync(diffPath, "utf8") : "";
const diffMap = parseUnifiedDiff(rawDiff);
const hygiene = analyzeDiffHygiene(diffMap, {
  maxFiles,
  maxChangedLines,
  extraMechanicalPaths,
});
const changedFiles = Array.from(diffMap.keys());
const riskyAreas = detectRiskyAreas(changedFiles, repoConfig);
const filteredDiff = filterDiffForModel(rawDiff, repoConfig);

fs.mkdirSync(contextDir, { recursive: true });
fs.writeFileSync(reviewDiffPath, filteredDiff, "utf8");

const promptText = buildAgentPrompt({
  basePrompt,
  schemaText,
  prNumber: process.env.PR_NUMBER || "",
  prTitle: process.env.PR_TITLE || "",
  prBody: process.env.PR_BODY || "",
  baseRef: process.env.BASE_REF || "main",
  headSha: process.env.HEAD_SHA || "",
  changedFiles,
  riskyAreas,
  diffFilePath: reviewDiffPath,
});
fs.writeFileSync(promptOutPath, promptText, "utf8");

const meta = {
  prNumber: Number(process.env.PR_NUMBER || 0),
  prTitle: process.env.PR_TITLE || "",
  baseRef: process.env.BASE_REF || "main",
  headSha: process.env.HEAD_SHA || "",
  triggerLabel: process.env.TRIGGER_LABEL || "",
  provider: process.env.PROVIDER || "",
  modelLabel: process.env.MODEL_LABEL || "",
  changedFiles,
  riskyAreas,
  mechanicalOnly: hygiene.mechanicalOnly,
  substantiveFileCount: hygiene.substantiveFileCount,
  substantiveChangedLines: hygiene.substantiveChangedLines,
  oversizedWarning: hygiene.oversizedWarning,
};
fs.writeFileSync(metaOutPath, JSON.stringify(meta, null, 2), "utf8");

if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(
    process.env.GITHUB_OUTPUT,
    `schema_compact=${schemaCompact}\nskip_mechanical=${hygiene.mechanicalOnly ? "true" : "false"}\n`,
    "utf8",
  );
}

if (hygiene.mechanicalOnly) {
  console.log(
    "::notice::Only mechanical, docs, or generated files changed; skipping AI review to avoid invented nits.",
  );
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      "Skipped AI review: only mechanical, docs, or generated files changed.\n",
      "utf8",
    );
  }
}

console.log(
  `Prepared review context: ${changedFiles.length} file(s) (${hygiene.substantiveFileCount} substantive, ~${hygiene.substantiveChangedLines} changed lines), ${riskyAreas.length} risky area(s).`,
);
