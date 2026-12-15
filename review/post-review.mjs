#!/usr/bin/env node
import fs from "node:fs";
import {
  extractReviewJson,
  formatReviewBody,
  parseUnifiedDiff,
  partitionFindings,
} from "./lib.mjs";

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (key.startsWith("--") && i + 1 < argv.length) {
      args[key.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

const args = parseArgs(process.argv);
const inputPath = args.input;
const diffPath = args.diff;
const metaPath = args.meta;

const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
if (!token || !repo) {
  console.error("GITHUB_TOKEN and GITHUB_REPOSITORY are required.");
  process.exit(1);
}

const rawOutput = fs.readFileSync(inputPath, "utf8");
const rawDiff = fs.existsSync(diffPath) ? fs.readFileSync(diffPath, "utf8") : "";
const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));

const [owner, repoName] = repo.split("/");
const prNumber = meta.prNumber;
const reviewUrl = `https://api.github.com/repos/${owner}/${repoName}/pulls/${prNumber}/reviews`;

async function postReview(payload) {
  const res = await fetch(reviewUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}

const extracted = extractReviewJson(rawOutput);
const baseMeta = {
  provider: meta.provider || "ai",
  modelLabel: meta.modelLabel || meta.provider || "ai",
  triggerLabel: meta.triggerLabel || "",
  headSha: meta.headSha || "",
};

let body;
let comments = [];
let allFindings = [];
let reviewObj = null;

if (extracted.ok) {
  reviewObj = extracted.review;
  const diffMap = parseUnifiedDiff(rawDiff);
  const partitioned = partitionFindings(reviewObj.findings, diffMap);
  comments = partitioned.inlineComments;
  allFindings = reviewObj.findings;
  body = formatReviewBody({
    ...baseMeta,
    review: reviewObj,
    inlineCount: comments.length,
    outOfDiffFindings: partitioned.outOfDiffFindings,
    lowFindings: partitioned.lowFindings,
    oversizedWarning: meta.oversizedWarning || "",
  });
} else {
  const safeRaw =
    rawOutput.length > 58000 ? `${rawOutput.slice(0, 58000)}\n\n…(truncated)` : rawOutput;
  body = [
    `### Adversarial Review — \`${baseMeta.modelLabel}\``,
    "",
    "> **Note:** Model output did not match the structured JSON schema; publishing raw output without inline comments.",
    "",
    safeRaw,
    "",
    `<details><summary>Audit metadata</summary>\n\n- Provider: \`${baseMeta.provider}\`\n- Commit: \`${(baseMeta.headSha || "unknown").slice(0, 7)}\`\n- Re-run: apply the \`${baseMeta.triggerLabel}\` label again.\n</details>`,
  ].join("\n");
}

const initialPayload = {
  event: "COMMENT",
  body,
  comments,
  ...(baseMeta.headSha ? { commit_id: baseMeta.headSha } : {}),
};

let result = await postReview(initialPayload);

if (!result.ok && result.status === 422 && comments.length > 0 && reviewObj) {
  console.warn(`GitHub returned 422 on inline review (${result.text}); retrying summary-only.`);
  const fallbackOutOfDiff = allFindings.filter((f) => f.severity !== "low");
  const fallbackLow = allFindings.filter((f) => f.severity === "low");
  const fallbackBody = formatReviewBody({
    ...baseMeta,
    review: reviewObj,
    inlineCount: 0,
    outOfDiffFindings: fallbackOutOfDiff,
    lowFindings: fallbackLow,
    oversizedWarning: meta.oversizedWarning || "",
    fallbackNote:
      "GitHub rejected inline line anchoring (HTTP 422); all findings are listed below instead.",
  });
  result = await postReview({
    event: "COMMENT",
    body: fallbackBody,
    comments: [],
    ...(baseMeta.headSha ? { commit_id: baseMeta.headSha } : {}),
  });
}

if (!result.ok) {
  console.error(`Failed to publish PR review (${result.status}): ${result.text}`);
  process.exit(1);
}

console.log(
  `Published PR review for #${prNumber} (${comments.length} inline comment(s), ${allFindings.length} total finding(s)).`,
);
