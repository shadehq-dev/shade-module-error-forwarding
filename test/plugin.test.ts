import { fileURLToPath } from 'node:url'
import { checkPluginTexts, validatePlugin } from '@shadestack/plugin-sdk/testing'
import { describe, expect, it } from 'vitest'
import errorForwarding from '../plugin.ts'

describe('error forwarding manifest', () => {
  it('passes the loader checks, with the forwarding part and one network capability', () => {
    expect(() => validatePlugin(errorForwarding)).not.toThrow()
    expect(typeof errorForwarding.errorForwarding?.forward).toBe('function')
    expect(errorForwarding.capabilities).toEqual({ http: {}, network: { hosts: [], fromSettings: ['server', 'otherServer'] } })
    expect(errorForwarding.settings?.secrets).toEqual(['dsn', 'otherDsn', 'releaseToken'])
    // One route: the site build's release marker, with the build token.
    expect(errorForwarding.server?.routes?.map(route => [route.method, route.path, route.auth])).toEqual([['POST', '/builds', 'token']])
  })

  it('has its texts in English and Dutch', () => {
    expect(checkPluginTexts(errorForwarding, fileURLToPath(new URL('..', import.meta.url)))).toEqual([])
  })
})
