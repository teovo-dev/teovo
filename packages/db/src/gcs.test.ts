import { describe, expect, it } from 'vitest'
import { gcsFiles, type GcsLike } from './files'

const id = (n: number) => `7e570000-0000-4000-8000-${String(n).padStart(12, '0')}`
const file = { id: id(1), tenantId: 'shop-1', userId: 'u1', threadId: 't1', mediaType: 'application/pdf', filename: 'bill.pdf', bytes: new Uint8Array([1, 2, 3]) }

/** A bucket that behaves as @google-cloud/storage's does: a missing object rejects with code 404. */
function bucket() {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string; timeCreated: string; metadata: Record<string, string>; cacheControl?: string }>()
  const missing = () => Object.assign(new Error('No such object'), { code: 404 })
  const b: GcsLike = {
    file: (name) => ({
      async save(data, o) { objects.set(name, { bytes: data, contentType: o.contentType, timeCreated: new Date().toISOString(), metadata: o.metadata.metadata, cacheControl: o.metadata.cacheControl }) },
      async download() { const o = objects.get(name); if (!o) throw missing(); return [o.bytes] },
      async getMetadata() { const o = objects.get(name); if (!o) throw missing(); return [{ contentType: o.contentType, timeCreated: o.timeCreated, metadata: o.metadata }] },
      async delete() { objects.delete(name) },
    }),
    async getFiles({ prefix }) { return [[...objects].filter(([n]) => n.startsWith(prefix)).map(([n, o]) => ({ name: n, metadata: { timeCreated: o.timeCreated, metadata: o.metadata } }))] },
  }
  return { b, objects }
}

describe('gcsFiles', () => {
  it('keeps the owner in metadata, serves nothing from another tenant, and keeps the bucket uncacheable', async () => {
    const { b, objects } = bucket()
    const store = gcsFiles(b, { prefix: 'teovo/' })
    await store.put(file)
    expect([...objects.keys()]).toEqual([`teovo/shop-1/${file.id}`])
    expect(objects.get(`teovo/shop-1/${file.id}`)!.cacheControl).toBe('private, no-store')
    expect(await store.get('shop-1', file.id)).toMatchObject({ userId: 'u1', threadId: 't1', mediaType: 'application/pdf', filename: 'bill.pdf', bytes: new Uint8Array([1, 2, 3]) })
    expect(await store.get('shop-2', file.id)).toBeNull()
    expect(await store.get('shop-1', '../shop-2/x')).toBeNull()
    expect(await store.get('shop-1', id(9))).toBeNull()
  })

  it('wipes one person or a whole tenant, never another tenant whose id starts the same, nor the app\'s own files', async () => {
    const { b, objects } = bucket()
    const store = gcsFiles(b)
    await store.put(file)
    await store.put({ ...file, id: id(2), userId: 'u2' })
    await store.put({ ...file, id: id(3), tenantId: 'shop-1/b' })
    // The app's own file in the same bucket, named the same way.
    await b.file(`shop-1/${id(4)}`).save(new Uint8Array([9]), { contentType: 'image/png', resumable: false, metadata: { contentType: 'image/png', cacheControl: '', metadata: { userId: 'u1' } } })
    expect(await store.removeFor!('shop-1', 'u1')).toBe(1)
    expect(await store.removeFor!('shop-1')).toBe(1)
    expect([...objects.keys()].sort()).toEqual([`shop-1/${id(4)}`, `shop-1/b/${id(3)}`])
  })

  it('removes files older than the date, only its own', async () => {
    const { b, objects } = bucket()
    const store = gcsFiles(b, { prefix: 'teovo/' })
    await store.put(file)
    await store.put({ ...file, id: id(2) })
    objects.get(`teovo/shop-1/${id(1)}`)!.timeCreated = new Date(Date.now() - 10 * 86_400_000).toISOString()
    expect(await store.removeOlderThan!(new Date(Date.now() - 86_400_000))).toBe(1)
    expect([...objects.keys()]).toEqual([`teovo/shop-1/${id(2)}`])
  })

  it('a failure other than a missing object is not taken for "no such file"', async () => {
    const b: GcsLike = { file: () => ({ save: async () => {}, download: async () => { throw Object.assign(new Error('Forbidden'), { code: 403 }) }, getMetadata: async () => [{}], delete: async () => {} }), getFiles: async () => [[]] }
    await expect(gcsFiles(b).get('shop-1', id(1))).rejects.toThrow('Forbidden')
  })
})
