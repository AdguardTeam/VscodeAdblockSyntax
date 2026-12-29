import { join } from 'node:path';

import { AGLINT_PACKAGE_NAME, FileScheme } from '@vscode-adblock-syntax/shared';
import {
    commands,
    type ExtensionContext,
    RelativePattern,
    StatusBarAlignment,
    type StatusBarItem,
    type TextDocument,
    ThemeColor,
    type Uri,
    window as Window,
    workspace as Workspace,
    type WorkspaceFolder,
} from 'vscode';
import {
    LanguageClient,
    type LanguageClientOptions,
    type ServerOptions,
    TransportKind,
} from 'vscode-languageclient/node';

import {
    CLIENT_ID,
    CLIENT_NAME,
    CONFIG_FILE_NAMES,
    DOCUMENT_SCHEME,
    IGNORE_FILE_NAME,
    LANGUAGE_ID,
    SHOW_OUTPUT_COMMAND,
    STATUS_BAR_PRIORITY,
    SUPPORTED_FILE_EXTENSIONS,
} from './constants';
import { registerFixAllCommand } from './fix-all';
import { shouldEnableAglintDebug } from './utils/log-level';
import { type AglintStatus, parseStatusParams } from './utils/status-parser';
import { fileInFolder, getOuterMostWorkspaceFolder } from './workspace-folders';

const SERVER_PATH = join('server', 'out', 'server.js');

/**
 * Language client instance for the default workspace folder or untitled documents.
 * This is used when no specific workspace folder is available.
 */
let defaultClient: LanguageClient | undefined;

/**
 * Map of language clients for each workspace folder.
 * This allows us to manage multiple clients for different folders in the workspace.
 */
const clients = new Map<string, LanguageClient>();

/**
 * Status bar item to show the AGLint status.
 * This is shared across all workspace folders and updates based on the active editor's folder.
 */
let statusBarItem: StatusBarItem;

/**
 * Map of last-known status per OUTERMOST folder.
 * For example, if `project-1` is added to the workspace, but
 * `project-1/sub-project-1` is also added, then `project-1` is the OUTERMOST folder.
 *
 * Keys are the URI of the OUTERMOST folder.
 * Values are the last-known status for that folder.
 */
const folderStatus = new Map<string, AglintStatus>();

/**
 * Render the status bar from a stored status (or reset if none).
 *
 * @param status Status to render.
 */
function renderStatus(status: AglintStatus | undefined) {
    if (!status) {
        statusBarItem.backgroundColor = undefined;
        statusBarItem.text = 'AGLint';
        return;
    }

    if (status.error) {
        statusBarItem.backgroundColor = new ThemeColor('statusBarItem.warningBackground');
        statusBarItem.text = '$(warning) AGLint';
        return;
    }

    statusBarItem.backgroundColor = undefined;
    statusBarItem.text = status.aglintEnabled === false
        ? '$(debug-pause) AGLint'
        : 'AGLint';
}

/**
 * Get the last-known AGLint status for a file.
 *
 * @param uri URI of the file.
 *
 * @returns Status of the OUTERMOST folder of the file, or undefined if there is none.
 */
function getStatus(uri: Uri): AglintStatus | undefined {
    const folder = Workspace.getWorkspaceFolder(uri);
    return folder && folderStatus.get(getOuterMostWorkspaceFolder(folder).uri.toString());
}

/**
 * Update the status bar for a specific workspace folder.
 *
 * When user switches to a file in a different folder, this function is called to update the status bar
 * for the OUTERMOST folder of that workspace.
 *
 * @param folder Folder whose status we want to update.
 * @param params Parameters from the server notification, which may include error status or AGLint enabled state.
 */
function updateStatusBarForFolder(folder: WorkspaceFolder, params: unknown) {
    const status = parseStatusParams(params);

    // Store last-known status for the OUTERMOST folder of this client
    const outer = getOuterMostWorkspaceFolder(folder);
    const key = outer.uri.toString();
    folderStatus.set(key, status);

    // If active editor belongs to the same OUTERMOST folder, render immediately
    const activeUri = Window.activeTextEditor?.document?.uri;
    if (!activeUri) {
        return;
    }

    const activeFolder = Workspace.getWorkspaceFolder(activeUri);
    if (!activeFolder) {
        return;
    }

    const activeOuter = getOuterMostWorkspaceFolder(activeFolder);
    if (activeOuter.uri.toString() !== key) {
        // different folder: keep it stored for later
        return;
    }

    renderStatus(status);
}

