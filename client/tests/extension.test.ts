import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

type NotificationHandler = (params: unknown) => void;
type FinishStart = (error?: Error) => void;
type StopServer = (client: any) => Promise<void>;

/**
 * Hoisted stateful mocks of the VSCode API and the language client.
 */
const h = vi.hoisted(() => {
    const createState = () => ({
        isTrusted: true,
        activeTextEditor: undefined as unknown,
        textDocuments: [] as unknown[],
        clients: [] as any[],
        startError: undefined as Error | undefined,
        // Whether the servers stay in the starting state until the test finishes their start
        isStartHeld: false,
        logLevel: 3,
        statusBarItem: undefined as any,
        outputChannels: [] as string[],
        watchedPatterns: [] as string[],
        disposedOutputChannels: [] as string[],
        disposedWatchers: 0,
        folders: [] as unknown[],
        trustListeners: new Set<() => void>(),
        openListeners: new Set<(document: unknown) => void>(),
        folderListeners: new Set<() => void>(),
        logLevelListeners: new Set<(level: number) => void>(),
        editorListeners: new Set<(editor: unknown) => void>(),
    });

    const state = createState();

    /**
     * Creates the mock of a VSCode event.
     *
     * @param getListeners Function that returns the current listeners of the event.
     *
     * @returns Function that adds a listener.
     */
    const createEvent = <T>(getListeners: () => Set<T>) => (listener: T) => {
        const listeners = getListeners();
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
    };

    const disposable = { dispose: () => {} };
    const createFolder = (path: string) => ({
        name: path,
        uri: { scheme: 'file', fsPath: path, toString: () => `file://${path}` },
    });
    const folder = createFolder('/project');

    const createDocument = (path: string) => ({
        languageId: 'adblock',
        uri: { scheme: 'file', fsPath: path, toString: () => `file://${path}` },
    });

    const vscode = {
        commands: { registerCommand: () => disposable },
        RelativePattern: vi.fn(function RelativePattern(this: any, base: unknown, pattern: string) {
            Object.assign(this, { base, pattern });
        }),
        StatusBarAlignment: { Left: 1, Right: 2 },
        ThemeColor: vi.fn(),
        LogLevel: { Trace: 1, Debug: 2, Info: 3 },
        window: {
            get activeTextEditor() {
                return state.activeTextEditor;
            },
            createStatusBarItem: () => {
                state.statusBarItem = { show: () => {}, ...disposable };
                return state.statusBarItem;
            },
            createOutputChannel: (name: string) => {
                state.outputChannels.push(name);
                return {
                    get logLevel() {
                        return state.logLevel;
                    },
                    onDidChangeLogLevel: createEvent(() => state.logLevelListeners),
                    dispose: () => state.disposedOutputChannels.push(name),
                };
            },
            onDidChangeActiveTextEditor: createEvent(() => state.editorListeners),
            showWarningMessage: () => {},
        },
        workspace: {
            get workspaceFolders() {
                return state.folders;
            },
            get isTrusted() {
                return state.isTrusted;
            },
            get textDocuments() {
                return state.textDocuments;
            },
            // The innermost folder of the file, like in VSCode
            getWorkspaceFolder: ({ fsPath }: { fsPath: string }) => (state.folders as typeof folder[])
                .filter(({ uri }) => fsPath.startsWith(`${uri.fsPath}/`))
                .sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length)[0],
            createFileSystemWatcher: ({ pattern }: { pattern: string }) => {
                state.watchedPatterns.push(pattern);
                return {
                    dispose: () => {
                        state.disposedWatchers += 1;
                    },
                };
            },
            onDidChangeWorkspaceFolders: createEvent(() => state.folderListeners),
            onDidOpenTextDocument: createEvent(() => state.openListeners),
            onDidGrantWorkspaceTrust: createEvent(() => state.trustListeners),
        },
    };

    const State = {
        Stopped: 1,
        Running: 2,
        Starting: 3,
        StartFailed: 4,
    };
    const CloseAction = { DoNotRestart: 1, Restart: 2 };

    /**
     * Mock of the language client. It does not start a server, but it has the same states as the real one.
     */
    class LanguageClient {
        /**
         * State of the client.
         */
        public state = State.Stopped;

        /**
         * Output channel of the client.
         */
        public outputChannel: unknown;

        /**
         * Handlers of the notifications of the server.
         */
        public notificationHandlers = new Map<string, NotificationHandler>();

        /**
         * Sends a notification to the server.
         */
        public sendNotification = vi.fn(async () => {});

        /**
         * Finishes the current start of the server. It is only in the mock.
         */
        public finishStart: FinishStart | undefined;

        /**
         * Decision of the default error handler.
         */
        private defaultCloseAction = CloseAction.Restart;

        /**
         * Stops the server.
         */
        public stop = vi.fn(async () => {
            if (this.state === State.Stopped) {
                return;
            }
            if (this.state !== State.Running) {
                throw new Error('Client is not running and can\'t be stopped');
            }
            this.state = State.Stopped;
        });

        /**
         * Creates the mock.
         *
         * @param id Client ID.
         * @param name Client name.
         * @param serverOptions Server options.
         * @param clientOptions Client options.
         */
        constructor(
            public id: string,
            public name: string,
            public serverOptions: unknown,
            public clientOptions: any,
        ) {
            this.outputChannel = clientOptions.outputChannel;
            state.clients.push(this);
        }

        /**
         * Adds the handler of a notification.
         *
         * @param method Method of the notification.
         * @param handler Handler of the notification.
         */
        public onNotification(method: string, handler: NotificationHandler): void {
            this.notificationHandlers.set(method, handler);
        }

        /**
         * Creates the default error handler.
         *
         * @returns Error handler that always decides the same.
         */
        public createDefaultErrorHandler() {
            return { closed: () => ({ action: this.defaultCloseAction }) };
        }

        /**
         * Starts the server.
         */
        public async start(): Promise<void> {
            this.state = State.Starting;

            const startError = state.isStartHeld
                ? await new Promise<Error | undefined>((resolve) => {
                    this.finishStart = resolve;
                })
                : state.startError;

            this.state = startError ? State.StartFailed : State.Running;
            if (startError) {
                throw startError;
            }
        }

        /**
         * Closes the connection to the server, then the error handler decides about a restart. It is only in the mock.
         *
         * @param defaultAction Decision of the default error handler.
         *
         * @returns Decision of the error handler of the client.
         */
        public async closeConnection(defaultAction: number) {
            this.defaultCloseAction = defaultAction;
            const result = await this.clientOptions.errorHandler.closed();

            if (result.action === CloseAction.DoNotRestart) {
                this.state = this.state === State.Starting ? State.StartFailed : State.Stopped;
            } else {
                this.start().catch(() => {});
            }

            return result;
        }
    }

    return {
        state,
        reset: () => Object.assign(state, createState(), { folders: [folder] }),
        createFolder,
        folder,
        createDocument,
        vscode,
        CloseAction,
        languageClient: {
            LanguageClient,
            State,
            CloseAction,
            TransportKind: { ipc: 1 },
        },
    };
});

