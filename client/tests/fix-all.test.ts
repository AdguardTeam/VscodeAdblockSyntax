/**
 * @file Tests for the command that fixes every auto-fixable problem.
 */

import { readFileSync } from 'node:fs';

import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {
    commands,
    Range,
    window as Window,
    workspace as Workspace,
} from 'vscode';

import { registerFixAllCommand } from '../src/fix-all';

vi.mock('vscode', () => ({
    commands: {
        registerCommand: vi.fn(),
        executeCommand: vi.fn(),
    },
    Range: vi.fn(),
    window: {
        activeTextEditor: undefined,
        showErrorMessage: vi.fn(),
        showInformationMessage: vi.fn(),
        showWarningMessage: vi.fn(),
    },
    workspace: {
        applyEdit: vi.fn(),
        getWorkspaceFolder: vi.fn(),
    },
}));

describe('registerFixAllCommand', () => {
    const document = {
        uri: 'file:///project/a.txt',
        version: 1,
        isUntitled: false,
    };
    const getStatus = vi.fn();
    const edit = { edits: [] };
    const fixAllAction = { kind: { value: 'source.fixAll.aglint' }, edit };

    /**
     * Run the registered command.
     *
     * @returns Promise that resolves when the command is finished.
     */
    const runCommand = async (): Promise<void> => {
        registerFixAllCommand(getStatus);
        const [, callback] = vi.mocked(commands.registerCommand).mock.calls[0];
        await callback();
    };

    beforeEach(() => {
        vi.clearAllMocks();
        getStatus.mockReturnValue({ aglintEnabled: true });
        document.version = 1;
        document.isUntitled = false;
        vi.mocked(Workspace.getWorkspaceFolder).mockReturnValue({} as any);
        vi.mocked(Workspace.applyEdit).mockResolvedValue(true);
        (Window as any).activeTextEditor = { document };
    });

    it('should register the command of the manifest', () => {
        const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'));

        registerFixAllCommand(getStatus);

        const [command] = vi.mocked(commands.registerCommand).mock.calls[0];
        expect(manifest.contributes.commands).toContainEqual(expect.objectContaining({ command }));
    });

    it('should apply only the code action of the server', async () => {
        const otherAction = { kind: { value: 'source.fixAll.other' }, edit: { edits: ['other'] } };
        vi.mocked(commands.executeCommand).mockResolvedValue([otherAction, fixAllAction]);

        await runCommand();

        expect(commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
            'vscode.executeCodeActionProvider',
            document.uri,
            expect.anything(),
            'source.fixAll.aglint',
        );
        // VSCode sends every problem of the range to the server
        expect(Range).toHaveBeenCalledExactlyOnceWith(0, 0, 0, 0);
        expect(Workspace.applyEdit).toHaveBeenCalledExactlyOnceWith(edit);
        expect(Window.showInformationMessage).not.toHaveBeenCalled();
        expect(Window.showWarningMessage).not.toHaveBeenCalled();
    });

    it('should tell the user if VSCode cannot apply the fixes', async () => {
        vi.mocked(commands.executeCommand).mockResolvedValue([fixAllAction]);
        vi.mocked(Workspace.applyEdit).mockResolvedValue(false);

        await runCommand();

        expect(Window.showWarningMessage).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('could not apply'));
    });

    it.each([
        ['if AGLint works', { aglintEnabled: true }],
        ['after a neutral status', {}],
    ])('should tell the user if there is nothing to fix %s', async (_, status) => {
        vi.mocked(commands.executeCommand).mockResolvedValue([]);
        getStatus.mockReturnValue(status);

        await runCommand();

        expect(getStatus).toHaveBeenCalledExactlyOnceWith(document.uri);
        expect(Workspace.applyEdit).not.toHaveBeenCalled();
        expect(Window.showInformationMessage).toHaveBeenCalledExactlyOnceWith(
            'No AGLint fixes are available for this file.',
        );
        expect(Window.showWarningMessage).not.toHaveBeenCalled();
    });

    it.each([
        ['is not saved yet', () => {
            document.isUntitled = true;
        }],
        ['is not in a folder', () => vi.mocked(Workspace.getWorkspaceFolder).mockReturnValue(undefined)],
    ])('should tell the user if the file %s', async (_, prepare) => {
        prepare();
        vi.mocked(commands.executeCommand).mockResolvedValue([]);
        getStatus.mockReturnValue(undefined);

        await runCommand();

        expect(Window.showInformationMessage).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining('saved in an open folder'),
        );
        expect(Window.showWarningMessage).not.toHaveBeenCalled();
    });

    it('should tell the user if AGLint has not started yet', async () => {
        vi.mocked(commands.executeCommand).mockResolvedValue([]);
        getStatus.mockReturnValue(undefined);

        await runCommand();

        expect(Window.showWarningMessage).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining('not started'),
            'Show Output',
        );
        expect(Window.showInformationMessage).not.toHaveBeenCalled();
    });

    it('should tell the user if AGLint is disabled', async () => {
        vi.mocked(commands.executeCommand).mockResolvedValue([]);
        getStatus.mockReturnValue({ aglintEnabled: false });

        await runCommand();

        expect(Window.showInformationMessage).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('disabled'));
    });

    it('should tell the user if AGLint fails while it fixes the file', async () => {
        vi.mocked(commands.executeCommand).mockImplementation(async () => {
            // The server sends the status before it answers the request
            getStatus.mockReturnValue({ error: 'Invalid fix range' });
            return [];
        });

        await runCommand();

        expect(Window.showWarningMessage).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining('error'),
            'Show Output',
        );
        expect(Window.showInformationMessage).not.toHaveBeenCalled();
    });

    it.each([
        ['open the output if the user selects the button', 'Show Output', [['aglint.showOutputChannel', document.uri]]],
        ['not open the output if the user closes the warning', undefined, []],
    ])('should %s', async (_, selected, expectedCalls) => {
        vi.mocked(commands.executeCommand).mockResolvedValue([]);
        vi.mocked(Window.showWarningMessage).mockResolvedValue(selected as any);
        getStatus.mockReturnValue({ error: 'Invalid fix range' });

        await runCommand();
        // The command does not wait until the user closes the warning
        await Promise.resolve();

        expect(vi.mocked(commands.executeCommand).mock.calls.slice(1)).toEqual(expectedCalls);
    });

    it.each([
        ['the request', () => vi.mocked(commands.executeCommand).mockRejectedValue(new Error('Canceled'))],
        ['the edit', () => vi.mocked(Workspace.applyEdit).mockRejectedValue(new Error('Canceled'))],
    ])('should tell the user if VSCode cancels %s without a change in the file', async (_, cancel) => {
        vi.mocked(commands.executeCommand).mockResolvedValue([fixAllAction]);
        cancel();

        await runCommand();

        expect(Window.showErrorMessage).toHaveBeenCalledExactlyOnceWith('This file could not be fixed: Canceled');
        expect(Window.showInformationMessage).not.toHaveBeenCalled();
    });

    it.each([
        ['the server returns fixes', async () => [fixAllAction]],
        ['the server returns nothing', async () => []],
        ['VSCode cancels the request', async () => {
            throw new Error('Canceled');
        }],
    ])('should not change the document if it is edited in the meantime and %s', async (_, getActions) => {
        vi.mocked(commands.executeCommand).mockImplementation(async () => {
            document.version = 2;
            return getActions();
        });

        await runCommand();

        expect(Workspace.applyEdit).not.toHaveBeenCalled();
        expect(Window.showErrorMessage).not.toHaveBeenCalled();
        expect(Window.showInformationMessage).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('was changed'));
    });

    it('should do nothing without an active editor', async () => {
        (Window as any).activeTextEditor = undefined;

        await runCommand();

        expect(commands.executeCommand).not.toHaveBeenCalled();
    });
});
