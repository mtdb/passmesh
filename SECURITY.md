# Security Policy

passmesh is in early development (0.x). Only the latest release gets security fixes.

## Reporting a vulnerability

Please do not open a public issue. Use [private vulnerability reporting](https://github.com/mtdb/passmesh/security/advisories/new) and include the version, the affected client, the steps to reproduce and the impact. Use throwaway keys and vaults, and never send real secrets.

This project is maintained in spare time. I aim to reply within 7 days and to agree on a disclosure date with you, normally within 90 days. There is no bug bounty, but I will credit you if you want.

## Scope

[passmesh Core](docs/core.md) defines what passmesh protects. Breaking its [security model](docs/core.md#3-security-model) or any rule marked MUST in a way that affects security is a vulnerability. The limits it documents are not, including the [consequences of the key design](docs/core.md#consequences-of-this-design).
