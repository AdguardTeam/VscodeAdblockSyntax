import { expect, it, vi } from 'vitest';

import { activate } from '../src/extension';

/**
 * Hoisted mocks of the VSCode API.
 */
const h = vi.hoisted(() => {
    const addListener = () => ({ dispose: () => {} });
    const uri = { scheme: 'file', fsPath: '/project', toString: () => 'file:///project' };
    const folder = { name: 'project', uri };

    return {
        folder,
        vscode: {
            commands: { registerCommand: addListener },
            LogLevel: { Trace: 1, Debug: 2 },
            RelativePattern: vi.fn(function RelativePattern(this: object, base: unknown, pattern: string) {
                Object.assign(this, { base, pattern });
            }),
            StatusBarAlignment: { Right: 2 },
            window: {
                createOutputChannel: () => ({ onDidChangeLogLevel: addListener }),
                createStatusBarItem: () => ({ show: () => {} }),
                onDidChangeActiveTextEditor: addListener,
            },
            workspace: {
                createFileSystemWatcher: vi.fn((pattern: unknown) => ({ pattern })),
                getWorkspaceFolder: () => folder,
                isTrusted: true,
                onDidChangeWorkspaceFolders: addListener,
                onDidOpenTextDocument: addListener,
                textDocuments: [{ languageId: 'adblock', uri: { ...uri, fsPath: '/project/filter.txt' } }],
                workspaceFolders: [folder],
            },
        },
        LanguageClient: vi.fn(function LanguageClient(this: object) {
            Object.assign(this, {
                createDefaultErrorHandler: () => ({}),
                onNotification: addListener,
                start: async () => {},
            });
        }),
    };
});

vi.mock('vscode', () => h.vscode);
vi.mock('vscode-languageclient/node', () => ({ LanguageClient: h.LanguageClient, TransportKind: { ipc: 1 } }));

it('should watch the folders that are created when AGLint is installed', () => {
    activate({
        asAbsolutePath: (path: string) => path,
        extension: { packageJSON: {} },
        subscriptions: [],
    } as any);

    const [, , , clientOptions] = h.LanguageClient.mock.calls[0] as any[];
    const patterns = clientOptions.synchronize.fileEvents.map(({ pattern }: any) => pattern);
    expect(patterns).toEqual(expect.arrayContaining([
        { base: h.folder, pattern: expect.stringContaining('package.json') },
        { base: h.folder, pattern: 'node_modules' },
        // Only these change if node_modules already exists
        { base: '/project/node_modules', pattern: '@adguard' },
        { base: '/project/node_modules/@adguard', pattern: 'aglint' },
    ]));
});
