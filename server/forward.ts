import { randomUUID } from 'node:crypto'
import { assertCan, getModuleSettings, OutboundFailure, moduleFetch, moduleKv, type ErrorForwardAnswer, type ReportedError } from '@shadestack/module-sdk/server'
import type { ModuleHealthCheck, ServiceContext } from '@shadestack/module-sdk/server'
import { withDelivery, type Delivery, type DeliveriesView } from '../shared/deliveries.ts'
import { parseRules, ruleFor } from '../shared/rules.ts'
import type { ErrorForwardingSettingValues } from '../shared/settings.ts'
import { outgoingError, type ExtraScrub } from './scrub.ts'

/*
 * Sends one stored error to a Sentry-compatible server (decision 0018 point 11.5): one envelope with one `event` item,
 * in the format of core's own sender (`apps/api/src/error-reporting/sentry.ts`), built here without a Sentry package.
 * Only the fields of the `ReportedError` go. The call is `moduleFetch`, so the `network` capability holds: https
 * only, public addresses, and only the address of the `server` or `otherServer` setting.
 */

export const PLUGIN_NAME = 'error-forwarding'
const CLIENT = 'shade-plugin-error-forwarding/0.1.0'
/** Core gives a forwarding module 5 seconds from when it asks; stop the request a little sooner. */
const REQUEST_TIMEOUT_MS = 4500
/** A repeat of one error group goes at most this often (decision 0018 point 11.5): a loop failing fast sends one a minute. */
export const REPEAT_EVERY_MS = 60_000
/** How many groups the log of recent sends keeps before it drops those older than a minute. */
const SENT_LOG_PRUNE_AT = 1000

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
  /** A browser's frame: the script's full address, by which the error server finds its source map (plan ER2). */
  abs_path?: string
  lineno: number
  colno: number
}

const V8_FRAME = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/
/** Firefox's and Safari's frames: `name@address:line:column`. */
const GECKO_FRAME = /^\s*(?:(.*?)@)?(.+?):(\d+):(\d+)\s*$/

/**
 * The frames of a stack, oldest call first as Sentry wants them; null in another format (then it goes as text). V8's
 * (`at name (address:line:column)`); for a browser's, also Firefox's and Safari's (`name@address:line:column`), and
 * each frame with an https address keeps it as `abs_path`, so the error server can apply the site's source maps.
 */
export function stackFrames(stack: string, browser = false): StackFrame[] | null {
  const v8 = stack.split('\n').filter(item => item.trim().startsWith('at '))
  const lines = v8.length || !browser ? v8 : stack.split('\n').filter(item => item.includes('@') || /:\d+:\d+\s*$/.test(item))
  const pattern = v8.length ? V8_FRAME : GECKO_FRAME
  const frames: StackFrame[] = []
  for (const line of lines) {
    const match = pattern.exec(line)
    if (!match) return null
    const address = match[2]!
    frames.push({
      ...(match[1] ? { function: match[1] } : {}),
      filename: address,
      ...(browser && address.startsWith('https://') ? { abs_path: address } : {}),
      lineno: Number(match[3]),
      colno: Number(match[4])
    })
  }
  return frames.length ? frames.reverse() : null
}

/**
 * The event of one error. Tags like core's: source, module, role and request id; nothing else about the error leaves.
 * The release is the site build's for a site error that named one (plan ER1), else SHADE's version.
 */
