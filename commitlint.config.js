/**
 * Commitlint configuration.
 *
 * Extends @commitlint/config-conventional but relaxes subject-case to allow
 * uppercase subjects. This project uses "US-NNN" prefixes in commit subjects
 * (e.g. "feat: US-001 - Cross-file inheritance lookup") which the default
 * subject-case rule rejects.
 *
 * Body and footer line length are not checked: GitHub merge commits and
 * Dependabot bodies carry release notes and URLs longer than 100 columns, and
 * a merged commit failing on push to main cannot be fixed.
 */
export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "subject-case": [2, "never", ["start-case", "pascal-case"]],
    "body-max-line-length": [0],
    "footer-max-line-length": [0],
  },
};
