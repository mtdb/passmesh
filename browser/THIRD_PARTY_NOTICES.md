# Third-party notices

The passmesh browser extension bundles the following code. Full license texts
are copied into `licenses/` in every built extension.

| Component | Revision | License | Copyright |
| --- | --- | --- | --- |
| [DuckDuckGo Autofill](https://github.com/duckduckgo/duckduckgo-autofill) | `998455fc57fc2881c6d87545e4cfd6fa980bceeb` | Apache-2.0 | Duck Duck Go, Inc. |
| [DuckDuckGo Content Scope Scripts](https://github.com/duckduckgo/content-scope-scripts) (`injected/src/utils.js`, `config-feature.js`, `captured-globals.js`) | `4b7100465e1d738d472eac0a866cfd2c8c02ea35` | Apache-2.0 | Duck Duck Go, Inc. |
| [immutable-json-patch](https://github.com/josdejong/immutable-json-patch) | 6.0.2 | ISC | Jos de Jong |
| [urlpattern-polyfill](https://github.com/kenchris/urlpattern-polyfill) | 10.1.0 | MIT | Intel Corporation |

The DuckDuckGo code is used unmodified. passmesh replaces its platform layer
(device interface, transport and UI controller) and, like upstream's own
production build, replaces the generated zod validators with null exports at
build time. "DuckDuckGo" is a trademark of Duck Duck Go, Inc.; passmesh is not
affiliated with or endorsed by DuckDuckGo.
