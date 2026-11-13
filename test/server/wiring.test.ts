import { fileURLToPath } from 'node:url'
import { TEST_DATABASE_URL, testInstance, type TestInstance } from '@shadestack/plugin-sdk/testing'
import type { ReportedError } from '@shadestack/plugin-sdk/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import errorForwarding from '../../plugin.ts'
import { forward, health } from '../../server/forward.ts'

const error: ReportedError = { groupId: 'g', source: 'api', plugin: null, name: 'Error', message: 'boom', stack: null, requestId: null, version: '0.1.0', reported: 'server', occurrence: 'new' }
const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))

// The manifest part loads in SHADE's plugin loader, and `forward` reads its settings through the instance. The send
// itself is covered with a fake fetch (forward.test.ts) and core's `pluginFetch` rules by core's network tests.
describe.skipIf(!TEST_DATABASE_URL)('error forwarding in an instance', () => {
  let test: TestInstance
  beforeAll(async () => {
    test = await testInstance([errorForwarding], { pluginsDir, settings: { 'error-forwarding': { server: 'https://errors.example.test', siteErrors: false } } })
  })
  afterAll(async () => {
    await test.close()
  })

  it('loads as a manifest part in the plugin loader, and declines while no DSN is set', async () => {
    expect(await forward(test.ctx(null), error)).toBe('declined')
    // Nothing to check without a DSN: healthy.
    expect(await health(test.ctx(null), new AbortController().signal)).toEqual({ ok: true })
  })
})
