# Security Policy

## Reporting a vulnerability

Do not open a public issue. Report privately through GitHub Security Advisories on this repository, using the Report a vulnerability button on the Security tab.

Include what you found, how to reproduce it, and what an attacker could achieve. You will get an acknowledgement, and a fix or an explanation of why it is not a vulnerability. Please give a reasonable window before disclosing publicly. This is a small project with no security team, so timelines are best effort and stated honestly rather than promised.

## Supported versions

Pre release. Nothing is published to a store yet, so there is nothing deployed to patch. Once v1 ships, the latest published version on each store is the only supported one.

## The threat model

For everyone who does not sign in to sync, TabsPack has no account and makes no request except a support message the user sends, so the attack surface is narrow and specific. Sync (ADR-051, [docs/SYNC.md](docs/SYNC.md)), optional and off until sign-in, adds accounts, tokens, emailed codes and a server holding encrypted records; its rows are at the end of the table. Updated 2026-12-13T14:51:35+00:00.

### Table SE1: Threats and controls

| Threat | Why it matters | Control |
|---|---|---|
| A malicious `.tabspack.json` file | Files are shared by email and chat, so a user will open files from other people | Every file is treated as untrusted input. Parsed, validated against the schema, and never evaluated. No `eval`, no `Function`, no dynamic import of file content, no template rendering of file strings as HTML |
| Script injection through a title or a URL | A crafted title could carry markup into the preview or the placeholder page | All file derived strings are inserted as text nodes, never as HTML. The extension pages carry a restrictive `content_security_policy` with `script-src 'self'` and `object-src 'none'` |
| Being tricked into opening a dangerous URL | `javascript:` and `data:` URLs in a file could execute in a page context if opened | Those schemes are never opened programmatically. They are listed on the placeholder page as inert text, not as links |
| Favicon URLs used as a beacon | Fetching a `favIconUrl` from an imported file would leak that the file was opened, and to whom | Imported favicon URLs are never fetched during import. No remote resource is loaded by any extension page |
| Export leaking credentials | An export is shared far more casually than a password file | The format carries no cookies, tokens, headers, form values or storage contents. This is a format level MUST in `docs/SPEC.md` section 1 |
| A message from another extension or a page | An extension that answers messages can be asked to act by anything that can reach it | TabsPack registers no runtime message listener at all, and declares no `externally_connectable`. There is no message to send it |
| Permission creep | A wide permission turns a low risk extension into a high risk one | Four required permissions, `tabs`, `storage`, `downloads` and `alarms`, and a fifth on Chrome and Edge only, `favicon`, which reads the browser's own local icon cache at the extension's own address and makes no network request (ADR-055). No required host permission. Exactly two optional hosts, the support relay and the sync server, each asked for at the point of use; `tabGroups` and `sessions` are optional and requested at first use. Lint enforces the set, and any change needs an ADR |
| Supply chain | A compromised dependency would ship inside the extension | One runtime dependency, `webextension-polyfill`, vendored and reviewed. Development dependencies are pinned and a new one needs justification in the pull request |
| Remote code | Forbidden by store policy and a real risk | No remote script, no CDN, no hosted font. Everything is in the package |
| The requests the extension can make | Every outbound path is a path, and it is the thing a reviewer and a user will ask about | Exactly two files in `src/` may call `fetch`, `src/core/relay.ts` and `src/core/sync/transport.ts`, each to its own fixed origin, and a lint rule fails the build on any transport in any other file, on either file reaching the other's origin, and on `XMLHttpRequest`, `EventSource`, `WebSocket` or `importScripts` even in those two. The relay posts four fields to one fixed address, carries no identifier and nothing about the user's tabs, which two unit tests assert, and the browser's own optional-permission prompt gates it. Declining is handled. ADR-039. The sync transport is gated by its own prompt at Sign in, and sends only ciphertext and sign-in calls. ADR-051 |
| A support message carrying more than the user saw | A diagnostics blob is where tab data quietly ends up | The message sent is the message shown, in full, before Send is pressed. `core/support.ts` composes it and a test fails if an address, a title or a count ever reaches the body |
| The published schema address | A `$id` naming a domain nobody owns lets a third party become the authority on our format, in files already on other people's disks | The `$id` is on our own site, the site publishes the same bytes as the repository, and a lint rule fails the build if the address, the path or the bytes disagree. ADR-043 |
| Sync: tab data on a server | A database of everyone's open tabs is worth stealing | The server stores only AES-GCM ciphertext for records and device names, encrypted in the extension with a data key the server never sees. Each envelope is bound to account, device, key id and counter, so a swapped or replayed record fails to decrypt or is refused as a rollback. A record carries each tab's `openedAt` and `openedAtExact` when known, and no icon address or icon bytes (`data:` and remote `favIconUrl` values are stripped before encryption). ADR-051, ADR-055 |
| Sync: the data key is extractable | A device that syncs must be able to hand the data key to a new one, so it is stored in IndexedDB as an extractable `CryptoKey`. Script running in the extension's own origin could export it | The same trust boundary as the extension itself, which already holds every tab it syncs. The extension has no content scripts, no remote code and a `script-src 'self'` CSP, so nothing outside the package runs in that origin. The key never reaches the server unencrypted. The passphrase this replaced is gone, and with it the offline guessing surface: there is nothing to derive a key from. ADR-053 |
| Sync: a man in the middle of a join | A malicious server could hand the approving device its own public key in place of the new device's, and so receive the data key | Both devices show a 2 digit number derived from the new device's public key, and the person approves only when they match. A swapped key passes by chance 1 time in 100 per attempt, and every attempt is a request the person sees and can refuse with Not me. Join requests live 15 minutes, at most 5 may be pending per account and 30 created per account per hour. A grant is read once and then deleted, and it is bound to the account, the new device and the key, so it opens nowhere else. ADR-053 |
| Sync: account takeover by email code | Whoever reads the inbox can sign in | Codes are 6 digits, valid 10 minutes, at most 5 attempts, stored as a peppered SHA-256, and rate limited per email (1 a minute, 5 a day) and per IP (20 starts an hour), with a global daily mail cap. A takeover gets the encrypted records and nothing readable without the data key, which the attacker would also have to be approved to receive. Start fresh needs a fresh code, not just a token |
| Sync: stolen session token | A token in extension storage grants API access as that device | Tokens are 32 random bytes, stored on the server only as SHA-256, scoped to one device, which may write only its own record. Remove device revokes them from any other device; sign out deletes its own |
| Sync: enumeration and abuse of the sign-in endpoint | Probing which emails have accounts, or using the server to send mail | `/v1/auth/start` answers the same for known and unknown emails; the rate limits above and the daily mail cap bound what it can send, and past the cap it refuses rather than queues |
| Sync: storage abuse | An account used as free storage | 10 devices, 5 MB a record, 50 MB an account, and devices unseen for 180 days purged by a daily cron |
| Sync: a copy or move instruction as a weapon | A server, or a stolen token, could try to make a device open or close tabs | Instructions are sealed with the account's data key, kind `command`, bound by additional data to the account, the target device, the key and the instruction's id, so the server can neither read nor forge one, and a sealed instruction moved to another device fails to open. The target opens addresses asleep through the same URL scheme rules as an imported file, and closes a tab only when its address still sits where the instruction says. A move closes the source only after the target has marked the copy done and its own record holds the address (ADR-060). Caps: 256 KB an instruction, 200 pending a device, 14 days |
| Support: uploaded files | The relay is a public endpoint that now accepts files, the most dangerous input a public endpoint takes | Bodies over 36 MB are refused from `Content-Length` before reading. Each file's type is decided by its first bytes, in the extension and again in the relay, and must match what the extension declared; only PNG, JPEG, WebP, GIF, MP4 and WebM pass, so SVG, HTML and everything else are refused. At most 3 files, 10 MB an image, 20 MB a video, 25 MB together. Sender file names are never used: each becomes `attachment-N` with the extension of its real type. JPEG and PNG are parsed to strip location and camera metadata, and a file that will not parse is refused rather than sent unstripped. Nothing is stored. Rate limits and the fixed sender and recipient are unchanged (ADR-061) |

## Secrets

There are none, and this is checked rather than asserted.

No API key, no token, no signing credential belongs in this repository. Store publishing credentials live only in the maintainer's own machine and account and, if CI ever publishes, in repository secrets. Never in a file, never in a manifest, never in a commit.

The support relay's Resend key is not in a file anywhere either: it is set in Cloudflare with `wrangler secret put` and the worker reads it from the environment. The sync worker's Resend key and code pepper are Cloudflare secrets the same way. Both workers' deploy configurations are committed with `__PLACEHOLDER__` values, and a lint rule fails the build on any account, KV or database id appearing in either.

The source archive submitted to AMO is scanned before every release for credential shapes, private key headers and account ids, because that archive is the one artefact that contains the whole repository.

## Scope

In scope: the extension source, the format specification, the build pipeline, anything that could execute code from a file or leak browsing data off the machine.

Out of scope: vulnerabilities in the browsers themselves, and social engineering of a user into restoring a pack of URLs they should not visit. A pack of links is exactly as dangerous as a list of links, which is the risk it openly presents.
