import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeDiffHygiene,
  buildAgentPrompt,
  detectRiskyAreas,
  extractReviewJson,
  filterDiffForModel,
  formatReviewBody,
  parseUnifiedDiff,
  partitionFindings,
} from "./lib.mjs";

const SAMPLE_DIFF = `diff --git a/src/storage/mod.rs b/src/storage/mod.rs
index 1111111..2222222 100644
--- a/src/storage/mod.rs
+++ b/src/storage/mod.rs
@@ -10,4 +10,6 @@ pub fn open_db() {
     let conn = Connection::open(path);
-    old_pragma(&conn);
+    new_pragma(&conn);
+    extra_call(&conn);
     conn
 }
@@ -30,2 +32,3 @@ pub fn close_db() {
     flush();
+    sync();
 }
diff --git a/src/new_file.ts b/src/new_file.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/new_file.ts
@@ -0,0 +1,2 @@
+export const added = 1;
+export const two = 2;
\\ No newline at end of file
diff --git a/src/old_file.ts b/src/old_file.ts
deleted file mode 100644
index 4444444..0000000
--- a/src/old_file.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-export const removed = true;
-export const gone = true;
diff --git a/src/before.ts b/src/after.ts
similarity index 90%
rename from src/before.ts
rename to src/after.ts
index 5555555..6666666 100644
--- a/src/before.ts
+++ b/src/after.ts
@@ -1,2 +1,2 @@
-const x = 1;
+const x = 2;
 export { x };
diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml
index 7777777..8888888 100644
--- a/pnpm-lock.yaml
+++ b/pnpm-lock.yaml
@@ -1,2 +1,2 @@
-lockfileVersion: '9.0'
+lockfileVersion: '9.1'
diff --git a/src/generated/Foo.ts b/src/generated/Foo.ts
new file mode 100644
index 0000000..9999999
--- /dev/null
+++ b/src/generated/Foo.ts
@@ -0,0 +1,2 @@
+// generated
+export type Foo = { id: string };
diff --git a/e2e/shot.png b/e2e/shot.png
Binary files a/e2e/shot.png and b/e2e/shot.png differ
`;

test("parseUnifiedDiff parses hunks, new/deleted/renamed files, and no-newline marker", () => {
  const map = parseUnifiedDiff(SAMPLE_DIFF);

  const storage = map.get("src/storage/mod.rs");
  assert.ok(storage);
  assert.equal(storage.hunks.length, 2);
  assert.equal(storage.leftLines.has(11), true);
  assert.equal(storage.rightLines.has(11), true);
  assert.equal(storage.rightLines.has(12), true);
  assert.equal(storage.rightLines.has(33), true);
  assert.equal(storage.rightLines.has(25), false);

  const addedFile = map.get("src/new_file.ts");
  assert.ok(addedFile);
  assert.equal(addedFile.rightLines.has(1), true);
  assert.equal(addedFile.rightLines.has(2), true);
  assert.equal(addedFile.rightLines.has(3), false);

  const deletedFile = map.get("src/old_file.ts");
  assert.ok(deletedFile);
  assert.equal(deletedFile.leftLines.has(1), true);
  assert.equal(deletedFile.leftLines.has(2), true);

  const renamedFile = map.get("src/after.ts");
  assert.ok(renamedFile);
  assert.equal(renamedFile.rightLines.has(1), true);
  assert.equal(renamedFile.leftLines.has(1), true);
});

test("filterDiffForModel omits lockfiles, binaries, and configured generated paths", () => {
  const filtered = filterDiffForModel(SAMPLE_DIFF, {
    extraOmitDiffPaths: ["src/generated/"],
  });
  assert.match(filtered, /\[omitted from review diff: pnpm-lock\.yaml\]/);
  assert.match(filtered, /\[omitted from review diff: src\/generated\/Foo\.ts\]/);
  assert.match(filtered, /\[omitted from review diff: e2e\/shot\.png\]/);
  assert.match(filtered, /src\/storage\/mod\.rs/);
  assert.doesNotMatch(filtered, /lockfileVersion/);
  assert.doesNotMatch(filtered, /export type Foo/);
});

test("detectRiskyAreas supports both generic defaults and repo config rules", () => {
  const defaultAreas = detectRiskyAreas([
    "src/auth/login.ts",
    "src/db/migrations/001.sql",
    ".github/workflows/ci.yml",
  ]);
  assert.deepEqual(defaultAreas, [
    "Auth / security",
    "Database / migrations",
    "CI & release automation",
  ]);

  const customAreas = detectRiskyAreas(["api/handlers/orders.go", "web/App.tsx"], {
    riskyAreas: {
      "Order API": ["api/handlers/"],
      "Web entry": ["web/App.tsx"],
    },
  });
  assert.deepEqual(customAreas, ["Order API", "Web entry"]);
});

