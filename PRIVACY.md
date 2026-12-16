# Privacy Policy

**Version 1.12, dated 2026-12-16 (updated 2026-12-16T18:37:24+00:00). Applies to the TabsPack browser extension for Chrome, Edge and Firefox, and to the TabsPack website.**

This document is both the plain answer and the policy the browser stores require.

## The short version

TabsPack makes network requests in three cases:

1. **Support.** Pressing Send on the Support page sends the subject, message and email address you typed, and any screenshots or recording you attached, to us.
2. **Sync, optional and off until you sign in.** If you sign in to sync, TabsPack uploads an encrypted copy of this browser's open tabs and downloads the encrypted copies of your other devices. They are encrypted on your device with a key that only your own devices hold, so our server cannot read your tabs. There is no passphrase to remember. See [Sync](#sync).
3. **Anonymous usage counts, which you can switch off.** TabsPack counts which features are used, such as "a session was saved" or "the popup was opened", with a random number that identifies this installation and nothing else. **On Chrome and Edge this is on until you turn it off; on Firefox it is off until you turn it on**, and Firefox asks you first. Counts never include an address, a title, a site, an email address, an account, a device or profile name, or anything you typed. See [Anonymous usage counts](#anonymous-usage-counts).

When you remove TabsPack, your browser opens a page on our website that asks why; see [When you remove TabsPack](#when-you-remove-tabspack).

Your browser asks your permission the first time for support and for sync, and saying no is fine. Usage counts ask for no permission on Chrome and Edge and have a switch in Settings, under Privacy.

If you do not sign in to sync, your tabs are never sent anywhere, and nothing you do in TabsPack leaves the machine unless you export a file and send that file somewhere yourself.

There is no crash reporting, no advertising and no tracking across sites. The only account is the optional sync account, and it needs nothing but an email address. Apart from the usage counts described below, which you can switch off, nothing is collected in the background. Nothing is sold, and nothing is shared or disclosed except to the services named under [Third parties](#third-parties). The extension links no counted address; see [Counted links](#counted-links) for what that used to mean.

## What the extension reads

To do its job, TabsPack reads the tabs you are viewing:

| Data | Why | Where it goes |
|---|---|---|
| Tab URL and title | They are the content of an export | Into a file you choose to save, or a snapshot in your browser's local extension storage |
| Tab position, pinned, active, muted and discarded state | To restore your session as it was | Same |
| Window position, size and state | To restore your layout | Same |
| Tab group title, colour and collapsed state | To restore your groups | Same |
| When you last looked at a tab, if your browser supplies it | To restore the same detail, and to tell you which tabs you have not opened in months so you can decide what to keep | Same. It is read on your machine and reported on your screen, and it is never sent anywhere |
| When each open tab was opened, as far as TabsPack knows. Browsers do not say, so the extension keeps a small note in its local storage while it runs: for each open tab, the time it first saw it, whether that is exact, and its address. A tab already open when TabsPack was installed or updated is marked "at least" | To show how long a tab has been open, on the Sessions page and in the popup's device list | The note stays on this machine. The time (not the note) is also written into the files you export, your snapshots, the recovery copy and, encrypted, the sync copy of your tabs |
| Favicon URL, optional and off by default for embedded icons | Kept in an export when you choose to | Same. Imported favicon URLs are never fetched. Favicon addresses are no longer put in the sync copy of your tabs |
| The icon of a tab on another device, on Chrome and Edge | Shown next to the tab on the Sessions page | Read from the browser's own local icon cache, through the `favicon` permission, at the extension's own address. Nothing is fetched from the internet and no site is contacted. Firefox, and tabs the cache has no icon for, show a letter instead |
| Your settings and saved sessions | To remember your preferences and saved sessions | Your browser's local extension storage, on this machine only |
| Your choice about usage counts, a random installation number, the day of the last daily count, and counts waiting to be sent | To honour the switch and to send counts in batches | Your browser's local extension storage. The number and the waiting counts are deleted the moment you turn the switch off. See [Anonymous usage counts](#anonymous-usage-counts) |
| Automatic tab sleep, only if you turn it on, and the sleep buttons: when you last left each tab, the tab in front in each window, "keep awake" marks where the browser cannot hold the mark itself, the time until which you paused auto sleep, tab groups waiting to be put to sleep after you collapsed them, and the clock it counts from | So a tab you have not used for the time you chose can be put to sleep with the browser's own sleep, and so the time counts only from when you left a tab | Your browser's session storage, on this machine only. The browser clears it when it closes. Nothing here is sent anywhere. See [Automatic tab sleep](#automatic-tab-sleep) |
| Sort this window: the tab ids of the window in order with their groups, and for each duplicate a sort closed its address, title, group and pinned state, kept for 30 seconds so Undo can put things back; the last result, kept for 5 minutes; and a note that a sort is running in that window | So Undo can restore the order and reopen a closed duplicate asleep, so the popup can show the last result, and so two sorts do not run in one window at once | Your browser's session storage, on this machine only. The browser clears it when it closes. Nothing here is sent anywhere. See [Sorting a window](#sorting-a-window) |
| Your never-sleep list of sites (part of your settings), and today's count of tabs auto sleep put to sleep | To keep those sites awake, and to send one counted range a day if usage counts are on | Your browser's local extension storage, on this machine only. The list is never sent. The count is sent only as a range, and only while the usage counts switch is on |
| Your sorting choices (part of your settings): the mode, sorting inside each site, sorting pinned tabs, ordering tab groups by name, and closing duplicates | To sort the window the way you chose | Your browser's local extension storage, on this machine only. Never sent. Only the name of a setting you changed is counted, and only while usage counts are on |
| The computer and profile names you chose for sync, on a session you save | So a saved session says where it came from | In that saved session, on this machine, and in any file you export from it |
| The recovery copy, your recent sessions and automatic saves, **always on** (every 30 minutes by default, or the interval you choose) | So your tabs can be brought back after a crash, from one of your last five browser sessions, or from an earlier point in the day | Your browser's local extension storage, on this machine only. The recovery copy is one entry, replaced each time your tabs change. Recent sessions are the recovery copy as it stood when each of your last five browser sessions ended; the oldest is removed when a new one arrives. Automatic saves keep the newest ones and remove older automatic ones; a session you saved or renamed yourself is never removed |

## What the extension never reads or stores

Cookies. Session tokens. Passwords. Authorization headers. Form contents. Page contents. Local storage or IndexedDB belonging to a website. Browsing history beyond the tabs currently open. Your identity in any form, except the email address you type to sign in to sync, if you choose to.

An exported file cannot be used to log in as you, anywhere. That is a deliberate property of the format, written into the specification as a requirement, not a side effect of the current implementation.

## Storage and retention

Settings and snapshots live in your browser's local extension storage on the machine where you created them. They are not synced across your devices: sync carries only your open tabs. They stay until you delete them, remove the extension, or clear your browser data. Exported files are ordinary files on your disk, entirely under your control.

Uninstalling the extension removes its local storage. Files you have exported are not touched. What sync stores on our server is described, with how to delete it, under [Sync](#sync).

## Incognito and private windows

Private windows are never synced, whatever your settings. They are excluded from exports by default. TabsPack cannot see them at all unless you explicitly allow the extension in incognito or private mode in your browser's own settings, and you also enable the option inside TabsPack.

## Permissions, and why each one exists

| Permission | Why it is needed |
|---|---|
| `tabs` | To read the URL and title of your open tabs. The extension cannot work without it |
| `storage` | To save your settings, your saved sessions, the recovery copy, your recent sessions and automatic saves, on this machine |
| `contextMenus` on Chrome and Edge, `menus` on Firefox | To add the right-click items Sleep this tab, Sleep other tabs, Keep this tab awake and Never sleep this site, on the page and the toolbar button, and on the tab strip in Firefox. They act only when you click one. It reads no tab, page or site by itself. Chrome 158, Edge 158 and Firefox 161 showed no extra install or update warning for it (measured 2026-12-16) |
| `alarms` | To update the recovery copy about half a minute after your tabs change, to take automatic saves on the interval you chose, to check every 1 to 5 minutes for tabs to put to sleep, only while you have turned automatic sleep on, and, only while you are signed in to sync, to check every 5 minutes for tabs you copied or moved to this device from another of yours |
| `favicon`, Chrome and Edge only | To show a tab's icon on the Sessions page from the browser's own local cache, with no request to any website. Firefox does not use it and shows letters instead |
| `downloads` | To write the export file you asked for |
| `tabGroups`, optional | Requested the first time you use a feature involving tab groups, and only then |
| `https://tabspack-support.palworks.ai/*`, optional | Requested the first time you press Send in the Support page, and only then. It is the address that receives the message |
| `https://tabspack-sync.palworks.ai/*`, optional | Requested when you press Sign in for sync, and only then. It is the address that sends your sign-in code and stores the encrypted copies of your tabs. On Firefox, the same prompt asks for the data category "browsing activity", because your tabs are sent, even though they are encrypted |

TabsPack asks for **no** host permission when you install it. The one address it reaches without a permission is the usage counts route on `tabspack-support.palworks.ai`, which answers any browser that asks, as a public web page does, and only while the usage counts switch is on; it can read nothing back from you and nothing from any web page. The only two host permissions it can ever be granted are `tabspack-support.palworks.ai`, when you press Send, and `tabspack-sync.palworks.ai`, when you press Sign in. You can take either back at any time in your browser's extension settings. TabsPack still cannot read or modify the content of any web page, ever.

## Children

TabsPack collects nothing from anyone, of any age, except the anonymous usage counts described above (which carry nothing that identifies a person) and what they send when they send a support message or sign in to sync. None of it is directed at children.

## The support form

TabsPack has a Support page. It is the one place where anything you write is
meant to reach us, so it is worth being exact about how.

There are two ways to send, and you choose:

**Send** delivers the message to us directly. The first time, your browser asks
whether TabsPack may connect to `tabspack-support.palworks.ai`. If you agree, the
message is posted there and forwarded to our inbox. We receive the subject and
message you wrote, the email address you typed (required from version 1.8, so
that we can answer you), and up to 3 files you chose to attach: screenshots
(PNG, JPEG, WebP or GIF) or a screen recording (MP4 or WebM). Nothing else goes
with it: no identifier, no account, no cookie, no counter, no record of you
having used the extension.

**Attachments.** Each file's type is checked from its contents, not its name,
both in TabsPack and again on arrival; anything else is refused. Before a JPEG
or PNG is forwarded, its hidden details are removed, such as where the picture
was taken and which camera or phone took it. That is not done for WebP, GIF or
video files, so do not attach one whose hidden details you would rather keep to
yourself. Every file is renamed `attachment-1`, `attachment-2` and so on, so
your own file names do not reach us. The relay keeps no copy: the files and the
message exist only as the email in our support mailbox.

**When Send cannot reach us,** because you declined the permission, are offline,
or anything else went wrong, TabsPack composes the same text and hands it to
your own mail client instead, and if no mail app opens, puts it on your
clipboard and says so. That route carries the text only, never the
attachments, and the page tells you. A message is never lost to a failure.

What travels is what is on the screen and nothing else. If you leave the "include
which browser I am using" box ticked, five lines go with it, and they are shown
to you in full before you send: the TabsPack version, your browser and operating
system, whether the tab groups permission is granted, and two settings. Untick
it and they are not included.

**No address, title or count of your tabs is ever in a support message.** That is
enforced by a test, not by a promise.

## Sync

Sync is optional, and off until you sign in. It lets you see the open tabs of
your other browsers and devices and open them here. Added in version 1.3.0 of
the extension and version 1.6 of this policy; changed in version 1.7, which also says what the copy of your tabs contains.

**What is sent.**

| Data | Readable by our server? |
|---|---|
| Your email address, to send you a 6 digit sign-in code and to identify your sync account | Yes |
| An encrypted copy of this browser's open tabs (addresses, titles, windows, groups, and when each tab was opened and last used, if known; no icon addresses), replaced each time it uploads | No. Encrypted on your device |
| An encrypted label for this device (the computer name and browser profile name you chose, the browser, the operating system and the TabsPack version) | No. Encrypted on your device |
| When you copy or move tabs to or from another device: an encrypted instruction for that device (the addresses and titles of those tabs, and which window), kept until that device carries it out, and for at most 14 days | No. Encrypted on your device. Our server sees only which of your devices sent it to which, its size, when, and whether it has been carried out |
| While a browser is being added: its public key, the public key of the device that approves it, and the data key encrypted for the new browser (an encrypted hand over, read once and deleted) | The public keys, yes. The encrypted hand over, no. Only the new browser can open it |
| Random account, device and key identifiers, the size of each encrypted copy, an upload counter, and when each device last uploaded and was last seen. While a browser is being added, also when it asked and when it was approved. A count of copy and move instructions each account sent in the last hour, kept under a scrambled account identifier for 2 days, to stop abuse | Yes |

**What our server cannot read.** Your tabs, their addresses or titles, your
device names, your browsers or your operating systems. They are encrypted in
the extension with a random key that the first browser you sync makes for
itself. Nobody types or remembers a secret. The key never reaches our server
unencrypted.

**Adding another browser.** After the email code, a new browser shows a 2 digit
number and waits. A browser that already syncs shows the same number with
Approve and Not me. When you press Approve, it sends the key to the new browser
encrypted so that only the new browser can open it, and our server only passes
it along. Check that the two numbers match before you approve. A request lasts
15 minutes. A dot on the TabsPack toolbar button shows when a browser is
waiting. If you have no other browser to approve from, Start fresh deletes what
the server holds and makes a new key; nothing is lost that your browsers do not
upload again.

**Copying and moving tabs between devices.** Tabs you copy or move to another
of your devices travel as an encrypted instruction that waits on our server
until that device picks it up, within minutes while it is on. A move closes the
original tabs only after the copy has arrived. A carried out instruction is
deleted after 7 days, one never picked up after 14.

**Private windows are never synced.** Sync takes its own copy of your open
tabs, at most every 5 minutes and only when they changed, and it does not
depend on the recovery copy.

**Where it is stored.** On Cloudflare (D1 for the index, R2 for the encrypted
copies), reached at `tabspack-sync.palworks.ai`.

**How long it is kept.** Each device's encrypted copy is kept until you sign
out on that device, remove it from another device, or press Start fresh, or until the
device has not been seen for 180 days, when it is deleted automatically. Your
email address is kept for as long as your sync account exists; an account left
with no device and no sign-in, for example after every device was removed or
unseen for 180 days, is deleted automatically with its email address.

**Email.** Sign-in codes are sent through Resend, from a sender used only for
sync. The one other email sync sends is a short notice to the same address when
Start fresh is pressed on one of your browsers, so you know if it was not you.

**How to delete it.** In TabsPack: Sign out deletes this device's copy and
signs it out. Remove device deletes another device's copy and signs it out.
Start fresh deletes every copy, the encryption key's identifier and any pending requests. To have your sync account
and email address deleted as well, ask through the Support page or a GitHub
issue.

**Lost access.** Nothing on our server can be read by you or by us without the
key, which your browsers hold. If no browser of yours still syncs, press Start
fresh on a browser you are signed in to; every browser then asks to be approved
again and uploads its tabs again.

**Price.** Sync is free during launch. If it becomes paid, this policy and the
store listings will say so before it happens.

## Anonymous usage counts

From version 1.9 of this policy, TabsPack counts how its features are used, so that we can tell what people rely on and what nobody finds. It is designed so that no count can say anything about you, your tabs or your browsing.

**The switch.** Settings, under Privacy, has a switch named "Share anonymous usage counts". On Chrome and Edge it is on when you install TabsPack, and you can turn it off at any time. On Firefox it is off when you install TabsPack; if you turn it on, Firefox asks you to allow "technical and interaction data" first, and if you decline, it stays off. You can also take that consent back in Firefox's own add-on settings, and TabsPack then sends nothing.

**What is sent, all of it:**

| Field | What it holds |
|---|---|
| Installation number | A random number made on your device when counting starts. It is not derived from anything about you, your device or your browser. Turning the switch off deletes it; turning it on again makes a new one, which cannot be linked to the old |
| Extension version | Such as 1.3.0 |
| Browser family | Chrome, Edge, Firefox or other. Not the version |
| Interface language | Such as `en` or `pt-BR` |
| Event | One name from a fixed list: installed, updated, active today, popup opened, a page of TabsPack opened (and which of its four pages), session saved, session opened, export done, import done, sync sign in started, signed in to sync, browser approved, tabs copied, tabs moved, support message sent, a setting changed, a sleep button or menu used, a window sorted, automatic sleep turned on or off, a daily count of tabs automatic sleep put to sleep, an error shown |
| A few details of the event | Each from a fixed list: a count of tabs as a range (1, 2 to 5, 6 to 20, 21 to 100, more than 100), never the exact number; an export or import format; whether tabs went to this browser or another of yours; whether a support message went by Send, by your mail app or by the clipboard; which setting changed, by name only, never its value (the one exception is the automatic sleep switch, whose own event says whether you turned it on or off); where a sleep button was used (popup, keyboard command, right-click menu or Sessions page); where a window was sorted (popup, keyboard command or right-click menu); the new setting names sort_mode, sort_inside, sort_pinned, sort_groups_by_name and sort_dupes, by name only; the number of tabs automatic sleep put to sleep the day before, as a range; and the code of an error, such as `sync_offline` |

**What is never sent:** any web address, page title, site name or host, any email address, your sync account, any computer, device or profile name, any file name, anything you typed, the exact number of your tabs, your IP address (see below) or anything else not in the table above. The extension checks every event against the fixed list before storing it, and our relay checks it again and refuses a batch containing anything else. Both checks are tests in the public source code.

**How it travels.** Counts wait on your device for a few minutes and then go in one batch to our relay at `tabspack-support.palworks.ai/v1/events`, a Cloudflare Worker. If a batch fails, it is dropped, not retried. While the switch is off nothing is counted, nothing waits on your device and nothing is sent. The relay passes each batch on to two analytics services, PostHog and Google Analytics, **without your IP address**: the relay sends the batch itself, so those services see Cloudflare's address, not yours, and the relay does not keep your address or the batch. PostHog is told not to build a profile of a person (`$process_person_profile: false`) and not to look up a location. Google Analytics receives the installation number as its client id. Neither service receives a cookie from you, and neither script runs in the extension: TabsPack contains no code from either.

**Retention.** PostHog and Google Analytics keep the counts under the retention settings of our accounts with them, at most 14 months for Google Analytics and the plan's retention for PostHog. Counts are used only to understand how TabsPack is used. They are not sold, not used for advertising, and not used to decide anything about anyone, such as credit.

**Sync stays end to end encrypted.** Usage counts are separate from sync: they never contain your tabs or anything from the encrypted sync copy, and turning counts on or off changes nothing about sync.

## Automatic tab sleep

From version 1.12 of this policy, TabsPack can put tabs you have not used for a while to sleep, using only your browser's own tab sleep (`tabs.discard`). It is off until you turn it on in Settings, under Sleep, and the sleep buttons, keyboard commands and right-click items work either way when you use them. A sleeping tab reloads when you return to it, and anything typed and not saved is lost.

TabsPack puts no page of its own in place of a tab, runs no script in any page and asks for no host permission. To work out which tab is unused, it keeps a few notes in your browser's session storage, on this machine: when you last left each tab, the tab in front in each window, keep awake marks where the browser cannot hold the mark itself, the time until which you paused auto sleep, tab groups waiting to be put to sleep after you collapsed them, and the clock it counts from. Your never-sleep list of sites is part of your settings, in local storage. Today's count of tabs auto sleep put to sleep is kept in local storage too. None of this is sent anywhere. It leaves your machine only as the counted events listed under [Anonymous usage counts](#anonymous-usage-counts), and only while that switch is on. See ADR-068 and ADR-069 in [docs/DECISIONS.md](docs/DECISIONS.md).

## Sorting a window

From version 1.12 of this policy, TabsPack can sort the tabs of the window you are in, with a button in the popup, a keyboard command or a right-click item. It sorts only that window and only when you ask. It adds no permission, runs no script in any page and sends nothing. By default it moves tabs and closes none. Closing duplicates while sorting is off until you turn it on in Settings, under Sorting.

To let you press Undo, TabsPack keeps notes in your browser's session storage, on this machine: for 30 seconds, the tab ids of the window in their old order with their groups, and for each duplicate a sort closed, its address, title, group and pinned state; for 5 minutes, the result of the last sort; and a note that a sort is running in that window. The browser clears them when it closes. Your sorting choices are part of your settings, in local storage. None of this is sent anywhere. It leaves your machine only as the counted events listed under [Anonymous usage counts](#anonymous-usage-counts), and only while that switch is on: that a window was sorted and from where, and the name of a sorting setting you changed. See ADR-070 in [docs/DECISIONS.md](docs/DECISIONS.md).

## When you remove TabsPack

From version 1.10 of this policy, when you remove TabsPack your browser opens one page on our website, `palworks.github.io/tabspack/uninstall/`, which asks why in one tap. TabsPack itself sends nothing when it is removed: the browser opens the page, and you choose whether to answer.

**What the page's address carries.** Rough details only: the TabsPack version, the browser family, the interface language, how long ago TabsPack was installed and on how many days a TabsPack page was opened (each as a range, such as 8 to 30 days), and whether sync was on. While anonymous usage counts are on, it also carries the installation number described under [Anonymous usage counts](#anonymous-usage-counts), so that your answer can be read beside those counts; with counts off it carries no number. It never carries a web address, a title, your tabs, an email address or your sync account. The day of install and the days of use are kept on your device, in TabsPack's own storage, until then.

**What is sent if you answer.** The reason you picked, anything you typed, an email address if you gave one, and the details above, to our relay at `tabspack-support.palworks.ai/v1/feedback/uninstall`. The relay keeps each answer in a Cloudflare D1 database for one year and then deletes it. It sends the reason and the rough details to PostHog, never your words or your email address. It tells our team: a short answer as one message in our Google Chat, a long one as an email to our support inbox. If the address carried an installation number, the page opening is counted in PostHog too. If you close the page without answering, nothing else is sent. The page shows no cookie banner and never loads Google Analytics, whatever you chose elsewhere on this website, and it clears the details from the address bar as soon as it has read them.

## Counted links

Version 1.5 of this policy described a link from the extension to a founding
plan on our site, and a Pay now button there, each counted by which link,
where it was placed and when, with no name, address or identifier. Version
1.3.0 of the extension removes that link, and the site no longer has the
button: nothing TabsPack shows links to a counted address. The counting route
still exists on `tabspack-support.palworks.ai`, so a visit to one of its old
addresses would still be counted the same way, kept for 400 days. Existing
counts are kept for the same 400 days.

## Third parties

No advertising network, no tracker across sites, no sub processor of
anything to do with your tabs. The extension contains no third party script,
font or remote resource: every byte a TabsPack page loads comes from the
package itself.

These services carry a message you choose to send, run sync if you sign in,
or receive the anonymous usage counts while that switch is on:

| | What it handles | What it never sees |
|---|---|---|
| Cloudflare (Workers, D1, R2) | Receives a support message and its attachments at `tabspack-support.palworks.ai` and passes them on, keeping no copy and no log of them, and counting each delivered message by kind and time only, for 400 days. Keeps an answer from the uninstall page for one year. If you sign in to sync, stores your email address, the encrypted copies and any encrypted copy or move instructions at `tabspack-sync.palworks.ai` | Your tabs, device names or settings in readable form |
| Resend | Delivers a support message to our inbox as email, and sends sync sign-in codes to the address you typed | The same |
| PostHog (US region) | The anonymous usage counts in the table under [Anonymous usage counts](#anonymous-usage-counts), from our relay | Your IP address, your tabs, sites, email address or anything that names you or your devices |
| Google Chat | A short answer from the uninstall page, as one message to our team: the reason, your words and your email address if you gave them, and the rough details | Your tabs, and anything you did not type on that page |
| Google Analytics | The same counts, from our relay; and on the website, visits, only if you press Accept on the cookie banner | The same, for the extension. On the website, see [The website](#the-website) |

If you use the mail client route for support, do not sign in to sync and turn
usage counts off (or leave them off on Firefox), none is involved and TabsPack
makes no request at all.

## The website

The TabsPack website is static pages hosted on GitHub Pages. It loads nothing
from any other server **unless you press Accept** on its cookie banner. Then,
and only then, it loads Google Analytics (measurement id `G-DYV9JWXYMP`), which
sets its own `_ga` cookies to count visits and pages. Google Consent Mode starts
with every kind of storage denied, and advertising storage and signals stay
denied after Accept, because the site runs no ads. Press Reject, or answer
nothing, and nothing from Google loads. Your answer is remembered in your
browser's local storage, which is not a cookie and is never sent; the footer's
Cookie choice lets you change it, and changing to Reject deletes the `_ga`
cookies. GitHub, like any web server, processes your IP address to answer each
request, under GitHub's own privacy statement.

Two addresses appear in the interface as links you can choose to click: the
maker's site, `palworks.ai`, at the foot of About, and, once TabsPack is
published, its listing on your browser's store. Clicking one navigates your
browser there, exactly as any other link would. Nothing is loaded from either by
any TabsPack page.

## Changes to this policy

If a future version ever changes what data is handled, this document changes in the same release, the version and date at the top change, and the change is listed in [CHANGELOG.md](CHANGELOG.md). A change that introduces or widens any network transmission requires a new decision record in [docs/DECISIONS.md](docs/DECISIONS.md) and is stated plainly in the store listing rather than buried here. Version 1.1 of this policy was such a change: see ADR-039, which explains why the support form gained a direct Send and what was given up for it. Version 1.2 adds a row to the table above, for the last-used time of a tab. It is not a new transmission and not a new collection: the value was always in an export, and 1.2 names it because the product now shows it to you. Version 1.3 adds automatic snapshots, the recovery copy and the recently closed list, with the `alarms` permission and the optional `sessions` permission. All of it stays on your machine: no new transmission. Version 1.4 turns the recovery copy on from install, and adds recent sessions, your last five browser sessions kept from it. Both stay on your machine, and one checkbox on the Snapshots pane turns both off: still no new transmission. Version 1.5 adds the Devices pane, which sends an answer you wrote by the same route as a support message, and counted links: following the founding plan link, or pressing Pay now on that page, is counted by link, source and time. No address, no identifier, no tab data. See ADR-050. Version 1.6 adds optional sync, a new transmission: your email address, and an encrypted copy of your open tabs and device label that our server cannot read, stored on Cloudflare until you sign out, remove the device or reset sync, or for 180 days without the device being seen. It also retires the Devices pane question and the counted link. See ADR-051. Version 1.7 removes the passphrase: the first browser makes the encryption key itself, and each further browser is approved on one that already syncs. Our server now also holds, for up to 15 minutes while a browser is being added, that browser's public key, the approving browser's public key, the times, and the encrypted hand over of the key, which only the new browser can open. The offline passphrase guessing risk is gone with the passphrase. Version 1.7 also adds the required permission `favicon` on Chrome and Edge only, to show tab icons from the browser's local cache with no network request, and a local note of when each open tab was opened, which appears as `openedAt` in exports, snapshots, the recovery copy and the encrypted sync copy. Favicon addresses are no longer included in the sync copy. The sync copy gains no new kind of data beyond those times. See ADR-053 and ADR-055. Version 1.9 adds anonymous usage counts, a new transmission: a random installation number, the extension version, browser family, interface language and events from a fixed list with bucketed counts, sent through our relay to PostHog and Google Analytics without your IP address. They are on by default on Chrome and Edge and off by default on Firefox, with a switch in Settings, and they never carry an address, title, site, email, account or device name. It also adds Google Analytics to the website, loaded only after you press Accept on a cookie banner. See ADR-063. Version 1.8 asks for an email address with every support message, so that we can answer it, and lets you attach up to 3 screenshots or a recording, checked by their contents, with hidden location and camera details removed from JPEG and PNG, and stored only as the email in our support mailbox (ADR-061). It adds the computer and profile names you choose to the encrypted device label (ADR-059), and encrypted instructions to copy or move tabs between your own devices, held on our server for at most 14 days (ADR-060). The recovery copy and automatic saves are now always on, and still never leave your machine (ADR-058). Version 1.10 adds the page your browser opens when you remove TabsPack, which asks why: its address carries rough details as ranges and, while usage counts are on, the installation number; an answer you choose to send is kept for one year, its reason and details go to PostHog, and our team is told in Google Chat or, for a long answer, by email. See ADR-064. Version 1.11 adds the Start fresh notice email, deletes a sync account and its email address once it has no device and no sign-in left, and stops the website's Google Analytics from loading on the uninstall page whatever was chosen elsewhere on the site, with the address cleared from the address bar once read, so the installation number never reaches Google. See ADR-067. Version 1.12 adds automatic tab sleep and the right-click menu, with the `contextMenus` permission on Chrome and Edge and `menus` on Firefox. It adds no new transmission beyond new counted events (a sleep button used, automatic sleep turned on or off, a daily range of tabs automatically put to sleep, and the names of the new settings); everything else it reads or stores stays on your machine. See ADR-068 and ADR-069. Version 1.12 also adds Sort this window, with a new counted event (a window sorted, and from where), the names of five new sorting settings, and notes kept in session storage for 30 seconds and 5 minutes so Undo works. It adds no permission and no new transmission. See ADR-070.

## Contact

Use the Support page, or raise a question as a GitHub issue on this repository. For a security concern, follow [SECURITY.md](SECURITY.md) instead.
