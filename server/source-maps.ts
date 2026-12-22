import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { assertCan, getModuleSettings, parseInput, moduleFetch, validation, type ServiceContext } from '@shadestack/module-sdk/server'
import { SourceMapInput, type SourceMapAnswer } from '../shared/source-maps.ts'
import { releaseServerOf, type BuildMarkerSettings, type ReleaseServer } from './builds.ts'
import { PLUGIN_NAME, type Fetcher } from './forward.ts'
import { zipStored } from './zip.ts'

/*
 * Source maps of the site's scripts (plan ER2): the site's build sends each script with its map, and the module puts
 * them in a release bundle on the server site errors go to, so a site error's stack reads as the code it was written
 * in. The site serves neither map nor a reference to it (its build makes hidden maps and deletes them).
 *
 * The bundle goes the way sentry-cli sends it, which Sentry and GlitchTip both take: a ZIP with `manifest.json` and the
 * files, cut into chunks named by their SHA-1 and posted gzipped to `chunk-upload/`, then put together for the release
 * by `releases/<release>/assemble/`. GlitchTip has no `releases/<release>/files/` upload.
 */

/** A script or map unpacked: at most this many bytes. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 20_000

const sha1 = (data: Uint8Array) => createHash('sha1').update(data).digest('hex')

/** The gzipped, base64 text unpacked, or a VALIDATION error; never larger than `MAX_FILE_BYTES` (20 MB). */
function unpack(text: string): Buffer {
  try {
    return gunzipSync(Buffer.from(text, 'base64'), { maxOutputLength: MAX_FILE_BYTES })
  } catch {
    throw validation('A script or map is not gzipped text of at most 20 MB')
  }
}

/** Whether `data` is a source map: JSON of version 3 with its mappings. */
function isSourceMap(data: Buffer): boolean {
  try {
    const map = JSON.parse(data.toString('utf8')) as { version?: unknown, mappings?: unknown }
    return map.version === 3 && typeof map.mappings === 'string'
  } catch {
    return false
  }
}

/** The release bundle of one script and its map: the error server finds the map by the script's `Sourcemap` header. */
export function releaseBundle(options: { organisation: string, release: string, path: string, source: Uint8Array, map: Uint8Array }): Buffer {
  const name = options.path.split('/').pop()!
  const script = `files/_/_${options.path}`
  const manifest = {
    org: options.organisation,
    release: options.release,
    files: {
      [script]: { url: `~${options.path}`, type: 'minified_source', headers: { Sourcemap: `${name}.map` } },
      [`${script}.map`]: { url: `~${options.path}.map`, type: 'source_map', headers: {} }
    }
  }
  return zipStored([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
    { name: script, data: options.source },
    { name: `${script}.map`, data: options.map }
  ])
}

interface ChunkOptions {
  url?: unknown
  chunkSize?: unknown
  hashAlgorithm?: unknown
  accept?: unknown
}

async function call(outbound: Fetcher, url: string, server: ReleaseServer, init: RequestInit): Promise<Response> {
  return outbound(url, {
    ...init,
    headers: { ...init.headers as Record<string, string>, authorization: `Bearer ${server.token}` },
    // Never follow a redirect to somewhere the client did not name.
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
}

/** Sends one bundle to `server` for `release`. Throws on any refusal, without repeating the token. */
export async function uploadBundle(outbound: Fetcher, server: ReleaseServer, release: string, bundle: Buffer): Promise<void> {
  const chunkUpload = `${server.origin}/api/0/organizations/${server.organisation}/chunk-upload/`
  const info = await call(outbound, chunkUpload, server, { method: 'GET' })
  if (!info.ok) throw new Error(`the error server answered ${info.status} to the chunk upload's options`)
  const options = await info.json() as ChunkOptions
  if (options.hashAlgorithm !== 'sha1' || !Array.isArray(options.accept) || !options.accept.includes('release_files')) {
    throw new Error('the error server does not take release files in chunks')
  }
  // Where the chunks go: the server may name another address for them, but only on the same origin.
  const target = new URL(typeof options.url === 'string' && options.url ? options.url : chunkUpload, chunkUpload)
  if (target.origin !== new URL(server.origin).origin) throw new Error('the error server named another host for the chunks')
  const size = typeof options.chunkSize === 'number' && options.chunkSize > 0 ? options.chunkSize : bundle.length
  const chunks: string[] = []
  for (let start = 0; start < bundle.length; start += size) {
    const chunk = bundle.subarray(start, start + size)
    const checksum = sha1(chunk)
    chunks.push(checksum)
    const form = new FormData()
    form.append('file_gzip', new Blob([gzipSync(chunk)]), checksum)
    const sent = await call(outbound, target.href, server, { method: 'POST', body: form })
    if (!sent.ok) throw new Error(`the error server answered ${sent.status} to a chunk`)
  }
  const assemble = await call(outbound, `${server.origin}/api/0/organizations/${server.organisation}/releases/${encodeURIComponent(release)}/assemble/`, server, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ checksum: sha1(bundle), chunks })
  })
  if (!assemble.ok) throw new Error(`the error server answered ${assemble.status} to the assembly`)
  const state = (await assemble.json() as { state?: unknown }).state
  if (state === 'not_found' || state === 'error') throw new Error(`the error server could not put the source map together (${state})`)
}

/**
 * Sends one script and its map to the server site errors go to (`releaseServerOf`); nothing is sent when it says why
 * not. A script that does not unpack, or a map that is not a source map, is refused before anything is sent.
 */
export async function uploadSourceMapWith(input: SourceMapInput, deps: { settings: BuildMarkerSettings, fetch: Fetcher }): Promise<SourceMapAnswer> {
  const source = unpack(input.source)
  const map = unpack(input.map)
  if (!isSourceMap(map)) throw validation('The map is not a source map (version 3)')
  const server = releaseServerOf(deps.settings)
  if ('skipped' in server) return { uploaded: false, skipped: server.skipped }
  await uploadBundle(deps.fetch, server, input.release, releaseBundle({ organisation: server.organisation, release: input.release, path: input.path, source, map }))
  return { uploaded: true }
}

/** `POST /api/packages/error-forwarding/builds/source-maps`, with the site's build token (`build.report`). */
export async function uploadSourceMap(ctx: ServiceContext, input: unknown): Promise<SourceMapAnswer> {
  assertCan(ctx.actor, 'build.report')
  const parsed = parseInput(SourceMapInput, input)
  const settings = await getModuleSettings<BuildMarkerSettings>(ctx, PLUGIN_NAME)
  return uploadSourceMapWith(parsed, { settings, fetch: (url, init) => moduleFetch(ctx, url, init) })
}
