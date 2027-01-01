/**
 * @file Tests for preprocessing directive comments.
 */

import {
    beforeAll,
    describe,
    expect,
    test,
} from 'vitest';

import { BASE_SCOPE } from '../../../utils/constants';
import { type AdblockTokenizer, getAdblockTokenizer } from '../../../utils/get-adblock-tokenizer';

let tokenizer: AdblockTokenizer;

// Before running any tests, we should load the grammar and get the tokenizer
beforeAll(async () => {
    tokenizer = await getAdblockTokenizer();
});

describe('Preprocessor directive comments', () => {
    describe('!#if', () => {
        test.each([
            // simple cases
            {
                actual: '!#if adguard',
                expected: [
                    { fragment: '!#if', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: 'adguard', scopes: [BASE_SCOPE, 'constant.language.platform.name'] },
                ],
            },
            {
                actual: '!#if !adguard',
                expected: [
                    { fragment: '!#if', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: '!', scopes: [BASE_SCOPE, 'keyword.operator.logical.not'] },
                    { fragment: 'adguard', scopes: [BASE_SCOPE, 'constant.language.platform.name'] },
                ],
            },
            {
                actual: '!#if (adguard_app_cli)',
                expected: [
                    { fragment: '!#if', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: '(', scopes: [BASE_SCOPE, 'keyword.control.characters.parenthesis.open'] },
                    { fragment: 'adguard_app_cli', scopes: [BASE_SCOPE, 'constant.language.platform.name'] },
                    { fragment: ')', scopes: [BASE_SCOPE, 'keyword.control.characters.parenthesis.close'] },
                ],
            },
            {
                actual: '!#if adguard || ext_ublock',
                expected: [
                    { fragment: '!#if', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: 'adguard', scopes: [BASE_SCOPE, 'constant.language.platform.name'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: '||', scopes: [BASE_SCOPE, 'keyword.operator.logical.or'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: 'ext_ublock', scopes: [BASE_SCOPE, 'constant.language.platform.name'] },
                ],
            },
            // complicated case
            {
                actual: '!#if (adguard && !adguard_ext_safari)',
                expected: [
                    { fragment: '!#if', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: '(', scopes: [BASE_SCOPE, 'keyword.control.characters.parenthesis.open'] },
                    { fragment: 'adguard', scopes: [BASE_SCOPE, 'constant.language.platform.name'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: '&&', scopes: [BASE_SCOPE, 'keyword.operator.logical.and'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: '!', scopes: [BASE_SCOPE, 'keyword.operator.logical.not'] },
                    { fragment: 'adguard_ext_safari', scopes: [BASE_SCOPE, 'constant.language.platform.name'] },
                    { fragment: ')', scopes: [BASE_SCOPE, 'keyword.control.characters.parenthesis.close'] },
                ],
            },
        ])('should work for valid case \'$actual\'', ({ actual, expected }) => {
            expect(actual).toBeTokenizedProperly(tokenizer, expected);
        });

        test.each([
            // variable name cannot start with a hyphen
            {
                actual: '!#if -bad-name',
                expected: [
                    { fragment: '!#if', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: '-bad-name', scopes: [BASE_SCOPE, 'invalid.illegal'] },
                ],
            },
            // variable name only can start with a letter
            {
                actual: '!#if 0a',
                expected: [
                    { fragment: '!#if', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: '0a', scopes: [BASE_SCOPE, 'invalid.illegal'] },
                ],
            },
            // variable name only can contain letters, numbers and underscores and hyphens
            {
                actual: '!#if a@b',
                expected: [
                    { fragment: '!#if', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: ' ', scopes: [BASE_SCOPE, 'keyword.other.delimiter.whitespace'] },
                    { fragment: 'a', scopes: [BASE_SCOPE, 'constant.language.platform.name'] },
                    { fragment: '@b', scopes: [BASE_SCOPE, 'invalid.illegal'] },
                ],
            },
        ])('should work for invalid case \'$actual\'', ({ actual, expected }) => {
            expect(actual).toBeTokenizedProperly(tokenizer, expected);
        });
    });

    describe('!#else', () => {
        test.each([
            // simple cases
            {
                actual: '!#else',
                expected: [
                    { fragment: '!#else', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                ],
            },
        ])('should work for valid case \'$actual\'', ({ actual, expected }) => {
            expect(actual).toBeTokenizedProperly(tokenizer, expected);
        });

        test.each([
            // simple cases
            {
                actual: '!#else something',
                expected: [
                    { fragment: '!#else something', scopes: [BASE_SCOPE, 'invalid.illegal.preprocessor'] },
                ],
            },
        ])('should work for invalid case \'$actual\'', ({ actual, expected }) => {
            expect(actual).toBeTokenizedProperly(tokenizer, expected);
        });
    });

    describe('!#endif', () => {
        test.each([
            // simple cases
            {
                actual: '!#endif',
                expected: [
                    { fragment: '!#endif', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                ],
            },
        ])('should work for valid case \'$actual\'', ({ actual, expected }) => {
            expect(actual).toBeTokenizedProperly(tokenizer, expected);
        });

        test.each([
            // simple cases
            {
                actual: '!#endif something',
                expected: [
                    { fragment: '!#endif something', scopes: [BASE_SCOPE, 'invalid.illegal.preprocessor'] },
                ],
            },
        ])('should work for invalid case \'$actual\'', ({ actual, expected }) => {
            expect(actual).toBeTokenizedProperly(tokenizer, expected);
        });
    });

    describe('!#safari_cb_affinity', () => {
        test.each([
            {
                actual: '!#safari_cb_affinity(general)',
                expected: [
                    { fragment: '!#safari_cb_affinity', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: '(', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                    { fragment: 'general', scopes: [BASE_SCOPE, 'constant.language.contentblocker.name'] },
                    { fragment: ')', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                ],
            },
            {
                actual: '!#safari_cb_affinity(general,privacy)',
                expected: [
                    { fragment: '!#safari_cb_affinity', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: '(', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                    { fragment: 'general', scopes: [BASE_SCOPE, 'constant.language.contentblocker.name'] },
                    { fragment: ',', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                    { fragment: 'privacy', scopes: [BASE_SCOPE, 'constant.language.contentblocker.name'] },
                    { fragment: ')', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                ],
            },
            {
                actual: '!#safari_cb_affinity(all)',
                expected: [
                    { fragment: '!#safari_cb_affinity', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: '(', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                    { fragment: 'all', scopes: [BASE_SCOPE, 'constant.language.contentblocker.name'] },
                    { fragment: ')', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                ],
            },
            {
                actual: '!#safari_cb_affinity(advanced)',
                expected: [
                    { fragment: '!#safari_cb_affinity', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: '(', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                    { fragment: 'advanced', scopes: [BASE_SCOPE, 'constant.language.contentblocker.name'] },
                    { fragment: ')', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                ],
            },
            {
                actual: '!#safari_cb_affinity(privacy,advanced)',
                expected: [
                    { fragment: '!#safari_cb_affinity', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: '(', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                    { fragment: 'privacy', scopes: [BASE_SCOPE, 'constant.language.contentblocker.name'] },
                    { fragment: ',', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                    { fragment: 'advanced', scopes: [BASE_SCOPE, 'constant.language.contentblocker.name'] },
                    { fragment: ')', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                ],
            },
        ])("valid: '$actual'", ({ actual, expected }) => {
            expect(actual).toBeTokenizedProperly(tokenizer, expected);
        });

        test.each([
            {
                actual: '!#safari_cb_affinity all',
                expected: [
                    { fragment: '!#safari_cb_affinity', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: ' all', scopes: [BASE_SCOPE, 'invalid.illegal'] },
                ],
            },
            {
                actual: '!#safari_cb_affinity (all)',
                expected: [
                    { fragment: '!#safari_cb_affinity', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: ' (all)', scopes: [BASE_SCOPE, 'invalid.illegal'] },
                ],
            },
            {
                actual: '!#safari_cb_affinity(social, other)',
                expected: [
                    { fragment: '!#safari_cb_affinity', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                    { fragment: '(', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                    { fragment: 'social', scopes: [BASE_SCOPE, 'constant.language.contentblocker.name'] },
                    { fragment: ',', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
                    { fragment: ' other)', scopes: [BASE_SCOPE, 'invalid.illegal'] },
                ],
            },
        ])("invalid case '$actual'", ({ actual, expected }) => {
            expect(actual).toBeTokenizedProperly(tokenizer, expected);
        });
    });

    describe('!#include', () => {
        test('valid', () => {
            expect('!#include /sections/ads.txt').toBeTokenizedProperly(tokenizer, [
                { fragment: '!#include', scopes: [BASE_SCOPE, 'keyword.preprocessor.directive'] },
                { fragment: ' ', scopes: [BASE_SCOPE] },
                { fragment: '/sections/ads.txt', scopes: [BASE_SCOPE, 'string.unquoted'] },
            ]);
        });

        test('invalid: the file is missing', () => {
            expect('!#include').toBeTokenizedProperly(tokenizer, [
                { fragment: '!#include', scopes: [BASE_SCOPE, 'invalid.illegal.preprocessor'] },
            ]);
        });
    });

    test('unknown directive', () => {
        expect('!#unknown value').toBeTokenizedProperly(tokenizer, [
            { fragment: '!#unknown value', scopes: [BASE_SCOPE, 'invalid.illegal.preprocessor'] },
        ]);
    });
});

describe('Hints', () => {
    test.each(['NOT_OPTIMIZED', 'NOT_VALIDATE'])('!+ %s', (hint) => {
        expect(`!+ ${hint}`).toBeTokenizedProperly(tokenizer, [
            { fragment: '!+', scopes: [BASE_SCOPE, 'keyword.preprocessor.hint'] },
            { fragment: ' ', scopes: [BASE_SCOPE] },
            { fragment: hint, scopes: [BASE_SCOPE, 'keyword.control.hint.name'] },
        ]);
    });

    test.each(['PLATFORM', 'NOT_PLATFORM'])('!+ %s with parameters', (hint) => {
        expect(`!+ ${hint}(windows, ext_chromium_mv3)`).toBeTokenizedProperly(tokenizer, [
            { fragment: '!+', scopes: [BASE_SCOPE, 'keyword.preprocessor.hint'] },
            { fragment: ' ', scopes: [BASE_SCOPE] },
            { fragment: hint, scopes: [BASE_SCOPE, 'keyword.control.hint.name'] },
            { fragment: '(', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
            { fragment: 'windows', scopes: [BASE_SCOPE, 'constant.language.platform.name'] },
            { fragment: ',', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
            { fragment: ' ', scopes: [BASE_SCOPE] },
            { fragment: 'ext_chromium_mv3', scopes: [BASE_SCOPE, 'constant.language.platform.name'] },
            { fragment: ')', scopes: [BASE_SCOPE, 'keyword.control.characters'] },
        ]);
    });
});
