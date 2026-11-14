# Error forwarding

A SHADE plugin (`error-forwarding`): sends the errors SHADE stores to a self-hosted GlitchTip or Sentry the client picks,
with routing rules (decisions 0019 point 8 and 0019 points 11.5 and 11.6). Trusted plugins only; one per instance. Off until
an admin turns it on, and silent until a server and a DSN are set.

## How it works

The manifest part `errorForwarding.forward(ctx, error)` is called by core for each stored error, with a 5 second limit.
It answers:

- `'sent'`: the error went to the server (a 2xx answer), the server is overloaded (429: not sent again, so the port
  does not add to the load), or it repeats an error group this process sent less than a minute ago (each group's
  repeats go at most once a minute; new and reopened errors always go, and the error log counts every one). Core
  sends nothing itself.
- `'declined'`: a rule says "don't forward", no DSN is set for where the rules send it, or it is a browser's error and
  the plugin's switch is off. Core's own port then sends it to `SHADE_ERROR_REPORTING_DSN` if that is set. This is the
  decided rule: the environment's DSN catches what the plugin does not send.
- a throw (any other status, a bad DSN, a refused address, a timeout): core sends it itself and logs a warning.

An error goes once: the request's time limit counts from when core asked (core's 5 seconds include reading the
settings), so the plugin's request has ended before core gives up and sends the error itself.

A DSN that is not a Sentry DSN, or not on its server's address, shows as the plugin's own health on the Plugins page
(`health`, checked every 5 minutes): the settings form cannot check it when it is saved. Browser errors reach the plugin only with `SHADE_ERROR_REPORTING_SITE=true` (core's gate).

## Settings

| Setting | Meaning |
| --- | --- |
| Default server: address, DSN | Where errors go unless a rule says otherwise. The DSN (`https://KEY@HOST/PROJECT`) is a secret and must be on the address' host. |
| Environment name | Optional; sent as the event's `environment`. |
| Forward errors that browsers wrote | Default off. |
| Other server: address, DSN | A second destination for rules. |
| Rules | Up to 20, in order. Each: `source` (`any`, `api`, `hook`, `job`, `sandbox`, `site`, `plugin`), optional `plugin` (a name), and `to` (`default`, `other`, `none`). The first match wins; no match goes to the default. |

Why an address next to each DSN: the plugin's `network` capability is `{ hosts: [], fromSettings: ['server', 'otherServer'] }`.
SHADE allows the origin of a named setting's current value (https, public addresses only) and refuses an address with a
key in it, so the DSN cannot be that setting. Nothing else can be called.

## What is sent

One Sentry envelope with one `event` item, built here (no Sentry package), in the format of core's own sender: the
`ReportedError` fields (name, message, stack, source, plugin, request id, SHADE's version as the release) and the
environment name. No user, request, server name or breadcrumbs.

## Privacy

Nothing is sent without a server and a DSN. The server receives error messages, so it must be the client's own or in the
EU, and the client must know of it (decision 0018).

## Code

`plugin.ts` (manifest), `shared/rules.ts` (rules), `shared/settings.ts` (the form), `server/forward.ts` (DSN, envelope,
the send, the once-a-minute repeats, the health check). Tests are in `test/`, mirroring those paths. `pnpm typecheck`, `pnpm test`;
`pnpm test:e2e` runs `e2e/error-forwarding.spec.ts` against SHADE's test instance with this plugin installed as a package
(its settings form: a destination kept with its DSN encrypted and never shown again, a rule kept).
