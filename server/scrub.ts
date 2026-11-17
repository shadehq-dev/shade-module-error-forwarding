import type { ReportedError } from '@shadestack/plugin-sdk/server'
import type { Rule } from '../shared/rules.ts'

/*
 * Scrubbing on top of core's (plan ER3): core has already taken out email and IP addresses, query strings, credentials
 * and tokens (decision 0019 point 11.6). Before an error leaves, the plugin also hides long numbers and ids (on by
 * default: phone numbers, citizen and customer numbers, IBANs, UUIDs) and the admin's own words, in the message and in
 * the stack's text; never in a stack's frames, whose addresses, lines and columns the error server needs. A rule may
 * drop the message, the stack or the request id altogether.
 */

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g
/** Six digits or more, optionally split by single spaces, dots or dashes, with an optional `+`: phone numbers, BSNs. */
const LONG_NUMBER = /\+?\d(?:[ .-]?\d){5,}/g
/** A stack's frame line: V8's `at …`, or Firefox's and Safari's `name@address:line:column`. */
const FRAME_LINE = /^\s*(?:at .+|[^\s@]*@\S+:\d+:\d+)\s*$/

export interface ExtraScrub {
  /** Hide long numbers, IBANs and UUIDs. */
  numbers: boolean
  /** Hide these texts, whatever their case. */
  words: readonly string[]
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** `text` with the extra patterns hidden. */
export function scrubText(text: string, extra: ExtraScrub): string {
  let out = text
  for (const word of extra.words) out = out.replace(new RegExp(escape(word), 'gi'), '[hidden]')
  if (extra.numbers) out = out.replace(UUID, '[id]').replace(IBAN, '[iban]').replace(LONG_NUMBER, '[number]')
  return out
}

/** A stack with its text scrubbed (or dropped, `dropText`) and its frames as they are. */
function scrubStack(stack: string, extra: ExtraScrub, dropText: boolean): string {
  const lines = stack.split('\n')
  return (dropText ? lines.filter(line => FRAME_LINE.test(line)) : lines.map(line => (FRAME_LINE.test(line) ? line : scrubText(line, extra)))).join('\n')
}

/**
 * The error as it may leave: the extra patterns hidden, then what the rule drops left out. A dropped message also
 * leaves the stack's text out (V8's first line repeats it).
 */
export function outgoingError(error: ReportedError, rule: Rule | null, extra: ExtraScrub): ReportedError {
  const stack = error.stack && !rule?.dropStack ? scrubStack(error.stack, extra, rule?.dropMessage ?? false) : null
  return {
    ...error,
    message: rule?.dropMessage ? '[dropped]' : scrubText(error.message, extra),
    stack: stack?.trim() ? stack : null,
    requestId: rule?.dropRequestId ? null : error.requestId
  }
}
