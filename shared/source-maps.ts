import * as z from 'zod'
import { RELEASE, type BuildMarkerSkip } from './builds.ts'

/*
 * One script of a site build with its source map (plan ER2): sent by the site's build to the module, which passes it
 * on to the error server site errors go to. The site never serves the map. Browser-safe: the route's input.
 */

/** A built script's path on the site, such as `/_astro/index.Bx1a2b3c.js`: no query, no `..`, no other file type. */
export const SCRIPT_PATH = /^\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.m?js$/

/** Gzipped then base64: at most this many characters each, within the API's 1 MB body. */
export const MAX_ENCODED = 450_000

const Gzipped = z.string().max(MAX_ENCODED).regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Gzipped and base64')

/** `POST /api/packages/error-forwarding/builds/source-maps`: the build's release, the script's path, it and its map. */
export const SourceMapInput = z.object({
  release: z.string().trim().regex(RELEASE, 'A release is letters, digits and ._@+-, at most 100'),
  path: z.string().max(300).regex(SCRIPT_PATH, 'A built script\'s path, such as /_astro/index.js'),
  /** The script as the site serves it, gzipped, base64. */
  source: Gzipped,
  /** Its source map (version 3), gzipped, base64. */
  map: Gzipped
})
export type SourceMapInput = z.infer<typeof SourceMapInput>

/** What the route answers: the pair went to the error server, or nothing went and why. */
export type SourceMapAnswer = { uploaded: true } | { uploaded: false, skipped: BuildMarkerSkip }
