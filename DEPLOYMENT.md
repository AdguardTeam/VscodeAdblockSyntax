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
   - publishes to **VS Marketplace** (`publish-vsce`, `vsce publish
     --skip-duplicate`) and **Open VSX** (`publish-ovsx`, `ovsx publish
     --skip-duplicate`) in two separate jobs. Each job waits for approval in
     the `marketplace` GitHub Environment;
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

1. Open the cancelled run and select **Re-run all jobs**, or start a manual
   `workflow_dispatch` run with the `ref` input set to the release commit or
   tag.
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
  channel (Marketplace pre-release or stable, from the same flag the publish
  steps use), the `marketplace` approval gate, the gated jobs, and the
  coverage text. The action renders those rows raw, so they stay trusted
  configuration.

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
  channel (`vsce`/`ovsx --pre-release`), GitHub Release marked prerelease.

This replaces the separate Bamboo build-prerelease / deploy-prerelease plans.
Keep pre-release versions numerically higher than the latest stable so the
editor does not downgrade pre-release users.

## CI/CD

| Workflow | Trigger | Purpose |
| --- | --- | --- |
| `ci.yml` | PRs and pushes to `master` | Lint, test, build; upload `.vsix` |
| `prepare-release.yml` | Manual (`workflow_dispatch`) | Open release-bump PR for changelog |
| `publish-release.yml` | Release PR merged or re-run | Tag, build, approve and publish, both releases, Slack |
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

Publish still uses long-lived marketplace PATs (`vsce` / `ovsx` do not use
Marketplace OIDC here). The PATs are **not** GitHub Actions secrets — CI
loads them from Vault via GitHub OIDC (JWT):

| Item | Value |
| --- | --- |
| Vault URL | `vars.VAULT_URL` (org variable) |
| Auth | `method: jwt`, `path: jwt` |
| Role | `ext-vscode-adblock-syntax` |
| Secret path | `secret/data/ci-secrets/ext-vscode-adblock-syntax` |
| Fields | `vsce_pat`, `ovsx_pat` (lowercase) |

- **`vsce_pat`** — Azure DevOps PAT with Marketplace publish scope for the
  `adguard` publisher (was Bamboo `vsceTokenPassword`).
- **`ovsx_pat`** — Open VSX personal access token (was Bamboo
  `openVsxTokenPassword`).

Each publish job needs `permissions.id-token: write` so
`hashicorp/vault-action@v4` can mint the JWT. `publish-vsce` fetches only
`vsce_pat`, and `publish-ovsx` fetches only `ovsx_pat`. The publish steps pass
the tokens to `vsce` and `ovsx` through the `VSCE_PAT` and `OVSX_PAT`
environment variables, not through command-line arguments, so the tokens do
not appear in process arguments. Octopass, Slack, and mirror credentials stay
on the shared org workflows (see [Gaps and Follow-ups](#gaps-and-follow-ups)).

## Infrastructure Dependencies

Stateless VS Code extension — no database, cache, or message queue.
Distribution is via VS Marketplace, Open VSX, and the public GitHub mirror.

## Integrations

| Integration | Purpose | Configuration |
| --- | --- | --- |
| **Vault (ci-secrets)** | Marketplace PATs at publish time | OIDC JWT → role `ext-vscode-adblock-syntax` |
| **VS Marketplace** | Extension distribution | `publish-vsce`; `VSCE_PAT` from Vault, `--skip-duplicate` |
| **Open VSX** | Extension distribution | `publish-ovsx`; `OVSX_PAT` from Vault, `--skip-duplicate` |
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

The `Dockerfile` uses multi-stage builds based on `adguard/node-ssh:22.23--0`:

| Stage | Purpose | Key Steps |
| --- | --- | --- |
| `base` | Shared foundation | Node.js 22.23.5, pnpm from base image |
| `deps` | Dependency cache | Workspace manifests + frozen install |
| `source` | Full source | Copies project files over `deps` |
| `test-output` | CI validation | Typecheck, lint, test, production build |
| `build-output` | Artifact creation | Validation + `pnpm package` / `package:pre` |

The pnpm store cache is mounted at `/pnpm-store` with id `vscode-adblock-pnpm`.

### Local Build Commands

```bash
# Run CI validation (typecheck + lint + test + build)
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

1. **Vault ci-secrets** — `ci-secrets/ext-vscode-adblock-syntax` with role
   `ext-vscode-adblock-syntax` and fields `vsce_pat` / `ovsx_pat` (done by
   infra). Confirm the JWT role is bound to this repo +
   `publish-release.yml` (or the expected `job_workflow_ref`) before the
   first release.
2. **Octopass grants** — ensure `ext-vscode-adblock-syntax` is on
   `common-mirroring`, `keepchangelog-release-flow`, and
   `public-release-create` in microservices `grants.yaml` (private +
   `AdguardTeam/VscodeAdblockSyntax`). See
   https://github.com/AdGuardSoftwareLimited/microservices/pull/243.
3. **disallow-issue-refs** — add `ext-vscode-adblock-syntax` to the org
   ruleset in `terraform-github` (mirrored repo must not use bare `#123` in
   commits). See
   https://github.com/AdGuardSoftwareLimited/terraform-github/pull/226.
4. **Shared actions gap** — there is no org-wide
   `deploy-to-vscode-marketplace` reusable workflow yet. Publish jobs live
   in this repo until one exists.

[terraform-github-env]: https://github.com/AdGuardSoftwareLimited/terraform-github/blob/master/team_extensions.tf
[ext-shared-actions]: https://github.com/AdGuardSoftwareLimited/ext-shared-actions
[show-release-contents]: https://github.com/AdGuardSoftwareLimited/ext-shared-actions/tree/master/.github/actions/show-release-contents
[actions]: https://github.com/AdGuardSoftwareLimited/actions
