/**
 * @file Tests for the regex engine that measures the coverage.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';
import {
    type IGrammar,
    INITIAL,
    type IOnigLib,
    type IToken,
    parseRawGrammar,
    Registry,
} from 'vscode-textmate';
import { parse } from 'yaml';

import { createGrammarModel } from '../../grammar-coverage/grammar-model';
import { createMeasuringOnigLib, type GrammarCoverage } from '../../grammar-coverage/measuring-onig-lib';
import { ADBLOCK_GRAMMAR_PATH } from '../../utils/constants';
import { loadOnigLib } from '../../utils/onig-lib';

import { createCutter } from './helpers';

const onigLib = await loadOnigLib();

/**
 * Another grammar, which has no tags.
 */
const OTHER_GRAMMAR = JSON.stringify({
    scopeName: 'source.other',
    patterns: [{ match: 'x|y', name: 'other' }],
    repository: {},
});

/**
 * Loads a grammar.
 *
 * @param source Grammar in JSON.
 * @param lib Regex engine.
 *
 * @returns Grammar.
 */
const loadGrammar = async (source: string, lib: IOnigLib): Promise<IGrammar> => {
    const grammar = parseRawGrammar(source, 'grammar.json');
    const registry = new Registry({
        onigLib: Promise.resolve(lib),
        loadGrammar: async (scopeName) => (
            scopeName === grammar.scopeName ? grammar : parseRawGrammar(OTHER_GRAMMAR, 'grammar.json')
        ),
    });

    return (await registry.loadGrammar(grammar.scopeName))!;
};

/**
 * Tokenizes a text.
 *
 * @param source Grammar in JSON.
 * @param lines Lines of the text.
 * @param lib Regex engine.
 *
 * @returns Tokens of each line.
 */
const tokenize = async (source: string, lines: string[], lib: IOnigLib): Promise<IToken[][]> => {
    const grammar = await loadGrammar(source, lib);
    let stack = INITIAL;

    return lines.map((line) => {
        const { tokens, ruleStack } = grammar.tokenizeLine(line, stack);

        stack = ruleStack;

        return tokens;
    });
};

/**
 * Measures a grammar, and checks that the measuring does not change the tokens.
 *
 * @param source Grammar in YAML.
 * @param lines Lines of the text to tokenize.
 * @param lib Regex engine for the measuring.
 *
 * @returns Hits of the parts by the text of the parts, and the warnings.
 */
const measure = async (source: string, lines: string[], lib = onigLib) => {
    const model = createGrammarModel('grammar.yaml', source);
    const results: GrammarCoverage = { warnings: [] };
    const measuringLib = createMeasuringOnigLib(lib, model, () => results);

    expect(await tokenize(model.taggedSource, lines, measuringLib))
        .toEqual(await tokenize(JSON.stringify(parse(source)), lines, onigLib));

    const cut = createCutter(source);
    const {
        statementMap, s, branchMap, b, fnMap, f,
    } = results.data ?? model.coverage;

    return {
        statements: Object.fromEntries(Object.entries(s).map(([id, hits]) => [cut(statementMap[Number(id)]), hits])),
        branches: Object.fromEntries(Object.entries(b).map(([id, hits]) => [cut(branchMap[Number(id)].loc), hits])),
        functions: Object.fromEntries(Object.entries(f).map(([id, hits]) => [fnMap[Number(id)].name, hits])),
        warnings: [...model.warnings, ...results.warnings],
    };
};

/**
 * Measures the branches of a regex.
 *
 * @param regex Regex.
 * @param lines Texts, each one is a new line.
 * @param lib Regex engine for the measuring.
 *
 * @returns Hits of the branches by the text of the branch points.
 */
const measureBranches = async (regex: string, lines: string[], lib = onigLib) => {
    const { branches, warnings } = await measure(
        `scopeName: text.test\npatterns:\n  - match: '${regex.replaceAll("'", "''")}'\n    name: test\n`,
        lines,
        lib,
    );

    expect(warnings).toEqual([]);

    return branches;
};

