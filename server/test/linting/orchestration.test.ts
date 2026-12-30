/* eslint-disable @typescript-eslint/no-restricted-imports */
/**
 * @file Tests for linting orchestration.
 */

import { LinterRuleSeverity } from '@adguard/aglint/linter';
import { AGLINT_STATUS_NOTIFICATION } from '@vscode-adblock-syntax/shared';
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';

import type { ServerContext } from '../../src/context/server-context';
import { LINT_FILE_DEBOUNCE_DELAY } from '../../src/linting/helpers';
import { createDebouncedLintFile, lintFile, updateLintingStatus } from '../../src/linting/orchestration';
import { createMockConnection, createMockServerContext } from '../helpers';

const DIAGNOSTIC_PROBLEM = {
    ruleId: 'test-rule',
    message: 'Test problem',
    severity: LinterRuleSeverity.Error,
    position: {
        start: { line: 1, column: 0 },
        end: { line: 1, column: 1 },
    },
};

/**
 * Creates a test document.
 *
 * @param name File name.
 * @param version Document version.
 *
 * @returns Text document.
 */
const createDocument = (name: string, version = 1) => (
    TextDocument.create(`file:///test/workspace/${name}`, 'adblock', version, '||example.com^')
);

/**
 * Creates a mock AGLint context, where every file exists and has one problem.
 *
 * @returns Mock AGLint context.
 */
const createMockAglintContext = () => ({
    aglint: {
        cli: { getLinterConfigHash: () => 'hash' },
        linter: {
            LinterRuleSeverity,
            defaultSubParsers: {},
            lint: vi.fn(async () => ({ problems: [DIAGNOSTIC_PROBLEM] })),
        },
        loadRule: vi.fn(),
    },
    debuggerInstance: { module: vi.fn() },
    fsAdapter: { exists: vi.fn(async () => true) },
    linterTree: {
        isIgnored: vi.fn(async () => false),
        getResolvedConfig: vi.fn(async () => ({ platforms: [], rules: {} })),
    },
}) as any;

/**
 * Creates a mock server context with a mock AGLint context.
 *
 * @param documents Open documents.
 * @param aglintContext Mock AGLint context.
 *
 * @returns Mock server context.
 */
const createContext = (documents: TextDocument[], aglintContext = createMockAglintContext()) => (
    createMockServerContext({
        aglintContext,
        documents: { get: vi.fn((uri) => documents.find((document) => document.uri === uri)) } as any,
    })
);

