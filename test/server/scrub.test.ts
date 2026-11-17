import type { ReportedError } from '@shadestack/plugin-sdk/server'
import { describe, expect, it } from 'vitest'
import { outgoingError, scrubText } from '../../server/scrub.ts'
import type { Rule } from '../../shared/rules.ts'

const strict = { numbers: true, words: ['Voorbeeld'] }
const rule = (over: Partial<Rule>): Rule => ({ source: 'any', plugin: null, to: 'default', sampleRate: 100, dropMessage: false, dropStack: false, dropRequestId: false, ...over })
const browser: ReportedError = {
  groupId: 'g', source: 'site', level: 'error', plugin: null, name: 'TypeError', message: 'cart 123456 of voorbeeld', requestId: null, version: '0.1.0',
  release: 'site@1', reported: 'browser', occurrence: 'new',
  stack: 'TypeError: cart 123456 of voorbeeld\nadd@https://example.org/_astro/cart.js:1:204123\n@https://example.org/_astro/index.js:1:77'
}

describe('the extra scrubbing (plan ER3)', () => {
  it('hides long numbers in any common writing, IBANs, UUIDs and the admin\'s words; short numbers stay', () => {
    expect(scrubText('call 06-12345678 or +31 6 1234 5678, BSN 123.456.782, port 4321', strict)).toBe('call [number:10] or [number:11], BSN [number:9], port 4321')
    expect(scrubText('NL91 ABNA 0417 1643 00 and 7f3c2a1e-0b4d-4c5e-8f6a-1b2c3d4e5f60', strict)).toBe('[iban] and [id]')
    expect(scrubText('Bakkerij VOORBEELD', strict)).toBe('Bakkerij [hidden]')
    // A word with a pattern's characters is taken as text.
    expect(scrubText('a.b a+b', { numbers: false, words: ['a.b'] })).toBe('[hidden] a+b')
    expect(scrubText('order 1234567', { numbers: false, words: [] })).toBe('order 1234567')
  })

  // What a developer still sees on the error server, and what never leaves (plan ER3b).
  const cases: [string, string, string][] = [
    // Kept: when something happened.
    ['an ISO date', 'due 2026-11-17', 'due 2026-11-17'],
    ['an ISO timestamp in UTC', 'at 2026-11-17T10:15:00Z', 'at 2026-11-17T10:15:00Z'],
    ['an ISO timestamp with fractions and a zone', 'at 2026-11-17T10:15:00.250+01:00 then', 'at 2026-11-17T10:15:00.250+01:00 then'],
    ['a date with a time after a space', 'at 2026-11-17 10:15', 'at 2026-11-17 10:15'],
    ['a compact date', 'batch 20261117', 'batch 20261117'],
    ['the oldest year kept', 'since 1970-01-01', 'since 1970-01-01'],
    ['Unix seconds', 'expires 1731850000', 'expires 1731850000'],
    ['Unix milliseconds', 'at 1731850000123', 'at 1731850000123'],
    ['a date right after a short number', 'try 3 2026-11-17', 'try 3 2026-11-17'],
    ['a date beside a hidden number', 'order 123456789 on 2026-11-17', 'order [number:9] on 2026-11-17'],
    // Hidden, with how many digits it had.
    ['an invoice series', 'invoice 2026-0001', 'invoice [number:8]'],
    ['a mobile number with separators', 'call 06-12345678', 'call [number:10]'],
    ['a mobile number without', 'call 0612345678', 'call [number:10]'],
    ['an international number', 'call +31 6 12345678', 'call [number:11]'],
    ['an international number that looks like Unix seconds', 'call +1731850000', 'call [number:10]'],
    ['a BSN', 'bsn 123456782', 'bsn [number:9]'],
    ['a BSN with dots', 'bsn 123.456.782', 'bsn [number:9]'],
    ['a customer number of 9 digits', 'customer 204518873', 'customer [number:9]'],
    ['an IBAN', 'iban NL91ABNA0417164300', 'iban [iban]'],
    ['a UUID', 'id 0b5c2d8e-1f3a-4b6c-9d7e-2a1b3c4d5e6f', 'id [id]'],
    ['a date that does not exist', 'on 2026-02-30', 'on [number:8]'],
    ['a year before 1970', 'born 1956-04-02', 'born [number:8]'],
    ['a compact non-date', 'ref 20261341', 'ref [number:8]'],
    ['a date joined to more digits', 'ref 2026-11-17-0042', 'ref [number:12]'],
    ['ten digits not starting with 1', 'ref 2731850000', 'ref [number:10]'],
    ['Unix seconds before 2001', 'ref 0931850000', 'ref [number:10]'],
    ['Unix seconds joined to more digits', 'ref 1731850000 12', 'ref [number:12]'],
    ['twelve digits', 'ref 173185000012', 'ref [number:12]']
  ]
  for (const [what, text, expected] of cases) {
    it(`keeps dates and Unix timestamps, hides numbers by their length: ${what}`, () => {
      expect(scrubText(text, { numbers: true, words: [] })).toBe(expected)
    })
  }

  it('reads long runs of digits, separators and dates in linear time', () => {
    const runs = ['1'.repeat(200_000), '1-'.repeat(100_000), '2026-11-17 '.repeat(20_000), '1 '.repeat(100_000) + 'x', '+'.repeat(100_000) + '1']
    for (const run of runs) {
      const start = performance.now()
      scrubText(run, { numbers: true, words: [] })
      expect(performance.now() - start, run.slice(0, 12)).toBeLessThan(500)
    }
  })

  it('scrubs the stack\'s text and leaves its frames, Firefox\'s and Safari\'s too', () => {
    const out = outgoingError(browser, null, strict)
    expect(out.message).toBe('cart [number:6] of [hidden]')
    expect(out.stack).toBe('TypeError: cart [number:6] of [hidden]\nadd@https://example.org/_astro/cart.js:1:204123\n@https://example.org/_astro/index.js:1:77')
  })

  it('drops what the rule says: the message with the stack\'s text, the stack, the request id', () => {
    expect(outgoingError(browser, rule({ dropMessage: true }), strict)).toMatchObject({
      message: '[dropped]',
      stack: 'add@https://example.org/_astro/cart.js:1:204123\n@https://example.org/_astro/index.js:1:77'
    })
    expect(outgoingError(browser, rule({ dropStack: true }), strict).stack).toBeNull()
    expect(outgoingError({ ...browser, requestId: 'req-1' }, rule({ dropRequestId: true }), strict).requestId).toBeNull()
    // A stack that is only text, with the message dropped, goes as none.
    expect(outgoingError({ ...browser, stack: 'Error: x' }, rule({ dropMessage: true }), strict).stack).toBeNull()
  })
})
