// Run only after the complete SkillsMP result has been archived. Keep unreviewed
// instructions out of the catalog, including changes to a previously listed skill.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseExistingSkills } from "./refresh-skills.mjs";

const topics =
  /(?:^|[-_. ])(?:devrel|devex|advocacy|api|apis|quickstart|onboarding|docs?|documentation|tutorials?|presentations?|slides|speaking|talks?|meetups?|cfp|community|communities|blog|writing|articles?|newsletter|screencasts?|podcast|webinar)(?:$|[-_. ])/i;
const identity = (skill) => (skill.author + "/" + skill.name).toLowerCase();
const project = (source) =>
  new URL(source).pathname.split("/").slice(1, 3).join("/").toLowerCase();

export function shortlist(report, approved) {
  if (
    report.mode !== "api-refresh" ||
    !Array.isArray(report.reviewCandidates) ||
    !approved.length ||
    report.totalSkills !== approved.length
  )
    throw Error(
      "Expected a complete discovery report matching the reviewed README",
    );
  const sources = new Map(
    approved.map((skill) => [identity(skill), skill.githubUrl]),
  );
  const reviewCandidates = report.reviewCandidates
    .filter((skill) => {
      const source = sources.get(identity(skill));
      // Alternate translations and client-specific copies stay in the artifact.
      // A repository change always warrants review, regardless of the skill name.
      return source
        ? project(source) !== project(skill.githubUrl)
        : topics.test(skill.name);
    })
    .sort((a, b) => identity(a).localeCompare(identity(b), "en"));
  return { ...report, reviewCandidates };
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const path = new URL("skills-refresh-report.json", import.meta.url);
  const report = JSON.parse(readFileSync(path, "utf8"));
  const approved = parseExistingSkills(
    readFileSync(new URL("../README.md", import.meta.url), "utf8"),
  );
  const result = shortlist(report, [...approved.values()].flat());
  console.log(
    "Shortlisted",
    result.reviewCandidates.length,
    "of",
    report.reviewCandidates.length,
    "candidates.",
  );
  writeFileSync(path, JSON.stringify(result, null, 2) + "\n");
}
