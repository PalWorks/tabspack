# Store listing, TabsPack

**Everything that goes into a store dashboard, in the order the dashboard asks
for it.** Copy from here rather than writing it again in the form: the wording
below is the wording that has been checked against what the extension actually
does, and against [PRIVACY.md](PRIVACY.md), which the stores also read.

Version 1.0.0. Prepared 2026-09-26. Updated 2026-12-16T18:37:24+00:00 for Sort this window (T-737, T-738, ADR-070). Updated 2026-12-16T17:58:59+00:00 for auto sleep and the right-click menu (T-733, T-734, ADR-068, ADR-069). Updated 2026-12-15T16:54:04+00:00 for the T mark and recaptured artwork (T-730, ADR-065). Updated 2026-12-13T14:51:35+00:00 for 1.3.0, optional sync (T-719, ADR-051). Updated 2026-12-15T07:48:23+00:00 for anonymous usage counts (T-728, ADR-063) and the popup as a sync hub (T-727, ADR-062). Covers the Chrome Web Store, Microsoft Edge
Add-ons and addons.mozilla.org.

> **The support relay is live** at `tabspack-support.palworks.ai`, so every
> answer below about the network is describing something that actually runs.
>
> **In the Chrome Web Store dashboard right now?** Table S14, at the end, walks
> every field in the order the dashboard presents it, with the answer and where
> it comes from. The artwork is in Table S10.
>
> **After a store accepts it**, its listing URL goes into `LISTINGS` in
> `src/core/rating.ts` and into `NETWORK_ALLOWLIST` in `scripts/lint.mjs`, which
> is what turns the rating ask on. A listing URL cannot exist before the listing
> does, so this is the one step that has to come after. See Table S11. **Done
> for Chrome on 2026-09-28**: https://chromewebstore.google.com/detail/tabspack-cross-browser-ta/bgomldlmhkecjeceibdphdkoencnghjm.

---

## Table S1: How these words were chosen

Three audiences read a store listing and they are not the same reader. Every
choice below serves one of them, and where they conflict the first one wins,
because a listing that ranks and does not convert is worth nothing.

| Audience | What they do | What the copy does about it |
|---|---|---|
| **A person browsing the store** | Reads the name, the 132 character summary, and the first two lines. Decides in about four seconds | The name carries the benefit, not just the brand. The summary is a complete sentence that says what happens, not a feature list |
| **Store search, and Google (SEO)** | Indexes the name, the summary, the description and the category. Weighs the first 160 characters most | The primary phrase appears in the name, in the first sentence of the summary and in the first paragraph. Secondary phrases appear once each, in prose, never in a list |
| **Answer engines (AEO and GEO)** | ChatGPT, Perplexity, Google AI Overviews and Copilot summarise and cite. They quote sentences that are self contained and factual | Every claim is a short declarative sentence with its own subject, so a model can lift one without losing the meaning. Numbers are given. Comparisons are factual, never superlative |

**The rule that governs all of it:** no claim appears here that is not true of
the shipped build. A store listing that oversells is a one star review with a
delay on it, and answer engines increasingly cross check a claim against the
privacy disclosures on the same page.

---

## Table S2: The keywords, and where each one is used

Keyword stuffing is penalised by every store and ignored by every model. Each
phrase below appears **once or twice**, inside a sentence that would be there
anyway.

| Phrase | Intent | Where it lands |
|---|---|---|
| export browser tabs | primary, high volume | Name, summary, first paragraph |
| save tabs to a file | primary, high volume | Summary, first sentence |
| import tabs | primary, pairs with export | Summary, second sentence |
| cross browser tab export | differentiator, exact phrase | Name |
| save all open tabs to a file | primary, long tail | First paragraph, "What it does" |
| restore tabs | primary | Summary, "What it does" |
| move tabs between browsers | primary, high intent | Name, "Move between browsers" |
| Chrome to Firefox tabs | long tail, very high intent | "Move between browsers", FAQ |
| tab session manager | category term | "What it does" |
| backup tabs | secondary | "Snapshots" |
| tab group export | secondary | "Everything comes back" |
| suspended tabs recovery | differentiator, low competition | "It unwraps suspended tabs" |
| too many tabs open | problem-aware searcher | Opening line |
| tab manager no tracking | privacy-aware searcher | "Your tabs never leave your device" |

**Deliberately not used:** "best", "ultimate", "powerful", "seamlessly",
"revolutionary", "#1", "free forever". Stores discount them, models ignore
them, and readers have been trained to distrust them.

---

## Table S3: Name

**This field is not typed into a dashboard. It is the manifest's `name`, which
every store reads as the listing title, and it comes from `extName` in
`_locales/en/messages.json`.** That is the fix this table needed: until
2026-09-26 the manifest said `TabsPack` and the title below existed only here,
so the store would have been given the bland one.

The Chrome Web Store allows 75 characters and shows roughly 45 before
truncating in search results. AMO's name field allows 50. Everything essential
must therefore survive the first 45, and the whole title must fit in 50.

| Field | Value | Length |
|---|---|---|
| **`extName`, shipped** | `TabsPack: Cross Browser Tab Export & Restore` | 44 |
| At the 45 character cut | Nothing is lost. The title is 44 | — |
| Against AMO's 50 | Fits, with 6 to spare | — |
| **`brandName`, shipped** | `TabsPack` | 8 |

**Why the title and the wordmark are two different strings.** A store title has
to win a search against people who have never heard of the product, so it
carries the words they type. A header inside the product is read by somebody who
already installed it, and a header reading the whole title would be absurd. So
`extName` is the title, used by the manifest `name`, and `brandName` is the
wordmark, used by the popup header, the manager header, the placeholder page and
the toolbar tooltip. One string changed for search cannot drag the other with it.

