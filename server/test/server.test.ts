/**
 * @file Tests for the start of the language server.
 */

import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import * as languageServer from 'vscode-languageserver/node';

import { createMockConnection } from './helpers';

vi.mock('vscode-languageserver/node', async (importOriginal) => ({
    ...await importOriginal<typeof languageServer>(),
    createConnection: vi.fn(),
}));

describe('server', () => {
    beforeEach(() => {
        // The server starts when its module is loaded, so every test needs a new instance
        vi.resetModules();
    });

    it.each([
        [true, 1],
        [false, 0],
    ])('should listen to the workspace folders once if the client supports it: %s', async (isSupported, count) => {
        const connection = {
            ...createMockConnection(),
            listen: vi.fn(),
            onInitialize: vi.fn(),
            // The text document manager listens to these
            onDidOpenTextDocument: vi.fn(),
            onDidChangeTextDocument: vi.fn(),
            onDidCloseTextDocument: vi.fn(),
            onWillSaveTextDocument: vi.fn(),
            onWillSaveTextDocumentWaitUntil: vi.fn(),
            onDidSaveTextDocument: vi.fn(),
        };
        vi.mocked(languageServer.createConnection).mockReturnValue(connection);

        await import('../src/server');
        const [[initialize]] = connection.onInitialize.mock.calls;
        const [[handleInitialized]] = connection.onInitialized.mock.calls;
        await initialize({ capabilities: { workspace: { workspaceFolders: isSupported } } });
        await handleInitialized();

        expect(connection.listen).toHaveBeenCalledOnce();
        expect(connection.workspace.onDidChangeWorkspaceFolders).toHaveBeenCalledTimes(count);
    });
});
