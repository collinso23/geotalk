// Checks on text that other participants will read. Message text is never
// rewritten: the log has to show what was really said. Used by the server and the page.

/**
 * Characters a person can't see but an agent still reads: control characters,
 * zero-width and text-direction marks, and Unicode "tag" characters. The
 * joiners U+200C and U+200D are left out, because emoji and some scripts need them.
 */
const HIDDEN =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;

/** How many hidden characters a message contains. */
export function countHidden(text: string): number {
  return text.match(HIDDEN)?.length ?? 0;
}

/** Whether a name would show as anything other than one plain line. */
export function isPlainLine(text: string): boolean {
  return !/[\r\n\t\u2028\u2029\u200C\u200D]/.test(text) && countHidden(text) === 0;
}

/** A name with look-alike forms and case folded together, for telling whether two names read the same. */
export function foldName(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}
