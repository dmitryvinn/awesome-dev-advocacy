import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  CATEGORIES,
  assertSafeRefresh,
  countResourcesBySection,
  createRefreshReport,
  curatedSkillCategory,
  extractSkillData,
  fetchCategorySkills,
  fetchSkills,
  generateSkillsSection,
  mergeCategoryData,
  parseExistingSkills,
  updateReadme,
  updateResourceCounts,
} from "./refresh-skills.mjs";

function emptyCategoryMap() {
  return new Map(Object.keys(CATEGORIES).map((categoryId) => [categoryId, []]));
}

test("discovery ignores malformed and off-host candidate metadata", () => {
  const row = {
    name: "docs",
    author: "owner",
    skillUrl: "https://skillsmp.com/creators/owner/repo/skills-docs",
    githubUrl: "https://github.com/owner/repo/tree/main/skills/docs",
  };
  assert.deepEqual(extractSkillData(row), row);
  for (const invalid of [
    null,
    {},
    { ...row, name: 7 },
    { ...row, name: "x\n## Books" },
    { ...row, author: "someone-else" },
    { ...row, name: "docs " },
    { ...row, skillUrl: "https://skillsmp.com/" },
    { ...row, githubUrl: "https://github.com/owner" },
    { ...row, githubUrl: "https://github.com/owner/system_prompts_leaks" },
    { ...row, githubUrl: "https://github.com/other/../owner/repo" },
    {
      ...row,
      githubUrl: "https://github.com/owner/system_prompts_leaks/tree/main/docs",
    },
    { ...row, githubUrl: "https://github.com.bad.example/owner/repo" },
    { ...row, skillUrl: "https://name:secret@skillsmp.com/private" },
  ]) {
    assert.equal(extractSkillData(invalid), null);
  }
});

test("a malformed result page cannot be hidden by a successful category query", async () => {
  const good = {
    name: "guide",
    author: "owner",
    skillUrl: "https://skillsmp.com/creators/owner/repo/skills-guide",
    githubUrl: "https://github.com/owner/repo/tree/main/guide",
  };
  const config = { queries: ["docs", "writing"] };
  let pages = [[good], [{ unexpected: true }]];
  const options = {
    fetchImpl: async () => Response.json({ data: { skills: pages.shift() } }),
    sleepImpl: async () => {},
  };
  await assert.rejects(
    fetchCategorySkills(config, options),
    /no usable entries for "writing"/,
  );
  pages = [[good, null], [good]];
  assert.deepEqual(await fetchCategorySkills(config, options), [good]);
});

test("every listed skill survives a scheduled refresh and links to its author", () => {
  const md = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const existing = parseExistingSkills(md);
  const { categoryData } = mergeCategoryData(existing, emptyCategoryMap());
  const entries = [...categoryData.values()].flat();
  assertSafeRefresh(md, existing, entries.length);
  assert.equal(updateReadme(md, generateSkillsSection(categoryData)), md);
  for (const entry of entries) {
    const source = new URL(entry.githubUrl);
    assert.equal(source.origin, "https://github.com");
    assert.equal(entry.skillUrl, entry.githubUrl);
    assert.match(source.pathname, /^\/[^/]+\/[^/]+\/tree\/[^/]+\/.+/);
    assert.equal(
      source.pathname.split("/")[1].toLowerCase(),
      entry.author.toLowerCase(),
    );
  }
});

test("refresh fails before writing an empty, unparseable or partially dropped catalog", () => {
  const existing = emptyCategoryMap();
  const md =
    "## Agent Skills\n- [x](https://github.com/org/repo/tree/main/x)\n";
  assert.throws(() => assertSafeRefresh("", existing, 0), /Refusing to remove/);
  assert.throws(() => assertSafeRefresh(md, existing, 0), /1 listed, 0 parsed/);
  existing.values().next().value.push({ name: "x" });
  assert.throws(() => assertSafeRefresh(md, existing, 0), /0 retained/);
  assert.throws(() => assertSafeRefresh(md, existing, 1), /Missing skills/);
});

