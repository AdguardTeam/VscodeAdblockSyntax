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
        startError: undefined as Error | undefined,
        outputChannels: [] as string[],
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
            createOutputChannel: (name: string) => {
                state.outputChannels.push(name);
                return { logLevel: 3, onDidChangeLogLevel: () => disposable };
            },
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

    const State = { Running: 2, StartFailed: 4 };

    /**
     * Mock constructor of the language client that only records if the client was started.
     *
     * @param id Client ID.
     * @param name Client name.
     * @param serverOptions Server options.
     * @param clientOptions Client options.
     * @param clientOptions.outputChannel Output channel of the client.
     *
     * @returns Mock language client.
     */
    function LanguageClient(
        id: string,
        name: string,
        serverOptions: unknown,
        clientOptions: { outputChannel: unknown },
    ) {
        return {
            state: state.startError ? State.StartFailed : State.Running,
            outputChannel: clientOptions.outputChannel,
            start: async () => {
                state.startedClients.push(id);
                if (state.startError) {
                    throw state.startError;
                }
            },
            onNotification: () => disposable,
            sendNotification: async () => {},
            info: () => {},
        };
    }

    return {
        state,
        createDocument,
        vscode,
        languageClient: { LanguageClient, State, TransportKind: { ipc: 1 } },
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
        h.state.startError = undefined;
        h.state.outputChannels = [];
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
        expect(h.state.openListeners).toHaveLength(0);
        expect(h.state.startedClients).toHaveLength(0);

        h.state.isTrusted = true;
        h.state.trustListeners.forEach((listener) => listener());

        expect(h.state.startedClients).toHaveLength(1);
        expect(h.state.openListeners).toHaveLength(1);
    });

    it.each([
        ['file', h.createDocument('/project/a.txt')],
        ['untitled', { languageId: 'adblock', uri: { scheme: 'untitled' } }],
    ])('should start the server again only if it could not start: %s', async (_, document) => {
        h.state.textDocuments = [document];
        h.state.startError = new Error('Server does not start');
        const { activate } = await import('../src/extension');
        const openDocument = () => h.state.openListeners.forEach((listener) => listener(document));

        activate(context);
        expect(h.state.startedClients).toHaveLength(1);

        h.state.startError = undefined;
        openDocument();
        expect(h.state.startedClients).toHaveLength(2);

        openDocument();
        expect(h.state.startedClients).toHaveLength(2);
        // The new client continues the log of the failed one
        expect(h.state.outputChannels).toHaveLength(1);
    });
});
