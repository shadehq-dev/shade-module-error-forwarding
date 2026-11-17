import { fileURLToPath } from 'node:url'
import { TEST_DATABASE_URL, testInstance, type TestInstance } from '@shadestack/plugin-sdk/testing'
import { SYSTEM_ACTOR_ID, type ReportedError } from '@shadestack/plugin-sdk/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import errorForwarding from '../../plugin.ts'
import { markBuild } from '../../server/builds.ts'
import { forward, health } from '../../server/forward.ts'

const error: ReportedError = { groupId: 'g', source: 'api', plugin: null, name: 'Error', message: 'boom', stack: null, requestId: null, version: '0.1.0', release: null, reported: 'server', occurrence: 'new' }
const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))

// The manifest part loads in SHADE's plugin loader, and `forward` reads its settings through the instance. The send
// itself is covered with a fake fetch (forward.test.ts) and core's `pluginFetch` rules by core's network tests.
describe.skipIf(!TEST_DATABASE_URL)('error forwarding in an instance', () => {
  let test: TestInstance
  beforeAll(async () => {
    test = await testInstance([errorForwarding], { pluginsDir, settings: { 'error-forwarding': { server: 'https://errors.example.test', siteErrors: 'keep' } } })
  })
  afterAll(async () => {
    await test.close()
  })

  it('loads as a manifest part in the plugin loader, and declines while no DSN is set', async () => {
    expect(await forward(test.ctx(null), error)).toBe('declined')
    // Nothing to check without a DSN: healthy.
    expect(await health(test.ctx(null), new AbortController().signal)).toEqual({ ok: true })
  })

  it('takes a build\'s release marker only from who may report builds, and sends nothing while site errors are off', async () => {
    const marker = { release: 'site@2026-11-17.1', startedAt: '2026-11-17T10:00:00Z', finishedAt: '2026-11-17T10:02:00Z' }
    await expect(markBuild(test.ctx(null), marker)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    // Only the site's build token reports builds: not an admin.
    await expect(markBuild(test.ctx('admin'), marker)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const builder = test.ctx('editor', { extra: { actor: { id: SYSTEM_ACTOR_ID, role: 'editor', name: 'Site build', token: { kind: 'build', actions: [] } }, via: 'api' } })
    await expect(markBuild(builder, { ...marker, release: 'not a release' })).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(await markBuild(builder, marker)).toEqual({ marked: false, skipped: 'site-errors-off' })
  })
})
