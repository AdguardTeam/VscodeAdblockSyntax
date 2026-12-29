/**
 * @file Tests for configuration and settings management.
 */

import { join } from 'node:path';

import { AGLINT_STATUS_NOTIFICATION } from '@vscode-adblock-syntax/shared';
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { MessageType, ShowMessageNotification } from 'vscode-languageserver/node';

import { AglintContext } from '../../src/context/aglint-context';
import { createRetryAglintLoading, pullSettings } from '../../src/handlers/configuration';
import * as lintingOperations from '../../src/linting/orchestration';
import { findInstallationProblem, findMissingAglint, hasSupportedAglint } from '../../src/loaders/aglint';
import { defaultSettings } from '../../src/settings';
import { createMockConnection, createMockServerContext } from '../helpers';

// Mock the linting operations
vi.mock('../../src/linting/orchestration', () => ({
    refreshLinter: vi.fn(),
    removeAllDiagnostics: vi.fn(),
}));

// Mock the AGLint loader
vi.mock('../../src/loaders/aglint', () => ({
    findInstallationProblem: vi.fn(),
    findMissingAglint: vi.fn(),
    hasSupportedAglint: vi.fn(),
}));

// Mock AglintContext
vi.mock('../../src/context/aglint-context', () => ({
    AglintContext: {
        create: vi.fn(),
    },
}));

/**
 * Settings that turn on both AGLint and its cache.
 */
const ENABLED_SETTINGS = { enableAglint: true, enableInMemoryAglintCache: true };