/**
 * Creates a language client for a specific workspace folder.
 *
 * @param folder The workspace folder for which the client is created.
 * @param serverModule The path to the server module.
 *
 * @returns A new instance of LanguageClient for the specified folder.
 */
function createClientForFolder(folder: WorkspaceFolder, serverModule: string): LanguageClient {
    const serverOptions: ServerOptions = {
        run: { module: serverModule, transport: TransportKind.ipc },
        debug: { module: serverModule, transport: TransportKind.ipc },
    };

    const rootFs = folder.uri.fsPath;

    // Create output channel - this makes the extension appear in "Developer: Set Log Level"
    const outputChannel = Window.createOutputChannel(`${CLIENT_NAME} (${folder.name})`, { log: true });

    const clientOptions: LanguageClientOptions = {
        documentSelector: [{ scheme: DOCUMENT_SCHEME, language: LANGUAGE_ID }],

        workspaceFolder: folder,
        initializationOptions: {
            workspaceFolder: { uri: folder.uri.toString(), name: folder.name },
            enableAglintDebug: shouldEnableAglintDebug(outputChannel.logLevel),
        },

        outputChannel,

        synchronize: {
            // VSCode's createFileSystemWatcher respects 'files.watcherExclude' by default,
            // but we also structure patterns to be explicit about what we want to watch.
            // In node_modules, we only need the folders of AGLint, see the last watchers.
            fileEvents: [
                // Watch filter list files (but ignore changes, only watch create/delete)
                // Pattern avoids node_modules by using VSCode's default exclusions
                Workspace.createFileSystemWatcher(
                    new RelativePattern(
                        folder,
                        `**/*.{${Array.from(SUPPORTED_FILE_EXTENSIONS).join(',')}}`,
                    ),
                    false, // ignoreCreateEvents
                    true, // ignoreChangeEvents
                    false, // ignoreDeleteEvents
                ),
                // Watch AGLint config files at workspace root
                ...Array.from(CONFIG_FILE_NAMES).map((configName) => Workspace.createFileSystemWatcher(
                    new RelativePattern(folder, configName),
                )),
                // Watch AGLint config files in subdirectories (VSCode excludes node_modules by default)
                ...Array.from(CONFIG_FILE_NAMES).map((configName) => Workspace.createFileSystemWatcher(
                    new RelativePattern(folder, `*/${configName}`),
                )),
                // Watch .aglintignore file at workspace root
                Workspace.createFileSystemWatcher(new RelativePattern(folder, IGNORE_FILE_NAME)),
                // Watch .aglintignore in subdirectories
                Workspace.createFileSystemWatcher(new RelativePattern(folder, `*/${IGNORE_FILE_NAME}`)),
                // Watch package.json ONLY at workspace root for AGLint installation detection
                Workspace.createFileSystemWatcher(new RelativePattern(folder, 'package.json')),
                // Watch node_modules directory itself (creation/deletion) for package installation detection
                Workspace.createFileSystemWatcher(
                    new RelativePattern(folder, 'node_modules'),
                    false, // ignoreCreateEvents
                    false, // ignoreChangeEvents
                    false, // ignoreDeleteEvents
                ),
                // If node_modules already exists, only its content changes when AGLint is installed,
                // so watch the @adguard folder and the aglint folder in it.
                // VSCode does not exclude node_modules if the pattern has no path separators.
                ...AGLINT_PACKAGE_NAME.split('/').map((name, index, names) => Workspace.createFileSystemWatcher(
                    new RelativePattern(join(rootFs, 'node_modules', ...names.slice(0, index)), name),
                )),
            ],
        },

        middleware: {
            didOpen: (doc, next) => {
                if (fileInFolder(doc.uri.fsPath, rootFs)) {
                    return next(doc);
                }

                return Promise.resolve();
            },
            didChange: (change, next) => {
                if (fileInFolder(change.document.uri.fsPath, rootFs)) {
                    return next(change);
                }

                return Promise.resolve();
            },
            willSave: (e, next) => {
                if (fileInFolder(e.document.uri.fsPath, rootFs)) {
                    return next(e);
                }

                return Promise.resolve();
            },
            willSaveWaitUntil: async (e, next) => {
                if (fileInFolder(e.document.uri.fsPath, rootFs)) {
                    return next(e);
                }

                return Promise.resolve([]);
            },
            didSave: (doc, next) => {
                if (fileInFolder(doc.uri.fsPath, rootFs)) {
                    return next(doc);
                }

                return Promise.resolve();
            },
            didClose: (doc, next) => {
                if (fileInFolder(doc.uri.fsPath, rootFs)) {
                    return next(doc);
                }

                return Promise.resolve();
            },
        },

        progressOnInitialization: true,
    };

    const id = `${CLIENT_ID}:${folder.uri.toString()}`;
    const name = `${CLIENT_NAME} (${folder.name})`;
    const client = new LanguageClient(id, name, serverOptions, clientOptions);

    client.onNotification('aglint/status', (params: unknown) => {
        updateStatusBarForFolder(folder, params);
    });

    // Listen for log level changes and notify the server
    outputChannel.onDidChangeLogLevel((newLogLevel) => {
        const enableDebug = shouldEnableAglintDebug(newLogLevel);
        // Send notification to server about log level change
        client.sendNotification('client/logLevelChanged', { enableAglintDebug: enableDebug }).catch(() => {
            // Ignore errors - server might not be ready yet
        });
    });

    return client;
}

