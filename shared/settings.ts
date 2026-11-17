import type { FieldDescriptor, InferSettings } from '@shadestack/plugin-sdk/shared'
import { MAX_RULES, RULE_SOURCES, RULE_TARGETS } from './rules.ts'

/**
 * What becomes of the errors browsers wrote (plan ER3): kept in the instance (the default: neither this plugin nor
 * SHADE's own reporting sends them), forwarded by the rules, or left to SHADE's own reporting.
 */
export const SITE_ERROR_MODES = ['keep', 'forward', 'port'] as const
export type SiteErrorMode = (typeof SITE_ERROR_MODES)[number]

/** At most this many words to hide. */
export const MAX_HIDDEN_WORDS = 20

/**
 * The plugin's settings (the Plugins page's form), in one constant: the manifest shows them, and the server reads them
 * typed (`ErrorForwardingSettingValues`) through SHADE's `getPluginSettings`.
 *
 * A destination is two settings: its DSN (a secret: it holds a key) and its server's address. The address is what the
 * `network` capability allows (`fromSettings`); SHADE refuses an address with a key in it, so the DSN cannot be it.
 * The DSN must be on that server. There are two destinations, the default and one other: a rule names one of them.
 * The site's builds (plan ER1) are marked on the server site errors go to, with an auth token, organisation and project
 * of that server.
 */
export const SETTINGS_FIELDS = [
  { kind: 'url', name: 'server', section: 'errorForwarding.settings.sections.default', label: 'errorForwarding.settings.server', help: 'errorForwarding.settings.serverHelp' },
  { kind: 'text', name: 'dsn', section: 'errorForwarding.settings.sections.default', label: 'errorForwarding.settings.dsn', help: 'errorForwarding.settings.dsnHelp', maxLength: 500 },
  { kind: 'text', name: 'environment', section: 'errorForwarding.settings.sections.default', label: 'errorForwarding.settings.environment', help: 'errorForwarding.settings.environmentHelp', maxLength: 64 },
  { kind: 'select', name: 'siteErrors', section: 'errorForwarding.settings.sections.default', label: 'errorForwarding.settings.siteErrors', help: 'errorForwarding.settings.siteErrorsHelp', required: true, defaultValue: 'keep', options: SITE_ERROR_MODES.map(value => ({ label: `errorForwarding.settings.siteErrorModes.${value}`, value })) },
  { kind: 'url', name: 'otherServer', section: 'errorForwarding.settings.sections.other', label: 'errorForwarding.settings.server', help: 'errorForwarding.settings.otherServerHelp' },
  { kind: 'text', name: 'otherDsn', section: 'errorForwarding.settings.sections.other', label: 'errorForwarding.settings.dsn', help: 'errorForwarding.settings.otherDsnHelp', maxLength: 500 },
  {
    kind: 'repeater',
    name: 'rules',
    section: 'errorForwarding.settings.sections.rules',
    label: 'errorForwarding.settings.rules',
    help: 'errorForwarding.settings.rulesHelp',
    max: MAX_RULES,
    itemLabel: 'to',
    addLabel: 'errorForwarding.settings.addRule',
    fields: [
      { kind: 'select', name: 'source', label: 'errorForwarding.settings.ruleSource', required: true, defaultValue: 'any', options: RULE_SOURCES.map(value => ({ label: `errorForwarding.settings.sources.${value}`, value })) },
      { kind: 'text', name: 'plugin', label: 'errorForwarding.settings.rulePlugin', help: 'errorForwarding.settings.rulePluginHelp', maxLength: 63 },
      { kind: 'select', name: 'to', label: 'errorForwarding.settings.ruleTo', required: true, defaultValue: 'default', options: RULE_TARGETS.map(value => ({ label: `errorForwarding.settings.targets.${value}`, value })) },
      { kind: 'number', name: 'sampleRate', label: 'errorForwarding.settings.sampleRate', help: 'errorForwarding.settings.sampleRateHelp', min: 0, max: 100, step: 1, defaultValue: 100 },
      { kind: 'toggle', name: 'dropMessage', label: 'errorForwarding.settings.dropMessage', help: 'errorForwarding.settings.dropMessageHelp', defaultValue: false },
      { kind: 'toggle', name: 'dropStack', label: 'errorForwarding.settings.dropStack', help: 'errorForwarding.settings.dropStackHelp', defaultValue: false },
      { kind: 'toggle', name: 'dropRequestId', label: 'errorForwarding.settings.dropRequestId', help: 'errorForwarding.settings.dropRequestIdHelp', defaultValue: false }
    ]
  },
  { kind: 'toggle', name: 'hideNumbers', section: 'errorForwarding.settings.sections.privacy', label: 'errorForwarding.settings.hideNumbers', help: 'errorForwarding.settings.hideNumbersHelp', defaultValue: true },
  {
    kind: 'repeater',
    name: 'hiddenWords',
    section: 'errorForwarding.settings.sections.privacy',
    label: 'errorForwarding.settings.hiddenWords',
    help: 'errorForwarding.settings.hiddenWordsHelp',
    max: MAX_HIDDEN_WORDS,
    itemLabel: 'word',
    addLabel: 'errorForwarding.settings.addHiddenWord',
    fields: [
      { kind: 'text', name: 'word', label: 'errorForwarding.settings.hiddenWord', required: true, maxLength: 100 }
    ]
  },
  { kind: 'text', name: 'releaseToken', section: 'errorForwarding.settings.sections.builds', label: 'errorForwarding.settings.releaseToken', help: 'errorForwarding.settings.releaseTokenHelp', maxLength: 200 },
  { kind: 'text', name: 'organisation', section: 'errorForwarding.settings.sections.builds', label: 'errorForwarding.settings.organisation', help: 'errorForwarding.settings.organisationHelp', maxLength: 50 },
  { kind: 'text', name: 'project', section: 'errorForwarding.settings.sections.builds', label: 'errorForwarding.settings.project', help: 'errorForwarding.settings.projectHelp', maxLength: 50 }
] as const satisfies readonly FieldDescriptor[]

/** The two DSNs and the release token hold keys: stored encrypted, never sent back to the browser. */
export const SECRET_SETTINGS = ['dsn', 'otherDsn', 'releaseToken'] as const

/** The settings whose address the plugin may call, read at every call. */
export const HOST_SETTINGS = ['server', 'otherServer'] as const

/** The settings' values as SHADE gives them: every field, a stored value that fits or else its default. */
export type ErrorForwardingSettingValues = InferSettings<typeof SETTINGS_FIELDS>
