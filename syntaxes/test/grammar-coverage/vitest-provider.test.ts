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

const merge = vi.fn();
const v8Provider = {
    resolveOptions: () => ({ enabled: true, provider: 'v8' }),
    clean: vi.fn(),
    onAfterSuiteRun: vi.fn(),
    generateCoverage: async () => ({ merge }),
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
 * @param rules Adblock rules.
 */
const runTestFile = async (rules: string[]): Promise<void> => {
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

    await provider.onAfterSuiteRun({ coverage, testFiles: ['a.test.ts'], environment: 'node' });
};

/**
 * Generates the coverage.
 *
 * @returns Number of the hits of the comment rules in each coverage data that the provider merged.
 */
const generateCoverage = async (): Promise<(number | undefined)[]> => {
    merge.mockClear();
    await provider.generateCoverage({ allTestsRun: true });

    return merge.mock.calls.map(([coverage]) => {
        const { fnMap, f }: FileCoverageData = coverage[ADBLOCK_GRAMMAR_PATH];
        const [id] = Object.entries(fnMap).find(([, { name }]) => name === 'comments')!;

        return f[Number(id)];
    });
};

test('the results of the grammar are added to the results of V8', async () => {
    await runTestFile(['! Comment', '! Another comment']);
    await runTestFile(['example.org##.ad']);
    await runTestFile(['! Comment']);

    // The first one is the grammar without hits, so it is in the reports even if the tests do not use it
    expect(await generateCoverage()).toEqual([0, 2, 0, 1]);
    expect(v8Provider.onAfterSuiteRun.mock.calls).toEqual(Array(3).fill([
        { coverage: 'V8 coverage', testFiles: ['a.test.ts'], environment: 'node' },
    ]));
});

test('`clean` deletes the results', async () => {
    await runTestFile(['! Comment']);
    await provider.clean(false);

    expect(v8Provider.clean).toHaveBeenLastCalledWith(false);
    expect(await generateCoverage()).toEqual([0]);
});

test('the workers load this provider, not the original one', () => {
    expect(provider.resolveOptions()).toEqual({ enabled: true, provider: 'custom' });
});

test('each warning is printed once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    vi.mocked(readFile).mockResolvedValueOnce('repository: { comments: { match: (?<name>a) } }');

    for (const warnings of [['first', 'second'], [], ['second']]) {
        provider.onAfterSuiteRun({ coverage: { grammar: { warnings } }, testFiles: [], environment: 'node' });
    }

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

    process.exitCode = exitCode;
    consoleError.mockRestore();
});
