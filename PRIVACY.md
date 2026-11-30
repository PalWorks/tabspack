# Privacy Policy

**Version 1.5, dated 2026-11-30. Applies to the TabsPack browser extension for Chrome, Edge and Firefox.**

This document is both the plain answer and the policy the browser stores require.

## The short version

TabsPack makes **one** kind of network request, and only if you ask it to: pressing Send in the Support pane or the Devices pane sends the message you wrote and read, to us. Your browser asks your permission the first time, and saying no is fine.

Everything else stays on your computer. Your tabs are never sent anywhere. Nothing you do in TabsPack leaves the machine unless you export a file and send that file somewhere yourself.

There is no account, no sign in, no sync, no telemetry, no crash reporting, no advertising, no tracking of any kind. Nothing is collected in the background, sold, shared or disclosed. The one thing we count is described under [Counted links](#counted-links): when you follow the link to our founding plan, or press its button, our server counts that one click by which link, where it came from and when, with no name, address or identifier.

## What the extension reads

To do its job, TabsPack reads the tabs you are viewing:

| Data | Why | Where it goes |
|---|---|---|
| Tab URL and title | They are the content of an export | Into a file you choose to save, or a snapshot in your browser's local extension storage |
| Tab position, pinned, active, muted and discarded state | To restore your session as it was | Same |
| Window position, size and state | To restore your layout | Same |
| Tab group title, colour and collapsed state | To restore your groups | Same |
| When you last looked at a tab, if your browser supplies it | To restore the same detail, and to tell you which tabs you have not opened in months so you can decide what to keep | Same. It is read on your machine and reported on your screen, and it is never sent anywhere |
| Favicon URL, optional and off by default for embedded icons | Shown in the preview | Same. Imported favicon URLs are never fetched |
| Your settings and snapshots | To remember your preferences and saved sessions | Your browser's local extension storage, on this machine only |
| The recovery copy and your recent sessions, **on from install, and you can turn them off**; automatic snapshots, **only if you turn them on** | So your tabs can be brought back after a crash, from one of your last five browser sessions, or from an earlier point in the day | Your browser's local extension storage, on this machine only. The recovery copy is one entry, replaced each time your tabs change. Recent sessions are the recovery copy as it stood when each of your last five browser sessions ended; the oldest is removed when a new one arrives. Automatic snapshots keep the newest ones and remove older automatic ones; a snapshot you saved or renamed yourself is never removed |
| The browser's recently closed list, **only when you open it** | To show you what you closed and reopen what you pick | Read on demand and never stored |

## What the extension never reads or stores

Cookies. Session tokens. Passwords. Authorization headers. Form contents. Page contents. Local storage or IndexedDB belonging to a website. Browsing history beyond the tabs currently open. Your identity in any form.

An exported file cannot be used to log in as you, anywhere. That is a deliberate property of the format, written into the specification as a requirement, not a side effect of the current implementation.

## Storage and retention

Settings and snapshots live in your browser's local extension storage on the machine where you created them. They are not synced across your devices. They stay until you delete them, remove the extension, or clear your browser data. Exported files are ordinary files on your disk, entirely under your control.

Uninstalling the extension removes its local storage. Files you have exported are not touched.

## Incognito and private windows

Private windows are excluded from exports by default. TabsPack cannot see them at all unless you explicitly allow the extension in incognito or private mode in your browser's own settings, and you also enable the option inside TabsPack.

## Permissions, and why each one exists

| Permission | Why it is needed |
|---|---|
| `tabs` | To read the URL and title of your open tabs. The extension cannot work without it |
| `storage` | To save your settings, your snapshots, the recovery copy and your recent sessions, and, if you turn them on, automatic snapshots, on this machine |
| `alarms` | To update the recovery copy about half a minute after your tabs change, and to take automatic snapshots on schedule when you have turned them on. With both off, nothing is scheduled |
| `downloads` | To write the export file you asked for |
| `tabGroups`, optional | Requested the first time you use a feature involving tab groups, and only then |
| `sessions`, optional | Requested only when you press Show recently closed, to read and reopen the browser's own list of what you closed |
| `https://tabspack-support.palworks.ai/*`, optional | Requested the first time you press Send in the Support pane or the Devices pane, and only then. It is the address that receives the message |

TabsPack asks for **no** host permission when you install it, so out of the box it cannot reach any address at all. The one it can ever be granted is `tabspack-support.palworks.ai`, it is granted by you at the moment you press Send, and you can take it back at any time in your browser's extension settings. TabsPack still cannot read or modify the content of any web page, ever.

## Children

TabsPack collects no data from anyone, of any age.

## The support form

TabsPack has a Support pane. It is the one place where anything you write is
meant to reach us, and the only place TabsPack uses the internet, so it is
worth being exact about how.

There are two ways to send, and you choose:

**Send** delivers the message to us directly. The first time, your browser asks
whether TabsPack may connect to `tabspack-support.palworks.ai`. If you agree, the
message is posted there and forwarded to our inbox. Nothing else goes with it:
no identifier, no account, no cookie, no counter, no record of you having used
the extension. We receive the message you wrote, and the address you typed if
you typed one.

**Use my email app** composes the same message and hands it to your own mail
client instead. TabsPack sends nothing and makes no request. This is also where
Send falls back to if you decline the permission, if you are offline, or if
anything else goes wrong, and if no mail app opens the message goes to your
clipboard and the page says so. A message is never lost to a failure.

What travels is what is on the screen and nothing else. If you leave the "include
which browser I am using" box ticked, five lines go with it, and they are shown
to you in full before you send: the TabsPack version, your browser and operating
system, whether the tab groups permission is granted, and two settings. Untick
it and they are not included.

**No address, title or count of your tabs is ever in a support message.** That is
enforced by a test, not by a promise.

## The Devices pane

TabsPack does not sync tabs between devices. The Devices pane says so, describes
what such a feature might look like, and asks whether you would want it: what
happened the last time you needed tabs from another machine, which devices and
browsers you use, how often, and whether a planned price of $29 a year would be
worth it.

Your answer leaves by exactly the same two routes as a support message, with the
same permission, the same fallback to your own mail app and the same rule: what
is sent is the preview on screen, shown to you in full before you send, and none
of it is about your tabs. It arrives in the same inbox.

## Counted links

After your answer has gone, the pane offers one link, to the founding plan on
our site. The link goes through `tabspack-support.palworks.ai`, which counts the
visit and forwards your browser to the page. The founding plan page has one
button, "Pay now", which charges nothing and is counted the same way.

Each count is one record of three things: which link (the founding plan, or Pay
now), where it was placed (in the extension, on our site, or in a post), and
when. It holds no name, no email address, no IP address, no browser details and
no identifier, so it cannot be tied to you or to another count. Records are kept
for 400 days. As with any website, Cloudflare sees the address your request
comes from in order to answer it; the counter does not store it.

Following the link is a click you make; TabsPack itself makes no request for it.

## Third parties

No analytics vendor, no advertising network, no tracker, no sub processor of
anything to do with your tabs. The extension contains no third party script,
font or remote resource: every byte a TabsPack page loads comes from the
package itself.

Two services carry a message you choose to send, and only that:

| | What it handles | What it never sees |
|---|---|---|
| Cloudflare Workers | Receives the message at `tabspack-support.palworks.ai` and passes it on. Keeps no copy and no log of the message. Counts each delivered message, and each followed founding plan link, by kind and time only, for 400 days | Anything about your tabs, your settings or your browsing |
| Resend | Delivers that message to our inbox as email | The same |

If you use the mail client route instead, neither is involved and TabsPack makes
no request at all.

Two addresses appear in the interface as links you can choose to click: the
maker's site, `palworks.ai`, at the foot of About, and, once TabsPack is
published, its listing on your browser's store. Clicking one navigates your
browser there, exactly as any other link would. Nothing is loaded from either by
any TabsPack page.

## Changes to this policy

If a future version ever changes what data is handled, this document changes in the same release, the version and date at the top change, and the change is listed in [CHANGELOG.md](CHANGELOG.md). A change that introduces or widens any network transmission requires a new decision record in [docs/DECISIONS.md](docs/DECISIONS.md) and is stated plainly in the store listing rather than buried here. Version 1.1 of this policy was such a change: see ADR-039, which explains why the support form gained a direct Send and what was given up for it. Version 1.2 adds a row to the table above, for the last-used time of a tab. It is not a new transmission and not a new collection: the value was always in an export, and 1.2 names it because the product now shows it to you. Version 1.3 adds automatic snapshots, the recovery copy and the recently closed list, with the `alarms` permission and the optional `sessions` permission. All of it stays on your machine: no new transmission. Version 1.4 turns the recovery copy on from install, and adds recent sessions, your last five browser sessions kept from it. Both stay on your machine, and one checkbox on the Snapshots pane turns both off: still no new transmission. Version 1.5 adds the Devices pane, which sends an answer you wrote by the same route as a support message, and counted links: following the founding plan link, or pressing Pay now on that page, is counted by link, source and time. No address, no identifier, no tab data. See ADR-050.

## Contact

Use the Support pane, or raise a question as a GitHub issue on this repository. For a security concern, follow [SECURITY.md](SECURITY.md) instead.
