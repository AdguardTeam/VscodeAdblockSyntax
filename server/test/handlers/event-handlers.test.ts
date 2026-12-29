/**
 * @file Tests for the event handlers.
 */

import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import type { ServerContext } from '../../src/context/server-context';
import { createRetryAglintLoading, pullSettings } from '../../src/handlers/configuration';
import { registerEventHandlers } from '../../src/handlers/event-handlers';
import { createMockConnection, createMockServerContext } from '../helpers';

vi.mock('../../src/handlers/configuration', () => ({
    createRetryAglintLoading: vi.fn(),
    pullSettings: vi.fn(),
}));

const retryAglintLoading = vi.fn();

/**
 * Register the event handlers.
 *
 * @param overrides Properties of the server context.
 *
 * @returns Mock connection that was called with the handlers.
 */
const registerHandlers = (overrides?: Partial<ServerContext>) => {
    const connection = {
        ...createMockConnection(),
        client: { register: vi.fn() },
        onCodeAction: vi.fn(),
        onDidChangeConfiguration: vi.fn(),
        onDidChangeWatchedFiles: vi.fn(),
        onInitialized: vi.fn(),
    };
    const documents = { onDidChangeContent: vi.fn(), onDidClose: vi.fn() } as any;

    registerEventHandlers(connection, documents, createMockServerContext(overrides));

    return connection;
};

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createRetryAglintLoading).mockReturnValue(retryAglintLoading as any);
});

describe('settings', () => {
    it.each([
        'onInitialized',
        'onDidChangeConfiguration',
    ])('should load AGLint again after %s only if it is incomplete', async (event) => {
        const [handler] = registerHandlers()[event].mock.calls[0];

        vi.mocked(pullSettings).mockResolvedValueOnce(false);
        await handler();
        expect(pullSettings).toHaveBeenCalledOnce();
        expect(retryAglintLoading).not.toHaveBeenCalled();

        vi.mocked(pullSettings).mockResolvedValueOnce(true);
        await handler();
        expect(retryAglintLoading).toHaveBeenCalledOnce();
    });
});

describe('watched files', () => {
    /**
     * Send a file change event to the server.
     *
     * @param uri URI of the changed file or folder.
     * @param overrides Properties of the server context. By default, AGLint could not be loaded before.
     */
    const changeFile = async (
        uri: string,
        overrides: Partial<ServerContext> = { aglintLoadingFailed: true },
    ): Promise<void> => {
        const [handler] = registerHandlers(overrides).onDidChangeWatchedFiles.mock.calls[0];
        await handler({ changes: [{ uri, type: 1 }] });
    };

    it.each([
        'file:///project/package.json',
        'file:///project/node_modules',
        'file:///project/node_modules/%40adguard',
        'file:///project/node_modules/@adguard/aglint',
    ])('should load AGLint again if %s changes', async (uri) => {
        await changeFile(uri);

        expect(retryAglintLoading).toHaveBeenCalledOnce();
    });

    it('should not load AGLint again if other files change', async () => {
        await changeFile('file:///project/filter.txt');

        expect(retryAglintLoading).not.toHaveBeenCalled();
    });

    it('should not lose a change during the loading, because it may be too late for that', async () => {
        await changeFile('file:///project/node_modules', { aglintLoading: true });

        expect(retryAglintLoading).toHaveBeenCalledOnce();
    });

    it('should not load AGLint again if it is already loaded', async () => {
        await changeFile('file:///project/package.json', {});

        expect(retryAglintLoading).not.toHaveBeenCalled();
    });
});
