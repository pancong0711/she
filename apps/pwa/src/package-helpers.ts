/** Pure helpers shared by Packages and Install/Doctor pages. */

import type { PackageInfo, PackageInstallInfo, PackageInstallStep, PlatformStatus } from './api'

export interface DockerInstallSource {
  readonly id: string
  readonly label: string
  readonly steps: readonly PackageInstallStep[]
}

export function packageStateClass(item: PackageInfo): string {
  if (['missing', 'unsupported', 'not-installed'].includes(item.state)) return 'failed'
  if (item.state.startsWith('ready') || item.state === 'installed') return 'succeeded'
  return 'warn'
}

export function dockerInstallSources(install: PackageInstallInfo): readonly DockerInstallSource[] {
  return [
    { id: 'official', label: 'Docker 官方源（download.docker.com）', steps: install.steps ?? [] },
    ...(install.alternatives ?? []).map((alternative, index) => ({
      id: `mirror-${index}`,
      label: alternative.label,
      steps: alternative.steps,
    })),
  ]
}

export function selectedDockerInstallSource(install: PackageInstallInfo, selectedId: string): DockerInstallSource {
  const sources = dockerInstallSources(install)
  return sources.find(source => source.id === selectedId) ?? sources[0]!
}

export function packageInstall(item: PackageInfo, companionVersion: string | undefined, minimumVersion: string): PackageInstallInfo {
  return item.install ?? {
    mode: item.management,
    title: '安装/修复说明',
    commands: [],
    note: `当前本地 companion ${companionVersion ?? 'unknown'} 低于 PWA 期望的 ${minimumVersion}，因此 /api/packages 没有返回 install 字段。旧进程仍在运行；升级文件并不会自动替换它。`,
  }
}

export function displayInstallSteps(item: PackageInfo, selectedSource: string, companionVersion: string | undefined, minimumVersion: string): readonly PackageInstallStep[] {
  const install = packageInstall(item, companionVersion, minimumVersion)
  if (item.id === 'docker-runtime') return selectedDockerInstallSource(install, selectedSource).steps
  return install.steps ?? []
}

export function selectedPlatformDockerSteps(platform: PlatformStatus | null, selectedSource: string): readonly PackageInstallStep[] {
  const install = platform?.docker.install
  return install === undefined ? [] : selectedDockerInstallSource(install, selectedSource).steps
}
