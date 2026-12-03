# Third-Party Notices

SHE itself is licensed under the MIT License; see [LICENSE](LICENSE).

This file records third-party components that SHE installs into sandbox images or wires into its
agent runtime recipes. It is not a complete dependency inventory: npm dependencies carry their own
license metadata in the resolved package tree and should be reviewed again before a production
release.

## Sandbox agent recipes

### DeepSeek Harness (`@deepseek-ai/dsh`)

- Version used by the reviewed recipes: `0.2.2-rc.5`
- License: MIT
- Source: <https://github.com/deepseek-ai/deepseek-harness>

### pnpm

- Version used by the reviewed dsh recipe: `11.22.0`
- License: MIT
- Source: <https://github.com/pnpm/pnpm>

### dsh-web-service

- Version used by the reviewed dsh recipe: `0.8.1`
- License: BSD-3-Clause
- Source: <https://github.com/toddpan/dsh-webapi>
- Copyright: Copyright (c) 2026, toddpan (潘祖继)
- Usage: installed into the sandbox-local dsh web profile; the package is not vendored into SHE
  source. Its license text is retained by the installed package and must be preserved when
  redistributing an image that contains it.

## Notes

- The dsh-web-service BSD-3-Clause license includes a no-endorsement clause. SHE must not imply that
  the dsh-web-service authors endorse SHE.
- The dsh-web-service integration is an optional community-plugin integration, not an official
  DeepSeek Harness API guarantee.
- Raw model-provider credentials must remain in the host credential store and model-proxy path; they
  must not be written into the sandbox image, build arguments, environment, or package metadata.