test('hits of a grammar', async () => {
    const source = String.raw`
scopeName: text.test
patterns:
  - include: "#comment"
  - include: "#list"
  - include: "#unused"
repository:
  comment:
    match: ^(!)(.*)
    name: comment
    captures:
      1: { name: mark }
      2: { name: text }
  list:
    begin: |-
      (?x)
      (\[)  # Opening bracket
    end: (?:(\])|(!))$
    beginCaptures:
      1: { name: open }
    endCaptures:
      1: { name: close }
      2: { name: invalid }
    patterns:
      - match: (\d)|_
        name: item
      - include: "#word"
  word:
    match: \w+
  unused:
    match: unused
`;

    expect(await measure(source, ['! 1', '[1 2 a _]', '[3!', '!'])).toEqual({
        statements: {
            'include: "#comment"': 2,
            'include: "#list"': 2,
            'include: "#unused"': 0,
            'match: ^(!)(.*)': 2,
            '1: { name: mark }': 2,
            // The last comment has no text
            '2: { name: text }': 1,
            [String.raw`begin: |- (?x) (\[)  # Opening bracket`]: 2,
            [String.raw`(\[)  # Opening bracket`]: 2,
            [String.raw`end: (?:(\])|(!))$`]: 2,
            '1: { name: open }': 2,
            '1: { name: close }': 1,
            '2: { name: invalid }': 1,
            [String.raw`match: (\d)|_`]: 4,
            'include: "#word"': 1,
            [String.raw`match: \w+`]: 1,
            'match: unused': 0,
        },
        branches: {
            [String.raw`(\])|(!)`]: [1, 1],
            [String.raw`(\d)|_`]: [3, 1],
            '.*': [1],
        },
        // Matches that come from the entry
        functions: {
            comment: 2,
            list: 8,
            word: 1,
            unused: 0,
        },
        warnings: [],
    });
});

test('a further line of a regex counts only if its branch is a part of the match', async () => {
    const { statements } = await measure(String.raw`
scopeName: text.test
patterns:
  - match: |-
      (?x)
      a
      (?:
          b
        | c
          d?
      )
      (?!
          e
        | f
      )
`, ['ab', 'acd', 'ab', 'abe']);

    expect(statements).toEqual({
        'match: |- (?x) a (?: b | c d? ) (?! e | f )': 3,
        a: 3,
        '(?:': 3,
        b: 2,
        c: 1,
        'd?': 1,
        // The content of a negative lookahead cannot be measured, so its lines are not here
        '(?!': 3,
    });
});

test('nested includes', async () => {
    const { statements, functions } = await measure(String.raw`
scopeName: text.test
patterns:
  - include: "#outer"
repository:
  outer:
    patterns:
      - include: "#inner"
      - match: (b)
        captures:
          1:
            patterns:
              - match: b
  inner:
    match: a
`, ['ab']);

    expect(statements).toMatchObject({
        'include: "#outer"': 2,
        'include: "#inner"': 1,
        'match: a': 1,
        'match: (b)': 1,
        'match: b': 1,
    });
    // The rule inside the capture is also in the outer entry
    expect(functions).toEqual({ outer: 3, inner: 1 });
});

test('vscode-textmate drops a rule if all of its rules are missing', async () => {
    const { statements } = await measure(String.raw`
scopeName: text.test
patterns:
  - include: "#list"
repository:
  list:
    name: list
    begin: \[
    end: \]
    patterns:
      - include: "#item"
  item:
    patterns:
      - include: source.other#missing
`, ['[a]']);

    expect(Object.values(statements)).toEqual([0, 0, 0, 0]);
});

describe('branches', () => {
    test.each([
        ['alternation', 'a|b|c', ['a c', 'a'], { 'a|b|c': [2, 0, 1] }],
        ['optional part', 'ab?', ['ab', 'a a'], { 'b?': [1, 2] }],
        ['repeated part', 'ab*', ['a', 'abb'], { 'b*': [1] }],
        ['nested parts', '(?:a|b(?:c|d)?)+', ['bc', 'a'], { 'a|b(?:c|d)?': [1, 1], '(?:c|d)?': [1, 0], 'c|d': [1, 0] }],
        ['part that the regex engine gives up', '(?:a|ab)c', ['abc'], { 'a|ab': [0, 1] }],
        ['back reference', String.raw`(a|b)(c?)\1`, ['aca', 'bb'], { 'a|b': [1, 1], 'c?': [1, 1] }],
        ['lookaheads', 'a(?=b|c)(?!d|e)', ['ab', 'ac'], { 'b|c': [1, 1] }],
        ['non-ASCII text', '[éà]b?', ['é', 'àb', 'ééb'], { 'b?': [2, 2] }],
        // vscode-textmate replaces the anchor here, so the group can be measured only in the regex of the engine
        ['group that can be empty', String.raw`(?:a|\G)+(?:b|c)`, ['ab'], { 'b|c': [1, 0] }],
    ])('%s', async (_, regex, lines, branches) => {
        expect(await measureBranches(regex, lines)).toEqual(branches);
    });

    test.each([
        ['repeated part at the end', String.raw`a\s*`, 'a', { [String.raw`\s*`]: [0] }],
        ['alternative at the end', String.raw`a(?:\s|$)`, 'a', { [String.raw`\s|$`]: [0, 1] }],
        ['non-ASCII text', String.raw`.\s?`, 'é', { [String.raw`\s?`]: [0, 1] }],
        ['regex with a line break', String.raw`a(?:\n|$)`, 'a', { [String.raw`\n|$`]: [1, 0] }],
        ['escaped backslash before an n', String.raw`\\n\s*`, String.raw`\n`, { [String.raw`\s*`]: [0] }],
        ['negated line break', String.raw`[^\n]\s*`, 'a', { [String.raw`\s*`]: [0] }],
        ['line break after a negated class', String.raw`[^\]b](?:\n|$)`, 'a', { [String.raw`\n|$`]: [1, 0] }],
    ])('the line break that vscode-textmate adds: %s', async (_, regex, line, branches) => {
        expect(await measureBranches(regex, [line])).toEqual(branches);
    });

    test('the line break that vscode-textmate adds: search after the last character', async () => {
        const { branches } = await measure(String.raw`
scopeName: text.test
patterns:
  - begin: a
    end: \s|$
`, ['a', 'a b']);

        expect(branches).toEqual({ [String.raw`\s|$`]: [1, 1] });
    });
});