vi.mock('vscode', () => h.vscode);
vi.mock('vscode-languageclient/node', () => h.languageClient);

const FILE_DOCUMENT = h.createDocument('/project/a.txt');
const UNTITLED_DOCUMENT = { languageId: 'adblock', uri: { scheme: 'untitled' } };

const context = {
    asAbsolutePath: (path: string) => path,
    extension: { packageJSON: { version: '0.0.0' } },
    subscriptions: [],
} as any;

/**
 * Waits until the clients handle the result of their start.
 */
const waitForClients = async (): Promise<void> => {
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
};

/**
 * Activates the extension with some open documents.
 *
 * @param documents Open documents.
 *
 * @returns Module of the extension.
 */
const activateExtension = async (...documents: unknown[]) => {
    h.state.textDocuments = documents;
    const extension = await import('../src/extension');
    extension.activate(context);
    await waitForClients();

    return extension;
};

/**
 * Tells the extension that a document is opened.
 *
 * @param document Opened document.
 */
const openDocument = (document: unknown): void => {
    h.state.openListeners.forEach((listener) => listener(document));
};

/**
 * Changes the workspace folders.
 *
 * @param folders New workspace folders.
 */
const changeFolders = (...folders: unknown[]): void => {
    h.state.folders = folders;
    h.state.folderListeners.forEach((listener) => listener());
};

beforeEach(() => {
    // The extension stores its clients in the module, so every test needs a new instance
    vi.resetModules();
    h.reset();
});

