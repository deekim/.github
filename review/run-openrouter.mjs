#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

const engineDir = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv);
const contextDir = args["context-dir"] || ".ai-review-context";
const outputPath = args.output || path.join(contextDir, "output.txt");
const model = args.model || "deepseek/deepseek-r1";
const apiKey = process.env.OPENROUTER_API_KEY;

if (!apiKey) {
  console.error("OPENROUTER_API_KEY is required");
  process.exit(1);
}

const promptText = fs.readFileSync(path.join(contextDir, "prompt.md"), "utf8");
const reviewDiff = fs.readFileSync(path.join(contextDir, "pr-review.diff"), "utf8");
const meta = JSON.parse(fs.readFileSync(path.join(contextDir, "meta.json"), "utf8"));
const schema = JSON.parse(fs.readFileSync(path.join(engineDir, "review-schema.json"), "utf8"));

const agentsMd = fs.existsSync("AGENTS.md") ? fs.readFileSync("AGENTS.md", "utf8") : "";

const MAX_TOTAL_CHARS = 160_000;
const MAX_FILE_CHARS = 28_000;
const priorityScore = (filePath) => {
  if (
    filePath.startsWith("src/") ||
    filePath.startsWith("lib/") ||
    filePath.startsWith("pkg/") ||
    filePath.startsWith("cmd/") ||
    filePath.startsWith("crates/") ||
    filePath.startsWith("server/")
  ) {
    return 0;
  }
  if (filePath.startsWith("shared/")) return 1;
  return 2;
};

const sortedFiles = [...(meta.changedFiles || [])].sort(
  (a, b) => priorityScore(a) - priorityScore(b) || a.localeCompare(b),
);

let budgetRemaining = Math.max(0, MAX_TOTAL_CHARS - agentsMd.length - Math.min(reviewDiff.length, 90_000));
const fileSections = [];
for (const relPath of sortedFiles) {
  if (budgetRemaining <= 1000) break;
  if (!fs.existsSync(relPath)) continue;
  const stat = fs.statSync(relPath);
  if (!stat.isFile()) continue;
  const content = fs.readFileSync(relPath, "utf8");
  if (content.includes("\u0000")) continue;
  const sliceLen = Math.min(content.length, MAX_FILE_CHARS, budgetRemaining);
  const snippet =
    sliceLen < content.length ? `${content.slice(0, sliceLen)}\n...(truncated)` : content;
  fileSections.push(`### ${relPath}\n\`\`\`\n${snippet}\n\`\`\``);
  budgetRemaining -= sliceLen;
}

const userMessage = [
  promptText,
  agentsMd ? `## Repository Guidelines (AGENTS.md)\n\n${agentsMd}` : "",
  "## Filtered PR Diff",
  "```diff",
  reviewDiff.slice(0, 90_000),
  "```",
  fileSections.length > 0 ? "## Changed File Contents (bounded context)\n" + fileSections.join("\n\n") : "",
]
  .filter(Boolean)
  .join("\n\n");

async function callOpenRouter(useResponseFormat) {
  const payload = {
    model,
    temperature: 0.1,
    messages: [
      {
        role: "system",
        content:
          "You are a strict adversarial code reviewer. Output ONLY valid JSON matching the requested schema.",
      },
      {
        role: "user",
        content: userMessage,
      },
    ],
  };

  if (useResponseFormat) {
    payload.response_format = {
      type: "json_schema",
      json_schema: {
        name: "adversarial_review",
        strict: true,
        schema,
      },
    };
  }

  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "X-Title": "PR Adversarial Review",
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text();
  return { status: response.status, ok: response.ok, text };
}

let res = await callOpenRouter(true);
if (
  !res.ok &&
  (res.status === 400 || res.status === 422) &&
  /response_format|json_schema|structured/i.test(res.text)
) {
  console.warn(`Model ${model} rejected response_format json_schema; retrying without it.`);
  res = await callOpenRouter(false);
}

if (!res.ok) {
  console.error(`OpenRouter API error (${res.status}): ${res.text}`);
  process.exit(1);
}

const parsed = JSON.parse(res.text);
const content = parsed?.choices?.[0]?.message?.content;
if (typeof content !== "string" || !content.trim()) {
  console.error("OpenRouter returned empty message content.");
  process.exit(1);
}

fs.writeFileSync(outputPath, content, "utf8");
console.log(`Wrote OpenRouter (${model}) review output to ${outputPath}.`);