test('entries of captures count only if they are applied to some text', async () => {
    const { statements } = await measure(String.raw`
scopeName: text.test
patterns:
  - match: ((a)(b)?)((c)|d)(\s)
    captures:
      1:
        patterns:
          - match: a
            name: first
      2: { name: inside a group with rules }
      4: { name: outer }
      5: { name: inner }
      6: { name: line break }
      7: { name: not in the regex }
`, ['ac ', 'ad']);

    expect(statements).toMatchObject({
        '1: patterns: - match: a name: first': 2,
        'match: a': 2,
        '2: { name: inside a group with rules }': 0,
        '4: { name: outer }': 2,
        '5: { name: inner }': 1,
        // Once it is a space, and once the line break that vscode-textmate adds
        '6: { name: line break }': 1,
        '7: { name: not in the regex }': 0,
    });
});

test.each([
    ['(a)', { '1: {}': 0 }],
    ['(?<=(a))b', { '1: { name: before the match }': 0 }],
    // The first one gives a scope to the text, although the text is not a part of the match
    ['a(?=(b)(c))', { '1: { name: next to the end of the match }': 1, '2: { name: after the match }': 0 }],
    // `vscode-textmate` stops at the first entry that begins after the match
    ['(?=ab(c))(a)', { '1: { name: after the match }': 0, '2: { name: in the match }': 0 }],
    ['(a(b))', { '1: { name: text before the inner entry }': 1, '2: { patterns: [] }': 1 }],
    ['(((a))b)', { '1: { name: outer }': 1, '2: { name: no own text }': 0, '3: { patterns: [] }': 1 }],
    ['(a(b))', { '1: { name: outer, patterns: [] }': 1, '2: { name: inner }': 0 }],
])('unusual entries of captures: %s %j', async (regex, entries) => {
    const captures = Object.keys(entries).map((entry) => `\n      ${entry}`).join('');
    const { statements } = await measure(
        `scopeName: text.test\npatterns:\n  - match: ${regex}\n    captures:${captures}\n`,
        ['abcd'],
    );

    expect(statements).toMatchObject(entries);
});

test('an empty match counts only if it opens, continues or closes a rule', async () => {
    const { statements } = await measure(String.raw`
scopeName: text.test
patterns:
  - begin: (?=<)
    end: (?<=>)
    patterns:
      - match: <|>
      - match: a*
  - begin: ^-
    while: ^(?=-)
`, ['-', '-', '<a>', '<b']);

    expect(statements).toEqual({
        'begin: (?=<)': 2,
        'end: (?<=>)': 1,
        'match: <|>': 3,
        // It also has an empty match before the b
        'match: a*': 1,
        'begin: ^-': 1,
        'while: ^(?=-)': 1,
    });
});

test('a match does not count if it contains only the line break that vscode-textmate adds', async () => {
    const { statements } = await measure(String.raw`
scopeName: text.test
patterns:
  - match: \s+
`, ['a', 'a a', 'a ']);

    expect(statements).toEqual({ [String.raw`match: \s+`]: 2 });
});

