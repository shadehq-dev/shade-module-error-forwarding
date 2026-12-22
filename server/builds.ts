import { assertCan, getModuleSettings, parseInput, moduleFetch, recordAudit, type ServiceContext } from '@shadestack/module-sdk/server'
import { BuildMarkerInput, type BuildMarkerAnswer, type BuildMarkerSkip } from '../shared/builds.ts'
import { parseRules, routeOf } from '../shared/rules.ts'
import type { ErrorForwardingSettingValues } from '../shared/settings.ts'
import { parseDsn, PLUGIN_NAME, type Fetcher } from './forward.ts'

/*
 * Release markers (plan ER1): when the site's build is done, it names its release here, and the module tells the
 * server site errors go to, through the Sentry API both Sentry and GlitchTip offer: the release, then a deploy of it
 * (the server's word; in SHADE a build). Site errors carry the same release (`reportErrors({ release })`), so an error
 * points at the build that caused it. Only the release name and the build's times leave; the auth token stays here.
 */

/** A slug as Sentry and GlitchTip write an organisation's or a project's. */
export const SLUG = /^[a-z0-9][a-z0-9_-]{0,49}$/

/** The settings a marker reads. */
export type BuildMarkerSettings = Pick<ErrorForwardingSettingValues, 'server' | 'dsn' | 'environment' | 'siteErrors' | 'otherServer' | 'otherDsn' | 'rules' | 'releaseToken' | 'organisation' | 'project'>

const REQUEST_TIMEOUT_MS = 10_000

async function post(outbound: Fetcher, url: string, token: string, body: unknown): Promise<Response> {
  return outbound(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    // Never follow a redirect to somewhere the client did not name.
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
}

/** The server a site build's release and source maps go to, with the token and slugs to use there. */
export interface ReleaseServer {
  origin: string
  token: string
  organisation: string
  project: string
}

/**
 * Where a site build's release and source maps go: the server site errors go to (a site error names no module), or
 * why nothing goes: site errors not forwarded (the switch off, or a rule says don't), no DSN where they go, or no
 * token, organisation and project.
 */
export function releaseServerOf(settings: BuildMarkerSettings): ReleaseServer | { skipped: BuildMarkerSkip } {
  if (settings.siteErrors !== 'forward') return { skipped: 'site-errors-off' }
  const target = routeOf(parseRules(settings.rules), { source: 'site', plugin: null })
  if (target === 'none') return { skipped: 'not-forwarded' }
  const dsn = parseDsn(target === 'other' ? settings.otherDsn : settings.dsn)
  if (!dsn) return { skipped: 'no-dsn' }
  const token = settings.releaseToken?.trim()
  const organisation = settings.organisation?.trim() ?? ''
  const project = settings.project?.trim() ?? ''
  if (!token || !SLUG.test(organisation) || !SLUG.test(project)) return { skipped: 'no-release-settings' }
  return { origin: dsn.origin, token, organisation, project }
}

/**
 * Marks the build on the server site errors go to (`releaseServerOf`); nothing is sent when it says why not. A server
 * that answers anything else than taken throws, without repeating the token.
 */
export async function markBuildWith(input: BuildMarkerInput, deps: { settings: BuildMarkerSettings, fetch: Fetcher }): Promise<BuildMarkerAnswer> {
  const server = releaseServerOf(deps.settings)
  if ('skipped' in server) return { marked: false, skipped: server.skipped }
  const { token, organisation, project } = server

  const releases = `${server.origin}/api/0/organizations/${organisation}/releases/`
  const release = await post(deps.fetch, releases, token, { version: input.release, projects: [project] })
  // 208: the release was there already (a build of the same release again).
  if (!release.ok) throw new Error(`the error server answered ${release.status} to the release`)
  const deploy = await post(deps.fetch, `${releases}${encodeURIComponent(input.release)}/deploys/`, token, {
    environment: deps.settings.environment?.trim() || 'production',
    dateStarted: input.startedAt,
    dateFinished: input.finishedAt
  })
  // A server without deploys keeps the release: the errors still carry it.
  if (deploy.status === 404 || deploy.status === 405) return { marked: true, deploy: 'unsupported' }
  if (!deploy.ok) throw new Error(`the error server answered ${deploy.status} to the deploy`)
  return { marked: true, deploy: 'created' }
}

/**
 * `POST /api/packages/error-forwarding/builds`, with the site's build token (`build.report`, as the website module's
 * build report). Audited: the release left the instance.
 */
export async function markBuild(ctx: ServiceContext, input: unknown): Promise<BuildMarkerAnswer> {
  assertCan(ctx.actor, 'build.report')
  const marker = parseInput(BuildMarkerInput, input)
  const settings = await getModuleSettings<BuildMarkerSettings>(ctx, PLUGIN_NAME)
  const answer = await markBuildWith(marker, { settings, fetch: (url, init) => moduleFetch(ctx, url, init) })
  if (answer.marked) {
    await ctx.db.transaction(tx => recordAudit(tx, ctx, {
      action: 'error-forwarding.build.mark',
      targetType: 'build',
      summary: `Build ${marker.release} marked on the error server`,
      meta: { release: marker.release, deploy: answer.deploy }
    }))
  }
  return answer
}
