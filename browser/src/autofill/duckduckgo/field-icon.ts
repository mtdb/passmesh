// Chooses which passmesh mark a page's field shows. The light mark has
// graphite strokes for light fields; the dark mark has warm-white strokes for
// dark fields. Only the field's own computed colors are read, so the choice
// reveals nothing about the vault. Uncertain cases use the light mark.

export type MarkVariant = 'light' | 'dark';

type Rgba = { r: number; g: number; b: number; a: number };

const GRAPHITE: Rgba = { r: 0x18, g: 0x18, b: 0x1b, a: 1 };
const WARM_WHITE: Rgba = { r: 0xf5, g: 0xf5, b: 0xf4, a: 1 };

const NUMBER = String.raw`(\d+(?:\.\d+)?)`;
const COMPUTED_RGB = new RegExp(`^rgba?\\(${NUMBER}, ${NUMBER}, ${NUMBER}(?:, ${NUMBER})?\\)$`);

/**
 * Parses the rgb() and rgba() forms Chromium uses for computed sRGB colors.
 * Other color spaces such as oklch() return null.
 */
export function parseComputedColor(value: string): Rgba | null {
  const match = COMPUTED_RGB.exec(value);
  if (match === null) return null;
  const [, r, g, b, a] = match;
  return { r: Number(r), g: Number(g), b: Number(b), a: a === undefined ? 1 : Number(a) };
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance({ r, g, b }: Rgba): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(x: Rgba, y: Rgba): number {
  const [high, low] = [luminance(x), luminance(y)].sort((p, q) => q - p) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** True when warm-white strokes stand out more on this color than graphite ones. */
function isDark(color: Rgba): boolean {
  return contrast(color, WARM_WHITE) > contrast(color, GRAPHITE);
}

/**
 * Picks the mark from an opaque field background. A transparent or
 * unparsable background falls back to the text color: light text means a
 * dark field.
 */
export function markVariant(background: string, text: string): MarkVariant {
  const fill = parseComputedColor(background);
  if (fill !== null && fill.a === 1) return isDark(fill) ? 'dark' : 'light';
  const ink = parseComputedColor(text);
  if (ink !== null && ink.a > 0) return isDark(ink) ? 'light' : 'dark';
  return 'light';
}
