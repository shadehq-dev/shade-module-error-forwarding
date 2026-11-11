import { fileURLToPath } from 'node:url'
import { checkPluginTexts, validatePlugin } from '@shadestack/plugin-sdk/testing'
import { describe, expect, it } from 'vitest'
import errorForwarding from '../plugin.ts'

describe('error forwarding manifest', () => {
  it('passes the loader checks, with the forwarding part and one network capability', () => {
    expect(() => validatePlugin(errorForwarding)).not.toThrow()
    expect(typeof errorForwarding.errorForwarding?.forward).toBe('function')
    expect(errorForwarding.capabilities).toEqual({ network: { hosts: [], fromSettings: ['server', 'otherServer'] } })
    expect(errorForwarding.settings?.secrets).toEqual(['dsn', 'otherDsn'])
  })

  it('has its texts in English and Dutch', () => {
    expect(checkPluginTexts(errorForwarding, fileURLToPath(new URL('..', import.meta.url)))).toEqual([])
  })
})