test("extractReviewJson handles raw/fenced/prose JSON and category aliases", () => {
  const payload = {
    verdict: "concerns",
    summary: "Found a race.",
    risk_areas_checked: ["Database / migrations"],
    findings: [
      {
        path: "b/src/storage/mod.rs",
        line: 11,
        start_line: null,
        side: "RIGHT",
        severity: "high",
        category: "sqlite-integrity",
        title: "Missing transaction",
        body: "Writes are not atomic.",
        suggestion: "tx.commit()?;",
      },
    ],
  };

  const direct = extractReviewJson(JSON.stringify(payload));
  assert.equal(direct.ok, true);
  assert.equal(direct.review.findings[0].path, "src/storage/mod.rs");
  assert.equal(direct.review.findings[0].category, "data-integrity");

  const fenced = extractReviewJson(`Here is the audit:\n\`\`\`json\n${JSON.stringify(payload)}\n\`\`\`\n`);
  assert.equal(fenced.ok, true);
  assert.equal(fenced.review.verdict, "concerns");

  const prose = extractReviewJson(`Audit complete.\n${JSON.stringify(payload)}\nDone.`);
  assert.equal(prose.ok, true);
  assert.equal(prose.review.findings.length, 1);

  const invalid = extractReviewJson("No JSON here at all.");
  assert.equal(invalid.ok, false);
});

