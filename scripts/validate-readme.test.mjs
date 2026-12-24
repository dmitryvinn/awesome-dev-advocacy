import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  canonicalUrl,
  extractMarkdownDestinations,
  resourceSections,
  validateReadme,
} from "./validate-readme.mjs";

function fixtureWithResources(resourcesBySection) {
  const counts = new Map(
    resourceSections.map((section) => [
      section,
      resourcesBySection.get(section)?.length || 0,
    ]),
  );
  const total = Array.from(counts.values()).reduce(
    (sum, count) => sum + count,
    0,
  );
  const toc = resourceSections
    .map(
      (section) =>
        `- [${section}](#${section.toLowerCase().replace(/ /g, "-").replace(/&/g, "")})`,
    )
    .join("\n");
  const sections = resourceSections
    .map(
      (section) =>
        `## ${section}\n${(resourcesBySection.get(section) || []).join("\n")}`,
    )
    .join("\n\n");

  return `Awesome Developer Advocacy is a curated list of **${total}** resources.\n\n## Contents\n\n${toc}\n\n${sections}\n`;
}

test("extractMarkdownDestinations preserves balanced URL parentheses", () => {
  assert.deepEqual(
    extractMarkdownDestinations(
      "- [Function (beta)](https://example.com/reference/function_(beta)) — guide",
    ),
    ["https://example.com/reference/function_(beta)"],
  );
});