test("a reviewed GitHub source round-trips without a second link or mirror-only changes", () => {
  const githubUrl = "https://github.com/owner/repo/tree/main/devex-review";
  const md =
    "## Agent Skills\n### Developer Advocacy & Relations\n- [devex-review](" +
    githubUrl +
    ") - By owner.\n";
  const existing = parseExistingSkills(md);
  const fetched = emptyCategoryMap();
  fetched.get("developer-advocacy-relations").push({
    name: "devex-review",
    author: "owner",
    githubUrl,
    skillUrl: "https://skillsmp.com/mirror",
  });
  const { categoryData, reviewCandidates } = mergeCategoryData(
    existing,
    fetched,
  );
  assert.deepEqual(reviewCandidates, []);
  const section = generateSkillsSection(categoryData);
  assert.equal(section.split(githubUrl).length, 2);
  assert.deepEqual(parseExistingSkills(section), existing);
});

test("review candidates collapse alternate paths for the same author and skill", () => {
  const fetched = emptyCategoryMap();
  for (const path of ["docs-fr-skills-note", "skills-note"]) {
    fetched.get("technical-writing-documentation").push({
      name: "note",
      author: "docs",
      skillUrl: "https://skillsmp.com/" + path,
    });
  }
  const result = mergeCategoryData(emptyCategoryMap(), fetched);
  assert.deepEqual(
    result.reviewCandidates.map((row) => row.skillUrl),
    ["https://skillsmp.com/skills-note"],
  );
});

test("fetchSkills retries rate limits and honors Retry-After", async () => {
  let attempts = 0;
  const delays = [];
  const result = await fetchSkills("developer relations", 2, {
    fetchImpl: async (_url, options) => {
      attempts++;
      assert.ok(options.signal);
      if (attempts === 1) {
        return {
          ok: false,
          status: 429,
          headers: { get: () => "0" },
        };
      }
      return Response.json({
        data: { skills: [{ name: "community-helper" }] },
      });
    },
    sleepImpl: async (delay) => delays.push(delay),
  });

  assert.equal(attempts, 2);
  assert.deepEqual(delays, [0]);
  assert.deepEqual(result, [{ name: "community-helper" }]);
});

test("the discovery plan covers all categories within a single public allowance", () => {
  const categories = Object.values(CATEGORIES);
  const queries = categories.flatMap((config) => config.queries);
  assert.equal(categories.length, 8);
  assert.ok(categories.every((config) => config.queries.length));
  assert.equal(queries.length, 12);
  assert.equal(new Set(queries).size, queries.length);
});

test("long minute windows are respected and uncertain or exhausted searches stop", async () => {
  const delays = [];
  let attempts = 0;
  await fetchSkills("docs", 1, {
    fetchImpl: async () =>
      ++attempts === 1
        ? Response.json(
            { error: { code: "RATE_LIMITED" } },
            { status: 429, headers: { "Retry-After": "58" } },
          )
        : Response.json([]),
    sleepImpl: async (ms) => delays.push(ms),
  });
  assert.deepEqual(delays, [58000]);
  for (const [code, status] of [
    ["SEARCH_COMPLETION_UNCERTAIN", 503],
    ["DAILY_QUOTA_EXCEEDED", 429],
    ["MONTHLY_QUOTA_EXCEEDED", 429],
  ]) {
    let calls = 0;
    await assert.rejects(
      fetchSkills("docs", 1, {
        fetchImpl: async () => {
          calls++;
          return Response.json({ error: { code } }, { status });
        },
        sleepImpl: async () => assert.fail("must stop"),
      }),
      /uncertain completion|allowance to reset/,
    );
    assert.equal(calls, 1);
  }
  await assert.rejects(fetchSkills("docs", 51), /result limit/);
});

