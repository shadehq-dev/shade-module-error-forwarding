<script setup lang="ts">
/**
 * Whether forwarding works (plan ER4), below the module's settings: when an error last went, last failed and was last
 * refused over SHADE's limit of calls, then the last 20 sends as a `Timeline`, newest first. Read through the module's
 * own route (admins only). Built from the admin patterns (decision 0012 point 16): `KeyValue` and `Timeline`.
 */
import type { ModuleSettingsProps } from '@shadestack/module-sdk/shared'
import type { DeliveriesView, Delivery } from '../shared/deliveries'

// Spelled out for the Vue compiler, which cannot follow the SDK's re-export; the annotation keeps it the SDK's shape.
const props: ModuleSettingsProps = defineProps<{ plugin: string }>()
const { t } = useI18n()

const { data, status, error, refresh } = await useFetch<DeliveriesView>(`/api/packages/${props.plugin}/deliveries`, {
  default: () => ({ items: [], throttled: { count: 0, at: null } })
})

/** The module's own reason (`the error server answered 502`) as a sentence. */
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`
const TONES = { sent: 'success', failed: 'error', throttled: 'warning' } as const
const lastOf = (outcome: Delivery['outcome']) => data.value.items.find(item => item.outcome === outcome)?.at ?? null
const summary = computed(() => [
  { key: 'sent', label: t('errorForwarding.deliveries.lastSent'), value: lastOf('sent') ? formatDate(lastOf('sent')!) : t('errorForwarding.deliveries.never') },
  { key: 'failed', label: t('errorForwarding.deliveries.lastFailed'), value: lastOf('failed') ? formatDate(lastOf('failed')!) : t('errorForwarding.deliveries.never') },
  {
    key: 'throttled',
    label: t('errorForwarding.deliveries.throttled'),
    value: data.value.throttled.count
      ? t('errorForwarding.deliveries.throttledCount', { count: data.value.throttled.count, at: data.value.throttled.at ? formatDate(data.value.throttled.at) : '' }, data.value.throttled.count)
      : t('errorForwarding.deliveries.never')
  }
])
const items = computed(() => data.value.items.map((delivery, index) => ({
  key: `${delivery.at}-${index}`,
  at: delivery.at,
  tone: TONES[delivery.outcome],
  title: t(`errorForwarding.deliveries.outcome.${delivery.outcome}`, { server: t(`errorForwarding.deliveries.server.${delivery.destination}`) }),
  by: delivery.name,
  detail: delivery.reason ? sentence(delivery.reason) : delivery.status ? t('errorForwarding.deliveries.answered', { status: delivery.status }) : undefined
})))
</script>

<template>
  <div class="flex flex-col gap-6 text-sm" data-testid="error-forwarding-deliveries">
    <ListError v-if="error" :error="error" @retry="refresh()" />
    <USkeleton v-else-if="status === 'pending'" class="h-24 w-full" />
    <template v-else>
      <KeyValue :items="summary" />
      <div class="flex flex-col gap-3">
        <SectionLabel as="h3">
          {{ t('errorForwarding.deliveries.latest') }}
        </SectionLabel>
        <Timeline :items="items" :empty="t('errorForwarding.deliveries.none')" />
      </div>
    </template>
  </div>
</template>
