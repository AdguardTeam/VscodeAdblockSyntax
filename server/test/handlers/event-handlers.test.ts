/**
 * @file Tests for the handlers of the language server events.
 */

import { AGLINT_STATUS_NOTIFICATION, LOG_LEVEL_CHANGED_NOTIFICATION } from '@vscode-adblock-syntax/shared';
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { FileChangeType } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';

import type { ServerContext } from '../../src/context/server-context';
import { createRetryAglintLoading, pullSettings } from '../../src/handlers/configuration';
import { registerEventHandlers } from '../../src/handlers/event-handlers';
import { LINT_FILE_DEBOUNCE_DELAY } from '../../src/linting/helpers';
import { createMockConnection, createMockServerContext } from '../helpers';

vi.mock('../../src/handlers/configuration', () => ({
    createRetryAglintLoading: vi.fn(),
    pullSettings: vi.fn(),
}));

const URI = 'file:///test/workspace/with%20space.txt';

const retryAglintLoading = vi.fn();

/**
 * Registers the event handlers of a server with one open document.
 *
 * @param overrides Properties of the server context.
 *
 * @returns Mock connection, documents and server context.
 */
const setup = (overrides?: Partial<ServerContext>) => {
    const openDocuments = new Map([[URI, TextDocument.create(URI, 'adblock', 1, '||example.com^')]]);
    const documents = {
        all: () => [...openDocuments.values()],
        get: (uri: string) => openDocuments.get(uri),
        onDidChangeContent: vi.fn(),
        onDidClose: vi.fn(),
    } as any;
    const connection = createMockConnection();
    const context = createMockServerContext({ connection, documents, ...overrides });

    registerEventHandlers(connection, documents, context);

    return { connection, documents, context };
};

describe('registerEventHandlers', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createRetryAglintLoading).mockReturnValue(retryAglintLoading as any);
    });

    describe('settings', () => {
        it.each([
            'onInitialized',
            'onDidChangeConfiguration',
        ])('should load AGLint again after %s only if it is incomplete', async (event) => {
            const [handler] = setup().connection[event].mock.calls[0];

            vi.mocked(pullSettings).mockResolvedValueOnce(false);
            await handler();
            expect(pullSettings).toHaveBeenCalledOnce();
            expect(retryAglintLoading).not.toHaveBeenCalled();

            vi.mocked(pullSettings).mockResolvedValueOnce(true);
            await handler();
            expect(retryAglintLoading).toHaveBeenCalledOnce();
        });
    });

    describe('onDidClose', () => {
        it('should remove the diagnostics and the error of a closed document', async () => {
            const { connection, documents, context } = setup();
            context.failedDocuments.add(URI);

            const [[handler]] = documents.onDidClose.mock.calls;
            await handler({ document: { uri: URI } });

            expect(connection.sendDiagnostics).toHaveBeenCalledExactlyOnceWith({ uri: URI, diagnostics: [] });
            expect(context.failedDocuments.size).toBe(0);
            expect(connection.sendNotification).toHaveBeenCalledExactlyOnceWith(AGLINT_STATUS_NOTIFICATION, {
                aglintEnabled: true,
            });
        });
    });

    describe('log level notification', () => {
        it.each([true, false])('should store the debug mode %s until AGLint is loaded', (enableAglintDebug) => {
            const { connection, context } = setup();
            const handler = connection.onNotification.mock.calls
                .find(([method]: [string]) => method === LOG_LEVEL_CHANGED_NOTIFICATION)[1];

            handler({ enableAglintDebug });

            expect(context.initialDebugMode).toBe(enableAglintDebug);
        });
    });

    describe('onDidChangeWatchedFiles', () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        /**
         * Sends a file event to the server, and waits until the document is linted.
         *
         * @param uri URI of the file.
         * @param type Type of the change.
         * @param overrides Properties of the server context.
         *
         * @returns Mock connection.
         */
        const changeFile = async (uri: string, type: FileChangeType, overrides?: Partial<ServerContext>) => {
            const { connection } = setup(overrides);
            const [[handler]] = connection.onDidChangeWatchedFiles.mock.calls;

            await handler({ changes: [{ uri, type }] });
            await vi.advanceTimersByTimeAsync(LINT_FILE_DEBOUNCE_DELAY);

            return connection;
        };

        it.each<[string, FileChangeType]>([
            ['deleted', FileChangeType.Deleted],
            ['restored', FileChangeType.Created],
        ])('should lint the open document if its file is %s', async (_, type) => {
            const connection = await changeFile(URI, type);

            expect(connection.sendDiagnostics).toHaveBeenCalledExactlyOnceWith({ uri: URI, diagnostics: [] });
        });

        it.each<[string, string, FileChangeType]>([
            ['the file of the document is only saved', URI, FileChangeType.Changed],
            ['another file is deleted', 'file:///test/workspace/other.txt', FileChangeType.Deleted],
        ])('should not lint the open document if %s', async (_, uri, type) => {
            const connection = await changeFile(uri, type);

            expect(connection.sendDiagnostics).not.toHaveBeenCalled();
        });

        it.each([
            '.aglintrc.yaml',
            'aglint.config.json',
            '.aglintignore',
            'sub/.aglintignore',
            'package.json',
        ])('should lint the open documents if %s changes', async (name) => {
            const connection = await changeFile(`file:///test/workspace/${name}`, FileChangeType.Changed);

            // The old diagnostics are removed first, then the document is linted
            expect(connection.sendDiagnostics.mock.calls).toEqual([
                [{ uri: URI, diagnostics: [] }],
                [{ uri: URI, diagnostics: [] }],
            ]);
        });

        it.each([
            'file:///project/package.json',
            'file:///project/node_modules',
            'file:///project/node_modules/%40adguard',
            'file:///project/node_modules/@adguard/aglint',
        ])('should load AGLint again if %s changes', async (uri) => {
            await changeFile(uri, FileChangeType.Created, { aglintLoadingFailed: true });

            expect(retryAglintLoading).toHaveBeenCalledOnce();
        });

        it('should not load AGLint again if other files change', async () => {
            await changeFile('file:///project/filter.txt', FileChangeType.Created, { aglintLoadingFailed: true });

            expect(retryAglintLoading).not.toHaveBeenCalled();
        });

        it('should not lose a change during the loading, because it may be too late for that', async () => {
            await changeFile('file:///project/node_modules', FileChangeType.Created, { aglintLoading: true });

            expect(retryAglintLoading).toHaveBeenCalledOnce();
        });

        it('should not load AGLint again if it is already loaded', async () => {
            await changeFile('file:///project/package.json', FileChangeType.Created);

            expect(retryAglintLoading).not.toHaveBeenCalled();
        });
    });
});
