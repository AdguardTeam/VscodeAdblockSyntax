/**
 * @file Tests for the places of the characters of the YAML strings.
 */
import { describe, expect, test } from 'vitest';
import { parseDocument, type Scalar } from 'yaml';

import { getCharacterPositions } from '../../grammar-coverage/character-positions';

/**
 * Cuts the characters of a string out of the YAML source.
 *
 * @param source YAML source, the string is in the `match` key.
 *
 * @returns Source of each character. If two characters are next to each other in the string but not in the file, then
 * the source of the first one contains everything between them.
 */
const cutCharacters = (source: string): string[] => {
    const string = parseDocument(source).get('match', true) as Scalar<string>;
    const positions = getCharacterPositions(source, string);

    expect(positions).toHaveLength(string.value.length + 1);

    return positions.slice(0, -1).map((position, index) => source.slice(position, positions[index + 1]));
};

describe('source of each character', () => {
    test.each([
        ['plain string', String.raw`match: a\d#é # comment`, ['a', '\\', 'd', '#', 'é']],
        ['plain string at the end of the file', 'match: ab', ['a', 'b']],
        ['single quotes', String.raw`match: 'a''\n' # comment`, ['a', "''", '\\', 'n']],
        [
            'double quotes',
            String.raw`match: "a'\\d\"\/\b\f\n\r\t\u00e9\u00C9" # comment`,
            ['a', "'", '\\\\', 'd', '\\"', '\\/', '\\b', '\\f', '\\n', '\\r', '\\t', '\\u00e9', '\\u00C9'],
        ],
        ['characters with two UTF-16 units', 'match: "\u{1F6AB}\\ud83d\\udeab"', [
            '\ud83d',
            '\udeab',
            String.raw`\ud83d`,
            String.raw`\udeab`,
        ]],
        ['block', 'match: |-\n    a\\\n      b\n\n    c\nname: x\n', [
            'a',
            '\\',
            '\n    ',
            ' ',
            ' ',
            'b',
            '\n',
            '\n    ',
            'c',
        ]],
        ['block with a comment and with empty lines around it', 'match: |- # x\n \n  a\n \n\nname: x\n', ['\n  ', 'a']],
        ['block that keeps the last line break', 'match: |\n  a\n\nname: x\n', ['a', '\n']],
        ['block with Windows line breaks', 'match: |-\r\n  a\r\n  b\r\nname: x\r\n', ['a', '\r\n  ', 'b']],
        ['block that begins with a tab', 'match: |-\n  \ta\n    b\n', ['\t', 'a', '\n  ', ' ', ' ', 'b']],
        ['empty block', 'match: |-\nname: x\n', []],
    ])('%s', (_, source, expected) => {
        expect(cutCharacters(source)).toEqual(expected);
    });
});

describe('strings that are not supported', () => {
    test.each([
        ['folded plain string', 'match: a\n  b'],
        ['folded string in single quotes', "match: 'a\n  b'"],
        ['folded string in double quotes', 'match: "a\n  b"'],
        ['folded block', 'match: >-\n  a\n  b'],
        ['folded block with the same text as its header', 'match: >-\n  >-'],
        ['block with its own indentation', 'match: |2-\n    a'],
        ['rare escape', String.raw`match: "\x41"`],
    ])('%s', (_, source) => {
        expect(() => cutCharacters(source)).toThrow('The form of the string is not supported');
    });
});
