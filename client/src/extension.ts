import { join } from 'node:path';

import {
    AGLINT_PACKAGE_NAME,
    AGLINT_STATUS_NOTIFICATION,
    FileScheme,
    LOG_LEVEL_CHANGED_NOTIFICATION,
} from '@vscode-adblock-syntax/shared';
import {
    commands,
    type ExtensionContext,
    type LogOutputChannel,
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
import { type LanguageClientOptions } from 'vscode-languageclient/node';

import { AglintClient } from './aglint-client';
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
import { createOutputChannel } from './utils/output-channel';
import { type AglintStatus, parseStatusParams } from './utils/status-parser';
import { fileInFolder, getOuterMostWorkspaceFolder } from './workspace-folders';

const SERVER_PATH = join('server', 'out', 'server.js');

/**
 * Language client instance for the default workspace folder or untitled documents.
 * This is used when no specific workspace folder is available.
 */
let defaultClient: AglintClient | undefined;

/**
 * Map of language clients for each workspace folder.
 * This allows us to manage multiple clients for different folders in the workspace.
 */
const clients = new Map<string, AglintClient>();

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

    if (status.error !== undefined) {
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

    // Clients are only created for OUTERMOST folders
    const key = folder.uri.toString();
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
 * Starts a language client.
 *
 * @param client Client to start.
 */
function startClient(client: AglintClient): void {
    client.start().catch(() => {
        // The client logs the error, shows it to the user, and usually tries it again.
        // If it gives up, the next opened document gets a new client
    });
}

/**
 * Stops a language client that is not needed any more. Its output channel is kept, a new client can continue to use it.
 *
 * @param client Client to stop.
 */
function releaseClient(client: AglintClient | undefined): void {
    client?.release().catch(() => {
        // The client is not used any more, and it logs the error
    });
}

/**
 * Tells the server of a language client if the log level changes.
 *
 * @param client Language client.
 * @param outputChannel Output channel of the client.
 */
function watchLogLevel(client: AglintClient, outputChannel: LogOutputChannel): void {
    client.addResources(outputChannel.onDidChangeLogLevel((newLogLevel) => {
        const enableAglintDebug = shouldEnableAglintDebug(newLogLevel);
        client.sendNotification(LOG_LEVEL_CHANGED_NOTIFICATION, { enableAglintDebug }).catch(() => {
            // Ignore errors - server might not be ready yet
        });
    }));
}

/**
 * Creates a language client for a specific workspace folder.
 *
 * @param folder The workspace folder for which the client is created.
 * @param serverModule The path to the server module.
 * @param previousOutputChannel Output channel of the client that is replaced, if any.
 *
 * @returns A new language client for the specified folder.
 */
function createClientForFolder(
    folder: WorkspaceFolder,
    serverModule: string,
    previousOutputChannel?: LogOutputChannel,
): AglintClient {
    const rootFs = folder.uri.fsPath;

    // Create output channel - this makes the extension appear in "Developer: Set Log Level"
    const outputChannel = previousOutputChannel
        ?? createOutputChannel(`${CLIENT_NAME} (${folder.name})`);

    // VSCode's createFileSystemWatcher respects 'files.watcherExclude' by default,
    // but we also structure patterns to be explicit about what we want to watch.
    // In node_modules, we only need the folders of AGLint, see the last watchers.
    const fileWatchers = [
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
    ];

    const clientOptions: LanguageClientOptions = {
        documentSelector: [{ scheme: DOCUMENT_SCHEME, language: LANGUAGE_ID }],

        workspaceFolder: folder,
        // The library calls this at every start of the server, and the log level may change between them
        initializationOptions: () => ({
            workspaceFolder: { uri: folder.uri.toString(), name: folder.name },
            enableAglintDebug: shouldEnableAglintDebug(outputChannel.logLevel),
        }),

        outputChannel,

        synchronize: {
            fileEvents: fileWatchers,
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
    const client = new AglintClient(id, name, serverModule, clientOptions);
    client.addResources(...fileWatchers);

    client.onNotification(AGLINT_STATUS_NOTIFICATION, (params: unknown) => {
        updateStatusBarForFolder(folder, params);
    });

    watchLogLevel(client, outputChannel);

    return client;
}

/**
 * Default client creation for untitled documents or when no workspace folder is available.
 *
 * @param serverModule The path to the server module.
 */
function ensureDefaultClient(serverModule: string) {
    if (defaultClient && !defaultClient.hasFailed()) {
        return;
    }

    releaseClient(defaultClient);

    // Create output channel - this makes the extension appear in "Developer: Set Log Level"
    const outputChannel = defaultClient?.outputChannel
        ?? createOutputChannel(`${CLIENT_NAME} (untitled)`);

    const clientOptions: LanguageClientOptions = {
        documentSelector: [{ scheme: FileScheme.Untitled, language: LANGUAGE_ID }],
        progressOnInitialization: true,
        outputChannel,
        // The library calls this at every start of the server, and the log level may change between them
        initializationOptions: () => ({
            enableAglintDebug: shouldEnableAglintDebug(outputChannel.logLevel),
        }),
    };

    // Give the untitled client a unique ID too
    defaultClient = new AglintClient(
        `${CLIENT_ID}:untitled`,
        `${CLIENT_NAME} (untitled)`,
        serverModule,
        clientOptions,
    );
    watchLogLevel(defaultClient, outputChannel);
    startClient(defaultClient);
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

    const existingClient = clients.get(key);

    if (!existingClient || existingClient.hasFailed()) {
        releaseClient(existingClient);
        const client = createClientForFolder(mostOuterWorkspaceFolder, serverModule, existingClient?.outputChannel);
        clients.set(key, client);
        startClient(client);
    }
}

/**
 * Attaches listeners to workspace folder changes to manage clients.
 *
 * @param context Extension context.
 * @param serverModule The path to the server module.
 */
function attachWorkspaceFolderListeners(context: ExtensionContext, serverModule: string) {
    context.subscriptions.push(
        Workspace.onDidChangeWorkspaceFolders(() => {
            const outerKeys = new Set(Workspace.workspaceFolders?.map((folder) => {
                return getOuterMostWorkspaceFolder(folder).uri.toString();
            }));

            // Remove clients AND their stored status if their folder is removed, or if it is inside a new folder
            for (const [key, client] of clients) {
                if (!outerKeys.has(key)) {
                    clients.delete(key);
                    folderStatus.delete(key);
                    releaseClient(client);
                    client.outputChannel.dispose();
                }
            }

            // The OUTERMOST folder of the open documents may be another one now
            Workspace.textDocuments.forEach((doc) => didOpenTextDocument(doc, serverModule));
        }),

        // On editor change, render the last-known status of that folder (don’t reset blindly)
        Window.onDidChangeActiveTextEditor((editor) => {
            renderStatus(editor && getStatus(editor.document.uri));
        }),
    );
}

/**
 * Activates the AGLint integration: the status bar, the commands and the language clients.
 *
 * @param context The extension context.
 */
function activateAglint(context: ExtensionContext) {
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
    attachWorkspaceFolderListeners(context, serverModule);

    // Info (with the first available client)
    const anyClient = defaultClient ?? [...clients.values()][0];
    anyClient?.info?.(`AGLint client activated. Extension version: ${context.extension.packageJSON.version}`);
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

    // The server loads AGLint and its config from the workspace, i.e. it runs code from there.
    // VSCode activates the extension in Restricted Mode too, so we have to wait for the trust of the user.
    if (!Workspace.isTrusted) {
        context.subscriptions.push(
            Workspace.onDidGrantWorkspaceTrust(() => activateAglint(context)),
        );
        return;
    }

    activateAglint(context);
}

/**
 * Function called when the extension is deactivated.
 *
 * @returns A promise that resolves when every client is stopped, or could not be stopped.
 */
export async function deactivate(): Promise<void> {
    const allClients = [...clients.values()];

    if (defaultClient) {
        allClients.push(defaultClient);
    }

    await Promise.allSettled(allClients.map((client) => client.release()));
}
