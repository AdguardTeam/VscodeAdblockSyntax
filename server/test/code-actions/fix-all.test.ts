/* eslint-disable @typescript-eslint/no-restricted-imports */
/**
 * @file Tests for the code actions that fix the whole document. They run the real AGLint.
 */

import * as linter from '@adguard/aglint/linter';
import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { type CodeAction, CodeActionKind, type TextDocumentEdit } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';

import { handleCodeAction, handleCodeActionResolve } from '../../src/code-actions';
import { ServerContext } from '../../src/context/server-context';
import { registerEventHandlers } from '../../src/handlers/event-handlers';
import { lintFile } from '../../src/linting/orchestration';
import { importModule } from '../../src/utils/import';
import { createMockServerContext } from '../helpers';

const URI = 'file:///test/workspace/filter.txt';
const RULE = 'no-duplicated-hint-platforms';

const SOURCE = [
    '! Title: test',
    '!+ PLATFORM(windows, windows)',
    '||example.com^',
    '!+ PLATFORM(mac, ios, mac)',
    '||example.org^',
].join('\n');

const FIXED = [
    '! Title: test',
    '!+ PLATFORM(windows)',
    '||example.com^',
    '!+ PLATFORM(mac, ios)',
    '||example.org^',
].join('\n');

/**
 * Diagnostic of a fixable problem.
 */
const FIXABLE_DIAGNOSTIC = {
    range: { start: { line: 1, character: 0 }, end: { line: 1, character: 29 } },
    message: 'Duplicated platform',
    code: RULE,
    data: { fix: { range: [34, 43], text: '' } },
};