describe('activate', () => {
    it('should start the server in a trusted workspace', async () => {
        await activateExtension(FILE_DOCUMENT);

        expect(h.state.clients).toHaveLength(1);
        expect(h.state.trustListeners.size).toBe(0);
    });

    it('should start the server only after the user trusts the workspace', async () => {
        h.state.isTrusted = false;

        await activateExtension(FILE_DOCUMENT);

        // Documents opened in Restricted Mode must not start the server either
        expect(h.state.openListeners.size).toBe(0);
        expect(h.state.clients).toHaveLength(0);

        h.state.isTrusted = true;
        h.state.trustListeners.forEach((listener) => listener());

        expect(h.state.clients).toHaveLength(1);
        expect(h.state.openListeners.size).toBe(1);
    });
});

describe.each([
    ['file', FILE_DOCUMENT],
    ['untitled', UNTITLED_DOCUMENT],
])('client of a document: %s', (_, document) => {
    it('should be used for every document while the server is running', async () => {
        await activateExtension(document);

        openDocument(document);

        expect(h.state.clients).toHaveLength(1);
    });

    it('should not be replaced while the library starts the server again', async () => {
        await activateExtension(document);
        const [client] = h.state.clients;
        h.state.isStartHeld = true;

        expect(await client.closeConnection(h.CloseAction.Restart)).toEqual({ action: h.CloseAction.Restart });
        openDocument(document);

        expect(h.state.clients).toHaveLength(1);
    });

    it('should not be replaced if its first start fails after the library starts the server again', async () => {
        h.state.isStartHeld = true;
        await activateExtension(document);
        const [client] = h.state.clients;
        const { finishStart } = client;

        await client.closeConnection(h.CloseAction.Restart);
        // The real client gets the error of the first start only now, and it changes the state although it restarts
        finishStart(new Error('Connection got disposed'));
        await waitForClients();
        openDocument(document);

        expect(client.state).toBe(h.languageClient.State.StartFailed);
        expect(h.state.clients).toHaveLength(1);
    });

    /**
     * Makes the library give up the running server.
     *
     * @param client Client of the server.
     */
    const giveUpRunningServer = async (client: any): Promise<void> => {
        await client.closeConnection(h.CloseAction.DoNotRestart);
        expect(client.state).toBe(h.languageClient.State.Stopped);
    };

    it.each<[string, StopServer]>([
        ['a running server stops too many times', giveUpRunningServer],
        ['a starting server stops too many times', async (client) => {
            h.state.isStartHeld = true;
            await client.closeConnection(h.CloseAction.Restart);
            await client.closeConnection(h.CloseAction.DoNotRestart);
            h.state.isStartHeld = false;
            expect(client.state).toBe(h.languageClient.State.StartFailed);
        }],
        ['the server cannot be started again', async (client) => {
            h.state.startError = new Error('No process could be created');
            await client.closeConnection(h.CloseAction.Restart);
            await waitForClients();
            h.state.startError = undefined;
        }],
        ['the library stops the server after several write errors', (client) => client.stop()],
    ])('should be replaced once if %s', async (_name, stopServer) => {
        await activateExtension(document);

        await stopServer(h.state.clients[0]);
        openDocument(document);
        openDocument(document);

        expect(h.state.clients).toHaveLength(2);
        // The new client continues the log of the failed one
        expect(h.state.outputChannels).toHaveLength(1);
        expect(h.state.disposedOutputChannels).toHaveLength(0);
    });

    it('should tell the current log level at every start of the server', async () => {
        await activateExtension(document);
        const { initializationOptions } = h.state.clients[0].clientOptions;
        expect(initializationOptions()).toMatchObject({ enableAglintDebug: false });

        h.state.logLevel = h.vscode.LogLevel.Debug;

        expect(initializationOptions()).toMatchObject({ enableAglintDebug: true });
    });

    it('should not start the server again after it was replaced', async () => {
        // There was no connection to the server, so the library does not decide about a restart
        h.state.startError = new Error('Server does not start');
        await activateExtension(document);
        openDocument(document);
        const [client] = h.state.clients;

        expect(h.state.clients).toHaveLength(2);
        expect(await client.closeConnection(h.CloseAction.Restart)).toEqual({
            action: h.CloseAction.DoNotRestart,
            handled: true,
        });
    });

    it('should not listen to anything after it was replaced', async () => {
        h.state.startError = new Error('Server does not start');
        await activateExtension(document);
        openDocument(document);
        const [client, newClient] = h.state.clients;

        h.state.logLevelListeners.forEach((listener) => listener(h.vscode.LogLevel.Debug));

        expect(client.sendNotification).not.toHaveBeenCalled();
        expect(newClient.sendNotification).toHaveBeenCalledExactlyOnceWith('client/logLevelChanged', {
            enableAglintDebug: true,
        });
        expect(h.state.disposedWatchers > 0).toBe(document === FILE_DOCUMENT);
    });
});

