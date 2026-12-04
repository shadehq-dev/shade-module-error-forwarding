import * as z from 'zod'

/*
 * A site build the error server should know of (plan ER1): the site's build names its release when it is done, so the
 * error server can tell which build an error came after. Browser-safe: the route's input.
 */

/** A release name as SHADE's error log takes it from a site's report (`SiteErrorInput.release` in core). */
export const RELEASE = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,99}$/

/** What the site's build reports (`POST /api/packages/error-forwarding/builds`): its release and when it ran. */
export const BuildMarkerInput = z.object({
  release: z.string().trim().regex(RELEASE, 'A release is letters, digits and ._@+-, at most 100'),
  startedAt: z.iso.datetime({ offset: true }),
  finishedAt: z.iso.datetime({ offset: true })
})
export type BuildMarkerInput = z.infer<typeof BuildMarkerInput>

/**
 * What the route answers: `marked` with whether the server took the build as a deploy too (a server without deploys,
 * such as an older GlitchTip, keeps the release only), or `skipped` and why (nothing was sent).
 */
export type BuildMarkerAnswer =
  | { marked: true, deploy: 'created' | 'unsupported' }
  | { marked: false, skipped: BuildMarkerSkip }

/** Why nothing went to the error server: site errors off or not forwarded, no DSN where they go, or no token or slugs. */
export type BuildMarkerSkip = 'site-errors-off' | 'not-forwarded' | 'no-dsn' | 'no-release-settings'
