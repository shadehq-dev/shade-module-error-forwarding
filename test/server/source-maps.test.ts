import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type { BuildMarkerSettings } from '../../server/builds.ts'
import { releaseBundle, uploadSourceMapWith } from '../../server/source-maps.ts'
import { SourceMapInput } from '../../shared/source-maps.ts'

const DSN = 'https://abcdef0123456789@errors.example.org/7'
const SCRIPT = 'function a(){throw new Error("x")}'
const MAP = JSON.stringify({ version: 3, file: 'index.js', sources: ['src/index.ts'], sourcesContent: ['throw new Error("x")'], names: [], mappings: 'AAAA' })
const pack = (text: string) => gzipSync(Buffer.from(text)).toString('base64')
const input = { release: 'site@20261117.101500', path: '/_astro/index.B1c2.js', source: pack(SCRIPT), map: pack(MAP) }
const sha1 = (data: Uint8Array) => createHash('sha1').update(data).digest('hex')

const settings = (over: Partial<BuildMarkerSettings> = {}): BuildMarkerSettings => ({
  server: 'https://errors.example.org', dsn: DSN, environment: '', siteErrors: 'forward', otherServer: '', otherDsn: '',
  rules: [], releaseToken: 'sntrys_token', organisation: 'shade', project: 'site', ...over
})

interface Call { url: string, init: RequestInit }

/** A Sentry-compatible server: the chunk upload's options, the chunks and the assembly, each answered as given. */
function server(options: { info?: Record<string, unknown>, infoStatus?: number, chunkStatus?: number, assemble?: Record<string, unknown> } = {}) {
  const calls: Call[] = []
  const chunks = new Map<string, Buffer>()
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    if (init.method === 'GET') {
      return Response.json(options.info ?? { url: 'https://errors.example.org/api/0/organizations/shade/chunk-upload/', chunkSize: 8_388_608, hashAlgorithm: 'sha1', compression: ['gzip'], accept: ['release_files', 'artifact_bundles'] }, { status: options.infoStatus ?? 200 })
    }
    if (url.endsWith('/chunk-upload/')) {
      const file = (init.body as FormData).get('file_gzip') as File
      chunks.set(file.name, gunzipSync(Buffer.from(await file.arrayBuffer())))
      return new Response(null, { status: options.chunkStatus ?? 200 })
    }
    return Response.json(options.assemble ?? { state: 'created', missingChunks: [] })
  }
  return { calls, chunks, fetch }
}

