/**
 * @file Tests for the instrumented copies of the regexes.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
    beforeAll,
    describe,
    expect,
    test,
} from 'vitest';
import { loadWASM, OnigScanner } from 'vscode-oniguruma';
import { parse } from 'yaml';

import { type Branch, instrumentRegex } from '../../grammar-coverage/regex-instrument';
import { type Range } from '../../grammar-coverage/regex-structure';
import { ADBLOCK_GRAMMAR_PATH } from '../../utils/constants';

const SYNTAXES_FOLDER = join(__dirname, '../..');

const ANCHORS = ['^', '$', '\\A', '\\b', '\\B', '\\G', '\\K', '\\y', '\\Y', '\\z', '\\Z'];

/**
 * Creates a function that finds the first match of a regex.
 *
 * @param regex Text of the regex.
 *
 * @returns Function that gives the places of the whole match and of the groups in a text, or null if there is no match.
 */
const createFinder = (regex: string): ((text: string) => (string | undefined)[] | null) => {
    const scanner = new OnigScanner([regex]);

    return (text) => scanner.findNextMatchSync(text, 0)?.captureIndices.map(({ start, end }) => (
        // The start is a very high number if the group is not a part of the match. If the text has non-ASCII
        // characters, then it is the end of the text, so the outcomes would be wrong.
        start <= text.length ? `${start}-${end}` : undefined
    )) ?? null;
};

/**
 * Creates a function that finds the first match of a regex and of its instrumented copy, and checks that they are the
 * same.
 *
 * @param regex Text of the regex.
 *
 * @returns Function that gives the outcomes that are a part of the match, or null if there is no match. Each outcome is
 * a text from the regex, and the quantifier, for example `?`, means that the optional part is skipped.
 */
const createOutcomeFinder = (regex: string): ((text: string) => string[] | null) => {
    const {
        copy, groupNumbers, points, markers,
    } = instrumentRegex(regex);
    const [findOriginal, findCopy] = [regex, copy].map(createFinder);

    return (text) => {
        const groups = findCopy(text);

        expect(groups && groupNumbers.map((number) => groups[number])).toEqual(findOriginal(text));

        return groups && markers.filter(({ group }) => groups[group]).map(({ branch: [point, outcome] }) => {
            const { start, end } = points[point].outcomes[outcome];

            return regex.slice(start, end);
        });
    };
};

beforeAll(async () => {
    await loadWASM(await readFile(join(SYNTAXES_FOLDER, 'node_modules/vscode-oniguruma/release/onig.wasm')));
});

describe('instrumented copy', () => {
    test.each([
        ['ab+', 'ab+'],

        // Alternatives
        ['a|bc', 'a()|bc()'],
        ['x(a|)y', 'x(a()|())y'],
        ['(?:a|(b|c))', '(?:a()|(b()|c())())'],
        ['(?=a|b)', '(?=a()|b())'],

        // Optional and repeated parts
        ['a?', '(?:a()|())'],
        ['a??', '(?:()|a())'],
        ['a?+', '(?>a()|())'],
        ['a*', '(?:a())*'],
        ['a*?', '(?:a())*?'],
        ['a*+', '(?:a())*+'],
        ['a{0,3}', '(?:a()){0,3}'],
        ['a{0,1}b{,1}?', '(?:a()|())(?:()|b())'],
        ['(a|b)?c', '(?:(a()|b())()|())c'],
        ['(a*)?', '(?:((?:a())*)()|())'],
        [String.raw`\s*[^a]*\$*(?:b+)*`, String.raw`(?:\s())*(?:[^a]())*(?:\$())*(?:(?:b+)())*`],

        // The numbers of the groups change
        [String.raw`(a)?(['"])\2\1`, String.raw`(?:(a)()|())(['"])\4\1`],
        [String.raw`(?:\1b|(a))+`, String.raw`(?:\2b()|(a)())+`],
        [String.raw`a?(?!(x))(b)\2`, String.raw`(?:a()|())(?!(x))(b)\4`],

        // An `end` regex refers to its `begin` regex
        [String.raw`b?\1`, String.raw`(?:b()|())\1`],

        // The markers are before the whitespace and the comments
        ['(?x)\na # A\n| b # B', '(?x)\na() # A\n| b() # B'],
        ['(?x)( # Nothing\n| b ? # B\n)', '(?x)(() # Nothing\n| (?:b()|())() # B\n)'],
        ['(?x)a # A\n*', '(?x)(?:a()) # A\n*'],
    ])('%j', (regex, expected) => {
        expect(instrumentRegex(regex).copy).toBe(expected);
    });

    test.each([
        ['content of a negative lookaround', '(?!a|b?)(?<!c|d)'],
        ['content of a lookbehind', '(?<=a|b)'],
        ['repeated part that can be empty', '(?:a?|b)*(?:a?|b){2}'],
        // The engine accepts a repeated anchor or lookaround only in a group
        ['repeated anchor', ANCHORS.map((anchor) => `(?:(${anchor})|a)+`).join('')],
        ['repeated lookaround', '(?:((?=a))|b)+(?:((?!a))|b)+(?:((?<=a))|b)+(?:((?<!a))|b)+'],
        ['repeated back reference', String.raw`(a)(?:\1|b)+`],
    ])('%s has no markers', (_, regex) => {
        const { copy, points, markers } = instrumentRegex(regex);

        expect(points.length).toBeGreaterThan(0);
        expect(points.filter(({ isMeasurable }) => isMeasurable)).toEqual([]);
        expect(markers).toEqual([]);
        expect(copy).toBe(regex);
    });
});

