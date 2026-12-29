/**
 * @file Creates output channels that can be disposed while something still writes to them.
 */

import { type LogOutputChannel, window as Window } from 'vscode';

/**
 * Create an output channel that ignores the messages that are written to it after it is disposed.
 * VSCode throws an error in this case, but the language client logs even when the process of its stopped server exits.
 *
 * @param name Name of the output channel.
 *
 * @returns Output channel.
 */
export function createOutputChannel(name: string): LogOutputChannel {
    const outputChannel = Window.createOutputChannel(name, { log: true });
    let isDisposed = false;

    const ignoreIfDisposed = <T extends unknown[]>(write: (...args: T) => void) => (...args: T): void => {
        if (!isDisposed) {
            write.apply(outputChannel, args);
        }
    };

    const overrides: Partial<LogOutputChannel> = {
        dispose: () => {
            isDisposed = true;
            outputChannel.dispose();
        },
        append: ignoreIfDisposed(outputChannel.append),
        appendLine: ignoreIfDisposed(outputChannel.appendLine),
        trace: ignoreIfDisposed(outputChannel.trace),
        debug: ignoreIfDisposed(outputChannel.debug),
        info: ignoreIfDisposed(outputChannel.info),
        warn: ignoreIfDisposed(outputChannel.warn),
        error: ignoreIfDisposed(outputChannel.error),
    };

    // The other members, e.g. the current log level, have to be read from the original channel
    return new Proxy(outputChannel, {
        get: (target, key) => Reflect.get(key in overrides ? overrides : target, key),
    });
}
