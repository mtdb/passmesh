// The content script: isolated world, HTTPS documents only.
import { startDevice } from '../autofill/duckduckgo/device.js';

if (location.protocol === 'https:' && window.isSecureContext) startDevice();