describe('lintFile', () => {
    it('should send the diagnostics of the document', async () => {
        const connection = createMockConnection();
        const document = createDocument('a.txt');
        const context = createContext([document]);

        await lintFile(document, context, connection);

        expect(connection.sendDiagnostics).toHaveBeenCalledExactlyOnceWith({
            uri: document.uri,
            diagnostics: [expect.objectContaining({ message: expect.stringContaining('Test problem') })],
        });
    });

    it('should reset the diagnostics without an error if the file is not on the disk', async () => {
        const connection = createMockConnection();
        const aglintContext = createMockAglintContext();
        aglintContext.fsAdapter.exists.mockResolvedValue(false);
        aglintContext.linterTree.isIgnored.mockRejectedValue(new Error('ENOENT: no such file or directory'));
        const document = createDocument('deleted.txt');
        const context = createContext([document], aglintContext);

        await lintFile(document, context, connection);

        expect(connection.sendDiagnostics).toHaveBeenCalledExactlyOnceWith({ uri: document.uri, diagnostics: [] });
        expect(connection.sendNotification).not.toHaveBeenCalled();
    });

    it('should report the error if the ignore check fails', async () => {
        const connection = createMockConnection();
        const error = new TypeError('this.fs.isSameFile is not a function');
        const aglintContext = createMockAglintContext();
        aglintContext.linterTree.isIgnored.mockRejectedValue(error);
        const document = createDocument('a.txt');
        const context = createContext([document], aglintContext);

        await expect(lintFile(document, context, connection)).resolves.toBeUndefined();

        expect(connection.sendDiagnostics).toHaveBeenCalledExactlyOnceWith({ uri: document.uri, diagnostics: [] });
        expect(connection.console.error).toHaveBeenCalledWith(expect.stringContaining(error.message));
        expect(connection.sendNotification).toHaveBeenCalledExactlyOnceWith(AGLINT_STATUS_NOTIFICATION, {
            error: error.message,
        });
    });

    it('should not lint a closed document', async () => {
        const connection = createMockConnection();
        const aglintContext = createMockAglintContext();

        await lintFile(createDocument('a.txt'), createContext([], aglintContext), connection);

        expect(aglintContext.aglint.linter.lint).not.toHaveBeenCalled();
        expect(connection.sendDiagnostics).not.toHaveBeenCalled();
    });

    describe('outdated results', () => {
        type Change = (documents: TextDocument[], context: ServerContext) => void;
        type End = (aglintContext: any, change: () => void) => void;

        const changes: [string, Change][] = [
            ['closed', (documents) => {
                documents.pop();
            }],
            ['closed and opened again', (documents) => {
                documents.splice(0, 1, createDocument('a.txt'));
            }],
            ['edited', ([document]) => {
                TextDocument.update(document, [{ text: '||example.org^' }], 2);
            }],
            ['open, but AGLint is disabled', (_, context) => {
                context.updateSettings({ ...context.settings, enableAglint: false });
            }],
        ];

        const ends: [string, End][] = [
            ['finds a problem', ({ aglint }, change) => aglint.linter.lint.mockImplementation(async () => {
                change();
                return { problems: [DIAGNOSTIC_PROBLEM] };
            })],
            ['finds that the file is ignored', ({ linterTree }, change) => (
                linterTree.isIgnored.mockImplementation(async () => {
                    change();
                    return true;
                })
            )],
            ['does not find the config', ({ linterTree }, change) => (
                linterTree.getResolvedConfig.mockImplementation(async () => change())
            )],
            ['fails', ({ linterTree }, change) => linterTree.getResolvedConfig.mockImplementation(async () => {
                change();
                throw new Error('Invalid config');
            })],
        ];

        it.each(
            changes.flatMap(([changeName, change]) => (
                ends.map(([endName, end]) => [endName, changeName, end, change] as const)
            )),
        )('should not be sent if the linting %s after the document is %s', async (_, __, end, change) => {
            const connection = createMockConnection();
            const documents = [createDocument('a.txt')];
            const aglintContext = createMockAglintContext();
            const context = createContext(documents, aglintContext);
            const onChange = vi.fn(() => change(documents, context));
            const [{ uri }] = documents;
            // An outdated linting must not remove the error of an earlier one either
            context.failedDocuments.add(uri);
            end(aglintContext, onChange);

            await lintFile(documents[0], context, connection);

            expect(onChange).toHaveBeenCalledOnce();
            expect(connection.sendDiagnostics).not.toHaveBeenCalled();
            expect(connection.sendNotification).not.toHaveBeenCalled();
            expect([...context.failedDocuments]).toEqual([uri]);
        });

        it.each(changes)('should not be cached if the document is %s while AGLint runs', async (_, change) => {
            const documents = [createDocument('a.txt')];
            const aglintContext = createMockAglintContext();
            const context = createContext(documents, aglintContext);
            context.settings.enableInMemoryAglintCache = true;
            const setCache = vi.spyOn(context.lintingCache, 'set');
            aglintContext.aglint.linter.lint.mockImplementationOnce(async () => {
                change(documents, context);
                return { problems: [DIAGNOSTIC_PROBLEM] };
            });

            await lintFile(documents[0], context, createMockConnection());

            expect(aglintContext.aglint.linter.lint).toHaveBeenCalledOnce();
            expect(setCache).not.toHaveBeenCalled();
        });

        it('should not be used from the cache for the next version of the document', async () => {
            const connection = createMockConnection();
            const document = createDocument('a.txt');
            const aglintContext = createMockAglintContext();
            const context = createContext([document], aglintContext);
            context.settings.enableInMemoryAglintCache = true;
            aglintContext.aglint.linter.lint.mockImplementationOnce(async () => {
                TextDocument.update(document, [{ text: '||example.org^' }], 2);
                return { problems: [DIAGNOSTIC_PROBLEM] };
            });
            aglintContext.aglint.linter.lint.mockResolvedValueOnce({ problems: [] });

            await lintFile(document, context, connection);
            await lintFile(document, context, connection);
            // This one is from the cache
            await lintFile(document, context, connection);

            expect(aglintContext.aglint.linter.lint).toHaveBeenCalledTimes(2);
            expect(connection.sendDiagnostics.mock.calls).toEqual([
                [{ uri: document.uri, diagnostics: [] }],
                [{ uri: document.uri, diagnostics: [] }],
            ]);
        });

        it('should not be produced if the document changes before AGLint runs', async () => {
            const document = createDocument('a.txt');
            const aglintContext = createMockAglintContext();
            aglintContext.linterTree.getResolvedConfig.mockImplementation(async () => {
                TextDocument.update(document, [{ text: '||example.org^' }], 2);
                return { platforms: [], rules: {} };
            });

            await lintFile(document, createContext([document], aglintContext), createMockConnection());

            expect(aglintContext.aglint.linter.lint).not.toHaveBeenCalled();
        });

        it.each([
            ['finds a problem', async () => ({ problems: [DIAGNOSTIC_PROBLEM] })],
            ['fails', async () => { throw new Error('Rule cannot be loaded'); }],
        ])('should not be sent if an older linting of the same document %s after the last one', async (_, end) => {
            const connection = createMockConnection();
            const document = createDocument('a.txt');
            const aglintContext = createMockAglintContext();
            const context = createContext([document], aglintContext);
            let continueOlderLinting = () => {};
            aglintContext.aglint.linter.lint.mockImplementationOnce(async () => {
                await new Promise<void>((resolve) => { continueOlderLinting = resolve; });
                return end();
            });

            const olderLinting = lintFile(document, context, connection);
            await vi.waitFor(() => expect(aglintContext.aglint.linter.lint).toHaveBeenCalledOnce());
            // E.g. the file is added to `.aglintignore`, which does not change the document
            aglintContext.linterTree.isIgnored.mockResolvedValue(true);
            await lintFile(document, context, connection);
            continueOlderLinting();
            await olderLinting;

            expect(connection.sendDiagnostics).toHaveBeenCalledExactlyOnceWith({ uri: document.uri, diagnostics: [] });
            expect(connection.sendNotification).not.toHaveBeenCalled();
        });
    });

    describe('cache', () => {
        /**
         * Lints a document, then lints another one with the same URI and version.
         *
         * @param nextText Text of the second document.
         *
         * @returns Mock lint function.
         */
        const lintTwice = async (nextText: string) => {
            const documents = [createDocument('a.txt')];
            const aglintContext = createMockAglintContext();
            const context = createContext(documents, aglintContext);
            context.settings.enableInMemoryAglintCache = true;

            await lintFile(documents[0], context, createMockConnection());
            documents[0] = TextDocument.create(documents[0].uri, 'adblock', 1, nextText);
            await lintFile(documents[0], context, createMockConnection());

            return aglintContext.aglint.linter.lint;
        };

        it('should be used if the document is opened again with the same text', async () => {
            expect(await lintTwice(createDocument('a.txt').getText())).toHaveBeenCalledOnce();
        });

        it('should only be read and written if it is enabled', async () => {
            const document = createDocument('a.txt');
            const aglintContext = createMockAglintContext();
            const context = createContext([document], aglintContext);
            const lint = async (enableInMemoryAglintCache: boolean) => {
                context.settings.enableInMemoryAglintCache = enableInMemoryAglintCache;
                await lintFile(document, context, createMockConnection());
                return aglintContext.aglint.linter.lint.mock.calls.length;
            };

            expect(await lint(false)).toBe(1);
            // The first linting did not write the cache
            expect(await lint(true)).toBe(2);
            expect(await lint(true)).toBe(2);
            // The cache has the result, but it is not read
            expect(await lint(false)).toBe(3);
        });

        it('should not be used if the document is opened again with another text', async () => {
            expect(await lintTwice('||example.org^')).toHaveBeenCalledTimes(2);
        });

        it('should not store the problems of the old text for the edited document', async () => {
            const connection = createMockConnection();
            const document = createDocument('a.txt');
            const aglintContext = createMockAglintContext();
            const context = createContext([document], aglintContext);
            context.settings.enableInMemoryAglintCache = true;
            aglintContext.aglint.linter.lint.mockImplementationOnce(async () => {
                TextDocument.update(document, [{ text: '||example.org^' }], 2);
                return { problems: [DIAGNOSTIC_PROBLEM] };
            });
            aglintContext.aglint.linter.lint.mockResolvedValueOnce({ problems: [] });

            await lintFile(document, context, connection);
            await lintFile(document, context, connection);

            expect(connection.sendDiagnostics).toHaveBeenCalledExactlyOnceWith({ uri: document.uri, diagnostics: [] });
        });
    });
});

