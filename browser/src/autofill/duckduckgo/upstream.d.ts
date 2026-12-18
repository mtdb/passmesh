// The exact DuckDuckGo Autofill surface passmesh depends on, at the pinned
// revision recorded in docs/autofill-spike.md. Upstream is JavaScript with
// JSDoc; these declarations are the adapter boundary and must stay narrow.
// Nothing outside src/autofill/duckduckgo/ may import these modules.

declare module '@duckduckgo/autofill/src/requestIdleCallback.js' {}

declare module '@duckduckgo/autofill/packages/device-api/index.js' {
  export class DeviceApiCall {
    method: string;
    params: unknown;
  }
  export class DeviceApiTransport {
    send(call: DeviceApiCall): Promise<unknown>;
  }
  export class DeviceApi {
    constructor(transport: DeviceApiTransport);
  }
}

declare module '@duckduckgo/autofill/src/deviceApiCalls/__generated__/deviceApiCalls.js' {
  import { DeviceApiCall } from '@duckduckgo/autofill/packages/device-api/index.js';
  export class GetRuntimeConfigurationCall extends DeviceApiCall {}
  export class GetAvailableInputTypesCall extends DeviceApiCall {}
  export class StoreFormDataCall extends DeviceApiCall {}
}

declare module '@duckduckgo/autofill/src/config.js' {
  export type GlobalConfig = Record<string, unknown> & { isExtension: boolean };
  export function createGlobalConfig(overrides?: Record<string, unknown>): GlobalConfig;
}

declare module '@duckduckgo/autofill/src/Settings.js' {
  import type { DeviceApi } from '@duckduckgo/autofill/packages/device-api/index.js';
  import type { GlobalConfig } from '@duckduckgo/autofill/src/config.js';
  export class Settings {
    constructor(config: GlobalConfig, deviceApi: DeviceApi);
  }
}

declare module '@duckduckgo/autofill/src/Form/matching.js' {
  export function getInputMainType(input: HTMLInputElement | HTMLSelectElement): string;
  export function getInputSubtype(input: HTMLInputElement | HTMLSelectElement): string;
  export function getInputVariant(input: HTMLInputElement | HTMLSelectElement): string;
}

declare module '@duckduckgo/autofill/src/Form/Form.js' {
  export type DataType = 'credentials' | 'creditCards' | 'identities';
  export class Form {
    form: HTMLElement;
    inputs: Record<DataType | 'all', Set<HTMLInputElement | HTMLSelectElement>>;
    activeInput: HTMLInputElement | HTMLSelectElement | null;
    isAutofilling: boolean;
    autofillInput(input: HTMLInputElement | HTMLSelectElement, value: string, dataType: DataType): void;
    autofillData(data: Record<string, string>, dataType: DataType): void;
  }
}

// Used by input-styles.ts only to ask whether upstream would draw an icon.
declare module '@duckduckgo/autofill/src/Form/inputTypeConfig.js' {
  import type { Form } from '@duckduckgo/autofill/src/Form/Form.js';
  export type IconInput = HTMLInputElement | HTMLSelectElement;
  type IconGetter = (input: IconInput, form: Form) => string;
  export function getInputConfig(input: IconInput): {
    getIconBase: IconGetter;
    getIconFilled: IconGetter;
    getIconAlternate: IconGetter;
  };
}

declare module '@duckduckgo/autofill/src/UI/controllers/UIController.js' {
  import type { Form } from '@duckduckgo/autofill/src/Form/Form.js';
  export type AttachTooltipArgs = {
    form: Form;
    input: HTMLInputElement;
    click: { x: number; y: number } | null;
    trigger: string;
    triggerMetaData?: { type: 'explicit-opt-in' | 'implicit-opt-in' | 'transactional' };
  };
  export class UIController {
    attachTooltip(args: AttachTooltipArgs): void;
    attachKeyboard(args: unknown): void;
    removeTooltip(via: string): void;
    isActive(): boolean;
    destroy(): void;
  }
}

declare module '@duckduckgo/autofill/src/DeviceInterface/InterfacePrototype.js' {
  import type { DeviceApi } from '@duckduckgo/autofill/packages/device-api/index.js';
  import type { GlobalConfig } from '@duckduckgo/autofill/src/config.js';
  import type { Form } from '@duckduckgo/autofill/src/Form/Form.js';
  import type { Settings } from '@duckduckgo/autofill/src/Settings.js';
  import type { UIController } from '@duckduckgo/autofill/src/UI/controllers/UIController.js';
  export default class InterfacePrototype {
    constructor(config: GlobalConfig, deviceApi: DeviceApi, settings: Settings);
    globalConfig: GlobalConfig;
    activeForm: Form | null;
    scanner: { forms: Map<HTMLElement, Form> };
    init(): Promise<void>;
    createUIController(): UIController;
    addDeviceListeners(): void;
    setupSettingsPage(options?: { shouldLog: boolean }): Promise<void>;
    postAutofill(data: unknown, dataType: string, form: Form): void;
    postSubmit(values: unknown, form: Form): void;
    storeFormData(values: unknown, trigger: string): void;
    firePixel(params: unknown): void;
    removeAutofillUIFromPage(reason: string): void;
  }
}
