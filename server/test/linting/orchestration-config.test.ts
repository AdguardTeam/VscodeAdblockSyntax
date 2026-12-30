/**
 * @file Tests for the config that is used to lint and fix the documents. They run the real AGLint.
 */

import { describe, expect, it } from 'vitest';

import { getFixedText, isInlineConfigAllowed, lintFile } from '../../src/linting/orchestration';
import { setupRealAglint } from '../helpers';

const RULE = 'no-duplicated-hint-platforms';

const SOURCE = [
    `! aglint-disable-next-line ${RULE}`,
    '!+ PLATFORM(windows, windows)',
    '||example.com^',
].join('\n');

/**
 * Creates an open document with the given config.
 *
 * @param config Resolved config of the document.
 *
 * @returns Document, server context and mock functions.
 */
const setup = (config: Record<string, unknown>) => setupRealAglint(SOURCE, config);

describe('config of the document', () => {
    it.each([
        ['allowInlineConfig', false],
        ['reportUnusedDisableDirectives', true],
        ['unusedDisableDirectivesSeverity', 'error'],
        ['respectHints', false],
        ['respectPreprocessorDirectives', false],
        ['optionOfTheFuture', 1],
    ])('should pass %s to AGLint when linting and fixing', async (option, value) => {
        const config = { platforms: [], rules: {}, [option]: value };
        const {
            document,
            context,
            connection,
            lint,
            lintWithFixes,
        } = setup(config);

        await lintFile(document, context, connection);
        await getFixedText(document, context);

        expect(lint.mock.calls[0][0].config).toEqual(config);
        expect(lintWithFixes.mock.calls[0][0].config).toEqual(config);
    });

    it('should work without rules', async () => {
        const { document, context, connection } = setup({ platforms: [] });

        await lintFile(document, context, connection);

        expect(connection.sendDiagnostics).toHaveBeenCalledExactlyOnceWith({ uri: document.uri, diagnostics: [] });
        expect(connection.console.error).not.toHaveBeenCalled();
        expect(await getFixedText(document, context)).toBe(SOURCE);
    });

    it.each([
        ['use inline config by default', undefined, []],
        ['ignore inline config if it is not allowed', false, [RULE]],
    ])('should %s', async (_, allowInlineConfig, expectedCodes) => {
        const { document, context, connection } = setup({
            platforms: [],
            rules: { [RULE]: 'error' },
            // AGLint leaves out the options that are not in the config file
            ...(allowInlineConfig !== undefined && { allowInlineConfig }),
        });

        await lintFile(document, context, connection);

        const [{ diagnostics }] = connection.sendDiagnostics.mock.calls[0];
        expect(diagnostics.map(({ code }: { code: string }) => code)).toEqual(expectedCodes);
        expect((await getFixedText(document, context)) === SOURCE).toBe(allowInlineConfig !== false);
    });
});

describe('isInlineConfigAllowed', () => {
    it.each([
        [{}, true],
        [{ allowInlineConfig: true }, true],
        [{ allowInlineConfig: false }, false],
    ])('should return the right value for %j', async (config, expected) => {
        const { document, context } = setup(config);

        expect(await isInlineConfigAllowed(document, context)).toBe(expected);
    });

    it('should return true and log the error if the config is not available', async () => {
        const { document, context, getResolvedConfig } = setup({});
        getResolvedConfig.mockRejectedValue(new Error('Invalid config'));

        expect(await isInlineConfigAllowed(document, context)).toBe(true);
        expect(context.connection.console.error).toHaveBeenCalledWith(expect.stringContaining('Invalid config'));
    });
});
