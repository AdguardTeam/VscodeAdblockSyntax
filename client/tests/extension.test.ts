import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

/**
 * Hoisted stateful mocks of the VSCode API and the language client.
 */
const h = vi.hoisted(() => {
    const state = {
        isTrusted: true,
        trustListeners: [] as Array<() => void>,
        openListeners: [] as Array<(document: unknown) => void>,
        textDocuments: [] as unknown[],
        startedClients: [] as string[],
    };

    const disposable = { dispose: () => {} };
    const folder = {
        name: 'project',
        uri: { scheme: 'file', fsPath: '/project', toString: () => 'file:///project' },
    };

    const createDocument = (path: string) => ({
        languageId: 'adblock',
        uri: { scheme: 'file', fsPath: path, toString: () => `file://${path}` },
    });

    const vscode = {
        commands: { registerCommand: () => disposable },
        RelativePattern: vi.fn(),
        StatusBarAlignment: { Left: 1, Right: 2 },
        ThemeColor: vi.fn(),
        LogLevel: { Trace: 1, Debug: 2, Info: 3 },
        window: {
            activeTextEditor: undefined,
            createStatusBarItem: () => ({ show: () => {}, ...disposable }),
            createOutputChannel: () => ({ logLevel: 3, onDidChangeLogLevel: () => disposable }),
            onDidChangeActiveTextEditor: () => disposable,
            showWarningMessage: () => {},
        },
        workspace: {
            workspaceFolders: [folder],
            get isTrusted() {
                return state.isTrusted;
            },
            get textDocuments() {
                return state.textDocuments;
            },
            getWorkspaceFolder: () => folder,
            createFileSystemWatcher: () => disposable,
            onDidChangeWorkspaceFolders: () => disposable,
            onDidOpenTextDocument: (listener: (document: unknown) => void) => {
                state.openListeners.push(listener);
                return disposable;
            },
            onDidGrantWorkspaceTrust: (listener: () => void) => {
                state.trustListeners.push(listener);
                return disposable;
            },
        },
    };

    /**
     * Mock constructor of the language client that only records if the client was started.
     *
     * @param id Client ID.
     *
     * @returns Mock language client.
     */
    function LanguageClient(id: string) {
        return {
            start: () => state.startedClients.push(id),
            onNotification: () => disposable,
            sendNotification: async () => {},
            info: () => {},
        };
    }

    return {
        state,
        createDocument,
        vscode,
        languageClient: { LanguageClient, TransportKind: { ipc: 1 } },
    };
});

vi.mock('vscode', () => h.vscode);
vi.mock('vscode-languageclient/node', () => h.languageClient);

describe('activate', () => {
    const context = {
        asAbsolutePath: (path: string) => path,
        extension: { packageJSON: { version: '0.0.0' } },
        subscriptions: [],
    } as any;

    beforeEach(() => {
        // The extension stores its clients in the module, so every test needs a new instance
        vi.resetModules();
        h.state.isTrusted = true;
        h.state.trustListeners = [];
        h.state.openListeners = [];
        h.state.textDocuments = [h.createDocument('/project/a.txt')];
        h.state.startedClients = [];
    });

    it('should start the server in a trusted workspace', async () => {
        const { activate } = await import('../src/extension');

        activate(context);

        expect(h.state.startedClients).toHaveLength(1);
        expect(h.state.trustListeners).toHaveLength(0);
    });

    it('should start the server only after the user trusts the workspace', async () => {
        h.state.isTrusted = false;
        const { activate } = await import('../src/extension');

        activate(context);

        // Documents opened in Restricted Mode must not start the server either
        h.state.openListeners.forEach((listener) => listener(h.createDocument('/project/b.txt')));
        expect(h.state.startedClients).toHaveLength(0);

        h.state.isTrusted = true;
        h.state.trustListeners.forEach((listener) => listener());

        expect(h.state.startedClients).toHaveLength(1);
        expect(h.state.openListeners).toHaveLength(1);
    });
});
