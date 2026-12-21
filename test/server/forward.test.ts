import type { ReportedError } from '@shadestack/module-sdk/server'
import { describe, expect, it } from 'vitest'
import { OutboundFailure } from '@shadestack/module-sdk/server'
import type { Delivery } from '../../shared/deliveries.ts'
import { destinationProblem, forwardWith, healthOf, parseDsn, REPEAT_EVERY_MS, repeatSentLately, sentryEnvelope, sentryEvent, stackFrames, type ForwardDeps } from '../../server/forward.ts'

const error: ReportedError = {
  groupId: 'g1',
  source: 'hook',
  level: 'error',
  plugin: 'commerce',
  name: 'TypeError',
  message: 'x is not a function',
  stack: 'TypeError: x is not a function\n    at run (file:///app/a.ts:10:5)\n    at file:///app/b.ts:3:1',
  requestId: 'req-1',
  version: '0.1.0',
  release: null,
  reported: 'server',
  occurrence: 'new'
}
const DSN = 'https://abcdef0123456789@errors.example.org/7'
const OTHER = 'https://0123456789abcdef@other.example.net/9'
const NOW = new Date('2026-11-11T10:00:00Z')

function setup(settings: Partial<ForwardDeps['settings']> = {}, status = 200) {
  const calls: { url: string, init: RequestInit }[] = []
  const deps: ForwardDeps = {
    settings: { server: 'https://errors.example.org', dsn: DSN, environment: '', siteErrors: 'keep', otherServer: 'https://other.example.net', otherDsn: OTHER, rules: [], hideNumbers: true, hiddenWords: [], ...settings },
    fetch: async (url, init) => {
      calls.push({ url, init })
      return new Response(null, { status })
    },
    now: () => NOW
  }
  return { deps, calls }
}

describe('the DSN', () => {
  it('is taken apart like core\'s', () => {
    expect(parseDsn(DSN)).toEqual({ key: 'abcdef0123456789', origin: 'https://errors.example.org', envelopeUrl: 'https://errors.example.org/api/7/envelope/' })
    expect(parseDsn('https://abcdef0123456789@h.example/sentry/12')?.envelopeUrl).toBe('https://h.example/sentry/api/12/envelope/')
    for (const bad of ['', 'nope', 'http://abcdef0123456789@h.example/1', 'https://abcdef0123456789:secret@h.example/1', 'https://short@h.example/1', 'https://abcdef0123456789@h.example/x', 'https://abcdef0123456789@h.example/1?a=b']) expect(parseDsn(bad), bad).toBeNull()
  })

  it('must be on the server address', () => {
    const dsn = parseDsn(DSN)!
    expect(destinationProblem('https://errors.example.org', dsn)).toBeNull()
    expect(destinationProblem('https://other.example.net', dsn)).toMatch(/not on the server/)
    expect(destinationProblem('', dsn)).toMatch(/server address/)
  })
})

