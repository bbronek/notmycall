export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** ISO 8601 to the second, as every time notmycall writes down. */
export function isoTime(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function escaped(value: string, pattern: RegExp): string {
  return value.replace(pattern, (found) =>
    [...Array(found.length).keys()].map((at) => `\\u${found.charCodeAt(at).toString(16).padStart(4, '0')}`).join(''),
  );
}

const TERMINAL_CONTROLS = /\r(?!\n)|[\0-\x08\v\f\x0E-\x1F\x7F-\x9F\u202A-\u202E\u2066-\u2069]/g;

/** Text for a terminal or a log, where nothing in it can move the cursor, hide a part or change the reading order. */
export function visible(value: string): string {
  return escaped(value, TERMINAL_CONTROLS);
}

export const fold = (words: string) => words.trim().toLowerCase();

export function optionNamed(options: string[] | undefined, words: string): number | undefined {
  const index = options?.findIndex((option) => fold(option) === fold(words)) ?? -1;
  return index === -1 ? undefined : index;
}

export function choosingOption<T extends { option?: number; text?: string }>(
  options: string[] | undefined,
  answer: T,
): T {
  if (answer.option !== undefined || answer.text === undefined) return answer;
  const option = optionNamed(options, answer.text);
  return option === undefined ? answer : { ...answer, option, text: undefined };
}

export function posixPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^(?:\.\/+)+(?=[^/])/, '');
}
