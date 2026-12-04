import { defineModule } from '@shadestack/module-sdk/server'
import { markBuild } from './server/builds.ts'
import { forward, health, listDeliveries } from './server/forward.ts'
import { uploadSourceMap } from './server/source-maps.ts'
import { HOST_SETTINGS, SECRET_SETTINGS, SETTINGS_FIELDS } from './shared/settings.ts'

export * from './shared/builds.ts'
export * from './shared/rules.ts'
export * from './shared/settings.ts'
export * from './shared/source-maps.ts'

/**
 * Error forwarding: sends each error SHADE stores to a GlitchTip or Sentry the client picks, by routing rules
 * (decisions 0018 point 8 and 0018 points 11.5 and 11.6). It is a forwarding provider: it answers per error, and SHADE's own
 * error reporting (`SHADE_ERROR_REPORTING_DSN`) sends what it declines, or what fails, so an error goes once.
 */
export default defineModule({
  name: 'error-forwarding',
  version: '0.1.0',
  shade: '^0.1.0-next.0',
  description: 'Sends the errors SHADE stores to a GlitchTip or Sentry you choose, with rules for which go where.',
  // What it may do (SHADE decision 0011): call the servers whose addresses are in its settings, and take the site
  // build's release marker on its token route. Its kv holds the last 20 sends (outcome, destination, the error group's
  // id and type, never its message) and the count of sends SHADE refused over its limit of calls (decision 0011
  // point 13); it shows them in a settings section (adminPlaces). Nothing else; the servers are the client's to
  // choose, so no host is fixed here.
  capabilities: { http: {}, adminPlaces: {}, network: { hosts: [], fromSettings: [...HOST_SETTINGS] }, kv: { data: { purpose: 'The last 20 errors sent on (whether each went, to which server, its error group and type), how many were not sent because SHADE limits its calls to the error server, and when the last one was', personal: 'none' } } },

  settings: { fields: SETTINGS_FIELDS, secrets: [...SECRET_SETTINGS] },

  errorForwarding: { forward },

  server: {
    routes: [
      {
        // The settings' list of the last sends (plan ER4), for admins.
        method: 'GET',
        path: '/deliveries',
        handler: ctx => listDeliveries(ctx)
      },
      {
        // The site's build names its release when it is done (plan ER1), with the site's build token.
        method: 'POST',
        path: '/builds',
        auth: 'token',
        rateLimit: { limit: 30, windowMs: 60_000, key: 'token' },
        handler: (ctx, request) => markBuild(ctx, request.body)
      },
      {
        // Then each of its scripts with its source map (plan ER2): one script a request, so a build sends many.
        method: 'POST',
        path: '/builds/source-maps',
        auth: 'token',
        rateLimit: { limit: 600, windowMs: 60_000, key: 'token' },
        handler: (ctx, request) => uploadSourceMap(ctx, request.body)
      }
    ]
  },

  // A DSN that is not one, or not on its server, shows on the Modules page (the form cannot check it on save).
  health,

  admin: {
    locales: 'admin/locales',
    // Below the settings form: whether forwarding works, from its last sends (plan ER4).
    settings: [{ id: 'deliveries', label: 'errorForwarding.deliveries.title', file: 'admin/DeliveriesSection.vue' }]
  }
})
