// passmesh's DuckDuckGo Autofill adapter for the isolated content script.
//
// Upstream provides detection, classification, decoration and value insertion.
// passmesh replaces the platform layer: a transport that answers only two
// allowlisted calls, a UI controller that shows no account data in the page,
// and a device interface with saving, capture, pixels and auto-submit removed.
// The content script never receives a catalog or origin-specific availability;
// it only receives the values of one fill authorized in the trusted popup.

import '@duckduckgo/autofill/src/requestIdleCallback.js';
import { DeviceApi, type DeviceApiCall, DeviceApiTransport } from '@duckduckgo/autofill/packages/device-api/index.js';
import { createGlobalConfig } from '@duckduckgo/autofill/src/config.js';
import InterfacePrototype from '@duckduckgo/autofill/src/DeviceInterface/InterfacePrototype.js';
import {
  GetAvailableInputTypesCall,
  GetRuntimeConfigurationCall,
} from '@duckduckgo/autofill/src/deviceApiCalls/__generated__/deviceApiCalls.js';
import type { Form } from '@duckduckgo/autofill/src/Form/Form.js';
import { getInputMainType, getInputSubtype, getInputVariant } from '@duckduckgo/autofill/src/Form/matching.js';
import { Settings } from '@duckduckgo/autofill/src/Settings.js';
import { type AttachTooltipArgs, UIController } from '@duckduckgo/autofill/src/UI/controllers/UIController.js';
import {
  type Field,
  type FillCommand,
  type FillResult,
  type FillValues,
  LOGIN_FIELDS,
  parseFillCommand,
} from '../../shared/messages.js';

// Everything that is not needed to detect and fill a login is off.
// Settings.defaults turns every toggle off; these are the only ones passmesh enables.
const FEATURE_TOGGLES = {
  autocomplete_attribute_support: false,
  credentials_saving: false,
  password_generation: false,
  emailProtection: false,
  emailProtection_incontext_signup: false,
  inputType_identities: false,
  inputType_credentials: true,
  inputType_creditCards: false,
  input_focus_api: false,
  inlineIcon_credentials: true,
  unknown_username_categorization: false,
  password_variant_categorization: true,
  partial_form_saves: false,
};

// Availability only controls whether upstream decorates a field. Always report
// generic support so page DOM cannot reveal whether an origin has entries.
const GENERIC_AVAILABILITY = { username: true, password: true, totp: true };

/**
 * Answers only the two calls upstream needs to decide whether to decorate
 * fields. Everything else, including storeFormData, pixels and credential
 * retrieval, gets a typed error and no data.
 */
class PassmeshTransport extends DeviceApiTransport {
  override async send(call: DeviceApiCall): Promise<unknown> {
    if (call instanceof GetRuntimeConfigurationCall) {
      return {
        success: {
          // A null content scope means "no DuckDuckGo remote configuration":
          // upstream then treats autofill as enabled and site-specific fixes as absent.
          contentScope: null,
          userUnprotectedDomains: [],
          userPreferences: {
            language: 'en',
            features: { autofill: { settings: { featureToggles: FEATURE_TOGGLES } } },
          },
        },
      };
    }
    if (call instanceof GetAvailableInputTypesCall) {
      return { success: { credentials: GENERIC_AVAILABILITY, email: false, credentialsImport: false } };
    }
    return { error: { message: 'unsupported' } };
  }
}

/**
 * Replaces upstream's tooltip. It never renders account data; an explicit,
 * trusted click on the field icon only asks the background to open the
 * trusted popup. Focus, autoprompt and synthetic events are ignored.
 */
class PassmeshUIController extends UIController {
  constructor(private readonly onExplicitRequest: (form: Form, input: HTMLInputElement) => void) {
    super();
  }

  override attachTooltip(args: AttachTooltipArgs): void {
    const explicit =
      args.trigger === 'userInitiated' && args.triggerMetaData?.type === 'explicit-opt-in' && args.click !== null;
    if (explicit) this.onExplicitRequest(args.form, args.input);
  }

  override attachKeyboard(): void {}
  override removeTooltip(): void {}
  override isActive(): boolean {
    return false;
  }
  override destroy(): void {}
}

type Target = { form: Form; input: HTMLInputElement };

