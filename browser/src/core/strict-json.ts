const JSON_WHITESPACE = new Set([' ', '\n', '\r', '\t']);
const JSON_ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't']);
const JSON_NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/;
const JSON_LITERALS: ReadonlyArray<readonly [string, unknown]> = [
  ['true', true],
  ['false', false],
  ['null', null],
];

function invalid(): never {
  throw new Error('invalid vault data');
}

function decodeText(bytes: Uint8Array): string {
  try {
    // Without ignoreBOM, a byte order mark would be dropped here but rejected by the Go clients.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return invalid();
  }
}

function isHighSurrogate(unit: number): boolean {
  return unit >= 0xd800 && unit <= 0xdbff;
}

function isLowSurrogate(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff;
}

function hasValidSurrogates(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (isHighSurrogate(unit)) {
      const next = value.charCodeAt(++index);
      if (!isLowSurrogate(next)) return false;
    } else if (isLowSurrogate(unit)) {
      return false;
    }
  }
  return true;
}

class StrictJsonParser {
  private readonly text: string;
  private index = 0;
  private nodes = 0;

  constructor(bytes: Uint8Array, limit: number) {
    if (bytes.byteLength > limit) invalid();
    this.text = decodeText(bytes);
  }

  parse(): unknown {
    const result = this.parseValue(0);
    this.skipWhitespace();
    if (this.index !== this.text.length) invalid();
    return result;
  }

  private skipWhitespace(): void {
    while (JSON_WHITESPACE.has(this.text[this.index] ?? '')) this.index++;
  }

  private parseString(): string {
    const start = this.index;
    if (this.text[this.index++] !== '"') invalid();
    while (this.index < this.text.length) {
      const code = this.text.charCodeAt(this.index++);
      if (code === 34) return this.finishString(start);
      if (code < 32) invalid();
      if (code === 92) this.skipEscape();
    }
    return invalid();
  }

  private finishString(start: number): string {
    try {
      const decoded = JSON.parse(this.text.slice(start, this.index)) as string;
      if (!hasValidSurrogates(decoded)) invalid();
      return decoded;
    } catch {
      return invalid();
    }
  }

  private skipEscape(): void {
    const marker = this.text[this.index++];
    if (marker === 'u') {
      this.skipUnicodeEscape();
      return;
    }
    if (JSON_ESCAPES.has(marker ?? '')) return;
    invalid();
  }

  private skipUnicodeEscape(): void {
    if (!/^[0-9a-fA-F]{4}$/.test(this.text.slice(this.index, this.index + 4))) invalid();
    this.index += 4;
  }

  private parseValue(depth: number): unknown {
    this.skipWhitespace();
    if (depth > 64) invalid();
    if (++this.nodes > 1_000_000) invalid();
    const first = this.text[this.index];
    if (first === '"') return this.parseString();
    if (first === '{') return this.parseObject(depth);
    if (first === '[') return this.parseArray(depth);
    return this.parseLiteralOrNumber();
  }

  private parseObject(depth: number): unknown {
    this.index++;
    this.skipWhitespace();
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    const seen = new Set<string>();
    if (this.text[this.index] === '}') {
      this.index++;
      return result;
    }
    for (;;) {
      this.skipWhitespace();
      const key = this.parseString();
      if (seen.has(key)) invalid();
      seen.add(key);
      this.skipWhitespace();
      if (this.text[this.index++] !== ':') invalid();
      result[key] = this.parseValue(depth + 1);
      this.skipWhitespace();
      if (this.text[this.index] === '}') {
        this.index++;
        return result;
      }
      if (this.text[this.index++] !== ',') invalid();
    }
  }

  private parseArray(depth: number): unknown {
    this.index++;
    this.skipWhitespace();
    const result: unknown[] = [];
    if (this.text[this.index] === ']') {
      this.index++;
      return result;
    }
    for (;;) {
      result.push(this.parseValue(depth + 1));
      this.skipWhitespace();
      if (this.text[this.index] === ']') {
        this.index++;
        return result;
      }
      if (this.text[this.index++] !== ',') invalid();
    }
  }

  private parseLiteralOrNumber(): unknown {
    for (const [literal, output] of JSON_LITERALS) {
      if (this.text.startsWith(literal, this.index)) {
        this.index += literal.length;
        return output;
      }
    }
    const match = JSON_NUMBER.exec(this.text.slice(this.index));
    if (!match) invalid();
    this.index += match[0].length;
    const number = Number(match[0]);
    if (!Number.isFinite(number)) invalid();
    return number;
  }
}

export function parseStrictJson(bytes: Uint8Array, limit: number): unknown {
  return new StrictJsonParser(bytes, limit).parse();
}
