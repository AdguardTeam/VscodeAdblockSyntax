/**
 * @file Language client that knows if its server will not start any more, and cleans up after itself.
 */

import { type Disposable } from 'vscode';
import {
    CloseAction,
    type CloseHandlerResult,
    LanguageClient,
    type LanguageClientOptions,
    State,
    TransportKind,
} from 'vscode-languageclient/node';

/**
 * Language client of the AGLint language server.
 */
export class AglintClient extends LanguageClient {
    /**
     * Resources that are only used by this client, e.g. its file watchers.
     */
    private readonly resources: Disposable[] = [];

    /**
     * Default error handler of the library. It limits how many times the server is started again.
     */
    private readonly defaultErrorHandler = this.createDefaultErrorHandler();

    /**
     * What the library does since the server stopped the last time, or undefined if it has not stopped yet.
     */
    private closeAction: CloseAction | undefined;

    /**
     * Whether the client is not used any more.
     */
    private isReleased = false;

    /**
     * Creates a language client.
     *
     * @param id ID of the client.
     * @param name Name of the client.
     * @param serverModule Path to the server module.
     * @param clientOptions Client options.
     */
    constructor(id: string, name: string, serverModule: string, clientOptions: LanguageClientOptions) {
        super(
            id,
            name,
            {
                run: { module: serverModule, transport: TransportKind.ipc },
                debug: { module: serverModule, transport: TransportKind.ipc },
            },
            {
                ...clientOptions,
                errorHandler: {
                    error: (error, message, count) => this.defaultErrorHandler.error(error, message, count),
                    closed: () => this.handleClose(),
                },
            },
        );
    }

    /**
     * Decide if the server has to be started again after it stopped.
     *
     * @returns What the library has to do.
     */
    private async handleClose(): Promise<CloseHandlerResult> {
        // Another client may have replaced this one
        const result = this.isReleased
            ? { action: CloseAction.DoNotRestart, handled: true }
            : await this.defaultErrorHandler.closed();

        this.closeAction = result.action;

        return result;
    }

    /**
     * Check if the server does not run, and the library does not start it again. The state alone is not enough:
     * it can also be {@link State.StartFailed} while the library starts the server again.
     *
     * @returns True if only a new client can start the server.
     */
    public hasFailed(): boolean {
        // The library only decides about a restart if there was a connection to the server
        return this.closeAction === undefined
            ? this.state === State.StartFailed
            : this.closeAction === CloseAction.DoNotRestart;
    }

    /**
     * Add resources that have to be disposed together with the client.
     *
     * @param resources Resources that are only used by this client.
     */
    public addResources(...resources: Disposable[]): void {
        this.resources.push(...resources);
    }

    /**
     * Stop the server and dispose the resources of the client. The output channel is kept.
     *
     * @throws If the server is running, but it cannot be stopped.
     */
    public async release(): Promise<void> {
        this.isReleased = true;
        this.resources.splice(0).forEach((resource) => resource.dispose());

        // There is nothing to stop, and the library would throw an error
        if (!this.hasFailed()) {
            await this.stop();
        }
    }
}
