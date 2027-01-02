/**
 * @file Tests for the coverage provider of Vitest.
 */
import { readFile } from 'node:fs/promises';

import {
    beforeEach,
    expect,
    test,
    vi,
} from 'vitest';
import { type CoverageProvider, type CoverageProviderModule } from 'vitest/node';

import { type FileCoverageData } from '../../grammar-coverage/grammar-model';
import { createProviderModule } from '../../grammar-coverage/vitest-provider';
import { ADBLOCK_GRAMMAR_PATH } from '../../utils/constants';
import { getAdblockTokenizer } from '../../utils/get-adblock-tokenizer';

import { hideResults } from './helpers';

vi.mock('node:fs/promises', { spy: true });
vi.mock(import('../../grammar-coverage/changed-gaps'), async (importOriginal) => ({
    ...await importOriginal(),
    // The first line of the grammar is changed
    readDiff: (path) => (path === ADBLOCK_GRAMMAR_PATH ? '@@ -1 +1 @@' : ''),
}));

const merge = vi.fn();
const v8Provider = {
    resolveOptions: () => ({ enabled: true, provider: 'v8' }),
    clean: vi.fn(),
    onAfterSuiteRun: vi.fn(),
    generateCoverage: vi.fn(async () => ({ merge })),
    reportCoverage: vi.fn(),
};
const v8 = {
    startCoverage: vi.fn(),
    takeCoverage: vi.fn(async () => 'V8 coverage'),
    stopCoverage: vi.fn(),
    getProvider: async () => ({ ...v8Provider }),
};
const providerModule = createProviderModule(v8 as unknown as CoverageProviderModule);

hideResults();

let provider: CoverageProvider;

beforeEach(async () => {
    provider = await providerModule.getProvider();
});

/**
 * Tokenizes rules like a test file, and gives the results to the provider.
 *
 * @param testFile Name of the test file.
 * @param rules Adblock rules.
 */
const runTestFile = async (testFile: string, rules: string[]): Promise<void> => {
    const options = {
        isolate: true, autoAttachSubprocess: false, reportsDirectory: '', coverageFilesDirectory: '',
    };

    await providerModule.startCoverage!(options);

    const tokenize = await getAdblockTokenizer();

    rules.forEach(tokenize);

    const coverage = await providerModule.takeCoverage!(options);

    await providerModule.stopCoverage!(options);

    [v8.startCoverage, v8.takeCoverage, v8.stopCoverage].forEach((hook) => {
        expect(hook).toHaveBeenLastCalledWith(options);
    });

    await provider.onAfterSuiteRun({ coverage, testFiles: [testFile], environment: 'node' });
    expect(v8Provider.onAfterSuiteRun).toHaveBeenLastCalledWith(
        { coverage: 'V8 coverage', testFiles: [testFile], environment: 'node' },
    );
};

/**
 * Generates the coverage.
 *
 * @returns Number of the hits of the comment rules in each coverage data that the provider merged.
 */
const generateCoverage = async (): Promise<(number | undefined)[]> => {
    const context = { allTestsRun: true };

    merge.mockClear();

    // Vitest gives the returned value to `reportCoverage`
    expect(await provider.generateCoverage(context)).toEqual({ merge });
    expect(v8Provider.generateCoverage).toHaveBeenLastCalledWith(context);

    return merge.mock.calls.map(([coverage]) => {
        const { fnMap, f }: FileCoverageData = coverage[ADBLOCK_GRAMMAR_PATH];
        const [id] = Object.entries(fnMap).find(([, { name }]) => name === 'comments')!;

        return f[Number(id)];
    });
};

test('the results of the grammar are added to the results of V8', async () => {
    await runTestFile('a.test.ts', ['! Comment', '! Another comment']);
    await runTestFile('b.test.ts', ['example.org##.ad']);
    await runTestFile('c.test.ts', ['! Comment']);

    // The first one is the grammar without hits, so it is in the reports even if the tests do not use it
    expect(await generateCoverage()).toEqual([0, 2, 0, 1]);
});

test('if a test file runs again, then its new results replace the old ones', async () => {
    await runTestFile('a.test.ts', ['! Comment', '! Another comment']);
    await runTestFile('b.test.ts', ['! Comment']);
    await runTestFile('a.test.ts', ['example.org##.ad']);

    expect(await generateCoverage()).toEqual([0, 0, 1]);
});

test('`clean` deletes the results', async () => {
    await runTestFile('a.test.ts', ['! Comment']);
    await provider.clean(false);

    expect(v8Provider.clean).toHaveBeenLastCalledWith(false);
    expect(await generateCoverage()).toEqual([0]);
});

test('the uncovered parts in the changed lines are listed after the reports', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const location = { start: { line: 1, column: 2 }, end: { line: 1, column: 9 } };
    const coverage = { statementMap: { 1: location }, s: { 1: 1 }, branchMap: {} };
    const coverageMap = { data: { [ADBLOCK_GRAMMAR_PATH]: coverage } };
    const source = '- match: a # First rule';

    vi.mocked(readFile).mockResolvedValueOnce(source).mockResolvedValueOnce(source);
    await provider.reportCoverage(coverageMap, { allTestsRun: true });

    expect(v8Provider.reportCoverage.mock.calls).toEqual([[coverageMap, { allTestsRun: true }]]);
    expect(log).not.toHaveBeenCalled();

    coverage.s[1] = 0;
    await provider.reportCoverage(coverageMap, { allTestsRun: false });

    expect(v8Provider.reportCoverage).toHaveBeenLastCalledWith(coverageMap, { allTestsRun: false });
    expect(log.mock.calls).toEqual([
        ['Uncovered parts in the changed lines of adblock.yaml-tmlanguage:\n  1:3 match: a'],
    ]);
    expect(log.mock.invocationCallOrder[0]).toBeGreaterThan(v8Provider.reportCoverage.mock.invocationCallOrder[1]);

    log.mockRestore();
});

test('the workers load this provider, not the original one', () => {
    expect(provider.resolveOptions()).toEqual({ enabled: true, provider: 'custom' });
});

test('each warning is printed once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    vi.mocked(readFile).mockResolvedValueOnce('repository: { comments: { match: (?<name>a) } }');

    [['first', 'second'], [], ['second']].forEach((warnings, index) => {
        provider.onAfterSuiteRun({
            coverage: { grammar: { warnings } },
            testFiles: [`${index}.test.ts`],
            environment: 'node',
        });
    });

    expect(await generateCoverage()).toEqual([0]);
    expect(warn.mock.calls).toEqual([
        'adblock.yaml-tmlanguage:1:27: No branch data for the regex: Unsupported or unclosed group at position 0',
        'first',
        'second',
    ].map((warning) => [`Coverage of the grammar: ${warning}`]));

    warn.mockRestore();
});

test('an error in the grammar does not stop Vitest', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { exitCode } = process;

    vi.mocked(readFile).mockResolvedValueOnce('patterns: wrong');

    expect(await generateCoverage()).toEqual([]);
    expect(consoleError.mock.calls).toEqual([
        ['Coverage of the grammar: adblock.yaml-tmlanguage:1:11: The coverage supports only a list here'],
    ]);
    expect(process.exitCode).toBe(1);

    await provider.reportCoverage({ data: {} }, { allTestsRun: true });

    // Vitest would write new thresholds into its config file if this was true
    expect(v8Provider.reportCoverage).toHaveBeenLastCalledWith({ data: {} }, { allTestsRun: false });

    process.exitCode = exitCode;
    consoleError.mockRestore();
});
