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
/**
 * Six digits or more, optionally split by single spaces, dots or dashes, with an optional `+`: phone numbers, BSNs,
 * customer numbers, invoice series. Each step takes exactly one digit, so a long run of digits is read once.
 */
const LONG_NUMBER = /\+?\d(?:[ .-]?\d){5,}/g

/*
 * What stays readable, so a developer still knows when something happened (plan ER3b): dates and times as ISO 8601
 * writes them (`2026-11-17`, `2026-11-17T10:15:00.250+01:00`, `20261117`) with a year from 1970 to 2099 and a real
 * month and day, and Unix timestamps in seconds (10 digits) or milliseconds (13) from 2001 to 2100 that start with 1.
 * Each stands on its own: not joined to other digits by a space, dot or dash (an ISO date by a dot or dash), and not
 * after a `+` (a phone number's).
 * Bounded and without nested repeats, so none can backtrack far.
 */
const ALONE_BEFORE = String.raw`(?<![\d+])(?<!\d[ .-])`
const ALONE_AFTER = String.raw`(?!\d)(?![ .-]\d)`
// An ISO date's dashes set it apart from a number before it with a space, so only a dot or a dash joins it to one.
const ISO_DATE = new RegExp(String.raw`(?<![\d+])(?<!\d[.-])(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d{1,9})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?(?![\d:])(?![-.]\d)`, 'g')
const COMPACT_DATE = new RegExp(String.raw`${ALONE_BEFORE}(\d{4})(\d{2})(\d{2})${ALONE_AFTER}`, 'g')
const EPOCH = new RegExp(String.raw`${ALONE_BEFORE}1\d{9}(?:\d{3})?${ALONE_AFTER}`, 'g')
/** Unix seconds from 2001-01-01 up to 2100-01-01. */
const EPOCH_FROM = 978_307_200
const EPOCH_UNTIL = 4_102_444_800

/** Whether year, month and day (and a time, if there is one) make a real date from 1970 to 2099. */
function realDate(year: string, month: string, day: string, hour?: string, minute?: string, second?: string): boolean {
  const [y, m, d] = [Number(year), Number(month), Number(day)]
  if (y < 1970 || y > 2099 || m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return false
  return hour === undefined || (Number(hour) < 24 && Number(minute) < 60 && (second === undefined || Number(second) < 61))
}

/** Whether 10 digits are Unix seconds, or 13 milliseconds, from 2001 to 2100. */
function realEpoch(digits: string): boolean {
  const seconds = Number(digits.length === 13 ? digits.slice(0, 10) : digits)
  return seconds >= EPOCH_FROM && seconds < EPOCH_UNTIL
}

/**
 * Long numbers hidden as `[number:<digits>]` (how many digits it had, so a BSN shows apart from a long id), with dates,
 * times and Unix timestamps kept. They are set aside first, behind markers no pattern reads as a digit, so a number
 * beside them can't swallow them, and put back after.
 */
function hideNumbers(text: string): string {
  const kept: string[] = []
  const keep = (match: string) => `${kept.push(match) - 1}`.replace(/\d/g, digit => String.fromCharCode(0xe010 + Number(digit)))
  const aside = text
    .replace(ISO_DATE, (match, y: string, m: string, d: string, hh?: string, mm?: string, ss?: string) => (realDate(y, m, d, hh, mm, ss) ? keep(match) : match))
    .replace(COMPACT_DATE, (match, y: string, m: string, d: string) => (realDate(y, m, d) ? keep(match) : match))
    .replace(EPOCH, match => (realEpoch(match) ? keep(match) : match))
  const hidden = aside.replace(LONG_NUMBER, match => `[number:${match.replace(/\D/g, '').length}]`)
  return hidden.replace(/([-]+)/g, (_marker, index: string) => kept[Number([...index].map(char => char.charCodeAt(0) - 0xe010).join(''))]!)
}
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
  if (extra.numbers) out = hideNumbers(out.replace(UUID, '[id]').replace(IBAN, '[iban]'))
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