describe('the envelope', () => {
  it('has a header, an item header and the event, with the frames oldest first', () => {
    const event = sentryEvent(error, { eventId: 'e'.repeat(32), environment: 'production', now: NOW })
    const lines = sentryEnvelope(event, NOW).split('\n')
    expect(lines).toHaveLength(4)
    expect(JSON.parse(lines[0]!)).toEqual({ event_id: 'e'.repeat(32), sent_at: NOW.toISOString() })
    expect(JSON.parse(lines[1]!)).toEqual({ type: 'event' })
    expect(JSON.parse(lines[2]!)).toEqual({
      event_id: 'e'.repeat(32),
      timestamp: NOW.getTime() / 1000,
      platform: 'node',
      level: 'error',
      release: 'shade@0.1.0',
      environment: 'production',
      exception: { values: [{ type: 'TypeError', value: 'x is not a function', stacktrace: { frames: [
        { filename: 'file:///app/b.ts', lineno: 3, colno: 1 },
        { function: 'run', filename: 'file:///app/a.ts', lineno: 10, colno: 5 }
      ] } }] },
      tags: { source: 'hook', plugin: 'commerce', request_id: 'req-1' }
    })
  })

  it('carries the site build a site error names as its release, SHADE\'s version for the rest (plan ER1)', () => {
    const options = { eventId: 'e'.repeat(32), environment: null, now: NOW }
    expect(sentryEvent(error, options).release).toBe('shade@0.1.0')
    expect(sentryEvent({ ...error, source: 'site', plugin: null, reported: 'browser', release: 'site@2026-11-17.1' }, options).release).toBe('site@2026-11-17.1')
  })

  it('sends a browser\'s error as JavaScript with each script\'s address, so the server applies the site\'s source maps (plan ER2)', () => {
    const options = { eventId: 'e'.repeat(32), environment: null, now: NOW }
    const chrome = 'TypeError: x is undefined\n    at add (https://example.org/_astro/cart.B1c2.js:1:2041)\n    at https://example.org/_astro/index.D3e4.js:1:77'
    const event = sentryEvent({ ...error, source: 'site', plugin: null, reported: 'browser', release: 'site@1', stack: chrome }, options)
    expect(event.platform).toBe('javascript')
    expect((event.exception as { values: { stacktrace: unknown }[] }).values[0]!.stacktrace).toEqual({ frames: [
      { filename: 'https://example.org/_astro/index.D3e4.js', abs_path: 'https://example.org/_astro/index.D3e4.js', lineno: 1, colno: 77 },
      { function: 'add', filename: 'https://example.org/_astro/cart.B1c2.js', abs_path: 'https://example.org/_astro/cart.B1c2.js', lineno: 1, colno: 2041 }
    ] })
    // Firefox and Safari write their frames another way.
    expect(stackFrames('add@https://example.org/_astro/cart.js:1:2041\n@https://example.org/_astro/index.js:1:77\n', true)).toEqual([
      { filename: 'https://example.org/_astro/index.js', abs_path: 'https://example.org/_astro/index.js', lineno: 1, colno: 77 },
      { function: 'add', filename: 'https://example.org/_astro/cart.js', abs_path: 'https://example.org/_astro/cart.js', lineno: 1, colno: 2041 }
    ])
    // SHADE's own errors stay Node's, with no addresses taken for scripts.
    expect(sentryEvent(error, options).platform).toBe('node')
    expect(stackFrames('add@https://example.org/_astro/cart.js:1:2041')).toBeNull()
  })

  it('sends SHADE’s warning at the error server’s warning level', () => {
    expect(sentryEvent({ ...error, level: 'warning' }, { eventId: 'e', environment: null, now: NOW }).level).toBe('warning')
    expect(sentryEvent(error, { eventId: 'e', environment: null, now: NOW }).level).toBe('error')
  })

  it('sends a stack in another format as text, and holds nothing but the error\'s fields', () => {
    expect(stackFrames('a@b.js:1:2')).toBeNull()
    const event = sentryEvent({ ...error, stack: 'a@b.js:1:2', plugin: null, requestId: null }, { eventId: 'e', environment: null, now: NOW })
    expect(event.extra).toEqual({ stack: 'a@b.js:1:2' })
    expect(event.tags).toEqual({ source: 'hook' })
    expect(Object.keys(event).sort()).toEqual(['event_id', 'exception', 'extra', 'level', 'platform', 'release', 'tags', 'timestamp'])
  })
})

