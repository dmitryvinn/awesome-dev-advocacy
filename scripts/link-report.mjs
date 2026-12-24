import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  extractMarkdownDestinations,
  validateReadme,
} from "./validate-readme.mjs";

const reports = {
  weekly: {
    workflow: "check-links.yml",
    label: "broken-links",
    marker: "<!-- awesome-dev-advocacy:broken-links-report -->",
    title: "Broken links detected in README.md",
    color: "b60205",
  },
  monthly: {
    workflow: "freshness-audit.yml",
    label: "freshness-audit",
    marker: "<!-- awesome-dev-advocacy:freshness-report -->",
    title: "Resource freshness audit found unreachable links",
    color: "d876e3",
  },
};

// Lychee counts navigation, badges and HTML links as well as catalog entries.
// A headline-only minimum can let a truncated scan look complete.
export function expectedLinks(readme) {
  return readme.split(/\r?\n/).reduce((count, line) => {
    const html = line.match(/<(?:a|img)\b[^>]*\s(?:href|src)=["'][^"']+["']/gi);
    return (
      count + extractMarkdownDestinations(line).length + (html?.length ?? 0)
    );
  }, 0);
}

function findings(map, count) {
  if (!map || typeof map !== "object" || Array.isArray(map))
    throw new Error("Missing link report details");
  const rows = [];
  for (const [file, entries] of Object.entries(map)) {
    if (!/(^|\/)README\.md$/.test(file) || !Array.isArray(entries))
      throw new Error("Invalid link report source");
    for (const row of entries) {
      const code = row?.status?.code;
      if (
        typeof row?.url !== "string" ||
        !row.url.trim() ||
        !row.status ||
        typeof row.status !== "object" ||
        Array.isArray(row.status) ||
        (code == null
          ? typeof row.status.text !== "string" || !row.status.text.trim()
          : !Number.isInteger(code) ||
            code < 100 ||
            code > 599 ||
            (code >= 200 && code < 300))
      )
        throw new Error("Invalid link report detail");
      rows.push(row);
    }
  }
  if (rows.length !== count) throw new Error("Missing link report details");
  return rows;
}

export function summarize(report, minimum, expected = minimum) {
  const {
    total,
    unique,
    successful,
    errors,
    timeouts,
    redirects,
    excludes,
    unknown,
    unsupported,
  } = report ?? {};
  if (
    ![
      total,
      unique,
      successful,
      errors,
      timeouts,
      redirects,
      excludes,
      minimum,
      expected,
    ].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !successful ||
    unknown !== 0 ||
    unsupported !== 0 ||
    unique > total ||
    unique < minimum ||
    redirects > total ||
    total < expected ||
    total - excludes < minimum ||
    successful + errors + timeouts + excludes !== total
  ) {
    throw new Error(
      "Incomplete link scan. Check the runner and report before updating issues.",
    );
  }
  const entries = [
    ...findings(report.error_map, errors),
    ...findings(report.timeout_map, timeouts),
  ];
  findings(report.excluded_map, excludes);
  const missing = [],
    blocked = [],
    retry = [];
  for (const row of entries) {
    const code = row.status.code;
    if (code === 404 || code === 410) missing.push(row);
    else if ([401, 402, 403, 406, 429].includes(code)) blocked.push(row);
    else retry.push(row);
  }
  const counts = [
    total + " links scanned",
    successful + " successful (" + redirects + " redirected)",
    missing.length + " missing",
    blocked.length + " restricted or rate-limited",
    retry.length + " other errors or timeouts",
    excludes + " excluded",
  ].join(" · ");
  return { counts, missing, retry, blocked };
}

function lines(label, rows) {
  if (!rows.length) return "";
  const values = rows
    .slice()
    .sort((a, b) => a.url.localeCompare(b.url))
    .map((row) => {
      const url = row.url.replace(/[\x00-\x20`<>@]/g, encodeURIComponent);
      return "    " + (row.status.code ?? "Check") + "  " + url;
    });
  return `\n\n### ${label} (${rows.length})\n\n` + values.join("\n");
}

export async function publish({ github, context, core }, mode, summary) {
  const { label, marker, title, color, workflow } = reports[mode];
  const { counts, missing, retry, blocked } = summary;
  const { owner, repo } = context.repo;
  const issues = github.rest.issues;
  const scans = `${context.serverUrl}/${owner}/${repo}/actions/workflows/${workflow}`;
  const details =
    lines("Reported missing (404 or 410)", missing) +
    lines("Recheck before changing content", retry) +
    (mode === "monthly" ? lines("Restricted or rate-limited", blocked) : "");
  await core.summary.addRaw((counts + details).slice(0, 60000)).write();
  const existing = await github.paginate(issues.listForRepo, {
    owner,
    repo,
    state: "open",
    labels: label,
    per_page: 100,
  });
  const issue = existing.find(
    (row) =>
      !row.pull_request &&
      row.user?.login === "github-actions[bot]" &&
      row.title === title &&
      row.body?.startsWith(marker),
  );
  if (
    !missing.length &&
    !retry.length &&
    !(mode === "monthly" && blocked.length)
  ) {
    if (issue)
      await issues.update({
        owner,
        repo,
        issue_number: issue.number,
        state: "closed",
      });
    return;
  }
  // Keep per-run totals in the Actions summary. Changing redirects or a new
  // run ID should not notify subscribers when their review list is identical.
  const body =
    marker +
    details.slice(0, 55000) +
    "\n\nReview these results manually. Access restrictions do not establish that a link is dead." +
    "\n\n[Latest scans and JSON artifacts](" +
    scans +
    ")";
  if (issue) {
    if (issue.body === body) return;
    await issues.update({ owner, repo, issue_number: issue.number, body });
    return;
  }
  try {
    await issues.getLabel({ owner, repo, name: label });
  } catch (error) {
    if (error.status !== 404) throw error;
    await issues.createLabel({ owner, repo, name: label, color });
  }
  await issues.create({ owner, repo, title, body, labels: [label] });
}

export async function reportLinks(api, mode) {
  const readme = readFileSync("README.md", "utf8");
  const { actualTotal, errors } = validateReadme(readme);
  if (!actualTotal || errors.length)
    throw new Error("Validate README before interpreting the link report");
  const scan = JSON.parse(
    readFileSync(join(process.env.RUNNER_TEMP, "links.json"), "utf8"),
  );
  await publish(api, mode, summarize(scan, actualTotal, expectedLinks(readme)));
}
