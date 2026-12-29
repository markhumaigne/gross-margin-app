/**
 * Everything but the characters XML 1.0 allows: most control characters, halves of an emoji, U+FFFE
 * and U+FFFF. Postgres refuses some of them, and an Excel file with any of them can't be opened.
 */
const UNSTORABLE = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;

/**
 * Text that the database and an Excel file can both hold. Some logged text is whatever a browser
 * sent, such as a made-up Price ID; a character that can't be kept becomes "\uFFFD".
 */
export const logText = (value: string): string => value.replace(UNSTORABLE, '\uFFFD');
