import lint from "awesome-lint/index.js";

// A new local branch or ZIP may have no upstream. Lint this working copy
// while resolving repository metadata from the project's public GitHub URL.
await lint.report({
  filename: "README.md",
  repoURL: "https://github.com/dmitryvinn/awesome-dev-advocacy",
});