**Why a colon and not a dash.** A dash in a store title is rendered
inconsistently across the three dashboards and is sometimes normalised into
something else. A colon is not.

**Why these words.** `Cross Browser` is the differentiator and a phrase people
actually type. `Tab Export` is the highest volume exact phrase this product can
honestly claim. `Restore` is the word that separates it from every exporter that
hands you a list of links, which is the entire competitive set. `Import` is not
in the title because it is the fourth word of the summary, which stores also
index, and because the title has to stay under 45.

---

## Table S4: Short description, the 132 character summary

This is the single highest value field in the listing. It appears in search
results, in the store's category pages, in the browser's own extension
management page, and it is the sentence an answer engine quotes.

Like the name, this is **not typed into a dashboard**. It is `extDescription`
in `_locales/en/messages.json`, which becomes the manifest `description` and is
what each store pre-fills its summary with.

| | Text | Length |
|---|---|---|
| **`extDescription`, shipped** | `Save or export your tab session as one file. Import it in Chrome, Edge or Firefox and restore every window, pinned tab and group.` | 129 |
| Edge Add-ons, same field | identical | 129 |
| Firefox AMO summary, 250 allowed | `Save or export your tab session as one file. Import it in Chrome, Edge or Firefox and restore every window, tab order, pinned tab and group. Free, no account needed, optional encrypted sync, and no ads.` | 202 |

**Why it is built this way.** Two complete sentences, so a model can quote
either alone. Between the title and these 129 characters the listing states
every term somebody actually searches for: save, export, import, restore, tab,
session, window, pinned, group, cross browser, and all three browser names.
Each appears once, inside a sentence that would be there anyway, which is the
rule in Table S2.

It leads with **save or export** because "save tabs" and "export tabs" are the
two highest volume queries in this category and only one of them fits in the
title. **Import** is the fourth word of the second sentence rather than buried
at the end. It names all three browsers, which is what makes it match a cross
browser search. It contains no adjective that could be disputed.

---

## Table S5: Category and language

| Field | Chrome Web Store | Edge Add-ons | Firefox AMO |
|---|---|---|---|
| Category | Workflow & Planning | Productivity | Tabs |
| Secondary category | — | Developer Tools | Bookmarks |
| Language | English | English | English |

Not "Productivity" on Chrome: that category is enormous and the extension will
never surface in it. "Workflow & Planning" is where session managers actually
rank.

---

## Detailed description

Paste the contents of the box below exactly (the copy button on a rendered view takes all of it). It is **4,331 characters** against a 16,000 limit,
counted inside the box. Short is deliberate: a long listing
dilutes the phrases that matter, and the fields below the fold are read by almost nobody.

### How it is formatted, and why

The Chrome Web Store description is **plain text**. There is no bold, no heading
and no link; line breaks and Unicode are the only formatting there is. So:

| Rule | Why |
|---|---|
| One emoji per section heading, none inside sentences | In a field with no bold, an emoji is the only way a heading can stand out when somebody scrolls. Scattered through prose it reads as spam, and store search ignores emoji entirely |
| No emoji in the first two sentences | Those are the search snippet and the sentence an answer engine quotes. They stay plain and carry the keywords |
| No emoji in the name or the summary | Store policies discourage special characters there, and they add nothing to search |
| Single codepoint emoji only: 📦 🔁 💤 ⏳ 🧯 🔓 📥 🔒 📄 ⚡ 🎁 | A composite emoji such as ⌨️ or 🕰️ needs an invisible variation character and falls back to a plain text glyph on some systems |
| ✓ for capabilities, • for facts | Both render everywhere, and the difference tells a scanning eye which list is a promise and which is a property |
| Headings in capitals | The only emphasis plain text has, used once per section |
| No other product's name, and no list of file formats | The first submission was rejected within minutes for keyword spam (violation "Yellow Argon") over one sentence naming three other tab managers and a run of formats. Say "other popular tab managers" and describe what a format is for, never what it is called. Chrome, Edge and Firefox are allowed: they say where it runs |
| Links as plain text, no emoji | They are not clickable in the listing either way, and the section above spent the emphasis budget |

The same text works unchanged for Edge Add-ons, which is also plain text, and for
AMO, which renders it as written.

