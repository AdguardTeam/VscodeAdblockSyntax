/**
 * @file Tests for the model of the grammar.
 */
import { readFile } from 'node:fs/promises';

import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

import { createGrammarModel } from '../../grammar-coverage/grammar-model';
import { ADBLOCK_GRAMMAR_PATH } from '../../utils/constants';

import { createCutter } from './helpers';

const GRAMMAR = String.raw`
scopeName: text.test
patterns:
  - include: "#comment"
  - { match: "(a)|\\d", captures: { "1": { name: letter } } }
repository:
  comment:
    match: '!(''|b)?' # Comment
    name: comment
  block:
    begin: |-
      (?x)
      (<)      # Opening bracket
      (?:
          foo  # First
        | b a* # Second
          (?!c?)
      )
    end: (>)|$
    captures:
      2: {}
      1: { name: bracket }
    endCaptures:
      1:
        patterns:
          - include: source.other
          - include: $self
          - include: $base
    patterns:
      - begin: \(
        while: \G
        beginCaptures:
          0: { patterns: [{ match: x }] }
        whileCaptures:
          0: { name: parenthesis }
        patterns:
          - include: text.test#comment
`;

describe('parts of a grammar', () => {
    const cut = createCutter(GRAMMAR);
    const {
        regexes, includes, coverage, taggedSource,
    } = createGrammarModel('folder/test.yaml', GRAMMAR);
    const { statementMap, branchMap, fnMap } = coverage;
    const cutStatement = ({ statementId }: { statementId: number }): string => cut(statementMap[statementId]);
    const getFunctionName = ({ functionId }: { functionId?: number }): string | undefined => fnMap[functionId!]?.name;

    test('functions', () => {
        expect(Object.values(fnMap)).toEqual([
            expect.objectContaining({ name: 'comment', line: 7 }),
            expect.objectContaining({ name: 'block', line: 10 }),
        ]);
        expect(Object.values(fnMap).map(({ decl, loc }) => [cut(decl), cut(loc)])).toEqual([
            ['comment', "comment: match: '!(''|b)?' # Comment name: comment"],
            ['block', expect.stringMatching(/^block: begin: .* include: text\.test#comment$/)],
        ]);
    });

    test('regexes', () => {
        expect(regexes.map(({ key }) => key)).toEqual(['match', 'match', 'match', 'begin', 'while', 'begin', 'end']);
        expect(regexes.map((regex) => [regex.place, cutStatement(regex), getFunctionName(regex)])).toEqual([
            ['test.yaml:5:7', String.raw`match: "(a)|\\d"`, undefined],
            ['test.yaml:8:5', "match: '!(''|b)?'", 'comment'],
            ['test.yaml:33:29', 'match: x', 'block'],
            ['test.yaml:30:9', String.raw`begin: \(`, 'block'],
            ['test.yaml:31:9', String.raw`while: \G`, 'block'],
            ['test.yaml:11:5', expect.stringMatching(/^begin: \|- \(\?x\) .* \)$/), 'block'],
            ['test.yaml:19:5', 'end: (>)|$', 'block'],
        ]);
    });

    test('branch points', () => {
        expect(regexes.map(({ branchIds }) => branchIds.map((id) => {
            const {
                type, line, loc, locations,
            } = branchMap[id ?? 0] ?? {};

            return type && [type, line, cut(loc), locations.map(cut)];
        }))).toEqual([
            [['alternation', 5, String.raw`(a)|\\d`, ['(a)', String.raw`\\d`]]],
            [['optional', 8, "(''|b)?", ["(''|b)", '?']], ['alternation', 8, "''|b", ["''", 'b']]],
            [],
            [],
            [],
            [
                ['alternation', 15, 'foo  # First | b a* # Second (?!c?)', ['foo', 'b a* # Second (?!c?)']],
                ['repeat', 16, 'a*', ['a']],
                // Content of a negative lookahead
                undefined,
            ],
            [['alternation', 19, '(>)|$', ['(>)', '$']]],
        ]);
    });

    test('further lines of the regexes', () => {
        const [{ branchIds, lines }, ...others] = regexes.filter((regex) => regex.lines.length > 0);

        expect(others).toEqual([]);
        expect(lines.map((line) => {
            const [point, outcome] = line.branch ?? [];

            return [cutStatement(line), point !== undefined && cut(branchMap[branchIds[point]!].locations[outcome!])];
        })).toEqual([
            ['(<)      # Opening bracket', false],
            ['(?:', false],
            ['foo  # First', 'foo'],
            ['b a* # Second', 'b a* # Second (?!c?)'],
            ['(?!c?)', 'b a* # Second (?!c?)'],
        ]);
    });

    test('captures', () => {
        expect(regexes.map(({ captures }) => captures.map((capture) => (
            [cutStatement(capture), capture.group, capture.hasName, capture.hasPatterns]
        )))).toEqual([
            [['"1": { name: letter }', 1, true, false]],
            [],
            [],
            [['0: { patterns: [{ match: x }] }', 0, false, true]],
            [['0: { name: parenthesis }', 0, true, false]],
            [['1: { name: bracket }', 1, true, false], ['2: {}', 2, false, false]],
            [['1: patterns: - include: source.other - include: $self - include: $base', 1, false, true]],
        ]);
    });

    test('includes', () => {
        expect(includes.map((include) => [cutStatement(include), getFunctionName(include)])).toEqual([
            ['include: "#comment"', 'comment'],
            ['include: $self', undefined],
            ['include: $base', undefined],
            ['include: text.test#comment', 'comment'],
        ]);
    });

    test('tags', () => {
        const wrapInclude = (id: number, include: string): object => ({
            patterns: [
                { begin: `(?#<${id})(?!)`, patterns: [{ include }] },
                { include },
                { begin: `(?#>${id})(?!)`, patterns: [{ include }] },
            ],
        });

        expect(parse(taggedSource)).toEqual({
            scopeName: 'text.test',
            patterns: [
                wrapInclude(0, '#comment'),
                { match: String.raw`(?#r0)(a)|\d`, captures: { 1: { name: 'letter' } } },
            ],
            repository: {
                comment: { match: "(?#r1)!('|b)?", name: 'comment' },
                block: {
                    begin: `(?#r5)${parse(GRAMMAR).repository.block.begin}`,
                    end: '(?#r6)(>)|$',
                    captures: { 1: { name: 'bracket' }, 2: {} },
                    endCaptures: {
                        1: {
                            patterns: [
                                { include: 'source.other' },
                                wrapInclude(1, '$self'),
                                wrapInclude(2, '$base'),
                            ],
                        },
                    },
                    patterns: [{
                        begin: String.raw`(?#r3)\(`,
                        while: String.raw`(?#r4)\G`,
                        beginCaptures: { 0: { patterns: [{ match: '(?#r2)x' }] } },
                        whileCaptures: { 0: { name: 'parenthesis' } },
                        patterns: [wrapInclude(3, 'text.test#comment')],
                    }],
                },
            },
        });
    });

    test('there are no hits', () => {
        const {
            path, s, b, f,
        } = coverage;

        expect(path).toBe('folder/test.yaml');
        expect(s).toEqual(Object.fromEntries(Object.keys(statementMap).map((id) => [id, 0])));
        expect(f).toEqual(Object.fromEntries(Object.keys(fnMap).map((id) => [id, 0])));
        expect(b).toEqual(Object.fromEntries(
            Object.entries(branchMap).map(([id, { locations }]) => [id, locations.map(() => 0)]),
        ));
    });
});

test('an empty alternative is shown at the `|` next to it', () => {
    const source = 'patterns:\n  - match: (|a|)b|\n';
    const { branchMap } = createGrammarModel('test.yaml', source).coverage;

    expect(Object.values(branchMap).map(({ locations }) => locations.map(createCutter(source)))).toEqual([
        ['(|a|)b', '|'],
        ['|', 'a', '|'],
    ]);
});

test('regexes without branch data', () => {
    const {
        taggedSource, regexes, coverage, warnings,
    } = createGrammarModel('test.yaml', String.raw`
patterns:
  - match: "(?<name>a)|b"
  - match: "\x41|b"
`);

    expect(warnings).toEqual([
        'test.yaml:3:5: No branch data for the regex: Unsupported or unclosed group at position 0',
        'test.yaml:4:5: No branch data for the regex: The form of the string is not supported',
    ]);
    expect(regexes.map(({ branchIds, lines }) => [branchIds, lines])).toEqual([[[], []], [[], []]]);
    // Their matches also count, so they have tags
    expect(parse(taggedSource)).toEqual({ patterns: [{ match: '(?#r0)(?<name>a)|b' }, { match: '(?#r1)A|b' }] });
    expect(Object.keys(coverage.s)).toHaveLength(2);
    expect(coverage.b).toEqual({});
});

describe('forms that are not supported', () => {
    test.each([
        ['patterns: *alias', '3:11', 'The coverage supports only a list here'],
        ['patterns: [*alias]', '3:12', 'The coverage supports only a map here'],
        ['patterns: [{ match: *alias }]', '3:21', 'The coverage supports only a non-empty string here'],
        ['patterns: [{ match: "" }]', '3:21', 'The coverage supports only a non-empty string here'],
        ['patterns: [{ match: 5 }]', '3:21', 'The coverage supports only a non-empty string here'],
        ['patterns: [{ match: a, captures: [{}] }]', '3:34', 'The coverage supports only a map here'],
        ['patterns: [{ include: *alias }]', '3:23', 'The coverage supports only a non-empty string here'],
        // It is a comment without quotes
        ['patterns:\n  - include: #a', '4:14', 'The coverage supports only a non-empty string here'],
        ['patterns: [{ include: "#a" }]', '3:23', 'The repository has no `a` entry'],
        ['patterns: [{ include: "text.test#a" }]', '3:23', 'The repository has no `a` entry'],
        ['repository: { a: *alias }', '3:18', 'The coverage supports only a map here'],
        ['repository: { a: { include: "#a" } }', '3:29', 'The coverage does not support `include` here'],
        ['repository: { a: { repository: {} } }', '3:32', 'The coverage does not support `repository` here'],
        ['injections: {}', '3:13', 'The coverage does not support `injections` here'],
        // Keys without a value
        ['repository:', '3:12', 'The coverage supports only a map here'],
        ['repository: { a }', '3:15', 'The coverage supports only a map here'],
    ])('%j', (source, place, message) => {
        const grammar = `name: &alias Test\nscopeName: text.test\n${source}`;

        expect(() => createGrammarModel('folder/test.yaml', grammar)).toThrow(
            new Error(`test.yaml:${place}: ${message}`),
        );
    });

    test('syntax error', () => {
        expect(() => createGrammarModel('test.yaml', 'name: Test\npatterns: "a')).toThrow(
            new Error('test.yaml:2:13: Missing closing "quote'),
        );
    });

    test('empty file', () => {
        expect(() => createGrammarModel('test.yaml', '')).toThrow(
            new Error('test.yaml:1:1: The coverage supports only a map here'),
        );
    });
});

test('every part of the real grammar has its own place', async () => {
    const source = await readFile(ADBLOCK_GRAMMAR_PATH, 'utf8');
    const { statementMap, branchMap, fnMap } = createGrammarModel(ADBLOCK_GRAMMAR_PATH, source).coverage;

    // The reports would merge two parts at the same place. For a branch point, this is the place of its first outcome.
    [
        Object.values(statementMap),
        Object.values(branchMap).map(({ locations }) => locations[0]),
        ...Object.values(branchMap).map(({ locations }) => locations),
        Object.values(fnMap).map(({ loc }) => loc),
    ].forEach((locations) => {
        expect(new Set(locations.map((location) => JSON.stringify(location))).size).toBe(locations.length);
    });
});
