# TabsPack

**Export, move, share and restore browser tabs across browsers, using an open, offline first format.**

[![Status](https://img.shields.io/badge/status-1.0.0%20in%20review%2C%201.1.0%20built-yellow)](docs/ROADMAP.md)
[![Licence](https://img.shields.io/badge/licence-AGPL--3.0-blue)](LICENSE)
[![Spec](https://img.shields.io/badge/format-tabspack%20v1%20draft-lightgrey)](docs/SPEC.md)
[![Browsers](https://img.shields.io/badge/browsers-Chrome%20%7C%20Edge%20%7C%20Firefox-informational)](PLAN.md#5-browsers)

> **Project status (updated 2026-12-16T13:19:10+00:00): 1.3.0 is live on the [Chrome Web Store](https://chromewebstore.google.com/detail/tabspack-cross-browser-ta/bgomldlmhkecjeceibdphdkoencnghjm) and on [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/tabspack/), both approved on 2026-12-16.** Milestones M0 to M9 are done. 1.3.0 adds optional encrypted sync, one Sessions page with copy and move between devices, always-on saving, support attachments, anonymous usage counts with a switch, and a new icon: see the CHANGELOG. The extension exports your tabs to `.tabspack.json`, a URL list or the clipboard, imports a pack back, reads the export files of seven other tab tools, restores 200 tabs without taking the browser down, keeps saved sessions, and has keyboard commands, settings, a theme and a translation layer. The cross browser matrix is green on Chrome, Edge and Firefox, there is a public site with the legal pages, and a support form that reaches us without a mail client.
>
> What is left is what a machine cannot do: [the manual checks](docs/MANUAL-CHECKS.md). An Edge Add-ons listing is deferred by the maintainer's decision (2026-12-16T12:32:36+00:00): Edge installs from the Chrome Web Store, and the usage counts show when Edge users are enough to justify one. The [`tabspack` npm package](https://www.npmjs.com/package/tabspack) is published. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Contents

- [Why](#why)
- [What it does](#what-it-does)
- [The format](#the-format)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Install](#install)
- [Getting started](#getting-started)
- [Project structure](#project-structure)
- [Testing](#testing)
- [Roadmap](#roadmap)
- [Documentation map](#documentation-map)
- [Privacy](#privacy)
- [Contributing](#contributing)
- [Licence](#licence)
- [Acknowledgements](#acknowledgements)

## Why

Every tab tool optimises for reducing tabs, saving memory or turning tabs into bookmarks. None of them solves movement. Migrating browsers, backing up a research session, handing a colleague the 40 tabs from a meeting, recovering after a profile reset: all of these need a file you can read, keep and open somewhere else.

We read the source of four existing extensions before writing a line of this plan. Three of them, TabsDump, Export Tabs and Copy All URLs, are exporters with no working import. The fourth, Tab Session Manager, restores faithfully but persists its own internal session object, so its files are a private dump rather than an interchange format. There is no widely adopted open format for browser sessions comparable to CSV for tables, OPML for feeds or ICS for calendars.

TabsPack is that format, plus the reference extension that reads and writes it.

## What it does

Working today:

- **One Sessions page.** Open now lists every browser profile on every computer you sync, then its windows, then its tabs, each with when it was opened, its site icon, its address and how long it has been open; then your Recent sessions and your Saved ones. Tick any tabs, on any device, and Save, Export or Copy them to any window. Drag tabs onto a window to copy them, hold Shift to move them, and every result shows in one bar at the bottom, green, red or grey, with Undo where it can be undone. ADR-056.
- **Export** all open tabs, a window, a saved session or just the tabs you ticked, to `.tabspack.json`, a plain URL list or flat JSON, from the Export icon.
- **Captured faithfully:** window position and state, tab order, pinned tabs, the active tab, muted and unloaded tabs, opener relationships, and tab groups with title, colour and collapsed state.
- **Filters** for duplicates, non web pages, pinned tabs, tab age, a wildcard exclude list and sorting, with every dropped tab named in the report.
- **See which tabs died months ago.** The export panel can leave out anything untouched for a month, three months, six months or a year, and the Sessions page shows how long each tab has been open. It never guesses: a pinned tab is never called old, and a tab the browser gives no date for is counted separately and never dropped.
**Website:** <https://palworks.github.io/tabspack/> &nbsp;·&nbsp; **Privacy:** <https://palworks.github.io/tabspack/privacy/>

- **Your tabs stay on your machine unless you choose to sync.** No account needed and no host permission at install, so TabsPack can read no site. Your tabs leave only with optional sync, end to end encrypted, after you sign in; a support message goes only when you press Send. Anonymous usage counts (feature names, never addresses, titles or email) go to our own relay while the switch in Settings is on: on by default in Chrome and Edge, off by default in Firefox (ADR-063). `npm run lint` enforces that exactly two files in the source can make a request, each to its own address.
- **Import** a pack with the Import icon: it lands in Saved, where you can expand it window by window before anything opens.
- **Restore without freezing the browser.** Open creates every tab asleep, always, so a 200 or 2000 tab session costs almost nothing until you click a tab. The one tab you land on in each window loads, and the rest wait for you. There is no setting for it, by design: ADR-058.
- **Suspended tabs come back as pages, not as placeholders.** A tab parked by The Great Suspender, Tiny Suspender, Auto Tab Discard or a fork of any of them is read back to the address it stands for, on export and on import, and the count is reported. Without this, a session full of suspended tabs exports as a list of pages no browser will reopen.
- **Told, never guessed.** Every validation failure carries the path into the file and a suggested fix, and every restore reports what was skipped, already open, ungrouped or impossible to open. Addresses no extension may open are listed on a page of their own instead of vanishing.

- **Import from other tools.** Tab Session Manager, Session Buddy JSON and CSV, OneTab, Markdown link lists, browser bookmark exports, flat JSON and plain lists of addresses, all detected by what is in the file rather than by its name. Each import states what the source format could not carry.

- **Saved sessions**, kept locally, for the days when you do not want to think about where a file went. Rename, export or delete one, combine several into one, and find and remove duplicate tabs (open here, inside saved sessions, or whole sessions that repeat) from one Duplicates button.
- **Always-on protection.** A recovery copy of your open tabs means a crash, or a browser that starts without your tabs, ends with TabsPack offering to reopen what is missing, asleep. Automatic saves run every 30 minutes by default (5 minutes to a week, or your own interval), skip the times nothing changed, and keep the newest ten. Recent keeps your last five browser sessions. None of it can be switched off, because nobody is better off without it: ADR-058.
- **Keyboard commands** for exporting all windows, exporting this window and saving a snapshot, with no page in the way.
- **Auto sleep, off until you turn it on.** Settings, under Sleep, puts tabs you have not used for a while to sleep (15 minutes to a day, or your own number) with your browser's own sleep, on Chrome, Edge and Firefox. No page of ours stands in for the tab, and there is no page script or host permission. The popup says why the tab in front stays awake (pinned, playing sound, kept awake, on your never-sleep list, or a browser page), and one button fixes it. A sleeping tab reloads when you return to it, and anything typed and not saved is lost. Five keyboard commands with no default keys, right-click items on the page and the toolbar button (and the Firefox tab strip), and a Sleep window button on each window of the Sessions page. ADR-068, ADR-069.
- **Sort this window.** One button in the popup sorts the tabs of the window you are in, never another window, by site, by title or in your own site order, and the same tab never moves twice. Undo puts the old order back for 30 seconds. Pinned tabs stay put unless you ask, tab groups keep their place, sleeping tabs stay asleep, and closing duplicates while sorting is off until you turn it on. Two keyboard commands with no default keys and a right-click item. No new permission. ADR-070.
- **Optional encrypted sync, free during launch.** See the open tabs of your other browsers and computers, grouped by computer and browser profile with names you choose once, open them here asleep, and copy or move tabs between any of their windows: a move closes the original only after the copy has arrived. Sign in with your email and a 6 digit code; there is no passphrase: your first browser makes the encryption key, and each further browser is approved with one click on a browser that already syncs, after both show the same 2 digit number. Your tabs and device names are encrypted before anything leaves, so the server cannot read them. Each browser uploads only its own copy, at most every 5 minutes and only when its tabs changed, and private windows are never synced. Sign out, remove a device or Start fresh at any time. Off until you sign in. ADR-051, ADR-053, ADR-059, ADR-060, [docs/SYNC.md](docs/SYNC.md).

- **Support from inside the extension.** A subject, a message, your email so we can answer, and up to 3 screenshots or a recording, checked by their contents and with location details stripped from JPEG and PNG before they reach us. ADR-061.
- **A short Settings page, a theme and translations.** Sync, automatic saving and your keyboard shortcut; one icon that cycles System, Light and Dark; every string read from `_locales`.

Deliberately not in scope: accounts for anything but sync, AI features and bookmark management. Send a tab to another device and paid sync are planned for later. See [PLAN.md](PLAN.md) section 7.

## The format

A `.tabspack.json` file is UTF-8 JSON that a person can read and hand edit. Only `url` is mandatory on a tab.

```json
{
  "format": "tabspack",
  "schemaVersion": 1,
  "exportedAt": "2026-09-24T08:29:40+05:30",
  "windows": [
    {
      "id": "w1",
      "name": "Research",
      "state": "maximized",
      "groups": [{ "id": "g1", "title": "AI", "color": "blue", "collapsed": false }],
      "tabs": [
        { "index": 0, "url": "https://example.com/pinned", "title": "Pinned reference", "pinned": true },
        { "index": 1, "url": "https://example.com/a", "title": "Example A", "active": true, "groupId": "g1" }
      ]
    }
  ]
}
```

Two rules make it durable: a reader ignores fields it does not understand, and preserves them when it rewrites the file. The full normative description is in [docs/SPEC.md](docs/SPEC.md). Third party implementations are encouraged: writing your own reader or writer from the specification needs no licence from us.

The JSON Schema has a canonical address, and it resolves:

<https://palworks.github.io/tabspack/schema/tabspack.v1.schema.json>

The site serves the same bytes as `schema/` in this repository, and the build fails if the two disagree or if the schema's `$id` stops matching the path it is published at.

To read or write the format from code, the reference reader and writer are an npm package, [`tabspack`](https://www.npmjs.com/package/tabspack) (source in [`packages/tabspack`](packages/tabspack/README.md)), compiled from the extension's own source so the two cannot disagree:

```js
import { read, write, validate } from "tabspack";
```

## Architecture

One source tree, two manifests, no server, no network, one runtime dependency.

```
popup            sync hub: account and sync status, approve a joining browser,
                 save open tabs, other devices' tabs to open here; files hand
                 off to the manager
manager page     everything else, on one rail: Sessions (open now on every
                 device, recent, saved, export, import, copy and move),
                 settings, support, about. All file work
service worker   keyboard commands, badge, and writing a file when asked by one
placeholder page addresses a restore could not open, as inert text
```

Two models, deliberately: `TabsPackFile` is the public wire format, `Session` is the internal model, and only the serializer bridges them. Nothing outside `src/core/adapter/` may touch `browser.*`, which is what makes one codebase serve Chromium and Gecko. Details and the nine step restore order are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript, `strict` | The published JSON Schema is generated from the types, and schema migrations are type checked |
| Build | esbuild | One config, no framework, no runtime bundler |
| Extension platform | Manifest V3 | Required by Chromium stores, supported by Firefox |
| Cross browser | `webextension-polyfill`, vendored | The only runtime dependency. Promises on Chromium, native on Gecko |
| UI | Plain HTML, CSS and ES modules | The UI is a list, a tree and a few buttons. A framework would be the largest thing in the bundle |
| Storage | `storage.local` | `storage.sync` cannot hold snapshots. See ADR-007 |
| Tests | node unit tests plus a manual cross browser matrix | `core/` is testable without a browser because of the adapter rule |

## Install

| Browser | Where |
|---|---|
| Chrome, and Brave, Vivaldi or any Chromium browser that installs from it | [Chrome Web Store](https://chromewebstore.google.com/detail/tabspack-cross-browser-ta/bgomldlmhkecjeceibdphdkoencnghjm) |
| Edge | The Chrome Web Store link above, after allowing extensions from other stores. A separate Edge Add-ons listing is deferred until there is demand |
| Firefox | [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/tabspack/) |
| Code that reads or writes the format | `npm install tabspack`, [npmjs.com/package/tabspack](https://www.npmjs.com/package/tabspack) |

## Getting started

```bash
npm install
npm run build          # produces dist/chrome and dist/firefox
npm run verify         # typecheck, lint, schema check, tests, budgets, build
```

| Command | What it does |
|---|---|
| `npm run build` | Builds both targets. `--watch` for development |
| `npm run typecheck` | `tsc --noEmit`, strict |
| `npm run lint` | The project rules: adapter boundary, no `innerHTML`, no network outside two files, no unexplained `any`, exact manifest permissions, no deploy ids in a committed config, and the schema's `$id` matching the address the site publishes it at |
| `npm test` | Unit suite plus schema conformance over the fixture corpus |
| `npm run schema:check` | Fails if the generated schema no longer matches the types |
| `npm run perf` | The performance budgets in `test/tools/bench.ts` |
| `npm run smoke` | Loads the build into a real Chromium and drives both surfaces. Local only |
| `npm run fixtures`, `npm run assets` | Regenerate fixtures, the extension icons and Edge's store logo |
| `npm run store-art` | Photograph the built extension and compose the Chrome Web Store screenshots, tiles and store icon. `npm run store-art:compose` recomposes from the committed captures without a browser |
| `node scripts/privacy-plain.mjs` | `PRIVACY.md` as plain text in `dist/artifacts/privacy-plain.txt`, for store forms that render no Markdown |
| `npm run pack` | Every store archive into `dist/artifacts/`: Chrome, Edge, the Firefox `.xpi` and the source zip AMO asks for |
| `npm run package:build`, `npm run package:test` | Build the `tabspack` npm package from the extension's own reader and writer, and prove the packed tarball works installed outside the repository |
| `npm run video` | Render the 30 second promo video and its YouTube thumbnail from the explainer and the store screens |
| `npm run icons:compare` | Renders every candidate in `assets/candidates/` at 16, 32, 48 and 128 in both themes. A mark is chosen at 16 px in a toolbar, not at 128 on a slide |

Then load it unpacked:

- Chrome or Edge: open `chrome://extensions`, enable Developer mode, Load unpacked, select `dist/chrome`
- Firefox: open `about:debugging#/runtime/this-firefox`, Load Temporary Add-on, select `dist/firefox/manifest.json`

### Trying sync between two devices

The sync server is live at `tabspack-sync.palworks.ai`, so a local build talks to it with no setup:

1. On each device: `git pull`, `npm install`, `npm run build`, then load `dist/chrome` or `dist/firefox` as above. A second browser profile on one machine works as a second device too.
2. On the first device, open the popup or the manager's Settings page, turn on Sync, allow the browser's prompt, enter your email and the 6 digit code it receives. This device makes the encryption key, then asks once which computer it is on and what to call this browser profile.
3. On the second device, sign in with the same email and the code. It shows a 2 digit number and "Waiting for approval". On the first device a banner shows the same number: press Approve. The second device then asks for its computer and profile names too; pick the same computer if it is the same machine.
4. Once approved, change a tab on the first device, wait up to 5 minutes, then open the popup on the second. The first device appears under Open now on the Sessions page. Tick a tab there and Copy to a window here, or drag it with Shift held to move it; the original closes once the copy has arrived.

The full check, including Not me, Start fresh, sign out, remove device and private windows, is row 7 of [docs/MANUAL-CHECKS.md](docs/MANUAL-CHECKS.md); record the result there. `npm run sync:tally` shows the server's account and device counts (needs `server/sync-worker/.env`, which is not in the repository).

Full procedures, including release and rollback, are in [docs/PLAYBOOK.md](docs/PLAYBOOK.md).

## Project structure

```
PLAN.md                 single source of truth for scope and requirements
AGENTS.md               contract for AI agents and contributors
docs/
  SPEC.md               the .tabspack.json format, normative
  ARCHITECTURE.md       module layout, execution contexts, restore order
  DOMAIN.md             browser tab semantics and glossary
  ROADMAP.md            north star: every task and backlog item, phases and exit tests
  DECISIONS.md          architecture decision records
  LIMITATIONS.md        deliberate limits and browser constraints
  PLAYBOOK.md           how to build, add an adapter, change the format, release
  TESTING.md            test layers, fixtures, cross browser matrix
  CONTEXT_MAP.md        which file answers which question
  MANUAL-CHECKS.md      the four checks a machine cannot do, and how to do them
  store/                the listing text and every answer a store asks for
  proposals/            explored but not yet agreed work
  history/              superseded documents, kept for provenance
store_listing.md        the store dashboard fields, SEO, GEO and AEO tuned
src/                    core, adapter, ui, background: see ARCHITECTURE.md
_locales/en/            every string the interface shows
assets/                 the mark, the generated icons and the store tiles
scripts/                build, lint, schema, tests, fixtures, assets, contrast,
                        budgets, and the real browser runs
schema/                 tabspack.v1.schema.json, generated from the types, and
                        published at the address it declares as its own $id
website/                the public site, rendered by scripts/gen-site.mjs and
                        committed, so what is served is what is in the repository
server/support-worker/  the Cloudflare Worker that carries a support message
test/                   unit suite, fake browser, fixtures and the bench
manifest.chrome.json    Chromium manifest
manifest.firefox.json   Gecko manifest
```

## Testing

Three properties get the test budget: a file round trips without loss, a malformed file fails with a message you can act on, and an old file still opens. The round trip test is defined precisely in [docs/TESTING.md](docs/TESTING.md), and passing it on Chrome, Edge and Firefox is what makes the product's central claim true.

```bash
npm run verify        # typecheck, lint, schema, site, 309 tests, contrast, budgets, both builds, AMO's linter, the npm package
npm run smoke         # 129 checks against the built extension in a real Chromium
npm run matrix -- --target=chrome|edge --headed --grant-groups --keys
                      # the cross browser matrix against the Chrome or Edge on this machine
npm run matrix:firefox -- --headed --grant-groups
                      # the same rows against the installed Firefox, through geckodriver
npm run smoke:firefox # installs the Firefox package in a real Firefox
npm run perf:browser  # NFR-001, NFR-004 and NFR-005 on the built package
```

Matrix totals, run headed on a virtual display with a window manager on 2026-09-28, for 1.1.0: **Chrome 30 of 30, Edge 30 of 30, Firefox 26 of 28 with 2 skipped, nothing failed.** The configuration is part of that result; the same tree headless and without the flags reports three failures that are all the rig rather than the product, and [docs/TESTING.md](docs/TESTING.md) says so beside the number.

Four things no run reaches, because they need a person: answering the browser's own permission prompt, a real suspender's parked page, a keystroke Firefox actually acts on, and whether it looks any good. They are written up with the keys to press in [docs/MANUAL-CHECKS.md](docs/MANUAL-CHECKS.md).

## Roadmap

| Milestone | Contents | State |
|---|---|---|
| M0 | Skeleton, build, both manifests, capability probe, CI | Done |
| M1 | Export, serialization, file naming, schema frozen | Done |
| M2 | Import, validation, preview, restore engine, import report | Done |
| M3 | Search in the preview, filters, foreign format adapters | Done |
| M4 | Local snapshots, hotkeys, badge | Done |
| M5 | Options, theme, i18n, packaging | Done, except the store submissions |
| M6 | Suspended tab recovery, and a restore that survives 200 tabs | Done |
| M7 | Everything a real user's first session found | Done |
| M8 | A support relay, and a public site with the legal pages | Done |
| M9 | Durability and the `tabspack` npm package, 1.1.0 | Done |
| M10 | Demand test, 1.2.0 | Retired by ADR-051 |
| M11 | Optional encrypted sync, 1.3.0 | Merged and the server deployed; manual checks and store submissions open |

Release themes beyond v1, and the exit test for each milestone, are in [docs/ROADMAP.md](docs/ROADMAP.md).

## Documentation map

New here? Read in this order: this file, then [PLAN.md](PLAN.md), then [docs/DOMAIN.md](docs/DOMAIN.md), then [docs/SPEC.md](docs/SPEC.md), then [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and [docs/DESIGN.md](docs/DESIGN.md) before touching any interface. If you are an agent, [AGENTS.md](AGENTS.md) is mandatory. [docs/CONTEXT_MAP.md](docs/CONTEXT_MAP.md) says which file owns which question.

## Privacy

Unless you sign in to sync, TabsPack sends nothing about your tabs anywhere. It needs no account, requests no host permission at install, and an export never contains cookies, tokens, form data or storage contents. It makes a request in three cases: the Support page's Send button, which sends the message you wrote; optional sync, which sends your tabs end to end encrypted so the server cannot read them; and anonymous usage counts, which carry event names from a fixed list and tab counts as ranges, never an address, title, site, email or device name, and go through our relay to PostHog and Google Analytics without your IP address. Usage counts are on by default in Chrome and Edge and off by default in Firefox, with a switch in Settings under Privacy. The website loads Google Analytics only after you press Accept on its cookie banner. See [PRIVACY.md](PRIVACY.md), version 1.9, which is also the privacy policy the stores require.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Vulnerability reports go through [SECURITY.md](SECURITY.md), not the issue tracker.

## Licence

TabsPack is dual licensed.

- **AGPL 3.0.** The code is free software under the GNU Affero General Public License, version 3 only. See [LICENSE](LICENSE). Using the extension, at home or at work, places no obligation on you. If you modify it and distribute it, or run a modified version as a network service, you must publish your changes under the same licence.
- **Commercial licence.** If you want to build TabsPack code into a product without the AGPL's obligations, a paid commercial licence is available. See [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md).

The file format is open to everyone. Implementing `.tabspack.json` in your own code from [docs/SPEC.md](docs/SPEC.md) and the JSON Schema needs no licence from us; copying this repository's code into yours brings the AGPL with it, unless you hold a commercial licence.

Versions published before 13 December 2026 remain available under the MIT licence they were released with.

## Acknowledgements

This plan exists because other people published their work. Tab Session Manager by sienori set the fidelity bar and contributed the window creation fallback, the optional `tabGroups` permission trick and favicon compression. Copy All URLs contributed the filter pipeline, the wildcard exclude list and the `pendingUrl` fallback for unloaded tabs. TabsDump and Export Tabs showed, by their absence of an importer, exactly what was missing. Session Buddy set the expectation for restore speed.
