# The TabsPack support relay

**Deployed and live.** `https://tabspack-support.palworks.ai/v1/support`, on the
Cloudflare account pinned in `wrangler.toml`, sending through Resend with a
send-only key scoped to the `palworks.ai` domain. Verified end to end on
2026-09-26: the shipped extension, in a real browser, reached it and the message
arrived in the inbox.

The Send button in TabsPack's Support pane posts to this worker, and this
worker sends the mail. The point of the indirection is the key: Resend's API
key lives here as a Cloudflare secret and never enters the extension package.

A key inside a published extension is a public key. Anyone can unzip it, read
it, and send mail as `@palworks.ai` until the domain is burned. No amount of
obfuscation changes that, because the code has to read it at runtime and so can
a person. See ADR-035 and ADR-039.

The extension keeps its mail client route as the fallback for every case this
worker cannot serve: permission declined, offline, rate limited, deployed
nowhere. A support message is never lost to a failure here.

## What it is made of

| | |
|---|---|
| Worker | `tabspack-support`, on the account pinned in `wrangler.toml` |
| Hostname | `tabspack-support.palworks.ai`, a Cloudflare custom domain created by `wrangler deploy` |
| Secret | `RESEND_API_KEY`, a Resend **sending_access** key scoped to the `palworks.ai` domain alone. It cannot read logs, list contacts or mint other keys |
| KV | `tabspack-support-counters`, id in `wrangler.toml`. Its own namespace rather than the shared `palworks-resend-quota`, whose key scheme belongs to another product |
| Rate limit | Cloudflare's own binding, roughly five a minute per IP |
| Uninstall feedback, T-729 | `POST /v1/feedback/uninstall` and `/opened`. D1 binding `FEEDBACK_DB` to the shared `palworks-feedback` database (id `FEEDBACK_D1_ID` in `.env`); optional secret `GCHAT_WEBHOOK_URL`. See "Uninstall feedback" below |
| Usage counts, T-728 | `POST /v1/events`. Secrets `POSTHOG_PROJECT_TOKEN` and `GA4_API_SECRET`, each optional; the variable `GA4_MEASUREMENT_ID = "G-7X7J3LR59W"` in `wrangler.toml`; its own rate limit binding `EVENTS_BURST`, about 60 a minute per IP. See "Usage counts" below |

The key is dedicated to TabsPack, not shared with the other palworks products.
If it ever has to be revoked, nothing else stops working.

**Not `support.palworks.ai`.** That looks like the obvious name and is already
a live worker belonging to another product on the same domain. Deploying over
it would have taken that product down. A hostname whose domain you own is not
a hostname that is free: make one request to it before you deploy.

## Redeploying

```
npm run relay:deploy          # from the repository root
npm run relay:check           # the same thing, --dry-run
```

**Not `wrangler deploy` directly.** The committed `wrangler.toml` has
placeholders where the Cloudflare account id and the KV namespace id would be.
Neither is a credential and Cloudflare treats both as safe to commit, but this
repository is public and there is no reason to publish which account anything
runs on. They live in `server/support-worker/.env`, which is not committed;
`scripts/deploy-relay.mjs` renders them in, deploys, and deletes the rendered
file whether or not the deploy worked. `scripts/lint.mjs` fails the build if a
real id ever appears in the committed config.

Copy `.env.example` to `.env` on a fresh checkout. The secret and the KV
namespace already exist on the account and survive every deploy.

### Rotating the key

```
resend api-keys create --name TabsPack-Support-Form \
  --permission sending_access --domain-id <the palworks.ai domain id>
npx wrangler secret put RESEND_API_KEY        # paste the new one
resend api-keys delete <the old id>           # only after a live check passes
```

### Check it after deploying

```
curl -i https://tabspack-support.palworks.ai/v1/support \
  -H 'content-type: application/json' \
  -d '{"subject":"deploy check","body":"Ignore this, it is a deploy check.","replyTo":""}'
```

