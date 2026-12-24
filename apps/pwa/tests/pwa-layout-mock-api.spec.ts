import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free layout smoke mock
import { mockPwaApiResponse } from '../../../scripts/pwa-layout-mock-api.mjs'

describe('PWA layout smoke mock API', () => {
  it('returns unwrapped health and wrapped snapshot/topic fixtures', () => {
    const health = mockPwaApiResponse('/v1/health')
    expect(health).toMatchObject({ status: 200, body: { status: 'ok', service: 'she-control-plane' } })
    const snapshot = mockPwaApiResponse('/v1/snapshot')
    expect(snapshot.body.ok).toBe(true)
    expect(snapshot.body.value.tasks[0]).toMatchObject({ status: 'running' })
    expect(snapshot.body.value.projects).toBeUndefined()
    const topics = mockPwaApiResponse('/v1/topics')
    expect(topics.body.value[0].title.length).toBeGreaterThan(100)
    expect(topics.body.value[0].id.length).toBeGreaterThan(60)
    const communicationPage = mockPwaApiResponse('/v1/communications/page')
    expect(communicationPage.body.value).toMatchObject({ hasMore: false, nextOffset: null })
    expect(communicationPage.body.value.messages[0].id).toBeDefined()
    const auditPage = mockPwaApiResponse('/v1/agent-groups/team-1/audit/page')
    expect(auditPage.body.value).toMatchObject({ hasMore: false, nextCursor: null })
    expect(auditPage.body.value.events[0].eventId).toBeDefined()
  })

  it('covers route-specific payloads and never returns non-JSON data for API paths', () => {
    for (const path of [
      '/v1/snapshot',
      '/v1/topics/topic-1',
      '/v1/tasks/task-1',
      '/v1/agent-groups/memberships',
      '/v1/agent-groups/team-1/members',
      '/v1/agent-groups/team-1/audit/page',
      '/v1/communications/page',
      '/v1/shared-workspaces',
      '/broker/v1/sandboxes',
      '/broker/v1/sandboxes/sandbox-1/logs?tail=100',
      '/api/sandbox/preferences',
      '/api/workspaces',
      '/api/operational-health',
      '/api/unknown-fixture',
      '/v1/unknown-fixture',
    ]) {
      const response = mockPwaApiResponse(new URL(path, 'http://127.0.0.1').pathname)
      expect(response, path).toBeDefined()
      expect(() => JSON.stringify(response.body), path).not.toThrow()
    }
  })

  it('leaves static assets to the dist server', () => {
    expect(mockPwaApiResponse('/assets/index.js')).toBeUndefined()
    expect(mockPwaApiResponse('/icons/she.svg')).toBeUndefined()
  })
})
