import { mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AttachmentStore, AttachmentStoreError, attachmentConnectorScope, type AttachmentStoreOptions } from '@she/control-plane'

const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

async function store(maxBytes = 1024) {
  const dir = await mkdtemp(join(tmpdir(), 'she-attachments-'))
  cleanup.push(async () => { await rm(dir, { recursive: true, force: true }) })
  return new AttachmentStore({ root: join(dir, 'attachments'), maxBytes, now: () => 1_700_000_000_000 })
}

async function configuredStore(options: Partial<AttachmentStoreOptions> & { readonly maxBytes?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'she-attachments-'))
  cleanup.push(async () => { await rm(dir, { recursive: true, force: true }) })
  const root = join(dir, 'attachments')
  const clock = { value: 1_700_000_000_000 }
  const store = new AttachmentStore({
    root,
    maxBytes: options.maxBytes ?? 1024,
    now: () => clock.value,
    ...options,
  })
  return { store, root, clock }
}

describe('AttachmentStore', () => {
  it('stores bytes privately and returns server-owned metadata', async () => {
    const attachments = await store()
    const bytes = Buffer.from('hello attachment', 'utf8')
    const stored = await attachments.put({
      fileName: 'brief.txt',
      mediaType: 'text/plain',
      bytes,
      connectorId: 'feishu-a',
    })
    expect(stored.ref).toMatchObject({
      fileName: 'brief.txt',
      mediaType: 'text/plain',
      bytes: bytes.byteLength,
      source: 'upload',
    })
    expect(stored.ref.id).toMatch(/^att-/)
    expect(stored.ref.sha256).toHaveLength(64)
    expect(Buffer.from((await attachments.get(stored.ref.id))!.bytes).toString('utf8')).toBe('hello attachment')
  })

  it('rejects cross-connector refs, bad hashes, oversized files and unsafe names', async () => {
    const attachments = await store(8)
    const stored = await attachments.put({
      fileName: 'ok.bin',
      bytes: Buffer.from('12345678'),
      connectorId: 'feishu-a',
    })
    await expect(attachments.resolveRefs([stored.ref], { connectorId: 'feishu-b' }))
      .rejects.toMatchObject({ code: 'forbidden' })
    expect(await attachments.resolveRefs([stored.ref], { connectorId: 'feishu-a' })).toEqual([stored.ref])
    await expect(attachments.put({
      fileName: 'x.txt',
      bytes: Buffer.from('abc'),
      sha256: '0'.repeat(64),
    })).rejects.toBeInstanceOf(AttachmentStoreError)
    await expect(attachments.put({
      fileName: 'x.txt',
      bytes: Buffer.from('123456789'),
    })).rejects.toMatchObject({ message: expect.stringContaining('exceeds maximum size') })
    await expect(attachments.put({
      fileName: '../escape.txt',
      bytes: Buffer.from('abc'),
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('derives attachment ownership scope only from connector-authenticated principals', async () => {
    const attachments = await store()
    expect(attachmentConnectorScope(undefined)).toBeUndefined()
    expect(attachmentConnectorScope({ kind: 'owner', connectorId: 'feishu-owner' })).toBeUndefined()
    expect(attachmentConnectorScope({ kind: 'connector', connectorId: ' feishu-owner ' })).toBe('feishu-owner')
    expect(attachmentConnectorScope({ kind: 'connector' })).toBeUndefined()

    const ownerUpload = await attachments.put({
      fileName: 'owner.zip',
      bytes: Buffer.from('owner-bytes'),
    })
    // Owner-authenticated messages pass no connector scope and can reference
    // an unowned upload even when the gateway event mentions a connectorId.
    expect(await attachments.resolveRefs([ownerUpload.ref], {})).toEqual([ownerUpload.ref])

    const connectorUpload = await attachments.put({
      fileName: 'connector.zip',
      bytes: Buffer.from('connector-bytes'),
      connectorId: 'feishu-a',
    })
    expect(await attachments.resolveRefs([connectorUpload.ref], {
      connectorId: attachmentConnectorScope({ kind: 'connector', connectorId: 'feishu-a' }),
    })).toEqual([connectorUpload.ref])
    await expect(attachments.resolveRefs([connectorUpload.ref], {
      connectorId: attachmentConnectorScope({ kind: 'connector', connectorId: 'feishu-b' }),
    })).rejects.toMatchObject({ code: 'forbidden' })
  })
  it('enforces global byte/file quotas and per-connector quotas atomically', async () => {
    const global = await configuredStore({ maxBytes: 100, maxTotalBytes: 10, maxFiles: 2 })
    const first = await global.store.put({ fileName: 'a.bin', bytes: Buffer.alloc(6, 1), connectorId: 'conn-a' })
    await expect(global.store.put({ fileName: 'b.bin', bytes: Buffer.alloc(5, 2), connectorId: 'conn-a' }))
      .rejects.toMatchObject({ code: 'quota_exceeded' })
    expect((await readdir(global.root)).filter(name => name.endsWith('.bin'))).toHaveLength(1)
    expect((await global.store.usage()).files).toBe(1)
    expect((await global.store.usage()).bytes).toBe(6)

    const second = await global.store.put({ fileName: 'b.bin', bytes: Buffer.alloc(4, 2), connectorId: 'conn-b' })
    expect((await global.store.usage()).bytes).toBe(10)
    await expect(global.store.put({ fileName: 'c.bin', bytes: Buffer.alloc(1, 3), connectorId: 'conn-c' }))
      .rejects.toMatchObject({ code: 'quota_exceeded' })
    expect((await readdir(global.root)).filter(name => name.endsWith('.bin'))).toHaveLength(2)
    expect([first.ref.id, second.ref.id]).toEqual(expect.arrayContaining(
      (await readdir(global.root)).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)),
    ))

    const perConnector = await configuredStore({
      maxBytes: 100,
      maxTotalBytes: 100,
      maxFiles: 10,
      maxConnectorBytes: 8,
      maxConnectorFiles: 2,
    })
    const a1 = await perConnector.store.put({ fileName: 'a1.bin', bytes: Buffer.alloc(6), connectorId: 'conn-a' })
    await expect(perConnector.store.put({ fileName: 'a2.bin', bytes: Buffer.alloc(3), connectorId: 'conn-a' }))
      .rejects.toMatchObject({ code: 'quota_exceeded' })
    const b1 = await perConnector.store.put({ fileName: 'b1.bin', bytes: Buffer.alloc(6), connectorId: 'conn-b' })
    const a2 = await perConnector.store.put({ fileName: 'a2.bin', bytes: Buffer.alloc(2), connectorId: 'conn-a' })
    await expect(perConnector.store.put({ fileName: 'a3.bin', bytes: Buffer.alloc(1), connectorId: 'conn-a' }))
      .rejects.toMatchObject({ code: 'quota_exceeded' })
    expect(await perConnector.store.resolveRefs([a1.ref, a2.ref], { connectorId: 'conn-a' })).toHaveLength(2)
    expect(await perConnector.store.resolveRefs([b1.ref], { connectorId: 'conn-b' })).toHaveLength(1)
    expect((await perConnector.store.usage()).connectors).toEqual(expect.arrayContaining([
      expect.objectContaining({ connectorId: 'conn-a', files: 2, bytes: 8 }),
      expect.objectContaining({ connectorId: 'conn-b', files: 1, bytes: 6 }),
    ]))
  })

  it('serializes concurrent uploads so cumulative quotas cannot be overshot', async () => {
    const { store, root } = await configuredStore({ maxBytes: 10, maxTotalBytes: 10, maxFiles: 10 })
    const results = await Promise.allSettled(Array.from({ length: 5 }, (_, index) =>
      store.put({ fileName: `race-${String(index)}.bin`, bytes: Buffer.alloc(3, index) })))
    const fulfilled = results.filter(result => result.status === 'fulfilled')
    const rejected = results.filter(result => result.status === 'rejected')
    expect(fulfilled).toHaveLength(3)
    expect(rejected).toHaveLength(2)
    expect(rejected.every(result => result.status === 'rejected' && result.reason instanceof AttachmentStoreError && result.reason.code === 'quota_exceeded')).toBe(true)
    expect(await store.usage()).toMatchObject({ files: 3, bytes: 9 })
    const names = await readdir(root)
    expect(names.filter(name => name.endsWith('.bin'))).toHaveLength(3)
    expect(names.filter(name => name.endsWith('.json'))).toHaveLength(3)
  })

  it('retains referenced attachments, refreshes TTL, and sweeps unreferenced files idempotently', async () => {
    const { store, clock } = await configuredStore({ ttlMs: 1_000 })
    const keep = await store.put({ fileName: 'keep.txt', bytes: Buffer.from('keep') })
    const drop = await store.put({ fileName: 'drop.txt', bytes: Buffer.from('drop') })
    clock.value += 2_500
    const referenced = await store.sweep({ referencedIds: new Set([keep.ref.id]) })
    expect(referenced.removedExpired).toBe(1)
    expect(referenced.usage.files).toBe(1)
    expect(await store.get(keep.ref.id)).toBeDefined()
    expect(await store.get(drop.ref.id)).toBeUndefined()

    clock.value += 500
    expect((await store.sweep()).removedExpired).toBe(0)
    expect(await store.get(keep.ref.id)).toBeDefined()

    clock.value += 1_000
    const final = await store.sweep()
    expect(final.removedExpired).toBe(1)
    expect(final.usage.files).toBe(0)
    const repeated = await store.sweep()
    expect(repeated).toMatchObject({ removedExpired: 0, removedOrphans: 0, removedBytes: 0, failed: 0 })
  })

  it('cleans crash orphans, corrupt metadata and stale temp files without touching live files', async () => {
    const { store, root } = await configuredStore({ ttlMs: 60_000 })
    const live = await store.put({ fileName: 'live.txt', bytes: Buffer.from('live') })
    await writeFile(join(root, 'att-orphan.bin'), Buffer.from('orphan'))
    await writeFile(join(root, 'att-corrupt.json'), '{not-json')
    await writeFile(join(root, '.tmp-stale-file'), 'temp')
    const result = await store.sweep()
    expect(result.removedOrphans).toBeGreaterThanOrEqual(3)
    expect(await store.get(live.ref.id)).toBeDefined()
    const names = await readdir(root)
    expect(names).not.toContain('att-orphan.bin')
    expect(names).not.toContain('att-corrupt.json')
    expect(names).not.toContain('.tmp-stale-file')
  })

  it('recovers persisted quota metadata across store restarts', async () => {
    const { store, root, clock } = await configuredStore({ ttlMs: 1_000 })
    const stored = await store.put({ fileName: 'persisted.txt', bytes: Buffer.from('persisted'), connectorId: 'conn-a' })
    const reopened = new AttachmentStore({ root, maxBytes: 1024, ttlMs: 1_000, now: () => clock.value })
    expect(await reopened.usage()).toMatchObject({ files: 1, bytes: 9 })
    expect((await reopened.usage()).connectors).toEqual(expect.arrayContaining([
      expect.objectContaining({ connectorId: 'conn-a', files: 1, bytes: 9 }),
    ]))
    expect((await reopened.get(stored.ref.id))?.connectorId).toBe('conn-a')
    clock.value += 2_000
    expect((await reopened.sweep()).removedExpired).toBe(1)
  })

})
