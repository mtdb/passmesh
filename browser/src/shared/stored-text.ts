// An entry as text, as the CLI's "edit" shows it: the password on the first
// line, then one "name: value" per line, then the note after a line "---". This
// mirrors internal/format/stored.go and passes testdata/text/vectors.json.

import { validName } from './names.js';

export type TextField = { name: string; value: string };

/** The field shown on the first line of an entry's text. */
export const PASSWORD_FIELD = 'password';
/** The only field whose value may have line breaks, shown below the separator and never as a field line. */
export const NOTE_FIELD = 'note';
const NOTE_SEPARATOR = '---';

// Go's strings.TrimSpace trims exactly the Unicode White_Space characters.
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;

/**
 * Reads an entry's text. An empty first line means that there is no password.
 * Errors name only a line number, never its content.
 */
export function parseStoredText(text: string): TextField[] {
  const lines = text.split('\n');
  const separator = lines.findIndex((line, index) => index > 0 && withoutReturn(line) === NOTE_SEPARATOR);
  const end = separator < 0 ? lines.length : separator;
  const fields = parseFieldLines(lines.slice(0, end));
  const note = noteValue(lines.slice(end + 1).join('\n'));
  if (note !== '') fields.push({ name: NOTE_FIELD, value: note });
  if (fields.length === 0) throw new Error('The entry would be empty.');
  return fields;
}

function withoutReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/** The password on the first line, and the fields on the others. */
function parseFieldLines(lines: readonly string[]): TextField[] {
  const fields: TextField[] = [];
  for (const [index, raw] of lines.entries()) {
    const line = withoutReturn(raw);
    if (line === '') continue;
    if (index === 0) fields.push({ name: PASSWORD_FIELD, value: line });
    else fields.push(namedField(line, index + 1, fields));
  }
  return fields;
}

/** The note with "\n" as its only line break, and without the final one, which editors add. */
function noteValue(text: string): string {
  const note = text.replace(/\r\n?/g, '\n');
  return note.endsWith('\n') ? note.slice(0, -1) : note;
}

function namedField(line: string, lineNumber: number, fields: TextField[]): TextField {
  const separator = line.indexOf(': ');
  let name: string;
  let value = '';
  if (separator >= 0) {
    name = line.slice(0, separator);
    value = line.slice(separator + 2);
  } else if (line.endsWith(':')) name = line.slice(0, -1);
  else throw notAField(lineNumber);
  name = name.replace(EDGE_SPACE, '').normalize('NFC');
  if (!validName(name)) throw notAField(lineNumber);
  if (name === NOTE_FIELD) throw new Error(`Line ${lineNumber}: write the note below a line "---".`);
  if (fields.some((field) => field.name === name)) throw new Error(`Line ${lineNumber} repeats a field name.`);
  return { name, value };
}

function notAField(lineNumber: number): Error {
  return new Error(`Line ${lineNumber} is not in the form "name: value". A note goes below a line "---".`);
}

/** The reverse of parseStoredText, or null when the fields cannot be shown as text. */
export function storedText(fields: readonly TextField[]): string | null {
  let password = '';
  let rest = '';
  let note = '';
  for (const field of fields) {
    if (field.name === PASSWORD_FIELD && field.value !== '') password = field.value;
    else if (field.name === NOTE_FIELD) note = `${NOTE_SEPARATOR}\n${field.value}\n`;
    else rest += `${field.name}: ${field.value}\n`;
  }
  const text = `${password}\n${rest}${note}`;
  try {
    return sameFields(fields, parseStoredText(text)) ? text : null;
  } catch {
    return null;
  }
}

/** Whether a and b have the same fields, wherever the password and the note are. */
function sameFields(a: readonly TextField[], b: readonly TextField[]): boolean {
  if (a.length !== b.length) return false;
  const left = textOrder(a);
  const right = textOrder(b);
  return left.every((field, i) => field.name === right[i]?.name && field.value === right[i]?.value);
}

/** The fields as a text has them: the password first and the note last. */
function textOrder(fields: readonly TextField[]): TextField[] {
  const rank = ({ name }: TextField): number => (name === PASSWORD_FIELD ? -1 : name === NOTE_FIELD ? 1 : 0);
  return [...fields].sort((a, b) => rank(a) - rank(b));
}