```text
Close your browser without losing your place.

TabsPack saves every tab you have open into one small file and puts them back exactly as they were: the same windows, the same order, the same pinned tabs, the same tab groups. In the same browser, or a different one.

If you keep ninety tabs open because each one is a note to your future self, this is what lets you close them.

📦 WHAT IT DOES

✓ Save every open tab to one file
✓ Save just this window, or only the tabs you select
✓ Restore every window, pinned tab and tab group
✓ Move your tabs between Chrome, Edge and Firefox
✓ Switch computers without losing your session
✓ See every tab on all your computers in one list
✓ Copy or move tabs between windows and devices
✓ Get your tabs back after a crash
✓ Open files saved by other tab managers
✓ Find and archive tabs untouched for months
✓ Copy a plain list of links when you need one

🔁 EVERYTHING COMES BACK, NOT JUST THE ADDRESSES

Most exporters hand you a list of links. A list of links is not a session.

TabsPack restores your windows with their size and position, every tab in its original order, which tabs were pinned, which tab was active in each window, and your tab groups with their names, colours and collapsed state.

💤 TWO HUNDRED TABS, AND YOUR COMPUTER DOES NOT NOTICE

Restored tabs open asleep. They sit in the tab strip with their title and address, and load nothing until you click one.

A restore of 200 real pages takes about nine seconds and leaves 199 of them unloaded. That was measured in a real browser, not estimated. It is always on, so a thousand tabs never load at once.

PUT UNUSED TABS TO SLEEP, IF YOU WANT

Auto sleep is off until you turn it on in Settings. Then a tab you have not used for 15 minutes, an hour, a day or a time you choose goes to sleep with your browser's own sleep, on Chrome, Edge and Firefox. TabsPack puts no page of its own in its place and reads no page.

The popup says why the tab in front is staying awake: pinned, playing sound, kept awake, on your never-sleep list, or a browser page. One button fixes it. You can keep a tab awake, never sleep a site, pause for an hour, or sleep other tabs, a window or the tabs to your right with a keyboard command or a right-click.

A sleeping tab reloads when you come back to it, and anything you typed and had not saved is lost. That is why it is off until you choose it.

SORT THE WINDOW YOU ARE IN

One button in the popup sorts the tabs of the current window, by site, by title or in your own site order. It touches no other window. Undo puts the old order back for 30 seconds. Pinned tabs stay where they are unless you ask, tab groups keep their place, and sleeping tabs stay asleep. Closing duplicates while sorting is off until you turn it on, and it never closes the tab you are looking at, a pinned tab or a tab playing sound.

⏳ SEE WHICH TABS DIED MONTHS AGO

TabsPack shows when each open tab was opened and how long it has been open, and can leave anything untouched for a month, three months, six months or a year out of an export, so you can archive it and close it with a clear conscience.

It never guesses. A pinned tab is never called old, and a tab your browser gives no date for is counted separately and never dropped.

🧯 A CRASH DOES NOT COST YOU YOUR TABS

TabsPack keeps one quiet copy of your open tabs on this machine, and your last five sessions. If the browser crashes, or starts without your tabs, it tells you how many are missing and reopens them asleep with one click.

Automatic saves keep your session every 30 minutes, or every 5 minutes to once a week, or on your own interval. They skip the times nothing changed, and keep the newest ten, or as many as you choose.

🔓 IT UNWRAPS SUSPENDED TABS

Tab suspender extensions park your tab on their own page and hide the real address inside it. No other browser can reopen that, and if the suspender ever leaves the store, the tab goes with it.

TabsPack reads the real address back out, on export and on import, and tells you how many it recovered.

📥 IT READS WHAT YOU ALREADY HAVE

Already saved your tabs with another tab manager? TabsPack opens the export files of the popular ones, your browser's saved bookmarks and simple lists of links. It works out what a file is by reading it, not by its name, and adds it to your saved sessions, where you can look through every window before a single tab opens.

🔄 YOUR TABS ON YOUR OTHER DEVICES, IF YOU WANT THEM

Optional sync, free during launch. See the open tabs of your other browsers and computers, grouped by computer and browser profile, and open them here asleep. Copy or move tabs between any of their windows, or drag them, holding Shift to move; a move closes the original only after the copy has arrived. Sign in with your email and a 6 digit code we send you. There is no passphrase: your first browser makes an encryption key, and you add each further browser with one click on a browser that already syncs, after both show the same 2 digit number. Your tabs and device names are encrypted with that key on your device before anything is sent, so our server cannot read them. Each browser uploads only its own tabs, at most every 5 minutes and only when they changed. Private windows are never synced. Sign out, remove a device or start fresh at any time. Sync is off until you sign in, and nothing else needs an account.

🔒 YOUR TABS STAY ON YOUR DEVICE UNLESS YOU SYNC

This is not a policy. It is a property of the build.

• No host permission at install, so TabsPack cannot read any website
• No account needed, no advertising
• No content script, so it cannot read a page even if it wanted to
• An export holds addresses, titles and structure. Never cookies, passwords or form data

Your tabs leave this device only if you sign in to sync, and then only encrypted. Pressing Send on the Support page sends the message you wrote. Your browser asks your permission first for each. If you decline Send, the message goes to your own email app instead, without attachments.

TabsPack also counts which of its features are used, such as how often the popup is opened, with a random number for this installation. Counts never include an address, a title, a site, your email or anything you typed, and they go through our own server without your IP address. Turn them off in Settings, under Privacy. On Firefox they are off until you turn them on.

📄 AN OPEN FORMAT, SO IT DOES NOT MATTER IF WE DISAPPEAR

A .tabspack.json file is ordinary JSON against a published schema. Open it in a text editor, compare two of them, keep one in a repository. The whole source is published under the GNU AGPL 3.0.

⚡ KEYBOARD SHORTCUTS

Alt+Shift+E exports every window. Alt+Shift+D exports the current one. Alt+Shift+S saves your open tabs. You can change all three in your browser.

🎁 FREE

Everything TabsPack does on your device is free, with no account and no advertising, and nothing is sold. Sync is free during launch, and will later be a paid plan with a free trial.

Built and maintained by palworks.ai

Website: https://palworks.github.io/tabspack/
Source: https://github.com/PalWorks/tabspack
File format schema: https://palworks.github.io/tabspack/schema/tabspack.v1.schema.json
Support: support@palworks.ai
```

---

## Table S6: Permission justifications

Every store asks for these and a thin answer is the single most common cause of
a rejection or a slow review. Each row says **what** the permission does and
**what it is not used for**, because reviewers are checking for the second one.

