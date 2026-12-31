/**
 * @file Tests for the model of the grammar.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

import { createGrammarModel } from '../../grammar-coverage/grammar-model';

import { createCutter } from './helpers';

const GRAMMAR = String.raw`
scopeName: text.test
patterns:
  - include: "#comment"
  - match: "a|\\d"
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
    patterns:
      - begin: \(
        while: \G
        whileCaptures:
          0: { name: parenthesis }
        patterns:
          - include: text.test#comment
`;

describe('parts of a grammar', () => {
    const cut = createCutter(GRAMMAR);
    const {
        regexes, includes, coverage, taggedSource,
    } = createGrammarModel('test.yaml', GRAMMAR);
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
        expect(regexes.map((regex) => [regex.line, cutStatement(regex), getFunctionName(regex)])).toEqual([
            [5, String.raw`match: "a|\\d"`, undefined],
            [8, "match: '!(''|b)?'", 'comment'],
            [29, String.raw`begin: \(`, 'block'],
            [30, String.raw`while: \G`, 'block'],
            [11, expect.stringMatching(/^begin: \|- \(\?x\) .* \)$/), 'block'],
            [19, 'end: (>)|$', 'block'],
        ]);
    });

    test('branch points', () => {
        expect(regexes.map(({ branchIds }) => branchIds.map((id) => {
            const { type, loc, locations } = branchMap[id ?? 0] ?? {};

            return type && [type, cut(loc), locations.map(cut)];
        }))).toEqual([
            [['alternation', String.raw`a|\\d`, ['a', String.raw`\\d`]]],
            [['optional', "(''|b)?", ["(''|b)", '?']], ['alternation', "''|b", ["''", 'b']]],
            [],
            [],
            [
                ['alternation', 'foo  # First | b a* # Second (?!c?)', ['foo', 'b a* # Second (?!c?)']],
                ['repeat', 'a*', ['a']],
                // Content of a negative lookahead
                undefined,
            ],
            [['alternation', '(>)|$', ['(>)', '$']]],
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
            [],
            [],
            [],
            [['0: { name: parenthesis }', 0, true, false]],
            [['1: { name: bracket }', 1, true, false], ['2: {}', 2, false, false]],
            [['1: patterns: - include: source.other - include: $self', 1, false, true]],
        ]);
    });

    test('includes', () => {
        expect(includes.map((include) => [cutStatement(include), getFunctionName(include)])).toEqual([
            ['include: "#comment"', 'comment'],
            ['include: $self', undefined],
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
                { match: String.raw`(?#r0)a|\d` },
            ],
            repository: {
                comment: { match: "(?#r1)!('|b)?", name: 'comment' },
                block: {
                    begin: `(?#r4)${parse(GRAMMAR).repository.block.begin}`,
                    end: '(?#r5)(>)|$',
                    captures: { 1: { name: 'bracket' }, 2: {} },
                    endCaptures: {
                        1: {
                            patterns: [
                                { include: 'source.other' },
                                wrapInclude(1, '$self'),
                            ],
                        },
                    },
                    patterns: [{
                        begin: String.raw`(?#r2)\(`,
                        while: String.raw`(?#r3)\G`,
                        whileCaptures: { 0: { name: 'parenthesis' } },
                        patterns: [wrapInclude(2, 'text.test#comment')],
                    }],
                },
            },
        });
    });

    test('there are no hits', () => {
        const { s, b, f } = coverage;

        expect(Object.keys(s)).toEqual(Object.keys(statementMap));
        expect(Object.keys(b)).toEqual(Object.keys(branchMap));
        expect(Object.keys(f)).toEqual(Object.keys(fnMap));
        expect(new Set([...Object.values(s), ...Object.values(b).flat(), ...Object.values(f)])).toEqual(new Set([0]));
    });
});

test('regexes without branch data', () => {
    const { regexes, coverage, warnings } = createGrammarModel('test.yaml', String.raw`
patterns:
  - match: "(?<name>a)|b"
  - match: "\x41|b"
`);

    expect(warnings).toEqual([
        'No branch data for the regex in line 3: Unsupported or unclosed group at position 0',
        'No branch data for the regex in line 4: The form of the string is not supported',
    ]);
    expect(regexes).toHaveLength(2);
    expect(Object.keys(coverage.s)).toHaveLength(2);
    expect(coverage.b).toEqual({});
});

describe('forms that are not supported', () => {
    test.each([
        ['patterns: *alias', 'The coverage supports only a list here'],
        ['patterns: [*alias]', 'The coverage supports only a map here'],
        ['patterns: [{ match: *alias }]', 'The coverage supports only a regex here'],
        ['patterns: [{ match: "" }]', 'The coverage supports only a regex here'],
        ['patterns: [{ match: a, captures: [{}] }]', 'The coverage supports only a map here'],
        ['patterns: [{ include: "#a" }]', 'The repository has no `a` entry'],
        ['repository: { a: { include: "#a" } }', 'The coverage does not support `include` here'],
        ['repository: { a: { repository: {} } }', 'The coverage does not support `repository` here'],
        ['injections: {}', 'The coverage does not support `injections` here'],
    ])('%s', (source, message) => {
        expect(() => createGrammarModel('test.yaml', `name: &alias Test\nscopeName: text.test\n${source}`)).toThrow(
            new Error(`${message}, see line 3 of the grammar`),
        );
    });

    test('syntax error', () => {
        expect(() => createGrammarModel('test.yaml', 'patterns: [')).toThrow(/^Flow sequence .* at line 1, column 12/);
    });
});

test('every part of the real grammar has its own place', async () => {
    const path = join(__dirname, '../../adblock.yaml-tmlanguage');
    const { statementMap, branchMap, fnMap } = createGrammarModel(path, await readFile(path, 'utf8')).coverage;

    // The reports would merge two parts at the same place
    [
        Object.values(statementMap),
        Object.values(branchMap).map(({ loc }) => loc),
        ...Object.values(branchMap).map(({ locations }) => locations),
        Object.values(fnMap).map(({ loc }) => loc),
    ].forEach((locations) => {
        expect(new Set(locations.map((location) => JSON.stringify(location))).size).toBe(locations.length);
    });
});