describe('forwarding an error', () => {
  it('posts one envelope to the DSN\'s envelope URL with the key in the auth header, and answers sent', async () => {
    const { deps, calls } = setup({ environment: 'production' })
    expect(await forwardWith(error, deps)).toBe('sent')
    expect(calls).toHaveLength(1)
    const { url, init } = calls[0]!
    expect(url).toBe('https://errors.example.org/api/7/envelope/')
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('manual')
    const headers = init.headers as Record<string, string>
    expect(headers['content-type']).toBe('application/x-sentry-envelope')
    expect(headers['x-sentry-auth']).toMatch(/^Sentry sentry_version=7, sentry_key=abcdef0123456789, sentry_client=shade-plugin-error-forwarding\//)
    const [header, item, event] = (init.body as string).trim().split('\n').map(line => JSON.parse(line))
    expect(item).toEqual({ type: 'event' })
    expect(header.event_id).toBe(event.event_id)
    expect(event.environment).toBe('production')
  })

  it('sends to the other server when a rule says so, and declines when a rule says not to forward', async () => {
    const { deps, calls } = setup({ rules: [{ source: 'hook', plugin: 'commerce', to: 'other', sampleRate: 100, dropMessage: false, dropStack: false, dropRequestId: false }, { source: 'hook', plugin: null, to: 'none', sampleRate: 100, dropMessage: false, dropStack: false, dropRequestId: false }] })
    expect(await forwardWith(error, deps)).toBe('sent')
    expect(calls[0]!.url).toBe('https://other.example.net/api/9/envelope/')
    expect((calls[0]!.init.headers as Record<string, string>)['x-sentry-auth']).toContain('sentry_key=0123456789abcdef')
    expect(await forwardWith({ ...error, plugin: 'website' }, deps)).toBe('declined')
    expect(calls).toHaveLength(1)
    expect(await forwardWith({ ...error, source: 'api', plugin: null }, deps)).toBe('sent')
    expect(calls[1]!.url).toBe('https://errors.example.org/api/7/envelope/')
  })

  it('declines when no DSN is set for where the error goes', async () => {
    const none = setup({ dsn: '' })
    expect(await forwardWith(error, none.deps)).toBe('declined')
    const noOther = setup({ otherDsn: '  ', rules: [{ source: 'any', plugin: null, to: 'other', sampleRate: 100, dropMessage: false, dropStack: false, dropRequestId: false }] })
    expect(await forwardWith(error, noOther.deps)).toBe('declined')
    expect(none.calls.length + noOther.calls.length).toBe(0)
  })

  it('keeps a browser\'s error in the instance by default; forwards it, or leaves it to core, when the admin says so (plan ER3)', async () => {
    const browser: ReportedError = { ...error, source: 'site', plugin: null, reported: 'browser' }
    const kept = setup()
    // Kept: core's port sends nothing either.
    expect(await forwardWith(browser, kept.deps)).toBe('kept')
    expect(await forwardWith(browser, setup({ siteErrors: 'port' }).deps)).toBe('declined')
    // A value stored before the switch had three ways (or none at all) keeps them too.
    expect(await forwardWith(browser, setup({ siteErrors: true as never }).deps)).toBe('kept')
    expect(await forwardWith(browser, setup({ siteErrors: null as never }).deps)).toBe('kept')
    expect(kept.calls).toHaveLength(0)
    const on = setup({ siteErrors: 'forward' })
    expect(await forwardWith(browser, on.deps)).toBe('sent')
    // SHADE's own errors are not affected.
    expect(await forwardWith(error, setup().deps)).toBe('sent')
  })

  it('sends the share of a rule\'s errors its sample rate says, and keeps the rest in the instance (plan ER3)', async () => {
    const rules = [{ source: 'hook' as const, plugin: null, to: 'default' as const, sampleRate: 25, dropMessage: false, dropStack: false, dropRequestId: false }]
    const answers: string[] = []
    for (const random of [0, 0.24, 0.25, 0.99]) {
      const { deps } = setup({ rules })
      answers.push(await forwardWith(error, { ...deps, random: () => random }))
    }
    expect(answers).toEqual(['sent', 'sent', 'kept', 'kept'])
    const none = setup({ rules: [{ ...rules[0]!, sampleRate: 0 }] })
    expect(await forwardWith(error, { ...none.deps, random: () => 0 })).toBe('kept')
    expect(none.calls).toHaveLength(0)
    // An error no rule matches goes, all of it.
    expect(await forwardWith({ ...error, source: 'api', plugin: null }, { ...setup({ rules }).deps, random: () => 0.99 })).toBe('sent')
  })

  it('hides long numbers, ids and the admin\'s words before the error leaves, and drops what a rule says (plan ER3)', async () => {
    const leaky: ReportedError = {
      ...error,
      message: 'Order 2026111734 for Bakkerij Voorbeeld failed: call +31 6 12345678, IBAN NL91ABNA0417164300, id 0b5c2d8e-1f3a-4b6c-9d7e-2a1b3c4d5e6f',
      stack: 'TypeError: Order 2026111734 for Bakkerij Voorbeeld failed\n    at save (file:///app/a.ts:123456:5)'
    }
    const strict = setup({ hiddenWords: [{ word: 'bakkerij voorbeeld' }, { word: 'ab' }] })
    await forwardWith(leaky, strict.deps)
    const event = JSON.parse(String(strict.calls[0]!.init.body).split('\n')[2]!) as { exception: { values: { value: string, stacktrace: { frames: { lineno: number }[] } }[] }, extra?: unknown }
    const value = event.exception.values[0]!.value
    expect(value).toBe('Order [number:10] for [hidden] failed: call [number:11], IBAN [iban], id [id]')
    // The frames keep their lines and columns, which the error server needs.
    expect(event.exception.values[0]!.stacktrace.frames[0]!.lineno).toBe(123456)
    for (const secret of ['2026111734', 'Bakkerij', '12345678', 'NL91', '0b5c2d8e']) expect(String(strict.calls[0]!.init.body)).not.toContain(secret)
    // Words under 3 characters are not hidden (they would hide too much).
    expect(value).toContain('failed')

    const off = setup({ hideNumbers: false })
    await forwardWith(leaky, off.deps)
    expect(String(off.calls[0]!.init.body)).toContain('2026111734')

    const rules = [{ source: 'any' as const, plugin: null, to: 'default' as const, sampleRate: 100, dropMessage: true, dropStack: false, dropRequestId: true }]
    const dropped = setup({ rules })
    await forwardWith(leaky, dropped.deps)
    const body = String(dropped.calls[0]!.init.body)
    expect(body).toContain('"value":"[dropped]"')
    expect(body).not.toContain('Order')
    expect(body).not.toContain('req-1')
    expect(body).toContain('"lineno":123456')
    const noStack = setup({ rules: [{ ...rules[0]!, dropMessage: false, dropRequestId: false, dropStack: true }] })
    await forwardWith(error, noStack.deps)
    expect(String(noStack.calls[0]!.init.body)).not.toContain('stacktrace')
  })

  it('throws on a status that is not 2xx, so core sends the error itself', async () => {
    for (const status of [301, 400, 500]) await expect(forwardWith(error, setup({}, status).deps)).rejects.toThrow(String(status))
  })

  it('throws, without repeating the key, on a DSN that is bad or not on its server', async () => {
    const bad = await forwardWith(error, setup({ dsn: 'https://abcdef0123456789@' }).deps).catch((failure: Error) => failure)
    expect(bad).toBeInstanceOf(Error)
    expect(String(bad)).not.toContain('abcdef0123456789')
    await expect(forwardWith(error, setup({ server: 'https://elsewhere.example.org' }).deps)).rejects.toThrow(/not on the server/)
    await expect(forwardWith(error, setup({ server: '' }).deps)).rejects.toThrow(/server address/)
  })

  it('answers sent on 429, so core does not send the error again while the server is overloaded', async () => {
    const { deps, calls } = setup({}, 429)
    expect(await forwardWith(error, deps)).toBe('sent')
    expect(calls).toHaveLength(1)
  })

  it('sends a repeat of an error group at most once a minute; new and reopened ones always', async () => {
    const sent = new Map<string, number>()
    const { deps, calls } = setup()
    const at = Date.parse('2026-11-11T10:00:00Z')
    const repeat = { ...error, occurrence: 'repeat' as const }
    for (const [offset, occurrence] of [[0, 'repeat'], [1000, 'repeat'], [2000, 'repeat'], [3000, 'new'], [4000, 'reopened']] as const) {
      const now = at + offset
      if (!repeatSentLately({ ...repeat, occurrence }, sent, now)) await forwardWith({ ...repeat, occurrence }, { ...deps, sent, clock: () => now })
    }
    // The first repeat, then the new and the reopened one: the two repeats within the minute were left out.
    expect(calls).toHaveLength(3)
    expect(repeatSentLately(repeat, sent, at + 4000 + REPEAT_EVERY_MS - 1)).toBe(true)
    expect(repeatSentLately(repeat, sent, at + 4000 + REPEAT_EVERY_MS)).toBe(false)
    // Another group's repeat is its own.
    expect(repeatSentLately({ ...repeat, groupId: 'g2' }, sent, at + 1000)).toBe(false)
  })

  it('times the request from when core asked, so it never outlives the limit of core and goes twice', async () => {
    const { deps } = setup()
    let signal: AbortSignal | undefined
    // Core asked 4.4 s ago (a slow settings read): 100 ms are left of the module's 4.5 s.
    const deadline = Date.now() + 100
    await forwardWith(error, { ...deps, deadline, fetch: async (_url, init) => {
      signal = init.signal ?? undefined
      await new Promise(resolve => setTimeout(resolve, 300))
      return new Response(null, { status: 200 })
    } })
    expect(signal?.aborted).toBe(true)
    // Past the deadline already: nothing is sent at all.
    const late = setup()
    await expect(forwardWith(error, { ...late.deps, deadline: Date.now() - 1 })).rejects.toThrow(/no time left/)
    expect(late.calls).toHaveLength(0)
  })

  it('reports a bad DSN, or one not on its server, as the health of the plugin, without repeating the key', () => {
    const base = setup().deps.settings
    expect(healthOf(base)).toEqual({ ok: true })
    expect(healthOf({ ...base, dsn: '', otherDsn: '' })).toEqual({ ok: true })
    const bad = healthOf({ ...base, dsn: 'http://abcdef0123456789@errors.example.org/7' })
    expect(bad).toEqual({ ok: false, note: expect.stringMatching(/default destination's DSN is not a Sentry DSN/) })
    expect(JSON.stringify(bad)).not.toContain('abcdef0123456789')
    expect(healthOf({ ...base, otherServer: 'https://elsewhere.example.org' })).toEqual({ ok: false, note: expect.stringMatching(/other destination: the DSN is not on the server address/) })
  })

  it('lets a failing fetch (a refused host, a timeout) reach core as a throw', async () => {
    const { deps } = setup()
    await expect(forwardWith(error, { ...deps, fetch: async () => { throw new Error('refused') } })).rejects.toThrow('refused')
  })
})

describe('a send SHADE refused over its limit (decision 0011 point 13)', () => {
  it("is recorded and kept in the instance, never retried by core's own port and never an error", async () => {
    const { deps } = setup()
    const recorded: (number | null)[] = []
    const retryAt = Date.now() + 30_000
    const answer = await forwardWith(error, {
      ...deps,
      fetch: async () => {
        throw new OutboundFailure('throttled', 'errors.example.org', undefined, retryAt)
      },
      onThrottled: at => void recorded.push(at)
    })
    expect(answer).toBe('kept')
    expect(recorded).toEqual([retryAt])
  })

  it('does not hide any other failure: a connection that failed still throws, so core sends the error itself', async () => {
    const { deps } = setup()
    await expect(forwardWith(error, {
      ...deps,
      fetch: async () => {
        throw new OutboundFailure('connection', 'errors.example.org')
      },
      onThrottled: () => {
        throw new Error('not recorded')
      }
    })).rejects.toMatchObject({ reason: 'connection' })
  })
})

describe('the last sends, for the settings (plan ER4)', () => {
  /** Forwards one error and returns what it told `onDelivery`. */
  async function delivered(overrides: Partial<ForwardDeps>, status = 200, settings: Partial<ForwardDeps['settings']> = {}) {
    const { deps } = setup(settings, status)
    const seen: Delivery[] = []
    try {
      await forwardWith({ ...error, groupId: `g-${Math.random()}` }, { ...deps, ...overrides, onDelivery: delivery => void seen.push(delivery) })
    } catch (error) {
      // `forwardWith` throws after recording a failed delivery; an error before any delivery is recorded is a bug.
      if (seen.length === 0) throw error
    }
    return seen
  }

  it('tells each try with its outcome, destination, the group and the error\'s type, never its message', async () => {
    const [sent] = await delivered({})
    expect(sent).toMatchObject({ outcome: 'sent', destination: 'default', name: 'TypeError', status: 200, reason: null })
    expect(JSON.stringify(sent)).not.toContain('x is not a function')
    expect(await delivered({}, 500)).toEqual([expect.objectContaining({ outcome: 'failed', status: 500, reason: 'the error server answered 500' })])
    const throttled = await delivered({ fetch: async () => {
      throw new OutboundFailure('throttled', 'errors.example.org', undefined, null)
    } })
    expect(throttled).toEqual([expect.objectContaining({ outcome: 'throttled', status: null })])
  })

  it('tells a server that could not be reached by the failure\'s type only, and a bad DSN without its key', async () => {
    const [unreachable] = await delivered({ fetch: async () => {
      throw new OutboundFailure('connection', 'errors.example.org')
    } })
    expect(unreachable).toMatchObject({ outcome: 'failed', reason: 'the error server could not be reached (OutboundFailure)' })
    const [bad] = await delivered({}, 200, { dsn: 'https://abcdef0123456789@' })
    expect(bad).toMatchObject({ outcome: 'failed' })
    expect(bad!.reason).not.toContain('abcdef0123456789')
  })

  it('tells nothing for an error it does not send: declined, or kept by the rules', async () => {
    expect(await delivered({}, 200, { dsn: '' })).toEqual([])
    expect(await delivered({}, 200, { rules: [{ source: 'hook', plugin: null, to: 'none', sampleRate: 100, dropMessage: false, dropStack: false, dropRequestId: false }] })).toEqual([])
  })
})
