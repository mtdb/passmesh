// An entry as text, as the CLI's "edit" shows it: the password on the first
// line, then one "name: value" per line. This mirrors internal/format/stored.go
// and passes testdata/text/vectors.json.

import { validName } from './names.js';

export type TextField = { name: string; value: string };

/** The field shown on the first line of an entry's text. */
export const PASSWORD_FIELD = 'password';

// Go's strings.TrimSpace trims exactly the Unicode White_Space characters.
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;

/**
 * Reads an entry's text. An empty first line means that there is no password.
 * Errors name only a line number, never its content.
 */
export function parseStoredText(text: string): TextField[] {
  const fields: TextField[] = [];
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line === '') continue;
    if (index === 0) fields.push({ name: PASSWORD_FIELD, value: line });
    else fields.push(namedField(line, index + 1, fields));
  }
  if (fields.length === 0) throw new Error('The entry would be empty.');
  return fields;
}

function namedField(line: string, lineNumber: number, fields: TextField[]): TextField {
  const separator = line.indexOf(': ');
  let name: string;
  let value = '';
  if (separator >= 0) {
    name = line.slice(0, separator);
    value = line.slice(separator + 2);
  } else if (line.endsWith(':')) name = line.slice(0, -1);
  else throw new Error(`Line ${lineNumber} is not in the form "name: value".`);
  name = name.replace(EDGE_SPACE, '').normalize('NFC');
  if (!validName(name)) throw new Error(`Line ${lineNumber} is not in the form "name: value".`);
  if (fields.some((field) => field.name === name)) throw new Error(`Line ${lineNumber} repeats a field name.`);
  return { name, value };
}

/** The reverse of parseStoredText, or null when the fields cannot be shown as text. */
export function storedText(fields: readonly TextField[]): string | null {
  let password = '';
  let rest = '';
  for (const field of fields) {
    if (field.name === PASSWORD_FIELD && field.value !== '') password = field.value;
    else rest += `${field.name}: ${field.value}\n`;
  }
  const text = `${password}\n${rest}`;
  try {
    return sameFields(fields, parseStoredText(text)) ? text : null;
  } catch {
    return null;
  }
}

/** Whether a and b have the same fields, wherever the password is. */
function sameFields(a: readonly TextField[], b: readonly TextField[]): boolean {
  if (a.length !== b.length) return false;
  const left = passwordFirst(a);
  const right = passwordFirst(b);
  return left.every((field, i) => field.name === right[i]?.name && field.value === right[i]?.value);
}

function passwordFirst(fields: readonly TextField[]): readonly TextField[] {
  const i = fields.findIndex((field) => field.name === PASSWORD_FIELD);
  if (i < 0) return fields;
  return [fields[i] as TextField, ...fields.slice(0, i), ...fields.slice(i + 1)];
}
