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
        showInformationMessage: vi.fn(),
        showWarningMessage: vi.fn(),
    },
    workspace: {
        applyEdit: vi.fn(),
    },
}));

describe('registerFixAllCommand', () => {
    const document = { uri: 'file:///project/a.txt', version: 1, lineCount: 3 };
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
        getStatus.mockReturnValue(undefined);
        document.version = 1;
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
    });

    it.each([
        ['without a status', undefined],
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

        expect(Window.showWarningMessage).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('error'));
        expect(Window.showInformationMessage).not.toHaveBeenCalled();
    });

    it('should not overwrite the document if it changes in the meantime', async () => {
        vi.mocked(commands.executeCommand).mockImplementation(async () => {
            document.version = 2;
            return [fixAllAction];
        });

        await runCommand();

        expect(Workspace.applyEdit).not.toHaveBeenCalled();
    });

    it('should do nothing without an active editor', async () => {
        (Window as any).activeTextEditor = undefined;

        await runCommand();

        expect(commands.executeCommand).not.toHaveBeenCalled();
    });
});