describe('status of the linting', () => {
    const OK_STATUS = [AGLINT_STATUS_NOTIFICATION, { aglintEnabled: true }];
    const ERROR_STATUS = [AGLINT_STATUS_NOTIFICATION, { error: 'Invalid config' }];

    /**
     * Creates two open documents, and a function that lints one of them with or without an error.
     *
     * @returns Documents, server context, connection and the lint function.
     */
    const setup = () => {
        const connection = createMockConnection();
        const aglintContext = createMockAglintContext();
        const documents = new Map(['a.txt', 'b.txt'].map(createDocument).map((document) => [document.uri, document]));
        const context = createMockServerContext({ aglintContext, documents: documents as any });
        const [a, b] = documents.values();

        const lint = async (document: TextDocument, hasError: boolean) => {
            if (hasError) {
                aglintContext.linterTree.getResolvedConfig.mockRejectedValueOnce(new Error('Invalid config'));
            }
            await lintFile(document, context, connection);
        };

        return {
            a,
            b,
            documents,
            context,
            connection,
            lint,
        };
    };

    it('should remove the error when the linting works again', async () => {
        const { a, connection, lint } = setup();

        await lint(a, true);
        await lint(a, false);
        await lint(a, false);

        expect(connection.sendNotification.mock.calls).toEqual([ERROR_STATUS, OK_STATUS]);
    });

    it('should keep the error while another document has one', async () => {
        const {
            a,
            b,
            connection,
            lint,
        } = setup();

        await lint(a, true);
        await lint(b, false);
        expect(connection.sendNotification.mock.calls).toEqual([ERROR_STATUS]);

        await lint(a, false);
        expect(connection.sendNotification.mock.calls).toEqual([ERROR_STATUS, OK_STATUS]);
    });

    it('should remove the error when the document is closed', async () => {
        const {
            a,
            context,
            connection,
            lint,
        } = setup();

        await lint(a, true);
        await updateLintingStatus(a.uri, undefined, context, connection);

        expect(connection.sendNotification.mock.calls).toEqual([ERROR_STATUS, OK_STATUS]);
    });

    it('should not send the error of a document that was closed during the linting', async () => {
        const {
            a,
            documents,
            connection,
            lint,
        } = setup();

        const linting = lint(a, true);
        documents.delete(a.uri);
        await linting;

        expect(connection.sendNotification).not.toHaveBeenCalled();
    });
});