describe('outcomes of a match', () => {
    test.each([
        ['a|b|c', 'xb', ['b']],
        ['(?:a|(b|c))+', 'ac', ['a', 'c', '(b|c)']],
        ['a?b?', 'b', ['?', 'b']],
        ['a*b*', 'aa', ['a']],
        ['a{0,2}b', 'aab', ['a']],
        // The engine tries the first alternative, but it does not lead to a match
        ['(?:a|ab)c', 'abc', ['ab']],
        ['(?:a|a?b)c', 'abc', ['a', 'a?b']],
        ['(?=a|b).', 'b', ['b']],
        [String.raw`(['"]).*?\1`, 'x = "it\'s"', ['.']],
        // The group is after its reference, so the reference can match only in a later repetition
        [String.raw`(?:\1b|(a))+`, 'aab', [String.raw`\1b`, '(a)']],
        [String.raw`(?:x|y)\1(a)`, 'xaa', null],
        // The same, but the new number of the group has two digits
        [String.raw`(?:\1b|a?a?a?a?(c))+`, 'ccb', [String.raw`\1b`, '?', '?', '?', '?', 'a?a?a?a?(c)']],
        ['a|b', 'c', null],
    ])('%j in the text %j', (regex, text, expected) => {
        expect(createOutcomeFinder(regex)(text)).toEqual(expected);
    });
});

test('branch points', () => {
    const regex = 'a(bc|d|ef)?g{0,2}(?!h|i{0,1})';
    const cut = ({ start, end }: Range): string => regex.slice(start, end);

    expect(instrumentRegex(regex).points.map((point) => (
        [point.kind, cut(point), point.outcomes.map(cut), point.isMeasurable]
    ))).toEqual([
        ['optional', '(bc|d|ef)?', ['(bc|d|ef)', '?'], true],
        ['alternation', 'bc|d|ef', ['bc', 'd', 'ef'], true],
        ['repeat', 'g{0,2}', ['g'], true],
        ['alternation', 'h|i{0,1}', ['h', 'i{0,1}'], false],
        ['optional', 'i{0,1}', ['i', '{0,1}'], false],
    ]);
});

test('branches of the items', () => {
    const regex = '(?!x)a(b|c(?:d)?(?:e)*(g))f';
    const { itemStarts, points } = instrumentRegex(regex);
    const describeBranch = ([point, outcome]: Branch): string => {
        const { start, end } = points[point].outcomes[outcome];

        return regex.slice(start, end);
    };

    expect(itemStarts.map(({ start, branch }) => [regex.slice(start), branch && describeBranch(branch)])).toEqual([
        // The content of the negative lookahead is not in the list, because it cannot be measured
        ['(?!x)a(b|c(?:d)?(?:e)*(g))f', undefined],
        ['a(b|c(?:d)?(?:e)*(g))f', undefined],
        ['(b|c(?:d)?(?:e)*(g))f', undefined],
        ['b|c(?:d)?(?:e)*(g))f', 'b'],
        ['c(?:d)?(?:e)*(g))f', 'c(?:d)?(?:e)*(g)'],
        ['(?:d)?(?:e)*(g))f', 'c(?:d)?(?:e)*(g)'],
        ['d)?(?:e)*(g))f', '(?:d)'],
        ['(?:e)*(g))f', 'c(?:d)?(?:e)*(g)'],
        ['e)*(g))f', '(?:e)'],
        ['(g))f', 'c(?:d)?(?:e)*(g)'],
        ['g))f', 'c(?:d)?(?:e)*(g)'],
        ['f', undefined],
    ]);
});

describe('real grammar', async () => {
    const grammar = parse(await readFile(ADBLOCK_GRAMMAR_PATH, 'utf8'));
    const rules = await readFile(join(SYNTAXES_FOLDER, '../test/static/rules/test_rules.txt'), 'utf8');
    const regexes = new Set<string>();

    JSON.stringify(grammar, (key, value) => {
        if (['match', 'begin', 'end', 'while'].includes(key) && typeof value === 'string') {
            regexes.add(value);
        }

        return value;
    });

    test.each([...regexes])('the copy of the regex gives the same result: %j', (regex) => {
        rules.split('\n').forEach(createOutcomeFinder(regex));
    });
});