And the T-725 shape, with a 1x1 GIF attached (replace the address with a real
one you can read):

```
curl -i https://tabspack-support.palworks.ai/v1/support \
  -H 'content-type: application/json' \
  -d '{"v":2,"subject":"deploy check","body":"Ignore this, it is a deploy check.","replyTo":"you@example.com","website":"","attachments":[{"mime":"image/gif","data":"R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"}]}'
```

The mail should arrive with `attachment-1.gif`.

`{"ok":true}` and a mail in the inbox. Anything else, the reason is in the body
and the detail is in `npx wrangler tail`.

**A 200 alone is not proof, and the client does not accept one.** It requires
this worker's own `{"ok":true}` body, because the first hostname chosen for
this relay was already live, serving a different product, and answering with
HTML. Check the body, never the status.

## If the address changes

`tabspack-support.palworks.ai` is written in four places and `npm run lint` fails the
build if they disagree, which is deliberate: a Send button pointing at a host
nobody deployed fails silently and nothing else would catch it.

| Where | What |
|---|---|
| `src/core/relay.ts` | `RELAY_ORIGIN`, the one the others are checked against |
| `manifest.chrome.json` | `optional_host_permissions` |
| `manifest.firefox.json` | `optional_host_permissions` |
| `wrangler.toml` | the route pattern |

## What it accepts

Updated 2026-12-14T20:07:48+00:00 for T-725 (ADR-061).

`POST /v1/support`, `application/json`, in one of two shapes. The worker tells
them apart by `v: 2` or an `attachments` field.

### Table W1: The 1.3 payload, still accepted

| Field | |
|---|---|
| `subject` | optional. Cleaned as in Table W3 |
| `body` | 10 to 8000 characters, sent as text and never as markup |
| `replyTo` | optional, used only if it has the shape of an address, newlines stripped |
| `website` | a honeypot. Always empty from the extension. Filled means a bot, and the worker answers as though it sent |

A 1.3 body over 16,000 bytes is refused with 413, as before.

### Table W2: The T-725 payload

| Field | |
|---|---|
| `v` | `2` |
| `subject` | required, not empty once cleaned (Table W3). The extension allows 1 to 120 characters |
| `body` | 10 to 8000 characters, as above |
| `replyTo` | **required**, the shape of an address, or 400 `reply address` |
| `website` | the honeypot, as above |
| `attachments` | `[{ mime, data }]`, 0 to 3 items, `data` in base64. Table W4 |

### Table W3: The subject

| Step | |
|---|---|
| Clean | control characters, line breaks and the Unicode line and paragraph separators become spaces; runs of space fold to one |
| Prefix | `[TabsPack] ` in front, once. A subject that already starts with it is not prefixed again |
| Cap | 200 characters at most, prefix included |
| Empty | a 1.3 message with no subject arrives as `[TabsPack] Support`; a T-725 message with none is refused with 400 `subject` |

### Table W4: Attachments

| Check | Refusal |
|---|---|
| `Content-Length` over 36 MB (36 x 1024 x 1024 bytes), judged before the body is read; a body without the header is measured once read | 413 `too long` |
| More than 3 | 413 `too many attachments` |
| `data` missing, not base64, or its length not a multiple of 4 | 400 `attachment encoding` |
| Type from the first bytes is not PNG, JPEG, WebP, GIF, MP4 (`ftyp` at offset 4) or WebM (EBML). SVG, HTML and everything else land here | 415 `attachment type` |
| `mime` sent is not the sniffed type | 415 `attachment mismatch` |
| An image over 10 MB, a video over 20 MB | 413 `attachment too large` |
| All together over 25 MB | 413 `attachments too large` |
| A JPEG or PNG that does not parse, so it cannot be stripped | 400 `attachment unreadable` |