class PassmeshDeviceInterface extends InterfacePrototype {
  // Ephemeral, one-use fill targets. Their IDs are the only thing the
  // background learns about the page's fields.
  private readonly targets = new Map<string, Target>();

  override createUIController(): UIController {
    return new PassmeshUIController((form, input) => this.requestFill(form, input));
  }

  // DuckDuckGo email protection web-app integration: not used.
  override async setupSettingsPage(): Promise<void> {}
  // No auto-submit and no save prompt after a fill.
  override postAutofill(_data: unknown, _dataType: string, _form: Form): void {}
  // No capture of submitted forms.
  override postSubmit(_values: unknown, _form: Form): void {}
  override storeFormData(_values: unknown, _trigger: string): void {}
  // No telemetry.
  override firePixel(_params: unknown): void {}

  override addDeviceListeners(): void {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      // Only the extension's own background may command a fill; it has no tab.
      if (sender.id !== chrome.runtime.id || sender.tab !== undefined) return;
      const command = parseFillCommand(message);
      if (command === null) return;
      sendResponse(this.fill(command));
    });
  }

  private requestFill(form: Form, input: HTMLInputElement): void {
    if (!hasSafeFormAction(form.form)) return;
    if (getInputMainType(input) !== 'credentials') return;
    const fields = visibleFields(form);
    if (fields.length === 0) return;
    for (const [id, target] of this.targets) {
      if (target.input === input) this.targets.delete(id);
    }
    const targetId = crypto.randomUUID();
    this.targets.set(targetId, { form, input });
    void chrome.runtime.sendMessage({ type: 'passmesh:request-fill', targetId, fields }).catch(() => {});
  }

  private fill(command: FillCommand): FillResult {
    const target = this.targets.get(command.targetId);
    this.targets.delete(command.targetId);
    if (target === undefined) return { ok: false, reason: 'unknown-target' };
    const { form, input } = target;
    if (!input.isConnected || !this.scanner.forms.has(form.form)) return { ok: false, reason: 'target-disconnected' };
    if (!hasSafeFormAction(form.form)) return { ok: false, reason: 'unsafe-form-action' };
    if (!isFillable(input)) return { ok: false, reason: 'target-not-visible' };
    return insert(target, command.values);
  }
}

function visibleFields(form: Form): Field[] {
  const fields = new Set<Field>();
  for (const input of form.inputs.credentials) {
    const subtype = getInputSubtype(input) as Field;
    if (LOGIN_FIELDS.includes(subtype) && isFillable(input)) fields.add(subtype);
  }
  return [...fields];
}

/**
 * Fills each classified field of the target's form through upstream's
 * autofillInput, skipping fields that fail passmesh's stricter visibility
 * check and new-password fields. autofillData is not used because it fills
 * every same-typed field in the form and trusts a weaker visibility test.
 */
function insert({ form, input }: Target, values: FillValues): FillResult {
  const filled = new Set<Field>();
  let skipped = 0;
  form.activeInput = input;
  form.isAutofilling = true;
  try {
    for (const element of form.inputs.credentials) {
      const field = getInputSubtype(element) as Field;
      const value = values[field];
      if (value === undefined) continue;
      if (getInputVariant(element) === 'new' || !isFillable(element)) {
        skipped++;
        continue;
      }
      form.autofillInput(element, value, 'credentials');
      if (element.value === value) filled.add(field);
    }
  } finally {
    form.isAutofilling = false;
  }
  return filled.size > 0 ? { ok: true, filled: [...filled], skipped } : { ok: false, reason: 'nothing-filled' };
}

// Form properties are read through the DOM prototypes: a form's named controls
// shadow its own properties (<input name="action"> replaces form.action), and
// named images or forms shadow document properties such as baseURI.
const getAttribute = Element.prototype.getAttribute;
const hasAttribute = Element.prototype.hasAttribute;
const formControls = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements')?.get;
const baseUri = Object.getOwnPropertyDescriptor(Node.prototype, 'baseURI')?.get;

/** Where a submission would go: an empty or missing action submits to the document itself. */
function submissionUrl(action: string | null): URL {
  if (!action) return new URL(location.href);
  if (baseUri === undefined) throw new Error('base URL unavailable');
  return new URL(action, baseUri.call(document) as string);
}

