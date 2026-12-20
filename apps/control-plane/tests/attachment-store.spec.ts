import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AttachmentStore, AttachmentStoreError } from '@she/control-plane'

const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

async function store(maxBytes = 1024) {
  const dir = await mkdtemp(join(tmpdir(), 'she-attachments-'))
  cleanup.push(async () => { await rm(dir, { recursive: true, force: true }) })
  return new AttachmentStore({ root: join(dir, 'attachments'), maxBytes, now: () => 1_700_000_000_000 })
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
})