describe('pullSettings', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe('settings retrieval', () => {
        it('should fetch settings from workspace when capability is available', async () => {
            const context = createMockServerContext();
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(connection.workspace.getConfiguration).toHaveBeenCalledWith({
                scopeUri: 'file:///test/workspace',
                section: 'adblock',
            });
            expect(context.settings).toEqual(ENABLED_SETTINGS);
        });

        it('should use default settings when no capability', async () => {
            const context = createMockServerContext();
            context.hasConfigurationCapability = false;
            const connection = createMockConnection();

            await pullSettings(context, connection);

            expect(connection.workspace.getConfiguration).not.toHaveBeenCalled();
            expect(context.settings).toEqual(defaultSettings);
        });

        it('should use default settings when getConfiguration returns null', async () => {
            const context = createMockServerContext();
            const connection = createMockConnection();
            connection.workspace.getConfiguration.mockResolvedValue(null);

            await pullSettings(context, connection);

            expect(context.settings).toEqual(defaultSettings);
        });

        it.each([
            { received: {}, expected: defaultSettings },
            {
                received: { enableInMemoryAglintCache: true },
                expected: { ...defaultSettings, enableInMemoryAglintCache: true },
            },
            {
                received: { enableAglint: false },
                expected: { ...defaultSettings, enableAglint: false },
            },
        ])('should use default values for the settings missing from $received', async ({ received, expected }) => {
            const context = createMockServerContext();
            const connection = createMockConnection();
            connection.workspace.getConfiguration.mockResolvedValue(received);

            await pullSettings(context, connection);

            expect(context.settings).toEqual(expected);
        });

        it('should handle workspace root without file URI', async () => {
            const context = createMockServerContext();
            context.workspaceRoot = undefined;
            const connection = createMockConnection();

            await pullSettings(context, connection);

            expect(connection.workspace.getConfiguration).toHaveBeenCalledWith({
                scopeUri: undefined,
                section: 'adblock',
            });
        });
    });

    describe('cache management', () => {
        it('should clear cache when caching is disabled', async () => {
            const context = createMockServerContext();
            context.settings.enableInMemoryAglintCache = true;
            context.aglintContext = {} as any; // Already initialized
            const connection = createMockConnection();

            const mockSettings = { enableAglint: true, enableInMemoryAglintCache: false };
            connection.workspace.getConfiguration.mockResolvedValue(mockSettings);

            const clearSpy = vi.spyOn(context.lintingCache, 'clear');

            await pullSettings(context, connection);

            expect(clearSpy).toHaveBeenCalledOnce();
            expect(connection.console.info).toHaveBeenCalledExactlyOnceWith(
                '[lsp] In-memory linting cache disabled',
            );
        });

        it('should not clear cache when it was already disabled', async () => {
            const context = createMockServerContext();
            context.settings.enableInMemoryAglintCache = false;
            context.aglintContext = {} as any;
            const connection = createMockConnection();

            const mockSettings = { enableAglint: true, enableInMemoryAglintCache: false };
            connection.workspace.getConfiguration.mockResolvedValue(mockSettings);

            const clearSpy = vi.spyOn(context.lintingCache, 'clear');

            await pullSettings(context, connection);

            expect(clearSpy).not.toHaveBeenCalled();
        });

        it('should log when cache is enabled', async () => {
            const context = createMockServerContext();
            context.settings.enableInMemoryAglintCache = false;
            context.aglintContext = {} as any;
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(connection.console.info).toHaveBeenCalledWith(
                '[lsp] In-memory linting cache enabled',
            );
        });
    });

    describe('AGLint enable/disable', () => {
        it('should send status notification when settings change', async () => {
            const context = createMockServerContext();
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(connection.sendNotification).toHaveBeenCalledWith(AGLINT_STATUS_NOTIFICATION, {
                aglintEnabled: true,
            });
        });

        it('should remove diagnostics and return early when AGLint is disabled', async () => {
            const context = createMockServerContext();
            const connection = createMockConnection();

            const mockSettings = { enableAglint: false, enableInMemoryAglintCache: true };
            connection.workspace.getConfiguration.mockResolvedValue(mockSettings);

            await pullSettings(context, connection);

            expect(lintingOperations.removeAllDiagnostics).toHaveBeenCalledWith(
                context.documents,
                connection,
            );
            expect(connection.console.debug).toHaveBeenCalledWith('[lsp] AGLint is disabled');
            expect(lintingOperations.refreshLinter).not.toHaveBeenCalled();
        });

        it('should log when AGLint is enabled', async () => {
            const context = createMockServerContext();
            context.aglintContext = {} as any; // Already initialized
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(connection.console.debug).toHaveBeenCalledWith('[lsp] AGLint integration is enabled');
        });
    });

    describe('AGLint context initialization', () => {
        it('should initialize AGLint context when not already initialized', async () => {
            const context = createMockServerContext();
            const connection = createMockConnection();
            const mockAglintContext = { initialized: true };

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);
            vi.mocked(AglintContext.create).mockResolvedValue(mockAglintContext as any);

            await pullSettings(context, connection);

            expect(AglintContext.create).toHaveBeenCalledWith(
                connection,
                context.openDocuments,
                context.workspaceRoot,
                context.initialDebugMode,
            );
            expect(context.aglintContext).toBe(mockAglintContext);
            expect(lintingOperations.refreshLinter).toHaveBeenCalledWith(context, connection);
        });

        it('should not initialize if already initialized', async () => {
            const context = createMockServerContext();
            context.aglintContext = { existing: true } as any;
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(AglintContext.create).not.toHaveBeenCalled();
        });

        it('should not initialize if loading failed', async () => {
            const context = createMockServerContext();
            context.aglintLoadingFailed = true;
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(AglintContext.create).not.toHaveBeenCalled();
        });

        it('should not initialize if already loading', async () => {
            const context = createMockServerContext();
            context.aglintLoading = true;
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(AglintContext.create).not.toHaveBeenCalled();
        });

        it('should return early if workspace root is not defined', async () => {
            const context = createMockServerContext();
            context.workspaceRoot = undefined;
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(connection.console.error).toHaveBeenCalledWith('[lsp] Workspace root is not defined');
            expect(lintingOperations.removeAllDiagnostics).toHaveBeenCalledWith(
                context.documents,
                connection,
            );
            expect(AglintContext.create).not.toHaveBeenCalled();
        });

        it('should set loading flag during initialization', async () => {
            const context = createMockServerContext();
            const connection = createMockConnection();
            let loadingDuringCreate = false;

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            vi.mocked(AglintContext.create).mockImplementation(async () => {
                loadingDuringCreate = context.aglintLoading;
                return { initialized: true } as any;
            });

            await pullSettings(context, connection);

            expect(loadingDuringCreate).toBe(true);
            expect(context.aglintLoading).toBe(false); // Cleared after
        });

        it('should log the error if the initialization throws', async () => {
            const connection = createMockConnection();
            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);
            vi.mocked(AglintContext.create).mockRejectedValue(new Error('Init failed'));

            await pullSettings(createMockServerContext(), connection);

            expect(connection.console.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Init failed'));
        });

        it.each([
            ['returns nothing', async () => undefined],
            ['throws', async () => { throw new Error('Init failed'); }],
        ])('should report the failure if the initialization %s', async (_, create) => {
            const context = createMockServerContext();
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            vi.mocked(AglintContext.create).mockImplementation(create);

            await pullSettings(context, connection);

            expect(context.aglintLoading).toBe(false);
            expect(context.aglintLoadingFailed).toBe(true);
            expect(connection.console.info).toHaveBeenCalledWith(
                '[lsp] AGLint loading failed. Will retry when package.json or node_modules changes.',
            );
            expect(lintingOperations.removeAllDiagnostics).toHaveBeenCalledWith(
                context.documents,
                connection,
            );
            expect(connection.sendNotification).toHaveBeenLastCalledWith(AGLINT_STATUS_NOTIFICATION, {
                error: 'AGLint could not be loaded',
            });
        });

        it('should send the loading error again if the settings change after the failure', async () => {
            const context = createMockServerContext({ aglintLoadingFailed: true });
            const connection = createMockConnection();
            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(connection.sendNotification.mock.calls).toEqual([
                [AGLINT_STATUS_NOTIFICATION, { aglintEnabled: true }],
                [AGLINT_STATUS_NOTIFICATION, { error: 'AGLint could not be loaded' }],
            ]);
        });

        it('should not send the loading error if the user disables AGLint during the loading', async () => {
            const context = createMockServerContext();
            const connection = createMockConnection();
            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);
            vi.mocked(AglintContext.create).mockImplementation(async () => {
                connection.workspace.getConfiguration.mockResolvedValue({ ...ENABLED_SETTINGS, enableAglint: false });
                await pullSettings(context, connection);
                return undefined;
            });

            await pullSettings(context, connection);

            expect(context.aglintLoadingFailed).toBe(true);
            expect(connection.sendNotification.mock.calls).toEqual([
                [AGLINT_STATUS_NOTIFICATION, { aglintEnabled: true }],
                [AGLINT_STATUS_NOTIFICATION, { aglintEnabled: false }],
            ]);
        });

        it('should not send an error if AGLint is loaded', async () => {
            const context = createMockServerContext();
            context.failedDocuments.add('file:///test/workspace/a.txt');
            const connection = createMockConnection();
            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);
            vi.mocked(AglintContext.create).mockResolvedValue({ initialized: true } as any);

            await pullSettings(context, connection);

            expect(connection.sendNotification).toHaveBeenCalledExactlyOnceWith(AGLINT_STATUS_NOTIFICATION, {
                aglintEnabled: true,
            });
            expect(context.failedDocuments.size).toBe(0);
        });
    });

    describe('loading after a failure', () => {
        it('should only load AGLint again after it is disabled and enabled', async () => {
            const context = createMockServerContext();
            const connection = createMockConnection();
            const change = async (enableAglint: boolean): Promise<void> => {
                connection.workspace.getConfiguration.mockResolvedValue({ enableAglint });
                await pullSettings(context, connection);
            };
            vi.mocked(AglintContext.create).mockResolvedValueOnce(undefined);

            await change(true);
            await change(true);
            await change(false);
            expect(AglintContext.create).toHaveBeenCalledTimes(1);

            // E.g. a global AGLint was installed
            vi.mocked(AglintContext.create).mockResolvedValueOnce({} as any);
            await change(true);
            expect(AglintContext.create).toHaveBeenCalledTimes(2);
            expect(context.aglintContext).toBeTruthy();
            expect(context.aglintLoadingFailed).toBe(false);
        });

        it('should not load an incomplete AGLint, also after it is disabled and enabled', async () => {
            const context = createMockServerContext();
            const connection = createMockConnection();
            const change = (enableAglint: boolean): Promise<boolean> => {
                connection.workspace.getConfiguration.mockResolvedValue({ enableAglint });
                return pullSettings(context, connection);
            };
            vi.mocked(findInstallationProblem)
                .mockResolvedValueOnce('no package.json')
                .mockResolvedValueOnce('no dependency');

            expect(await change(true)).toBe(true);
            expect(context.aglintLoadingFailed).toBe(true);
            expect(lintingOperations.removeAllDiagnostics).toHaveBeenCalledOnce();

            expect(await change(false)).toBe(false);
            expect(await change(true)).toBe(true);
            expect(findInstallationProblem).toHaveBeenCalledTimes(2);
            expect(findInstallationProblem).toHaveBeenCalledWith('/test/workspace');
            expect(AglintContext.create).not.toHaveBeenCalled();
            expect(findMissingAglint).not.toHaveBeenCalled();
            expect(lintingOperations.refreshLinter).not.toHaveBeenCalled();
        });

        it.each([
            ['is loaded', {}],
            ['cannot be loaded', undefined],
        ])('should not ask for another loading if AGLint is complete, and it %s', async (_, aglintContext) => {
            vi.mocked(AglintContext.create).mockResolvedValueOnce(aglintContext as any);

            expect(await pullSettings(createMockServerContext(), createMockConnection())).toBe(false);
        });

        it.each([
            ['before the loading', true],
            ['only during the loading', false],
        ])('should only ask to reload the window if AGLint was installed %s', async (_, isInstalled) => {
            const connection = createMockConnection();
            vi.mocked(hasSupportedAglint).mockReturnValue(isInstalled);
            vi.mocked(AglintContext.create).mockImplementationOnce(async () => {
                vi.mocked(hasSupportedAglint).mockReturnValue(true);
                return undefined;
            });

            await pullSettings(createMockServerContext(), connection);

            expect(connection.console.error.mock.calls).toEqual(isInstalled ? [[
                '[lsp] AGLint is installed, but it could not be loaded. Reloading the window may help.',
            ]] : []);
        });
    });

    describe('message about the missing AGLint', () => {
        /**
         * Get the messages that were shown to the user.
         *
         * @param connection Mock connection.
         *
         * @returns Parameters of the messages.
         */
        const getMessages = (connection: ReturnType<typeof createMockConnection>): unknown[] => (
            connection.sendNotification.mock.calls
                .filter(([type]: [unknown]) => type === ShowMessageNotification.type)
                .map(([, params]: [unknown, unknown]) => params)
        );

        beforeEach(() => {
            vi.mocked(AglintContext.create).mockResolvedValue(undefined);
            vi.mocked(findMissingAglint).mockResolvedValue({
                folder: '/test/workspace',
                installCommand: 'pnpm install',
            });
        });

        it('should tell the user how to install AGLint, but only once', async () => {
            const context = createMockServerContext();
            const connection = createMockConnection();

            await pullSettings(context, connection);
            // E.g. package.json changed
            context.setAglintLoadingFailed(false);
            await pullSettings(context, connection);

            expect(AglintContext.create).toHaveBeenCalledTimes(2);
            expect(findMissingAglint).toHaveBeenCalledExactlyOnceWith('/test/workspace');
            expect(getMessages(connection)).toEqual([{
                type: MessageType.Warning,
                message: "AGLint is listed in package.json, but not installed. Run 'pnpm install' to enable linting.",
            }]);
        });

        it('should tell the user when AGLint is added to package.json later', async () => {
            const context = createMockServerContext();
            const connection = createMockConnection();
            vi.mocked(findMissingAglint).mockResolvedValueOnce(undefined);

            await pullSettings(context, connection);
            expect(getMessages(connection)).toHaveLength(0);

            context.setAglintLoadingFailed(false);
            await pullSettings(context, connection);
            expect(getMessages(connection)).toHaveLength(1);
        });

        it('should tell where to install AGLint if it is listed in a folder above the workspace', async () => {
            const connection = createMockConnection();
            vi.mocked(findMissingAglint).mockResolvedValue({ folder: '/test', installCommand: 'pnpm install' });

            await pullSettings(createMockServerContext(), connection);

            expect(getMessages(connection)).toEqual([{
                type: MessageType.Warning,
                message: `AGLint is listed in ${join('/test', 'package.json')}, but not installed. `
                    + "Run 'pnpm install' there, then reload the window to enable linting.",
            }]);
        });

        it.each([
            ['AGLint is loading', AglintContext.create],
            ['the package.json files are read', findMissingAglint],
        ])('should show no message if the user disables AGLint while %s', async (_, slowFunction) => {
            const context = createMockServerContext();
            const connection = createMockConnection();
            const missingAglint = { folder: '/test/workspace', installCommand: 'pnpm install' };
            connection.workspace.getConfiguration.mockResolvedValueOnce({ enableAglint: true });
            vi.mocked<(...args: any[]) => Promise<any>>(slowFunction).mockImplementationOnce(async () => {
                connection.workspace.getConfiguration.mockResolvedValueOnce({ enableAglint: false });
                await pullSettings(context, connection);

                return slowFunction === findMissingAglint ? missingAglint : undefined;
            });

            await pullSettings(context, connection);
            expect(getMessages(connection)).toHaveLength(0);

            // The message is not lost if AGLint is enabled again
            connection.workspace.getConfiguration.mockResolvedValueOnce({ enableAglint: true });
            await pullSettings(context, connection);
            expect(getMessages(connection)).toHaveLength(1);
        });

        it('should show no message if AGLint is loaded or disabled', async () => {
            const connection = createMockConnection();
            vi.mocked(AglintContext.create).mockResolvedValue({} as any);
            await pullSettings(createMockServerContext(), connection);

            vi.mocked(AglintContext.create).mockResolvedValue(undefined);
            connection.workspace.getConfiguration.mockResolvedValue({ enableAglint: false });
            await pullSettings(createMockServerContext(), connection);

            expect(findMissingAglint).not.toHaveBeenCalled();
            expect(getMessages(connection)).toHaveLength(0);
        });
    });

    describe('optimization - skip unnecessary work', () => {
        it('should skip refresh when nothing changed and AGLint is initialized', async () => {
            const context = createMockServerContext();
            context.aglintContext = { existing: true } as any;
            context.settings.enableAglint = true;
            context.settings.enableInMemoryAglintCache = true;
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            // Should return early without calling refreshLinter
            expect(lintingOperations.refreshLinter).not.toHaveBeenCalled();
        });

        it('should skip refresh when nothing changed and loading failed', async () => {
            const context = createMockServerContext();
            context.aglintLoadingFailed = true;
            context.settings.enableAglint = true;
            context.settings.enableInMemoryAglintCache = true;
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(lintingOperations.refreshLinter).not.toHaveBeenCalled();
        });

        it('should refresh when enableAglint changes', async () => {
            const context = createMockServerContext();
            context.aglintContext = { existing: true } as any;
            context.settings.enableAglint = false; // Was disabled
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(lintingOperations.refreshLinter).toHaveBeenCalled();
        });

        it('should refresh when cache setting changes', async () => {
            const context = createMockServerContext();
            context.aglintContext = { existing: true } as any;
            context.settings.enableAglint = true;
            context.settings.enableInMemoryAglintCache = false; // Was disabled
            const connection = createMockConnection();

            connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);

            await pullSettings(context, connection);

            expect(lintingOperations.refreshLinter).toHaveBeenCalled();
        });
    });
});