describe('file watchers', () => {
    it('should watch the lists and the config files in every directory, and the folders of AGLint', async () => {
        await activateExtension(FILE_DOCUMENT);

        const configFiles = [
            'aglint.config.json',
            'aglint.config.yaml',
            'aglint.config.yml',
            '.aglintrc',
            '.aglintrc.json',
            '.aglintrc.yaml',
            '.aglintrc.yml',
            '.aglintignore',
            'package.json',
        ];
        expect(h.state.watchedPatterns).toEqual([
            '**/*.{txt,adblock,ublock,adguard}',
            `**/{${configFiles.join(',')}}`,
            'node_modules',
            '@adguard',
            'aglint',
        ]);
    });

    it.each([
        ['file:///project/sub/sub/.aglintignore', true],
        ['file:///project/sub/package.json', true],
        ['file:///project/my_node_modules/list.txt', true],
        ['file:///project/node_modules', true],
        // VSCode encodes the @
        ['file:///project/node_modules/%40adguard', true],
        ['file:///project/node_modules/%40adguard/aglint', true],
        ['file:///project/node_modules/%40adguard/aglint/package.json', false],
        ['file:///project/node_modules/%40adguard/agtree', false],
        ['file:///project/sub/node_modules/%40adguard/aglint', false],
        ['file:///project/node_modules/package/.aglintrc.json', false],
        ['file:///project/sub/node_modules/package/list.txt', false],
    ])('should report the change of %s to the server: %s', async (uri, isReported) => {
        await activateExtension(FILE_DOCUMENT);
        const next = vi.fn(async () => {});

        await h.state.clients[0].clientOptions.middleware.workspace.didChangeWatchedFile({ uri, type: 1 }, next);

        expect(next).toHaveBeenCalledTimes(isReported ? 1 : 0);
    });

    it('should report the changes in a workspace folder that is in node_modules', async () => {
        h.state.folders = [h.createFolder('/node_modules/project')];
        await activateExtension(h.createDocument('/node_modules/project/a.txt'));
        const next = vi.fn(async () => {});
        const event = { uri: 'file:///node_modules/project/.aglintignore', type: 1 };

        await h.state.clients[0].clientOptions.middleware.workspace.didChangeWatchedFile(event, next);

        expect(next).toHaveBeenCalledExactlyOnceWith(event);
    });
});

describe('status bar', () => {
    it.each([
        [{ error: 'AGLint failed' }, '$(warning) AGLint'],
        [{ error: '' }, '$(warning) AGLint'],
        [{ aglintEnabled: false }, '$(debug-pause) AGLint'],
        [{ aglintEnabled: true }, 'AGLint'],
    ])('should show the status %o of the server', async (status, expectedText) => {
        await activateExtension(FILE_DOCUMENT);
        h.state.activeTextEditor = { document: FILE_DOCUMENT };
        h.state.statusBarItem.text = undefined;

        h.state.clients[0].notificationHandlers.get('aglint/status')(status);

        expect(h.state.statusBarItem.text).toBe(expectedText);
    });
});