The type is decided from the bytes the worker received, never from a name or
from what the sender claims, and the same table runs in the extension first
(`src/core/attachments.ts`); a unit test holds the two to the same answers. The
cheap checks (count, encoding, type of the first bytes, sizes read from the
base64 length) run before the rate limits; decoding and stripping run after
them, so a refused or rate limited request costs no decoding.

Metadata is stripped from JPEG and PNG:

- **JPEG**: segments are walked from start to end of image. APP1 to APP15 are dropped (EXIF with its GPS block, XMP, maker notes, Photoshop's IPTC) except APP2 (the ICC colour profile) and APP14 (Adobe's colour transform), which the picture needs to show the right colours. Comments (COM) are dropped. Anything after the end of image is dropped, which is where some phones append a second picture or a video.
- **PNG**: `tEXt`, `zTXt`, `iTXt`, `eXIf` and `tIME` are dropped. Every other chunk is copied byte for byte with its CRC, so the file stays valid. Anything after `IEND` is dropped.
- **WebP, GIF, MP4 and WebM go through unchanged**, metadata included. `docs/LIMITATIONS.md` records it.

Each file is attached to the Resend message as `attachment-N.<ext>`, N from 1
in the order sent and the extension from the sniffed type. The sender's file
name never reaches the worker. Nothing is written to KV or anywhere else: the
files exist in the request and in the email, and nowhere in between.

`from` and `to` are constants in the source. A caller cannot choose either, so
this endpoint cannot be used to send mail to anybody but us.

**CPU time.** Decoding and stripping a 10 MB JPEG and parsing a 35 MB JSON body
take far more than the 10 ms of CPU a Workers Free request is allowed
[Unverified: not measured on the deployed worker]. Before `npm run relay:deploy`
ships this, confirm the account is on Workers Paid, or measure a 25 MB send with
`npx wrangler tail` and look for `exceededCpu`.

## What defends it

The extension's origin is its own extension id, which differs per install, per
browser and per profile, so there is no origin list to allow and no referer
worth trusting. The endpoint is built to be safe when called by anyone.

| Layer | |
|---|---|
| One method, one path | anything else is 405 or 404 |
| JSON only | forces a preflight, so an HTML form on another site cannot reach it |
| Size caps | on the declared length (36 MB), the body, the subject, the reply address, and each attachment and all of them together |
| Type by bytes | an attachment's type is sniffed from its first bytes and must match what was declared; SVG, HTML and every other type are refused |
| Metadata stripped | location and camera data removed from JPEG and PNG before they are attached |
| Honeypot | a filled `website` is answered `ok` and dropped |
| Burst, per IP | roughly 5 a minute, from Cloudflare's rate limit binding. **Approximate**: measured with the limit set to 1, three got through before the fourth was refused, because the counter is eventually consistent. It is a brake on a flood, not a quota |
| Daily, per IP | 50, in KV. High on purpose: an office is one address |
| Daily, global | 500, in KV. This is the one that bounds the damage |
| Header hygiene | CR and LF stripped from every value that becomes a header |
| No state | no cookie, no session, nothing to read back, so permissive CORS grants an attacker exactly what curl already would |

Past the global cap the worker answers 429 and the extension quietly uses the
mail client instead, so the failure mode of an attack is a slower support
channel, not a lost message and not a bill.

Every cap is optional at runtime. A worker deployed without the rate limit
binding or without KV still sends; it is simply less defended. Failing open is
deliberate: a KV hiccup must not swallow a bug report.

## Usage counts (T-728, ADR-063)

Added 2026-12-15T07:48:23+00:00. **Not deployed yet**: the route ships with the next `npm run relay:deploy`, and forwards nothing until at least one of the two secrets is set.

The extension posts one batch at a time to `POST /v1/events`. The worker checks it against `EVENT_SCHEMA` (the same table as `EVENTS` in `src/core/analytics.ts`, tied by a unit test), answers 204 at once, and forwards through `ctx.waitUntil`:

