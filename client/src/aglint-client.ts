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
     * How many times the library asked what to do after the connection to the server was closed.
     */
    private closeCount = 0;

    /**
     * Whether the last start or restart failed, and the library does not try it again.
     */
    private isGivenUp = false;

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
        this.closeCount += 1;

        // Another client may have replaced this one
        const result = this.isReleased
            ? { action: CloseAction.DoNotRestart, handled: true }
            : await this.defaultErrorHandler.closed();

        this.isGivenUp = result.action === CloseAction.DoNotRestart;

        return result;
    }

    /**
     * Start the server. The library also calls this when it starts the server again.
     *
     * @throws If the server could not start.
     */
    public async start(): Promise<void> {
        const { closeCount } = this;

        try {
            await super.start();
        } catch (error: unknown) {
            // The library only decides about a restart if there was a connection to the server, see `handleClose`.
            // There is none, for example, if the process of the server cannot be created
            if (this.closeCount === closeCount) {
                this.isGivenUp = true;
            }

            throw error;
        }
    }

    /**
     * Check if the server of a started client does not run, and the library does not start it again.
     * The state {@link State.StartFailed} is not enough: the client can have it while the server is started again.
     *
     * @returns True if only a new client can start the server.
     */
    public hasFailed(): boolean {
        // After several write errors, the library stops the server without asking what to do
        return this.isGivenUp || this.state === State.Stopped;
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
     * If the server is still starting or cannot be stopped, the library terminates its process two seconds later.
     *
     * @throws If the server is still starting, or if it cannot be stopped.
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