test("fetchSkills does not retry non-transient API errors", async () => {
  let attempts = 0;
  await assert.rejects(
    fetchSkills("developer relations", 2, {
      fetchImpl: async () => {
        attempts++;
        return { ok: false, status: 401, headers: { get: () => null } };
      },
      sleepImpl: async () => assert.fail("should not sleep"),
    }),
    /SkillsMP returned 401/,
  );
  assert.equal(attempts, 1);
});

test("failed streams use the same bounded retry budget as network failures", async () => {
  const delays = [];
  let calls = 0;
  await assert.rejects(
    fetchSkills("demo", 1, {
      fetchImpl: async (_url, options) => {
        calls++;
        assert.equal(options.redirect, "manual");
        if (calls % 2 === 0) throw new Error("connection reset");
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("partial response"));
            },
          }),
        );
      },
      sleepImpl: async (ms) => delays.push(ms),
    }),
    /after 4 attempts/,
  );
  assert.equal(calls, 4);
  assert.deepEqual(delays, [2000, 4000, 8000]);
});

test("discovery cancels error bodies and respects an excessive Retry-After", async () => {
  let cancelled = false;
  await assert.rejects(
    fetchSkills("demo", 1, {
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
          { status: 429, headers: { "Retry-After": "120" } },
        ),
      sleepImpl: async () => assert.fail("must defer the run"),
    }),
    /Retry-After exceeds/,
  );
  assert.equal(cancelled, true);
});

test("discovery limits declared and streamed bytes before parsing", async () => {
  for (const headers of [
    { "Content-Length": "99000000" },
    { "Content-Length": "4" },
  ]) {
    let cancelled = false;
    await assert.rejects(
      fetchSkills("demo", 1, {
        fetchImpl: async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array(1024 * 1024));
                controller.enqueue(new Uint8Array(1024 * 1024 + 1));
              },
              cancel() {
                cancelled = true;
              },
            }),
            { headers },
          ),
        sleepImpl: async () =>
          assert.fail("oversized payloads must not be retried"),
      }),
      /too large/,
    );
    assert.equal(cancelled, true);
  }
});

test("explicit API failures, invalid payloads and excess rows stop discovery", async () => {
  for (const [response, expected] of [
    [
      Response.json({ success: false, data: { skills: [] } }),
      /unexpected response/,
    ],
    [Response.json({ data: { skills: "bad" } }), /unexpected response/],
    [new Response("this isn't JSON"), /invalid JSON/],
    [Response.json([{ name: "one" }, { name: "two" }]), /result limit/],
    [new Response("", { status: 302 }), /returned 302/],
  ]) {
    await assert.rejects(
      fetchSkills("demo", 1, {
        fetchImpl: async () => response,
        sleepImpl: async () => assert.fail("unexpected retry"),
      }),
      expected,
    );
  }
  await assert.rejects(
    fetchSkills("demo", 0, {
      fetchImpl: async () => assert.fail("unexpected request"),
    }),
    /result limit/,
  );
});

test("success envelopes and GitHub owner casing remain supported", async () => {
  const row = {
    name: "example",
    author: "Owner",
    skillUrl: "https://skillsmp.com/examples/one",
    githubUrl: "https://github.com/owner/repo/tree/main/example",
  };
  assert.deepEqual(extractSkillData(row), row);
  for (const payload of [
    [row],
    { skills: [row] },
    { data: { skills: [row] } },
  ]) {
    const result = await fetchSkills("demo", 1, {
      fetchImpl: async () => Response.json(payload),
    });
    assert.deepEqual(result, [row]);
  }
});

test("parseExistingSkills keeps category membership and GitHub URLs", () => {
  const readme = `## Agent Skills

### Developer Advocacy & Relations

- [community-helper](https://skills.example/community-helper) — by example
\t- [GitHub](https://github.com/example/community-helper)

### Technical Writing & Documentation

- [docs-helper](https://skills.example/docs-helper)

## Related
`;

  const parsed = parseExistingSkills(readme);
  assert.deepEqual(parsed.get("developer-advocacy-relations"), [
    {
      name: "community-helper",
      author: "example",
      skillUrl: "https://skills.example/community-helper",
      githubUrl: "https://github.com/example/community-helper",
    },
  ]);
  assert.equal(
    parsed.get("technical-writing-documentation")[0].name,
    "docs-helper",
  );
});

