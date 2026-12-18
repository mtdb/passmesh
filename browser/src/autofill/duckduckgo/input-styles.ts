// Stands in for upstream's Form/inputStyles.js (scripts/build.mjs redirects
// Form.js's import here). It keeps upstream's exports and icon layout but
// draws the passmesh mark instead of DuckDuckGo's icons. Upstream's input
// type config still decides whether a field gets an icon.

import type { Form } from '@duckduckgo/autofill/src/Form/Form.js';
import { getInputConfig, type IconInput } from '@duckduckgo/autofill/src/Form/inputTypeConfig.js';
import darkMark from '../../brand/passmesh-dark.svg';
import lightMark from '../../brand/passmesh-light.svg';
import { type MarkVariant, markVariant } from './field-icon.js';

type Styles = Record<string, string>;
type IconState = 'base' | 'filled' | 'alternate';

const MARKS: Record<MarkVariant, string> = {
  light: `data:image/svg+xml;base64,${lightMark}`,
  dark: `data:image/svg+xml;base64,${darkMark}`,
};

function hasUpstreamIcon(input: IconInput, form: Form, state: IconState): boolean {
  const config = getInputConfig(input);
  if (state === 'base') return config.getIconBase(input, form) !== '';
  if (state === 'filled') return config.getIconFilled(input, form) !== '';
  return config.getIconAlternate(input, form) !== '';
}

function fieldMark(input: IconInput): string {
  const style = getComputedStyle(input);
  return MARKS[markVariant(style.backgroundColor, style.color)];
}

// Same layout as upstream, so its click area still matches the icon.
function basicStyles(input: IconInput, mark: string): Styles {
  // Height must be > 0 to account for fields initially hidden.
  const small = input.offsetHeight <= 30 && input.offsetHeight > 0;
  return {
    'background-size': `auto ${small ? '100%' : '20px'}`,
    'background-position': 'center right',
    'background-repeat': 'no-repeat',
    'background-origin': 'content-box',
    'background-image': `url("${mark}")`,
    transition: 'background 0s',
  };
}

export function getIconStylesBase(input: IconInput, form: Form): Styles {
  return hasUpstreamIcon(input, form, 'base') ? basicStyles(input, fieldMark(input)) : {};
}

export function getIconStylesAlternate(input: IconInput, form: Form): Styles {
  return hasUpstreamIcon(input, form, 'alternate') ? basicStyles(input, fieldMark(input)) : {};
}

export function getIconStylesAutofilled(input: IconInput, form: Form): Styles {
  // Upstream's autofill highlight is light yellow, so it takes the light mark.
  const icon = hasUpstreamIcon(input, form, 'filled') ? basicStyles(input, MARKS.light) : {};
  return { ...icon, 'background-color': '#F8F498', color: '#333333' };
}