### Table W5: The batch

| Field | Rule |
|---|---|
| `v` | `1` |
| `id` | A UUID, the install id |
| `ver` | `N.N.N` |
| `browser` | `chrome`, `edge`, `firefox` or `other` |
| `locale` | A language tag such as `en` or `pt-BR`, or `other` |
| `events` | 1 to 50 of `{ "name": <allowed>, "props": { <allowed key>: <allowed value> } }` |

Any other key at any level, an unknown event, property or value, a body over 12 KB or a content type other than JSON is refused whole (400, 413 or 415) and forwards nothing.

### Table W6: Where it goes

| Destination | Request | Never sent |
|---|---|---|
| PostHog, US | `POST https://us.i.posthog.com/batch/` with `api_key` from `POSTHOG_PROJECT_TOKEN`; per event `distinct_id` the install id, the props, `ext_version`, `browser`, `locale`, `$process_person_profile: false`, `$geoip_disable: true`, `$lib: "tabspack-relay"` | `$ip` or any header of the sender's; the request comes from Cloudflare |
| GA4 Measurement Protocol | `POST https://www.google-analytics.com/mp/collect?measurement_id=G-7X7J3LR59W&api_secret=…`, 25 events a request, `client_id` the install id, `non_personalized_ads: true` | `ip_override`, `user_id` |

Without `POSTHOG_PROJECT_TOKEN` PostHog is skipped; without `GA4_API_SECRET` Google is skipped. Either way the extension still gets its 204. Nothing is stored and nothing is retried.

### Deploying it

From the repository root, where there is no `wrangler.toml` to read placeholders from. Each command asks for the value at a prompt, so it never lands in shell history; pipe it from Bitwarden Secrets Manager instead if you prefer. [Unverified] These exact invocations were written for this change and have not been run.

```
export CLOUDFLARE_ACCOUNT_ID=<the id in server/support-worker/.env>
npx wrangler secret put POSTHOG_PROJECT_TOKEN --name tabspack-support   # the PostHog project API key, phc_…
npx wrangler secret put GA4_API_SECRET --name tabspack-support          # GA4 Admin, Data streams, G-7X7J3LR59W, Measurement Protocol API secrets
npm run relay:check                                                     # dry run: shows EVENTS_BURST and GA4_MEASUREMENT_ID
npm run relay:deploy
```

In PostHog, also turn on **Discard client IP data** in the project settings, as a second line behind the worker never sending one. In GA4, set data retention to the period the privacy policy states (at most 14 months).

### Check it after deploying

```
curl -i https://tabspack-support.palworks.ai/v1/events \
  -H 'content-type: application/json' \
  -d '{"v":1,"id":"00000000-0000-4000-8000-000000000000","ver":"1.3.0","browser":"chrome","locale":"en","events":[{"name":"popup_opened","props":{}}]}'
```

`204` with no body, then within a minute a `popup_opened` event in PostHog's activity view and in GA4 Realtime. A `400` names the field it refused. Add `"url":"x"` to the body to see the refusal.

## Uninstall feedback (T-729, ADR-064)

Added 2026-12-15T15:57:36+00:00. **Deployed 2026-12-15T16:10:09+00:00** (version c6fb982d), with `GCHAT_WEBHOOK_URL` set to the PalWorks feedback space shared with Gmail Labels as Tabs. The site's uninstall page posts here; the browser opens that page after TabsPack is removed.

### Table W7: Where an answer goes

| Answer | Kept | Told | PostHog |
|---|---|---|---|
| A reason, and a comment of at most 500 characters | A row in `palworks-feedback`, table `feedback`: product `tabspack`, kind `uninstall`, `category` the reason, `message` the words, `reply_to` the email, `extra` the context as JSON, `delivered` chat or none | One Google Chat message in thread `tabspack-uninstall`, at most 50 a day plus one closing line; with no webhook, nobody | `uninstall_reason`: reason, buckets, `has_comment`, `has_email` |
| A comment over 500 characters | The same row, `delivered` email or none | An email to support@ with the person's address as Reply-To, at most 30 a day | The same |
| Page opened, with a usage id | Nothing | Nobody | `uninstall_page_opened` |

