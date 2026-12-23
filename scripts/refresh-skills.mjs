#!/usr/bin/env node
/**
 * refresh-skills.mjs
 *
 * Fetches the latest agent skills from the SkillsMP API and updates
 * the "## Agent Skills" section in README.md.
 *
 * Usage:
 *   node scripts/refresh-skills.mjs --public-search
 *   SKILLSMP_API_KEY=sk_live_... node scripts/refresh-skills.mjs
 *   node scripts/refresh-skills.mjs --normalize-existing
 *
 * Public searches are paced below 10 attempts per minute, including retries.
 * Select one access mode before the run. Never switch modes on a rate limit.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { validateReadme, resourceSections } from "./validate-readme.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const README_PATH = path.join(__dirname, "..", "README.md");
const REPORT_PATH = path.join(__dirname, "skills-refresh-report.json");

const publicSearch = process.argv.includes("--public-search");
const API_KEY = publicSearch ? undefined : process.env.SKILLSMP_API_KEY;

const API_BASE = "https://skillsmp.com/api/v1/skills/search";
const RATE_LIMIT_DELAY = publicSearch ? 7000 : 2000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_FETCH_ATTEMPTS = 4;
const MAX_RETRY_DELAY_MS = 75_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function normalizeLineEndings(value) {
  return value.replace(/\r\n?/g, "\n");
}

function lineEndingFor(value) {
  return value.includes("\r\n") ? "\r\n" : "\n";
}

// Category definitions: id → { title, queries }
export const CATEGORIES = {
  "developer-advocacy-relations": {
    title: "Developer Advocacy & Relations",
    queries: [
      "developer advocacy",
      "developer relations",
      "developer experience",
    ],
  },
  "technical-writing-documentation": {
    title: "Technical Writing & Documentation",
    queries: ["technical writing", "api documentation"],
  },
  "content-creation-marketing": {
    title: "Content Creation & Marketing",
    queries: ["blog writing"],
  },
  "speaking-presentations": {
    title: "Speaking & Presentations",
    queries: ["presentation", "public speaking"],
  },
  "community-building": {
    title: "Community Building",
    queries: ["community management"],
  },
  "code-review-developer-tools": {
    title: "Code Review & Developer Tools",
    queries: ["code review"],
  },
  "ai-llm-tools": {
    title: "AI & LLM Tools",
    queries: ["prompt engineering"],
  },
  "api-design-developer-experience": {
    title: "API Design & Developer Experience",
    queries: ["api design"],
  },
};

// SkillsMP search is intentionally broad and can return items that merely
// contain a query term in unrelated source text. Keep the published list on
// an explicit review boundary: new name/author identities are reported as
// candidates, but are not added to README until a maintainer approves them.
export const CURATED_SKILL_NAMES = {
  "developer-advocacy-relations": [
    "agent-experience",
    "customer-insight-research",
    "developer-and-api-motion",
    "devex-review",
    "plan-devex-review",
    "product-roadmap-and-prioritization",
  ],
  "technical-writing-documentation": [
    "adev-writing-guide",
    "doc-coauthoring",
    "docs-editor",
    "documentation-lookup",
    "documentation-and-adrs",
    "dsh-doc-writing",
    "dsh-prose-standard",
    "living-docs-governance",
    "natural-writing",
    "release-note-generation",
    "simple-english",
    "simplified-english",
    "update-docs",
    "write-api-reference",
    "write-guide",
  ],
  "content-creation-marketing": [
    "article-writing",
    "blog-ingest",
    "blog-post",
    "brand-voice",
    "brand-writer",
    "brandkit",
    "content-dates",
    "content-engine",
    "content-writer-agent",
    "crosspost",
    "editorial-policy",
    "email-marketing",
    "faq",
    "internal-comms",
    "linkedin-strategy",
    "newsletter-generation",
    "reading-level",
    "release-announcement",
    "seo",
    "slug-keywords",
    "word-count",
  ],
  "speaking-presentations": [
    "events",
    "frontend-slides",
    "html-ppt-presenter-mode",
    "humanize-ppt",
    "pptx",
    "pptx-generator",
    "replit-deck",
    "scientific-slides",
    "slides",
    "slidev",
  ],
  "community-building": [
    "community-marketing",
    "discord",
    "issue-triage",
    "release-changelog-discord-message",
    "social-publisher",
    "social-publishing",
    "social-and-community-support",
  ],
  "code-review-developer-tools": [
    "autoreview",
    "code-review",
    "codebase-design",
    "codehealth-mcp",
    "coding-agent",
    "coding-standards",
    "fix-linting-types-on-pr",
    "git-guardrails-claude-code",
    "implement-spec",
    "intent-driven-development",
    "internal-links",
    "openclaw-debugging",
    "receiving-code-review",
    "requesting-code-review",
    "scope-creep-detector",
    "scaffold-exercises",
    "site-architecture",
    "test-driven-development",
    "ui-before-after",
    "writing-plans",
  ],
  "ai-llm-tools": [
    "agent-harness-construction",
    "ai-first-engineering",
    "ai-regression-testing",
    "cost-aware-llm-pipeline",
    "create-prompt",
    "dspy",
    "fal-ai-media",
    "foundation-models-on-device",
    "gemini",
    "llm-wiki",
    "mcp-server-patterns",
    "openclaw-persona-forge",
    "prompt-optimizer",
    "skill-comply",
    "video-editing",
  ],
  "api-design-developer-experience": [
    "api-and-interface-design",
    "api-connector-builder",
    "api-design",
    "backend-patterns",
  ],
};

const curatedCategoryByName = new Map(
  Object.entries(CURATED_SKILL_NAMES).flatMap(([categoryId, names]) =>
    names.map((name) => [name.normalize("NFKC").toLowerCase(), categoryId]),
  ),
);

const blockedSkillSourcePatterns = [/\/system_prompts_leaks(?:\/|$)/i];

export function curatedSkillCategory(skill) {
  if (
    blockedSkillSourcePatterns.some((pattern) =>
      pattern.test(skill.skillUrl || ""),
    )
  ) {
    return undefined;
  }
  return curatedCategoryByName.get(skill.name.normalize("NFKC").toLowerCase());
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(response, attempt) {
  const retryAfter = response?.headers?.get?.("retry-after");
  if (retryAfter) {
    const delay = /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : Date.parse(retryAfter) - Date.now();
    if (delay > MAX_RETRY_DELAY_MS) {
      // Stop this run instead of retrying earlier than the server permits.
      throw new Error(
        `SkillsMP Retry-After exceeds the retry budget (HTTP ${response.status}, ${Math.ceil(delay / 1000)} seconds). Keeping the existing review queue.`,
      );
    }
    if (Number.isFinite(delay)) return Math.max(0, delay);
  }
  return Math.min(RATE_LIMIT_DELAY * 2 ** attempt, MAX_RETRY_DELAY_MS);
}

async function readSkillPage(response) {
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let length = 0;
  // The decoded body can be larger than the announced (compressed) size.
  for await (const chunk of response.body ?? []) {
    length += chunk.byteLength;
    if (length > MAX_RESPONSE_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function fetchSkills(
  query,
  limit = 20,
  { fetchImpl = fetch, sleepImpl = sleep } = {},
) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
    throw new Error("Expected a SkillsMP result limit between 1 and 50");
  const url = `${API_BASE}?q=${encodeURIComponent(query)}&limit=${limit}`;

  for (let attempt = 0; attempt < MAX_FETCH_ATTEMPTS; attempt++) {
    let response, body;
    try {
      response = await fetchImpl(url, {
        redirect: "manual",
        headers: {
          ...(API_KEY ? { Authorization: `Bearer ${API_KEY}` } : {}),
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (
        response.ok ||
        response.status === 503 ||
        (response.status === 429 &&
          response.headers.get("content-type")?.includes("application/json"))
      )
        body = await readSkillPage(response);
      else await response.body?.cancel();
    } catch (error) {
      if (attempt === MAX_FETCH_ATTEMPTS - 1) {
        throw new Error(
          `SkillsMP request failed for "${query}" after ${MAX_FETCH_ATTEMPTS} attempts`,
          { cause: error },
        );
      }
      await sleepImpl(retryDelayMs(undefined, attempt));
      continue;
    }

    if (response.ok) {
      if (body === null) throw new Error("SkillsMP response is too large");
      let data;
      try {
        data = JSON.parse(body);
      } catch {
        throw new Error(`SkillsMP returned invalid JSON for "${query}"`);
      }
      const skills = Array.isArray(data)
        ? data
        : (data?.data?.skills ?? data?.skills);
      if (data?.success === false || !Array.isArray(skills))
        throw new Error(
          `SkillsMP returned an unexpected response for "${query}"`,
        );
      if (skills.length > limit)
        throw new Error(`SkillsMP exceeded the result limit for "${query}"`);
      return skills;
    }
    // A 503 may represent a billable search. Do not repeat an uncertain charge.
    if (body) {
      let code;
      try {
        code = JSON.parse(body)?.error?.code;
      } catch {
        // Intermediaries may return HTML for transient errors.
      }
      if (code === "SEARCH_COMPLETION_UNCERTAIN")
        throw new Error(
          "SkillsMP reported uncertain completion. Check usage before retrying.",
        );
      if (code === "DAILY_QUOTA_EXCEEDED" || code === "MONTHLY_QUOTA_EXCEEDED")
        throw new Error(
          `SkillsMP ${code}. Wait for the allowance to reset. The review queue is unchanged.`,
        );
    }
    const retryable =
      [408, 425, 429].includes(response.status) || response.status >= 500;
    if (!retryable || attempt === MAX_FETCH_ATTEMPTS - 1) {
      throw new Error(`SkillsMP returned ${response.status} for "${query}"`);
    }
    const delay = retryDelayMs(response, attempt);
    await sleepImpl(publicSearch ? Math.max(delay, RATE_LIMIT_DELAY) : delay);
  }
}

export function extractSkillData(raw) {
  if (!raw || typeof raw !== "object") return null;
  const skill = {
    name: raw.name || raw.skill_name || "",
    author: raw.author || raw.owner || raw.repo_owner || "",
    skillUrl: raw.skillUrl || raw.skill_url || raw.url || "",
    githubUrl: raw.githubUrl || raw.github_url || raw.repo_url || "",
  };
  if (
    !Object.values(skill).every(
      (value) =>
        typeof value === "string" &&
        value === value.trim() &&
        value.length < 2048 &&
        !/[\u0000-\u001f\u007f]/.test(value),
    )
  )
    return null;
  if (!skill.author.trim() || !skill.name.trim()) return null;
  try {
    const marketplace = new URL(skill.skillUrl);
    const source = new URL(skill.githubUrl);
    const [, owner, repository] = source.pathname.split("/");
    if (
      marketplace.origin !== "https://skillsmp.com" ||
      marketplace.pathname === "/" ||
      marketplace.href !== skill.skillUrl ||
      source.origin !== "https://github.com" ||
      source.href !== skill.githubUrl ||
      !repository ||
      owner.toLowerCase() !== skill.author.toLowerCase() ||
      blockedSkillSourcePatterns.some(
        (pattern) =>
          pattern.test(source.pathname) || pattern.test(marketplace.pathname),
      ) ||
      [marketplace, source].some(
        (url) => url.username || url.password || url.search || url.hash,
      )
    )
      return null;
  } catch {
    return null;
  }
  return skill;
}

export async function fetchCategorySkills(
  config,
  { fetchImpl, sleepImpl = sleep } = {},
) {
  const allSkills = new Map(); // dedup by skillUrl

  for (const query of config.queries) {
    console.log(`  Searching: "${query}"...`);
    const results = await fetchSkills(query, 20, { fetchImpl, sleepImpl });
    const candidates = results.map(extractSkillData).filter(Boolean);
    if (results.length && !candidates.length) {
      throw new Error(`SkillsMP returned no usable entries for "${query}"`);
    }
    for (const skill of candidates) {
      if (!allSkills.has(skill.skillUrl)) {
        allSkills.set(skill.skillUrl, skill);
      }
    }
    await sleepImpl(RATE_LIMIT_DELAY);
  }

  return Array.from(allSkills.values());
}

function canonicalSkillUrl(value) {
  return value.trim().replace(/\/$/, "");
}

function sameSkillMetadata(left, right) {
  // A marketplace mirror may move or acquire language variants. For entries
  // linking directly to source, the repository path is the reviewed target.
  if (left.githubUrl && left.skillUrl === left.githubUrl) {
    return (
      canonicalSkillUrl(left.githubUrl) ===
      canonicalSkillUrl(right.githubUrl || "")
    );
  }
  return (
    canonicalSkillUrl(left.skillUrl) === canonicalSkillUrl(right.skillUrl) &&
    canonicalSkillUrl(left.githubUrl || "") ===
      canonicalSkillUrl(right.githubUrl || "")
  );
}

function skillIdentity(skill) {
  if (!skill.name || !skill.author) return "";
  return `${skill.name}\0${skill.author}`.normalize("NFKC").toLowerCase();
}

function skillVariantRank(skill) {
  const url = skill.skillUrl.toLowerCase();
  if (/\/skills-[^/]+$/.test(url)) return 0;
  if (/\/agents-skills-[^/]+$/.test(url)) return 1;
  if (/\/(?:cursor|kiro)-skills-[^/]+$/.test(url)) return 2;
  if (/\/docs-[^/]+-skills-[^/]+$/.test(url)) return 3;
  return 1;
}

function preferredVariants(skills) {
  return [...skills].sort(
    (a, b) =>
      skillVariantRank(a) - skillVariantRank(b) ||
      a.skillUrl.localeCompare(b.skillUrl),
  );
}

// Parse existing skills by category so manual additions survive a refresh.
export function parseExistingSkills(readme) {
  const normalizedReadme = normalizeLineEndings(readme);
  const existing = new Map(
    Object.keys(CATEGORIES).map((categoryId) => [categoryId, []]),
  );
  const sectionStart = normalizedReadme.indexOf("## Agent Skills");
  if (sectionStart === -1) return existing;

  const sectionEnd = normalizedReadme.indexOf("\n## ", sectionStart + 1);
  const section =
    sectionEnd === -1
      ? normalizedReadme.slice(sectionStart)
      : normalizedReadme.slice(sectionStart, sectionEnd);
  const lines = section.split("\n");
  const categoryByTitle = new Map(
    Object.entries(CATEGORIES).map(([categoryId, config]) => [
      config.title,
      categoryId,
    ]),
  );
  let currentCategory;

  for (let i = 0; i < lines.length; i++) {
    const headingMatch = lines[i].match(/^### (.+)$/);
    if (headingMatch) {
      currentCategory = categoryByTitle.get(headingMatch[1]);
      continue;
    }

    if (!currentCategory) continue;
    const skillMatch = lines[i].match(/^- \[([^\]]+)\]\(([^)]+)\)/);
    if (!skillMatch) continue;

    const authorMatch = lines[i].match(/\s+(?:—|-)\s+[Bb]y\s+(.+?)[.]?$/);
    const githubMatch = lines[i + 1]?.match(/^\t- \[GitHub\]\(([^)]+)\)$/);
    existing.get(currentCategory).push({
      name: skillMatch[1],
      author: authorMatch?.[1] || "",
      skillUrl: skillMatch[2],
      githubUrl:
        githubMatch?.[1] ||
        (skillMatch[2].startsWith("https://github.com/") ? skillMatch[2] : ""),
    });
  }

  return existing;
}

export function mergeCategoryData(existingByCategory, fetchedByCategory) {
  const sourceCandidates = Object.keys(CATEGORIES).flatMap(
    (sourceCategoryId, categoryIndex) => [
      ...preferredVariants(existingByCategory.get(sourceCategoryId) || []).map(
        (skill) => ({
          skill,
          categoryIndex,
          fetched: false,
          sourceCategoryId,
        }),
      ),
      ...preferredVariants(fetchedByCategory.get(sourceCategoryId) || []).map(
        (skill) => ({
          skill,
          categoryIndex,
          fetched: true,
          sourceCategoryId,
        }),
      ),
    ],
  );
  const existingCandidates = sourceCandidates
    .filter((candidate) => !candidate.fetched)
    .map((candidate) => ({
      ...candidate,
      categoryId: curatedSkillCategory(candidate.skill),
    }))
    .filter((candidate) => candidate.categoryId);
  const existingUrls = new Set(
    existingCandidates.map(({ skill }) => canonicalSkillUrl(skill.skillUrl)),
  );
  const preferredUrlByIdentity = new Map();
  for (const candidate of existingCandidates.sort(
    (a, b) =>
      skillVariantRank(a.skill) - skillVariantRank(b.skill) ||
      a.categoryIndex - b.categoryIndex ||
      a.skill.skillUrl.localeCompare(b.skill.skillUrl),
  )) {
    const identity = skillIdentity(candidate.skill);
    if (identity && !preferredUrlByIdentity.has(identity)) {
      preferredUrlByIdentity.set(
        identity,
        canonicalSkillUrl(candidate.skill.skillUrl),
      );
    }
  }
  const seenUrls = new Set();
  const seenIdentities = new Set();
  const selectedByUrl = new Map();
  const selectedByIdentity = new Map();
  const categoryData = new Map(
    Object.keys(CATEGORIES).map((categoryId) => [categoryId, []]),
  );

  for (const { skill, categoryId } of existingCandidates.sort(
    (a, b) =>
      a.categoryIndex - b.categoryIndex ||
      skillVariantRank(a.skill) - skillVariantRank(b.skill) ||
      a.skill.skillUrl.localeCompare(b.skill.skillUrl),
  )) {
    if (!skill.name || !skill.skillUrl) continue;
    const key = canonicalSkillUrl(skill.skillUrl);
    if (selectedByUrl.has(key)) {
      const current = selectedByUrl.get(key);
      current.githubUrl ||= skill.githubUrl;
      continue;
    }
    const identity = skillIdentity(skill);
    if (identity && preferredUrlByIdentity.get(identity) !== key) continue;
    if (seenUrls.has(key) || (identity && seenIdentities.has(identity)))
      continue;

    const selected = { ...skill };
    categoryData.get(categoryId).push(selected);
    selectedByUrl.set(key, selected);
    seenUrls.add(key);
    if (identity) {
      seenIdentities.add(identity);
      selectedByIdentity.set(identity, selected);
    }
  }

  for (const skills of categoryData.values()) {
    skills.sort(
      (a, b) =>
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
        a.skillUrl.localeCompare(b.skillUrl),
    );
  }

  const reviewCandidatesByUrl = new Map();
  const candidateIdentities = new Set();
  const fetchedCandidates = sourceCandidates
    .filter((item) => item.fetched)
    .sort(
      (a, b) =>
        skillVariantRank(a.skill) - skillVariantRank(b.skill) ||
        a.skill.skillUrl.localeCompare(b.skill.skillUrl, "en") ||
        a.categoryIndex - b.categoryIndex,
    );
  for (const { skill, sourceCategoryId } of fetchedCandidates) {
    const identity = skillIdentity(skill);
    if (identity && candidateIdentities.has(identity)) continue;
    const reviewedSkill = selectedByIdentity.get(skillIdentity(skill));
    if (reviewedSkill && sameSkillMetadata(reviewedSkill, skill)) continue;

    const key = canonicalSkillUrl(skill.skillUrl);
    const metadataChanged = Boolean(reviewedSkill);
    if (
      (!metadataChanged && existingUrls.has(key)) ||
      reviewCandidatesByUrl.has(key)
    )
      continue;
    if (identity) candidateIdentities.add(identity);
    reviewCandidatesByUrl.set(key, {
      ...skill,
      reviewReason: metadataChanged ? "metadata-change" : "new-skill",
      suggestedCategory: CATEGORIES[sourceCategoryId].title,
    });
  }

  return {
    categoryData,
    filteredExistingSkills:
      Array.from(existingByCategory.values()).flat().length -
      existingCandidates.length,
    reviewCandidates: Array.from(reviewCandidatesByUrl.values()),
  };
}

export function generateSkillsSection(categoryData) {
  const lines = [];
  lines.push("## Agent Skills");
  lines.push("");
  lines.push(
    "Curated AI agent skills in the `SKILL.md` format that support DevRel workflows. Automated [SkillsMP](https://skillsmp.com) searches surface candidates, but entries are published only after an explicit relevance and source review. Review third-party instructions before use; installation and compatibility vary by agent client.",
  );
  lines.push("");

  for (const [catId, config] of Object.entries(CATEGORIES)) {
    const skills = categoryData.get(catId) || [];
    lines.push(`### ${config.title}`);
    lines.push("");

    for (const skill of skills) {
      const authorPart = skill.author ? ` - By ${skill.author}.` : "";
      lines.push(`- [${skill.name}](${skill.skillUrl})${authorPart}`);
      if (skill.githubUrl && skill.githubUrl !== skill.skillUrl) {
        lines.push(`\t- [GitHub](${skill.githubUrl})`);
      }
      lines.push("");
    }
  }

  return lines.join("\n");
}

export function updateReadme(readme, newSection) {
  const lineEnding = lineEndingFor(readme);
  const normalizedReadme = normalizeLineEndings(readme);
  const normalizedSection = normalizeLineEndings(newSection);
  const sectionStart = normalizedReadme.indexOf("## Agent Skills");
  let updated;

  if (sectionStart === -1) {
    // Insert before ## Related
    const relatedPos = normalizedReadme.indexOf("\n## Related");
    if (relatedPos === -1) {
      updated = normalizedReadme + "\n" + normalizedSection;
    } else {
      updated =
        normalizedReadme.slice(0, relatedPos) +
        "\n" +
        normalizedSection +
        "\n" +
        normalizedReadme.slice(relatedPos);
    }
  } else {
    // Replace existing section.
    const sectionEnd = normalizedReadme.indexOf("\n## ", sectionStart + 1);
    updated =
      sectionEnd === -1
        ? normalizedReadme.slice(0, sectionStart) + normalizedSection
        : normalizedReadme.slice(0, sectionStart) +
          normalizedSection +
          normalizedReadme.slice(sectionEnd);
  }

  return lineEnding === "\r\n" ? updated.replace(/\n/g, "\r\n") : updated;
}

export const RESOURCE_SECTIONS = resourceSections;

export function countResourcesBySection(readme) {
  const counts = new Map(RESOURCE_SECTIONS.map((section) => [section, 0]));
  let currentSection;

  for (const line of normalizeLineEndings(readme).split("\n")) {
    const headingMatch = line.match(/^## (.+)$/);
    if (headingMatch) {
      currentSection = counts.has(headingMatch[1])
        ? headingMatch[1]
        : undefined;
      continue;
    }
    if (currentSection && /^-\s+/.test(line)) {
      counts.set(currentSection, counts.get(currentSection) + 1);
    }
  }

  return counts;
}

export function createRefreshReport({
  mode,
  totalSkills,
  skillsRemovedDuringNormalization,
  filteredExistingSkills,
  reviewCandidates,
  categoriesProcessed,
}) {
  return {
    mode,
    totalSkills,
    skillsRemovedDuringNormalization,
    filteredExistingSkills,
    reviewCandidates,
    categoriesProcessed,
  };
}

export function updateResourceCounts(readme) {
  const counts = countResourcesBySection(readme);
  const total = Array.from(counts.values()).reduce(
    (sum, count) => sum + count,
    0,
  );
  return readme.replace(
    /curated list of \*\*\d+\*\* resources/,
    `curated list of **${total}** resources`,
  );
}

export function assertSafeRefresh(readme, existing, selected) {
  const listed = countResourcesBySection(readme).get("Agent Skills");
  const parsed = [...existing.values()].flat().length;
  if (!listed || parsed !== listed || selected !== parsed) {
    throw new Error(
      "Refusing to remove approved skills: " +
        listed +
        " listed, " +
        parsed +
        " parsed, " +
        selected +
        " retained. Review entries and categories manually.",
    );
  }
  for (const [id, meta] of Object.entries(CATEGORIES)) {
    if (!existing.get(id)?.length)
      throw new Error("Missing skills in " + meta.title);
  }
}

async function main() {
  const normalizeExistingOnly = process.argv.includes("--normalize-existing");
  if (!normalizeExistingOnly && !publicSearch && !API_KEY) {
    throw new Error("Specify --public-search or set SKILLSMP_API_KEY");
  }

  console.log("=== Agent Skills Refresh ===");
  console.log(`Time: ${new Date().toISOString()}`);
  console.log();

  let readme = fs.readFileSync(README_PATH, "utf8");
  const existingByCategory = parseExistingSkills(readme);
  const existingSkillCount = Array.from(existingByCategory.values()).reduce(
    (sum, skills) => sum + skills.length,
    0,
  );
  console.log(`Existing skills in README: ${existingSkillCount}`);

  const fetchedByCategory = new Map();

  if (!normalizeExistingOnly) {
    for (const [categoryId, config] of Object.entries(CATEGORIES)) {
      console.log(`\nCategory: ${config.title}`);
      const fetched = await fetchCategorySkills(config);
      console.log(`  Fetched ${fetched.length} skills from API`);
      if (fetched.length === 0) {
        throw new Error(
          `SkillsMP returned no usable skills for ${config.title}; refusing to rewrite README.md`,
        );
      }
      fetchedByCategory.set(categoryId, fetched);
    }
  }

  const { categoryData, filteredExistingSkills, reviewCandidates } =
    mergeCategoryData(existingByCategory, fetchedByCategory);

  const totalSkills = Array.from(categoryData.values()).flat().length;
  assertSafeRefresh(readme, existingByCategory, totalSkills);
  console.log("\n--- Regenerating Agent Skills section ---");
  const newSection = generateSkillsSection(categoryData);
  readme = updateReadme(readme, newSection);
  readme = updateResourceCounts(readme);

  const validation = validateReadme(readme);
  if (validation.errors.length)
    throw new Error(validation.errors.slice(0, 5).join("\n"));
  if (readme !== fs.readFileSync(README_PATH, "utf8")) {
    fs.writeFileSync(README_PATH, readme);
    console.log("README.md updated");
  }

  if (normalizeExistingOnly) {
    console.log(
      `Retained all ${totalSkills} approved skills. Discovery report left untouched.`,
    );
    return;
  }

  const report = createRefreshReport({
    mode: "api-refresh",
    totalSkills,
    skillsRemovedDuringNormalization: existingSkillCount - totalSkills,
    filteredExistingSkills,
    reviewCandidates,
    categoriesProcessed: Object.keys(CATEGORIES).length,
  });
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n");

  console.log(
    `\nDone! Total approved skills: ${totalSkills}, ` +
      `Candidates requiring review: ${reviewCandidates.length}`,
  );
  console.log(`Report saved to ${REPORT_PATH}`);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err) => {
    console.error("Fatal error:", err.message);
    process.exit(1);
  });
}
