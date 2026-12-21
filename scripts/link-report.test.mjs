import test from "node:test";
import assert from "node:assert/strict";
import { expectedLinks, summarize, publish } from "./link-report.mjs";

const ok = {
  total: 4,
  unique: 4,
  unknown: 0,
  unsupported: 0,
  successful: 4,
  errors: 0,
  timeouts: 0,
  redirects: 1,
  excludes: 0,
  error_map: {},
  timeout_map: {},
  excluded_map: {},
};
const finding = (code) => ({
  url: "https://example.org/" + code,
  status: { code, text: code ? "HTTP error" : "Timeout" },
});
const results = {
  ...ok,
  successful: 1,
  errors: 2,
  timeouts: 1,
  error_map: { "README.md": [finding(404), finding(429)] },
  timeout_map: { "README.md": [finding(undefined)] },
};

function harness(existing = []) {
  const calls = [];
  const capture = (method) => async (args) => calls.push([method, args]);
  const issues = {
    create: capture("create"),
    update: capture("update"),
    getLabel: async () => {
      throw Object.assign(new Error("missing"), { status: 404 });
    },
    createLabel: capture("label"),
  };
  return {
    calls,
    api: {
      github: { rest: { issues }, paginate: async () => existing },
      context: {
        repo: { owner: "user", repo: "list" },
        serverUrl: "https://github.com",
        runId: 42,
      },
      core: { summary: { addRaw: () => ({ write: async () => {} }) } },
    },
  };
}

test("a missing or truncated result cannot close an existing report", () => {
  assert.throws(() => summarize(ok, 3000), /Incomplete/);
  assert.throws(() => summarize({ ...ok, successful: 0 }, 4), /Incomplete/);
  assert.throws(
    () => summarize({ ...results, error_map: {} }, 4),
    /Missing link/,
  );
});

test("coverage includes README navigation, metadata and embedded links", () => {
  const readme = [
    "- [Books](#books)",
    "\t- [Link](https://example.org/books_(one))",
    '<img src="media/logo.svg">',
    '<a href="contributing.md">Contribute</a>',
    "- [Guide](https://example.org/guide)",
  ].join("\r\n");
  assert.equal(expectedLinks(readme), 5);
  assert.throws(() => summarize(ok, 2, expectedLinks(readme)), /Incomplete/);
  for (const partial of [
    { unique: 5 },
    { unique: 1 },
    { unknown: 1 },
    { unsupported: 1 },
    { redirects: 8 },
    { total: 3.5 },
  ])
    assert.throws(() => summarize({ ...ok, ...partial }, 2), /Incomplete/);
});

test("the counts in each result map must agree independently", () => {
  for (const invalid of [
    { errors: 1, timeouts: 2 },
    { timeout_map: [] },
    { excluded_map: null },
    { error_map: { "other.md": [finding(404), finding(500)] } },
    { error_map: { "README.md": finding(404) } },
  ])
    assert.throws(
      () => summarize({ ...results, ...invalid }, 4),
      /link report/,
    );

  for (const entry of [
    null,
    { url: "", status: { code: 404 } },
    { url: "https://example.org/" },
    { url: "https://example.org/", status: {} },
    finding(200),
    finding("404"),
    finding(1000),
  ]) {
    assert.throws(
      () =>
        summarize(
          {
            ...results,
            error_map: { "README.md": [entry, finding(429)] },
          },
          4,
        ),
      /Invalid link report detail/,
    );
  }
});

test("allows excluded header links and code-less network errors in Lychee output", () => {
  const scan = {
    ...results,
    total: 5,
    unique: 4,
    cached: 1,
    excludes: 1,
    excluded_map: {
      "README.md": [
        { url: "https://example.net/", status: { text: "Excluded" } },
      ],
    },
    error_map: {
      "README.md": [
        finding(410),
        {
          url: "https://example.org/network",
          status: { text: "Network error" },
        },
      ],
    },
  };
  const summary = summarize(scan, 3, 5);
  assert.equal(summary.missing.length, 1);
  assert.equal(summary.retry.length, 2);
});

test("slug changes, blocks, and timeouts are distinct from missing pages", () => {
  const review = summarize(results, 4);
  assert.equal(review.missing[0].status.code, 404);
  assert.equal(review.blocked[0].status.code, 429);
  assert.equal(review.retry.length, 1);
  assert.match(review.counts, /1 redirected/);
});

test("only the monthly report needs manual review of access blocks alone", async () => {
  const review = summarize(
    {
      ...ok,
      successful: 3,
      errors: 1,
      error_map: { "README.md": [finding(403)] },
    },
    4,
  );
  const { api, calls } = harness();
  await publish(api, "weekly", review);
  assert.equal(calls.length, 0);
  await publish(api, "monthly", review);
  assert.deepEqual(
    calls.map((call) => call[0]),
    ["label", "create"],
  );
  assert.match(calls[1][1].body, /Restricted or rate-limited/);
});

test("refresh only edits the matching bot issue and closes it on recovery", async () => {
  const original = harness();
  await publish(original.api, "weekly", summarize(results, 4));
  const issue = {
    ...original.calls[1][1],
    user: { login: "github-actions[bot]" },
    number: 12,
  };
  const { api, calls } = harness([
    { ...issue, user: { login: "contributor" }, number: 1 },
    { ...issue, pull_request: {}, number: 2 },
    { ...issue, body: "manual issue", number: 3 },
    issue,
  ]);
  api.context.runId++;
  await publish(api, "weekly", summarize({ ...results, redirects: 0 }, 4));
  assert.equal(calls.length, 0);
  const changed = {
    ...results,
    error_map: { "README.md": [finding(410), finding(429)] },
  };
  await publish(api, "weekly", summarize(changed, 4));
  assert.match(calls[0][1].body, /410/);
  assert.match(calls[0][1].body, /actions\/workflows\/check-links\.yml/);
  await publish(api, "weekly", summarize(ok, 4));
  assert.deepEqual(
    calls.map(([op, args]) => [op, args.issue_number]),
    [
      ["update", 12],
      ["update", 12],
    ],
  );
  assert.equal(calls[1][1].state, "closed");
});