| Permission | Required? | Justification to paste |
|---|---|---|
| `tabs` | Required | Reads the address and title of the tabs the user has open. This is the extension's entire function: exporting them to a file and restoring them from one. It is never used to read page content, and no content script is injected anywhere. Tab addresses and titles leave the device only if the user signs in to optional sync, and then only encrypted on the device with a key our server never has. |
| `storage` | Required | Stores the user's own settings, the snapshots they save, one recovery copy of their open tabs with their last five browser sessions, and automatic saves on the interval they chose, both always on so a crash never costs their tabs. All of it is in local extension storage on that machine only. None of it is synced or sent anywhere; optional sync keeps its sign-in state here too. |
| `contextMenus` on Chrome and Edge, `menus` on Firefox | Required | Adds the right-click items Sleep this tab, Sleep other tabs, Keep this tab awake, Never sleep this site and Sort this window, on the page and the toolbar button, and on the tab strip in Firefox. An item acts only when the user clicks it, on the tab they clicked. It reads no tab, page or site by itself. Measured 2026-12-16: no install or update warning on Chrome 158, Edge 158 or Firefox 161. |
| `alarms` | Required | Wakes the extension's background worker later: about half a minute after the tabs change, to update the recovery copy; on the interval the user chose, every 30 minutes by default, to take an automatic save; and, only while the user is signed in to optional sync, every 5 minutes to check for tabs the user copied or moved to this device from another of their own. Only if the user turns on auto sleep, every 1 to 5 minutes to check for tabs they have not used for the time they chose and put them to sleep with the browser's own tab sleep. It is not used to run anything on a timer otherwise. |
| `favicon` | Required on Chrome and Edge only, not on Firefox | Shows the small site icon next to each tab in the list of another of the user's own devices, so the tabs can be told apart. It reads the icons the browser has already stored on that machine, through the extension's own address, and never asks any website for an icon. It reads no page content and sends nothing anywhere. Where the browser has no stored icon, a letter is shown instead. |
| `downloads` | Required | Writes the export file the user asked for, with a meaningful filename, without a save dialog on every export. Only files the user explicitly requested are ever written. |
| `tabGroups` | Optional, requested in-product | Reads and restores a tab group's title, colour and collapsed state. Without it the browser does not expose the tab groups API at all, so a group's name cannot be read and an export would silently contain unnamed groups. It is requested from a button before an export, which is the point at which the information would otherwise be lost. Declining is fully supported: the tabs still restore grouped, just unnamed. |
| `https://tabspack-support.palworks.ai/*` | **Optional host**, requested in-product | Delivers a support message that the user has written and read, with any screenshots or recording they attached, and pressed Send on. It is requested at the moment Send is pressed, never at install, and the browser's own permission prompt gates it. If the user declines, the same message is handed to their email client instead. No tab address, title or count is ever in the payload, which two automated tests assert. |
| `https://tabspack-sync.palworks.ai/*` | **Optional host**, since 1.3.0, requested in-product | The optional sync server. Requested only when the user turns on Sync, never at install. It emails the user a sign-in code and stores each device's copy of its open tabs, encrypted in the extension with a key the server never sees (handed from one of the user's devices to the next, and encrypted for the new device while the server passes it along), so the user can see those tabs on their other devices, open them there asleep, and copy or move tabs between their own devices through encrypted instructions the server cannot read either. Private windows are never synced. Declining leaves every other feature working. |

### Table S7: The answer to "why no host permissions at install"

Reviewers sometimes query an extension that has an optional host permission.
The short answer, if asked:

> TabsPack declares no required host permissions, so a fresh install can read no
> site and reach no address with credentials. The one request it makes without a
> permission is anonymous usage counts to `tabspack-support.palworks.ai/v1/events`,
> which answers CORS for any origin, so no host permission is needed; it is on by
> default in Chrome and Edge, off by default in Firefox, and switched off in
> Settings. It has two optional hosts. `tabspack-support.palworks.ai`
> lets a user send a support message, and is requested when they press Send.
> `tabspack-sync.palworks.ai` is the optional sync server, requested when they
> press Sign in; it receives tabs only encrypted. The build enforces this: the
> project's linter fails on `fetch` anywhere in the source except two named
> files, each allowed only its own address, and on `XMLHttpRequest`,
> `EventSource`, `WebSocket` or `importScripts` everywhere.

---

## Table S8: Privacy and data use answers

Give the same answers on all three stores. An inconsistency between them is
noticed and is expensive.

