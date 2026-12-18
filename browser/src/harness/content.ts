// TEST-ONLY harness content script (docs/autofill-spike.md, tasks 7 and 8).
// It re-enables upstream's form-submission capture and fills through
// upstream's autofillData as-is, to observe what they do. It is built into
// dist/harness only and must never be part of the production bundle.

import type { DeviceApiCall } from '@duckduckgo/autofill/packages/device-api/index.js';
import InterfacePrototype from '@duckduckgo/autofill/src/DeviceInterface/InterfacePrototype.js';
import { StoreFormDataCall } from '@duckduckgo/autofill/src/deviceApiCalls/__generated__/deviceApiCalls.js';
import type { DataType, Form } from '@duckduckgo/autofill/src/Form/Form.js';
import {
  type AdapterOptions,
  createDevice,
  PassmeshDeviceInterface,
  PassmeshTransport,
  READER_FEATURE_TOGGLES,
  startWhenVisible,
  type Target,
} from '../autofill/duckduckgo/device.js';
import { CARD_FIELDS, type Field, type FillCommand, type FillResult, LOGIN_FIELDS } from '../shared/messages.js';

const HARNESS_OPTIONS: AdapterOptions = {
  toggles: {
    ...READER_FEATURE_TOGGLES,
    credentials_saving: true,
    partial_form_saves: true,
    inputType_creditCards: true,
  },
  dataTypes: ['credentials', 'creditCards'],
  fields: [...LOGIN_FIELDS, ...CARD_FIELDS],
};

// Records the shape (field names and trigger) of storeFormData calls, not their values.
class HarnessTransport extends PassmeshTransport {
  override async send(call: DeviceApiCall): Promise<unknown> {
    if (call instanceof StoreFormDataCall) {
      const params = call.params as Record<string, unknown>;
      const shape: Record<string, string[]> = {};
      for (const [group, value] of Object.entries(params)) {
        if (typeof value === 'object' && value !== null) shape[group] = Object.keys(value).sort();
      }
      await chrome.runtime.sendMessage({ type: 'harness:store-form-data', trigger: String(params.trigger), shape });
      return { success: {} };
    }
    return super.send(call);
  }

  protected override async availableInputTypes(): Promise<Record<string, unknown>> {
    const base = await super.availableInputTypes();
    const creditCards = Object.fromEntries(CARD_FIELDS.map((field) => [field, true]));
    return { ...base, creditCards };
  }
}

class HarnessDevice extends PassmeshDeviceInterface {
  override postSubmit(values: unknown, form: Form): void {
    InterfacePrototype.prototype.postSubmit.call(this, values, form);
  }
  override storeFormData(values: unknown, trigger: string): void {
    InterfacePrototype.prototype.storeFormData.call(this, values, trigger);
  }
  // Upstream's own form-wide fill, for comparison with the production adapter.
  protected override insert(target: Target, values: FillCommand['values'], dataType: DataType): FillResult {
    target.form.activeInput = target.input;
    target.form.autofillData(values as Record<string, string>, dataType);
    return { ok: true, filled: Object.keys(values) as Field[], skipped: 0 };
  }
}

if (location.protocol === 'https:' && window.isSecureContext) {
  startWhenVisible(
    createDevice(
      HARNESS_OPTIONS,
      (toggles) => new HarnessTransport(toggles),
      (config, api, settings, options) => new HarnessDevice(config, api, settings, options),
    ),
  );
}
