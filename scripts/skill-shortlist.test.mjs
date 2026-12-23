import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shortlist } from "./skill-shortlist.mjs";

test("shortlist preserves the full artifact, flags repository moves and ignores extra copies", () => {
  const old = {
    name: "editor",
    author: "Writer",
    githubUrl: "https://github.com/writer/repo/tree/main/skills/editor",
  };
  const rows = [
    {
      ...old,
      githubUrl: "https://github.com/Writer/Repo/tree/main/lang/ja/editor",
    },
    { ...old, githubUrl: "https://github.com/writer/moved/tree/main/editor" },
    { ...old, name: "developer-and-api-motion" },
    { ...old, name: "clinical-case-report" },
    { ...old, name: "apiary" },
    { ...old, name: "blog-post" },
  ];
  const report = {
    mode: "api-refresh",
    totalSkills: 1,
    reviewCandidates: rows,
  };
  const result = shortlist(report, [old]);
  assert.deepEqual(result.reviewCandidates, [rows[5], rows[2], rows[1]]);
  assert.equal(report.reviewCandidates.length, 6);
  assert.throws(
    () => shortlist({ ...report, totalSkills: 2 }, [old]),
    /complete/,
  );
  assert.throws(
    () => shortlist({ ...report, mode: "normalize-existing" }, [old]),
    /complete/,
  );
});

test("the workflow saves discovery evidence before filtering and validates the bot branch", () => {
  const job = readFileSync(
    new URL("../.github/workflows/refresh-skills.yml", import.meta.url),
    "utf8",
  );
  assert.match(
    job,
    /actions\/upload-artifact@[\da-f]+[\s\S]+node scripts\/skill-shortlist\.mjs[\s\S]+create-pull-request@/,
  );
  assert.match(
    job,
    /gh workflow run validate-readme.yml --ref automation\/refresh-agent-skills/,
  );
  assert.match(job, /actions: write\n\s+contents: read/);
  assert.doesNotMatch(job, /SKILLSMP_API_KEY/);
});
