/**
 * @file Finds the place of each character of a YAML string in the file.
 *
 * The YAML parser gives only the place of the whole string. The characters do not simply follow each other after that,
 * because the file can also contain indentation, escaped characters and doubled quotes.
 */

import { Scalar } from 'yaml';

/**
 * Decodes the source of one character.
 *
 * @param text Part of the YAML file.
 *
 * @returns Character of the string.
 */
const decode = (text: string): string => {
    if (text.length === 1) {
        return text;
    }

    if (text === "''") {
        return "'";
    }

    // The supported escapes mean the same in JSON, and the rest is a line break with an indentation
    return text.startsWith('\\') ? JSON.parse(`"${text}"`) : '\n';
};

/**
 * Finds the place of each character of a string.
 *
 * @param source Content of the YAML file.
 * @param string String from the YAML parser.
 *
 * @returns Position of each character in the file, and the end of the last character.
 *
 * @throws If the string has a form that is not supported, e.g. it is folded, or it has a rare escape such as `\x41`.
 */
export const getCharacterPositions = (source: string, string: Scalar<string>): number[] => {
    const { type, value, range } = string;
    let [start, end] = range!;
    let character = /[^]/g;

    if (type === Scalar.QUOTE_SINGLE || type === Scalar.QUOTE_DOUBLE) {
        start += 1;
        end -= 1;
        character = type === Scalar.QUOTE_SINGLE ? /''|[^]/g : /\\(?:["\\/bfnrt]|u[\da-fA-F]{4})|[^]/g;
    } else if (type === Scalar.BLOCK_LITERAL) {
        const [, indentation] = source.slice(start, end).match(/\n( *)[^ \r\n]/) ?? ['', ''];

        start = source.indexOf('\n', start);
        character = new RegExp(`\\r?\\n {0,${indentation.length}}|[^]`, 'g');
    }

    const characters = [...source.slice(start, end).matchAll(character)];

    if (type === Scalar.BLOCK_LITERAL) {
        // The line break after the `|` is not a part of the string
        characters.shift();
    }

    const text = characters.map(([part]) => decode(part)).join('');

    // A block can end with line breaks that do not belong to the string
    if (!text.startsWith(value) || text.slice(value.length).trim()) {
        throw new Error('The form of the string is not supported');
    }

    return [...characters.map(({ index }) => start + index), end].slice(0, value.length + 1);
};