/**
 * Default client creation for untitled documents or when no workspace folder is available.
 *
 * @param serverModule The path to the server module.
 */
function ensureDefaultClient(serverModule: string) {
    if (defaultClient) {
        return;
    }

    const serverOptions: ServerOptions = {
        run: { module: serverModule, transport: TransportKind.ipc },
        debug: { module: serverModule, transport: TransportKind.ipc },
    };

    // Create output channel - this makes the extension appear in "Developer: Set Log Level"
    const outputChannel = Window.createOutputChannel(`${CLIENT_NAME} (untitled)`, { log: true });

    const clientOptions: LanguageClientOptions = {
        documentSelector: [{ scheme: FileScheme.Untitled, language: LANGUAGE_ID }],
        progressOnInitialization: true,
        outputChannel,
        initializationOptions: {
            enableAglintDebug: shouldEnableAglintDebug(outputChannel.logLevel),
        },
    };

    // Give the untitled client a unique ID too
    defaultClient = new LanguageClient(
        `${CLIENT_ID}:untitled`,
        `${CLIENT_NAME} (untitled)`,
        serverOptions,
        clientOptions,
    );

    // Listen for log level changes and notify the server
    outputChannel.onDidChangeLogLevel((newLogLevel) => {
        const enableDebug = shouldEnableAglintDebug(newLogLevel);
        // Send notification to server about log level change
        defaultClient?.sendNotification('client/logLevelChanged', { enableAglintDebug: enableDebug }).catch(() => {
            // Ignore errors - server might not be ready yet
        });
    });

    defaultClient.start();
}

/**
 * When a text document is opened, we make sure to create or use an existing client for the folder.
 *
 * @param document The opened text document.
 * @param serverModule The path to the server module.
 */
function didOpenTextDocument(document: TextDocument, serverModule: string): void {
    // Only handle documents with the specific language ID and schemes
    if (
        document.languageId !== LANGUAGE_ID
        || (document.uri.scheme !== FileScheme.File && document.uri.scheme !== FileScheme.Untitled)
    ) {
        return;
    }

    const { uri } = document;

    if (uri.scheme === FileScheme.Untitled) {
        ensureDefaultClient(serverModule);
        return;
    }

    const workspaceFolder = Workspace.getWorkspaceFolder(uri);
    if (!workspaceFolder) {
        return;
    }

    const mostOuterWorkspaceFolder = getOuterMostWorkspaceFolder(workspaceFolder);
    const key = mostOuterWorkspaceFolder.uri.toString();

    if (!clients.has(key)) {
        const client = createClientForFolder(mostOuterWorkspaceFolder, serverModule);
        client.start();
        clients.set(key, client);
    }
}

