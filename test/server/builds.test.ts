import { describe, expect, it } from 'vitest'
import { markBuildWith, type BuildMarkerSettings } from '../../server/builds.ts'
import { BuildMarkerInput } from '../../shared/builds.ts'

const DSN = 'https://abcdef0123456789@errors.example.org/7'
const OTHER = 'https://0123456789abcdef@other.example.net/9'
const marker = { release: 'site@2026-11-17.1', startedAt: '2026-11-17T10:00:00.000Z', finishedAt: '2026-11-17T10:02:00.000Z' }

function setup(settings: Partial<BuildMarkerSettings> = {}, statuses: number[] = [201, 201]) {
  const calls: { url: string, init: RequestInit }[] = []
  const answers = [...statuses]
  const deps = {
    settings: {
      server: 'https://errors.example.org', dsn: DSN, environment: '', siteErrors: 'forward' as const, otherServer: 'https://other.example.net', otherDsn: OTHER,
      rules: [], releaseToken: 'sntrys_token', organisation: 'shade', project: 'site', ...settings
    },
    fetch: async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response(null, { status: answers.shift() ?? 500 })
    }
  }
  return { deps, calls }
}
const bodyOf = (call: { init: RequestInit }) => JSON.parse(String(call.init.body)) as Record<string, unknown>

describe('the release marker of a site build (plan ER1)', () => {
  it('creates the release and its deploy on the server site errors go to, with the token and nothing else', async () => {
    const { deps, calls } = setup({ environment: 'production' })
    expect(await markBuildWith(marker, deps)).toEqual({ marked: true, deploy: 'created' })
    expect(calls.map(call => call.url)).toEqual([
      'https://errors.example.org/api/0/organizations/shade/releases/',
      'https://errors.example.org/api/0/organizations/shade/releases/site%402026-11-17.1/deploys/'
    ])
    expect(bodyOf(calls[0]!)).toEqual({ version: 'site@2026-11-17.1', projects: ['site'] })
    expect(bodyOf(calls[1]!)).toEqual({ environment: 'production', dateStarted: marker.startedAt, dateFinished: marker.finishedAt })
    for (const call of calls) {
      expect(call.init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { authorization: 'Bearer sntrys_token' } })
    }
  })

  it('follows the rules for site errors: the other server, or nowhere', async () => {
    const other = setup({ rules: [{ source: 'site', plugin: null, to: 'other', sampleRate: 100, dropMessage: false, dropStack: false, dropRequestId: false }] })
    await markBuildWith(marker, other.deps)
    expect(other.calls[0]!.url).toBe('https://other.example.net/api/0/organizations/shade/releases/')
    // A rule for another source does not apply.
    const api = setup({ rules: [{ source: 'api', plugin: null, to: 'none', sampleRate: 100, dropMessage: false, dropStack: false, dropRequestId: false }] })
    expect(await markBuildWith(marker, api.deps)).toMatchObject({ marked: true })
    const none = setup({ rules: [{ source: 'site', plugin: null, to: 'none', sampleRate: 100, dropMessage: false, dropStack: false, dropRequestId: false }] })
    expect(await markBuildWith(marker, none.deps)).toEqual({ marked: false, skipped: 'not-forwarded' })
    expect(none.calls).toEqual([])
  })

  it('sends nothing while site errors are off, or without a DSN, token, organisation or project', async () => {
    const cases: [Partial<BuildMarkerSettings>, string][] = [
      [{ siteErrors: 'keep' }, 'site-errors-off'],
      [{ dsn: '' }, 'no-dsn'],
      [{ releaseToken: '' }, 'no-release-settings'],
      [{ organisation: '' }, 'no-release-settings'],
      [{ project: 'Not A Slug' }, 'no-release-settings']
    ]
    for (const [settings, skipped] of cases) {
      const { deps, calls } = setup(settings)
      expect(await markBuildWith(marker, deps), skipped).toEqual({ marked: false, skipped })
      expect(calls).toEqual([])
    }
  })

  it('keeps the release on a server without deploys, and throws on any other refusal without the token', async () => {
    // 208: the release was there already.
    expect(await markBuildWith(marker, setup({}, [208, 404]).deps)).toEqual({ marked: true, deploy: 'unsupported' })
    expect(await markBuildWith(marker, setup({}, [201, 405]).deps)).toEqual({ marked: true, deploy: 'unsupported' })
    const refused = setup({}, [401])
    await expect(markBuildWith(marker, refused.deps)).rejects.toThrow('the error server answered 401 to the release')
    expect(refused.calls).toHaveLength(1)
    await expect(markBuildWith(marker, setup({}, [201, 500]).deps)).rejects.toThrow(/^the error server answered 500 to the deploy$/)
  })

  it('takes a release name and the build\'s times only', () => {
    expect(BuildMarkerInput.safeParse(marker).success).toBe(true)
    for (const release of ['site 1', 'site/1', '-x', 'x'.repeat(101), '']) {
      expect(BuildMarkerInput.safeParse({ ...marker, release }).success, release).toBe(false)
    }
    expect(BuildMarkerInput.safeParse({ ...marker, startedAt: 'yesterday' }).success).toBe(false)
  })
})