| Question | Answer |
|---|---|
| Single purpose | TabsPack saves the browser tabs a user has open and restores them later. It exports the open windows and tabs, with their order, pinned state and tab groups, to a file on the user's device or to a snapshot kept inside the browser, and reopens them from that file or snapshot, in the same browser or a different one. Every feature serves that one purpose: choosing which tabs go into an export, looking through a saved session before anything opens, reading session files from other tab managers, automatic saves and a recovery copy so the tabs can be brought back after a crash, and, with optional sync, seeing, copying and moving the user's tabs between their own devices. |
| Personally identifiable information | No for usage counts, which carry a random installation number and nothing that names a person. Yes, in two cases only: the email address the user types on the Support page, required so that their message can be answered, and sent only when they press Send; and the email address the user gives to sign in to optional sync, used to send sign-in codes and identify the sync account. Nothing is collected otherwise |
| Health information | No |
| Financial or payment information | No |
| Authentication information | No. An export never contains cookies, tokens, headers or form values, by design and by specification |
| Personal communications | Only a message the user writes on the Support page and chooses to send, with any screenshots or screen recording they attach, which is addressed to us. Used to answer them, and for nothing else. Location and camera details are removed from JPEG and PNG attachments before they reach us, and the relay stores nothing |
| Location | No |
| Web history | The extension reads the tabs currently open when the user asks for an export or a snapshot, for the recovery copy and for automatic saves. All of it stays on the user's own machine, in a file they chose or in local extension storage. If, and only if, the user signs in to optional sync, a copy of the open tabs (never private windows) is sent to our sync server encrypted in the extension with a key held only by the user's own devices, so the server cannot read any address or title. The extension also keeps a local note of when each open tab was opened, which is written into the user's own exports, snapshots and that encrypted copy |
| User activity | Yes, disclosed conservatively: anonymous counts of which TabsPack features are used (for example popup opened, session saved, tabs copied, an error code shown), with tab counts only as ranges, a random installation number, extension version, browser family and interface language. Never addresses, titles, sites, clicks on web pages, keystrokes or anything typed. On by default with a switch in Settings, sent through our relay to PostHog and Google Analytics without the IP address, used only to understand and improve TabsPack (ADR-063) |
| Website content | No. No content script, no page access |
| Is data sold or transferred to third parties? | Never sold, never transferred for anyone else's purposes. A support message the user sends is carried by Cloudflare Workers and delivered by Resend, acting only to get it to our inbox. Optional sync stores encrypted records on Cloudflare and sends sign-in codes through Resend, acting only to provide sync. Anonymous usage counts are passed by our relay to PostHog and Google Analytics, acting as our analytics processors, and are not used for advertising |
| Is data used for anything other than the single purpose? | No. Usage counts are used only to understand and improve how TabsPack serves that purpose |
| Used to determine creditworthiness or for lending? | No |
| Remote code | None. Everything runs from the package, and the content security policy pins `script-src` to `'self'` |
| Privacy policy URL | `https://palworks.github.io/tabspack/privacy/` |

**Tick the three certification boxes on the Chrome Web Store privacy tab.** All
three are true.

---

## Table S9: Everything else the dashboard asks for

| Field | Value |
|---|---|
| Homepage URL | `https://palworks.github.io/tabspack/` |
| Support URL | `https://palworks.github.io/tabspack/contact/` |
| Privacy policy URL | `https://palworks.github.io/tabspack/privacy/` |
| Support email | `support@palworks.ai` |
| Pricing | Free |
| In-app purchases | None |
| Visibility | Public |
| Distribution | All regions |
| Mature content | No |

### Table S10: Artwork

Every file is at the exact size the dashboard asks for, checked by opening each
one rather than trusting the file name. Regenerate them all with
`npm run store-art`, or only the compositions with `npm run store-art:compose`.

| Asset | Size | File | Store |
|---|---|---|---|
| Store icon | 128×128, transparent, the T mark (ADR-065) at 96 px inside 16 px of padding | `assets/store/store-icon-128.png` | Chrome |
| Screenshot 1 | 1280×800, 24-bit, no alpha | `assets/store/screenshot-1-tabs-on-every-device-1280x800.png` | Chrome, Edge |
| Screenshot 2 | 1280×800 | `assets/store/screenshot-2-one-page-for-every-tab-1280x800.png` | Chrome, Edge |
| Screenshot 3 | 1280×800 | `assets/store/screenshot-3-copy-or-move-between-browsers-1280x800.png` | Chrome, Edge |
| Screenshot 4 | 1280×800 | `assets/store/screenshot-4-everything-comes-back-1280x800.png` | Chrome, Edge |
| Screenshot 5 | 1280×800 | `assets/store/screenshot-5-private-by-design-1280x800.png` | Chrome, Edge |
| Small promo tile | 440×280 | `assets/store/promo-small-440x280.png` | Chrome, Edge |
| Marquee promo tile | 1400×560 | `assets/store/promo-marquee-1400x560.png` | Chrome. Optional, and it is what a featured placement uses |
| Logo | 300×300 | `assets/store/logo-300x300.png` | Edge |
| Explainer animation | 19.6 seconds, HTML | `assets/promo/explainer.html` | None directly. It is on the site's home page, and it is the first half of the promo video |
| Promo video | 1920×1080, 60 fps, H.264, 33 seconds, no audio | `assets/promo/tabspack-promo-1080p.mp4`, from `npm run video`. Not committed: 15 MB, and it rebuilds exactly | Chrome, as a YouTube link. Upload it to YouTube first, then paste the link |
| YouTube thumbnail | 1280×720 | `assets/promo/youtube-thumbnail.png`, the end card | YouTube, not the store |

**Upload the screenshots in this order.** The first one is the thumbnail in
search results and most people never reach the third, so the order is the
argument, from the widest benefit to the narrowest.

| # | Headline on the image | What it shows, all real captures of the extension |
|---|---|---|
| 1 | Your tabs, on every device. | The popup over a crowded browser, signed in to sync: Save open tabs, Open TabsPack, and the tabs open on an office PC in Edge (T-727) |
| 2 | Every tab on every device, on one page. | The Sessions page, Open now: this laptop's Chrome window, an office PC's Edge window, and a home desktop's Firefox, grouped by computer and browser profile |
| 3 | Copy or move tabs between browsers. | Two tabs chosen and the Copy to menu open, listing every window on the three devices, with Move instead of copy (T-723) |
| 4 | Everything comes back. | A saved session, imported from a file, open to its three windows and every tab in order |
| 5 | Private by design. | Settings: sync on, encrypted before it leaves this browser, the devices on the account, with Free, Open source and Encrypted sync |

Recaptured 2026-12-15T16:51:54+00:00 for the T mark (T-730, ADR-065).

**There is no caption field.** The Chrome Web Store shows screenshots without
text of their own, which is why each headline is part of the image.

