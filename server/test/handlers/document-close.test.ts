/**
 * @file Tests for the document close handler.
 */

import { expect, it, vi } from 'vitest';

import { registerEventHandlers } from '../../src/handlers/event-handlers';
import { createMockConnection, createMockServerContext } from '../helpers';

it('should remove the diagnostics of a closed document', () => {
    const connection = {
        ...createMockConnection(),
        onDidChangeConfiguration: vi.fn(),
        onDidChangeWatchedFiles: vi.fn(),
        onInitialized: vi.fn(),
    };
    const documents = { onDidChangeContent: vi.fn(), onDidClose: vi.fn() } as any;
    registerEventHandlers(connection, documents, createMockServerContext());

    const [handler] = documents.onDidClose.mock.calls[0];
    handler({ document: { uri: 'file:///test/workspace/a.txt' } });

    expect(connection.sendDiagnostics).toHaveBeenCalledExactlyOnceWith({
        uri: 'file:///test/workspace/a.txt',
        diagnostics: [],
    });
});
