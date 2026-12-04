import { describe, expect, it } from 'vitest'
import { parseRules, routeOf, Rule, Rules } from '../../shared/rules.ts'

const api = { source: 'api', plugin: null }
const hook = { source: 'hook', plugin: 'commerce' }
const broken = { source: 'package:website', plugin: 'website' }

describe('routing rules', () => {
  it('sends an error to the default when no rule matches, or there are no rules', () => {
    expect(routeOf([], api)).toBe('default')
    expect(routeOf(parseRules([{ source: 'job', to: 'none' }]), api)).toBe('default')
  })

  it('lets the first matching rule decide', () => {
    const rules = parseRules([
      { source: 'hook', plugin: 'commerce', to: 'other' },
      { source: 'hook', to: 'none' },
      { source: 'any', to: 'default' }
    ])
    expect(routeOf(rules, hook)).toBe('other')
    expect(routeOf(rules, { source: 'hook', plugin: 'website' })).toBe('none')
    expect(routeOf(rules, api)).toBe('default')
  })

  it('matches on the plugin alone, and a plugin source by the plugin in its name', () => {
    expect(routeOf(parseRules([{ plugin: 'commerce', to: 'none' }]), hook)).toBe('none')
    expect(routeOf(parseRules([{ source: 'package', to: 'other' }]), broken)).toBe('other')
    expect(routeOf(parseRules([{ source: 'package', to: 'other' }]), hook)).toBe('default')
    expect(routeOf(parseRules([{ plugin: 'website', to: 'none' }]), { source: 'package:website', plugin: null })).toBe('none')
  })

  it('takes an empty plugin text as no plugin, and refuses bad rules', () => {
    expect(Rule.parse({ source: 'any', plugin: '', to: 'none' }).plugin).toBeNull()
    expect(Rule.safeParse({ source: 'nowhere', to: 'none' }).success).toBe(false)
    expect(Rule.safeParse({ plugin: 'Not A InstalledModule', to: 'none' }).success).toBe(false)
    expect(Rule.safeParse({ to: 'elsewhere' }).success).toBe(false)
    expect(Rules.safeParse(Array.from({ length: 21 }, () => ({ to: 'none' }))).success).toBe(false)
  })

  it('treats a stored list that is not valid as no rules', () => {
    expect(parseRules('nope')).toEqual([])
    expect(parseRules([{ to: 'bad' }])).toEqual([])
    expect(parseRules(null)).toEqual([])
  })

  it('sends all of a rule’s errors, whole, unless it says otherwise; the form’s empty values count as unset (plan ER3)', () => {
    const whole = { source: 'api', plugin: null, to: 'default', sampleRate: 100, dropMessage: false, dropStack: false, dropRequestId: false }
    expect(parseRules([{ source: 'api', to: 'default' }])).toEqual([whole])
    expect(parseRules([{ source: 'api', plugin: '', to: 'default', sampleRate: null, dropMessage: null, dropStack: null, dropRequestId: null }])).toEqual([whole])
    expect(parseRules([{ ...whole, sampleRate: 10, dropStack: true }])).toEqual([{ ...whole, sampleRate: 10, dropStack: true }])
    for (const sampleRate of [-1, 101, 2.5]) expect(Rule.safeParse({ ...whole, sampleRate }).success, String(sampleRate)).toBe(false)
  })
})
