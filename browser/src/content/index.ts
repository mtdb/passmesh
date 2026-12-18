// Production-shaped content script: isolated world, HTTPS documents only.
import {
  createDevice,
  PassmeshDeviceInterface,
  PassmeshTransport,
  READER_OPTIONS,
  startWhenVisible,
} from '../autofill/duckduckgo/device.js';

if (location.protocol === 'https:' && window.isSecureContext) {
  startWhenVisible(
    createDevice(
      READER_OPTIONS,
      (toggles) => new PassmeshTransport(toggles),
      (config, api, settings, options) => new PassmeshDeviceInterface(config, api, settings, options),
    ),
  );
}