/** The form's action and every submit control's formaction, which overrides it. */
function submissionTargets(form: HTMLFormElement): Array<string | null> {
  if (formControls === undefined) throw new Error('form controls unavailable');
  const controls = [...(formControls.call(form) as HTMLFormControlsCollection)];
  const overrides = controls.filter((control) => hasAttribute.call(control, 'formaction'));
  return [getAttribute.call(form, 'action'), ...overrides.map((control) => getAttribute.call(control, 'formaction'))];
}

/** Refuse to fill a form that could submit credentials over HTTP or to another origin. */
function hasSafeFormAction(element: HTMLElement): boolean {
  if (!(element instanceof HTMLFormElement) || location.protocol !== 'https:') return false;
  try {
    return submissionTargets(element).every((action) => {
      const url = submissionUrl(action);
      return url.protocol === 'https:' && url.origin === location.origin;
    });
  } catch {
    return false;
  }
}

/**
 * Stricter than upstream's isPotentiallyViewable, which checks only the
 * element's own size, own opacity and visibility. Hit testing rejects fields
 * hidden behind another element; uncertain cases fail closed.
 */
function isFillable(element: HTMLInputElement | HTMLSelectElement): boolean {
  return (
    isEditable(element) && isRendered(element) && !isClipped(element) && isOnPage(element) && isHitTestable(element)
  );
}

function isEditable(element: HTMLInputElement | HTMLSelectElement): boolean {
  if (!element.isConnected || element.disabled) return false;
  return !(element instanceof HTMLInputElement && element.readOnly);
}

// Not display:none, visibility:hidden, content-visibility hidden, or
// transparent through the element or any ancestor (opacity 0), and not nearly
// transparent itself (upstream's 0.6 threshold).
function isRendered(element: Element): boolean {
  const visible = element.checkVisibility({
    opacityProperty: true,
    visibilityProperty: true,
    contentVisibilityAuto: true,
  });
  return visible && Number.parseFloat(getComputedStyle(element).opacity) > 0.6;
}

// At least 8x8 CSS pixels and inside the document's scrollable area.
function isOnPage(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return false;
  const left = rect.left + window.scrollX;
  const top = rect.top + window.scrollY;
  const { scrollWidth, scrollHeight } = document.documentElement;
  return left + rect.width > 0 && top + rect.height > 0 && left < scrollWidth && top < scrollHeight;
}

function shadowRoots(element: Element): ShadowRoot[] {
  const roots: ShadowRoot[] = [];
  let root = element.getRootNode();
  while (root instanceof ShadowRoot) {
    roots.push(root);
    root = root.host.getRootNode();
  }
  return roots;
}

function isInsideViewport(x: number, y: number): boolean {
  if (x < 0) return false;
  if (y < 0) return false;
  if (x >= window.innerWidth) return false;
  return y < window.innerHeight;
}

function acceptsHit(expected: Element, hit: Element | null): boolean {
  if (hit === expected) return true;
  return expected.contains(hit);
}

function isHitTestable(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  if (!isInsideViewport(x, y)) return false;

  let expected: Element = element;
  for (const shadowRoot of shadowRoots(element)) {
    if (!acceptsHit(expected, shadowRoot.elementFromPoint(x, y))) return false;
    expected = shadowRoot.host;
  }
  return acceptsHit(expected, document.elementFromPoint(x, y));
}

// The "visually hidden" pattern: clip-path or legacy clip on the element or
// any ancestor, across shadow boundaries. A legitimate field inside a clipped
// wrapper is refused too; that fails safe.
function isClipped(element: Element): boolean {
  for (let node: Element | null = element; node !== null; ) {
    const style = getComputedStyle(node);
    if (style.clipPath !== 'none' || (style.clip !== 'auto' && style.clip !== '')) return true;
    const root = node.getRootNode();
    node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return false;
}

/** Starts detection once the page is visible. */
export function startDevice(): void {
  // isDDGDomain would enable postMessage-based DuckDuckGo sign-in flows.
  const config = createGlobalConfig({ isExtension: true, isDDGDomain: false, isDDGTestMode: false });
  const api = new DeviceApi(new PassmeshTransport());
  const device = new PassmeshDeviceInterface(config, api, new Settings(config, api));
  const start = (): void => {
    if (document.visibilityState === 'visible') {
      void device.init();
    } else {
      document.addEventListener('visibilitychange', start, { once: true });
    }
  };
  start();
}