describe('workspace folders', () => {
    const NESTED_FOLDER = h.createFolder('/project/nested');
    const NESTED_DOCUMENT = h.createDocument('/project/nested/b.txt');

    /**
     * Returns the folders of the clients that are not stopped.
     *
     * @returns Paths of the folders.
     */
    const getServedFolders = (): string[] => h.state.clients
        .filter(({ stop }) => stop.mock.calls.length === 0)
        .map(({ clientOptions }) => clientOptions.workspaceFolder.uri.fsPath);

    it.each([
        ['running', false],
        ['starting', true],
    ])('should start a new server if a folder with a %s server is removed and added again', async (_, isStartHeld) => {
        h.state.isStartHeld = isStartHeld;
        await activateExtension(FILE_DOCUMENT);

        changeFolders();
        changeFolders(h.folder);
        h.state.clients.forEach(({ finishStart }) => finishStart?.());
        await waitForClients();

        expect(h.state.clients).toHaveLength(2);
        expect(getServedFolders()).toEqual(['/project']);
    });

    it('should only use the server of the outer folder after it is added', async () => {
        h.state.folders = [NESTED_FOLDER];
        await activateExtension(NESTED_DOCUMENT);
        expect(getServedFolders()).toEqual(['/project/nested']);

        changeFolders(NESTED_FOLDER, h.folder);

        expect(getServedFolders()).toEqual(['/project']);
    });

    it('should start a server for the open files of the inner folder after the outer one is removed', async () => {
        h.state.folders = [h.folder, NESTED_FOLDER];
        await activateExtension(FILE_DOCUMENT, NESTED_DOCUMENT);
        expect(getServedFolders()).toEqual(['/project']);

        changeFolders(NESTED_FOLDER);

        expect(getServedFolders()).toEqual(['/project/nested']);
    });

    it('should keep the server and the status of the outer folder after the inner one is removed', async () => {
        h.state.folders = [h.folder, NESTED_FOLDER];
        await activateExtension(FILE_DOCUMENT);
        h.state.clients[0].notificationHandlers.get('aglint/status')({ error: 'AGLint failed' });

        changeFolders(h.folder);
        h.state.editorListeners.forEach((listener) => listener({ document: FILE_DOCUMENT }));

        expect(getServedFolders()).toEqual(['/project']);
        expect(h.state.statusBarItem.text).toBe('$(warning) AGLint');
    });
});

describe('stopping the clients', () => {
    it('should stop the server and dispose the listeners of a removed folder', async () => {
        await activateExtension(FILE_DOCUMENT);

        changeFolders();

        expect(h.state.clients[0].stop).toHaveBeenCalledOnce();
        expect(h.state.logLevelListeners.size).toBe(0);
        expect(h.state.disposedWatchers).toBeGreaterThan(0);
    });

    it('should not stop the server of a removed folder if it could not start', async () => {
        h.state.startError = new Error('Server does not start');
        await activateExtension(FILE_DOCUMENT);

        // An unhandled rejection would fail the test
        changeFolders();

        expect(h.state.clients[0].stop).not.toHaveBeenCalled();
    });

    it.each<[string, Error | undefined, number]>([
        ['stop a starting server of a removed folder after it has started', undefined, 1],
        ['not stop a starting server of a removed folder if it cannot start', new Error('Invalid server'), 0],
    ])('should %s', async (_, startError, stopCount) => {
        h.state.isStartHeld = true;
        await activateExtension(FILE_DOCUMENT);
        const [client] = h.state.clients;

        changeFolders();
        await waitForClients();
        // The library cannot stop it yet
        expect(client.stop).not.toHaveBeenCalled();

        client.finishStart(startError);
        // An unhandled rejection would fail the test
        await waitForClients();
        expect(client.stop).toHaveBeenCalledTimes(stopCount);
        expect(client.state).not.toBe(h.languageClient.State.Running);
    });

    it('should only dispose the output channel of a removed folder', async () => {
        const otherFolder = h.createFolder('/other');
        h.state.folders = [h.folder, otherFolder];
        await activateExtension(FILE_DOCUMENT, h.createDocument('/other/a.txt'), UNTITLED_DOCUMENT);
        expect(h.state.outputChannels).toHaveLength(3);

        changeFolders(otherFolder);

        expect(h.state.disposedOutputChannels).toEqual(['AGLint (/project)']);
    });

    it('should dispose the output channel of a removed folder if its server does not stop', async () => {
        await activateExtension(FILE_DOCUMENT);
        h.state.clients[0].stop.mockRejectedValue(new Error('Stopping the server timed out'));

        // An unhandled rejection would fail the test
        changeFolders();
        await waitForClients();

        expect(h.state.disposedOutputChannels).toEqual(h.state.outputChannels);
    });

    it('should wait for every server when the extension is deactivated', async () => {
        const { deactivate } = await activateExtension(FILE_DOCUMENT, UNTITLED_DOCUMENT);
        const [fileClient, untitledClient] = h.state.clients;
        let isStopped = false;
        untitledClient.stop.mockRejectedValue(new Error('Stopping the server timed out'));
        fileClient.stop.mockImplementation(async () => {
            await new Promise((resolve) => { setTimeout(resolve, 10); });
            isStopped = true;
        });

        await deactivate();

        expect(untitledClient.stop).toHaveBeenCalledOnce();
        expect(isStopped).toBe(true);
    });
});
