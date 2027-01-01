import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TAB_LABELS } from '../src/navigation'

const SRC = join(import.meta.dirname, '..', 'src')

describe('PWA concept consolidation', () => {
  it('keeps Chat scope as one project/group picker with an optional tag selector', () => {
    const chat = readFileSync(join(SRC, 'pages/ChatPage.vue'), 'utf8')
    expect(chat).toContain('项目 / 分组')
    expect(chat).toContain('新建标签')
    expect(chat).toContain('标签仅用于归类和检索，不影响执行与文件。')
    expect(chat).not.toContain('新建 Workspace')
    expect(chat).not.toContain('createManagedWorkspace')
    expect(chat).not.toContain('workspaceCreate')
    expect(chat).not.toContain('Workspace sessions')
  })

  it('keeps project creation reachable from Chat without exposing Workspace jargon', () => {
    const chat = readFileSync(join(SRC, 'pages/ChatPage.vue'), 'utf8')
    expect(chat).toContain('＋ 新建项目')
    expect(chat).toContain('新项目名称')
    expect(chat).toContain("from '../project-scope'")
    const helper = readFileSync(join(SRC, 'project-scope.ts'), 'utf8')
    expect(helper).toContain('createManagedWorkspace')
  })

  it('uses user-facing session wording in the session strip', () => {
    const chat = readFileSync(join(SRC, 'pages/ChatPage.vue'), 'utf8')
    expect(chat).toContain('项目会话')
    expect(chat).toContain('标签不切分会话')
    expect(chat).not.toContain('Topic 标签不切分 session')
  })

  it('renames navigation and folds legacy Topic management into an advanced section', () => {
    expect(TAB_LABELS.topics).toBe('标签')
    expect(TAB_LABELS.workspaces).toBe('共享区与授权')
    const topics = readFileSync(join(SRC, 'pages/TopicsPage.vue'), 'utf8')
    expect(topics).toContain('<details class="card wide topic-advanced">')
    expect(topics).toContain('高级：会话绑定与 Agent 会话管理')
    expect(topics).toContain('会话绑定')
    expect(topics).toContain('Agent 会话')
  })
})