test("contents links must belong to Contents and point to the real section", () => {
  const valid = fs.readFileSync(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  assert.deepEqual(validateReadme(valid).errors, []);
  const moved = validateReadme(valid.replace("## Contents", "## Example"));
  assert.ok(
    moved.errors.some((error) => error.includes("Contents is missing Books")),
  );
  const wrong = validateReadme(
    valid.replace("[Books](#books)", "[Books](#typo)"),
  );
  assert.ok(
    wrong.errors.some((error) => error.includes("Contents link for Books")),
  );
});

test("a second link cannot conceal a malformed first resource link", () => {
  const fixture = fixtureWithResources(
    new Map([
      [
        "Tools & Services",
        ["- [Bad](javascript:void) [Good](https://example.org/ok)"],
      ],
    ]),
  );
  assert.ok(
    validateReadme(fixture).errors.some((error) =>
      error.includes("HTTP(S) URL"),
    ),
  );
});

test("canonicalUrl collapses tracking, host, and scheme variants while preserving anchors", () => {
  assert.equal(
    canonicalUrl(
      "http://www.example.com/resource/?utm_source=test&ref=nav#details",
    ),
    "https://example.com/resource#details",
  );
  assert.equal(
    canonicalUrl(
      "https://example.com/resource?fbclid=one&gclid=two&rcm=three&keep=yes",
    ),
    "https://example.com/resource?keep=yes",
  );
});

test("validateReadme requires secure URLs without credentials or tracking", () => {
  const resources = new Map([
    [
      "Guides & Resources",
      [
        "- [HTTP](http://example.com/http)",
        "- [Credentials](https://user:secret@example.com/private)",
        "- [Tracked](https://example.com/tracked?utm_source=test&rcm=share)",
      ],
    ],
  ]);

  const result = validateReadme(fixtureWithResources(resources));
  assert.ok(result.errors.some((error) => error.includes("must use HTTPS")));
  assert.ok(
    result.errors.some((error) =>
      error.includes("must not contain credentials"),
    ),
  );
  assert.ok(
    result.errors.some((error) =>
      error.includes("remove tracking parameters: utm_source, rcm"),
    ),
  );
});

test("validateReadme rejects resources that are not alphabetized by title", () => {
  const resources = new Map([
    [
      "Guides & Resources",
      [
        "- [Zulu Guide](https://example.com/zulu)",
        "- [Alpha Guide](https://example.com/alpha)",
      ],
    ],
  ]);

  const result = validateReadme(fixtureWithResources(resources));
  assert.ok(
    result.errors.some((error) =>
      error.includes('"Alpha Guide" must sort before "Zulu Guide"'),
    ),
  );
});

test("validateReadme rejects resource bullets that bypass the canonical title format", () => {
  const resources = new Map([
    [
      "Guides & Resources",
      [
        "- Context [Zulu Guide](https://example.com/zulu)",
        "- Context [Alpha Guide](https://example.com/alpha)",
      ],
    ],
  ]);

  const result = validateReadme(fixtureWithResources(resources));
  assert.equal(
    result.errors.filter((error) =>
      error.includes('must use the canonical "- [Title](https://...)" format'),
    ).length,
    2,
  );
});

// Start with a complete catalog. An extra nested entry used to pass validation
// without changing the headline count or participating in title sorting.
const guideRow = "- [Zulu](https://example.org/zulu)";
const bookLink = "\t- [Link](https://example.org/books/one_(edition))";
const skillLink =
  "\t- [GitHub](https://github.com/owner/repo/tree/main/skills/devex-review)";

function catalogWithMetadata() {
  const resources = new Map(
    resourceSections.map((section, index) => [
      section,
      [`- [Item ${index}](https://example.org/item-${index})`],
    ]),
  );
  resources.set("Books", [
    '- "One Book"\n\t- Author: Example\n\t- Focus Area: Advocacy\n' + bookLink,
  ]);
  resources.set("Guides & Resources", [guideRow]);
  resources.set("Agent Skills", [
    "### Developer Advocacy & Relations\n\n" +
      "- [devex-review](https://skills.example/devex-review) - By owner.\n" +
      skillLink,
  ]);
  return fixtureWithResources(resources) + "\n## Related\n";
}

test("Book Link and skill GitHub metadata do not count as resources", () => {
  for (const newline of ["\n", "\r\n"]) {
    const readme = catalogWithMetadata().replaceAll("\n", newline);
    const result = validateReadme(readme);
    assert.deepEqual(result.errors, []);
    assert.equal(result.counts.get("Books"), 1);
    assert.equal(result.counts.get("Agent Skills"), 1);
    assert.equal(result.actualTotal, resourceSections.length);
  }
});

test("unexpected nested bullets cannot hide an unsorted, uncounted resource", () => {
  for (const marker of [
    "\t- ",
    "    - ",
    " \t-\t",
    "\t\t* ",
    "    + ",
    "\t1. ",
    "      12) ",
    "> - ",
  ]) {
    const hidden = marker + "[Alpha](https://example.org/alpha)";
    const readme = catalogWithMetadata().replace(
      guideRow,
      guideRow + "\n" + hidden,
    );
    const line = readme.split("\n").indexOf(hidden) + 1;
    const result = validateReadme(readme.replaceAll("\n", "\r\n"));
    assert.equal(result.actualTotal, resourceSections.length);
    assert.ok(
      result.errors.some((error) =>
        error.startsWith(`README.md:${line}: use a top-level dash`),
      ),
      JSON.stringify(marker),
    );
  }
});

test("metadata labels cannot disguise misplaced or additional resource links", () => {
  const hidden = "[Hidden](https://example.org/hidden)";
  for (const [before, after] of [
    [guideRow, guideRow + "\n" + bookLink],
    [guideRow, guideRow + "\n" + skillLink],
    [bookLink, bookLink + "\n" + bookLink],
    [bookLink, bookLink + " " + hidden],
    ["Author: Example", "Author: Example " + hidden],
    ["Focus Area: Advocacy", "Focus Area: <https://example.org/hidden>"],
    [skillLink, "\n" + skillLink],
    [skillLink, skillLink + "\n" + skillLink],
    [skillLink, skillLink + " " + hidden],
    [skillLink, skillLink.replace("github.com", "github.com.example.org")],
    [skillLink, skillLink.replace("https://", "http://")],
    [skillLink, skillLink.replace("\t", "    ")],
    [skillLink, skillLink.replace("GitHub", "Other")],
  ]) {
    const readme = catalogWithMetadata().replace(before, after);
    assert.ok(validateReadme(readme).errors.length > 0, after);
  }
});

test("validateReadme rejects fragment variants of the same resource URL", () => {
  const resources = new Map([
    [
      "Guides & Resources",
      [
        "- [Article](https://example.com/article)",
        "- [Article section](https://example.com/article#details)",
      ],
    ],
  ]);

  const result = validateReadme(fixtureWithResources(resources));
  assert.ok(
    result.errors.some((error) =>
      error.includes("base URL duplicates a fragment variant"),
    ),
  );
});

test("validateReadme detects a book URL duplicated in another section", () => {
  const resources = new Map([
    [
      "Books",
      [
        '- "A Book"\n\t- Author: An Author\n\t- Focus Area: Community\n\t- [Link](https://example.com/shared_(resource))',
      ],
    ],
    [
      "Guides & Resources",
      ["- [A Guide](https://example.com/shared_(resource)) — a guide"],
    ],
  ]);

  const result = validateReadme(fixtureWithResources(resources));
  assert.ok(
    result.errors.some(
      (error) =>
        error.includes(
          "duplicate URL across Books / (root); Guides & Resources / (root)",
        ) && error.includes("shared_(resource)"),
    ),
  );
});

test("validateReadme reports malformed URLs with their README line", () => {
  const resources = new Map([
    ["Guides & Resources", ["- [Broken URL](https://[)"]],
  ]);

  const result = validateReadme(fixtureWithResources(resources));
  assert.ok(
    result.errors.some((error) =>
      /^README\.md:\d+: invalid URL: https:\/\/\[$/.test(error),
    ),
  );
});

test("link checks use the verified scanner and upload its raw report", () => {
  for (const [file, mode] of [
    ["check-links", "weekly"],
    ["freshness-audit", "monthly"],
  ]) {
    const workflow = fs.readFileSync(
      new URL("../.github/workflows/" + file + ".yml", import.meta.url),
      "utf8",
    );
    assert.ok(workflow.includes("bash scripts/run-link-audit.sh " + mode));
    assert.ok(
      workflow.includes(
        "reportLinks({ github, context, core }, '" + mode + "')",
      ),
    );
    assert.match(workflow, /if-no-files-found: error/);
  }
});

test("third-party workflow actions are pinned to immutable commits", () => {
  const workflowDirectory = new URL("../.github/workflows/", import.meta.url);
  const workflows = fs
    .readdirSync(workflowDirectory)
    .filter((filename) => /\.ya?ml$/.test(filename));

  for (const filename of workflows) {
    const workflow = fs.readFileSync(
      new URL(filename, workflowDirectory),
      "utf8",
    );
    for (const match of workflow.matchAll(/^\s*uses:\s*([^\s#]+)/gm)) {
      assert.match(
        match[1],
        /^[^@\s]+@[0-9a-f]{40}$/,
        `${filename}: ${match[1]} must be pinned to a full commit SHA`,
      );
    }
  }
});

test("validation runs on every PR, including contributing.md and report-only changes", () => {
  const workflow = fs.readFileSync(
    new URL("../.github/workflows/validate-readme.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /^  pull_request:$/m);
  assert.match(workflow, /^  merge_group:$/m);
  assert.doesNotMatch(workflow, /^\s+paths(?:-ignore)?:/m);
  assert.match(workflow, /ACTIONLINT_LINUX_AMD64_SHA256: "[a-f0-9]{64}"/);
  assert.match(workflow, /actionlint -no-color/);
});

test("automation workflows serialize overlapping runs", () => {
  const workflowDirectory = new URL("../.github/workflows/", import.meta.url);
  const workflows = fs
    .readdirSync(workflowDirectory)
    .filter((filename) => /\.ya?ml$/.test(filename));

  for (const filename of workflows) {
    const workflow = fs.readFileSync(
      new URL(filename, workflowDirectory),
      "utf8",
    );
    assert.match(workflow, /^concurrency:\n  group: /m, filename);
    assert.match(workflow, /^  cancel-in-progress: (?:true|false)$/m, filename);
  }
});