test("partitionFindings validates RIGHT/LEFT lines, same-hunk start_line, workflow suggestions, low filtering, and cap", () => {
  const diffMap = parseUnifiedDiff(SAMPLE_DIFF);
  const findings = [
    {
      path: "src/storage/mod.rs",
      line: 12,
      start_line: 11,
      side: "RIGHT",
      severity: "high",
      category: "data-integrity",
      title: "Same hunk multi-line",
      body: "Span across 11-12.",
      suggestion: "atomic_pragma(&conn);",
    },
    {
      path: "src/storage/mod.rs",
      line: 11,
      start_line: null,
      side: "LEFT",
      severity: "medium",
      category: "correctness",
      title: "Deleted line comment",
      body: "Old pragma removed.",
      suggestion: null,
    },
    {
      path: "src/storage/mod.rs",
      line: 33,
      start_line: 11,
      side: "RIGHT",
      severity: "medium",
      category: "over-engineering",
      title: "Cross-hunk start_line dropped",
      body: "Should post on line 33 only.",
      suggestion: null,
    },
    {
      path: "src/storage/mod.rs",
      line: 25,
      start_line: null,
      side: "RIGHT",
      severity: "blocker",
      category: "race-condition",
      title: "Out of hunk finding",
      body: "Should go to summary.",
      suggestion: null,
    },
    {
      path: ".github/workflows/ai-review.yml",
      line: 5,
      start_line: null,
      side: "RIGHT",
      severity: "medium",
      category: "security-auth",
      title: "Workflow path",
      body: "Never include suggestion block for workflows.",
      suggestion: "bad: code",
    },
    {
      path: "src/storage/mod.rs",
      line: 33,
      start_line: null,
      side: "RIGHT",
      severity: "low",
      category: "over-engineering",
      title: "Minor naming note",
      body: "Collapsed into summary.",
      suggestion: null,
    },
  ];

  const workflowMap = parseUnifiedDiff(`diff --git a/.github/workflows/ai-review.yml b/.github/workflows/ai-review.yml
--- a/.github/workflows/ai-review.yml
+++ b/.github/workflows/ai-review.yml
@@ -4,2 +4,3 @@
 name: test
+on: pull_request
`);
  diffMap.set(".github/workflows/ai-review.yml", workflowMap.get(".github/workflows/ai-review.yml"));

  const { inlineComments, outOfDiffFindings, lowFindings } = partitionFindings(findings, diffMap, {
    maxInline: 10,
  });
  assert.equal(inlineComments.length, 4);
  assert.equal(outOfDiffFindings.length, 1);
  assert.equal(lowFindings.length, 1);

  assert.equal(inlineComments[0].start_line, 11);
  assert.equal(inlineComments[0].start_side, "RIGHT");
  assert.match(inlineComments[0].body, /```suggestion\natomic_pragma\(&conn\);\n```/);
  assert.equal(inlineComments[1].side, "LEFT");
  assert.equal(inlineComments[2].start_line, undefined);
  assert.doesNotMatch(inlineComments[3].body, /```suggestion/);

  const capped = partitionFindings(findings, diffMap, { maxInline: 1 });
  assert.equal(capped.inlineComments.length, 1);
  assert.equal(capped.outOfDiffFindings.length, 4);
  assert.equal(capped.lowFindings.length, 1);
});

test("analyzeDiffHygiene respects extraMechanicalPaths and oversized thresholds", () => {
  const mechanicalDiff = parseUnifiedDiff(`diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1 +1,2 @@
 # Repo
+docs update
diff --git a/src/generated/Bar.ts b/src/generated/Bar.ts
--- a/src/generated/Bar.ts
+++ b/src/generated/Bar.ts
@@ -1 +1 @@
-a
+b
`);
  const mechResult = analyzeDiffHygiene(mechanicalDiff, {
    extraMechanicalPaths: ["src/generated/"],
  });
  assert.equal(mechResult.mechanicalOnly, true);
  assert.equal(mechResult.substantiveFileCount, 0);

  const sampleMap = parseUnifiedDiff(SAMPLE_DIFF);
  const oversizedResult = analyzeDiffHygiene(sampleMap, {
    extraMechanicalPaths: ["src/generated/"],
    maxFiles: 2,
    maxChangedLines: 5,
  });
  assert.equal(oversizedResult.mechanicalOnly, false);
  assert.equal(oversizedResult.substantiveFileCount, 4);
  assert.equal(oversizedResult.oversized, true);
  assert.match(oversizedResult.oversizedWarning, /Oversized PR/);
});

test("formatReviewBody renders verdict, oversized warning, out-of-diff findings, and collapsed low notes", () => {
  const body = formatReviewBody({
    provider: "openrouter",
    modelLabel: "deepseek/deepseek-r1",
    triggerLabel: "deepseek",
    headSha: "abcdef1234567",
    inlineCount: 1,
    oversizedWarning: "Oversized PR (25 non-generated files, ~900 changed lines).",
    fallbackNote: "Retried without inline comments.",
    review: {
      verdict: "block",
      summary: "Race condition in storage.",
      risk_areas_checked: ["Database / migrations"],
      findings: [
        {
          path: "src/storage/mod.rs",
          line: 25,
          start_line: null,
          side: "RIGHT",
          severity: "blocker",
          category: "race-condition",
          title: "Lock across await",
          body: "Can deadlock.",
          suggestion: null,
        },
        {
          path: "src/storage/mod.rs",
          line: 33,
          start_line: null,
          side: "RIGHT",
          severity: "low",
          category: "over-engineering",
          title: "Minor helper note",
          body: "Can simplify.",
          suggestion: null,
        },
      ],
    },
    outOfDiffFindings: [
      {
        path: "src/storage/mod.rs",
        line: 25,
        start_line: null,
        side: "RIGHT",
        severity: "blocker",
        category: "race-condition",
        title: "Lock across await",
        body: "Can deadlock.",
        suggestion: null,
      },
    ],
    lowFindings: [
      {
        path: "src/storage/mod.rs",
        line: 33,
        start_line: null,
        side: "RIGHT",
        severity: "low",
        category: "over-engineering",
        title: "Minor helper note",
        body: "Can simplify.",
        suggestion: null,
      },
    ],
  });

  assert.match(body, /🔴 Block/);
  assert.match(body, /Large PR:.*Oversized PR/);
  assert.match(body, /Low-severity notes \(1\) — omitted from inline comments/);
  assert.match(body, /`src\/storage\/mod\.rs:25`/);
});

test("buildAgentPrompt includes PR metadata, risky areas, and schema", () => {
  const prompt = buildAgentPrompt({
    basePrompt: "# Audit",
    schemaText: '{"type":"object"}',
    prNumber: 42,
    prTitle: "Fix lock ordering",
    prBody: "Moves write into blocking pool",
    baseRef: "main",
    headSha: "deadbeef",
    changedFiles: ["src/storage/mod.rs"],
    riskyAreas: ["Database / migrations"],
    diffFilePath: ".ai-review-context/pr-review.diff",
  });

  assert.match(prompt, /#42 — Fix lock ordering/);
  assert.match(prompt, /Database \/ migrations/);
  assert.match(prompt, /`src\/storage\/mod\.rs`/);
  assert.match(prompt, /\{"type":"object"\}/);
});
