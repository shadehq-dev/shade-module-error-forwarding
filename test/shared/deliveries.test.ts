import { describe, expect, it } from 'vitest'
import { DELIVERIES_KEPT, withDelivery, type Delivery } from '../../shared/deliveries.ts'

const delivery = (n: number): Delivery => ({ at: new Date(Date.UTC(2026, 10, 19, 9, n)).toISOString(), outcome: 'sent', destination: 'default', group: `g${n}`, name: 'Error', status: 200, reason: null })

describe('the list of the last sends', () => {
  it('starts with the first, and keeps the newest first', () => {
    expect(withDelivery(null, delivery(1))).toEqual([delivery(1)])
    expect(withDelivery([delivery(1)], delivery(2)).map(item => item.group)).toEqual(['g2', 'g1'])
  })

  it('keeps no more than its 20, dropping the oldest', () => {
    let log: Delivery[] | null = null
    for (let n = 0; n < DELIVERIES_KEPT + 5; n++) log = withDelivery(log, delivery(n))
    expect(log).toHaveLength(DELIVERIES_KEPT)
    expect(log![0]!.group).toBe(`g${DELIVERIES_KEPT + 4}`)
    expect(log!.at(-1)!.group).toBe('g5')
  })
})
