// Three small checks on text that a person typed into a form of the members portal. Shared by
// the forms (src/members) and by the code that reads what the forms published (sitecontent.ts).
// Pure functions, no import.

// A control character (other than a new line and a tab), half of a surrogate pair, or one of the
// three characters no text holds. Built from numbers, so this file holds none of them.
const range = (from: number, to: number) => `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`;
const CONTROL = new RegExp(`[${range(0, 8)}${range(11, 31)}${range(127, 159)}${range(0xfeff, 0xfeff)}${range(0xfffe, 0xffff)}]|\\p{Cs}`, 'u');

/** The text holds a character that cannot be shown. */
export const hasControl = (s: string) => CONTROL.test(s);

/** Characters as the sync job counts them: a letter outside the basic plane is one, not two. */
export const count = (s: string) => [...s].length;

/** One line as it is stored: composed characters, every run of white space one space, none at the ends. */
export const tidy = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
