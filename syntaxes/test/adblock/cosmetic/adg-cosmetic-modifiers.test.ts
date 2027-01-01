/**
 * @file Tests for AdGuard cosmetic rules modifiers.
 */
import {
    beforeAll,
    describe,
    expect,
    test,
} from 'vitest';

import { type AdblockTokenizer, getAdblockTokenizer } from '../../../utils/get-adblock-tokenizer';

/**
 * Bodies of the cosmetic rules that can have options, with every separator that has an own rule in the grammar.
 */
const BODIES = [
    '##banner',
    '#?#banner',
    '#$#banner { color: red; }',
    '#$?#banner { color: red; }',
    '$$banner',
    '#%#window.ads = false;',
    "#%#//scriptlet('name')",
    "#@%#//scriptlet('name')",
];

let tokenizer: AdblockTokenizer;

beforeAll(async () => {
    tokenizer = await getAdblockTokenizer();
});

describe('cosmetic rules modifiers', () => {
    describe('valid', () => {
        test('simple path modifier', () => {
            const tokens = tokenizer('[$path=/test]##banner');

            // Check only the modifier part tokens (first 6 tokens)
            expect(tokens.slice(0, 6)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 6, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 6, endIndex: 7, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 7, endIndex: 12, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 12, endIndex: 13, scopes: ['text.adblock', 'keyword.control.adblock'] },
            ]);
        });

        test('domain modifier with regex', () => {
            const tokens1 = tokenizer('[$domain=/example[0-9]\\.(com|org)/]##.ad');

            // Check only the basic structure tokens (first 5 tokens)
            expect(tokens1.slice(0, 5)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 8, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 8, endIndex: 9, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                {
                    startIndex: 9,
                    endIndex: 10,
                    scopes: ['text.adblock', 'punctuation.definition.string.begin.regexp.adblock'],
                },
            ]);

            // Verify the regex content contains the expected scopes
            expect(tokens1[5].scopes).toContain('string.regexp.adblock');

            const tokens2 = tokenizer('[$domain=/example\\d{1,}\\.(com|org)/]##.ad');

            // Check only the basic structure tokens (first 5 tokens)
            expect(tokens2.slice(0, 5)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 8, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 8, endIndex: 9, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                {
                    startIndex: 9,
                    endIndex: 10,
                    scopes: ['text.adblock', 'punctuation.definition.string.begin.regexp.adblock'],
                },
            ]);

            // Verify the regex content contains the expected scopes
            expect(tokens2[5].scopes).toContain('string.regexp.adblock');
        });

        test('multiple modifiers', () => {
            const tokens1 = tokenizer('[$path=/test,app=com.google.search]##banner');

            // Check only the modifier part tokens (first 10 tokens)
            expect(tokens1.slice(0, 10)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 6, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 6, endIndex: 7, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 7, endIndex: 12, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 12, endIndex: 13, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 13, endIndex: 16, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 16, endIndex: 17, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 17, endIndex: 34, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 34, endIndex: 35, scopes: ['text.adblock', 'keyword.control.adblock'] },
            ]);

            const tokens2 = tokenizer('[$path=/test,domain=example.org]##banner');

            // Check only the modifier part tokens (first 10 tokens)
            expect(tokens2.slice(0, 10)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 6, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 6, endIndex: 7, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 7, endIndex: 12, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 12, endIndex: 13, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 13, endIndex: 19, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 19, endIndex: 20, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 20, endIndex: 31, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 31, endIndex: 32, scopes: ['text.adblock', 'keyword.control.adblock'] },
            ]);
        });

        test('different rule types with modifiers', () => {
            const tokens1 = tokenizer('[$path=/test]#@#banner');
            expect(tokens1.slice(0, 6)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 6, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 6, endIndex: 7, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 7, endIndex: 12, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 12, endIndex: 13, scopes: ['text.adblock', 'keyword.control.adblock'] },
            ]);

            const tokens2 = tokenizer('[$path=/test]#?#.banner');
            expect(tokens2.slice(0, 6)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 6, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 6, endIndex: 7, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 7, endIndex: 12, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 12, endIndex: 13, scopes: ['text.adblock', 'keyword.control.adblock'] },
            ]);

            const tokens3 = tokenizer('[$path=/test]#$#banner { style: display: none!important; }');
            expect(tokens3.slice(0, 6)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 6, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 6, endIndex: 7, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 7, endIndex: 12, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 12, endIndex: 13, scopes: ['text.adblock', 'keyword.control.adblock'] },
            ]);

            const tokens4 = tokenizer('[$path=/test]$$banner');
            expect(tokens4.slice(0, 6)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 6, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 6, endIndex: 7, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 7, endIndex: 12, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 12, endIndex: 13, scopes: ['text.adblock', 'keyword.control.adblock'] },
            ]);
        });

        test('scriptlet rules with modifiers', () => {
            const tokens1 = tokenizer('[$path=/subpage1]testcases.agrd.dev,pages.dev#%#window.__case13=true;');
            expect(tokens1.slice(0, 6)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 6, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 6, endIndex: 7, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 7, endIndex: 16, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 16, endIndex: 17, scopes: ['text.adblock', 'keyword.control.adblock'] },
            ]);

            const tokens2 = tokenizer('[$path=/test]example.org#%#//scriptlet(\'name\', \'\')');
            expect(tokens2.slice(0, 6)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 6, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 6, endIndex: 7, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 7, endIndex: 12, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 12, endIndex: 13, scopes: ['text.adblock', 'keyword.control.adblock'] },
            ]);
        });
    });

    describe('regex patterns in the options', () => {
        test.each(BODIES)('closing bracket of a pattern does not close the options before %s', (body) => {
            const regexp = ['text.adblock', 'string.regexp.adblock'];
            const characterClass = [...regexp, 'constant.other.character-class.regexp'];
            const characterClassBorder = [...characterClass, 'punctuation.definition.character-class.regexp'];

            expect(tokenizer(`[$path=/[a]b/]example.com${body}`).slice(0, 12)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 6, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 6, endIndex: 7, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                {
                    startIndex: 7,
                    endIndex: 8,
                    scopes: ['text.adblock', 'punctuation.definition.string.begin.regexp.adblock'],
                },
                { startIndex: 8, endIndex: 9, scopes: characterClassBorder },
                { startIndex: 9, endIndex: 10, scopes: characterClass },
                { startIndex: 10, endIndex: 11, scopes: characterClassBorder },
                { startIndex: 11, endIndex: 12, scopes: regexp },
                {
                    startIndex: 12,
                    endIndex: 13,
                    scopes: ['text.adblock', 'punctuation.definition.string.end.regexp.adblock'],
                },
                { startIndex: 13, endIndex: 14, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 14, endIndex: 25, scopes: ['text.adblock', 'string.unquoted.adblock'] },
            ]);
        });

        test.each(BODIES)('flags after a pattern with a closing bracket are in the options before %s', (body) => {
            expect(tokenizer(`[$path=/[a]b/i]example.com${body}`).slice(9, 13)).toEqual([
                {
                    startIndex: 12,
                    endIndex: 13,
                    scopes: ['text.adblock', 'punctuation.definition.string.end.regexp.adblock'],
                },
                { startIndex: 13, endIndex: 14, scopes: ['text.adblock', 'keyword.other.regexp.adblock'] },
                { startIndex: 14, endIndex: 15, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 15, endIndex: 26, scopes: ['text.adblock', 'string.unquoted.adblock'] },
            ]);
        });

        test.each(BODIES)('slashes of a path and of a domain are not a pattern before %s', (body) => {
            const domain = String.raw`/example[0-9]+\.com/`;

            expect(tokenizer(`[$path=/page]${domain}${body}`).slice(0, 7)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 6, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 6, endIndex: 7, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 7, endIndex: 12, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 12, endIndex: 13, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 13, endIndex: 13 + domain.length, scopes: ['text.adblock', 'string.unquoted.adblock'] },
            ]);
        });

        test('path before a domain pattern is not the beginning of a pattern', () => {
            const regexp = ['text.adblock', 'string.regexp.adblock'];

            expect(String.raw`[$path=/page,domain=/example[0-9]+\.com/]##banner`).toBeTokenizedProperly(
                tokenizer,
                [
                    { fragment: '[', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: '$', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: 'path', scopes: ['text.adblock', 'keyword.other.adblock'] },
                    { fragment: '=', scopes: ['text.adblock', 'keyword.operator.adblock'] },
                    { fragment: '/page', scopes: ['text.adblock', 'string.unquoted.adblock'] },
                    { fragment: ',', scopes: ['text.adblock', 'keyword.operator.adblock'] },
                    { fragment: 'domain', scopes: ['text.adblock', 'keyword.other.adblock'] },
                    { fragment: '=', scopes: ['text.adblock', 'keyword.operator.adblock'] },
                    {
                        fragment: '/',
                        scopes: ['text.adblock', 'punctuation.definition.string.begin.regexp.adblock'],
                    },
                    { fragment: 'example[0-9]+', scopes: [...regexp, 'string.regexp.adblock'] },
                    { fragment: '\\.', scopes: [...regexp, 'constant.character.escape.regexp'] },
                    { fragment: 'com', scopes: [...regexp, 'string.regexp.adblock'] },
                    {
                        fragment: '/',
                        scopes: ['text.adblock', 'punctuation.definition.string.end.regexp.adblock'],
                    },
                    { fragment: ']', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: '##', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: 'banner', scopes: ['text.adblock', 'entity.name.function.adblock'] },
                ],
            );
        });

        test('first word of a domain pattern is not the flags of a pattern in the options', () => {
            const domain = String.raw`/example|ads[0-9]+\.com/`;

            expect(`[$path=/page]${domain}##banner`).toBeTokenizedProperly(
                tokenizer,
                [
                    { fragment: '[', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: '$', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: 'path', scopes: ['text.adblock', 'keyword.other.adblock'] },
                    { fragment: '=', scopes: ['text.adblock', 'keyword.operator.adblock'] },
                    { fragment: '/page', scopes: ['text.adblock', 'string.unquoted.adblock'] },
                    { fragment: ']', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: domain, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                    { fragment: '##', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: 'banner', scopes: ['text.adblock', 'entity.name.function.adblock'] },
                ],
            );
        });

        test.each(['/page/item', '/store/staples/storefront'])("path '%s' is not a pattern with flags", (path) => {
            expect(`[$path=${path}]example.com##banner`).toBeTokenizedProperly(
                tokenizer,
                [
                    { fragment: '[', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: '$', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: 'path', scopes: ['text.adblock', 'keyword.other.adblock'] },
                    { fragment: '=', scopes: ['text.adblock', 'keyword.operator.adblock'] },
                    { fragment: path, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                    { fragment: ']', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: 'example.com', scopes: ['text.adblock', 'string.unquoted.adblock'] },
                    { fragment: '##', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: 'banner', scopes: ['text.adblock', 'entity.name.function.adblock'] },
                ],
            );
        });

        // If the matching time doubles with each pattern, the regex engine gives up, and the line has no colors
        test.each([
            ...BODIES,
            // The rule of the separator does not match these, so the engine tries every way to match the options
            '##',
            "#%#//scriptlet('name'",
            "#@%#//scriptlet('name'",
        ])('many patterns in the options before %s', (body) => {
            ['/ads/', String.raw`/\/[a]/`].forEach((pattern) => {
                const tokens = tokenizer(`[$domain=${Array(30).fill(pattern).join('|')}]${body}`);

                expect(tokens.length).toBeGreaterThan(1);
            });
        });

        test('options with many regex patterns', () => {
            const patterns = Array.from({ length: 30 }, () => [
                { fragment: '/', scopes: ['text.adblock', 'punctuation.definition.string.begin.regexp.adblock'] },
                { fragment: 'ads', scopes: ['text.adblock', 'string.regexp.adblock', 'string.regexp.adblock'] },
                { fragment: '/', scopes: ['text.adblock', 'punctuation.definition.string.end.regexp.adblock'] },
                { fragment: '|', scopes: ['text.adblock', 'keyword.operator.adblock'] },
            ]).flat();

            expect(`[$domain=${'/ads/|'.repeat(30)}example.org]##banner`).toBeTokenizedProperly(
                tokenizer,
                [
                    { fragment: '[', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: '$', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: 'domain', scopes: ['text.adblock', 'keyword.other.adblock'] },
                    { fragment: '=', scopes: ['text.adblock', 'keyword.operator.adblock'] },
                    ...patterns,
                    { fragment: 'example.org', scopes: ['text.adblock', 'string.unquoted.adblock'] },
                    { fragment: ']', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: '##', scopes: ['text.adblock', 'keyword.control.adblock'] },
                    { fragment: 'banner', scopes: ['text.adblock', 'entity.name.function.adblock'] },
                ],
            );
        });
    });

    describe('invalid', () => {
        test('invalid modifier', () => {
            const tokens = tokenizer('[$randommodifier=test]##banner');

            // Check only the modifier part tokens (first 6 tokens)
            expect(tokens.slice(0, 6)).toEqual([
                { startIndex: 0, endIndex: 1, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 1, endIndex: 2, scopes: ['text.adblock', 'keyword.control.adblock'] },
                { startIndex: 2, endIndex: 16, scopes: ['text.adblock', 'keyword.other.adblock'] },
                { startIndex: 16, endIndex: 17, scopes: ['text.adblock', 'keyword.operator.adblock'] },
                { startIndex: 17, endIndex: 21, scopes: ['text.adblock', 'string.unquoted.adblock'] },
                { startIndex: 21, endIndex: 22, scopes: ['text.adblock', 'keyword.control.adblock'] },
            ]);
        });
    });
});
