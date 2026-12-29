/**
 * @file Tests for linting an open document when its file changes on the disk.
 */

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

describe('onDidChangeWatchedFiles', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    /**
     * Opens a document, and sends a file event to the server.
     *
     * @param change File event.
     * @param change.uri URI of the file.
     * @param change.type Type of the change.
     *
     * @returns Mock connection.
     */
    const changeFile = async (change: { uri: string; type: FileChangeType }) => {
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

        registerEventHandlers(connection, documents, createMockServerContext({ connection, documents }));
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