export function sentryEvent(error: ReportedError, options: { eventId: string, environment: string | null, now: Date }): Record<string, unknown> {
  const browser = error.reported === 'browser'
  const frames = error.stack ? stackFrames(error.stack, browser) : null
  return {
    event_id: options.eventId,
    timestamp: options.now.getTime() / 1000,
    // A browser's error is JavaScript to the error server, which then applies the site's source maps (plan ER2).
    platform: browser ? 'javascript' : 'node',
    // SHADE's level, `error` or `warning`, is the error server's of the same name (SHADE decision 0018 point 2).
    level: error.level,
    release: error.release ?? `shade@${error.version}`,
    ...(options.environment ? { environment: options.environment } : {}),
    exception: { values: [{ type: error.name, value: error.message, ...(frames ? { stacktrace: { frames } } : {}) }] },
    tags: {
      source: error.source,
      ...(error.plugin ? { plugin: error.plugin } : {}),
      // The container role is core's to know; a module context does not carry it.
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

/** The module's kv keys for sends refused over the limit: the count in all, and when the last one was. */
export const THROTTLED_COUNT_KEY = 'throttled-sends'
export const THROTTLED_LAST_KEY = 'last-throttled-send'

/** The outgoing call: `moduleFetch` in the module, a fake in tests. */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>

export interface ForwardDeps {
  settings: Pick<ErrorForwardingSettingValues, 'server' | 'dsn' | 'environment' | 'siteErrors' | 'otherServer' | 'otherDsn' | 'rules' | 'hideNumbers' | 'hiddenWords'>
  fetch: Fetcher
  /** Called when SHADE refused the send because the module is over its limit of calls to the error server (decision 0011 point 13); `retryAt` is when the minute ends. */
  onThrottled?: (retryAt: number | null) => Promise<void> | void
  /** Called with each try to send (sent, failed or throttled), for the settings' list of the last sends (plan ER4). */
  onDelivery?: (delivery: Delivery) => Promise<void> | void
  /** The event's time (tests). */
  now?: () => Date
  /** When the request must have ended (epoch ms): core's limit counts from when it asked, so this does too. */
  deadline?: number
  /** When each error group was last sent, for the repeats (`repeatSentLately`); kept per process. */
  sent?: Map<string, number>
  /** The clock for `sent` (tests). */
  clock?: () => number
  /** A number from 0 up to 1, for a rule's sample rate (tests). */
  random?: () => number
}

/** The extra scrubbing the settings ask for: long numbers and ids unless switched off, and the admin's words. */
export function extraScrubOf(settings: Pick<ForwardDeps['settings'], 'hideNumbers' | 'hiddenWords'>): ExtraScrub {
  const words = Array.isArray(settings.hiddenWords) ? settings.hiddenWords : []
  return {
    numbers: settings.hideNumbers !== false,
    words: words.map(item => (typeof item?.word === 'string' ? item.word.trim() : '')).filter(word => word.length >= 3)
  }
}

/** When each error group was last sent from this process. */
const sentLog = new Map<string, number>()

/**
 * Whether this error is a repeat of a group sent less than a minute ago: then it is not sent again. New and reopened
 * errors always go. The error log still counts every repeat.
 */
export function repeatSentLately(error: ReportedError, sent: Map<string, number>, now: number): boolean {
  if (error.occurrence !== 'repeat') return false
  const last = sent.get(error.groupId)
  return last !== undefined && now - last < REPEAT_EVERY_MS
}

function markSent(error: ReportedError, sent: Map<string, number>, now: number): void {
  if (sent.size >= SENT_LOG_PRUNE_AT) {
    for (const [group, at] of sent) if (now - at >= REPEAT_EVERY_MS) sent.delete(group)
  }
  sent.set(error.groupId, now)
}

/** What is wrong with a destination's DSN and server, or null; no DSN is nothing to check. Never repeats the key. */
function destinationTrouble(target: 'default' | 'other', server: string | null | undefined, dsnText: string | null | undefined): string | null {
  if (!dsnText?.trim()) return null
  const dsn = parseDsn(dsnText)
  if (!dsn) return `the ${target} destination's DSN is not a Sentry DSN (https://<key>@<host>/<project>)`
  const problem = destinationProblem(server, dsn)
  return problem ? `the ${target} destination: ${problem}` : null
}

/**
 * The module's health (decision 0013 point 19): a DSN that is not one, or not on its server, shows on the Modules page,
 * since the settings form cannot check it on save and each send would otherwise only log a warning.
 */
export function healthOf(settings: ForwardDeps['settings']): { ok: boolean, note?: string } {
  const problems = [destinationTrouble('default', settings.server, settings.dsn), destinationTrouble('other', settings.otherServer, settings.otherDsn)].filter(Boolean)
  return problems.length ? { ok: false, note: `Errors are not forwarded: ${problems.join('; ')}.` } : { ok: true }
}

/**
 * The module's decision and send. `'kept'`: a browser's error the admin keeps in the instance (the default), or one
 * the rule's sample rate leaves out; core's port sends nothing either. `'declined'`: the rules say not to forward, a
 * browser's error left to core, or no DSN for where the rules send it; core's own port then sends it if it has a DSN.
 * `'sent'`: the server took it (2xx), or is overloaded (429: not sent again), with the extra patterns hidden and what
 * the rule drops left out. Any other answer, a bad DSN or no time left throws, and core sends the error itself.
 */
export async function forwardWith(error: ReportedError, deps: ForwardDeps): Promise<ErrorForwardAnswer> {
  const { settings } = deps
  // A browser's error: kept in the instance unless the admin chose otherwise (plan ER3: strict by default).
  if (error.reported === 'browser' && settings.siteErrors !== 'forward') return settings.siteErrors === 'port' ? 'declined' : 'kept'
  const rule = ruleFor(parseRules(settings.rules), error)
  const target = rule?.to ?? 'default'
  if (target === 'none') return 'declined'
  const [server, dsnText] = target === 'other' ? [settings.otherServer, settings.otherDsn] : [settings.server, settings.dsn]
  if (!dsnText?.trim()) return 'declined'
  const tried = async (outcome: Delivery['outcome'], status: number | null, reason: string | null) =>
    deps.onDelivery?.({ at: new Date().toISOString(), outcome, destination: target, group: error.groupId, name: error.name, status, reason })
  const fail = async (reason: string, status: number | null = null): Promise<never> => {
    await tried('failed', status, reason)
    throw new Error(reason)
  }
  // The DSN holds a key: no message repeats it.
  const trouble = destinationTrouble(target, server, dsnText)
  if (trouble) return fail(trouble)
  const dsn = parseDsn(dsnText)!
  // The rule's share: the rest stays in the instance, so core's port does not send it either.
  if (rule && rule.sampleRate < 100 && (deps.random ?? Math.random)() * 100 >= rule.sampleRate) return 'kept'
  const deadline = deps.deadline ?? Date.now() + REQUEST_TIMEOUT_MS
  const left = deadline - Date.now()
  // Core has given up already (or is about to) and sends the error itself: sending it too would send it twice.
  if (left <= 0) return fail('no time left to send the error')
  const now = (deps.now ?? (() => new Date()))()
  // Hidden and dropped as the settings and the rule say (plan ER3), on top of core's scrubbing.
  const event = sentryEvent(outgoingError(error, rule, extraScrubOf(settings)), { eventId: randomUUID().replaceAll('-', ''), environment: settings.environment?.trim() || null, now })
  let response: Response
  try {
    response = await deps.fetch(dsn.envelopeUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-sentry-envelope',
        'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=${CLIENT}`
      },
      body: sentryEnvelope(event, now),
      // Never follow a redirect to somewhere the client did not name.
      redirect: 'manual',
      signal: AbortSignal.timeout(left)
    })
  } catch (caught) {
    // Over SHADE's limit of calls to this host: nothing was sent. Recorded, and kept in the instance's error log; core's
    // port does not send it either, or the limit would be bypassed (a flood of errors must not become a flood of calls).
    if (!(caught instanceof OutboundFailure) || caught.reason !== 'throttled') {
      // Its type only (a timeout, a refused connection): the message may name the server's address.
      await tried('failed', null, `the error server could not be reached (${caught instanceof Error ? caught.name : 'unknown'})`)
      throw caught
    }
    await deps.onThrottled?.(caught.retryAt)
    await tried('throttled', null, null)
    return 'kept'
  }
  // 429: the server is overloaded. Answered as sent, so core's port does not send it again and add to the load.
  if (response.status !== 429 && (response.status < 200 || response.status >= 300)) return fail(`the error server answered ${response.status}`, response.status)
  markSent(error, deps.sent ?? sentLog, (deps.clock ?? Date.now)())
  await tried('sent', response.status, null)
  return 'sent'
}

/**
 * A send SHADE refused over the module's limit (decision 0011 point 13), recorded in the module's kv: how many in all and
 * the last one's time, and in the log. Never throws: recording must not turn a kept error into a failed one.
 */
export async function recordThrottled(ctx: ServiceContext, retryAt: number | null): Promise<void> {
  try {
    const kv = moduleKv(ctx)
    await kv.increment(THROTTLED_COUNT_KEY)
    await kv.set(THROTTLED_LAST_KEY, { at: new Date().toISOString(), retryAt: retryAt === null ? null : new Date(retryAt).toISOString() })
    ctx.log.warn('an error was not forwarded: the plugin is over its limit of calls to the error server', { retryAt })
  } catch {
    // Kept in the instance's error log all the same.
  }
}

/** The module's kv key for its last sends (plan ER4). */
export const DELIVERIES_KEY = 'deliveries'

/**
 * Adds a send to the kv's list of the last ones, changed only while no other send changed it meanwhile (three tries;
 * a send that loses all three is left out of the list, not out of the error log). Never throws: recording must not
 * turn a sent error into a failed one.
 */
export async function recordDelivery(ctx: ServiceContext, delivery: Delivery): Promise<void> {
  const kv = moduleKv(ctx)
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const log = await kv.get<Delivery[]>(DELIVERIES_KEY)
      await kv.set(DELIVERIES_KEY, withDelivery(log, delivery), { ifUnchanged: log })
      return
    } catch {
      // Changed meanwhile (or the kv is unavailable): read again.
    }
  }
}

