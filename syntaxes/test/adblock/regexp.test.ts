/**
 * @file Tests for the regular expressions in the rules.
 */
import {
    beforeAll,
    describe,
    expect,
    test,
} from 'vitest';

import { BASE_SCOPE } from '../../utils/constants';
import { type AdblockTokenizer, getAdblockTokenizer } from '../../utils/get-adblock-tokenizer';

const REGEXP = [BASE_SCOPE, 'string.regexp.adblock'];
const CHARACTER_SET = 'constant.other.character-class.set.regexp';
const ESCAPE = 'constant.character.escape.regexp';
const ANCHOR = 'keyword.control.anchor.regexp';
const BACK_REFERENCE = 'keyword.other.back-reference.regexp';
const QUANTIFIER = 'keyword.operator.quantifier.regexp';
const GROUP = 'punctuation.definition.group.regexp';
const GROUP_TYPE = 'punctuation.definition.group.assertion.regexp';
const CHARACTER_CLASS = 'constant.other.character-class.regexp';
const CHARACTER_CLASS_BORDER = 'punctuation.definition.character-class.regexp';

let tokenizer: AdblockTokenizer;

beforeAll(async () => {
    tokenizer = await getAdblockTokenizer();
});

describe('regular expressions', () => {
    /**
     * Checks the tokens of a part in the middle of a regular expression.
     *
     * @param tokens Text and additional scopes of each expected token.
     */
    const expectTokens = (...tokens: [text: string, ...scopes: string[]][]): void => {
        const source = tokens.map(([text]) => text).join('');

        expect(`/a${source}z/`).toBeTokenizedProperly(tokenizer, [
            { fragment: '/', scopes: [BASE_SCOPE, 'punctuation.definition.string.begin.regexp.adblock'] },
            { fragment: 'a', scopes: REGEXP },
            ...tokens.map(([fragment, ...scopes]) => ({ fragment, scopes: [...REGEXP, ...scopes] })),
            { fragment: 'z', scopes: REGEXP },
            { fragment: '/', scopes: [BASE_SCOPE, 'punctuation.definition.string.end.regexp.adblock'] },
        ]);
    };

    test.each([
        [String.raw`\d`, CHARACTER_SET],
        [String.raw`\n`, ESCAPE],
        [String.raw`\0`, ESCAPE],
        [String.raw`\x41`, ESCAPE],
        [String.raw`\u0041`, ESCAPE],
        [String.raw`\/`, ESCAPE],
        [String.raw`\.`, ESCAPE],
        [String.raw`\b`, ANCHOR],
        [String.raw`\B`, ANCHOR],
        ['^', ANCHOR],
        ['$', ANCHOR],
        [String.raw`\1`, BACK_REFERENCE],
        [String.raw`\12`, BACK_REFERENCE],
        ['|', 'keyword.operator.or.regexp'],
        ['*', QUANTIFIER],
        ['+?', QUANTIFIER],
        ['{2}', QUANTIFIER],
        ['{2,}?', QUANTIFIER],
        ['{2,3}', QUANTIFIER],
    ])('%s has its own scope', (text, scope) => {
        expectTokens([text, scope]);
    });

    test('group', () => {
        expectTokens(['(', GROUP], ['b'], [')', GROUP]);
    });

    test.each(['?:', '?=', '?!', '?<=', '?<!', '?<name>', '?P<name>'])('group that starts with %s', (type) => {
        expectTokens(['(', GROUP], [type, GROUP_TYPE], ['b'], [')', GROUP]);
    });

    test('character class', () => {
        expectTokens(
            ['[', CHARACTER_CLASS, CHARACTER_CLASS_BORDER],
            ['^', CHARACTER_CLASS, 'keyword.operator.negation.regexp'],
            ['b', CHARACTER_CLASS],
            [String.raw`\]`, CHARACTER_CLASS, ESCAPE],
            [']', CHARACTER_CLASS, CHARACTER_CLASS_BORDER],
        );
    });
});
