import * as z from 'zod'

/*
 * The routing rules (decision 0019 point 11.6): a short ordered list; the first rule that matches an error decides where
 * it goes. No rule matches: the default destination. Browser-safe: the settings form's choices and the checks.
 */

/** The `source` a rule matches: `any`, one of the error log's fixed sources, or `plugin` for every `plugin:<name>`. */
export const RULE_SOURCES = ['any', 'api', 'hook', 'job', 'sandbox', 'site', 'plugin'] as const
export type RuleSource = (typeof RULE_SOURCES)[number]

/** Where a matching error goes: the default destination, the other one, or nowhere (core's own sending decides). */
export const RULE_TARGETS = ['default', 'other', 'none'] as const
export type RuleTarget = (typeof RULE_TARGETS)[number]

/** A plugin's name as SHADE writes it. */
export const PLUGIN_NAME = /^[a-z][a-z0-9-]{0,62}$/

/** A form's empty value (null) as left out, so the default holds. */
const orDefault = <T extends z.ZodType>(schema: T) => z.preprocess(value => value ?? undefined, schema)

/**
 * One rule: both matches must hold when both are given; a rule with neither matches every error. What it sends (plan
 * ER3): a share of the matching errors (`sampleRate`, a percentage, all by default; the rest stay in the instance), and
 * without the fields it drops (the message, the stack, the request id).
 */
export const Rule = z.object({
  source: z.enum(RULE_SOURCES).default('any'),
  // The form sends an empty text for "no plugin".
  plugin: z.preprocess(value => (typeof value === 'string' && !value.trim() ? null : value), z.string().trim().regex(PLUGIN_NAME, 'A plugin name is lowercase letters, digits and hyphens').nullish().transform(value => value ?? null)),
  to: z.enum(RULE_TARGETS),
  sampleRate: orDefault(z.number().int().min(0).max(100).default(100)),
  dropMessage: orDefault(z.boolean().default(false)),
  dropStack: orDefault(z.boolean().default(false)),
  dropRequestId: orDefault(z.boolean().default(false))
})
export type Rule = z.infer<typeof Rule>

/** At most this many rules. */
export const MAX_RULES = 20

export const Rules = z.array(Rule).max(MAX_RULES)

/** The stored rules, or none when what is stored is not a list of valid rules (a bad list never sends an error astray). */
export function parseRules(value: unknown): Rule[] {
  const parsed = Rules.safeParse(value ?? [])
  return parsed.success ? parsed.data : []
}

/** The error fields a rule looks at. */
export interface Routable {
  source: string
  plugin: string | null
}

/** Whether the rule matches the error. A plugin's name is the error's `plugin`, or the name in its `plugin:<name>` source. */
export function ruleMatches(rule: Rule, error: Routable): boolean {
  if (rule.source === 'plugin' ? !error.source.startsWith('plugin:') : rule.source !== 'any' && rule.source !== error.source) return false
  if (rule.plugin) {
    const plugin = error.plugin ?? (error.source.startsWith('plugin:') ? error.source.slice('plugin:'.length) : null)
    if (plugin !== rule.plugin) return false
  }
  return true
}

/** The first rule that matches the error, or null: then it goes to the default destination, all of it. */
export function ruleFor(rules: readonly Rule[], error: Routable): Rule | null {
  return rules.find(rule => ruleMatches(rule, error)) ?? null
}

/** Where the first matching rule sends the error; `default` when none matches. */
export function routeOf(rules: readonly Rule[], error: Routable): RuleTarget {
  return ruleFor(rules, error)?.to ?? 'default'
}