describe('fix all code actions', () => {
    let document: TextDocument;
    let context: ServerContext;
    let fix: ReturnType<typeof vi.fn>;
    let isOpen: boolean;

    /**
     * Request code actions for the document.
     *
     * @param only Requested kinds.
     * @param diagnostics Diagnostics at the cursor.
     *
     * @returns Code actions.
     */
    const requestActions = async (only?: string[], diagnostics: unknown[] = []): Promise<CodeAction[]> => {
        const actions = await handleCodeAction({
            textDocument: { uri: URI },
            range: FIXABLE_DIAGNOSTIC.range,
            context: { diagnostics, only },
        } as any, context);

        return actions ?? [];
    };

    /**
     * Apply the edit of a code action to the document.
     *
     * @param action Code action.
     *
     * @returns New text of the document.
     */
    const applyAction = (action: CodeAction): string => {
        const [{ textDocument, edits }] = action.edit!.documentChanges as TextDocumentEdit[];
        expect(textDocument).toEqual({ uri: URI, version: document.version });

        return TextDocument.applyEdits(document, edits as any);
    };

    /**
     * Close the document, and call the handler that the server registers for this event.
     */
    const closeDocument = async (): Promise<void> => {
        const onDidClose = vi.fn();
        const connection = {
            ...context.connection,
            onDidChangeConfiguration: vi.fn(),
            onDidChangeWatchedFiles: vi.fn(),
            onInitialized: vi.fn(),
        };
        registerEventHandlers(connection as any, { onDidChangeContent: vi.fn(), onDidClose } as any, context);

        isOpen = false;
        await onDidClose.mock.calls[0][0]({ document });
    };

    /**
     * Get the statuses that were sent to the client.
     *
     * @returns Parameters of the notifications.
     */
    const getStatuses = (): unknown[] => vi.mocked(context.connection.sendNotification).mock.calls
        .map(([method, params]: unknown[]) => {
            expect(method).toBe('aglint/status');
            return params;
        });

    beforeEach(() => {
        isOpen = true;
        document = TextDocument.create(URI, 'adblock', 1, SOURCE);
        fix = vi.fn(linter.lintWithFixes);
        context = createMockServerContext({
            documents: {
                get: (uri: string) => (uri === URI && isOpen ? document : undefined),
                onDidOpen: () => undefined,
                onDidClose: () => undefined,
            } as any,
            aglintContext: {
                aglint: {
                    linter: { ...linter, lintWithFixes: fix },
                    loadRule: (name: string) => importModule(`@adguard/aglint/rules/${name}`),
                },
                debuggerInstance: { module: () => undefined },
                fsAdapter: { exists: async () => true },
                linterTree: {
                    isIgnored: vi.fn(async () => false),
                    getResolvedConfig: async () => ({ platforms: [], rules: { [RULE]: 'error' } }),
                },
            } as any,
        });
    });

    it.each([
        ['source.fixAll.aglint'],
        ['source.fixAll'],
        ['source'],
    ])('should fix every problem if the client asks for %s', async (kind) => {
        const actions = await requestActions([kind], [FIXABLE_DIAGNOSTIC]);

        expect(actions).toHaveLength(1);
        expect(actions[0].kind).toBe('source.fixAll.aglint');
        expect(applyAction(actions[0])).toBe(FIXED);
    });

    it.each([
        ['source.organizeImports'],
        ['source.fixAll.eslint'],
        ['refactor'],
    ])('should return nothing if the client asks for %s', async (kind) => {
        expect(await requestActions([kind], [FIXABLE_DIAGNOSTIC])).toEqual([]);
        expect(fix).not.toHaveBeenCalled();
    });

    it('should return no source action if there is nothing to fix', async () => {
        document = TextDocument.create(URI, 'adblock', 1, FIXED);

        expect(await requestActions(['source.fixAll.aglint'])).toEqual([]);
        expect(fix).toHaveBeenCalledOnce();
    });

    it('should return no source action if the document is ignored', async () => {
        vi.mocked(context.aglintContext!.linterTree.isIgnored).mockResolvedValue(true);

        expect(await requestActions(['source.fixAll.aglint'])).toEqual([]);
        expect(fix).not.toHaveBeenCalled();
    });

    it('should return no source action if AGLint is not loaded yet', async () => {
        context.aglintContext = undefined;

        expect(await requestActions(['source.fixAll.aglint'])).toEqual([]);
        expect(context.connection.sendNotification).not.toHaveBeenCalled();
    });

    it('should report the error if AGLint could not be loaded', async () => {
        context.aglintContext = undefined;
        context.aglintLoadingFailed = true;

        expect(await requestActions(['source.fixAll.aglint'])).toEqual([]);
        expect(context.connection.sendNotification).toHaveBeenCalledExactlyOnceWith(
            'aglint/status',
            { error: 'AGLint could not be loaded' },
        );
    });

    it('should not report an error if AGLint is disabled', async () => {
        context.aglintContext = undefined;
        context.aglintLoadingFailed = true;
        context.settings.enableAglint = false;

        expect(await requestActions(['source.fixAll.aglint'])).toEqual([]);
        expect(context.connection.sendNotification).not.toHaveBeenCalled();
    });

    it('should return no source action and report the error if AGLint fails', async () => {
        fix.mockRejectedValue(new Error('Invalid fix range'));

        expect(await requestActions(['source.fixAll.aglint'])).toEqual([]);
        expect(context.connection.console.error).toHaveBeenCalledWith(expect.stringContaining('Invalid fix range'));
        expect(context.connection.sendNotification).toHaveBeenCalledExactlyOnceWith(
            'aglint/status',
            { error: 'Invalid fix range' },
        );
    });

    it('should report the error if AGLint fails after the user selects the quick fix', async () => {
        fix.mockRejectedValue(new Error('Invalid fix range'));
        const actions = await requestActions(undefined, [FIXABLE_DIAGNOSTIC]);

        const resolvedAction = await handleCodeActionResolve(actions.at(-1)!, context);

        expect(resolvedAction.edit).toBeUndefined();
        expect(context.connection.sendNotification).toHaveBeenCalledExactlyOnceWith(
            'aglint/status',
            { error: 'Invalid fix range' },
        );
    });

    describe('status after an error', () => {
        const ERROR_STATUS = ['aglint/status', { error: 'Invalid fix range' }];
        const OK_STATUS = ['aglint/status', { aglintEnabled: true }];

        beforeEach(() => {
            fix.mockRejectedValueOnce(new Error('Invalid fix range'));
        });

        it.each([
            ['the document is linted', () => lintFile(document, context, context.connection)],
            ['the document is fixed', () => requestActions(['source.fixAll.aglint'])],
            ['the document is closed', closeDocument],
        ])('should be reset once when %s', async (_, run) => {
            await requestActions(['source.fixAll.aglint']);
            expect(vi.mocked(context.connection.sendNotification).mock.calls).toEqual([ERROR_STATUS]);

            await run();
            await run();

            expect(vi.mocked(context.connection.sendNotification).mock.calls).toEqual([ERROR_STATUS, OK_STATUS]);
        });

        it('should show that AGLint is disabled if the document is closed after that', async () => {
            await requestActions(['source.fixAll.aglint']);
            context.settings.enableAglint = false;

            await closeDocument();

            expect(getStatuses()).toEqual([{ error: 'Invalid fix range' }, { aglintEnabled: false }]);
        });

        it('should be kept while AGLint fails for another document', async () => {
            const otherUri = 'file:///test/workspace/other.txt';
            context.failedDocuments.add(otherUri);

            await requestActions(['source.fixAll.aglint']);
            await lintFile(document, context, context.connection);

            expect(vi.mocked(context.connection.sendNotification).mock.calls).toEqual([ERROR_STATUS]);
            expect([...context.failedDocuments]).toEqual([otherUri]);
        });
    });

    describe('status after the document changes while AGLint runs', () => {
        const changeDocument = (): void => {
            // The text document manager updates the documents in place
            TextDocument.update(document, [{ text: 'new text' }], 2);
        };

        it('should keep the error of the new text if the old text is fixed', async () => {
            vi.mocked(context.aglintContext!.linterTree.isIgnored)
                .mockResolvedValueOnce(false)
                .mockRejectedValueOnce(new Error('Invalid config'));
            fix.mockImplementationOnce(async (options) => {
                changeDocument();
                await lintFile(document, context, context.connection);
                return linter.lintWithFixes(options);
            });

            expect(await requestActions(['source.fixAll.aglint'])).toEqual([]);
            expect(getStatuses()).toEqual([{ error: 'Invalid config' }]);
        });

        it.each([
            ['changed', changeDocument],
            ['closed', closeDocument],
            ['closed and opened again', async () => {
                await closeDocument();
                document = TextDocument.create(URI, 'adblock', 1, SOURCE);
                isOpen = true;
            }],
        ])('should not get the error of a fix if the document is %s', async (_, change) => {
            fix.mockImplementationOnce(async () => {
                await change();
                throw new Error('Invalid fix range');
            });

            expect(await requestActions(['source.fixAll.aglint'])).toEqual([]);
            expect(fix).toHaveBeenCalledOnce();
            expect(getStatuses()).toEqual([]);
            expect(context.failedDocuments.size).toBe(0);
        });

        it('should not get the error of a linting if the document is closed', async () => {
            vi.mocked(context.aglintContext!.linterTree.isIgnored).mockImplementationOnce(async () => {
                await closeDocument();
                throw new Error('Invalid config');
            });

            await lintFile(document, context, context.connection);

            expect(getStatuses()).toEqual([]);
            expect(context.failedDocuments.size).toBe(0);
        });
    });

    it('should keep the error when a document is linted if AGLint could not be loaded', async () => {
        context.aglintContext = undefined;
        context.aglintLoadingFailed = true;

        await requestActions(['source.fixAll.aglint']);
        await lintFile(document, context, context.connection);

        expect(vi.mocked(context.connection.sendNotification).mock.calls).toEqual([
            ['aglint/status', { error: 'AGLint could not be loaded' }],
        ]);
    });

    it('should report the message of a linting error until the document can be linted again', async () => {
        vi.mocked(context.aglintContext!.linterTree.isIgnored).mockRejectedValueOnce(new Error('Invalid config'));

        await lintFile(document, context, context.connection);
        await lintFile(document, context, context.connection);

        expect(vi.mocked(context.connection.sendNotification).mock.calls).toEqual([
            ['aglint/status', { error: 'Invalid config' }],
            ['aglint/status', { aglintEnabled: true }],
        ]);
    });

    describe('with the real server context', () => {
        let loadingContext: ServerContext;

        beforeEach(() => {
            loadingContext = new ServerContext(context.connection, context.documents);
            loadingContext.setWorkspaceRoot('/test/workspace');
            loadingContext.setAglintLoading(true);
        });

        it('should fix the document without waiting if AGLint is already loaded', async () => {
            loadingContext.updateAglintContext(context.aglintContext);
            loadingContext.setAglintLoading(false);
            context = loadingContext;

            expect(applyAction((await requestActions(['source.fixAll.aglint']))[0])).toBe(FIXED);
        });

        it('should wait and fix the document after that', async () => {
            const { aglintContext } = context;
            context = loadingContext;
            const onAnswer = vi.fn();
            const request = requestActions(['source.fixAll.aglint']).finally(onAnswer);

            await new Promise((resolve) => {
                setTimeout(resolve, 10);
            });
            expect(onAnswer).not.toHaveBeenCalled();

            loadingContext.updateAglintContext(aglintContext);
            loadingContext.setAglintLoading(false);

            expect(applyAction((await request)[0])).toBe(FIXED);
        });

        it.each([
            ['after', (): void => {
                loadingContext.setAglintLoading(false);
                loadingContext.setAglintLoadingFailed(true);
            }],
            ['before', (): void => {
                loadingContext.setAglintLoadingFailed(true);
                loadingContext.setAglintLoading(false);
            }],
        ])('should wait and report if the failure is set %s the end of the loading', async (_, failLoading) => {
            context = loadingContext;
            const request = requestActions(['source.fixAll.aglint']);

            failLoading();

            expect(await request).toEqual([]);
            expect(context.connection.sendNotification).toHaveBeenCalledExactlyOnceWith(
                'aglint/status',
                { error: 'AGLint could not be loaded' },
            );
        });
    });

    it('should return no source action if the document changes in the meantime', async () => {
        fix.mockImplementation(async (options) => {
            // The text document manager updates the documents in place
            TextDocument.update(document, [{ text: 'new text' }], 2);
            return linter.lintWithFixes(options);
        });

        expect(await requestActions(['source.fixAll.aglint'])).toEqual([]);
        expect(fix).toHaveBeenCalledOnce();
    });

    it.each([
        ['without a filter', undefined],
        ['for quick fixes', [CodeActionKind.QuickFix]],
    ])('should offer a quick fix for a fixable problem %s, but only run AGLint if it is selected', async (_, only) => {
        const actions = await requestActions(only, [FIXABLE_DIAGNOSTIC]);

        expect(actions.map(({ title }) => title)).toEqual([
            `Fix AGLint rule '${RULE}'`,
            `Disable AGLint rule '${RULE}' for this line`,
            'Fix all auto-fixable problems',
        ]);
        expect(actions[2].edit).toBeUndefined();
        expect(fix).not.toHaveBeenCalled();

        const resolvedAction = await handleCodeActionResolve(actions[2], context);

        expect(resolvedAction.kind).toBe(CodeActionKind.QuickFix);
        expect(applyAction(resolvedAction)).toBe(FIXED);
    });

    it.each([
        ['none of the problems is fixable', {}],
        ['the fix is not valid', { fix: { range: 'invalid' } }],
    ])('should not offer the quick fix if %s', async (_, data) => {
        const actions = await requestActions(undefined, [{ ...FIXABLE_DIAGNOSTIC, data }]);

        expect(actions.map(({ title }) => title)).toEqual([`Disable AGLint rule '${RULE}' for this line`]);
    });

    it('should not change other code actions when they are resolved', async () => {
        const [action] = await requestActions(undefined, [FIXABLE_DIAGNOSTIC]);

        expect(await handleCodeActionResolve(action, context)).toBe(action);
        expect(fix).not.toHaveBeenCalled();
    });
});
