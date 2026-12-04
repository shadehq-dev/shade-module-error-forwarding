# Error forwarding

A SHADE module (`error-forwarding`): sends the errors SHADE stores to a self-hosted GlitchTip or Sentry the business picks,
with routing rules (decisions 0018 point 8 and 0018 points 11.5 and 11.6). Trusted modules only; one per instance. Off until
an admin turns it on, and silent until a server and a DSN are set.

## How it works

The manifest part `errorForwarding.forward(ctx, error)` is called by core for each stored error, with a 5 second limit.
It answers:

- `'sent'`: the error went to the server (a 2xx answer), the server is overloaded (429: not sent again, so the port
  does not add to the load), or it repeats an error group this process sent less than a minute ago (each group's
  repeats go at most once a minute; new and reopened errors always go, and the error log counts every one). Core
  sends nothing itself.
- `'kept'` (plan ER3, decision 0018 point 11.5 as amended on 17 November 2026): the admin's settings keep it in the
  instance: a browser's error while **Errors that browsers wrote** is *keep* (the default), or an error the matching
  rule's sample rate leaves out. Core sends nothing either; the error log has it.
- `'declined'`: a rule says "don't forward", no DSN is set for where the rules send it, or it is a browser's error left
  to core (*port*). Core's own port then sends it to `SHADE_ERROR_REPORTING_DSN` if that is set. This is the
  decided rule: the environment's DSN catches what the module does not send.
- a throw (any other status, a bad DSN, a refused address, a timeout): core sends it itself and logs a warning.

An error goes once: the request's time limit counts from when core asked (core's 5 seconds include reading the
settings), so the module's request has ended before core gives up and sends the error itself.