**What in them is staged, said plainly.** The session is a demo one, from
`assets/promo/demo-session.mjs`. The other two devices are answered by the
same stand-in for the sync server that the smoke run uses
(`scripts/lib/fake-sync.mjs`), with records encrypted under a key this browser
is given, so the pages decrypt them with the shipped code. When each tab was
opened is staged, because the extension keeps that note itself and no API can
set it. Everything else is the shipped extension photographed in a real
browser. No capture run reaches the internet.

---

## Table S11: The three things to do after each store accepts it

These are easy to forget and each one is a silent failure if it is missed.

| # | Do this | Why |
|---|---|---|
| 1 | Put the listing URL into `LISTINGS` in `src/core/rating.ts`. Chrome done 2026-09-28 | Until a store's URL is there, `reviewUrl()` returns null and **the rating ask never appears**. That is deliberate: an ask that leads to a page that does not exist is worse than no ask |
| 2 | Add the same URL to `NETWORK_ALLOWLIST` in `scripts/lint.mjs`. Chrome done 2026-09-28 | The linter fails the build on any remote URL that is not on the list. This is the step that makes adding one a conscious act |
| 3 | Put all three URLs in `README.md` and on the website's home page | The day each listing exists, the install buttons have to point at it. Chrome's was done 2026-09-28: the README's Install table, the site's buttons and its structured data. Edge and Firefox still point at GitHub releases |

---

## Table S12: Per store notes

| Store | Note |
|---|---|
| **Chrome Web Store** | Upload `dist/artifacts/tabspack-1.3.0-chrome.zip`, written by `npm run pack` and audited: the manifest is at the archive root, which is the mistake that gets a hand-made zip rejected. The first review of a new extension is often a few days, and slower when a permission justification is thin, which is what Table S6 is for. |
| **Edge Add-ons** | Takes the same package as Chrome. Note in the submission notes that the extension requests no host permission at install, sends anonymous usage counts to its own relay while the switch in Settings is on (ADR-063), and otherwise makes no network request unless the user presses Send on the Support page or signs in to optional sync. |
| **Firefox AMO** | `npm run pack` writes every archive to `dist/artifacts/`, including the `.xpi` and the source zip. Upload those rather than zipping a folder by hand. AMO requires the source because the submitted code is produced by a build step: submit the repository archive and state the build command, which is `npm ci && npm run build`. `npm run lint:amo` must be clean of errors first; the `tabGroups` and `permissions.request` warnings about Firefox 115 are expected and are guarded by capability checks at runtime. |

---

## Table S13: Answer engine readiness

Store listings are increasingly summarised rather than read. Five things make a
listing quotable, and all five are done above.

| | What | Where |
|---|---|---|
| 1 | A self contained definition in the first sentence, with the product name as the subject | First line of the detailed description |
| 2 | Specific numbers rather than adjectives, because a number is citable and "fast" is not | "about nine seconds", "199 of 200", "132 characters" |
| 3 | Claims that can be verified against another source on the same page | The privacy answers in Table S8 match the description word for word |
| 4 | Comparisons stated as facts about us, never as claims about a named competitor | "Most exporters give you a list of links" |
| 5 | The same facts published in a machine readable form off the store | `llms.txt` and `llms-full.txt` on the website, plus `SoftwareApplication` and `FAQPage` structured data |

The website carries the structured data that the store listing cannot: see
`scripts/site/pages/index.html` for the `SoftwareApplication` and `FAQPage`
graphs, and `scripts/site/llms-full.txt` for the version written for models.

---

## Table S14: The Chrome Web Store dashboard, field by field

Everything the dashboard asks for, in the order its tabs present it, with where
the answer is. **Title** and **Summary** are not typed in: they come from the
manifest inside the package, which is why the package is uploaded first.

The dashboard changes more often than this file. Where it asks for something not
listed here, that is a question to answer and record, not a sentence to improvise.

| Dashboard tab | Field | What to enter | Source |
|---|---|---|---|
| **Package** | Upload new package | `dist/artifacts/tabspack-1.3.0-chrome.zip` | `npm run pack` |
| **Store listing** | Title | Read from the manifest: `TabsPack: Cross Browser Tab Export & Restore` | Table S3 |
| | Summary | Read from the manifest, 129 characters | Table S4 |
| | Description | The block in "Detailed description", pasted exactly | Above |
| | Category | Workflow & Planning. Check it is still offered; the store has renamed categories before | Table S5 |
| | Language | English | Table S5 |
| | Store icon | `assets/store/store-icon-128.png` | Table S10 |
| | Global promo video | `https://www.youtube.com/watch?v=NX38kZvCjc0`. Made Public and entered in the Global promo video field on 2026-12-16T13:19:10+00:00, after 1.3.0 was approved; the listing change is pending review while 1.3.0 stays live. Title and description in Table S15 | Table S15 |
| | Screenshots | The five, in the order in Table S10 | Table S10 |
| | Small promo tile | `assets/store/promo-small-440x280.png` | Table S10 |
| | Marquee promo tile | `assets/store/promo-marquee-1400x560.png` | Table S10 |
| | Official URL | Leave empty unless the site is verified in Google Search Console under your account. It is an unverified claim otherwise | Table S9 |
| | Homepage URL | `https://palworks.github.io/tabspack/` | Table S9 |
| | Support URL | `https://palworks.github.io/tabspack/contact/` | Table S9 |
| | Mature content | No | Table S9 |
| **Privacy practices** | Single purpose | The paragraph in Table S8, pasted exactly. It names one purpose and says why each feature belongs to it, which is what a reviewer checks | Table S8 |
| | Permission justification, one per permission | `tabs`, `storage`, `downloads`, `alarms` from 1.1.0, `favicon` on Chrome and Edge only, the optional `tabGroups`, and the optional support and sync hosts, word for word | Table S6 |
| | Are you using remote code? | No. Everything runs from the package, and the content security policy pins scripts to it | Table S8 |
| | Data usage | The answers in Table S8. Two need care: a support message the user chooses to send is "personal communications", and its reply address is "personally identifiable information", both sent only when the user presses Send, and only to answer them. And since ADR-063, tick **User activity** for the anonymous usage counts, which are on by default with a switch in Settings | Table S8 |
| | The three certifications | Tick all three: not sold, not used for anything unrelated to the single purpose, not used for creditworthiness or lending | Table S8 |
| | Privacy policy URL | `https://palworks.github.io/tabspack/privacy/` | Table S9 |
| **Distribution** | Visibility | Public. Choose Unlisted for a soft launch where only people with the link can install it | Table S9 |
| | Regions | All regions | Table S9 |
| | Pricing | Free. The store has no payments of its own any more | Table S9 |
| **Account** | Trader or non-trader declaration | Required for listings shown in the EU. A trader's contact details are shown publicly on the listing. Which one applies is a question about how palworks.ai operates, and it is yours to answer rather than mine | Not in this repository |
| | Verified contact email | Must be verified before the first submission is accepted | Your developer account |

