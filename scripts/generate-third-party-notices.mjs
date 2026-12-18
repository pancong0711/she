#!/usr/bin/env node
/**
 * Generate a deterministic attribution inventory for SHE's third-party
 * dependencies and sandbox-installed agent runtimes.
 *
 * The input is local package metadata, so run this after installing workspace
 * dependencies. The output intentionally records names (not maintainer email
 * addresses) and links to upstream repositories.
 */

import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const requireFromBroker = createRequire(join(ROOT, 'apps', 'broker', 'package.json'))
const { parse: parseYaml } = requireFromBroker('yaml')
const OUTPUT = join(ROOT, 'THIRD_PARTY_NOTICES.md')
const CHECK = process.argv.includes('--check')
function deterministicGeneratedAt() {
  const epoch = process.env.SOURCE_DATE_EPOCH?.trim()
  if (epoch !== undefined && /^[0-9]+$/.test(epoch)) {
    return new Date(Number(epoch) * 1_000).toISOString().slice(0, 10)
  }
  // No wall-clock date by default: the package/lockfile snapshot is already
  // captured in the table, and a runtime date made --check fail every day.
  return undefined
}
const generatedAt = deterministicGeneratedAt()

function walkPackageManifests() {
  const result = []
  const walk = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'artifacts' || entry.name.startsWith('.')) continue
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && entry.name === 'package.json') {
        result.push(relative(ROOT, full).split('\\').join('/'))
      }
    }
  }
  walk(ROOT)
  return result.sort()
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function normalizeRepository(value) {
  const raw = typeof value === 'string'
    ? value
    : typeof value?.url === 'string'
      ? value.url
      : ''
  if (raw === '') return ''
  const normalized = raw
    .replace(/^git\+/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/^github:/, 'https://github.com/')
    .replace(/^gitlab:/, 'https://gitlab.com/')
    .replace(/^bitbucket:/, 'https://bitbucket.org/')
    .replace(/#.*$/, '')
    .replace(/\.git$/, '')
  if (/^[^/\s]+\/[^/\s]+$/.test(normalized)) return `https://github.com/${normalized}`
  return normalized
}

function repoOwner(url) {
  const match = /github\.com\/([^/]+)\/([^/#]+)/i.exec(url)
  return match === null ? '' : `${match[1]}/${match[2]}`
}

function cleanAuthorName(value) {
  return String(value)
    .replace(/<[^>]*>/g, '')
    .replace(/\([^)]*https?:\/\/[^)]*\)/gi, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function authorNames(pkg) {
  const names = []
  const add = value => {
    if (typeof value === 'string' && cleanAuthorName(value) !== '') names.push(cleanAuthorName(value))
    else if (value !== null && typeof value === 'object' && typeof value.name === 'string' && cleanAuthorName(value.name) !== '') {
      names.push(cleanAuthorName(value.name))
    }
  }
  add(pkg.author)
  if (names.length === 0 && Array.isArray(pkg.maintainers)) {
    for (const maintainer of pkg.maintainers) add(maintainer)
  }
  if (names.length === 0) {
    const owner = repoOwner(normalizeRepository(pkg.repository))
    if (owner !== '') return `${owner}（仓库 owner；包元数据未声明作者）`
  }
  return names.length === 0 ? '未在包元数据中声明' : [...new Set(names)].join('、')
}

function licenseName(pkg) {
  if (typeof pkg.license === 'string' && pkg.license.trim() !== '') return pkg.license.trim()
  if (pkg.license !== null && typeof pkg.license === 'object' && typeof pkg.license.type === 'string') return pkg.license.type
  if (Array.isArray(pkg.licenses)) {
    return pkg.licenses.map(item => typeof item === 'string' ? item : item?.type).filter(Boolean).join(' OR ') || '未在包元数据中声明'
  }
  return '未在包元数据中声明'
}

function cleanVersion(value) {
  const text = String(value ?? '').trim()
  const match = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(text)
  return match === null ? text : match[0]
}

function escapeCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

function table(headers, rows) {
  return [
    `| ${headers.map(escapeCell).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map(row => `| ${row.map(escapeCell).join(' | ')} |`),
  ].join('\n')
}

const manifests = walkPackageManifests().map(path => ({ path, pkg: readJson(join(ROOT, path)) }))
const lock = parseYaml(readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8'))

const directByName = new Map()
for (const { path, pkg } of manifests) {
  const workspaceName = typeof pkg.name === 'string' ? pkg.name : relative(ROOT, dirname(join(ROOT, path)))
  const importerKey = relative(ROOT, dirname(join(ROOT, path))).split('\\').join('/') || '.'
  const importer = lock.importers?.[importerKey] ?? {}
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [name, requested] of Object.entries(pkg[group] ?? {})) {
      if (name.startsWith('@she/')) continue
      const locked = importer[group]?.[name]
      const item = directByName.get(name) ?? {
        name,
        requested: String(requested),
        resolved: cleanVersion(locked?.version ?? ''),
        workspaces: new Set(),
        groups: new Set(),
      }
      item.workspaces.add(workspaceName)
      item.groups.add(group)
      if (item.resolved === '') item.resolved = cleanVersion(locked?.version ?? '')
      directByName.set(name, item)
    }
  }
}

const installed = new Map()
const pnpmDir = join(ROOT, 'node_modules', '.pnpm')
let pnpmEntries = []
try {
  pnpmEntries = readdirSync(pnpmDir).filter(entry => {
    try {
      return statSync(join(pnpmDir, entry)).isDirectory()
    } catch {
      return false
    }
  })
} catch {
  // The inventory can still report direct dependency requests without an install.
}
for (const entry of pnpmEntries) {
  const modules = join(pnpmDir, entry, 'node_modules')
  let top = []
  try {
    top = readdirSync(modules)
  } catch {
    continue
  }
  for (const name of top) {
    if (name === '.bin') continue
    const candidates = name.startsWith('@')
      ? (() => {
          try {
            return readdirSync(join(modules, name))
              .map(sub => join(modules, name, sub, 'package.json'))
          } catch { return [] }
        })()
      : [join(modules, name, 'package.json')]
    for (const manifestPath of candidates) {
      try {
        const pkg = readJson(manifestPath)
        if (typeof pkg.name === 'string' && typeof pkg.version === 'string' && !pkg.name.startsWith('@she/')) {
          installed.set(`${pkg.name}@${pkg.version}`, pkg)
        }
      } catch {
        // Ignore partially materialized optional packages.
      }
    }
  }
}

function metadataFor(name, resolvedVersion) {
  if (resolvedVersion !== '' && installed.has(`${name}@${resolvedVersion}`)) return installed.get(`${name}@${resolvedVersion}`)
  const candidates = [...installed.values()].filter(pkg => pkg.name === name)
  return candidates.length === 0 ? undefined : candidates.sort((a, b) => String(b.version).localeCompare(String(a.version), undefined, { numeric: true }))[0]
}

const directRows = [...directByName.values()].sort((a, b) => a.name.localeCompare(b.name)).map(item => {
  const pkg = metadataFor(item.name, item.resolved)
  return [
    [...item.workspaces].join('<br>'),
    item.name,
    item.requested,
    item.resolved || pkg?.version || '未记录',
    pkg === undefined ? '未安装/未解析' : licenseName(pkg),
    pkg === undefined ? '未安装/未解析' : authorNames(pkg),
    pkg === undefined ? '' : normalizeRepository(pkg.repository),
  ]
})

const transitiveRows = [...installed.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, pkg]) => [
  pkg.name,
  pkg.version,
  licenseName(pkg),
  authorNames(pkg),
  normalizeRepository(pkg.repository),
])

const sandboxComponents = [
  ['@agentclientprotocol/claude-agent-acp', '0.118.1', 'Apache-2.0', 'Zed Industries / Agent Client Protocol contributors', 'https://github.com/agentclientprotocol/claude-agent-acp', 'Claude Code ACP adapter runtime-worker recipe'],
  ['@anthropic-ai/claude-agent-sdk', '0.3.347', 'SEE LICENSE IN README.md (Anthropic Legal Agreements)', 'Anthropic PBC', 'https://github.com/anthropics/claude-agent-sdk-typescript', 'Claude Code ACP adapter 内置 Claude Agent SDK / native Claude CLI；再分发须遵守 Anthropic 条款'],
  ['@agentclientprotocol/codex-acp', '2.16.1', 'Apache-2.0', 'Agent Client Protocol contributors', 'https://github.com/agentclientprotocol/codex-acp', 'OpenAI Codex ACP bridge runtime-worker recipe'],
  ['@openai/codex', '0.178.0', 'Apache-2.0', 'OpenAI', 'https://github.com/openai/codex', 'Codex ACP bridge 依赖的 Codex CLI / App Server 平台二进制'],
  ['@opencode/cli', '2.4.2', 'MIT', 'thdxr / OpenCode contributors', 'https://github.com/anomalyco/opencode', '可选 OpenCode sandbox recipe'],
  ['@deepseek-ai/dsh', '0.3.0-rc.2', 'MIT', 'DeepSeek AI；npm maintainers: imccyu、tianyicui-deepseek', 'https://github.com/deepseek-ai/deepseek-harness', 'dsh headless / dsh ACP recipe'],
  ['hermes-agent', '0.23.4', 'MIT', 'wyrtensi', 'https://github.com/wyrtensi/hermes-agent-npm', '可选 Hermes sandbox recipe'],
  ['@mariozechner/pi-coding-agent', '0.73.1', 'MIT', 'Mario Zechner 等 Pi contributors', 'https://github.com/badlogic/pi-mono', '可选 Pi sandbox recipe'],
  ['@moonshot-ai/kimi-code', '2.10.1', 'MIT', 'Moonshot AI；npm maintainers: chante、yangruizeng、bigeagle', 'https://github.com/MoonshotAI/kimi-code', 'Kimi Code ACP runtime-worker recipe'],
  ['@minimax-ai/code', '0.8.8', 'MIT', 'MiniMax AI / MiniMax Code contributors', 'https://github.com/MiniMax-AI/minimax-code', 'MiniMax Code (MCode) ACP runtime-worker recipe'],
  ['@qwen-code/qwen-code', '0.29.1', 'Apache-2.0', 'QwenLM / Qwen Code maintainers', 'https://github.com/QwenLM/qwen-code', '可选 Qwen Code sandbox recipe；npm 包元数据未声明 license，以仓库为准'],
  ['zcode-acp-server', '0.98.0', 'Apache-2.0', 'william0wang / ZCode ACP Server Contributors', 'https://github.com/william0wang/zcode-acp', '可选 ZCode ACP bridge recipe'],
]

const markdown = `# Third-Party Notices

SHE 本身使用 MIT License，见 [LICENSE](LICENSE)。

本文件记录 SHE 直接依赖、随项目安装的 npm 包，以及 sandbox recipe 会安装的第三方 Agent/服务。目的是：

- 尊重上游作者和维护者；
- 明确 SHE 不声称拥有或官方代表这些第三方项目；
- 为发布、镜像构建和再分发提供可追溯的许可证与来源清单。

> 本文件由 \`scripts/generate-third-party-notices.mjs\` 基于本地 \`package.json\`、\`pnpm-lock.yaml\` 和已安装包元数据生成。
> 生成日期：${generatedAt ?? '由 lockfile/包元数据快照确定（省略运行时日期以避免抖动）'}。
> 作者字段优先使用包元数据中的 \`author\` / \`maintainers\`；两者都缺失时回退到源码仓库 owner，并明确标注。
> 这是工程归因清单，不构成法律意见。发布前仍应对许可证义务做最终法务确认。

## 1. SHE 直接外部依赖

${table(
  ['SHE workspace', 'Package', '声明版本', '解析版本', 'License', '作者/维护者', '源码仓库'],
  directRows,
)}

## 2. Sandbox recipe 安装的第三方 Agent / 服务

这些包默认不进入 SHE 主进程依赖树，但会在用户创建 sandbox 或构建 agent 镜像时安装。对应镜像的再分发必须保留其许可证与版权声明。

${table(
  ['Package', '固定版本', 'License', '作者/维护者', '源码仓库', '用途'],
  sandboxComponents,
)}

## 3. 传递依赖归因清单

以下为当前 lockfile / 本地安装树中的传递依赖快照（不含 \`@she/*\` workspace 包）。开发依赖也列在表中，因为构建和发布的二进制/前端产物可能包含它们。

${table(
  ['Package', 'Version', 'License', '作者/维护者', '源码仓库'],
  transitiveRows,
)}

## 4. 特别说明

- \`@qwen-code/qwen-code\` 的 npm 元数据未声明 \`license\` 字段；本文件按其上游仓库的 Apache-2.0 许可证记录。实际发布前应再次核对对应版本。
- \`@deepseek-ai/dsh\`、\`@opencode/cli\`、Hermes、Pi、Kimi Code、Qwen Code、ZCode 等是各自作者/组织的独立项目。SHE 只是提供可选 runtime recipe 和适配器。
- 原始模型 Provider key 不应进入 sandbox 镜像、构建参数、环境变量或第三方日志；SHE 通过宿主 credential store / model-proxy 注入模型请求。
- 如发现作者、仓库或许可证信息有误，应优先以对应版本的 \`LICENSE\`、\`package.json\` 和上游仓库为准，并修正本生成脚本中的外部组件元数据。
`

if (CHECK) {
  const current = readFileSync(OUTPUT, 'utf8')
  if (current !== markdown) {
    console.error('THIRD_PARTY_NOTICES.md is stale; run node scripts/generate-third-party-notices.mjs')
    process.exitCode = 1
  }
} else {
  writeFileSync(OUTPUT, markdown)
  console.log(`wrote ${relative(ROOT, OUTPUT)} (${directRows.length} direct, ${transitiveRows.length} transitive, ${sandboxComponents.length} sandbox components)`)
}
