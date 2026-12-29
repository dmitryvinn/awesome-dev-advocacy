#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const readmePath = path.join(scriptDirectory, "..", "README.md");

export const resourceSections = [
  "Books",
  "Conferences",
  "Blogs",
  "Videos",
  "Newsletters",
  "Podcasts",
  "Community Reports",
  "Communities",
  "Tools & Services",
  "Courses & Training",
  "Guides & Resources",
  "Agent Skills",
];

const trackingParameterPattern =
  /^(?:utm_.+|ref|source|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|rcm)$/i;

export function extractMarkdownDestinations(line) {
  const destinations = [];

  for (let index = 0; index < line.length - 1; index++) {
    if (line[index] !== "]" || line[index + 1] !== "(") continue;

    const start = index + 2;
    let depth = 1;
    let escaped = false;
    let end = start;

    for (; end < line.length; end++) {
      const character = line[end];
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === "(") {
        depth++;
      } else if (character === ")") {
        depth--;
        if (depth === 0) break;
      }
    }

    if (depth === 0) {
      let destination = line.slice(start, end).trim();
      if (destination.startsWith("<") && destination.endsWith(">")) {
        destination = destination.slice(1, -1);
      }
      destinations.push(destination);
      index = end;
    }
  }

  return destinations;
}

export function canonicalUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    url.hostname = url.hostname.replace(/^www\./, "").toLowerCase();
    if (url.protocol === "http:") url.protocol = "https:";
    for (const key of [...url.searchParams.keys()]) {
      if (trackingParameterPattern.test(key)) {
        url.searchParams.delete(key);
      }
    }
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/$/, "") || "/";
    return url.toString();
  } catch {
    return rawUrl;
  }
}

function normalizedTitle(title) {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function sortableTitle(title) {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^[^a-z0-9]+/, "")
    .trim();
}

function compareResourceTitles(left, right) {
  return sortableTitle(left).localeCompare(sortableTitle(right), "en", {
    sensitivity: "base",
  });
}