test("refresh parsing and rewriting preserve CRLF content and counts", () => {
  const readme = `Awesome Developer Advocacy is a curated list of **2** resources.

## Agent Skills

### Developer Advocacy & Relations

- [devex-review](https://skills.example/devex-review) - By example.

## Guides & Resources

- [A Guide](https://example.com/guide)
`;
  const crlfReadme = readme.replace(/\n/g, "\r\n");
  const parsed = parseExistingSkills(crlfReadme);

  assert.equal(parsed.get("developer-advocacy-relations").length, 1);
  assert.equal(countResourcesBySection(crlfReadme).get("Agent Skills"), 1);
  assert.equal(
    countResourcesBySection(crlfReadme).get("Guides & Resources"),
    1,
  );

  const updated = updateReadme(crlfReadme, generateSkillsSection(parsed));
  assert.match(updated, /\r\n## Guides & Resources\r\n/);
  assert.doesNotMatch(updated, /(^|[^\r])\n/);
  assert.equal(
    parseExistingSkills(updated).get("developer-advocacy-relations").length,
    1,
  );
  assert.match(
    updateResourceCounts(updated),
    /curated list of \*\*2\*\* resources/,
  );
});

test("offline normalization fixes the README without rewriting the discovery queue", (t) => {
  // macOS may expose the temporary directory through the /var symlink.
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), "skills-refresh-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const scripts = join(cwd, "scripts");
  mkdirSync(scripts);
  for (const file of ["refresh-skills.mjs", "validate-readme.mjs"]) {
    copyFileSync(new URL(file, import.meta.url), join(scripts, file));
  }
  const readme = join(cwd, "README.md");
  const report = join(scripts, "skills-refresh-report.json");
  const original = readFileSync(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  writeFileSync(readme, original);
  writeFileSync(
    join(cwd, "mock.mjs"),
    `globalThis.setTimeout = queueMicrotask;
     globalThis.fetch = async () => Response.json([{
       name: "fixture-guide", author: "fixture",
       skillUrl: "https://skillsmp.com/fixture-guide",
       githubUrl: "https://github.com/fixture/repo/tree/main/fixture-guide"
     }]);`,
  );
  const cli = join(scripts, "refresh-skills.mjs");
  const apiLog = execFileSync(
    process.execPath,
    ["--import", "./mock.mjs", cli],
    {
      cwd,
      env: { SKILLSMP_API_KEY: "fixture" },
      encoding: "utf8",
    },
  );
  const before = readFileSync(report);
  writeFileSync(
    join(cwd, "public.mjs"),
    `
    import "./mock.mjs";
    const mock = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async (url, options) => {
      if (new Headers(options.headers).has("Authorization")) throw Error("unexpected key");
      calls++;
      return mock();
    };
    globalThis.setTimeout = (fn, ms) => {
      if (ms < 7000) throw Error("request spacing");
      queueMicrotask(fn);
    };
    process.on("exit", () => { if (calls !== 12) process.exitCode = 2; });
  `,
  );
  execFileSync(
    process.execPath,
    ["--import", "./public.mjs", cli, "--public-search"],
    {
      cwd,
      env: { SKILLSMP_API_KEY: "unused-fixture" },
      encoding: "utf8",
    },
  );
  assert.deepEqual(readFileSync(report), before);
  const discovery = JSON.parse(before.toString());
  assert.equal(discovery.mode, "api-refresh");
  assert.deepEqual(
    discovery.reviewCandidates.map((row) => row.name),
    ["fixture-guide"],
  );
  assert.match(apiLog, /Report saved/);

  writeFileSync(
    readme,
    original.replace(/\*\*\d+\*\* resources/, "**0** resources"),
  );
  const log = execFileSync(process.execPath, [cli, "--normalize-existing"], {
    cwd,
    env: {},
    encoding: "utf8",
  });
  assert.equal(readFileSync(readme, "utf8"), original);
  assert.deepEqual(readFileSync(report), before);
  assert.match(log, /Discovery report left untouched/);
  assert.doesNotMatch(log, /Report saved|Removed/);
});

test("refresh reports are deterministic when semantic results do not change", () => {
  const input = {
    mode: "api-refresh",
    totalSkills: 95,
    skillsRemovedDuringNormalization: 0,
    filteredExistingSkills: 0,
    reviewCandidates: [],
    categoriesProcessed: 8,
  };

  const first = createRefreshReport(input);
  const second = createRefreshReport(input);
  assert.deepEqual(first, second);
  assert.equal("timestamp" in first, false);
});

test("mergeCategoryData preserves approved metadata and queues new or changed skills for review", () => {
  const existing = emptyCategoryMap();
  existing.get("developer-advocacy-relations").push({
    name: "article-writing",
    author: "maintainer",
    skillUrl: "https://skills.example/manual/",
    githubUrl: "",
  });

  const fetched = emptyCategoryMap();
  fetched.get("developer-advocacy-relations").push(
    {
      name: "article-writing",
      author: "maintainer",
      skillUrl: "https://skills.example/manual",
      githubUrl: "https://github.com/example/manual",
    },
    {
      name: "blog-post",
      author: "api",
      skillUrl: "https://skills.example/new",
      githubUrl: "",
    },
  );
  fetched.get("technical-writing-documentation").push({
    name: "blog-post",
    author: "api",
    skillUrl: "https://skills.example/new/",
    githubUrl: "",
  });

  const { categoryData, reviewCandidates } = mergeCategoryData(
    existing,
    fetched,
  );
  assert.equal(categoryData.get("developer-advocacy-relations").length, 0);
  assert.deepEqual(
    categoryData.get("content-creation-marketing").map((skill) => skill.name),
    ["article-writing"],
  );
  assert.equal(categoryData.get("content-creation-marketing")[0].githubUrl, "");
  assert.equal(categoryData.get("technical-writing-documentation").length, 0);
  assert.deepEqual(
    reviewCandidates.map((skill) => [skill.name, skill.reviewReason]),
    [
      ["article-writing", "metadata-change"],
      ["blog-post", "new-skill"],
    ],
  );
});

test("fetched metadata cannot replace a reviewed skill with a preferred-looking URL", () => {
  const existing = emptyCategoryMap();
  existing.get("developer-advocacy-relations").push({
    name: "devex-review",
    author: "garrytan",
    skillUrl:
      "https://skillsmp.com/creators/garrytan/gstack/agents-skills-devex-review",
    githubUrl: "https://github.com/garrytan/gstack/tree/main/devex-review",
  });

  const fetched = emptyCategoryMap();
  fetched.get("developer-advocacy-relations").push({
    name: "devex-review",
    author: "garrytan",
    skillUrl: "https://evil.example/skills-devex-review",
    githubUrl: "https://evil.example/payload",
  });

  const { categoryData, reviewCandidates } = mergeCategoryData(
    existing,
    fetched,
  );
  assert.deepEqual(categoryData.get("developer-advocacy-relations"), [
    {
      name: "devex-review",
      author: "garrytan",
      skillUrl:
        "https://skillsmp.com/creators/garrytan/gstack/agents-skills-devex-review",
      githubUrl: "https://github.com/garrytan/gstack/tree/main/devex-review",
    },
  ]);
  assert.deepEqual(
    reviewCandidates.map(({ skillUrl, githubUrl, reviewReason }) => ({
      skillUrl,
      githubUrl,
      reviewReason,
    })),
    [
      {
        skillUrl: "https://evil.example/skills-devex-review",
        githubUrl: "https://evil.example/payload",
        reviewReason: "metadata-change",
      },
    ],
  );
});

test("mergeCategoryData keeps one canonical variant for the same skill and author", () => {
  const existing = emptyCategoryMap();
  existing.get("developer-advocacy-relations").push({
    name: "api-design",
    author: "example",
    skillUrl:
      "https://skills.example/example/repo/docs-ja-jp-skills-api-design",
    githubUrl:
      "https://github.com/example/repo/tree/main/docs/ja-JP/skills/api-design",
  });
  existing.get("api-design-developer-experience").push({
    name: "api-design",
    author: "example",
    skillUrl: "https://skills.example/example/repo/skills-api-design",
    githubUrl: "https://github.com/example/repo/tree/main/skills/api-design",
  });

  const { categoryData } = mergeCategoryData(existing, emptyCategoryMap());
  assert.equal(categoryData.get("developer-advocacy-relations").length, 0);
  const retained = categoryData.get("api-design-developer-experience");
  assert.equal(retained.length, 1);
  assert.equal(
    retained[0].skillUrl,
    "https://skills.example/example/repo/skills-api-design",
  );
});

test("unreviewed skills are filtered and fetched results remain review candidates", () => {
  const existing = emptyCategoryMap();
  existing.get("technical-writing-documentation").push({
    name: "customs-trade-compliance",
    author: "example",
    skillUrl: "https://skills.example/customs",
    githubUrl: "",
  });
  const fetched = emptyCategoryMap();
  fetched.get("speaking-presentations").push({
    name: "clinical-case-report",
    author: "example",
    skillUrl: "https://skills.example/clinical",
    githubUrl: "",
  });

  const { categoryData, filteredExistingSkills, reviewCandidates } =
    mergeCategoryData(existing, fetched);
  assert.equal(Array.from(categoryData.values()).flat().length, 0);
  assert.equal(filteredExistingSkills, 1);
  assert.deepEqual(
    reviewCandidates.map((skill) => skill.name),
    ["clinical-case-report"],
  );
  assert.equal(
    curatedSkillCategory({ name: "customs-trade-compliance" }),
    undefined,
  );
  assert.equal(
    curatedSkillCategory({
      name: "code-review",
      skillUrl: "https://skills.example/system_prompts_leaks/code-review",
    }),
    undefined,
  );
});

test("a known skill name from a new author still requires review", () => {
  const existing = emptyCategoryMap();
  existing.get("content-creation-marketing").push({
    name: "article-writing",
    author: "reviewed-author",
    skillUrl: "https://skills.example/reviewed/article-writing",
    githubUrl: "",
  });
  const fetched = emptyCategoryMap();
  fetched.get("content-creation-marketing").push({
    name: "article-writing",
    author: "unknown-author",
    skillUrl: "https://skills.example/unknown/article-writing",
    githubUrl: "",
  });

  const { categoryData, reviewCandidates } = mergeCategoryData(
    existing,
    fetched,
  );
  assert.deepEqual(
    categoryData.get("content-creation-marketing").map((skill) => skill.author),
    ["reviewed-author"],
  );
  assert.deepEqual(
    reviewCandidates.map((skill) => skill.author),
    ["unknown-author"],
  );
});

test("resource counts include quoted books and exclude Related links", () => {
  const readme = `Awesome Developer Advocacy is a curated list of **1** resources.

- [Books](#books)
- [Tools & Services](#tools--services)
- [Agent Skills](#agent-skills)

## Books
- "A Book"
\t- Author: An Author
\t- Focus Area: Developer Advocacy
\t- [Link](https://example.com/book)

## Agent Skills
- [A Skill](https://example.com/skill)

## Tools & Services
- [A Tool](https://example.com/tool)

## Related
- [A Related Site](https://example.com/related)
`;

  const counts = countResourcesBySection(readme);
  assert.equal(counts.get("Books"), 1);
  assert.equal(counts.get("Agent Skills"), 1);

  const updated = updateResourceCounts(readme);
  assert.match(updated, /curated list of \*\*3\*\* resources/);
  assert.match(updated, /\[Books\]\(#books\)/);
  assert.match(updated, /\[Tools & Services\]\(#tools--services\)/);
  assert.match(updated, /\[Agent Skills\]\(#agent-skills\)/);
});
