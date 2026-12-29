import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { window as Window } from 'vscode';

import { createOutputChannel } from '../../src/utils/output-channel';

vi.mock('vscode', () => ({ window: { createOutputChannel: vi.fn() } }));

const WRITE_METHODS = ['append', 'appendLine', 'trace', 'debug', 'info', 'warn', 'error'] as const;

/**
 * Creates a mock output channel that throws an error if it is written after it is disposed, like the one of VSCode.
 *
 * @returns Mock output channel.
 */
const createMockChannel = () => {
    const messages: unknown[][] = [];
    let isDisposed = false;

    return {
        messages,
        logLevel: 3,
        show: vi.fn(),
        dispose: vi.fn(() => {
            isDisposed = true;
        }),
        ...Object.fromEntries(WRITE_METHODS.map((method) => [method, (...args: unknown[]) => {
            if (isDisposed) {
                throw new Error('Channel has been closed');
            }
            messages.push([method, ...args]);
        }])),
    };
};

describe('createOutputChannel', () => {
    let mockChannel: ReturnType<typeof createMockChannel>;

    beforeEach(() => {
        mockChannel = createMockChannel();
        vi.mocked(Window.createOutputChannel).mockReturnValue(mockChannel as any);
    });

    it('should create a log output channel', () => {
        createOutputChannel('AGLint');

        expect(Window.createOutputChannel).toHaveBeenCalledWith('AGLint', { log: true });
    });

    it.each(WRITE_METHODS)('should only write with %s until it is disposed', (method) => {
        const outputChannel = createOutputChannel('AGLint');

        outputChannel[method]('before');
        outputChannel.dispose();
        outputChannel[method]('after');

        expect(mockChannel.dispose).toHaveBeenCalledOnce();
        expect(mockChannel.messages).toEqual([[method, 'before']]);
    });

    it('should have the other members of the original channel', () => {
        const outputChannel = createOutputChannel('AGLint');
        mockChannel.logLevel = 1;

        outputChannel.show();

        expect(outputChannel.logLevel).toBe(1);
        expect(mockChannel.show).toHaveBeenCalledOnce();
    });
});