/**
 * Attaches listeners to workspace folder changes to manage clients.
 *
 * @param context Extension context.
 */
function attachWorkspaceFolderListeners(context: ExtensionContext) {
    // Remove clients AND their stored status when folders are removed
    context.subscriptions.push(
        Workspace.onDidChangeWorkspaceFolders((event) => {
            for (const folder of event.removed) {
                const outer = getOuterMostWorkspaceFolder(folder);
                const outerKey = outer.uri.toString();
                folderStatus.delete(outerKey);

                const key = folder.uri.toString();
                const client = clients.get(key);
                if (client) {
                    clients.delete(key);
                    client.stop();
                }
            }
        }),

        // On editor change, render the last-known status of that folder (don’t reset blindly)
        Window.onDidChangeActiveTextEditor((editor) => {
            renderStatus(editor && getStatus(editor.document.uri));
        }),
    );
}

/**
 * Activates the extension.
 *
 * @param context The extension context.
 */
export function activate(context: ExtensionContext) {
    const isVirtualWorkspace = Workspace.workspaceFolders
        && Workspace.workspaceFolders.every((f) => f.uri.scheme !== FileScheme.File);

    if (isVirtualWorkspace) {
        Window.showWarningMessage(
            // eslint-disable-next-line max-len
            'AGLint does not support virtual workspaces, since it requires access to the filesystem via Node.js FS API. Only syntax highlighting will be available here.',
        );
        return;
    }

    const serverModule = context.asAbsolutePath(join(SERVER_PATH));

    // Status bar
    statusBarItem = Window.createStatusBarItem(StatusBarAlignment.Right, STATUS_BAR_PRIORITY);
    statusBarItem.name = 'AGLint';
    statusBarItem.text = 'AGLint';
    statusBarItem.tooltip = 'Show AGLint output channel to see more information';

    // Add command to show AGLint debug console
    statusBarItem.command = { title: 'Open AGLint Output', command: SHOW_OUTPUT_COMMAND };
    statusBarItem.show();

    context.subscriptions.push(
        statusBarItem,
        registerFixAllCommand(getStatus),
        // Without a URI, it shows the output for the active document
        commands.registerCommand(SHOW_OUTPUT_COMMAND, (documentUri?: Uri) => {
            const uri = documentUri ?? Window.activeTextEditor?.document?.uri;
            if (uri) {
                const folder = Workspace.getWorkspaceFolder(uri);
                if (folder) {
                    const outer = getOuterMostWorkspaceFolder(folder);
                    const key = outer.uri.toString();
                    const clientForFolder = clients.get(key)
                        // fall back to client created with the exact (non-outer) key
                        ?? clients.get(folder.uri.toString());
                    clientForFolder?.outputChannel.show();
                    return;
                }
            }
            const firstClient = defaultClient ?? [...clients.values()][0];
            firstClient?.outputChannel.show();
        }),
    );

    // Handle already opened documents
    Workspace.textDocuments.forEach((doc) => didOpenTextDocument(doc, serverModule));

    // Handle newly opened documents
    context.subscriptions.push(
        Workspace.onDidOpenTextDocument((doc) => didOpenTextDocument(doc, serverModule)),
    );

    // Handle workspace changes and editor changes
    attachWorkspaceFolderListeners(context);

    // Info (with the first available client)
    const anyClient = defaultClient ?? [...clients.values()][0];
    anyClient?.info?.(`AGLint client activated. Extension version: ${context.extension.packageJSON.version}`);
}

/**
 * Function called when the extension is deactivated.
 *
 * @returns An array of promises that resolves when all clients are stopped.
 */
export function deactivate(): Thenable<void> | undefined {
    const promises: Thenable<void>[] = [];

    if (defaultClient) {
        promises.push(defaultClient.stop());
    }

    for (const client of clients.values()) {
        promises.push(client.stop());
    }

    return Promise.all(promises).then(() => undefined);
}
