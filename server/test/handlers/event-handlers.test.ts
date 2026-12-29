/**
 * @file Tests for the event handlers of the language server.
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

import { registerEventHandlers } from '../../src/handlers/event-handlers';
import { LINT_FILE_DEBOUNCE_DELAY } from '../../src/linting/helpers';
import { createMockConnection, createMockServerContext } from '../helpers';

const URI = 'file:///test/workspace/with%20space.txt';

/**
 * Registers the event handlers with an open document.
 *
 * @returns Mock connection, mock text document manager and mock server context.
 */
const setup = () => {
    const openDocuments = new Map([[URI, TextDocument.create(URI, 'adblock', 1, '||example.com^')]]);
    const documents = {
        get: (uri: string) => openDocuments.get(uri),
        onDidChangeContent: vi.fn(),
        onDidClose: vi.fn(),
    } as any;
    const connection = {
        ...createMockConnection(),
        onDidChangeConfiguration: vi.fn(),
        onDidChangeWatchedFiles: vi.fn(),
        onInitialized: vi.fn(),
    };
    const context = createMockServerContext({ connection, documents });

    registerEventHandlers(connection, documents, context);

    return { connection, documents, context };
};

describe('onDidClose', () => {
    it('should remove the linting error of the closed document from the status', async () => {
        const { connection, documents, context } = setup();
        const [[handler]] = documents.onDidClose.mock.calls;
        context.failedDocuments.add(URI);

        await handler({ document: documents.get(URI) });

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
     * Sends a file event to the server.
     *
     * @param change File event.
     * @param change.uri URI of the file.
     * @param change.type Type of the change.
     *
     * @returns Mock connection.
     */
    const changeFile = async (change: { uri: string; type: FileChangeType }) => {
        const { connection } = setup();
        const [[handler]] = connection.onDidChangeWatchedFiles.mock.calls;
        await handler({ changes: [change] });
        await vi.advanceTimersByTimeAsync(LINT_FILE_DEBOUNCE_DELAY);

        return connection;
    };

    it.each<[string, FileChangeType]>([
        ['deleted', FileChangeType.Deleted],
        ['restored', FileChangeType.Created],
    ])('should lint the open document if its file is %s', async (_, type) => {
        const connection = await changeFile({ uri: URI, type });

        expect(connection.sendDiagnostics).toHaveBeenCalledExactlyOnceWith({ uri: URI, diagnostics: [] });
    });

    it.each<[string, { uri: string; type: FileChangeType }]>([
        ['the file of the document is only saved', { uri: URI, type: FileChangeType.Changed }],
        ['another file is deleted', { uri: 'file:///test/workspace/other.txt', type: FileChangeType.Deleted }],
    ])('should not lint the open document if %s', async (_, change) => {
        const connection = await changeFile(change);

        expect(connection.sendDiagnostics).not.toHaveBeenCalled();
    });
});
