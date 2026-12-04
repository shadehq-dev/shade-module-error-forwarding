/**
 * The module's last sends (plan ER4, in AP4): each try to send an error on, newest first, kept in its kv so the
 * settings show whether forwarding works. Only the outcome, the destination, the error group's id and the error's
 * type: never its message, which may hold what a visitor typed. A type, not an interface, so it is a kv value (JSON).
 */
export type Delivery = {
  /** When it was tried (ISO). */
  at: string
  /** `sent`: the server took it; `failed`: it answered otherwise, or could not be reached; `throttled`: SHADE refused the call over the module's limit. */
  outcome: 'sent' | 'failed' | 'throttled'
  destination: 'default' | 'other'
  /** The error group's id in SHADE's error log. */
  group: string
  /** The error's type (`TypeError`). */
  name: string
  /** The server's HTTP status, when it answered. */
  status: number | null
  /** Why it failed, in the module's own words (never the DSN). */
  reason: string | null
}

/** How many sends are kept. */
export const DELIVERIES_KEPT = 20

/** The log with `delivery` added: newest first, at most `DELIVERIES_KEPT`. */
export function withDelivery(log: readonly Delivery[] | null, delivery: Delivery): Delivery[] {
  return [delivery, ...(log ?? [])].slice(0, DELIVERIES_KEPT)
}

/** What the settings section reads: the last sends, and the sends SHADE refused over the limit in all. */
export interface DeliveriesView {
  items: Delivery[]
  throttled: { count: number, at: string | null }
}
