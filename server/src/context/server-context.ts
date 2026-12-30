/**
 * @file Server context - centralized state management for the language server.
 */

import type { Connection, TextDocuments } from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';

import { OpenDocuments } from '../adapters/open-documents';
import { LintingCache } from '../linting/cache';
import type { ExtensionSettings } from '../settings';
import { defaultSettings } from '../settings';

import type { AglintContext } from './aglint-context';

/**
 * Centralized server context holding all shared state.
 */
export class ServerContext {
    /**
     * Language server connection.
     */
    public connection: Connection;

    /**
     * Text document manager.
     */
    public documents: TextDocuments<TextDocument>;

    /**
     * Open documents by their path.
     */
    public readonly openDocuments: OpenDocuments;

    /**
     * Whether the client supports workspace/configuration request.
     */
    public hasConfigurationCapability = false;

    /**
     * Whether the client supports workspace/workspaceFolders request.
     */
    public hasWorkspaceFolderCapability = false;

    /**
     * Root folder of the VSCode workspace.
     */
    public workspaceRoot: string | undefined;

    /**
     * Current extension settings.
     */
    public settings: ExtensionSettings = defaultSettings;

    /**
     * Initial debug mode from VSCode log level.
     */
    public initialDebugMode = false;

    /**
     * AGLint context instance, if initialized.
     */
    public aglintContext: AglintContext | undefined;

    /**
     * Flag to track if AGLint loading has failed.
     */
    public aglintLoadingFailed = false;

    /**
     * Flag to track if AGLint loading is currently in progress.
     */
    public aglintLoading = false;

    /**
     * URIs of the open documents whose last linting or fix failed.
     */
    public readonly failedDocuments = new Set<string>();

    /**
     * Last started linting of the open documents. Only its result is sent to the client.
     */
    public readonly latestLintings = new WeakMap<TextDocument, symbol>();

    /**
     * Flag to track if the user was told that AGLint is not installed.
     */
    public missingAglintReported = false;

    /**
     * Cache for linting results.
     */
    public lintingCache: LintingCache;

    /**
     * Functions that continue the requests that wait until AGLint is loaded.
     */
    private readonly loadingCallbacks: (() => void)[] = [];

    /**
     * Creates a new server context.
     *
     * @param connection Language server connection.
     * @param documents Text document manager.
     */
    constructor(connection: Connection, documents: TextDocuments<TextDocument>) {
        this.connection = connection;
        this.documents = documents;
        this.openDocuments = new OpenDocuments(documents);
        this.lintingCache = new LintingCache();
    }

    /**
     * Update the extension settings.
     *
     * @param settings New settings to apply.
     */
    public updateSettings(settings: ExtensionSettings): void {
        this.settings = settings;
    }

    /**
     * Update the initial debug mode flag.
     *
     * @param enabled Whether debug mode is enabled.
     */
    public updateInitialDebugMode(enabled: boolean): void {
        this.initialDebugMode = enabled;
    }

    /**
     * Update the AGLint context.
     *
     * @param context New AGLint context or undefined to clear.
     */
    public updateAglintContext(context: AglintContext | undefined): void {
        this.aglintContext = context;
    }

    /**
     * Set the AGLint loading state.
     *
     * @param loading Whether AGLint is currently loading.
     */
    public setAglintLoading(loading: boolean): void {
        this.aglintLoading = loading;

        if (!loading) {
            this.loadingCallbacks.splice(0).forEach((callback) => callback());
        }
    }

    /**
     * Wait until the current loading of AGLint succeeds or fails. It returns immediately if AGLint is not loading.
     */
    public async waitForAglintLoading(): Promise<void> {
        if (this.aglintLoading) {
            await new Promise<void>((resolve) => {
                this.loadingCallbacks.push(resolve);
            });
        }
    }

    /**
     * Set the AGLint loading failed state.
     *
     * @param failed Whether AGLint loading has failed.
     */
    public setAglintLoadingFailed(failed: boolean): void {
        this.aglintLoadingFailed = failed;
    }

    /**
     * Set whether the user was told that AGLint is not installed.
     *
     * @param reported Whether the user was told.
     */
    public setMissingAglintReported(reported: boolean): void {
        this.missingAglintReported = reported;
    }

    /**
     * Set the workspace root path.
     *
     * @param root Workspace root path or undefined.
     */
    public setWorkspaceRoot(root: string | undefined): void {
        this.workspaceRoot = root;
    }

    /**
     * Set whether the client supports configuration capability.
     *
     * @param hasCapability Whether the capability is supported.
     */
    public setConfigurationCapability(hasCapability: boolean): void {
        this.hasConfigurationCapability = hasCapability;
    }

    /**
     * Set whether the client supports workspace folder capability.
     *
     * @param hasCapability Whether the capability is supported.
     */
    public setWorkspaceFolderCapability(hasCapability: boolean): void {
        this.hasWorkspaceFolderCapability = hasCapability;
    }
}