describe('createRetryAglintLoading', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(findInstallationProblem).mockResolvedValue(undefined);
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('should wait until AGLint is complete, but load it only once', async () => {
        const context = createMockServerContext({ aglintLoadingFailed: true });
        const connection = createMockConnection();
        vi.mocked(AglintContext.create).mockResolvedValue({} as any);
        vi.mocked(findInstallationProblem)
            .mockResolvedValueOnce('no package.json')
            .mockResolvedValueOnce('no dependency');

        createRetryAglintLoading(context, connection)();
        // The tries are after 2, 6 and 14 seconds
        await vi.advanceTimersByTimeAsync(13_999);
        expect(findInstallationProblem).toHaveBeenCalledTimes(2);
        expect(AglintContext.create).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        expect(AglintContext.create).toHaveBeenCalledOnce();

        await vi.runAllTimersAsync();
        expect(findInstallationProblem).toHaveBeenCalledTimes(3);
        expect(AglintContext.create).toHaveBeenCalledOnce();
    });

    it('should wait for the current loading, and only load AGLint again if that fails', async () => {
        const context = createMockServerContext({ aglintLoading: true });
        vi.mocked(AglintContext.create).mockResolvedValue({} as any);
        const retryFn = createRetryAglintLoading(context, createMockConnection());

        retryFn();
        await vi.advanceTimersByTimeAsync(2000);
        context.setAglintLoading(false);
        await vi.runAllTimersAsync();
        expect(findInstallationProblem).not.toHaveBeenCalled();

        context.setAglintLoading(true);
        retryFn();
        await vi.advanceTimersByTimeAsync(2000);
        expect(findInstallationProblem).not.toHaveBeenCalled();

        context.setAglintLoading(false);
        context.setAglintLoadingFailed(true);
        await vi.advanceTimersByTimeAsync(2000);
        expect(AglintContext.create).toHaveBeenCalledOnce();
    });

    it.each([
        ['loaded', { aglintLoadingFailed: false }],
        ['disabled', { settings: { ...defaultSettings, enableAglint: false } }],
    ])('should not try the loading if AGLint is already %s', async (_, changes) => {
        const context = createMockServerContext({ aglintLoadingFailed: true });
        const connection = createMockConnection();

        createRetryAglintLoading(context, connection)();
        Object.assign(context, changes);
        await vi.advanceTimersByTimeAsync(2000);

        expect(vi.getTimerCount()).toBe(0);
        expect(connection.workspace.getConfiguration).not.toHaveBeenCalled();
    });

    describe('last try', () => {
        /**
         * Try the loading until the last try.
         *
         * @returns Mock connection, and the function that starts the tries again.
         */
        const runAllTries = async () => {
            const connection = createMockConnection();
            const retryFn = createRetryAglintLoading(
                createMockServerContext({ aglintLoadingFailed: true }),
                connection,
            );
            const start = Date.now();
            vi.mocked(findInstallationProblem).mockResolvedValue('the problem');

            retryFn();
            await vi.advanceTimersByTimeAsync(361_999);
            expect(findInstallationProblem).toHaveBeenCalledTimes(9);
            expect(AglintContext.create).not.toHaveBeenCalled();
            expect(connection.console.error).not.toHaveBeenCalled();

            await vi.runAllTimersAsync();
            expect(findInstallationProblem).toHaveBeenCalledTimes(10);
            expect(Date.now() - start).toBe(362_000);

            return { connection, retryFn };
        };

        it('should not load an incomplete AGLint, but a new change should start the tries again', async () => {
            vi.mocked(hasSupportedAglint).mockReturnValue(true);

            const { connection, retryFn } = await runAllTries();
            expect(connection.console.error).toHaveBeenCalledExactlyOnceWith(
                '[lsp] AGLint is installed, but it cannot be loaded: the problem',
            );

            retryFn();
            await vi.advanceTimersByTimeAsync(2000);
            expect(findInstallationProblem).toHaveBeenCalledTimes(11);
            expect(vi.getTimerCount()).toBe(1);
            expect(AglintContext.create).not.toHaveBeenCalled();
        });

        it('should load the global AGLint if only an empty folder is left', async () => {
            vi.mocked(hasSupportedAglint).mockReturnValue(false);
            vi.mocked(AglintContext.create).mockResolvedValue({} as any);

            await runAllTries();

            expect(AglintContext.create).toHaveBeenCalledOnce();
            expect(lintingOperations.refreshLinter).toHaveBeenCalledOnce();
        });

        it('should tell that AGLint is not installed if there is no global one either', async () => {
            vi.mocked(hasSupportedAglint).mockReturnValue(false);
            vi.mocked(AglintContext.create).mockResolvedValue(undefined);
            vi.mocked(findMissingAglint).mockResolvedValueOnce({ folder: '/test', installCommand: 'npm install' });

            const { connection } = await runAllTries();

            expect(connection.sendNotification).toHaveBeenCalledWith(
                ShowMessageNotification.type,
                expect.objectContaining({ message: expect.stringContaining('not installed') }),
            );
        });
    });

    it('should not delay the next try if something changes during a check', async () => {
        const context = createMockServerContext({ aglintLoadingFailed: true });
        const retryFn = createRetryAglintLoading(context, createMockConnection());
        vi.mocked(findInstallationProblem).mockImplementationOnce(async () => {
            retryFn();
            return 'no dependency';
        });

        retryFn();
        // Without the change, the second try would only be after 6 seconds
        await vi.advanceTimersByTimeAsync(4000);
        expect(findInstallationProblem).toHaveBeenCalledTimes(2);
    });

    it('should stop if the user disables AGLint', async () => {
        const context = createMockServerContext({ aglintLoadingFailed: true });
        const connection = createMockConnection();
        vi.mocked(findInstallationProblem).mockResolvedValue('no package.json');

        createRetryAglintLoading(context, connection)();
        await vi.advanceTimersByTimeAsync(2000);
        connection.workspace.getConfiguration.mockResolvedValue({ enableAglint: false });
        await pullSettings(context, connection);
        await vi.runAllTimersAsync();

        expect(findInstallationProblem).toHaveBeenCalledOnce();
    });

    it('should retry loading when loading failed and not currently loading', async () => {
        const context = createMockServerContext();
        context.aglintLoadingFailed = true;
        const connection = createMockConnection();
        const mockAglintContext = { initialized: true };

        connection.workspace.getConfiguration.mockResolvedValue(ENABLED_SETTINGS);
        vi.mocked(AglintContext.create).mockResolvedValue(mockAglintContext as any);

        const retryFn = createRetryAglintLoading(context, connection);

        // Call and advance timers to trigger debounce
        retryFn();
        await vi.advanceTimersByTimeAsync(2000);

        expect(connection.console.info).toHaveBeenCalledWith(
            '[lsp] Retrying AGLint loading after package changes settled',
        );
        expect(context.aglintLoadingFailed).toBe(false);
    });

    it('should not retry if loading did not fail', async () => {
        const context = createMockServerContext();
        context.aglintLoadingFailed = false;
        const connection = createMockConnection();

        const retryFn = createRetryAglintLoading(context, connection);

        retryFn();
        await vi.advanceTimersByTimeAsync(2000);

        expect(connection.console.info).not.toHaveBeenCalled();
        expect(AglintContext.create).not.toHaveBeenCalled();
    });

    it('should not retry if currently loading', async () => {
        const context = createMockServerContext();
        context.aglintLoadingFailed = true;
        context.aglintLoading = true;
        const connection = createMockConnection();

        const retryFn = createRetryAglintLoading(context, connection);

        retryFn();
        await vi.advanceTimersByTimeAsync(2000);

        expect(AglintContext.create).not.toHaveBeenCalled();
    });

    it('should debounce multiple calls', async () => {
        const context = createMockServerContext();
        context.aglintLoadingFailed = true;
        vi.mocked(findInstallationProblem).mockResolvedValue('no package.json');

        const retryFn = createRetryAglintLoading(context, createMockConnection());

        // Call multiple times quickly
        retryFn();
        await vi.advanceTimersByTimeAsync(100);
        retryFn();
        await vi.advanceTimersByTimeAsync(100);
        retryFn();

        // Advance to trigger debounce
        await vi.advanceTimersByTimeAsync(2000);

        // Every check starts a new process, so multiple quick calls must result in one check
        expect(findInstallationProblem).toHaveBeenCalledOnce();
    });
});
