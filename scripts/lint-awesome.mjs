import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import lint from "awesome-lint/index.js";

// GitHub reports the default branch's license even when linting a PR.
// Check the candidate file itself against the GitHub CC0-1.0 template.
// Normalize only checkout line endings and outer whitespace.
const license = readFileSync(new URL("../LICENSE", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n")
  .trim();
const template = "6d489af6292662d9e36d34ce49423784984a5f6e41d7b58f49b01264df59fa03";
if (createHash("sha256").update(license).digest("hex") !== template) {
  throw new Error("Review LICENSE against the CC0-1.0 template before publication.");
}

const files = await lint({
  filename: "README.md",
  repoURL: "https://github.com/dmitryvinn/awesome-dev-advocacy",
});
for (const file of files) {
  for (const message of file.messages) {
    if (
      message.ruleId === "awesome-github" &&
      message.reason === "License was not detected by GitHub"
    ) {
      console.warn("Default branch license undetected. The proposed file matches CC0-1.0.");
      continue;
    }
    console.error(String(message));
    process.exitCode = 1;
  }
}
if (!process.exitCode) console.log("Awesome list and license checks passed.");
