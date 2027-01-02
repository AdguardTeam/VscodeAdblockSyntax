/**
 * @file Tests for the parser of the regexes.
 */
import { describe, expect, test } from 'vitest';

import { type Alternative, parseRegex, type Range } from '../../grammar-coverage/regex-structure';

/**
 * Describes the structure of a regex in a short form. The text of each part is cut out of the regex by its place.
 *
 * @param regex Text of the regex.
 * @param alternatives Alternatives to describe.
 *
 * @returns Items separated by spaces, alternatives separated by `|`, and groups in the form of `<type: content>`.
 */
const describeStructure = (regex: string, alternatives: Alternative[] = parseRegex(regex)): string => {
    const cut = ({ start, end }: Range): string => regex.slice(start, end);

    return alternatives.map(({ items }) => items.map(({ atom, group, quantifier }) => {
        const text = group ? `<${group.kind}: ${describeStructure(regex, group.alternatives)}>` : cut(atom);

        return `${text}${quantifier ? ` ${cut(quantifier)}` : ''}`;
    }).join(' ')).join(' | ');
};

describe('structure', () => {
    test.each([
        // Atoms
        ['abc', 'a b c'],
        ['a.^$', 'a . ^ $'],
        ['\u{1F6AB}é+', '\u{1F6AB} é +'],
        [String.raw`\d\.\\\/\(`, String.raw`\d \. \\ \/ \(`],
        [String.raw`\x7F4\x{1f6AB}\u00e9\p{L}\P{^L}\0`, String.raw`\x7F 4 \x{1f6AB} \u00e9 \p{L} \P{^L} \0`],

        // Character classes
        ['[a-z]+[^a|(]', '[a-z] + [^a|(]'],
        ['[]a][^]a]', '[]a] [^]a]'],
        [String.raw`[\]a][\\]`, String.raw`[\]a] [\\]`],
        ['[[:alpha:]_][a[b]]c', '[[:alpha:]_] [a[b]] c'],

        // Quantifiers
        ['a?b*c+', 'a ? b * c +'],
        ['a??b*?c+?', 'a ?? b *? c +?'],
        ['a?+b*+c++', 'a ?+ b *+ c ++'],
        ['a{2}b{2,}c{2,3}d{,3}', 'a {2} b {2,} c {2,3} d {,3}'],
        ['a{2,}?b{2,3}?', 'a {2,}? b {2,3}?'],
        ['a{}{b}{,}', 'a { } { b } { , }'],

        // Groups
        ['(a)(?:b)(?>c)', '<capture: a> <non-capture: b> <non-capture: c>'],
        ['(?i:a)(?-i:b)(?m-i:c)', '<non-capture: a> <non-capture: b> <non-capture: c>'],
        ['(?=a)(?!b)', '<lookahead: a> <negative-lookahead: b>'],
        ['(?<=a)(?<!b)', '<lookbehind: a> <negative-lookbehind: b>'],
        ['((a)*b)+', '<capture: <capture: a> * b> +'],
        ['()', '<capture: >'],

        // Alternatives
        ['a|bc|d', 'a | b c | d'],
        ['a|', 'a | '],
        ['(|a)', '<capture:  | a>'],
        ['(a|(b|c)?)', '<capture: a | <capture: b | c> ?>'],

        // Comments and options
        ['a(?#comment (|)b', 'a b'],
        [String.raw`a(?#\))b`, 'a b'],
        ['(?i)(?m)a |b', 'a   | b'],
        ['(?i)(?mx)a b', 'a b'],
        ['a b#c', 'a   b # c'],
        ['(?x) a b # comment (|\n + | c # another one', 'a b + | c'],
        ['(?x)a\t\f\rb\vc', 'a b \v c'],
        [String.raw`(?x)[ #]\#\ ( a )`, String.raw`[ #] \# \  <capture: a>`],
    ])('%j', (regex, expected) => {
        expect(describeStructure(regex)).toBe(expected);
    });
});

test('places do not contain the whitespace and the comments around the parts', () => {
    const regex = '(?x)( | a b # comment\n | c * | # empty\n )';
    const [{ items: [{ atom, group }] }] = parseRegex(regex);

    expect(regex.slice(atom.start, atom.end)).toBe('( | a b # comment\n | c * | # empty\n )');
    expect(group?.alternatives.map(({ start, end }) => regex.slice(start, end))).toEqual(['', 'a b', 'c *', '']);
});

describe('quantifiers', () => {
    test.each([
        ['a?', 0, 1, 'greedy'],
        ['a*?', 0, Infinity, 'lazy'],
        ['a++', 1, Infinity, 'possessive'],
        ['a{2}', 2, 2, 'greedy'],
        ['a{2,}', 2, Infinity, 'greedy'],
        ['a{10,20}', 10, 20, 'greedy'],
        ['a{,3}?', 0, 3, 'lazy'],
    ])('%s', (regex, min, max, kind) => {
        expect(parseRegex(regex)[0].items[0].quantifier).toEqual({
            start: 1,
            end: regex.length,
            min,
            max,
            kind,
        });
    });
});

test('back references', () => {
    const [{ items }] = parseRegex(String.raw`(a)\1\0\d`);

    expect(items.map(({ backReference }) => backReference)).toEqual([undefined, 1, undefined, undefined]);
});

describe('syntax that is incorrect or not supported', () => {
    test.each([
        ['(a', 'Unsupported or unclosed group at position 2'],
        ['a)', 'Closing parenthesis without a pair at position 1'],
        ['[a', 'Unsupported or unclosed character class at position 2'],
        [String.raw`[\c]]`, 'Unsupported or unclosed character class at position 1'],
        ['a\\', 'Unsupported or unclosed escape at position 1'],
        ['(?<name>a)(b)', 'Unsupported or unclosed group at position 0'],
        ['(?~a)', 'Unsupported or unclosed group at position 0'],
        ['(*FAIL)', 'Unsupported or unclosed group at position 0'],
        [String.raw`(a)\k<1>\d`, 'Unsupported or unclosed escape at position 3'],
        [String.raw`(a)\g<1>`, 'Unsupported or unclosed escape at position 3'],
        [String.raw`(a)\10`, 'Unsupported or unclosed escape at position 3'],
        ['a(?i)b|c', 'Unsupported or unclosed group at position 1'],
        ['a|(?i)b|c', 'Unsupported or unclosed group at position 2'],
        ['((?i)a)', 'Unsupported or unclosed group at position 1'],
        ['*a', 'Quantifier without an item before it at position 1'],
        ['a|{2}b', 'Quantifier without an item before it at position 5'],
        ['a+*', 'Quantifier after another quantifier at position 3'],
        [String.raw`(a)\1?`, 'Quantifier after a back reference at position 6'],
        [String.raw`a\0?`, 'Quantifier after a back reference at position 4'],
        ['a{2}?', 'Unusual quantifier at position 5'],
        ['a{2,3}+', 'Unusual quantifier at position 7'],
        ['a{3,2}', 'Unusual quantifier at position 6'],
        ['a{0}', 'Unusual quantifier at position 4'],
    ])('%j', (regex, message) => {
        expect(() => parseRegex(regex)).toThrow(new Error(message));
    });

    test.each([
        'cA', 'C-a', 'M-a', 'o{101}', 'R', 'xZ', 'x7', 'xE3', 'u12', 'p{a-b}', 'P{a-b}',
    ])(String.raw`\%s`, (escape) => {
        expect(() => parseRegex(`\\${escape}`)).toThrow(new Error('Unsupported or unclosed escape at position 0'));
    });
});
