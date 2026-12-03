/** Static public install/release constants shared by the PWA shell and pages. */

export const INSTALL_COMMANDS = [
  'git clone https://github.com/pancong0711/she.git',
  'cd she',
  'pnpm install',
  'pnpm pwa:build',
  'pnpm pwa:serve',
]

export const BROKER_COMMANDS = [
  '# 另开终端启动 sandbox broker',
  'pnpm broker',
]

export const REPO_URL = 'https://github.com/pancong0711/she'

export const STABLE_CORE_MANIFEST_URL = 'https://pancong0711.github.io/she/core-release-manifest.json'
export const DEV_CORE_MANIFEST_URL = 'https://pancong0711.github.io/she/dev/core-release-manifest.json'
export const DEFAULT_CORE_MANIFEST_URL = STABLE_CORE_MANIFEST_URL

export const COMPANION_RELEASE_VERSION = '0.7.77-dev.1'
export const PWA_BUILD_VERSION = COMPANION_RELEASE_VERSION
export const COMPANION_MIN_VERSION = '0.7.76-dev.1'
export const COMPANION_RELEASE_TAG = 'v0.7.77-dev.1-companion.1'
export const COMPANION_RELEASE_URL = `https://github.com/pancong0711/she/releases/tag/${COMPANION_RELEASE_TAG}`
export const STABLE_COMPANION_MANIFEST_URL = 'https://pancong0711.github.io/she/companion-release-manifest.json'
export const DEV_COMPANION_MANIFEST_URL = 'https://pancong0711.github.io/she/dev/companion-release-manifest.json'
export const COMPANION_MANIFEST_URL = STABLE_COMPANION_MANIFEST_URL
export type UpdateChannel = 'stable' | 'dev'
export const COMPANION_BUNDLE_URL = `https://github.com/pancong0711/she/releases/download/${COMPANION_RELEASE_TAG}/she-companion-${COMPANION_RELEASE_VERSION}.tar.gz`
export const COMPANION_INSTALLER_URL = `https://github.com/pancong0711/she/releases/download/${COMPANION_RELEASE_TAG}/install-companion.sh`
