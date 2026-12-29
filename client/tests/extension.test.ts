import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { CONFIG_FILE_NAMES, IGNORE_FILE_NAME } from '../src/constants';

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
        statusBarItem: undefined as any,
        outputChannels: [] as string[],
        watchedPatterns: [] as string[],
        disposedWatchers: 0,
        trustListeners: new Set<() => void>(),
        openListeners: new Set<(document: unknown) => void>(),
        folderListeners: new Set<(event: unknown) => void>(),
        logLevelListeners: new Set<(level: number) => void>(),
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
                return { logLevel: 3, onDidChangeLogLevel: createEvent(() => state.logLevelListeners) };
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
     * Mock constructor of the language client. It does not start a server, but has the same states as the real one.
     *
     * @param id Client ID.
     * @param name Client name.
     * @param serverOptions Server options.
     * @param clientOptions Client options.
     */
    function LanguageClient(this: any, id: string, name: string, serverOptions: unknown, clientOptions: any) {
        let defaultCloseAction = CloseAction.Restart;

        Object.assign(this, {
            state: State.Stopped,
            clientOptions,
            outputChannel: clientOptions.outputChannel,
            notificationHandlers: new Map(),
            onNotification: (method: string, handler: unknown) => this.notificationHandlers.set(method, handler),
            sendNotification: vi.fn(async () => {}),
            info: () => {},
            createDefaultErrorHandler: () => ({ closed: () => ({ action: defaultCloseAction }) }),
            start: async () => {
                this.state = state.startError ? State.StartFailed : State.Running;
                if (state.startError) {
                    throw state.startError;
                }
            },
            stop: vi.fn(async () => {
                if (this.state !== State.Running) {
                    throw new Error('Client is not running and can\'t be stopped');
                }
                this.state = State.Stopped;
            }),
            // Only in the mock: the connection is closed, and the default error handler decides about the restart
            closeConnection: (action: number) => {
                defaultCloseAction = action;
                return clientOptions.errorHandler.closed();
            },
        });
        state.clients.push(this);
    }

    return {
        state,
        reset: () => Object.assign(state, createState()),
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
    // The start of the clients is asynchronous
    await Promise.resolve();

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
        h.state.startError = new Error('Server does not start');
        await activateExtension(document);
        const [client] = h.state.clients;

        expect(await client.closeConnection(h.CloseAction.Restart)).toEqual({ action: h.CloseAction.Restart });
        openDocument(document);

        expect(h.state.clients).toHaveLength(1);
    });

    it('should be replaced after the library has given up', async () => {
        h.state.startError = new Error('Server does not start');
        await activateExtension(document);
        const [client] = h.state.clients;
        await client.closeConnection(h.CloseAction.Restart);
        await client.closeConnection(h.CloseAction.DoNotRestart);
        h.state.startError = undefined;

        openDocument(document);
        openDocument(document);

        expect(h.state.clients).toHaveLength(2);
        // The new client continues the log of the failed one
        expect(h.state.outputChannels).toHaveLength(1);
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
    it('should watch the config and ignore files in every directory', async () => {
        await activateExtension(FILE_DOCUMENT);

        const pattern = h.state.watchedPatterns.find((watchedPattern) => watchedPattern.includes('.aglintignore'));
        expect(pattern).toMatch(/^\*\*\/\{.*\}$/);
        expect(pattern?.slice('**/{'.length, -1).split(',')).toEqual([...CONFIG_FILE_NAMES, IGNORE_FILE_NAME]);
    });

    it.each([
        ['file:///project/sub/sub/.aglintignore', true],
        ['file:///project/node_modules', true],
        ['file:///project/node_modules/package/.aglintrc.json', false],
        ['file:///project/sub/node_modules/package/list.txt', false],
    ])('should report the change of %s to the server: %s', async (uri, isReported) => {
        await activateExtension(FILE_DOCUMENT);
        const next = vi.fn(async () => {});

        await h.state.clients[0].clientOptions.middleware.workspace.didChangeWatchedFile({ uri, type: 1 }, next);

        expect(next).toHaveBeenCalledTimes(isReported ? 1 : 0);
    });

    it('should report the changes in a workspace folder that is in node_modules', async () => {
        vi.spyOn(h.folder.uri, 'toString').mockReturnValue('file:///node_modules/project');
        await activateExtension(FILE_DOCUMENT);
        const next = vi.fn(async () => {});
        const event = { uri: 'file:///node_modules/project/.aglintignore', type: 1 };

        await h.state.clients[0].clientOptions.middleware.workspace.didChangeWatchedFile(event, next);

        expect(next).toHaveBeenCalledExactlyOnceWith(event);
        vi.restoreAllMocks();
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

describe('stopping the clients', () => {
    /**
     * Tells the extension that the workspace folder is removed.
     */
    const removeFolder = (): void => {
        h.state.folderListeners.forEach((listener) => listener({ removed: [h.folder] }));
    };

    it('should stop the server and dispose the listeners of a removed folder', async () => {
        await activateExtension(FILE_DOCUMENT);

        removeFolder();

        expect(h.state.clients[0].stop).toHaveBeenCalledOnce();
        expect(h.state.logLevelListeners.size).toBe(0);
        expect(h.state.disposedWatchers).toBeGreaterThan(0);
    });

    it('should not stop the server of a removed folder if it could not start', async () => {
        h.state.startError = new Error('Server does not start');
        await activateExtension(FILE_DOCUMENT);

        // An unhandled rejection would fail the test
        removeFolder();

        expect(h.state.clients[0].stop).not.toHaveBeenCalled();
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