describe('source maps of the site’s scripts (plan ER2)', () => {
  it('sends the script and its map as one release bundle: chunks named by their SHA-1, then the assembly', async () => {
    const remote = server()
    expect(await uploadSourceMapWith(input, { settings: settings(), fetch: remote.fetch })).toEqual({ uploaded: true })
    expect(remote.calls.map(call => `${call.init.method} ${call.url}`)).toEqual([
      'GET https://errors.example.org/api/0/organizations/shade/chunk-upload/',
      'POST https://errors.example.org/api/0/organizations/shade/chunk-upload/',
      'POST https://errors.example.org/api/0/organizations/shade/releases/site%4020261117.101500/assemble/'
    ])
    for (const call of remote.calls) expect(call.init).toMatchObject({ redirect: 'manual', headers: { authorization: 'Bearer sntrys_token' } })
    const [name, chunk] = [...remote.chunks][0]!
    expect(name).toBe(sha1(chunk!))
    expect(JSON.parse(String(remote.calls[2]!.init.body))).toEqual({ checksum: sha1(chunk!), chunks: [name] })
    // The chunk is the bundle: the same release, organisation, script and map.
    expect(chunk!.equals(releaseBundle({ organisation: 'shade', release: input.release, path: input.path, source: Buffer.from(SCRIPT), map: Buffer.from(MAP) }))).toBe(true)
  })

  it('names the files as the error server finds them: by the script’s address, its map by the Sourcemap header', () => {
    const bundle = releaseBundle({ organisation: 'shade', release: 'site@1', path: '/_astro/index.js', source: Buffer.from(SCRIPT), map: Buffer.from(MAP) })
    // The first entry, stored: its local header, its name, then its bytes.
    expect(bundle.subarray(30, 30 + bundle.readUInt16LE(26)).toString()).toBe('manifest.json')
    const start = 30 + bundle.readUInt16LE(26)
    const manifest = JSON.parse(bundle.subarray(start, start + bundle.readUInt32LE(18)).toString('utf8')) as Record<string, unknown>
    expect(manifest).toEqual({
      org: 'shade',
      release: 'site@1',
      files: {
        'files/_/_/_astro/index.js': { url: '~/_astro/index.js', type: 'minified_source', headers: { Sourcemap: 'index.js.map' } },
        'files/_/_/_astro/index.js.map': { url: '~/_astro/index.js.map', type: 'source_map', headers: {} }
      }
    })
  })

  it('cuts a bundle larger than the server’s chunk size into chunks, in order', async () => {
    const remote = server({ info: { chunkSize: 100, hashAlgorithm: 'sha1', accept: ['release_files'] } })
    await uploadSourceMapWith(input, { settings: settings(), fetch: remote.fetch })
    const assembly = JSON.parse(String(remote.calls.at(-1)!.init.body)) as { checksum: string, chunks: string[] }
    expect(assembly.chunks.length).toBeGreaterThan(3)
    expect(sha1(Buffer.concat(assembly.chunks.map(chunk => remote.chunks.get(chunk)!)))).toBe(assembly.checksum)
  })

  it('sends nothing where the build’s release would not go, and refuses what is not a script and a map first', async () => {
    const remote = server()
    expect(await uploadSourceMapWith(input, { settings: settings({ siteErrors: 'keep' }), fetch: remote.fetch })).toEqual({ uploaded: false, skipped: 'site-errors-off' })
    expect(await uploadSourceMapWith(input, { settings: settings({ rules: [{ source: 'site', plugin: null, to: 'none', sampleRate: 100, dropMessage: false, dropStack: false, dropRequestId: false }] }), fetch: remote.fetch })).toEqual({ uploaded: false, skipped: 'not-forwarded' })
    expect(await uploadSourceMapWith(input, { settings: settings({ releaseToken: '' }), fetch: remote.fetch })).toEqual({ uploaded: false, skipped: 'no-release-settings' })
    await expect(uploadSourceMapWith({ ...input, map: pack('{"version":2}') }, { settings: settings(), fetch: remote.fetch })).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(uploadSourceMapWith({ ...input, source: Buffer.from('not gzip').toString('base64') }, { settings: settings(), fetch: remote.fetch })).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(remote.calls).toEqual([])
  })

  it('throws, without the token, when the server takes no release files, names another host, or refuses', async () => {
    const run = (options: Parameters<typeof server>[0]) => uploadSourceMapWith(input, { settings: settings(), fetch: server(options).fetch })
    await expect(run({ infoStatus: 404 })).rejects.toThrow('the error server answered 404 to the chunk upload\'s options')
    await expect(run({ info: { hashAlgorithm: 'sha1', accept: ['debug_files'] } })).rejects.toThrow('does not take release files')
    await expect(run({ info: { url: 'https://elsewhere.example.net/upload/', hashAlgorithm: 'sha1', accept: ['release_files'] } })).rejects.toThrow('named another host')
    await expect(run({ chunkStatus: 413 })).rejects.toThrow('answered 413 to a chunk')
    await expect(run({ assemble: { state: 'not_found', missingChunks: ['x'] } })).rejects.toThrow('could not put the source map together (not_found)')
    const refusal = await run({ infoStatus: 401 }).catch((error: unknown) => (error as Error).message)
    expect(refusal).toMatch(/401/)
    expect(refusal).not.toContain('sntrys_token')
  })

  it('takes a built script’s path only, and its files gzipped', () => {
    expect(SourceMapInput.safeParse(input).success).toBe(true)
    for (const path of ['_astro/index.js', '/_astro/../secret.js', '/_astro/index.css', '/_astro/index.js?x=1', '/.env.js']) {
      expect(SourceMapInput.safeParse({ ...input, path }).success, path).toBe(false)
    }
    expect(SourceMapInput.safeParse({ ...input, map: 'not base64!' }).success).toBe(false)
  })
})
