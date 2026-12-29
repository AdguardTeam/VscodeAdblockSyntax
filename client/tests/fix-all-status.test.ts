/**
 * @file Tests that the fix-all command of the extension knows the last status of AGLint in the folder of the file.
 */

import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { window as Window } from 'vscode';

import { activate } from '../src/extension';

type CommandCallback = () => Promise<void>;
type NotificationHandler = (params: unknown) => void;

/**
 * Hoisted mocks of the VSCode API and the language client.
 */
const h = vi.hoisted(() => {
    const createFolder = (path: string) => ({
        name: path,
        uri: { scheme: 'file', fsPath: path, toString: () => `file://${path}` },
    });

    return {
        commands: new Map<string, CommandCallback>(),
        // The first folder is inside the second one, so they have the same client
        folders: ['/project/nested', '/project', '/other'].map(createFolder),
        notificationHandlers: new Map<string, NotificationHandler>(),
        disposable: { dispose: () => {} },
    };
});

vi.mock('vscode', () => ({
    commands: {
        registerCommand: (command: string, callback: CommandCallback) => {
            h.commands.set(command, callback);
            return h.disposable;
        },
        executeCommand: async () => [],
    },
    Range: vi.fn(),
    RelativePattern: vi.fn(),
    StatusBarAlignment: {},
    ThemeColor: vi.fn(),
    LogLevel: {},
    window: {
        activeTextEditor: undefined,
        createOutputChannel: () => ({ onDidChangeLogLevel: () => h.disposable }),
        createStatusBarItem: () => ({ show: () => {}, ...h.disposable }),
        onDidChangeActiveTextEditor: () => h.disposable,
        showInformationMessage: vi.fn(),
        showWarningMessage: vi.fn(),
    },
    workspace: {
        isTrusted: true,
        workspaceFolders: h.folders,
        textDocuments: ['/project', '/other'].map((path) => ({
            languageId: 'adblock',
            uri: { scheme: 'file', fsPath: `${path}/a.txt` },
        })),
        getWorkspaceFolder: ({ fsPath }: { fsPath: string }) => {
            return h.folders.find(({ uri }) => fsPath.startsWith(`${uri.fsPath}/`));
        },
        createFileSystemWatcher: () => h.disposable,
        onDidChangeWorkspaceFolders: () => h.disposable,
        onDidGrantWorkspaceTrust: () => h.disposable,
        onDidOpenTextDocument: () => h.disposable,
    },
}));

vi.mock('vscode-languageclient/node', () => ({
    LanguageClient: vi.fn(function LanguageClient(this: any, id: string) {
        Object.assign(this, {
            start: async () => {},
            info: () => {},
            createDefaultErrorHandler: () => ({}),
            onNotification: (_: string, handler: NotificationHandler) => h.notificationHandlers.set(id, handler),
        });
    }),
    TransportKind: {},
    State: {},
    CloseAction: {},
}));

describe('status of AGLint in the fix-all command', () => {
    /**
     * Send a status from the server of the first folder, then run the command for a file.
     *
     * @param params Parameters of the status notification.
     * @param path Path of the file.
     */
    const runCommand = async (params: unknown, path: string): Promise<void> => {
        h.notificationHandlers.get('aglint:file:///project')!(params);
        (Window as any).activeTextEditor = {
            document: { version: 1, isUntitled: false, uri: { scheme: 'file', fsPath: path } },
        };
        await h.commands.get('aglint.fixAll')!();
    };

    beforeEach(() => {
        vi.clearAllMocks();
        activate({
            subscriptions: [],
            asAbsolutePath: (path: string) => path,
            extension: { packageJSON: { version: '0.0.0' } },
        } as any);
    });

    it.each([
        ['/project/a.txt'],
        ['/project/nested/a.txt'],
    ])('should use the status of the server for %s', async (path) => {
        await runCommand({ aglintEnabled: true }, path);
        expect(Window.showInformationMessage).toHaveBeenLastCalledWith(expect.stringContaining('No AGLint fixes'));

        await runCommand({ aglintEnabled: false }, path);
        expect(Window.showInformationMessage).toHaveBeenLastCalledWith(expect.stringContaining('disabled'));

        await runCommand({ error: 'Invalid config' }, path);
        expect(Window.showWarningMessage).toHaveBeenLastCalledWith(expect.stringContaining('error'), 'Show Output');
    });

    it('should not use the status of another folder', async () => {
        await runCommand({ aglintEnabled: false }, '/other/a.txt');

        expect(Window.showInformationMessage).not.toHaveBeenCalled();
        expect(Window.showWarningMessage).toHaveBeenLastCalledWith(
            expect.stringContaining('not started'),
            'Show Output',
        );
    });
});
