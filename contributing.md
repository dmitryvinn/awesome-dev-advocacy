# Contribution Guidelines

Thanks for helping keep Awesome Developer Advocacy useful and trustworthy. By participating, you agree to follow the [Contributor Code of Conduct](code-of-conduct.md).

By contributing original catalog text or maintenance code, you agree to release your contribution under [CC0 1.0](LICENSE). Write descriptions in your own words and link to the original work. Its author retains the rights to that work.

## What belongs here

Submit resources that directly help people practice or lead developer relations, developer advocacy, developer experience, technical content, speaking, or developer-community programs.

- Prefer the original publisher, author, project, or event page over aggregators and storefronts.
- Prefer durable, substantive resources over promotional landing pages, generic software articles, or short-lived announcements.
- Use the source's actual title and a direct HTTPS URL without tracking parameters or URL shorteners.
- Add a resource only once. Do not add alternate storefronts, podcast directories, mirrors, or the same item to multiple sections.
- Put the entry in the most specific section and keep that list alphabetized by title, ignoring capitalization.
- For books, include the title, author, focus area, and one canonical link using the existing four-line format.
- For Agent Skills, review the author's `SKILL.md` and any bundled scripts. Use the public GitHub directory containing the file, e.g. `- [example](https://github.com/author/project/tree/main/skills/example) - By author.` Add the reviewed name to `CURATED_SKILL_NAMES` in `scripts/refresh-skills.mjs`. Alternate translations and client-specific copies belong in one listing per author.

## Before opening a pull request

Use Node.js 22.23.2 (pinned in `.nvmrc`) and pnpm 10.34.5, matching CI.

1. Search the full README for both the title and the canonical URL, including versions with or without a trailing slash.
2. Open the URL and confirm it loads, matches the submitted title, and contains the resource described.
3. Run `pnpm install --frozen-lockfile --ignore-scripts` once, then run `pnpm check` to validate the README, test the tooling, and apply the official Awesome list rules.
4. Update the overall resource count. The validator reports the expected value if it is stale.
5. Keep each pull request focused and explain why the resource is useful to DevRel practitioners.

Also follow the [Awesome list pull request guidelines](https://github.com/sindresorhus/awesome/blob/main/pull_request_template.md).

## Maintaining the catalog

After reviewing and adding an Agent Skill, run
`node scripts/refresh-skills.mjs --normalize-existing` to normalize its entry
and update counts without contacting SkillsMP. This command changes only
`README.md`. It leaves any pending review queue in
`scripts/skills-refresh-report.json` untouched. Only a successful API refresh writes the discovery report.

Run `pnpm precommit` to validate the working tree and check staged whitespace.
GitHub runs the same catalog tests and awesome-lint on every PR, plus actionlint.
The weekly link scan flags missing pages and network failures. The monthly review
also includes sites that block automated access. Check the final destination and
page title before removing a link. A successful HTTP response can still lead to
a parked domain, sign-in screen or different article.

Sunday discovery uses the [public SkillsMP keyword search](https://skillsmp.com/llms.txt).
Run `node scripts/refresh-skills.mjs --public-search` to reproduce it. Twelve
searches cover eight categories. The job spaces requests seven seconds apart
and stops on an exhausted allowance or an incomplete category. It keeps one
review PR with a candidate report. For an account-based run, set
`SKILLSMP_API_KEY` locally and omit `--public-search`. Choose the access mode
before starting and respect any retry deadline.

The complete report is an Actions artifact for 30 days. The review PR
shortlists new names related to developer education and flags repository
changes. Review the full artifact for adjacent topics and alternate paths.
Only a reviewed README edit publishes a skill. Allow Actions to create pull
requests with the repository token or configure a scoped `GH_PAT`. The job
explicitly starts validation on the review branch. Check its result before
merging. The separate `DOWNSTREAM_PAT` needs Contents write on
the private Academy repository for the README update notification.

The link jobs check scan coverage against the README before updating an issue.
They leave the issue alone when findings are unchanged. The full JSON report
is available in the workflow artifacts. The skill refresh also checks that
the reported author matches the GitHub source owner. A failed API page stops
the run so it cannot replace a review queue with incomplete results.
