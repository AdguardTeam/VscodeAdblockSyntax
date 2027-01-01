# Deployment — adguard.adblock (VS Code extension)

- [Deployment Summary](#deployment-summary)
- [Release Pipeline](#release-pipeline)
- [CI/CD](#cicd)
- [Environment Variables and Secrets](#environment-variables-and-secrets)
- [Infrastructure Dependencies](#infrastructure-dependencies)
- [Integrations](#integrations)
- [Error Reporting](#error-reporting)
- [Docker Build](#docker-build)
- [Gaps and Follow-ups](#gaps-and-follow-ups)

## Deployment Summary

| Parameter | Value |
| --- | --- |
| **Marketplace id** | `adguard.adblock` |
| **Artifact** | `vscode-adblock.vsix` |
| **Public mirror** | `AdguardTeam/VscodeAdblockSyntax` |
| **Publish targets** | VS Marketplace, Open VSX, GitHub Releases (private and public mirror) |
| **Slack channel** | `#adguard-extension-vcs` |
| **Runner label** | `team-extensions` |

## Release Pipeline

This is a **VS Code extension**, not an npm package. The shared
[ext-shared-actions][ext-shared-actions] `publish-release.yml` (npm OIDC +
`.tgz`) is **not** used. The repo-local
[`.github/workflows/publish-release.yml`](.github/workflows/publish-release.yml)
reuses org building blocks and adds two local vsce/ovsx publish jobs.

In short:

1. A maintainer runs `prepare-release.yml` manually with a target tag
   (e.g. `v2.2.0` or `v2.1.5`) to open a release-bump PR that finalizes
   `CHANGELOG.md`. The Actions run list shows the requested tag, for example
   `Prepare release v2.2.0`.
2. Merging the release-bump PR triggers `publish-release.yml`, which:
   - tags the release commit from `CHANGELOG.md` (`tag-from-changelog`);
   - builds, tests, and packages the `.vsix` in Docker;
   - shows the release contents before the artifact upload and the publish
     jobs (see [Release contents preview](#release-contents-preview));
   - publishes the VSIX to **VS Marketplace** (`publish-vsce`) and **Open VSX**
     (`publish-ovsx`) in two separate jobs. Each job uses GitHub OIDC and
     `--skip-duplicate` after approval in the `marketplace` GitHub Environment;
   - if at least one publish job succeeds, creates the private GitHub Release
     of record in this repository with the `.vsix` attached (`gh-release`),
     then mirrors the tag to `AdguardTeam/VscodeAdblockSyntax` and creates the
     public GitHub Release (`mirror-and-release`);
   - notifies Slack (`#adguard-extension-vcs`) with the outcome — a published
     release or a failure summary naming each stage and each marketplace
     result (including `tag`).

The `marketplace` environment requires approval from the `extensions`
reviewer team. It sets `prevent_self_review = true`, so the run starter
cannot approve either publish job. Each publish job asks for its own
approval. The environment is provisioned in
[`terraform-github` (`team_extensions.tf`)][terraform-github-env].

Both publish commands use `--skip-duplicate`. A retry of a failed publish job
does not fail when the version already exists on that marketplace. The
workflow conclusion stays failed when one marketplace publish fails, but the
partial release rule still creates both GitHub Releases: `gh-release` and
`mirror-and-release` run when at least one marketplace publish succeeds.
They wait for both publish jobs to finish. If both publish jobs fail, or if
`tag` or `build` fails, both release jobs are skipped.

An explicit **Cancel** stops the whole release run. The run skips
`gh-release`, `mirror-and-release`, and `notify`. If one marketplace already
has the version, the release stays half-done with no GitHub Release and no
Slack message. This is acceptable when someone cancels the run on purpose.

To record a partial release instead, reject the pending publish approval. The
rejected job fails, the successful publish still counts, and the partial
release rule runs `gh-release`, `mirror-and-release`, and `notify`.

To finish a run that was cancelled after a publish succeeded:

1. If the workflow has changed, start a new manual run from `master` and
   set the `ref` input to the original release commit SHA. The shared tag
   workflow deletes and recreates the tag at that commit. Verify the SHA
   against the existing tag before dispatch. Re-running an old run uses
   its original workflow and inputs.
2. Approve both publish jobs. `--skip-duplicate` makes the marketplace that
   already has the version pass, and the other marketplace publishes.
3. To skip the other marketplace, reject its pending approval and approve the
   marketplace that already has the version. The partial release rule creates
   both GitHub Releases.

### Release contents preview

The `build` job calls the shared
[`show-release-contents`][show-release-contents] action from
`ext-shared-actions` (tracked at `@master`, by project convention) after
`Lint, test, and package via Docker` and before `Upload vsix package`. It
prints the `Release contents` / `Release notes` / `Changelog` annotations and
a `### Release contents` job summary with the version, tag, files and the
changelog excerpt.

- `version`, `tag`, `notes` — outputs of the `tag` job. The tag job runs
  before `build` (`needs: tag`) and already created the tag, so
  `changelog-ref` is the tag and `changelog-path` is `CHANGELOG.md`.
- `files` — `artifacts/vscode-adblock.vsix` and `artifacts/adblock.plist`,
  the same paths `Upload vsix package` uploads, one selector per file so a
  missing file warns before the upload. Both files come from this job; no
  parallel job produces release artifacts.
- `product` — `Adblock Syntax for VSCode`. `extra-summary-rows` adds the
  channel (Marketplace pre-release or stable, from the `marketplace_prerelease`
  output of the `build` job, which sets the Docker `PRE_RELEASE` argument and
  the `vsce publish --pre-release` flag), the `marketplace` approval gate, the
  gated jobs, and the coverage text. The action renders those rows raw, so they
  stay trusted configuration.

The preview is informational. It appears in the `build` job log and run
summary before the artifact upload. `publish-vsce` and `publish-ovsx` start
after the preview and wait for approval in the `marketplace` environment.
`gh-release` and `mirror-and-release` run after the publish jobs if at least
one publish succeeds. The step is fail-closed: if the action fails, `build`
fails and nothing is uploaded or published. An empty changelog section only
warns, drops the `Release notes` annotation, and keeps the step passing.

### Pre-releases

VS Marketplace / Open VSX accept only `major.minor.patch` (no `-alpha` /
`-beta` suffixes). This project keeps the **odd/even minor** scheme:

- even minor (`2.0.x`, `2.2.x`) — stable release;
- odd minor (`2.1.x`, `2.3.x`) — Marketplace / Open VSX **pre-release**
  channel (the Docker build runs `vsce package --pre-release`). Open VSX
  reads the pre-release flag from the VSIX. GitHub marks the release as a
  prerelease.

This replaces the separate Bamboo build-prerelease / deploy-prerelease plans.
Keep pre-release versions numerically higher than the latest stable so the
editor does not downgrade pre-release users.

## CI/CD

| Workflow | Trigger | Purpose |
| --- | --- | --- |
| `ci.yml` | PRs and pushes to `master` | Lint, test, build; upload `.vsix` |
| `prepare-release.yml` | Manual (`workflow_dispatch`) | Open release-bump PR for changelog |
| `publish-release.yml` | Release PR merged or manual dispatch | Tag, build, approve and publish, both releases, Slack |
| `mirror.yml` | Push to `master` | Mirror to `AdguardTeam/VscodeAdblockSyntax` |
| `cleanup-merged-branch.yml` | `pull_request: closed` | Delete merged PR head branches except keep-list |

The cleanup caller keeps `release*`, `hotfix*`, and exactly `master`;
`delete_branch_on_merge` stays disabled so release branches survive.

Self-hosted jobs run on the `team-extensions` runner label. Org reusable
workflows come from [AdGuardSoftwareLimited/actions][actions]. The
`delete-merged-branch.yml` reusable workflow called by this repo's
`cleanup-merged-branch.yml`, the `set-dev-version` action, and the
`show-release-contents` action come from
[AdGuardSoftwareLimited/ext-shared-actions][ext-shared-actions].

**Concurrency**: `ci.yml` uses
`ci-ext-vscode-adblock-syntax-${{ github.ref }}` with
`cancel-in-progress: true`. `publish-release.yml` uses `publish-release`
with `cancel-in-progress: false` to serialize releases.

## Environment Variables and Secrets

Runtime extension code needs no CI-specific environment variables.

Both publish jobs use `id-token: write` to request short-lived credentials
for `adguard.adblock`. Configure trusted publishing in both marketplaces for
`AdGuardSoftwareLimited/ext-vscode-adblock-syntax`, workflow
`publish-release.yml` and GitHub environment `marketplace`. The jobs run
the pinned publishing CLIs on Node.js 24 against the downloaded VSIX.
Packaging uses the workspace catalog version of `vsce` in Docker, which
matches the `publish-vsce` job.

### First publication from a private repository

1. Configure [VS Marketplace trusted publishing][vsce-oidc] and
   [Open VSX trusted publishing][ovsx-oidc]. Complete the first VS Marketplace
   token exchange within 48 hours of creating the policy. The Open VSX
   registration code is valid for seven days.
2. Store the code in Vault under `ovsx_registration_code` at
   `secret/ci-secrets/ext-vscode-adblock-syntax`. Only the Open VSX
   registration step uses `vars.VAULT_URL`, the `jwt` auth path and the
   `ext-vscode-adblock-syntax` role. The Vault action exports the code as
   `OVSX_REGISTRATION_CODE`.
3. Run **Publish release** from `master` with the release commit SHA in
   `ref` and `register_open_vsx` enabled. This starts a real release.
   Verify the build summary and approve each publish job.
4. Once Open VSX confirms registration, remove the one-time code from Vault.
   Leave `register_open_vsx` off for subsequent runs, including retries after
   activation. Automatic releases skip Vault.

## Infrastructure Dependencies

Stateless VS Code extension — no database, cache, or message queue.
Distribution is via VS Marketplace, Open VSX, and the public GitHub mirror.

## Integrations

| Integration | Purpose | Configuration |
| --- | --- | --- |
| **Vault (ci-secrets)** | First Open VSX registration | `ovsx_registration_code` |
| **VS Marketplace** | Extension distribution | `vsce publish --oidc --skip-duplicate` |
| **Open VSX** | Extension distribution | `ovsx publish --trusted-publishing --skip-duplicate` |
| **Marketplace gate** | Publish approval | `marketplace`, team `extensions`, `prevent_self_review = true` |
| **GitHub mirror** | Public mirror + Release | Octopass OIDC via shared workflows |
| **Slack** | Release notifications | `#adguard-extension-vcs` |

## Error Reporting

This project does **not** use an error reporting service (Sentry, Bugsnag,
or equivalent). Failures surface in CI logs and marketplace publish errors.
Failed `build`, `publish-vsce`, `publish-ovsx`, `gh-release`, and
`mirror-and-release` stages are also announced in `#adguard-extension-vcs`.
A run where `gh-release` succeeded but another stage failed (for example one
marketplace publish failed) sends a `:warning:` `partially published` message
with the warning color. Any other failure sends a `:x:` `release failed`
message with the danger color. Both messages show each marketplace result,
for example `vsce: success, ovsx: failure`, and each release job result. A
failed `tag` is reported too. A skipped `tag` (non-release PR close) stays
silent. A cancelled run sends no message (see
[Release Pipeline](#release-pipeline)). Releases are forward-only: the private
release appeared with the first release after the change; older versions are
not backfilled.

## Docker Build

The `Dockerfile` uses multi-stage builds based on `adguard/node-ssh:22.23--1`:

| Stage | Purpose | Key Steps |
| --- | --- | --- |
| `base` | Shared foundation | Node.js 22.23.5, pnpm from base image |
| `deps` | Dependency cache | Workspace manifests + frozen install |
| `source` | Full source | Copies project files over `deps` |
| `test-output` | CI validation | Typecheck, lint, test, grammar coverage, production build |
| `build-output` | Artifact creation | Typecheck, lint, test, production build, `pnpm package` / `package:pre` |

The pnpm store cache is mounted at `/pnpm-store` with id `vscode-adblock-pnpm`.

### Local Build Commands

```bash
# Run CI validation (typecheck + lint + test + grammar coverage + build)
docker build --target test-output .

# Produce the release artifact
docker build --platform linux/amd64 --target build-output \
   --build-arg VERSION=0.0.0-dev --output ./artifacts .
# → ./artifacts/vscode-adblock.vsix
```

`package.json` intentionally has no `version` field — CI injects the release
version before packaging, and `vsce` requires one. Pass a placeholder via the
`VERSION` build arg for local packaging. Set `PRE_RELEASE=true` to package with
`vsce --pre-release`.

## Gaps and Follow-ups

Out of scope for this repository PR / already handled outside it:

1. **Octopass grants** — ensure `ext-vscode-adblock-syntax` is on
   `common-mirroring`, `keepchangelog-release-flow`, and
   `public-release-create` in microservices `grants.yaml` (private +
   `AdguardTeam/VscodeAdblockSyntax`). See
   https://github.com/AdGuardSoftwareLimited/microservices/pull/243.
2. **disallow-issue-refs** — add `ext-vscode-adblock-syntax` to the org
   ruleset in `terraform-github` (mirrored repo must not use bare `#123` in
   commits). See
   https://github.com/AdGuardSoftwareLimited/terraform-github/pull/226.
3. **Shared actions gap** — there is no org-wide
   `deploy-to-vscode-marketplace` reusable workflow yet. Publish jobs live
   in this repo until one exists.

[vsce-oidc]: https://github.com/microsoft/vscode-docs/blob/main/api/working-with-extensions/publishing-extension.md
[ovsx-oidc]: https://github.com/eclipse-openvsx/openvsx/blob/main/cli/README.md#trusted-publishing
[terraform-github-env]: https://github.com/AdGuardSoftwareLimited/terraform-github/blob/master/team_extensions.tf
[ext-shared-actions]: https://github.com/AdGuardSoftwareLimited/ext-shared-actions
[show-release-contents]: https://github.com/AdGuardSoftwareLimited/ext-shared-actions/tree/master/.github/actions/show-release-contents
[actions]: https://github.com/AdGuardSoftwareLimited/actions
