/**
 * @file Tests for CSS injection rules.
 */
import {
    beforeAll,
    describe,
    expect,
    test,
} from 'vitest';

import { type AdblockTokenizer, getAdblockTokenizer } from '../../../utils/get-adblock-tokenizer';

let tokenizer: AdblockTokenizer;

// Before running any tests, we should load the grammar and get the tokenizer
beforeAll(async () => {
    tokenizer = await getAdblockTokenizer();
});

describe('CSS injection rules', () => {
    test.each(['#$#', '#@$#', '#$?#', '#@$?#'])('style with the separator %s', (separator) => {
        expect(`example.org${separator}.banner { color: red; }`).toBeTokenizedProperly(
            tokenizer,
            [
                { fragment: 'example.org', scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { fragment: separator, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { fragment: '.banner ', scopes: ['text.adblock', 'entity.name.function.adblock'] },
                { fragment: '{', scopes: ['text.adblock', 'punctuation.section.adblock'] },
                { fragment: ' color: red; ', scopes: ['text.adblock', 'string.quoted.adblock'] },
                { fragment: '}', scopes: ['text.adblock', 'punctuation.section.adblock'] },
            ],
        );
    });

    test('style in a media query', () => {
        expect('#$#@media (min-width: 100px) { .banner { color: red; } }').toBeTokenizedProperly(
            tokenizer,
            [
                { fragment: '#$#', scopes: ['text.adblock', 'keyword.control.adblock'] },
                { fragment: '@media (min-width: 100px) ', scopes: ['text.adblock', 'entity.name.function.adblock'] },
                { fragment: '{', scopes: ['text.adblock', 'punctuation.section.adblock'] },
                { fragment: ' .banner ', scopes: ['text.adblock', 'entity.name.function.adblock'] },
                { fragment: '{', scopes: ['text.adblock', 'punctuation.section.adblock'] },
                { fragment: ' color: red; ', scopes: ['text.adblock', 'string.quoted.adblock'] },
                { fragment: '}', scopes: ['text.adblock', 'punctuation.section.adblock'] },
                { fragment: ' ', scopes: ['text.adblock'] },
                { fragment: '}', scopes: ['text.adblock', 'punctuation.section.adblock'] },
            ],
        );
    });

    // If the spaces can be matched in many ways, the regex engine gives up, and the line has no colors
    test('incomplete media query with many spaces', () => {
        const spaces = ' '.repeat(300);
        const style = `@media${spaces}{${spaces}.banner`;

        expect(`#$#${style}`).toBeTokenizedProperly(
            tokenizer,
            [
                { fragment: '#$#', scopes: ['text.adblock', 'keyword.control.adblock'] },
                { fragment: style, scopes: ['text.adblock', 'invalid.illegal.adblock'] },
            ],
        );
    });
});
