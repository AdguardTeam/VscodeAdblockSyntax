/**
 * @file Tests for the formatter of the grammar file.
 */
import { describe, expect, test } from 'vitest';

import { formatGrammar } from '../../utils/grammar-formatter';

describe('YAML', () => {
    test('needless quotes are removed', () => {
        const source = String.raw`
name: "Adblock"
fileTypes: ['txt', "adblock"]
patterns:
  - match: '\\[bB]'
  - match: "\\\\d+"
  - match: '^#'
  - name: 'keyword'
`;

        expect(`\n${formatGrammar(source)}`).toBe(String.raw`
name: Adblock
fileTypes: [ txt, adblock ]
patterns:
  - match: \\[bB]
  - match: \\d+
  - match: ^#
  - name: keyword
`);
    });

    test('the necessary quotes are double quotes, or single quotes if a character would have to be escaped', () => {
        const source = String.raw`
patterns:
  - include: '#comments'
  - match: '!'
  - match: "[^\\]]"
  - match: '"'
captures:
  '1':
    name: 'true'
  '2':
    name: '1.0'
  3:
    name: number
`;

        expect(`\n${formatGrammar(source)}`).toBe(String.raw`
patterns:
  - include: "#comments"
  - match: "!"
  - match: '[^\]]'
  - match: '"'
captures:
  "1":
    name: "true"
  "2":
    name: "1.0"
  "3":
    name: number
`);
    });

    test('long strings stay in one line, and the values that are not strings do not change', () => {
        const source = `name: ${'word '.repeat(20)}word\napplyEndPatternLast: 1\n`;

        expect(formatGrammar(source)).toBe(source);
    });

    test('comments stay, and there is an empty line between the entries and between their rules', () => {
        const source = `# Title
---
repository:
  # First entry
  first:
    patterns:
      # First rule
      - match: a
      # Second rule
      - match: b
        captures:
          "0":
            patterns:
              - match: c
              - match: d
  second:
    # Rule without a list
    match: e
`;

        expect(formatGrammar(source)).toBe(`# Title
---
repository:
  # First entry
  first:
    patterns:
      # First rule
      - match: a

      # Second rule
      - match: b
        captures:
          "0":
            patterns:
              - match: c
              - match: d

  second:
    # Rule without a list
    match: e
`);
    });

    test('comments at the end of a rule and of an entry stay, without more empty lines', () => {
        const source = `repository:
  first:
    patterns:
      - match: a
        # name: first

      - match: b
      # - match: c

  second:
    match: d
`;

        expect(formatGrammar(source)).toBe(source);
    });
});