## Table S15: The YouTube upload for the promo video

**Uploaded 2026-12-16T08:42:17+00:00** to the palworks ai channel as **https://youtu.be/NX38kZvCjc0**, Unlisted (made Public 2026-12-16T13:19:10+00:00), with every field below, tags (tab manager, save tabs, restore tabs, export tabs, tab sync, browser extension, Chrome extension, Firefox add-on, Edge extension, session manager), language English, category Science and technology, no paid promotion, and "No" to the altered or synthetic content question. YouTube's checks found no issues. The description's link is not clickable until the channel completes YouTube's one-off phone verification. Make it Public when 1.3.0 is live, if it should also be found on YouTube.

| Field | Value |
|---|---|
| File | `assets/promo/tabspack-promo-1080p.mp4` |
| Title | TabsPack: save, sync and restore your browser tabs in Chrome, Edge and Firefox |
| Description | TabsPack packs every open tab into one small file and puts them back exactly as they were: the same windows, the same order, pinned tabs and tab groups, in the same browser or a different one. Optional sync, encrypted on your device, shows every device's tabs on one page and copies or moves tabs between them. Free and open source. Website: https://palworks.github.io/tabspack/ |
| Thumbnail | `assets/promo/youtube-thumbnail.png` |
| Visibility | Public or Unlisted. Not Private, which the listing cannot play |
| Audience | Not made for kids |
| Chapters | None. Thirty three seconds does not need them |

What the video shows, in order: the explainer story, now ending on its sync
beat (about 17 seconds), the five store screenshots (12.5 seconds), and the end
card, held.
It has no sound, which suits a listing that autoplays muted anyway.

**Before pressing Submit for review:** preview the listing from the dashboard and
read it once as a stranger would. The first screenshot and the summary are what
most people will ever see of it.

---

## Table S16: Edge Add-ons, field by field

**Edge has never received a version** (checked 2026-12-16T08:42:17+00:00: Edge Add-ons search finds no TabsPack). **Deferred 2026-12-16T12:32:36+00:00 by the maintainer**: Edge users install from the Chrome Web Store, and the usage counts decide when to list. When it happens, the first version comes from `dist/artifacts/tabspack-1.3.0-edge.zip`, the same build as Chrome's. The limits marked [Unverified] are from memory of the Partner Center form and must be checked on the form itself.

| Section | Field | What to enter | Source |
|---|---|---|---|
| Packages | Package | `dist/artifacts/tabspack-1.3.0-edge.zip` | `npm run pack` |
| Availability | Visibility and markets | Public, all markets | Table S9 |
| Properties | Category | Productivity | Table S5 |
| | Privacy policy | Required, because the Support page can send a message and usage counts are sent: `https://palworks.github.io/tabspack/privacy/` | Table S9 |
| | Website | `https://palworks.github.io/tabspack/` | |
| | Support contact | `support@palworks.ai` | |
| | Mature content | No | |
| Store listing | Display name | From the package: `TabsPack: Cross Browser Tab Export & Restore` | Table S3 |
| | Description | The box under "Detailed description", pasted exactly. [Unverified] Edge wants at least 250 characters | Above |
| | Short description | The Table S4 summary | Table S4 |
| | Extension logo, 300 by 300 | `assets/store/logo-300x300.png` | Table S10 |
| | Small promotional tile, 440 by 280 | `assets/store/promo-small-440x280.png` | Table S10 |
| | Large promotional tile, 1400 by 560 | `assets/store/promo-marquee-1400x560.png` | Table S10 |
| | Screenshots | The five, in the Table S10 order | Table S10 |
| | YouTube video | The same link as the Chrome listing, once uploaded | Table S15 |
| | Search terms | [Unverified] up to seven: tab manager, export tabs, restore tabs, session manager, tab backup, save tabs, move tabs to Firefox | Table S2 |
| Submission | Notes for certification | "TabsPack requests no host permission at install. It sends anonymous usage counts (feature names from a fixed list, a random installation number, no addresses or titles) to its own relay while the switch in Settings is on, which it is by default; the relay answers CORS, so no host permission is involved. Otherwise it makes no network request unless the user presses Send on the Support page or signs in to optional sync, which the browser's own permission prompt gates. `alarms` wakes the worker about half a minute after the tabs change, to update a local recovery copy of the open tabs, on the interval the user chose for automatic saves (always on, every 30 minutes by default), and, only while signed in to optional sync, every 5 minutes to check for tabs the user copied or moved to this device from another of their own. Nothing it keeps leaves the device except, when signed in, the encrypted sync copy." | |