function addOccurrence(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

export function validateReadme(readme) {
  const lines = readme.split(/\r?\n/);
  const counts = new Map(resourceSections.map((section) => [section, 0]));
  const tocSections = new Set();
  const sectionHeadings = new Map();
  const resourceUrls = new Map();
  const fragmentlessResourceUrls = new Map();
  const duplicateTitles = new Map();
  const previousResourceByScope = new Map();
  // Only a parent resource can authorize metadata at a particular line.
  const metadataLines = new Set();
  const errors = [];
  const warnings = [];

  let currentSection;
  let currentSubsection = "";

  function recordResourceUrl(destination, scope, lineNumber) {
    if (!/^https?:\/\//.test(destination)) {
      errors.push(
        `README.md:${lineNumber}: resource is missing an HTTP(S) URL`,
      );
      return;
    }
    let parsed;
    try {
      parsed = new URL(destination);
    } catch {
      errors.push(`README.md:${lineNumber}: invalid URL: ${destination}`);
      return;
    }
    if (parsed.protocol !== "https:") {
      errors.push(`README.md:${lineNumber}: resource URL must use HTTPS`);
    }
    if (parsed.username || parsed.password) {
      errors.push(
        `README.md:${lineNumber}: resource URL must not contain credentials`,
      );
    }
    const trackingParameters = [
      ...new Set(
        [...parsed.searchParams.keys()].filter((key) =>
          trackingParameterPattern.test(key),
        ),
      ),
    ];
    if (trackingParameters.length > 0) {
      errors.push(
        `README.md:${lineNumber}: remove tracking parameter${
          trackingParameters.length === 1 ? "" : "s"
        }: ${trackingParameters.join(", ")}`,
      );
    }

    const canonical = canonicalUrl(destination);
    const fragmentless = new URL(canonical);
    addOccurrence(resourceUrls, canonical, { lineNumber, scope });
    const hasFragment = fragmentless.hash !== "";
    fragmentless.hash = "";
    addOccurrence(fragmentlessResourceUrls, fragmentless.toString(), {
      canonical,
      hasFragment,
      lineNumber,
      scope,
    });
  }

  function recordResourceTitle(title, scope, lineNumber) {
    const previous = previousResourceByScope.get(scope);
    if (previous && compareResourceTitles(previous.title, title) > 0) {
      errors.push(
        `README.md:${lineNumber}: resource is out of alphabetical order in ${scope}: ` +
          `"${title}" must sort before "${previous.title}" (line ${previous.lineNumber})`,
      );
    }
    previousResourceByScope.set(scope, { title, lineNumber });
  }

  for (let index = 0; index < lines.length; index++) {
    if (metadataLines.has(index)) continue;
    const line = lines[index];
    const lineNumber = index + 1;
    const sectionMatch = line.match(/^## (.+)$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1];
      currentSubsection = "";
      sectionHeadings.set(
        currentSection,
        (sectionHeadings.get(currentSection) || 0) + 1,
      );
      continue;
    }

    const subsectionMatch = line.match(/^### (.+)$/);
    if (subsectionMatch) {
      currentSubsection = subsectionMatch[1];
      continue;
    }

    const tocMatch = line.match(/^-[ \t]+\[([^\]]+)\]\(#([^)]+)\)$/);
    if (currentSection === "Contents" && tocMatch) {
      const [, section, anchor] = tocMatch;
      const expected = section
        .toLowerCase()
        .replace(/&/g, "")
        .replace(/ /g, "-");
      if (anchor !== expected || tocSections.has(section)) {
        errors.push(
          "README.md:" +
            lineNumber +
            ": invalid or duplicate Contents link for " +
            section,
        );
      }
      tocSections.add(section);
    }

    const destinations = extractMarkdownDestinations(line);
    for (const destination of destinations) {
      if (/^https?:\/\//.test(destination) && /\s/.test(destination)) {
        errors.push(
          `README.md:${lineNumber}: URL contains whitespace: ${destination}`,
        );
      }
    }

    if (!counts.has(currentSection)) continue;
    if (!/^-[ \t]+/.test(line)) {
      if (/^[ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])[ \t]+/.test(line)) {
        errors.push(
          `README.md:${lineNumber}: use a top-level dash for resources and tabs only for structured metadata`,
        );
      }
      continue;
    }

    counts.set(currentSection, counts.get(currentSection) + 1);
    const scope = `${currentSection} / ${currentSubsection || "(root)"}`;

    if (currentSection === "Books") {
      const block = lines.slice(index + 1, index + 4);
      const bookTitleMatch = line.match(/^- "(.+)"$/);
      if (!bookTitleMatch) {
        errors.push(
          `README.md:${lineNumber}: book title must use the existing quoted format`,
        );
      } else {
        addOccurrence(
          duplicateTitles,
          `${scope}\0${normalizedTitle(bookTitleMatch[1])}`,
          lineNumber,
        );
        recordResourceTitle(bookTitleMatch[1], scope, lineNumber);
      }
      for (const [offset, label] of ["Author", "Focus Area"].entries()) {
        const field = block[offset] || "";
        const prefix = `\t- ${label}: `;
        if (
          !field.startsWith(prefix) ||
          !/^\S/.test(field.slice(prefix.length))
        ) {
          errors.push(
            `README.md:${lineNumber}: book is missing its ${label} line`,
          );
          continue;
        }
        metadataLines.add(index + offset + 1);
        if (
          extractMarkdownDestinations(field).length ||
          /https?:\/\//i.test(field)
        ) {
          errors.push(
            `README.md:${lineNumber + offset + 1}: keep book ${label} as plain text and use the Link line for the URL`,
          );
        }
      }

      const bookDestinations = extractMarkdownDestinations(block[2] || "");
      if (
        bookDestinations.length !== 1 ||
        block[2] !== `\t- [Link](${bookDestinations[0]})` ||
        !/^https:\/\//.test(bookDestinations[0]) ||
        /\s/.test(bookDestinations[0])
      ) {
        errors.push(
          `README.md:${lineNumber}: book is missing a valid HTTPS Link line`,
        );
      } else {
        metadataLines.add(index + 3);
        recordResourceUrl(bookDestinations[0], scope, lineNumber);
      }
      continue;
    }

    const [destination] = destinations;
    if (!destination) {
      errors.push(
        `README.md:${lineNumber}: resource is missing an HTTP(S) URL`,
      );
      continue;
    }

    recordResourceUrl(destination, scope, lineNumber);

    const titleMatch = line.match(/^- \[([^\]]+)\]\(https?:\/\//);
    if (!titleMatch || !titleMatch[1].trim()) {
      errors.push(
        `README.md:${lineNumber}: resource must use the canonical "- [Title](https://...)" format`,
      );
      continue;
    }

    recordResourceTitle(titleMatch[1], scope, lineNumber);
    if (currentSection === "Agent Skills") {
      // Match the refresh parser's optional single GitHub line immediately
      // after a skill. A second or misplaced line is an unexpected bullet.
      if (
        /^\t- \[GitHub\]\(https:\/\/github\.com\/[\w.-]+\/[^\s()]+\)$/.test(
          lines[index + 1] || "",
        )
      ) {
        metadataLines.add(index + 1);
      }
    } else {
      addOccurrence(
        duplicateTitles,
        `${scope}\0${normalizedTitle(titleMatch[1])}`,
        lineNumber,
      );
    }
  }

  if (sectionHeadings.get("Contents") !== 1) {
    errors.push('README.md: expected exactly one "## Contents" heading');
  }
  if (sectionHeadings.get("Related") !== 1) {
    errors.push('README.md: expected exactly one "## Related" heading');
  }
  for (const section of resourceSections) {
    if (counts.get(section) === 0) {
      errors.push("README.md: no resources found in " + section);
    }
    if (sectionHeadings.get(section) !== 1) {
      errors.push(`README.md: expected exactly one "## ${section}" heading`);
    }
    if (!tocSections.has(section)) {
      errors.push(`README.md: Contents is missing ${section}`);
    }
  }

  const statedTotalMatch = readme.match(
    /curated list of \*\*(\d+)\*\* resources/,
  );
  const actualTotal = Array.from(counts.values()).reduce(
    (sum, count) => sum + count,
    0,
  );
  if (!statedTotalMatch) {
    errors.push("README.md: missing the total resource count");
  } else if (Number(statedTotalMatch[1]) !== actualTotal) {
    errors.push(
      `README.md: total resource count is ${statedTotalMatch[1]}; expected ${actualTotal}`,
    );
  }

  for (const [url, occurrences] of resourceUrls) {
    if (occurrences.length > 1) {
      const locations = occurrences
        .map(({ lineNumber }) => lineNumber)
        .join(",");
      const scopes = [...new Set(occurrences.map(({ scope }) => scope))].join(
        "; ",
      );
      errors.push(
        `README.md:${locations}: duplicate URL across ${scopes}: ${url}`,
      );
    }
  }

  for (const [url, occurrences] of fragmentlessResourceUrls) {
    if (
      occurrences.length > 1 &&
      occurrences.some(({ hasFragment }) => hasFragment) &&
      occurrences.some(({ hasFragment }) => !hasFragment)
    ) {
      const locations = occurrences
        .map(({ lineNumber }) => lineNumber)
        .join(",");
      const scopes = [...new Set(occurrences.map(({ scope }) => scope))].join(
        "; ",
      );
      errors.push(
        `README.md:${locations}: base URL duplicates a fragment variant across ${scopes}: ${url}`,
      );
    }
  }

  for (const [key, locations] of duplicateTitles) {
    if (locations.length > 1) {
      const [scope, title] = key.split("\0");
      warnings.push(
        `README.md:${locations.join(",")}: possible duplicate title in ${scope}: ${title}`,
      );
    }
  }

  return { actualTotal, counts, errors, warnings };
}

function reportValidation(result) {
  for (const warning of result.warnings) console.warn(`WARN: ${warning}`);
  for (const error of result.errors) console.error(`ERROR: ${error}`);

  console.log(
    `Validated ${result.actualTotal} resources across ${resourceSections.length} sections ` +
      `(${result.warnings.length} duplicate-title warning${
        result.warnings.length === 1 ? "" : "s"
      }).`,
  );
}

async function main() {
  const result = validateReadme(fs.readFileSync(readmePath, "utf8"));
  reportValidation(result);
  if (result.errors.length > 0) process.exitCode = 1;
}

const isMain = process.argv[1]
  ? import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
  : false;
if (isMain) await main();
