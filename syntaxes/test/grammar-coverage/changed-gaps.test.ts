/**
 * @file Tests for the list of the uncovered parts in the changed lines.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
    expect,
    onTestFinished,
    test,
    vi,
} from 'vitest';

import { findChangedGaps, readDiff } from '../../grammar-coverage/changed-gaps';
import { createGrammarModel, type FileCoverageData } from '../../grammar-coverage/grammar-model';

import { createCutter } from './helpers';

const SOURCE = String.raw`scopeName: text.test
patterns:
  - match: (a|b)c?d{0,1}
    captures:
      "1": { name: letter }
  - match: |-
      (?x)
        (?:
            x  # First letter
          | y  # Second letter
            w  # Third letter
        )
        z*     # Last letters
  - include: "#other"
repository:
  other:
    match: d
`;

const NEW_FILE = '@@ -0,0 +1,17 @@';

/**
 * Creates the coverage of the grammar.
 *
 * @param isCovered Tells if a part is covered, from its text.
 *
 * @returns Coverage data.
 */
const createCoverage = (isCovered: (text: string) => boolean): FileCoverageData => {
    const { coverage } = createGrammarModel('grammar.yaml', SOURCE);
    const cut = createCutter(SOURCE);

    Object.entries(coverage.statementMap).forEach(([id, location]) => {
        coverage.s[Number(id)] = Number(isCovered(cut(location)));
    });
    Object.entries(coverage.branchMap).forEach(([id, { locations }]) => {
        coverage.b[Number(id)] = locations.map((location) => Number(isCovered(cut(location))));
    });

    return coverage;
};

test('the parts inside an uncovered part are not listed', () => {
    const gaps = [
        '3:5 match: (a|b)c?d{0,1}',
        '5:7 "1": { name: letter }',
        '6:5 match: |-',
        '14:5 include: "#other"',
        '17:5 match: d',
    ];

    expect(findChangedGaps(createCoverage(() => false), SOURCE, NEW_FILE)).toEqual(gaps);
    // Git can write Windows line breaks into the file
    expect(findChangedGaps(createCoverage(() => false), SOURCE.replaceAll('\n', '\r\n'), NEW_FILE)).toEqual(gaps);
});

test('uncovered branches', () => {
    const uncovered = ['b', '?', 'd', 'y  # Second letter w', 'y  # Second letter', 'w  # Third letter', 'z'];
    const coverage = createCoverage((text) => !uncovered.includes(text));

    expect(findChangedGaps(coverage, SOURCE, NEW_FILE)).toEqual([
        '3:15 b',
        '3:18 ? (never skipped)',
        '3:19 d',
        // The alternative has two lines
        '10:13 y  # Second letter',
        '13:9 z',
    ]);
});

test('only the changed lines are listed', () => {
    const coverage = createCoverage(() => false);
    const diff = `diff --git a/grammar.yaml b/grammar.yaml
--- a/grammar.yaml
+++ b/grammar.yaml
@@ -4,2 +4,2 @@ patterns:
-    captures:
-      "2": { name: letter } # @@ -1 +3 @@
+    captures:
+      "1": { name: letter }
@@ -7,3 +6,0 @@ patterns:
-  - match: e
@@ -20 +17 @@ repository:
-    match: e
+    match: d
`;

    expect(findChangedGaps(coverage, SOURCE, diff)).toEqual(['5:7 "1": { name: letter }', '17:5 match: d']);
    // The changed line is the last one of the uncovered regex in the lines 6-13
    expect(findChangedGaps(coverage, SOURCE, '@@ -13 +13 @@')).toEqual(['6:5 match: |-']);
    expect(findChangedGaps(coverage, SOURCE, '')).toEqual([]);
    expect(findChangedGaps(createCoverage(() => true), SOURCE, NEW_FILE)).toEqual([]);
});

test('the diff has only the changes of the branch', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'grammar-'));
    const path = join(folder, 'grammar.yaml');
    const write = (name: string, lines: string): Promise<void> => writeFile(join(folder, name), lines);
    const git = (command: string): void => {
        execFileSync('git', command.split(' '), { cwd: folder, stdio: 'ignore' });
    };

    onTestFinished(async () => {
        vi.unstubAllEnvs();
        await rm(folder, { recursive: true });
    });

    // The variables of a Git hook would change the repository, and the settings of the computer could stop the commits
    Object.keys(process.env).filter((name) => name.startsWith('GIT_')).forEach((name) => vi.stubEnv(name, undefined));
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(folder, 'settings'));
    await write('settings', '[user]\nname = Test\nemail = test@example.org\n[diff]\ninterHunkContext = 9\n');

    git('init -b feature');
    await write('grammar.yaml', 'a\nb\nc\nd\ne\nf\ng\n');
    await write('other.yaml', 'a\n');
    git('add grammar.yaml other.yaml');
    git('commit -m first');
    // The base branch has a change that is not in the current branch
    await write('grammar.yaml', 'A\nb\nc\nd\ne\nf\ng\n');
    git('commit -am second');
    git('update-ref refs/remotes/origin/master HEAD');
    git('reset --hard HEAD~1');
    // One change of the current branch is committed, the other one is not
    await write('grammar.yaml', 'a\nb\nC\nd\ne\nf\ng\n');
    git('commit -am third');
    await write('grammar.yaml', 'a\nb\nC\nd\ne\nF\ng\n');
    await write('other.yaml', 'A\n');

    expect(readDiff(path).match(/^@@.*@@/gm)).toEqual(['@@ -3 +3 @@', '@@ -6 +6 @@']);
});

test('there are no changes without a Git repository', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    // A Git hook can set this variable to its own repository
    vi.stubEnv('GIT_DIR', 'missing');

    expect(readDiff(join(tmpdir(), 'grammar.yaml'))).toBe('');
    expect(log.mock.calls.flat().map((message) => message.split('\n'))).toEqual([[
        'Git cannot find the changes since origin/master, so the uncovered parts in them are not listed:',
        expect.stringContaining('git diff-index'),
        // Git tells the reason, e.g. fatal: not a git repository: 'missing'
        expect.stringContaining('missing'),
    ]]);

    vi.unstubAllEnvs();
    log.mockRestore();
});