## Table S17: Firefox AMO, field by field

| Field | What to enter | Source |
|---|---|---|
| Upload | `dist/artifacts/tabspack-1.3.0-firefox.xpi`, listed on this site | `npm run pack` |
| Source code | Yes. `dist/artifacts/tabspack-1.3.0-source.zip` | `npm run pack` |
| Name | From the package | Table S3 |
| Add-on URL | `tabspack` | |
| Summary | The Table S4 summary. [Unverified] AMO allows 250 characters | Table S4 |
| Description | The detailed description box. AMO renders Markdown, so the headings and lists survive as written | Above |
| Categories | Tabs; and Bookmarks if a second is allowed | Table S5 |
| Support email and website | `support@palworks.ai`, `https://palworks.github.io/tabspack/contact/` | |
| Licence | GNU Affero General Public License v3.0 only (AGPL-3.0-only) | `LICENSE` |
| Privacy policy | Paste `PRIVACY.md`, or its site URL if the form takes one | `PRIVACY.md` |
| Homepage | `https://palworks.github.io/tabspack/` | |
| Screenshots | The five 1280 by 800 PNGs | Table S10 |
| Notes to reviewer | The text submitted with 1.3.0, kept below this table: the build (Node 22, `npm ci && npm run build`, byte identical), then what is new for review (sync and its data consent, usage counts off by default, support, the uninstall page), then how to test | `docs/store/submission.md` |
| Release notes | The text submitted with 1.3.0, kept below this table | CHANGELOG.md |
| Compatibility | Firefox only. Not Firefox for Android: it has no windows and no tab groups, so most of TabsPack has nothing to work on | |
| Data collection | Declared in the manifest, and the form reads it from there: required `none`; optional `technicalAndInteraction` (usage counts, ADR-063, off until the user turns it on), `browsingActivity` (sync), `personalCommunications` and `personallyIdentifyingInfo` (support) | ADR-048, ADR-063 |

**Submitted 2026-12-16T08:42:17+00:00** as version 1.3.0 (AMO version id 6869175), Firefox only, with the source archive. AMO's validator: 0 errors, 60 warnings, every one the Firefox 115 compatibility note explained in docs/store/submission.md. In the same session the listing was brought up to date: description from the block above, privacy policy 1.11 pasted from PRIVACY.md (AMO had 1.4), the five screenshots of Table S10 with captions, the T icon, and the licence for 1.3.0 set to GNU AGPL 3.0 only (1.1.0 was published as MIT and keeps it).

Release notes, as submitted:

```text
Version 1.3.0

- Optional sync, encrypted on your device: sign in with a code sent to your email, see every device's tabs on one page, and copy or move tabs between them. Nothing is sent until you sign in.
- One Sessions page for everything you saved. Saved tabs open asleep, so a large session does not slow the browser.
- With sync on, the toolbar popup lists the tabs of your other devices.
- Saving is always on: a recovery copy of your open tabs, and automatic snapshots.
- Support messages take a subject, a reply address and up to three screenshots or a recording.
- Anonymous usage counts, off by default in Firefox and asked for through Firefox's own data consent.
- A Firefox container that does not exist on this computer no longer stops a restore; the tab opens without it.
- A new icon, and many fixes. The full list: https://github.com/PalWorks/tabspack/blob/main/CHANGELOG.md
```

Notes to reviewer, as submitted:

```text
BUILD
Node 22 LTS with npm 10 (CI also builds on Node 20). In the source archive: npm ci && npm run build. The Firefox package is the folder dist/firefox; the uploaded .xpi is that folder zipped by npm run pack. On 2026-12-16 the source archive was unpacked into an empty folder, built, and diff -r found no difference from the uploaded package. The source archive is attached to this version.

WHAT IS NEW IN 1.3.0 FOR REVIEW
1. Optional sync, off until the user signs in on the Settings page with a six digit code sent to their email. Pressing Sign in calls permissions.request for the optional host https://tabspack-sync.palworks.ai/* together with data_collection ["browsingActivity", "personallyIdentifyingInfo"] (retried without the data_collection key on Firefox 115 to 139, which predate it). Tabs are encrypted on the device with AES-GCM before upload; the data key is created on the first device and passed to the user's other devices only wrapped with ECDH after the user approves them, so the server stores ciphertext it cannot read. Server source: server/sync-worker in the archive.
2. Anonymous usage counts: optional technicalAndInteraction, OFF by default in Firefox, requested with permissions.request({ data_collection: ["technicalAndInteraction"] }) when the user turns the switch on in Settings. Event names from a fixed list, a random installation number and tab counts as ranges; never an address, title, site or email. Sent to our relay, https://tabspack-support.palworks.ai, which answers CORS (no host permission) and forwards without the IP address. Revoking the consent in Firefox stops sending.
3. Support messages (unchanged since 1.1.0): optional personalCommunications and personallyIdentifyingInfo, requested with the relay host when the user presses Send.
4. runtime.setUninstallURL opens a short optional survey page on our own site. The installation number is added to that address only while the usage count consent is held.

No remote code, no eval, no content scripts; the CSP is script-src 'self'. The 60 linter warnings are expected: tabGroups, tabs.group and commands.openShortcutSettings arrived after Firefox 115, and every call sits behind a capability probe, so Firefox 115 to 138 run everything except tab group titles and colours.

TESTING
No account is needed for export, import, restore, Sessions and snapshots. Sync needs any email address that can receive the code; testing it on two Firefox profiles shows the device approval and copy or move between them.
```