describe('createDebouncedLintFile', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('should lint every document that changes within the debounce delay', async () => {
        const connection = createMockConnection();
        const documents = [createDocument('a.txt'), createDocument('b.txt')];
        const lintFileDebounced = createDebouncedLintFile(createContext(documents), connection);

        documents.forEach(lintFileDebounced);
        await vi.advanceTimersByTimeAsync(LINT_FILE_DEBOUNCE_DELAY);

        expect(connection.sendDiagnostics.mock.calls.map(([{ uri }]: any) => uri)).toEqual(
            documents.map(({ uri }) => uri),
        );
    });

    it('should lint only the last version of a document that changes repeatedly', async () => {
        const connection = createMockConnection();
        const aglintContext = createMockAglintContext();
        const lastDocument = TextDocument.create('file:///test/workspace/a.txt', 'adblock', 2, '||example.org^');
        const lintFileDebounced = createDebouncedLintFile(createContext([lastDocument], aglintContext), connection);

        lintFileDebounced(createDocument('a.txt'));
        await vi.advanceTimersByTimeAsync(LINT_FILE_DEBOUNCE_DELAY - 1);
        lintFileDebounced(lastDocument);
        await vi.advanceTimersByTimeAsync(LINT_FILE_DEBOUNCE_DELAY - 1);
        expect(aglintContext.aglint.linter.lint).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);

        expect(aglintContext.aglint.linter.lint).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            fileProps: expect.objectContaining({ content: '||example.org^' }),
        }));
    });
});