test('`end` regex with a back reference', async () => {
    const { statements, branches, warnings } = await measure(String.raw`
scopeName: text.test
patterns:
  - begin: (['"*]+)(a|b)
    end: \1|(?=\)c?)
`, ["'a'", '**b**', '"a)c']);

    expect(statements[String.raw`end: \1|(?=\)c?)`]).toBe(3);
    expect(branches).toEqual({
        'a|b': [2, 1],
        [String.raw`\1|(?=\)c?)`]: [2, 1],
        'c?': [1, 0],
    });
    expect(warnings).toEqual([]);
});

test('`while` regex', async () => {
    const { statements, branches } = await measure(String.raw`
scopeName: text.test
patterns:
  - begin: ^>
    while: ^(?:(-)|\+)
    whileCaptures:
      1: { name: dash }
`, ['>', '-', '+', 'a', '-']);

    expect(statements).toMatchObject({ 'begin: ^>': 1, [String.raw`while: ^(?:(-)|\+)`]: 2, '1: { name: dash }': 1 });
    expect(branches).toEqual({ [String.raw`(-)|\+`]: [1, 1] });
});

test('regexes of other grammars do not count', async () => {
    const { statements, functions } = await measure(String.raw`
scopeName: text.test
patterns:
  - include: "#other"
  - match: \w
repository:
  other:
    patterns:
      - match: a
      - include: source.other
      - match: b
`, ['axby']);

    expect(statements).toEqual({
        'include: "#other"': 2,
        [String.raw`match: \w`]: 0,
        'match: a': 1,
        'match: b': 1,
    });
    expect(functions).toEqual({ other: 2 });
});

test('the results can be replaced', async () => {
    const source = 'scopeName: text.test\npatterns:\n  - match: a|b\n';
    const model = createGrammarModel('grammar.yaml', source);
    const allResults: GrammarCoverage[] = [];
    const lib = createMeasuringOnigLib(onigLib, model, () => allResults[allResults.length - 1]);
    const [{ statementId }] = model.regexes;

    const grammar = await loadGrammar(model.taggedSource, lib);

    allResults.push({ warnings: [] });
    grammar.tokenizeLine('aa', INITIAL);
    allResults.push({ warnings: [] });
    grammar.tokenizeLine('b', INITIAL);
    allResults.push({ warnings: [] });

    expect(allResults.map(({ data }) => data?.s[statementId])).toEqual([2, 1, undefined]);
    expect(model.coverage.s[statementId]).toBe(0);
});

test('a regex without branch data has one warning, and its matches count', async () => {
    const { statements, branches, warnings } = await measure(
        'scopeName: text.test\npatterns:\n  - match: (?<name>a)|b\n',
        ['ab'],
    );

    expect(warnings).toEqual([
        'grammar.yaml:3:5: No branch data for the regex: Unsupported or unclosed group at position 0',
    ]);
    expect(statements).toEqual({ 'match: (?<name>a)|b': 2 });
    expect(branches).toEqual({});
});

test.each([
    ['another text', (copy: string) => copy.replace('c', 'd'), [1, 0]],
    ['another beginning', (copy: string) => copy.replace('b', '.b'), [1, 0]],
    ['another end', (copy: string) => copy.replace('(c)', '((?=c))'), [1, 0]],
    ['another group', (copy: string) => copy.replace('(c)', '()c'), [1, 0]],
    ['no match', () => 'd', [0, 0]],
])('warning if the instrumented copy finds %s', async (_, spoil, hits) => {
    const { statements, branches, warnings } = await measure(
        'scopeName: text.test\npatterns:\n  - match: a|b(c)?\n    name: test\n  - match: xb(c)?\n',
        ['a bc', ' bc', 'xbc'],
        {
            ...onigLib,
            createOnigScanner: (regexes) => (
                onigLib.createOnigScanner(regexes.map((regex) => (regex.includes('()') ? spoil(regex) : regex)))
            ),
        },
    );

    // One warning is enough for a regex
    expect(warnings).toEqual([['3:5', 'a bc'], ['5:5', 'xbc']].map(([place, line]) => (
        `grammar.yaml:${place}: No branch data for some matches of the regex, e.g. in "${line}\\n": `
        + 'The instrumented copy of the regex finds another match'
    )));
    expect(statements).toEqual({ 'match: a|b(c)?': 3, 'match: xb(c)?': 1 });
    expect(branches).toEqual({ 'a|b(c)?': hits, '(c)?': [0, 0] });
});

test('the measuring does not change the tokens of the adblock grammar', async () => {
    const source = await readFile(ADBLOCK_GRAMMAR_PATH, 'utf8');
    const rules = await readFile(join(__dirname, '../../../test/static/rules/test_rules.txt'), 'utf8');
    const { warnings } = await measure(source, rules.split(/\r?\n/));

    expect(warnings).toEqual([]);
});
