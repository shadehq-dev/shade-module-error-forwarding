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
