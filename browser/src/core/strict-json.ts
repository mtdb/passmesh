export function parseStrictJson(bytes: Uint8Array, limit: number): unknown {
  if (bytes.byteLength > limit) throw new Error('invalid vault data');
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('invalid vault data'); }
  let i = 0;
  const ws = () => { while (text[i] === ' ' || text[i] === '\n' || text[i] === '\r' || text[i] === '\t') i++; };
  const fail = (): never => { throw new Error('invalid vault data'); };
  const string = (): string => {
    const start = i;
    if (text[i++] !== '"') return fail();
    while (i < text.length) {
      const c = text.charCodeAt(i++);
      if (c === 34) {
        try {
          const decoded = JSON.parse(text.slice(start, i)) as string;
          for (let j = 0; j < decoded.length; j++) {
            const unit = decoded.charCodeAt(j);
            if (unit >= 0xd800 && unit <= 0xdbff) {
              const next = decoded.charCodeAt(++j);
              if (!(next >= 0xdc00 && next <= 0xdfff)) return fail();
            } else if (unit >= 0xdc00 && unit <= 0xdfff) return fail();
          }
          return decoded;
        } catch { return fail(); }
      }
      if (c < 32) return fail();
      if (c === 92) {
        const escape = text[i++];
        if (escape === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i, i + 4))) return fail();
          i += 4;
        } else if (escape !== '"' && escape !== '\\' && escape !== '/' && escape !== 'b' && escape !== 'f' && escape !== 'n' && escape !== 'r' && escape !== 't') return fail();
      }
    }
    return fail();
  };
  let nodes = 0;
  const value = (depth: number): unknown => {
    ws();
    if (depth > 64 || ++nodes > 1_000_000) return fail();
    if (text[i] === '"') return string();
    if (text[i] === '{') {
      i++; ws();
      const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      const seen = new Set<string>();
      if (text[i] === '}') { i++; return result; }
      for (;;) {
        ws(); const key = string();
        if (seen.has(key)) return fail();
        seen.add(key); ws(); if (text[i++] !== ':') return fail();
        result[key] = value(depth + 1); ws();
        if (text[i] === '}') { i++; return result; }
        if (text[i++] !== ',') return fail();
      }
    }
    if (text[i] === '[') {
      i++; ws(); const result: unknown[] = [];
      if (text[i] === ']') { i++; return result; }
      for (;;) { result.push(value(depth + 1)); ws(); if (text[i] === ']') { i++; return result; } if (text[i++] !== ',') return fail(); }
    }
    for (const [literal, output] of [['true', true], ['false', false], ['null', null]] as const) {
      if (text.startsWith(literal, i)) { i += literal.length; return output; }
    }
    const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i));
    if (!match) return fail();
    i += match[0].length;
    const number = Number(match[0]);
    if (!Number.isFinite(number)) return fail();
    return number;
  };
  const result = value(0); ws();
  if (i !== text.length) return fail();
  return result;
}