/** The settings section's view: the last sends, and how many SHADE refused over the limit in all (admins only). */
export async function listDeliveries(ctx: ServiceContext): Promise<DeliveriesView> {
  assertCan(ctx.actor, 'packages.manage')
  const kv = moduleKv(ctx)
  const [items, count, last] = await Promise.all([
    kv.get<Delivery[]>(DELIVERIES_KEY),
    kv.get<number>(THROTTLED_COUNT_KEY),
    kv.get<{ at: string }>(THROTTLED_LAST_KEY)
  ])
  return { items: items ?? [], throttled: { count: count ?? 0, at: last?.at ?? null } }
}

/** `errorForwarding.forward`: the settings as the admin set them, and `moduleFetch` under the `network` capability. */
export async function forward(ctx: ServiceContext, error: ReportedError): Promise<ErrorForwardAnswer> {
  // Core's 5 seconds started when it asked, before the settings are read.
  const deadline = Date.now() + REQUEST_TIMEOUT_MS
  // A repeat sent within the minute: answered as sent before anything is read, so a flood costs nothing (and core's
  // port does not send it either).
  if (repeatSentLately(error, sentLog, Date.now())) return 'sent'
  const settings = await getModuleSettings<ErrorForwardingSettingValues>(ctx, PLUGIN_NAME)
  return forwardWith(error, { settings, fetch: (url, init) => moduleFetch(ctx, url, init), deadline, onThrottled: retryAt => recordThrottled(ctx, retryAt), onDelivery: delivery => recordDelivery(ctx, delivery) })
}

/** The manifest's `health`: the settings checked as `healthOf` does. */
export const health: ModuleHealthCheck = async ctx => healthOf(await getModuleSettings<ErrorForwardingSettingValues>(ctx, PLUGIN_NAME))
