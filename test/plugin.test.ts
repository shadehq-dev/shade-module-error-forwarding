import { fileURLToPath } from 'node:url'
import { checkPluginTexts, validatePlugin } from '@shadestack/plugin-sdk/testing'
import { describe, expect, it } from 'vitest'
import errorForwarding from '../plugin.ts'

describe('error forwarding manifest', () => {
  it('passes the loader checks, with the forwarding part and one network capability', () => {
    expect(() => validatePlugin(errorForwarding)).not.toThrow()
    expect(typeof errorForwarding.errorForwarding?.forward).toBe('function')
    expect(errorForwarding.capabilities).toMatchObject({ http: {}, network: { hosts: [], fromSettings: ['server', 'otherServer'] }, kv: { data: { personal: 'none' } } })
    expect(errorForwarding.settings?.secrets).toEqual(['dsn', 'otherDsn', 'releaseToken'])
    // The settings' last sends, in the admin's session; then two with the build token: the site build's release marker and its source maps.
    expect(errorForwarding.server?.routes?.map(route => [route.method, route.path, route.auth])).toEqual([['GET', '/deliveries', undefined], ['POST', '/builds', 'token'], ['POST', '/builds/source-maps', 'token']])
    expect(errorForwarding.admin?.settings?.map(section => section.file)).toEqual(['admin/DeliveriesSection.vue'])
  })

  it('has its texts in English and Dutch', () => {
    expect(checkPluginTexts(errorForwarding, fileURLToPath(new URL('..', import.meta.url)))).toEqual([])
  })
})