Nothing falls back from Chat to email. Our rows older than 365 days are deleted on the next answer. At most 1000 rows a day; the shared `BURST` limit, keyed `fb:<ip>`.

### Deploying it

The database and its schema already exist: they belong to the PalWorks form relays (schema in the Gmail Labels as Tabs worker, `worker/schema/feedback.sql`, copied into `test/tools/palworks-feedback/` for the tests), so `relay:deploy` migrates nothing. Set the webhook once, piped and never printed, then deploy:

```
export CLOUDFLARE_ACCOUNT_ID=<the id in server/support-worker/.env>
npx wrangler secret put GCHAT_WEBHOOK_URL --name tabspack-support   # a Google Chat incoming webhook, https://chat.googleapis.com/v1/spaces/...
npx wrangler secret put HEALTH_WEBHOOK_URL --name tabspack-support  # optional: failures go to the "TP: System Health" Chat space, ADR-066
npm run relay:deploy
```

Since ADR-067 an answer is kept first and only then told, so with D1 down nothing is told and the page shows its error. Rows past a year are deleted on every answer and once a UTC day from the first usage-count batch (`dailyPurge`), because the account is at the Workers Free limit of five cron triggers. Health alerts were set on both workers and the relay redeployed on 2026-12-15T19:35:42+00:00 (version a5c53bcb).

### Reading the answers

```
npx wrangler d1 execute palworks-feedback --remote --command "SELECT created_at, category, message, reply_to, delivered, extra FROM feedback WHERE product='tabspack' AND kind='uninstall' ORDER BY created_at DESC LIMIT 50"
```

## Counted links (T-718, ADR-050)

Besides `POST /v1/support`, the worker answers one more kind of request:
`GET /v1/go/<event>?src=<source>`. It counts the click, then sends the person on
to the TabsPack site with a `302`. The redirect never depends on the count.

| Event | Counted as | Lands on |
|---|---|---|
| `founding` | `tabspack-demand/founding-view-<src>` | `https://palworks.github.io/tabspack/founding/` |
| `pay` | `tabspack-demand/pay-click-<src>` | `https://palworks.github.io/tabspack/founding-thanks/` |

- `src` is one of `ext`, `site` or `post`. Anything else is counted as `other`.
- A click whose request carries `Sec-Fetch-User: ?1` (a navigation the browser marks as the user's own) is counted as written. Anything else goes to the same kind with `-u` appended, so a browser that omits the header loses no clicks, and link-preview bots stay out of the verified bucket.
- What is stored is one key, `<product>/<kind>/<time>/<random>`, in the shared `palworks-feedback-log` namespace. There is no address, no user agent and no referrer. The product id is `tabspack-demand`, not `tabspack`, so the ops dashboard never shows a click as a form submission.
- The burst limit is keyed `go:<ip>`, apart from the support form's `<ip>`, so clicks can never use up the allowance a support message needs.
- Messages from the extension's Devices pane arrive on `POST /v1/support` as usual. They are counted as `tabspack/sync-interest` when the subject is exactly `TabsPack <version>: Tabs on all my devices` (`kindForSubject`), and as `support` otherwise.
- Totals over any period, beyond the dashboard's 30 days: `npm run relay:tally -- --since <YYYY-MM-DD>`.

## What it does not do

It does not log the message or its attachments, store them, or forward them
anywhere but the one inbox. It does not store usage counts or the sender's IP
address, and it forwards counts only to PostHog and GA4. It has no database. Nothing about anybody's tabs can reach it, because
nothing about them is in the payload, which `test/unit/relay.test.ts` and
`test/unit/support.test.ts` both check.