describe('regexes in free-spacing mode', () => {
    test('groups are indented, and the comments are in the same column', () => {
        const source = String.raw`
match: |-
  (?x)
  ^ # Start of the line
      (\#)# Hash mark
  (?: # Optional part
  (a # Letters
  b*
  ) # End of the letters
  \s
  )?

  $      #End of the line
`;

        expect(`\n${formatGrammar(source)}`).toBe(String.raw`
match: |-
  (?x)
    ^       # Start of the line
    (\#)    # Group 1. Hash mark
    (?:     # Optional part
      (a    #   Group 2. Letters
        b*
      )     #   End of the letters
      \s
    )?
    $       # End of the line
`);
    });

    test('alternatives are under each other', () => {
        const source = String.raw`
match: |-
  (?x)
  (?:
  a # First
  |b # Second
  |  (?: # Third
  c
  |
  d
  )
  )
  e|f
`;

        expect(`\n${formatGrammar(source)}`).toBe(String.raw`
match: |-
  (?x)
    (?:
        a      #   First
      | b      #   Second
      | (?:    #   Third
            c
          |
            d
        )
    )
    e|f
`);
    });

    test('alternatives can be outside of the groups', () => {
        const source = 'match: |-\n  (?x)\n  a # First\n  |b # Second\n';

        expect(formatGrammar(source)).toBe('match: |-\n  (?x)\n      a  # First\n    | b  # Second\n');
    });

    test('an escaped space at the end of an alternative stays', () => {
        const source = 'match: |-\n  (?x)\n  a\n  |b\\ \n  |\\ \n';

        expect(formatGrammar(source)).toBe('match: |-\n  (?x)\n      a\n    | b\\ \n    | \\ \n');
    });

    test('spaces after the (?x) are removed', () => {
        expect(formatGrammar('match: |-\n  (?x) \n  a\n')).toBe('match: |-\n  (?x)\n    a\n');
    });

    test('numbers of the capture groups are updated', () => {
        const source = String.raw`
begin: |-
  (?x)
  (a) # Group 2. First
  (?=b) # Lookahead
  (?<!c) # Lookbehind
  (d) # Second
  (e) # Group 2: Third
  (?(1)f) # Condition
  \(?(g) # Fourth
  \1 # Text of Group 1. again
`;

        expect(`\n${formatGrammar(source)}`).toBe(String.raw`
begin: |-
  (?x)
    (a)      # Group 1. First
    (?=b)    # Lookahead
    (?<!c)   # Lookbehind
    (d)      # Group 2. Second
    (e)      # Group 3. Third
    (?(1)f)  # Condition
    \(?(g)   # Group 4. Fourth
    \1       # Text of Group 1. again
`);
    });

    test('escaped characters and character classes are not groups, alternatives or comments', () => {
        const source = String.raw`
end: |-
  (?x)
  ([()|# ]+) # Class
  ([^])]) # Closing bracket at the beginning
  ([\])]) # Escaped closing bracket
  ([[:alpha:])]) # POSIX class
  ([[:^alpha:]#(]) # Negated POSIX class
  \(\)\|\#\ \\ # Escapes, e.g. of ##
`;

        expect(`\n${formatGrammar(source)}`).toBe(String.raw`
end: |-
  (?x)
    ([()|# ]+)        # Group 1. Class
    ([^])])           # Group 2. Closing bracket at the beginning
    ([\])])           # Group 3. Escaped closing bracket
    ([[:alpha:])])    # Group 4. POSIX class
    ([[:^alpha:]#(])  # Group 5. Negated POSIX class
    \(\)\|\#\ \\      # Escapes, e.g. of ##
`);
    });

    test('a comment can have several lines', () => {
        const source = String.raw`
while: |-
  (?x)
  # Before the regex
  (?: # First line
  # second line
  a # First line
  # second line
  )
  b
`;

        expect(`\n${formatGrammar(source)}`).toBe(String.raw`
while: |-
  (?x)
         # Before the regex
    (?:  # First line
         # second line
      a  #   First line
         #   second line
    )
    b
`);
    });

    test('a group can be closed in the line of its content', () => {
        expect(formatGrammar('match: |-\n  (?x)\n  (?:\n  (?:\n  a\n  b)\n  c\n  )d\n'))
            .toBe('match: |-\n  (?x)\n    (?:\n      (?:\n        a\n        b)\n      c\n    )d\n');
    });

    test('the formatted regex does not change if it is formatted again', () => {
        const formatted = formatGrammar('match: |-\n  (?x)\n  (?:\n  (a|b) # First\n  |c # Second\n  )\n');

        expect(formatGrammar(formatted)).toBe(formatted);
    });
});

