# Contributing & Development Guide

Thank you for your interest in contributing to the VSCode Adblock Syntax
project! This guide aims to provide essential information about the project and
outlines steps to contribute effectively.

Contributors to AdGuard projects can receive **various** rewards; please check
[this page][contribute] for details.

For detailed setup instructions, build commands, testing, and the full
development workflow, see [DEVELOPMENT.md](DEVELOPMENT.md). For code guidelines
and architecture, see [AGENTS.md](AGENTS.md).

## Releasing

`package.json` intentionally has no `version` field — the release version is
derived from `CHANGELOG.md` and injected by CI before packaging the `.vsix`.
Merging a release-bump PR triggers GitHub Actions, which tags, builds, and
prepares the `.vsix`. Publishing runs in two separate jobs, `publish-vsce`
and `publish-ovsx`. Each job waits for approval in the `marketplace`
environment. The environment uses the `extensions` reviewer team and
`prevent_self_review = true`, so the run starter cannot approve either job.

The GitHub Releases use a partial release rule: `gh-release` and
`mirror-and-release` run when at least one marketplace publish succeeds.
Both publish commands use `--skip-duplicate`, so a retry does not fail when
the version already exists. See [DEPLOYMENT.md](DEPLOYMENT.md) for the
complete pipeline.

[contribute]: https://adguard.com/contribute.html
