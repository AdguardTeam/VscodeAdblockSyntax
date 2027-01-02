<!-- omit in toc -->
# AGENTS.md — syntaxes

Agent reference for the `@vscode-adblock-syntax/syntaxes` package: the TextMate
grammar source for adblock filter syntax, its compiler, and its tokenization
tests.

This is part of a monorepo. For repo-wide conventions (dependency management,
Markdown formatting, versioning, contribution rules) see the root
[AGENTS.md](../AGENTS.md). For environment setup see
[DEVELOPMENT.md](../DEVELOPMENT.md).

<!-- omit in toc -->
## Table of Contents

- [Project Overview](#project-overview)
- [Technical Context](#technical-context)
- [Project Structure](#project-structure)
- [Contribution Instructions](#contribution-instructions)
- [Code Guidelines](#code-guidelines)
    - [System Design](#system-design)
    - [Architecture](#architecture)
    - [Code Quality](#code-quality)
    - [Grammar Formatting](#grammar-formatting)
    - [Testing](#testing)
    - [Dependency Management](#dependency-management)
    - [Configuration \& Documentation](#configuration--documentation)
    - [Markdown Formatting](#markdown-formatting)
- [Related Agents](#related-agents)

## Project Overview

This package owns the syntax highlighting grammar. The grammar is authored in
YAML ([adblock.yaml-tmlanguage](adblock.yaml-tmlanguage)) and compiled to a
TextMate PList (`out/adblock.plist`) that the root extension contributes to
VSCode (and that GitHub Linguist uses for highlighting). It also provides a
tokenization test harness that loads the real grammar with `vscode-textmate` +
`vscode-oniguruma` and asserts token scopes for sample rules.

## Technical Context

- **Language/Version**: TypeScript (build/test scripts) targeting `ESNext`;
  grammar authored in YAML.
- **Runtime**: Node.js (build and test only — the compiled grammar runs inside
  VSCode/Linguist, not this package).
- **Primary Dependencies**: `vscode-textmate`, `vscode-oniguruma` (tokenization),
  `plist`, `yaml` (grammar conversion), `chokidar` (watch), `fast-glob`,
  `fs-extra`, `chalk`, `tar`, `valibot`.
- **Storage**: None — reads the YAML grammar, writes a PList artifact to `out/`
  and the coverage report to `coverage/`.
- **Testing**: Vitest with a custom tokenization matcher, and a custom coverage
  provider that also measures the grammar.
- **Build**: `tsx scripts/build.ts` (YAML → PList; supports `--watch`).
- **Project Type**: monorepo package (grammar source + build/test tooling).

## Project Structure

```text
syntaxes/
├── package.json                    # Manifest and scripts
├── adblock.yaml-tmlanguage         # Source grammar (YAML TextMate)
├── scripts/
│   ├── build.ts                    # Compiles YAML grammar → out/adblock.plist (--watch supported)
│   └── format.ts                   # Formats the YAML grammar
├── utils/                          # Grammar + tokenizer helpers
│   ├── grammar-converter.ts        # convertYamlToPlist
│   ├── grammar-formatter.ts        # formatGrammar (layout of the YAML and of the regexes)
│   ├── onig-lib.ts                 # Loads the Oniguruma regex engine for tests
│   ├── adblock-grammar-loader.ts   # Loads the YAML grammar for tests
│   ├── get-adblock-tokenizer.ts    # Builds a tokenizer via vscode-textmate/oniguruma
│   ├── constants.ts                # Scope names, paths
│   ├── error.ts                    # getErrorMessage
│   └── utils.ts                    # Misc helpers
├── grammar-coverage/               # Measures which parts of the grammar the tests use
│   ├── index.ts                    # Entry point for the grammar loader and for the coverage provider
│   ├── regex-structure.ts          # Groups, alternatives and quantifiers of a regex, with their places
│   ├── regex-instrument.ts         # Branches of a regex, and a copy of the regex that shows which ones matched
│   ├── character-positions.ts      # Place of each character of a YAML string in the file
│   ├── grammar-model.ts            # Parts of the grammar to measure, and tags that show where a regex comes from
│   ├── measuring-onig-lib.ts       # Regex engine that measures the matches
│   ├── branch-finder.ts            # Finds the branches of a match with the copy of the regex
│   ├── hit-counter.ts              # Counts the matches in the coverage data
│   ├── changed-gaps.ts             # Lists the uncovered parts in the changed lines
│   └── vitest-provider.ts          # Coverage provider: V8 for the TypeScript files, own counters for the grammar
├── test/                           # Vitest tests
│   ├── grammar.test.ts             # Structure, format and examples of the grammar file
│   ├── utils/                      # Unit tests of the helpers
│   ├── integration.ts              # Integration entry (downloads real-world filter lists)
│   ├── adblock/                    # Scope assertions by rule category (comments, cosmetic, network, regexp)
│   ├── grammar-coverage/           # Tests for the coverage measuring
│   └── setup/custom-matchers/      # expect-tokenization matcher
└── typings/                        # Vitest custom matcher type declarations
```

## Contribution Instructions

After completing a task, you MUST do the following:

- Verify your changes with the linter and type checker:
    - `pnpm --filter @vscode-adblock-syntax/syntaxes exec tsc --noEmit` for type
      errors.
    - `pnpm --filter @vscode-adblock-syntax/syntaxes lint:code` (add `--fix`) for
      ESLint.
    - `pnpm --filter @vscode-adblock-syntax/syntaxes lint:md` for Markdown.
- When you change the grammar, format it with
  `pnpm --filter @vscode-adblock-syntax/syntaxes format` (see
  [Grammar Formatting](#grammar-formatting)), rebuild it, and update or add
  tokenization tests under [test/adblock/](test/adblock); add or modify example
  rules in [test/static/rules](../test/static/rules) for visual verification.
- Run `pnpm --filter @vscode-adblock-syntax/syntaxes test` and ensure all tests
  pass.
- When you change this package's structure, update the
  [Project Structure](#project-structure) section above.
- If a prompt asks you to refactor or improve code, capture the lesson as a
  guideline under [Code Guidelines](#code-guidelines).
- Verify new code follows these Code Guidelines and the root
  [AGENTS.md](../AGENTS.md).

## Code Guidelines

### System Design

Design as a build/library package that produces a consumed artifact:

- The compiled grammar (`out/adblock.plist`) is the public artifact — keep it
  reproducible from the YAML source via `scripts/build.ts`. Never hand-edit the
  PList; edit the YAML and rebuild.
- Build and test scripts run and exit. Validate inputs early (the source grammar
  must exist and be valid YAML) and fail with a clear, located error message
  (e.g. `file:line:col`).
- Keep the grammar self-contained; embedded languages (JavaScript for
  scriptlets) are declared via scope mapping, not by importing other grammars.
- Keep tooling dependencies in `devDependencies` — nothing here ships in the
  extension bundle except the generated PList.

### Architecture

- **Separation of Concerns** — the grammar source (YAML), the converter
  (`utils/grammar-converter.ts`), the build entry (`scripts/build.ts`), and the
  test tokenizer (`utils/get-adblock-tokenizer.ts`) are distinct.
- **Single Responsibility** — conversion, loading, and tokenization each live in
  their own module.
- **Dependency Direction** — `scripts/` and `test/` depend on `utils/`; `utils/`
  modules do not depend on scripts or tests. In `utils/`, only the grammar loader
  depends on `grammar-coverage/`, which uses only `utils/error.ts` and
  `utils/constants.ts`. No cross-package imports.
- **Explicit Boundaries** — the build consumes one input (the YAML grammar) and
  produces one output (the PList).
- **Data Flow Clarity** — YAML → `convertYamlToPlist` → PList file for the
  extension; in the tests, YAML → `adblock-grammar-loader` (converts it in
  memory) → `get-adblock-tokenizer` → scope assertions.
- **Make Invalid States Impossible** — invalid YAML is rejected at build time
  with a precise error.
- **Measuring does not change the result** — the coverage of the grammar cannot
  change the tokens. They always come from the original regexes, the instrumented
  copies only show the branches.
- **Keep It Boring** — standard TextMate grammar patterns and well-known
  tokenization libraries.

Dependency flow:

```mermaid
flowchart LR
    build["scripts/build.ts"] --> converter["utils/grammar-converter.ts"]
    tests["test/adblock/*"] --> tokenizer["utils/get-adblock-tokenizer.ts"]
    tokenizer --> loader["utils/adblock-grammar-loader.ts"] --> converter
    loader --> coverage["grammar-coverage/index.ts"]
```

### Code Quality

- Follow the root [Code Quality](../AGENTS.md#code-quality) rules: required
  JSDoc, 4-space indent, max line length 120, grouped/alphabetized imports,
  inline type imports.
- Use the local `getErrorMessage` helper to read `unknown` errors; report
  grammar errors with file/line/column context.
- Keep regular expressions in the grammar readable and documented, see
  [Grammar Formatting](#grammar-formatting). Use clear scope names, and numbered
  groups, because the coverage measuring does not support named groups.
- Do not let a repeated group match the same text in several ways, e.g.
  `(?:[^()]+|\(…\))*`. The matching time doubles with each character, so the
  regex engine gives up, and the line loses its colors. Use a possessive
  quantifier (`[^()]++`), or make the alternatives exclusive, and add a test
  with a long text that does not match.
- Do not put two quantifiers next to each other that can match the same
  characters, e.g. `\s+[^{]*`. Use `\s[^{]*`, which matches the same text.
- Do not write a lazy quantifier before `\s*`, e.g. `([^,]+?)\s*$`. The time
  grows with the square of the number of spaces inside the value. If the spaces
  at the end are not a part of the value, use `([^,]*[^,\s])\s*$`, or
  `((?:\\.|[^,\\\s]|\s++(?!$|,))++)\s*$` if a comma can be escaped in the value.
- Do not begin a regex with `\s*`, e.g. `\s*name`, because the regex engine tries
  it again from every space. Use `(?:(?<!\s)\s*)?name`, which begins only at the
  first space.
- The regex for the options of cosmetic rules is in the grammar several times,
  because TextMate has no variables. Change every copy in the same way.
- Put specific rules before general ones. If several rules match at the same
  position, the first one wins, so a rule after a more general one is never used.

### Grammar Formatting

Run `pnpm --filter @vscode-adblock-syntax/syntaxes format` after every change of
[adblock.yaml-tmlanguage](adblock.yaml-tmlanguage). It sets the indentation, the
column of the comments and the numbers of the capture groups in the comments,
and it removes the needless quotes, so do not do these by hand. It prints the
problems that need a manual fix. The tests fail if the file is not formatted.
This is what a rule looks like:

```yaml
# Network rules with a regex pattern
# Example: /ads[0-9]+/
# Example: /\/ads\//i$script,third-party
- match: |-
    (?x)
      ^              # Start of the line
      (              # Group 1. Regex pattern
        \/           #   Opening slash
        (?:          #   One or more of:
            \\.      #     Escaped character
          | [^\/\\]  #     Any other character except a slash and a backslash
        )+
        \/           #   Closing slash
        [dgimsuy]*   #   Flags
      )
      (?:            # Modifiers (optional)
        (\$)         #   Group 2. Modifier separator
        (.+)         #   Group 3. Modifier list
      )?
      $              # End of the line
```

- **Free-spacing mode**: a regex can be in one line only if it has at most 30
  characters and at most one capture group, e.g. `match: \\[bB]`. Every other
  regex must be in a `|-` block, and `(?x)` must be alone in its first line. In
  this mode, the regex engine ignores the whitespace and the comments.
- **One part in one line**: start a new line for each part that has its own
  meaning, for the content of a longer group, and for each longer alternative.
  The `|` is at the beginning of the line of its alternative. Short alternatives
  can stay in one line, e.g. `(?:[=,]|$)`.
- **Comments**: write next to each part what it matches or why it is there, not
  how the regex syntax works. In free-spacing mode, every capture group must
  have a comment, and the formatter writes the number of the group before it.
  Capture groups cannot have names.
- **Keys of the captures**: if you add or remove a capture group, the numbers of
  the groups after it change. The formatter updates them only in the comments, so
  change the keys of `captures` and the back references (e.g. `\2`) by hand.
- **Special characters**: in free-spacing mode, write `\#` instead of `#`, and
  `\x20` instead of a space, because their unescaped forms are ignored. Only a
  character class does not need this, e.g. `[ #]`.
- **Examples**: a regex in free-spacing mode needs at least one `# Example: …`
  line above its rule, right before the first key. For a regex in one line, it
  is optional. An example is the whole text that the regex matches (with a
  `begin` and an `end` regex, the text from the beginning to the end). The tests
  check it. Notes and `TODO` comments are above the examples.
- **Quotes**: YAML strings have no quotes if they are not necessary. If you are
  not sure, write them, because the formatter removes the needless ones. Without
  quotes, `[.]` is a list and `~` is null. The keys of `captures` need them
  (`"1":`), because GitHub accepts only string keys.
- **Line length**: a line can have at most 120 characters, without the links in
  its comment. The comments start after the longest line of the regex, so if a
  comment does not fit, try to split that line first.

### Testing

- Vitest tokenization tests live in [test/adblock/](test/adblock), grouped by
  rule category (comments, cosmetic, network, regexp). They tokenize sample
  rules with the real grammar and assert scopes via the custom
  `expect-tokenization` matcher in
  [test/setup/custom-matchers](test/setup/custom-matchers).
- [test/grammar.test.ts](test/grammar.test.ts) checks the grammar file: every
  repository entry is used, the copies of the regex for the options of cosmetic
  rules are the same, the file is formatted, and every regex matches the
  examples in the comments above it.
- The tests of the coverage measuring live in
  [test/grammar-coverage/](test/grammar-coverage).
- The tests convert the YAML source in memory, so they do not need a built
  grammar.
- Add or update tests whenever you change a grammar rule. All tests must pass
  before completing a task.
- After you change a grammar rule, run
  `pnpm --filter @vscode-adblock-syntax/syntaxes test:coverage`. At its end, it
  lists the regexes, captures, includes and regex branches in the changed lines
  that no test covers. Add tests for them. The CI fails if there are more
  uncovered parts than the `thresholds` in [vitest.config.ts](vitest.config.ts).
  If there are fewer, the command updates these numbers, commit this change too.
  See [Test coverage](DEVELOPMENT.md#test-coverage) for the details.

### Dependency Management

Follow the root [Dependency Management](../AGENTS.md#dependency-management)
rules. All dependencies here are build/test-only (`devDependencies`); do not add
runtime dependencies to this package.

### Configuration & Documentation

- The grammar's scope name (`text.adblock`), output path
  (`syntaxes/out/adblock.plist`), and embedded-language mapping are wired up in
  the root [package.json](../package.json) `contributes.grammars`. Update that
  manifest and the root [AGENTS.md](../AGENTS.md) if scope names or output paths
  change.
- When updating syntax highlighting, follow the "Updating the grammar" steps in
  [DEVELOPMENT.md](DEVELOPMENT.md).

### Markdown Formatting

Follow the root [Markdown Formatting](../AGENTS.md#markdown-formatting) rules.

## Related Agents

- Root: [AGENTS.md](../AGENTS.md)
- Tools: [tools/AGENTS.md](../tools/AGENTS.md)