describe('problems', () => {
    test.each([
        ['(?x)a\nb', 'Line 2: Only (?x) can be in the first line of the regex'],
        ['(?x)\n(?:\n(?:\na\n)', 'Line 3: The group that starts in this line is not closed'],
        // With these wrong parentheses, the long line would be indented more
        [`(?x)\n(?:\n${'a'.repeat(115)}`, 'Line 3: The group that starts in this line is not closed'],
        [`(?x)\n${'a'.repeat(115)}\n)\n|b`, 'Line 4: This ) has no opening parenthesis'],
        ['(?x)\na)\n|b', 'Line 3: This ) has no opening parenthesis'],
        [
            '(?x)\na\n) # End\n(?:\n(?:\nb # Letter',
            'Line 4: This ) has no opening parenthesis\nLine 5: The group that starts in this line is not closed\n'
            + 'Line 6: The group that starts in this line is not closed',
        ],
        ['(?x)\na\n(b)(c) # Letters', 'Line 4: Only one capture group can start in a line'],
        ['(?x)\na\n(b)', 'Line 4: Capture group 1 has no comment'],
        ['(?x)\n(a) # Group 1.', 'Line 3: Capture group 1 has no comment'],
        [
            '(?x)\na # Group 1. Letter',
            'Line 3: The comment has a group number, but no capture group starts in this line',
        ],
        ['(?x)\n(?<name>a)', 'Line 3: The group cannot have a name, because the captures refer to its number'],
        ['(?x)\n(?<my-name>a)', 'Line 3: The group cannot have a name, because the captures refer to its number'],
        ["(?x)\n(?'name'a)", 'Line 3: The group cannot have a name, because the captures refer to its number'],
        ['(?x)\n[a\nb]', 'Line 3: The character class is not closed in this line, or it has an unescaped ['],
        ['(?x)\n[^[:alpha:]', 'Line 3: The character class is not closed in this line, or it has an unescaped ['],
        ['(?x)\n[[a-z]#]', 'Line 3: The character class is not closed in this line, or it has an unescaped ['],
        [
            '(?x)\n!\\#include (.*) # Path',
            'Line 3: The regex engine ignores this whitespace, remove it, or use \\x20 or \\s to match it',
        ],
        ['(?x)\n#@?# # Separator', 'Line 3: The first # starts a comment, write \\# to match it'],
        ['(?x)\n## # Separator', 'Line 3: The first # starts a comment, write \\# to match it'],
        ['(?x)\na|\nb', 'Line 3: The | must be at the beginning of the line of its alternative'],
        ['(?x)\na |\nb', 'Line 3: The | must be at the beginning of the line of its alternative'],
        ['(?x)\n\\\\|\nb', 'Line 3: The | must be at the beginning of the line of its alternative'],
    ])('regex %j', (regex, message) => {
        const source = `match: |-\n${regex.replace(/^/gm, '  ')}\n`;

        expect(() => formatGrammar(source)).toThrow(new Error(message));
    });

    test.each(['', '~', '>', '[.]', '12'])('regex that needs quotes in YAML: %j', (regex) => {
        expect(() => formatGrammar(`name: a\nmatch: ${regex}`))
            .toThrow(new Error('Line 2: This regex is empty or not a string in YAML, write it between quotes'));
    });

    test.each(['""', "''"])('empty regex between quotes: %s', (regex) => {
        expect(() => formatGrammar(`name: a\nmatch: ${regex}`)).toThrow(new Error('Line 2: This regex is empty'));
    });

    test.each(['(?x) (a) # Letter', '>-\n  (?x)\n  a'])('free-spacing mode without a |- block: %j', (regex) => {
        expect(() => formatGrammar(`name: a\nmatch: ${regex}`))
            .toThrow(new Error('Line 2: A regex in free-spacing mode must be in a |- block'));
    });

    test.each(['(?<name>a)', '(?P<name>a)'])('named group in one line: %s', (regex) => {
        expect(() => formatGrammar(`match: ${regex}`))
            .toThrow(new Error('Line 1: The group cannot have a name, because the captures refer to its number'));
    });

    test.each([
        ['long regex', 'a'.repeat(31)],
        ['several capture groups', '(a)(b)'],
        ['optional literals in the capture groups', '(\\s?)([ab]?)'],
        ['several lines', '|-\n  a # Letter\n  b'],
    ])('%s without free-spacing mode', (_, regex) => {
        expect(() => formatGrammar(`match: ${regex}`)).toThrow(new Error(
            'Line 1: This regex is long or it has several capture groups, '
            + 'write it with comments in free-spacing mode: (?x)',
        ));
    });

    test.each([
        ['short regex with a capture group', '(a)'],
        ['parentheses that are not groups', '\\(a\\)[()]'],
        ['groups without a capture', '\\(?<a>(?<=a)(?<!b)(?:c)'],
        ['longest regex', 'a'.repeat(30)],
    ])('%s can be in one line', (_, regex) => {
        expect(formatGrammar(`match: ${regex}\n`)).toBe(`match: ${regex}\n`);
    });

    test.each([
        ['comment', `# ${'a'.repeat(119)}`],
        ['comment with a link', `# ${'a'.repeat(60)} https://example.org/ ${'a'.repeat(60)}`],
        ['regex with the characters of a link', `https://${'a'.repeat(109)}`],
        ['regex with a # and the characters of a link', `\\#https://${'a'.repeat(107)}`],
    ])('long line: %s', (_, text) => {
        // The empty line disappears, so the line has another number after formatting
        expect(() => formatGrammar(`match: |-\n  (?x)\n\n    ${text}`)).toThrow(new Error(
            'Line 3 after formatting: It is too long, shorten its comment or the longest line of the regex: '
            + `${text}`,
        ));
    });

    test('a line can be long because of a link in its comment', () => {
        const link = `https://example.org/${'a'.repeat(120)}`;
        const source = `# See ${link} for more\nmatch: |-\n  (?x)\n    a  # ${link}\n`;

        expect(formatGrammar(source)).toBe(source);
    });

    test('incorrect YAML', () => {
        expect(() => formatGrammar('match: a\nmatch: b')).toThrow(/^Map keys must be unique at line 2, column 1/);
    });

    test('every problem is in the message', () => {
        expect(() => formatGrammar('- match: (a)(b)\n- end: |-\n    (?x)\n    (c)')).toThrow(
            /^Line 1: This regex is long.*\nLine 4: Capture group 1 has no comment$/,
        );
    });
});