A DSN that is not a Sentry DSN, or not on its server's address, shows as the module's own health on the Modules page
(`health`, checked every 5 minutes): the settings form cannot check it when it is saved. Browser errors reach the module only with `SHADE_ERROR_REPORTING_SITE=true` (core's gate).

## Site builds (plan ER1)

A site error's report may name the site build it came from (`reportErrors({ release })`, core's `ReportedError.release`):
the event's release is then that build's, where SHADE's own errors carry `shade@<version>`. When the site's build is
done it posts its release to `POST /api/packages/error-forwarding/builds` (`auth: 'token'`, the action `build.report`:
only the site's build token; 30 a minute per token), with the build's start and end. On the server site errors go to (by
the rules), with the auth token, organisation and project of the **Site builds** settings, the module creates the release
(`POST /api/0/organizations/<org>/releases/`, 208 when it exists) and a deploy of it (`…/releases/<release>/deploys/`,
the server's word; in SHADE a build). A 404 or 405 to the deploy keeps the release only (a server without deploys).
Nothing is sent while site errors are off or not forwarded, or without a DSN, token, organisation or project; the answer
says which (`{ marked: false, skipped }`). A marked build is audited (`error-forwarding.build.mark`).

## Source maps (plan ER2)

Then the build sends each script with its source map, one pair a request, to `POST
/api/packages/error-forwarding/builds/source-maps` (the same token and action; 600 a minute per token): `{ release, path,
source, map }`, the path a built script's (`/_astro/index.B1c2.js`), the files gzipped and base64 (450 000 characters
each, within the API's 1 MB body; 20 MB unpacked). A map that is not version 3 is refused before anything is sent. To
the same server as the release marker (and nothing while that would send nothing), the pair goes as a release bundle,
the way sentry-cli sends one and both Sentry and GlitchTip take it: a stored ZIP (`server/zip.ts`, written here: Node has
no ZIP writer, and a stored archive needs only CRC-32) with `manifest.json` (the script as `~/<path>`, a
`minified_source` whose `Sourcemap` header names its map), cut into chunks of the server's size, each gzipped and named
by its SHA-1 (`GET` then `POST /api/0/organizations/<org>/chunk-upload/`; a chunk address on another origin is refused),
then `POST …/releases/<release>/assemble/` with the archive's checksum. GlitchTip has no `releases/<release>/files/`
upload. Not audited per file: the build's marker is.

A browser's error goes as `platform: 'javascript'`, each frame with its https address as `abs_path` (V8's stacks, and
Firefox's and Safari's `name@address:line:column`), which is how the server finds the script and applies its map.

## Settings

| Setting | Meaning |
| --- | --- |
| Default server: address, DSN | Where errors go unless a rule says otherwise. The DSN (`https://KEY@HOST/PROJECT`) is a secret and must be on the address' host. |
| Environment name | Optional; sent as the event's `environment`. |
| Errors that browsers wrote (`siteErrors`) | `keep` (default: `'kept'`, nothing leaves), `forward` (by the rules) or `port` (`'declined'`, to core's port). A value stored before ER3 counts as `keep`. |
| Other server: address, DSN | A second destination for rules. |
| Rules | Up to 20, in order. Each: `source` (`any`, `api`, `hook`, `job`, `sandbox`, `site`, `package`), optional `plugin` (a name), and `to` (`default`, `other`, `none`); then `sampleRate` (0–100 %, default 100: the rest are `'kept'`) and `dropMessage`, `dropStack`, `dropRequestId`. The first match wins; no match goes to the default, all of it. |
| Site builds: auth token, organisation, project | Where the site's builds are marked (above). The token (`project:releases`) is a secret. |
| Privacy: hide long numbers and ids, words to hide | On by default: numbers of six digits or more (with spaces, dots or dashes), IBANs and UUIDs become `[number:<digits>]`, `[iban]`, `[id]`, while ISO dates and times (years 1970–2099, real months and days, also `YYYYMMDD`) and Unix timestamps from 2001 to 2100 (10 or 13 digits starting with 1, not after a `+`) stay (plan ER3b); up to 20 words (3 characters or more, any case) become `[hidden]`. In the message and the stack's text, never its frames (`server/scrub.ts`). |

Why an address next to each DSN: the module's `network` capability is `{ hosts: [], fromSettings: ['server', 'otherServer'] }`
(beside `http`, for the build route). SHADE allows the origin of a named setting's current value (https, public addresses only) and refuses an address with a
key in it, so the DSN cannot be that setting. Nothing else can be called.

SHADE limits a module's calls to each host (120 a minute unless a module or an admin sets fewer; decision 0011 point 13). A send over the limit is refused at once: the module answers `'kept'` (the error stays in the instance's error log; core's own port does not send it either, or the limit would be bypassed) and records it in its kv (`throttled-sends`: the count in all; `last-throttled-send`: when), which is why the module has a `kv` capability. The Modules page shows the refused calls per host.

The kv also keeps the last 20 sends (`deliveries`, plan ER4): each try's outcome (`sent`, `failed` or `throttled`), destination, the error group's id and the error's type, never its message, with the server's status or the module's own reason. `recordDelivery` adds one with the kv's `ifUnchanged`, so two sends at once don't overwrite each other. The settings section **Sending** (`admin/DeliveriesSection.vue`, through `GET /api/packages/error-forwarding/deliveries`, admins only) shows when an error was last sent, failed and was refused, and the list as a `Timeline`.

## What is sent

One Sentry envelope with one `event` item, built here (no Sentry package), in the format of core's own sender: the
`ReportedError` fields (name, message, stack, source, module, request id, the site build's release or SHADE's
version), its level (SHADE's `error` or `warning` as the error server's level of the same name) and the environment
name. No user, request, server name or breadcrumbs. Before it is built, the module hides
the **Privacy** settings' patterns on top of core's scrubbing and leaves out what the matching rule drops (a dropped
message drops the stack's text too, keeping its frames).

## Privacy

Nothing is sent without a server and a DSN. The server receives error messages, so it must be the business's own or in the
EU, and the business must know of it (decision 0017).

## Code

`module.ts` (manifest), `shared/rules.ts` (rules), `shared/settings.ts` (the form), `server/forward.ts` (DSN, envelope,
the send, the once-a-minute repeats, the health check), `shared/builds.ts` (the build route's input), `server/builds.ts`
(the release marker), `shared/source-maps.ts` and `server/source-maps.ts` (the source maps), `server/zip.ts` (the
bundle's archive), `server/scrub.ts` (the extra scrubbing and dropped fields). Tests are in `test/`, mirroring those paths. `pnpm typecheck`, `pnpm test`;
`pnpm test:e2e` runs `e2e/error-forwarding.spec.ts` against SHADE's test instance with this module installed as a package
(its settings form: a destination kept with its DSN and release token encrypted and never shown again, a rule kept).
