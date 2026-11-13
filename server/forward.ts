import { randomUUID } from 'node:crypto'
import { getPluginSettings, pluginFetch, type ErrorForwardAnswer, type ReportedError } from '@shadestack/plugin-sdk/server'
import type { ServiceContext } from '@shadestack/plugin-sdk/server'
import { parseRules, routeOf } from '../shared/rules.ts'
import type { ErrorForwardingSettingValues } from '../shared/settings.ts'

/*
 * Sends one stored error to a Sentry-compatible server (decision 0019 point 11.5): one envelope with one `event` item,
 * in the format of core's own sender (`apps/api/src/error-reporting/sentry.ts`), built here without a Sentry package.
 * Only the fields of the `ReportedError` go. The call is `pluginFetch`, so the `network` capability holds: https
 * only, public addresses, and only the address of the `server` or `otherServer` setting.
 */

export const PLUGIN_NAME = 'error-forwarding'
const CLIENT = 'shade-plugin-error-forwarding/0.1.0'
/** Core gives a forwarding plugin 5 seconds; stop the request a little sooner. */
const REQUEST_TIMEOUT_MS = 4500

/** A Sentry DSN taken apart (the same rules as core's `SHADE_ERROR_REPORTING_DSN`). */
export interface Dsn {
  key: string
  /** `<scheme>://<host>[:port]`, with any path before the project. */
  origin: string
  envelopeUrl: string
}

/** `https://<key>@<host>/<project>` as a DSN, or null. https only, a public key without a secret, a numeric project. */
export function parseDsn(text: string | null | undefined): Dsn | null {
  let url: URL
  try {
    url = new URL((text ?? '').trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (!/^[A-Za-z0-9]{8,64}$/.test(url.username) || url.password || url.search || url.hash) return null
  const segments = url.pathname.split('/').filter(Boolean)
  const project = segments.pop()
  if (!project || !/^[0-9]{1,18}$/.test(project)) return null
  const origin = `${url.protocol}//${url.host}${segments.length ? `/${segments.join('/')}` : ''}`
  return { key: url.username, origin, envelopeUrl: `${origin}/api/${project}/envelope/` }
}

/** What is wrong with a destination's settings, or null: no DSN means nothing to send to (not a problem). */
export function destinationProblem(server: string | null | undefined, dsn: Dsn): string | null {
  let host: string
  try {
    host = new URL((server ?? '').trim()).host
  } catch {
    return 'the server address is empty or not an address'
  }
  return new URL(dsn.envelopeUrl).host === host ? null : 'the DSN is not on the server address'
}

interface StackFrame {
  function?: string
  filename: string
  lineno: number
  colno: number
}

const V8_FRAME = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/

/** The frames of a V8 stack, oldest call first as Sentry wants them; null in another format (then it goes as text). */
export function stackFrames(stack: string): StackFrame[] | null {
  const frames: StackFrame[] = []
  for (const line of stack.split('\n').filter(item => item.trim().startsWith('at '))) {
    const match = V8_FRAME.exec(line)
    if (!match) return null
    frames.push({ ...(match[1] ? { function: match[1] } : {}), filename: match[2]!, lineno: Number(match[3]), colno: Number(match[4]) })
  }
  return frames.length ? frames.reverse() : null
}

/** The event of one error. Tags like core's: source, plugin, role and request id; nothing else about the error leaves. */
export function sentryEvent(error: ReportedError, options: { eventId: string, environment: string | null, now: Date }): Record<string, unknown> {
  const frames = error.stack ? stackFrames(error.stack) : null
  return {
    event_id: options.eventId,
    timestamp: options.now.getTime() / 1000,
    platform: 'node',
    level: 'error',
    release: `shade@${error.version}`,
    ...(options.environment ? { environment: options.environment } : {}),
    exception: { values: [{ type: error.name, value: error.message, ...(frames ? { stacktrace: { frames } } : {}) }] },
    tags: {
      source: error.source,
      ...(error.plugin ? { plugin: error.plugin } : {}),
      // The container role is core's to know; a plugin context does not carry it.
      ...(error.requestId ? { request_id: error.requestId } : {})
    },
    ...(error.stack && !frames ? { extra: { stack: error.stack } } : {})
  }
}

/** The envelope: a header line, the item's header line and the event, newline-separated JSON. */
export function sentryEnvelope(event: Record<string, unknown>, sentAt: Date): string {
  return [
    JSON.stringify({ event_id: event.event_id, sent_at: sentAt.toISOString() }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify(event)
  ].join('\n') + '\n'
}

/** The outgoing call: `pluginFetch` in the plugin, a fake in tests. */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>

export interface ForwardDeps {
  settings: Pick<ErrorForwardingSettingValues, 'server' | 'dsn' | 'environment' | 'siteErrors' | 'otherServer' | 'otherDsn' | 'rules'>
  fetch: Fetcher
  now?: () => Date
}

/**
 * The plugin's decision and send. `'declined'`: the rules say not to forward, a browser's error while site errors are
 * off, or no (valid) DSN for where the rules send it; core's own port then sends it if it has a DSN. `'sent'`: the
 * server took it (2xx). Any other answer throws, and core sends the error itself.
 */
export async function forwardWith(error: ReportedError, deps: ForwardDeps): Promise<ErrorForwardAnswer> {
  const { settings } = deps
  if (error.reported === 'browser' && !settings.siteErrors) return 'declined'
  const target = routeOf(parseRules(settings.rules), error)
  if (target === 'none') return 'declined'
  const [server, dsnText] = target === 'other' ? [settings.otherServer, settings.otherDsn] : [settings.server, settings.dsn]
  if (!dsnText?.trim()) return 'declined'
  const dsn = parseDsn(dsnText)
  // The DSN holds a key: no message repeats it.
  if (!dsn) throw new Error(`the ${target} destination's DSN is not a Sentry DSN (https://<key>@<host>/<project>)`)
  const problem = destinationProblem(server, dsn)
  if (problem) throw new Error(`the ${target} destination: ${problem}`)
  const now = (deps.now ?? (() => new Date()))()
  const event = sentryEvent(error, { eventId: randomUUID().replaceAll('-', ''), environment: settings.environment?.trim() || null, now })
  const response = await deps.fetch(dsn.envelopeUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-sentry-envelope',
      'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=${CLIENT}`
    },
    body: sentryEnvelope(event, now),
    // Never follow a redirect to somewhere the client did not name.
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (response.status < 200 || response.status >= 300) throw new Error(`the error server answered ${response.status}`)
  return 'sent'
}

/** `errorForwarding.forward`: the settings as the admin set them, and `pluginFetch` under the `network` capability. */
export async function forward(ctx: ServiceContext, error: ReportedError): Promise<ErrorForwardAnswer> {
  const settings = await getPluginSettings<ErrorForwardingSettingValues>(ctx, PLUGIN_NAME)
  return forwardWith(error, { settings, fetch: (url, init) => pluginFetch(ctx, url, init) })
}
