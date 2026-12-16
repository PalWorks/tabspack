# Decision Records

One record per decision that would be expensive to reverse. Newest last. A decision is never edited in place; it is superseded by a later record that names it.

Format: context, options considered, decision, consequence.

---

## ADR-001: Product name is TabsPack

Date 2026-09-24. Status accepted.

**Context.** The v0.9 BRD called the product TabPack and the format `.tabpack`. The repository folder says TabsPack. The name is embedded in the `format` field of every exported file, so changing it later invalidates other people's files.

**Options.** TabPack, closer to the original document. TabsPack, matching the repository and the plural subject of the product.

**Decision.** TabsPack, with `tabspack` as the literal value of the `format` field.

**Consequence.** All v0.9 references to TabPack are historical. The word appears in the manifest name, the store listings, the format field and the file extension, and is now fixed.

---

## ADR-002: File extension is `.tabspack.json`

Date 2026-09-24. Status accepted.

**Context.** A branded extension signals a format. An unbranded one maximises compatibility.

**Options.** `.tabpack` as in v0.9, brandable but unknown to every operating system, blocked by some mail and chat services, not previewable, and it hides the fact that the content is JSON. `.json`, universally accepted but anonymous. `.tabspack.json`, both.

**Decision.** `.tabspack.json`.

**Consequence.** Files open in any editor, pass attachment filters, and are still recognisable. Detection on import is by document shape, never by extension, so the choice does not constrain the importer.

---

## ADR-003: TypeScript with esbuild

Date 2026-09-24. Status accepted. Supersedes an earlier verbal recommendation of plain ES modules with no build step.

**Context.** The strategic asset is a published specification with a reference parser and, later, an SDK. The earlier recommendation of untyped modules optimised for a fast first ship and easy store review auditing.

**Options.** Plain ES modules, no build step, fastest to ship. TypeScript with esbuild, one config file and a build step.

**Decision.** TypeScript with esbuild. `src/types/tabspack.ts` becomes the machine readable source of the JSON Schema, and schema migrations are type checked.

**Consequence.** A build step exists, so store submissions ship compiled output and the repository must document how to reproduce the build. Source maps are not shipped to stores.

---

## ADR-004: Unknown fields are ignored for behaviour and preserved on rewrite

Date 2026-09-24. Status accepted.

**Context.** v0.9 said unknown fields must be ignored. The engineering plan said they must be preserved on round trip. Both rules are defensible and they conflict on rewrite.

**Options.** Ignore only, which means a file passing through TabsPack silently loses any field a newer version or a third party tool added. Preserve only, which risks acting on data we do not understand. Both, scoped.

**Decision.** Ignore for behaviour, preserve on rewrite. Written into SPEC.md section 7 as a MUST.

**Consequence.** The deserializer carries an unknown field bag per object and the serializer writes it back. Tests assert byte level survival of an unrecognised field through import and re export.

---

## ADR-005: No telemetry in v1, so no funnel metrics

Date 2026-09-24. Status superseded by ADR-063 (2026-12-15T07:48:23+00:00).

**Context.** v0.9 listed restore completion rate and crash free sessions as success metrics while also promising no telemetry by default. The two cannot both hold.

**Options.** No telemetry, losing every in product metric and relying on store dashboards and issue reports. Opt in anonymous counters, gaining the metrics at the cost of a privacy disclosure, a settings toggle and a network path in a product whose selling point is that it has none.

**Decision.** No telemetry. No network request of any kind ships in v1, and NFR-006 makes that testable.

**Consequence.** Quality is measured by issue reports and by the test matrix. Privacy first stops being a claim and becomes a verifiable property, which is the differentiator against every closed competitor.

---

## ADR-006: v1 ships to Chrome, Edge and Firefox together

Date 2026-09-24. Status accepted.

**Context.** Cross browser support is in the product name. Retrofitting the polyfill and the capability layer after a Chrome only release is more expensive than starting with them.

**Options.** Chrome first, Firefox later. All three at once.

**Decision.** All three at once. Chrome and Edge share one build. Firefox uses a second manifest over the same source. Brave, Opera, Vivaldi and Arc work from the Chrome build without a store listing.

**Consequence.** Three store submissions, three review processes and a two engine test matrix from M0. The adapter rule in ARCHITECTURE.md section 4 exists to make this affordable.

---

## ADR-007: Snapshots in `storage.local` only

Date 2026-09-24. Status accepted.

**Context.** Snapshots can be large. `storage.sync` is roughly 100 KB total with per item limits, and syncs across a user's machines.

**Options.** `storage.local` only. `storage.sync` for metadata plus `storage.local` for bodies, which introduces a partial sync failure mode where a machine lists a snapshot it does not have.

**Decision.** `storage.local` only, one key per snapshot plus a metadata index.

**Consequence.** Snapshots do not follow the user across machines. The answer to that need is the export file, which is the whole point of the product. Retention policy is still an open question in PLAN.md section 17.

---

## ADR-008: MIT licence, public repository

Date 2026-09-24. Status superseded by ADR-052 on 2026-12-13.

**Context.** The specification only becomes a standard if other implementers can read it and copy the parser without friction. All three reference extensions studied are permissively licensed or public.

**Options.** MIT and public. A source available licence. Private.

**Decision.** MIT, public, with the specification, the JSON Schema, a reference parser and sample files published in the repository.

**Consequence.** Competitors can implement the format, which is the intent. Contribution rules and a security policy are therefore required before the repository is made public.

---

## ADR-009: Import and export live on a full extension page, not the popup

Date 2026-09-24. Status accepted.

**Context.** A browser action popup closes on focus loss, including when a file picker opens. The reference extensions all put their work in the popup, and Export Tabs in particular loses its state whenever the popup closes.

**Options.** Popup only, simplest. Popup plus a manager page.

**Decision.** The popup is a launcher with one click export and a tab count. All import, preview, selection, restore and snapshot management happen on a manager page opened in a tab.

**Amended 2026-09-25.** The popup still hosts no file work, but it names import. The button sits beside export and opens `manager.html#import`, which lands on the import task with the file button focused. The first version left import unnamed in the launcher, which reads as a product that only exports.

**Consequence.** Two UI surfaces to build and style. Restore runs in a page context that cannot be terminated mid flight, which a service worker can be.

---

## ADR-010: Foreign format import is in v1, not deferred

Date 2026-09-24. Status accepted.

**Context.** v0.9 scoped import to TabsPack, plain text and JSON. The product's primary user story is migration, and the people migrating already store their sessions in Session Buddy, Tab Session Manager or OneTab.

**Options.** Defer foreign adapters to v2. Ship them in v1.

**Decision.** Ship the adapters in SPEC.md Table S5 in v1, at milestone M3.

**Consequence.** A fixture per source format and a normalisation test per adapter. Adapters never invent fidelity the source does not carry.

---

## ADR-011: The plain text export includes titles behind a toggle

Date 2026-09-24. Status accepted. Closes PLAN.md section 17 question 1.

**Context.** Plain text export does not round trip, so it exists purely for pasting into notes, tickets and chat. A URL only list is the cleanest input for other tools. A title plus URL list is far more readable for a human.

**Options.** URLs only, simplest and most machine friendly. Titles and URLs always, friendlier but noisier and worse as input to other tools. A toggle.

**Decision.** URLs only by default, with an include titles toggle. The toggle costs one setting and one branch in the formatter.

**Consequence.** FR-004 carries the toggle. The UI continues to label both text and flat JSON exports as one way formats, so nobody mistakes them for a backup.

---

## ADR-012: Snapshot retention is a soft cap with a warning, never automatic deletion

Date 2026-09-24. Status accepted. Closes PLAN.md section 17 question 2.

**Context.** `storage.local` is finite, roughly 10 MB by default in Chromium unless `unlimitedStorage` is requested, which we will not request because it widens the permission set. Snapshots are the only copy of a session a user may have.

**Options.** Unbounded until writes start failing, which fails at the worst moment with no warning. A hard cap that deletes the oldest snapshot, which silently destroys the thing the product exists to protect. A soft cap that warns and then refuses to add more.

**Decision.** A soft cap, default 100 snapshots or 8 MB, whichever comes first. A warning at 80 percent. At the cap, saving is refused with a message offering export and delete, and nothing is ever deleted automatically.

**Consequence.** T-405 implements the guard. Automatic scheduled snapshots, B-101, must respect the cap, and B-103 exists so a rolling automatic series prunes duplicates by explicit user action rather than by silent eviction.

---

## ADR-013: The new tab page is not overridden

Date 2026-09-24. Status accepted. Closes PLAN.md section 17 question 3.

**Context.** Several competitors replace the new tab page with their session dashboard, which drives engagement and puts the product in front of the user constantly.

**Options.** Override by default, which maximises engagement. Override as an opt in setting. No override.

**Decision.** No override in v1. The manager page is opened deliberately, from the popup, a keyboard command or a bookmark.

**Consequence.** Recorded as B-601, declined. Reviewers scrutinise `chrome_url_overrides` and users resent a tool that takes over a surface they did not offer. A product whose entire pitch is that it does not take anything from you should not begin by taking the new tab page. Revisit only if users ask for it, and then as an explicit opt in.

---

## ADR-014: Project rules are enforced by a purpose built lint script, not eslint

Date 2026-09-24. Status accepted. Refines the wording of task T-004, which said "eslint rule".

**Context.** The rules that matter in this repository are specific to it: nothing outside the adapter may touch `browser.*`, no `innerHTML`, no network call or remote resource, no unexplained `any`, and an exact manifest permission set. General purpose lint rules add little on a four thousand line codebase with one contributor.

**Options.** eslint with a local plugin, which brings a dependency tree, a config format and a plugin API between each rule and its reason. A single node script that reads the files and applies the five rules directly.

**Decision.** `scripts/lint.mjs`, no dependency, roughly 150 lines, each rule next to the sentence in AGENTS.md that justifies it. Comments are stripped before scanning so prose never trips a rule.

**Consequence.** No formatter is enforced yet, which is acceptable while the codebase has one author, and is worth revisiting before outside contributions arrive. The five hard rules are checked on every build instead of being trusted.

---

## ADR-015: The offscreen permission is declared when the background clipboard path ships

Date 2026-09-24. Status accepted. Narrows PLAN.md Table P8 and task T-003.

**Context.** The plan declared `offscreen` as an optional permission from M0. At M1 every clipboard write happens in a page, which has a DOM and needs no offscreen document. The only caller that would need one is a keyboard command handled by the service worker, which arrives at M4.

**Options.** Declare it now, as planned. Declare it when something uses it.

**Decision.** Not declared until M4. The offscreen document and the service worker route exist in the source and degrade with a clear message, so the path is written and reviewed, just not permitted yet.

**Consequence.** Declaring a permission the build never exercises is exactly the permission creep AGENTS.md forbids, and reviewers ask about unused permissions. The manifest assertion in `scripts/lint.mjs` allows `offscreen` in the optional set, so adding it at M4 is a one line change.

---

## ADR-016: Group membership is preserved even when the tab groups API is absent

Date 2026-09-24. Status accepted.

**Context.** A browser without `tabGroups`, or with the optional permission ungranted, still reports `groupId` on each tab. The first implementation dropped groups entirely in that case, and a test caught it.

**Options.** Drop groups entirely, which loses knowable structure. Keep membership and invent a default title and colour, which writes values into a file that no browser ever reported. Keep membership and omit what was not read.

**Decision.** Keep membership, omit title, colour and collapsed state when the API did not supply them.

**Consequence.** A file exported without the groups API restores its groups on a browser that has it, with default titles and colours. The user notice now says titles and colours are unavailable rather than claiming groups are not captured.

---

## ADR-017: The reader is hand written, not driven by the published JSON Schema

Date 2026-09-25. Status accepted. Relates to T-201 and ADR-004.

**Context.** The format has a published JSON Schema, generated from the types. The obvious move is to validate imports with it, using ajv.

**Options.** Bundle ajv and validate against the schema, which is one implementation and no drift, but adds a runtime dependency against AGENTS.md section 2 rule 6, and makes the reader exactly as strict as the schema. Or hand write the reader.

**Decision.** Hand written, in `src/core/schema.ts`. The schema stays the contract for writers and is enforced in CI against every fixture by `scripts/schema-conformance.mjs`.

**Consequence.** The reader is deliberately more forgiving than the schema in seven documented ways, listed in SPEC.md Table S6, because a format whose selling point is that a person can hand edit it cannot reject a file for a missing export time. The risk is drift between the two, which `test/unit/schema.test.ts` holds down by asserting the reader's verdict on every fixture against `expectations.json`, the same file the schema run reads.

---

## ADR-018: A tab that cannot be opened stays selected in the preview

Date 2026-09-25. Status accepted. Relates to T-205 and to rule 7 of AGENTS.md section 2.

**Context.** A pack usually holds a few addresses no extension may open, such as `chrome://settings`. The preview flags them. The question is whether they start selected.

**Options.** Deselect them, which makes the restore count honest at a glance but means the restore never sees them, never reports them and never opens the placeholder page, so the user is told once in the preview and never again. Or keep them selected and let the restore report them.

**Decision.** They stay selected. The restore counts them, lists them and opens the placeholder page, while the button's label counts only what will actually open.

**Consequence.** The count on the button and the count in the tree differ, which the line above the tree explains: "6 of 6 selected, 1 will be skipped, 1 cannot be opened". This was found by a real browser: with the tabs deselected the placeholder page never opened, and the one lossy edge of the format was invisible.

---

## ADR-019: The tab groups permission is requested by a button in the preview

Date 2026-09-25. Status accepted. Narrows PLAN.md Table P8.

**Context.** `tabGroups` is an optional permission, requested at first use to avoid the Chrome update warning. First use is a restore of a pack that has groups.

**Options.** Request it inside the restore, which is where it is needed, but the request then sits behind several awaits and a browser only grants an optional permission inside a user gesture. Or ask for it with its own control before the restore.

**Decision.** A notice appears under the preview when the pack has groups and the permission is missing, with an Allow button beside it. The click is the gesture, and the sentence beside it says what is gained and that refusing still restores the tabs.

**Consequence.** One more thing on the page, shown only when it applies. Refusing is a first class path: `tabs.group` needs no permission, so the tabs are still grouped, and the restore reports that the titles and colours were not applied.

---

## ADR-020: One file imports as one pack

Date 2026-09-25. Status accepted. Relates to T-303 and T-304.

**Context.** Tab Session Manager and Session Buddy both export a file that can hold many saved sessions. A TabsPack pack is one session.

**Options.** Import every session and merge them into one pack, which invents a relationship between sessions the user kept apart. Import every session as several packs, which means the import surface stops being about one file and the preview has to grow a session picker. Or import the first and say so.

**Decision.** One file imports as one pack. The first session is read, and a warning names how many were in the file and what to do about the others.

**Consequence.** A user migrating a whole archive has to export their sessions one at a time from the other tool. That is the honest cost, and it is visible in the report rather than discovered later as a silent merge. A session picker in the preview is a reasonable M4 or later addition if anyone asks for it; it is not in Table R1 yet, deliberately.

---

## ADR-021: No offscreen document, because the background can write a file by itself

Date 2026-09-25. Status accepted. Supersedes ADR-015.

**Context.** ADR-015 kept the offscreen document in the source and deferred its permission to M4, on the assumption that a Chromium service worker cannot produce a file and would need one to make a blob URL. M4 is the milestone where a keyboard command has to write a file with no page open, so the assumption was measured.

**What the measurement said.** In a Chromium service worker with the built extension loaded: `URL.createObjectURL` is absent, `Blob` exists, and `chrome.downloads.download` accepts a `data:` URL and returns a download id. A Gecko MV3 background is an event page with a DOM, so it makes a blob URL directly.

**Options.** Declare `offscreen`, request it at first use and keep a document whose only job is to make a blob URL. Or write the file from the background by the route each engine already allows, and fall back to the manager page when neither works.

**Decision.** No offscreen document. `src/background/save-file.ts` tries a blob URL, then a data URL under 1.5 MB, then opens the manager page with the export it wanted. The offscreen source, its build entry and its 35 KB in each package are gone, and the `offscreen` permission is never requested.

**Consequence.** One fewer execution context, one fewer permission a store reviewer has to be told about, and a smaller package. The clipboard is now only ever written from a page, which is where every copy in the product already happens; `copyText` from a context with no DOM throws a message saying so rather than silently doing nothing. If a future feature needs a background clipboard write, this decision is the one to supersede, and the document to restore is in the history of this repository.

---

## ADR-022: The interface is translated, and the core's messages are its English fallback

Date 2026-09-25. Status accepted. Scopes T-503.

**Context.** T-503 asks for an i18n scaffold with English complete and no hard coded user facing string. Two kinds of string exist in this product: the words the interface renders, and the sentences `src/core/` produces when it validates a file or restores a pack, each of which carries a stable code, a JSON path and a suggested fix.

**Options.** Translate both, which means rewriting every core message as a parameterised template keyed by code, restructuring roughly a hundred sentences that are currently written where the decision that produces them is made, and doing it before a single second locale exists. Or translate the interface now and leave the core's messages as English defaults that a locale can override by code later.

**Decision.** Every string the interface renders comes from `_locales/en/messages.json`, enforced by three lint rules: no key without an entry, no entry without a use, and no English sentence written into markup or into a DOM call. The core keeps its messages, each with a code, and `renderIssues` is the single place that would consult a translation for one.

**Consequence.** A second locale translates the whole interface today and the validator's messages when someone needs them, which is the right order: the interface is what everybody sees, and an import error is what somebody sees on a bad day. The decision that produces a message stays next to the message, which is what keeps them honest, and the boundary is visible in `src/ui/shared/wording.ts`, where numbers become sentences. If the core's messages are ever translated, this decision is the one to supersede.

---

## ADR-023: A suspended tab is recovered to the page it stands for

Date 2026-09-25. Status accepted. Scopes T-601 to T-609.

**Context.** A tab suspender frees memory by replacing a tab's address with one of its own pages and keeping the real address inside it. To the browser, and therefore to every honest export, that tab is an extension page. It cannot be reopened by any other browser, it dedupes against nothing, `web pages only` drops it, and a sort by address files it under the suspender. A real export from a real session made this concrete: 34 tabs, of which 30 were parked by The Great Suspender (notrack) and 1 was an `edge://` page, leaving 3 that would open anywhere. A product whose promise is not losing tabs was losing seven out of eight.

**What the suspenders actually do**, read from their own source rather than assumed:

| Family | Page | Carrier |
|---|---|---|
| The Great Suspender and its forks, including (notrack) and The Marvellous Suspender | `suspended.html` | `#ttl=<enc>&pos=<n>&uri=<raw>`, with a legacy encoded `url=`. The `uri` value is not encoded and runs to the end of the string |
| Tiny Suspender | `suspend.html` | `?url=<enc>&title=<enc>&favIconUrl=<enc>`, with a legacy `#uri=&title=` |
| Auto Tab Discard, v2 dummy mode only | `plugins/dummy/page.html` | `?title=<enc>&href=<enc>&icon=<enc>` |
| Firefox reader mode | `about:reader` | `?url=<enc>` |

Chrome's Memory Saver, Edge's sleeping tabs, Firefox's tab unloading, and Auto Tab Discard's current build all use the native discard API, which keeps the address. They need nothing from us.

**Options.** Match on a list of extension ids, which is exact and stale the day a fork ships, and your own suspender is a fork of a fork. Or match on the shape of the address, as `core/adapters/detect.ts` already does for foreign formats. Or do nothing and leave the user to unsuspend every tab by hand before exporting.

**Decision.** Recover by shape, in `src/core/unsuspend.ts`, at two call sites: before the filters on export, and at the import boundary for files already written and for other tools' exports. Four named rules for the families above, then a generic rule for any extension page carrying an absolute http or https address in a parameter named `uri`, `url`, `u`, `href`, `target` or `originalUrl`. On by default, with a setting. Every recovery is counted and named, in the export report and on the line that describes an imported file.

The address that comes back is always an ordinary web address. An intermediate may be another wrapper, up to three deep, but `javascript:`, `data:`, `file:` and a browser's own pages stop the chain, so a recovery can never manufacture a dangerous address out of a harmless one. `src/core/urls.ts` judges it again before anything opens.

**What is not recorded.** The pack holds the page's address and nothing about the wrapper. A `suspendedFrom` field would add a v1 field no reader will use, for provenance the report already states. The scroll position a suspender keeps is dropped, because TabsPack does not model scroll and inventing a field for it would put it in the format forever. The suspender's own favicon is dropped, since a sleep icon beside a recovered page is a picture of something no longer true; a favicon the wrapper carried for the real page is kept.

**Consequence.** The generic rule is the one that can do damage: an extension page that legitimately carries a `?url=` would be rewritten. It is contained by requiring an absolute http or https value, by reporting every recovery rather than performing it silently, and by the setting. Twelve negative cases are in the suite, including an extension's own options page, and the risk is named in `docs/LIMITATIONS.md`. The user's own file is the regression test: 30 recovered, 33 of 34 openable, the `edge://` page the only one left behind.

---

## ADR-024: A restored tab is created unloaded

Date 2026-09-25. Status accepted. Amends FR-208.

**Context.** The default was to load the first 20 tabs of a restore and unload the rest. The people this product is for do not have 20 tabs. They have 50 to 200, which is why they are moving a session between browsers at all, and 20 pages loading at once on a machine already holding their working set is the moment the browser stops answering.

**Options.** Keep the threshold and document a recommendation nobody reads. Make the threshold zero, which reads as a magic number. Or state the behaviour as what it is, a toggle, and keep the threshold for the person who wants the old shape.

**Decision.** `unloadRestored` is on by default: every restored tab is created unloaded, except the one active tab per window, which no browser will leave unloaded. The threshold stays for when the toggle is off, and the options page disables it while the toggle is on rather than hiding it, so the number a user chose is still legible.

Gecko creates a tab unloaded and nothing else happens. Chromium has no such option, so the tab is created and unloaded straight after, and that flush runs once per batch with one batch of lag rather than once per window: a tab asked to unload in the turn it was created is still navigating and the browser refuses. The lag caps how many pages are ever loaded at one time at roughly the batch size, which is the difference between a 200 tab restore costing 8 tabs of memory and costing 200.

**Consequence.** A restore looks instant and costs almost nothing until a tab is opened. A recovered suspended tab comes back as an ordinary unloaded tab rather than as a page belonging to a suspender, which is the same memory result without depending on a third party extension: TabsPack never writes another extension's address into a tab. `adapter.discardTabs` now answers with the tabs it actually unloaded, so the report counts what happened rather than what was asked for. The path cannot be exercised in the headless Chromium the smoke run uses, where one `chrome.tabs.discard` call takes the browser down: measured, and recorded in `docs/LIMITATIONS.md` Table L3 and in the manual matrix, T-507.

---

## ADR-025: A tab is unloaded only once it has an address, and its new id is followed

Date 2026-09-25. Status accepted. Amends ADR-024. Scopes T-507.

**Context.** ADR-024 made every restored tab unload by default. The cross browser matrix, run against real Chrome 154, Edge 153 and Firefox 156 rather than against the headless browser the smoke run uses, found that this was quietly ruining the restore on Chromium. Both causes were measured with a probe, not deduced:

| What was measured | Result |
|---|---|
| `tabs.create` then `tabs.discard` immediately, the way the engine did it | The tab reports **no address at all**: `url` empty, `pendingUrl` empty, `title` empty. Activating it does not bring the page back. The page is gone |
| The same, waiting until the tab reports an address first | Address kept, title kept, unloaded as asked. The wait was **100 ms** |
| The id, either way | **Changes.** Chromium replaces the tab when it unloads it, and `tabs.discard` answers with a different tab id |
| Firefox, a pinned tab created with `discarded: true` | Reports itself unloaded, then loads anyway |

The consequences in the product were exactly as bad as they sound. A restore with unloading on produced blank tabs. Every id held after an unload was stale, so grouping, opener relationships, muting and the final activation all silently missed their tabs: a real Edge restore reported "2 restored ungrouped" for a pack whose group it had just created. And the older default was no defence, only a smaller blast radius: before ADR-024 the same loss hit every tab past the twentieth, so a 200 tab restore came back with 20 pages and 180 blank tabs.

**Options.** Unload only at the very end of a window, which keeps ids valid for the fixups but lets every tab in the window load first, which is the memory cost the feature exists to avoid. Or keep the per batch flush and deal with both facts directly.

**Decision.** Three changes, all in `src/core/restore.ts` and the adapter:

1. Before unloading a batch, each tab is given up to three seconds to report an address, polled every 15 ms. A tab that never reports one is unloaded anyway, because a tab that will not commit will not load either.
2. `adapter.discardTabs` answers with `{ from, to }` for every tab it unloaded. The engine queues **positions** rather than ids and rewrites `createdIds` from that answer, so grouping, openers and activation all act on tabs that still exist.
3. The report's unloaded count is recounted from the browser at the end rather than trusted from each creation, because of the Firefox pinned tab above. A count a user cannot check against their own tab strip is worth nothing.

**Consequence.** The lag of one batch means the wait almost never waits: the previous batch has long since committed. A restore of 200 tabs takes 14 seconds in Chrome, 21 in Edge and 8 in Firefox, and leaves 199 of them unloaded, measured. The fake browser now models both Chromium behaviours and the Firefox one, so the unit suite fails without any of the three fixes: eight tests fail without the wait, nine without the id remapping, one without the recount. `npm run matrix` is what found this, and it is the reason that script exists.

---

## ADR-026: Only a committed address counts as an address

Date 2026-09-25. Status accepted. Amends ADR-025. Scopes T-612.

**Context.** ADR-025 waited for a tab to report an address before unloading it, and the test for "has an address" was `url` or `pendingUrl`. That is wrong, and the whole matrix passed anyway.

`pendingUrl` is the address a tab is **on its way to**. `url` is the one it has **committed**. A tab reporting only `pendingUrl` has committed nothing, so the very condition ADR-025 was written to avoid was satisfied by the thing that proves it has not happened yet. Chromium sets `pendingUrl` on the first tick after `tabs.create`, so `settle` returned on its first poll, every time, and the discard landed mid flight.

Nothing caught it because every restore row in the matrix and every restore in the smoke run points at a port nothing listens on. A refused connection commits in well under a millisecond, so `url` was already set by the first poll and the `pendingUrl` branch never decided anything. Measured, on a real pack of 50 remote pages in Edge 153 and Chrome 154:

| Pack | Restored | Came back blank |
|---|---|---|
| 200 tabs on a refused local port, which is what the matrix ran | 200 | 0 |
| The user's own 50 tab session, real sites | 48 | **47** |

The user reported it as "errors in more than 50% of URLs". It was 47 of 48: `url` empty, `title` empty, `discarded` true, and no way to get the page back. The file was intact, so nothing was lost permanently, but a restore that destroys the session it is restoring is the worst defect this product can have, and it shipped past a matrix built specifically to catch this class of thing.

**Options.** Accept `pendingUrl` and lengthen the wait, which does not help, because the flag was never evidence of anything. Or wait for `url` alone and unload whatever has not committed by the deadline, which is what ADR-025 said in words and is still a loss. Or wait for `url` alone and never unload a tab that has not committed.

**Decision.** `settle` returns the ids that have actually committed, and the unload discards only those. A tab that has not committed by the batch's deadline is carried to the end of the window and tried once more; one that still has not is left loaded, and counted as loaded. **Memory is a cost. A lost address is a lost page.** The two are not traded against each other in either direction.

**Consequence.** Measured on the same 50 tab session: 48 restored, 0 blank, 46 unloaded in Chrome, 44 in Edge. It is slower, because the waiting is now real: 15 seconds in Chrome and 21 in Edge against 1.3 seconds to destroy it, with the progress line counting up throughout. The 200 tab local row is unchanged at 13 seconds, because those pages still commit immediately.

Two guards, because the unit suite alone did not fail and the matrix alone did not fail:

- The fake browser reports `pendingUrl` with an empty `url` while a navigation is in flight, and `commitReads` says for how many polls. A local page took one, which is why one was enough to pass. Three tests fail without the fix.
- The matrix serves its own pages, slowly, on a real socket: 24 tabs, 400 ms before the response headers, asserting that not one address was lost. That row is the one that did not exist, and it is the reason this got through.

---

## ADR-027: A refusal about one tab is not a verdict about the browser, and `about:blank` is not an address

Date 2026-09-25. Status accepted. Amends ADR-026. Scopes T-613.

**Context.** ADR-026 fixed the Chromium loss and the Firefox matrix then failed intermittently: one run in four lost an address from a four tab restore, and the tab came back `about:blank`, unloaded, with a title derived from the address it should have held. A four tab row cannot tell a rig problem from a browser one, so the row was rebuilt to name what was missing and print the tab strip. It then failed every run, and named two separate defects.

**The first.** Firefox refuses `tabs.create({ pinned: true, discarded: true })` with, in its own words, "Pinned tabs cannot be created and discarded." The engine's probe for whether a browser can create a tab unloaded is a `try` around that one call, and any refusal set `discardOnCreate = false` for the rest of the restore. The reference pack's first tab is pinned. So one pinned tab told the engine that Gecko could not create unloaded tabs **at all**, and every tab after it took the Chromium path of create, wait, unload, which is the path with something to lose.

**The second, which is what it then lost.** A new tab on Gecko reports `url: "about:blank"` while its navigation is in flight, not an empty string. ADR-026 had just made an empty `url` the test for "not committed yet", and `about:blank` is not empty, so the wait ended immediately and the unload landed mid flight all over again. Same defect, one layer down, hidden behind a guard that was measured on the other engine.

| Row | Before | After |
|---|---|---|
| The 4 tab restore, Firefox 156 | 2 of 4 addresses, twice in a row | 4 of 4, three runs in a row |
| The 200 tab restore, Firefox 156 | 200 of 200: the loss needed a pinned tab in the pack | 200 of 200 |
| `tabs.create` with `discarded: true`, 40 tabs, no pinned | 40 of 40 | 40 of 40 |

**Decision.** Two changes:

1. A pinned tab never asks to be created unloaded, on any engine, and a refusal of that pair never reaches the capability probe. Nothing is lost by not asking: Firefox loads a pinned tab straight after agreeing to unload it, which ADR-025 already had to work around. The cost is that a pinned tab restored on Gecko takes its title from its page rather than from the pack, like every tab on Chromium.
2. `about:blank` counts as an address only for a tab whose pack entry asked for `about:blank`. The engine already knows what each tab was asked for, so `settle` now takes that and compares, rather than testing a string for emptiness. A redirect still counts, because the tab has committed something of its own.

**Consequence.** Three consecutive Firefox runs at 25 of 25 rows, where the same harness failed two rows in two of six runs before. Both fixes are load bearing in the unit suite: two tests fail without the first, one without the second. The fake browser grew a `gecko` mode that reports `about:blank` while navigating and refuses the pinned pair in Firefox's own words.

The lesson is the one ADR-026 already paid for and did not fully learn. **A guard measured on one engine is a guard on one engine.** Both of these were introduced by a fix for the same class of defect, on the other engine, the same day.

---

## ADR-028: Settings are a pane of the manager page, not a page of their own

Date 2026-09-26. Status accepted. Supersedes the page split assumed by T-501. Scopes T-511.

**Context.** The product had two full page surfaces, `manager.html` and `options.html`, with the same header and the same cards. A user seeing both asked why. The honest answer is that `options_ui.page` is a manifest field and the browser builds its own links to whatever it names, so one document has to answer them. That is a reason for a route, not for a second page.

Counted control by control, the settings page was mostly a second set of widgets over the same stored values:

| | Count |
|---|---|
| Controls on both pages, writing the same setting | **15** |
| On the settings page only | 8 |

Scope, format, titles, favicons, private windows, dedupe, web pages only, skip pinned, sort, reverse, exclude, restore target, skip open, unload, threshold. Not defaults against a current run either: the manager's controls write the stored setting on every change, and both pages followed each other live through `storage.onChanged`. Two widgets, one truth, kept in sync at runtime.

**Options.** Leave it, and keep fifteen duplicates. Or merge, and move the settings page's cards into a pane, which keeps all fifteen duplicates behind a rail and permanently doubles the widgets, the strings and the tests. Or merge, and let each setting live once.

**Decision.** One document, a vertical rail of five: Export, Import, Snapshots, then Settings and About behind a hairline, because the first three are tasks and the last two are not. A setting that belongs to a task lives with that task and is saved there. Settings holds only what belongs to no task: suspended tab recovery, restore speed, theme and reset. About holds the version, the privacy line and the keyboard shortcuts the browser reports.

- `options_ui.page` is `manager.html#settings`. **Measured, not assumed:** Chrome 154, Edge 153 and Firefox 156 all accept a fragment there and land on the settings pane, and there is a matrix row for it on both harnesses. No redirect shim is needed.
- The gear does not use `runtime.openOptionsPage`, because a browser that finds a manager tab already open focuses it without changing the fragment, and the user who pressed the gear would land on whatever pane it was showing. It opens the address directly.
- The address follows the pane, with `replaceState` rather than a push, so a reload comes back where the user was and a pane can be linked to. A rail is not browsing, and five entries in the back button would say it was.
- `#export=<scope>`, the keyboard command's handoff, stays an action and is still cleared after it runs.
- Below 900px, and at the 200 percent zoom DESIGN section 6 commits to, the rail becomes the horizontal strip this page used to have. Same markup, same keys, no script.
- The scope control gains **This tab**, which was previously reachable only from a dropdown on the settings page and would otherwise have been lost.

**Consequence.** Fifteen duplicate controls gone, one settings module instead of a page, 19 message keys removed and 7 added. The cost is discoverability: someone who opens Settings looking for their export defaults finds none, so the pane opens with one line saying where they are. That line is cheaper than fifteen widgets and more honest than two.

A smoke check now asserts the property directly rather than trusting the diff: no control id on the settings pane appears on the export or import panes.

---

## ADR-029: A success is reported as a success

Date 2026-09-26. Status accepted. Scopes T-701.

**Context.** A user sent a screenshot of a finished export, annotated: "Is this success or failure or warning? The colour coding and icons are misleading." They were right. `renderExportReport` set the tone to `warn` whenever any filter had removed anything, and **Remove duplicates is on by default**, so an ordinary export that had worked perfectly came up amber with a warning triangle beside it.

**Decision.** An export that produced a file or filled the clipboard is a success. Filters removing what they were told to remove is detail, and detail goes in the muted line underneath, where it already was. Warn is kept for something the user did not ask for, and error for a failure, which `renderError` already handles.

**Consequence.** One line of code, and the first thing a user sees after the product's main action now means what it looks like. A smoke check asserts the tone, because the count in the report was never the part that was wrong.

---

## ADR-030: The tab groups permission is asked for where it is lost, not only where it is used

Date 2026-09-26. Status accepted. Supersedes ADR-019. Scopes T-702, T-703.

**Context.** A user exported from Edge and from Chrome, restored, and the groups came back with the right tabs in them and no names. Their file says why:

```json
"groups": [{ "id": "g1" }]
```

No title, no colour. `capabilities().tabGroups` is `typeof browser.tabGroups?.query === "function"`, and **without the optional permission that namespace does not exist at all**, so the collector never queries a group and writes bare membership. Membership survives because it is read from `tab.groupId`, which needs no permission. So the export loses the names, silently, and the only place the permission was ever offered was the import side, after a pack with groups had been loaded. A user who never imports never sees the offer, and their exports are quietly lossy for as long as they use the product.

ADR-019 put the request behind a button in the preview, which was right about the mechanism and wrong about the place.

**Decision.** One component, `shared/groups-callout.ts`, used by both panes:

- **Export** shows it when the current scope contains a group and the permission is missing. That is before the file is written, which is the only moment it can still help.
- **Import** shows it when the loaded pack contains a group, as before.
- The export report counts groups that have no name and no colour and says so, so a file that is already lossy is not silent about it.
- A refusal is an answer: the callout says what will happen instead and stops asking.

The same click still opens the browser's own dialog, because there is no API that shows it without one. A user asked whether a native prompt could be used instead; this is that prompt, and our button is the only thing that can summon it.

**Consequence.** The thing that was invisible is now impossible to miss, and the case where it is already too late is reported rather than discovered weeks later. Three unit tests cover the count; a smoke check asserts the callout is above the cards rather than below them.

---

## ADR-031: A callout goes above the work, and the preview is revealed before it is measured

Date 2026-09-26. Status accepted. Scopes T-703, T-705, T-706.

**Context.** Three complaints about the import screen, from one session with a real user:

1. The tab groups notice was "very in-line and not attractive enough to trigger an action". It was a row at the bottom of the preview card, below a tree of fifty rows.
2. The drop target stayed poster sized after a file had loaded, pushing the thing the user came for down the page.
3. Once, an import read the file and showed no list at all. Repeating the import worked.

**Decision.**

- A **callout** component: a banner at the top of a pane, above the cards, with a coloured bar, a glyph, a sentence and the action. Tone carried by bar, glyph and words, never by background alone. It is not a modal: a dialog asking for a permission the browser is about to ask for again is one layer too many.
- The **intake card folds** to its summary line once a pack is loaded, with one button back. Folded, not removed, because the file line has to stay attached to the card that explains where the file came from.
- For the third, the cause was not found. Two things that could produce it were fixed instead, and both are right regardless. The preview is **revealed before the tree loads**, because the tree only renders the rows inside its viewport and cannot measure a viewport that is `display: none`; it fell back to a guess. And **every failure in the read now reaches the screen**: it was an unhandled rejection, which is exactly the reported symptom, a file line saying the pack had been read and no preview underneath.

**Consequence.** Measured after the change: revealing first makes the first paint render 24 rows against the real 420px box rather than about 12 against a guess. Fifteen consecutive imports of three real packs in a real Edge all showed their list, and the smoke run now imports twice in a row and asserts both. The original report is not reproduced and is not claimed to be fixed, only that two ways it could happen are gone.

---

## ADR-032: Titles on, favicons off, and a switch that means what it says

Date 2026-09-26. Status accepted. Amends ADR-011. Scopes T-704.

**Context.** A user asked for titles on by default and questioned whether favicons should be. Looking properly at both turned up a third thing.

**Titles.** `textIncludeTitles` was off, so the URL list export was a column of bare addresses. The one reason to export as text is to read it.

**Favicons.** `keepFavicons` was on. Measured on the user's own two files: favicon URLs are **7 to 9 percent** of the bytes. Nothing in TabsPack reads them. The preview shows a group dot, not an icon; no browser lets an extension set a favicon on a restored tab; the browser fetches the real one when the page loads. They are also third party URLs recorded in a file a user may hand to somebody else.

**And the thing found on the way.** `keepableFavicon` dropped only `data:` icons when the setting was off and kept every remote one regardless. A checkbox labelled "Favicon URLs" removed almost nothing when cleared. The label was not true.

**Decision.** `textIncludeTitles` defaults to on. `keepFavicons` defaults to off, and now means what it says: off is none, on is all of them including the embedded ones. The switch stays, because the format is public and another tool may want them.

**Consequence.** A text export is readable, a pack is 7 to 9 percent smaller, and a control does what its label promises. Two tests pin the defaults so a later change is deliberate, and one covers the switch in both directions.

---

## ADR-033: The toolbar says what happened, from whichever surface did it

Date 2026-09-26. Status accepted. Scopes T-707.

**Context.** The badge was a bare count in one colour, set only by an export started from the popup. An import set nothing at all, so a restore of two hundred tabs could finish with the manager page behind three other windows and no sign anywhere that it was done. A user asked for "better import succeeded / export succeeded / failed notifications from our icon in the address bar".

**Options.** The `notifications` API puts a system toast on screen, which needs another permission, another store justification, and is the thing users mute first. Or use the two signals the toolbar already has.

**Decision.** Two signals, doing different jobs. The **badge** is four characters and a colour: blue `…` while working, green with the count when it worked, red `!` when it did not. The **tooltip** is a sentence, which is the only place on the toolbar one fits: "Exported 42 tabs to tabspack-20260926-0915.tabspack.json". Every surface goes through `shared/notify.ts` so the popup, the manager page and the keyboard commands all say the same thing the same way. Colour is never the only signal: the count, the `!` and the sentence all change too.

**Consequence.** `setBadge` takes a tone and `setActionTitle` is new on the adapter. The unused `badgeMs` setting, which had no control anywhere, is gone. Smoke checks read the real badge colour and the real tooltip out of a real browser after a real export.

---

## ADR-034: An unsigned Firefox build cannot be installed, and the error does not say so

Date 2026-09-26. Status accepted. Scopes T-709.

**Context.** A user tried to install the Firefox build through `about:addons` and got **"This add-on could not be installed because it appears to be corrupt"**. The file was fine. Release Firefox refuses any extension Mozilla has not signed, and says nothing about signing, so the message sends you looking for a broken build.

**Decision.** Nothing in the product can change this, so the fix is packaging and words. `npm run pack` writes every artefact to `dist/artifacts/`: the Chrome zip, the Edge zip, the `.xpi`, and the source archive AMO asks for, built from `git ls-files` so an ignored file cannot leak into a public archive. `docs/store/submission.md` names the two routes that actually work, `about:debugging` for a temporary install and Developer Edition with `xpinstall.signatures.required` off for a permanent one, and says that release Firefox will take the `.xpi` only once AMO has signed it.

**Consequence.** AMO's own linter reports zero errors on the generated `.xpi`.

---

## ADR-035: A support form that sends no request and ships no key

Date 2026-09-26. Status accepted. Scopes T-710.

**Context.** A support form was asked for, with a Resend account and two addresses. Two things stand in the way, and only one of them is a matter of taste.

**The key cannot ship.** An API key inside a published extension is a public key. Anyone can unzip the package and read it, and then send mail as `@palworks.ai` until the domain's sending reputation is gone. No obfuscation helps: the code has to read it at runtime, so a person can too.

**The claim would stop being true.** "No network request of any kind" is in `PRIVACY.md`, in all three store listings, and in `scripts/lint.mjs`, which fails the build on any `fetch` in `src/`. That rule caught the first draft of this feature, which is what a rule is for.

**Options.** Ship the key, which is not an option. Or POST to a relay that keeps the key server side, which needs hosting and costs the claim. Or hand the composed message to the user's own mail client.

**Decision.** The form is in the extension, the message is composed in `core/support.ts`, and it is handed to the user's mail client with `mailto:`. The extension makes no request, the claim stays true as written, and the user sees the message one more time before it goes. `server/support-worker/` holds the relay, deployable, deliberately **not** wired in: switching to it means editing the lint rule, the privacy policy, both store answers and writing a record that supersedes this one, which is the right amount of friction for a change of that kind.

Three rules hold the form itself:

- **What is sent is what is on screen.** Nothing is added on the way out.
- **Nothing about your tabs.** Not an address, not a title, not a count. A test asserts it.
- **The diagnostics are visible whether or not they are switched on**, greyed when off, because "include which browser I am using" is only a real choice if you can read what it means.

**Consequence.** A message too long for a `mailto:` is refused rather than truncated, and copied to the clipboard instead, because half a bug report is worse than none. Eight unit tests cover the composer.

---

## ADR-036: A rating is asked for at most three times, ever, and only after real use

Date 2026-09-26. Status accepted. Scopes T-711.

**Context.** A periodic rating nudge was asked for, "until they have rated us". The literal version of that is the pattern that makes people uninstall things, and no browser tells an extension whether a review was left, so "until they have rated" is not knowable.

**Decision.** Five rules, in `core/rating.ts` because a rule in code is a rule:

1. **Earned, not timed.** The counter is finished exports and restores, not days installed. Someone who never used it has nothing to say, and asking them produces the one star that says so.
2. **Never during the work.** It appears after an action finishes, at the top of the pane the user is already on, never in the popup.
3. **Three answers, two of which end it.** Rate, not now, don't ask again.
4. **At most three asks in a lifetime**, at 8, 40 and 150 uses, with a fortnight and then two months between them. After that it stops by itself.
5. **A click through is treated as done.** Pretending to know whether a review was left would mean asking someone who has already written one.

An ask with nowhere to go is worse than no ask. The first version of this built the Chrome link out of the runtime extension id, which looks right and is wrong: an unpacked build has a runtime id too, so a development install produced a confident link to a Web Store page that did not exist. The audit at the end of the phase caught it only because the check that was supposed to prove it passed for the wrong reason. The listings are now written down in one place and are **empty until a store has accepted a submission**, so today nothing is shown at all, which is correct: nothing is published to rate. Filling them in belongs to T-509.

**Consequence.** Seven unit tests, one per rule, plus one that asserts there is no link yet. When a listing is added it also has to be added to the lint rule's allowlist, which is the reminder that it is a real address: the rule forbids remote **resources**, and a page the user clicks through to is a navigation, not a resource.

---

## ADR-037: Who made it, once, at the foot of About

Date 2026-09-26. Status accepted. Scopes T-714.

**Context.** A line about palworks.ai was proposed, with the question of whether it was a bad idea.

**Decision.** It is a good idea, in one place and in a quiet voice. A named maker is a trust signal, store reviewers prefer a real publisher to an anonymous one, and anyone who wants to know who has their data deserves an answer on the page rather than in a listing.

Two constraints make it safe. It goes at the **foot of About**, under the privacy paragraph, so nothing about it reads as a service being introduced. And it is a **link the user clicks**, never anything a page loads: the address is set in script, it is in the lint allowlist with that reason, and no page fetches anything from it. The licence still says "TabsPack contributors", because attribution and copyright are different things.

---

## ADR-038: An address that is not ours is opened as it was given

Date 2026-09-26. Status accepted. Scopes T-710, T-711.

**Context.** The adapter had one way to open a tab, `openExtensionPage(path)`, and it resolves its argument against the extension's own origin:

```ts
const url = browser.runtime.getURL(path);
```

Both new features needed to open something that is not ours: a `mailto:` for the support handoff, and a store page for the rating. Handed to that method, `mailto:support@palworks.ai?...` becomes `chrome-extension://<id>/mailto:support@palworks.ai?...`, which opens an empty tab and nothing else. Neither feature would have worked, and neither unit test could see it, because the fake adapter records whatever string it is handed.

Found by reading the adapter while auditing the phase, not by a test. Written down because the name was the trap: `openExtensionPage` sounds like "open a page", and it means "open a page of ours".

**Decision.** `openExternal(url)` opens an address exactly as given. `openExtensionPage(path)` keeps its meaning and its name. Three callers use the first, two use the second, and the difference is now visible at every call site.

**Consequence.** The browser audit opens the support form for real and asserts that what lands is a `mailto:` rather than an extension URL with one glued to it. A `mailto:` may open no tab at all, because the operating system takes it, so a refusal is reported by throwing and the page offers Copy instead.

---

## ADR-039: One request, to one address, that the user grants and can refuse

Date 2026-09-26. Status accepted. Supersedes ADR-035 in part. Scopes T-715. Amended by ADR-063 (2026-12-15T07:48:23+00:00): the same origin also takes anonymous usage counts at `/v1/events`, without a host permission.

**Context.** ADR-035 shipped a support form that made no network request: it composed the message and handed it to the user's own mail client. That was the right first move and it kept `PRIVACY.md` true as written. It also assumed a configured mail client, and the person who asked for the form came back with the reason it is not enough: **a lot of people do not have one.** On those machines the Send button opened nothing. The message was still on the clipboard and the page still said so, but a support channel whose happy path is "paste this into webmail yourself" is not a support channel.

Nothing in ADR-035's reasoning about the key has changed, and nothing in it is being reversed. An API key in a published extension is still a public key. What changes is the answer to the second question: whether the network claim is worth more than the support channel.

**Options.**

| | Cost |
|---|---|
| Leave it as it is | Everyone without a mail client has no way to report a bug, which is most of the people most likely to hit one |
| Ship the key and send directly | Not an option, for the reason ADR-035 gives |
| Relay through a worker, with the host as a **required** permission | Every install shows "read and change your data on tabspack-support.palworks.ai" at the prompt, for a feature almost nobody uses. The permission dialogue is the most expensive screen in the product |
| Relay through a worker, with the host as an **optional** permission | Install prompt unchanged. The browser asks the first time Send is pressed, which is the moment the user is choosing to contact us. Costs the absolute form of the network claim |

**Decision.** The last one.

1. **The relay holds the key.** `server/support-worker/` is deployed. The extension knows one address and no secret.
2. **The host is optional and asked for at the point of use.** A default install has no host access at all. `manifest.*.json` lists `optional_host_permissions`, and the request is made inside the click on Send, which is also the only way Chromium will honour it.
3. **Refusing is a supported answer, not an error.** Declined, offline, rate limited, refused, timed out, or deployed nowhere: every one of them falls back to the mail client and then to the clipboard. `sendViaRelay` cannot throw and cannot return anything the caller has no branch for.
4. **One file may make a request.** `scripts/lint.mjs` still fails the build on `fetch` anywhere in `src/` except `src/core/relay.ts`, and only on `fetch`: `XMLHttpRequest`, `WebSocket` and the rest stay banned everywhere including there. "TabsPack talks to exactly one address from exactly one place" is a fact a reviewer can check in a minute.
5. **The address is written four times and checked.** `src/core/relay.ts`, both manifests, and the worker's route. A new lint rule fails the build if any of them disagree, because a Send button pointing at a host nobody deployed fails silently and nothing else would notice.
6. **The payload does not grow.** Four fields: subject, body, reply address, and an always-empty honeypot. It is the message the user read on screen, and the test that proves no tab data can reach it is now two tests.

**What the privacy claim becomes.** "TabsPack makes no network request" becomes "TabsPack makes no network request unless you press Send in the Support pane, and your browser asks you first". That is a longer sentence and a worse headline, and it is the honest one. `PRIVACY.md`, both store documents and the listing copy all change in the same release, which is what ADR-005 says has to happen.

**Two things found by making one request before deploying anything.**

The obvious hostname, `support.palworks.ai`, **was already live**, serving a Cloudflare Worker belonging to a different product on the same domain. Deploying over it with `custom_domain = true` would have taken that product down, and in the meantime every TabsPack support message would have been posted to a stranger's endpoint. The relay is therefore at `tabspack-support.palworks.ai`, and the lesson is cheap and general: a hostname you own the domain of is not a hostname that is free.

That also exposed a real defect in the client, which treated any `response.ok` as a delivered message. The endpoint that was already there answers with HTML. A captive portal, a corporate proxy, a parked domain and a misrouted host all do the same. `sendViaRelay` now requires the worker's own `{"ok":true}` body, because telling somebody their bug report was sent when it went nowhere is the worst thing this function can do: a duplicate costs nothing, a silently swallowed report costs the report.

**Deployed 2026-09-26** to `tabspack-support.palworks.ai`, with a Resend key that is send-only and scoped to the `palworks.ai` domain, so a compromise of it buys the ability to send as us and nothing else: no logs, no contacts, no minting further keys. It is a key of TabsPack's own rather than one shared with the other products on that domain, so revoking it breaks only this. Verified end to end from the shipped extension in a real browser, with the message delivered to the inbox and its body identical to what was on the screen.

One measured surprise worth recording: Cloudflare's rate limiting binding is **approximate**. With the limit set to 1, three requests got through before the fourth was refused, because the counter is per colo and eventually consistent. It is a brake on a flood, not a quota, and the daily counters in KV are the real ceiling. That is why they are checked after it rather than instead of it.

**The two deploy identifiers are not committed.** The Cloudflare account id and the KV namespace id are not credentials, and Cloudflare documents both as safe for version control. They are still kept out, because this repository is public and naming the account anything runs on buys nothing. `wrangler` does not substitute environment variables in its config, which was measured rather than assumed, so `scripts/deploy-relay.mjs` renders the committed template from an uncommitted `.env`, deploys with `--config`, and deletes the rendered file in a `finally`. A lint rule fails the build on any 32 character hex string in the committed config, because a convention nothing enforces is a convention that lasts until the next person is in a hurry.

**Consequence.** The Support pane gains a second button, "Use my email app", so the original route is still one click for the people who prefer it, and it is where Send lands when anything goes wrong. The worker is open to the internet by construction, so it is capped three ways and holds no state; past the global cap it answers 429 and the extension uses the mail client, which means the worst outcome of an attack on it is a slower support channel rather than a lost message or a bill. Eleven unit tests cover the client, and every refusal path in the worker was exercised against a local deployment before it shipped.

---

## ADR-040: The site is committed HTML, rendered by a script, and loads nothing from anyone else

Date 2026-09-26. Status accepted. Scopes T-716. Amended by ADR-063 (2026-12-15T07:48:23+00:00): the site loads Google Analytics, and only after a visitor presses Accept.

**Context.** TabsPack needed a public site: something to link from a store listing, somewhere to host the privacy policy and the terms at a stable address, and a page that makes the case for the product to someone who has never heard of it. Ten pages, one of them long.

**Three questions, and only the third is interesting.**

**Where it is hosted.** GitHub Pages, from the repository that already holds the source. No account to add, no bill, and the thing that is served is a commit anybody can read. The alternative was a hosting platform with a build step and a dashboard, which is more moving parts than a ten page static site can justify.

**Whether the HTML is committed or built.** Committed. GitHub Pages should serve exactly what is in the repository: a site whose deployed content is the output of a build nobody can inspect is the same trust problem as an extension whose source is not published, on a smaller scale.

**Whether the pages are hand written.** No, and this is the part worth recording. Ten pages that share a header and a footer, written by hand, are ten copies of the same navigation, and the copies drift. A link added to one page and not the other nine is the most ordinary bug a static site has, and nothing fails when it happens.

**Decision.** `scripts/gen-site.mjs` renders `website/` from a layout and ten page bodies in `scripts/site/`. The output is committed. `--check` re-renders into memory and fails if what is committed is stale, which is what the deploy workflow runs first, so a layout change that was never regenerated fails the build instead of shipping a footer that disagrees with itself.

**The site loads nothing from anyone else.** No font service, no analytics, no tag manager, no embedded anything. This is not minimalism for its own sake: the product's whole claim is that it does not phone home, and a marketing site that quietly loads six third party scripts while making that claim is the loudest possible contradiction. It also means the cookie notice can say there are none, and be right.

**Every link is relative.** The site lives at a repository subpath today and may live at a custom domain tomorrow. `scripts/check-site.mjs` fails on an absolute link to our own origin, with one deliberate exception: `404.html`, which GitHub Pages serves for a bad address at any depth and whose links therefore cannot be relative to anything.

**Consequence.** Two checkers, because they answer different questions. `check-site.mjs` reads the HTML: links resolve, images have dimensions and alt text, every page has a title, a description, a canonical and an OG image, structured data parses, the sitemap matches the pages. It needs no browser and runs in `npm run verify`. `check-site-browser.mjs` needs a layout engine, because whether a page fits on a phone is not a question you can answer by reading CSS. It found the bug that proves the point: every `minmax(300px, 1fr)` grid track was a 300 pixel floor inside a 280 pixel container, so **every page on the site scrolled sideways at 320 pixels wide**, and no amount of reading the stylesheet would have shown it.

Search and answer engines are served by the same facts rather than a second set: `SoftwareApplication`, `FAQPage`, `Organization`, `WebSite` and `BreadcrumbList` graphs generated from the page's own front matter, so a rich result cannot disagree with the page, and `llms.txt` and `llms-full.txt` for the crawlers that would rather read prose than parse markup. `robots.txt` allows every one of them, including the model crawlers: a product nobody has heard of gains more from being quotable than it loses from being trained on.

---

## ADR-041: The mark is the maintainer's illustration, and the master is a raster

Date 2026-09-26. Status superseded by ADR-065 on 2026-12-15 (the T mark, drawn from a vector). Scopes T-713.

**Context.** The original mark was three bars and a download arrow, which is the most generic possible browser extension icon. Three rounds of agent drawn candidates followed, and the sheet that judged them at 16 pixels killed most of them: a folder, a briefcase, a mushroom, a tulip, an exclamation mark, a handbag and a hamburger menu, all of which looked fine at 128.

The maintainer then drew two of their own. **v2 could not ship**: its four windows were badged with the Chrome, Firefox, Edge and Opera logos, which are other companies' registered marks, and every store's brand policy prohibits a third party's marks in an extension icon because it implies an endorsement that does not exist. It also dissolved at 16 pixels. **v3 fixed both**: no trademarks, and an arrow large enough to survive.

**The interesting part is what happened next.** v3 was a 500 pixel raster, and the pipeline rasterised a vector, so the obvious move was to redraw it. That was tried twice and **both attempts were worse than the picture they were copying**: thinner, emptier, the fan too small, the arrow either too timid or so large it swallowed the window. Rendered side by side at 16, 20, 32, 48 and 128, the raster won every column.

That is an ordinary outcome and worth naming. Geometric marks redraw cleanly because their proportions are the design. An illustrative mark with depth, a gradient and overlapping planes has proportions that were arrived at by eye, and copying them by eye at a fraction of the effort produces something that is recognisably the same idea and recognisably worse.

**Decision.** `assets/icon.png`, 512 pixels, is the master. `scripts/gen-assets.mjs` renders it down to 16, 32, 48 and 128 and to the three store tiles.

Two things are done to it on the way, and both are in the pipeline rather than done by hand so they are reproducible:

- **The drop shadow is cropped off.** In the original it falls outside the tile on the right. The script crops to the opaque bounding box and masks to a rounded square, so what ships is the tile and nothing else.
- **An unsharp pass, hardest where the loss is.** Any downscale to 16 pixels is soft, and a soft toolbar icon reads as a mistake. After drawing the master into a canvas at the target size, a small unsharp kernel runs over it in the page: 0.9 at 16, 0.7 at 32, 0.4 at 48, nothing above. Alpha is left exactly as the downscale produced it, because sharpening it puts a hard fringe on the rounded corners. With that pass the raster beats the vector at 16 as well as at 128, which is what settled it.

**Consequence.** `assets/icon.svg` is gone. `gen-og.mjs` embeds the master as a data URI, and the in-product wordmark in the popup, the manager and the placeholder now points at `icons/icon-32.png`, which the build already copies, rather than carrying a second and older drawing of the mark. The original artwork and the comparison that decided it are kept in `assets/candidates/reference/`, and `npm run icons:compare` still works: it now shows the shipped mark alongside any new candidate, which makes it a tool for judging a replacement rather than for making the first choice.

The trade is that the mark can no longer be reasoned about as geometry or recoloured by editing one line. For an illustration that was never true anyway.

---

## ADR-042: Task ids keep their letter, and the backlog is ranked by return on effort

Date 2026-09-26. Status accepted.

**Context.** Two questions came from the maintainer on the same day. What do the `T-` and `B-` prefixes mean, and can the backlog be arranged so the small things that pay well come first.

Neither had an answer in the repository. The roadmap used the ids on every row and in every cross reference without ever saying what the letter was for, and it sorted Table R1 by id, which is the one ordering guaranteed to be unrelated to what is worth doing next. An id scheme nobody has written down is a private convention, and a backlog sorted by id is a filing cabinet.

**Options on the ids.** Renumber to a flat serial, which is shorter and needs no legend. Keep the letters and write the legend that was missing.

The count decided it. The ids appeared 413 times across 70 files when this was written, and 472 times across 83 files by the end of the same day: beside the line of code that implements them, in test names, in ADRs, in the pull request template, and in ten commit subjects. Commit subjects cannot be rewritten on a published branch, so a renumber leaves history pointing at ids that no longer exist, permanently, in exchange for dropping one character. The letter also earns its place: `T-` is agreed work with acceptance criteria, `B-` is an idea that sequencing rule 5 forbids from entering the build until somebody writes them. That distinction is worth one character at the front of every id.

**Options on the order.** Rank by hand, which is honest about being a judgement but unfalsifiable and quietly re-argued every time the file is opened. Compute a rank from the Effort and Impact columns that were added the same day. Sort by impact alone, which puts every `L` and `XL` at the top and answers the wrong question.

**Decision.** The prefixes stay, and section 1 of the roadmap now explains them, including the part that is easy to get wrong: the digits are a serial in the order rows were written, not a phase number. `T-717` sits in phase M5.

Table R1 gains a Rank column, computed as `impact / effort` over `Critical 4, High 3, Medium 2, Low 1` and `S 1, M 2, L 4, XL 8`, ties to the higher impact then the lower id. Table R1b keeps its sort by id, because a closed row is history.

**Consequence.** The arithmetic is deliberately crude, and that is the point: a row moves up only by changing its Effort or its Impact, in a commit that says why. Preference alone cannot promote anything.

Two things the rank cannot see, both written into the roadmap next to it. It does not know dependencies, so `T-717` outranking `T-509` is a coincidence and not the reason it comes first; sequencing rule 1 and the Problem column carry that. And it does not know who can do the work, so rank 1 being `T-507`, four checks only a person can perform, is a true answer to "what is the cheapest win" and not an instruction to an agent.

---

## ADR-043: The format's canonical URL is the site, and it resolves

Date 2026-09-26. Status accepted.

**Context.** `schema/tabspack.v1.schema.json` declared `$id: https://tabspack.dev/schema/tabspack.v1.schema.json`, and `tabspack.dev` was never registered. No DNS record, no whois entry. The Firefox extension id, `tabspack@tabspack.dev`, leaned on the same name.

Nothing was broken. A JSON Schema `$id` is an identifier and a validator never has to fetch it, which is exactly why this survived from M1 to the eve of the first submission without anybody noticing. Two things were wrong anyway. A second implementer who does the obvious thing and follows the canonical address of the format finds nothing at all, which is a poor advertisement for a specification that asks to be reimplemented. And an unregistered domain in a published file is an invitation: anybody may buy it and become the authority on the address of our own format, in a file that by then is sitting on other people's disks.

Timing was the reason it mattered that week rather than eventually. The schema ships inside the package. Once a store accepts a build, changing the `$id` stops being an edit and becomes a question about what `schemaVersion` means, because files in the wild already name the old address.

**Options.**

*Register `tabspack.dev` and point it at the site.* The coherent answer. Short, quotable, survives the site moving, and the extension id already claimed the name. Costs about a pound a month and a DNS record, forever, for a product with no users yet.

*Point the `$id` at the GitHub Pages site.* Free, resolves the same day, and the site already exists with the privacy policy and the terms on it. The address is long and ties the identity of the format to a repository path, so moving the repository is a format event.

*Leave it.* Free and the only option under which a third party can own the canonical URL of the format.

**Decision.** The `$id` is `https://palworks.github.io/tabspack/schema/tabspack.v1.schema.json`. The domain is bought when there is traction to justify it, which is the maintainer's call, and at that point the move is a `schemaVersion` decision under PLAYBOOK section 4.

**The part that is not a URL change.** A `$id` that points at nothing is the defect; a `$id` that points at a 404 is the same defect with extra confidence. So the site now publishes the schema at exactly that path, copied from `schema/` at render time rather than duplicated, and `scripts/lint.mjs` gained `ruleSchemaId`, which fails the build on any of three drifts: the `$id` not matching the site origin, the published path not existing, and the published bytes differing from the committed schema. All three were tested by breaking them.

**The Gecko id moved too**, to `tabspack@palworks.ai`. An extension id never resolves, so this changes nothing technically. It is done now because AMO fixes an addon's id permanently at first acceptance, and this is the last moment it is free. `palworks.ai` is already ours and already serves the support relay.

**Consequence.** The format has a citable address that works, which was one of the four things the B-503 exploration said a specification site actually buys. The cost is a long URL and a format identity tied to a repository path. Both are recoverable for the price of a domain; a squatted name would not have been.

---

## ADR-044: Unknown is not old, and a pinned tab is never stale

Date 2026-09-26. Status accepted.

**Context.** B-202 asks the product to report on tab age so a user can see which of their three hundred tabs died months ago. Every pack already carries `lastAccessed` per tab. It is collected, serialized, in the schema and, until now, read by nothing.

The feature is small. The way it can be wrong is not. A report about age becomes advice about what to throw away, and the product is about not losing tabs.

**The two ways it goes wrong.**

*An absent timestamp.* `tabs.lastAccessed` is not guaranteed. The collector writes `null` when the browser offers nothing, a tab read back from somebody else's file may never have had one, and every foreign import format except Tab Session Manager carries no timestamp at all. The convenient reading of a missing value is "very old", because that is what an empty date field sorts as. It is also the reading under which the product tells a user to discard tabs it knows nothing about.

*A pinned tab.* Pinned tabs have old timestamps almost by definition. They are pinned so they are always there, which is precisely why nobody clicks them. An age filter that took them at face value would remove the tabs a user was most explicit about wanting.

**Options.** Treat unknown as old and let the user notice. Treat unknown as recent, which is a different lie in a safer direction. Give unknown a band of its own and exempt it from every filter.

**Decision.** Unknown is a band of its own. It is counted and shown, it is never called stale, and no filter built on this may drop it. A pinned tab is never stale either, whatever its timestamp says and whatever window is chosen. Both exemptions live in one function, `isStale`, so there is a single answer in the product to "is this tab old" and the filter cannot drift from the report that predicted it.

A count the product cannot vouch for is exactly the count it must not hide, so the unknown band is never omitted from the line when it is not zero.

**Three smaller choices that follow.**

The filter is **off by default**. A filter that silently removed tabs on a first run would be the worst surprise in the product, and the report is the part that has value on its own.

Age is measured **before any filter runs**. Measured afterwards, turning the filter on would make the old tabs vanish from the very line that justified turning it on.

The line **says nothing** when every tab is recent or when no tab has a date, because a line that always appears is a line nobody reads.

**Consequence.** Staleness joins scheme and pinned as an intrinsic property of a tab in the filter pipeline, at step 3 of 6, before the exclude list and before dedupe. Running before dedupe means a stale duplicate is counted once, as stale, which is the reason it went.

What this deliberately does not do is close anything. Archiving the stale tabs and then closing them is the feature this one implies and the only destructive thing TabsPack would ever do. It needs its own row, its own confirmation, and a guarantee that no tab closes before its export is on disk. B-204 carries it.

---

## ADR-045: Store art is the real extension, photographed, in a designed frame

Date 2026-09-26. Status accepted.

**Context.** The listing needed five screenshots, a small promo tile and a marquee. The shots that existed were smoke test output: `example.com` addresses, a warning callout, a file called `smoke.tabspack.json`. Honest, and useless as marketing.

**Options.** Draw the interface in a design tool, which looks polished and is a picture of a product that does not exist; the store's own policy is that screenshots show what the extension does. Screenshot the extension by hand, which cannot be reproduced after the next change to the interface. Photograph the built extension with a script and compose the photographs into designed frames.

**Decision.** The last. `scripts/gen-store-art.mjs` runs the built extension in a real Chromium, loads a demo session, photographs the popup, the export pane, the import preview, a restore and the snapshots pane, and records where each card and each line of text sits. `assets/promo/art.html` lays those photographs into the frames, cropping to the measured boxes rather than to coordinates chosen by eye, which drifted every time a page scrolled differently.

**What is staged, and it is written down in three places.** The session is a demo one, and the time each tab was last opened is fed to the export pane, because a browser sets that value itself and no API can. The page, the code and the words are the shipped ones.

**No capture reaches the internet, and the first version did.** The demo uses real public addresses. Playwright's request interception was meant to answer every page locally; it does not see tabs the extension opens in new windows, and the first runs loaded the real pages, which showed up as two sites redirecting to their login pages. The guarantee is now in the browser's resolver: every hostname fails to resolve, and the run fails if any tab ends up anywhere other than where it was sent.

**Two things learned on the way.** `tabs.discard` crashes any browser Playwright launches, including the installed Edge 154, while the same Edge launched directly restores 200 tabs with unloading on; docs/LIMITATIONS.md Table L3 now says so precisely, and the capture restores with unloading off. And the design device every asset shares, the fan of tab cards from the mark, is drawn the same way in the explainer, the screenshots and both tiles, so the listing reads as one piece of work.

**Consequence.** Changing the interface means running `npm run store-art` and looking at the result, not redrawing anything. The captures are committed, so a headline can change with `npm run store-art:compose` and no browser.

---

## ADR-046: The export pane previews the tabs, not the bytes

Date 2026-09-27. Status accepted.

**Context.** The export pane was the settings card with its buttons, then an Output card holding a textarea that stayed empty until an export ran. The user reviewing it asked for three things: the output to be a preview of what will be exported, in the same shape as the import preview; the buttons to sit under that preview; and the settings to fold away after an export, as the import intake does. The same review found unticked checkboxes drawn as dark filled squares on a light page.

**Decision.** The pane is now two cards. Export settings, which fold to one line naming the chosen options after an export or a copy, with a Change settings button, the pattern of ADR-031. Then What will be exported: the `PreviewTree` the import pane uses, loaded with the tabs in scope after the filters, then the age line, the Export and Copy buttons, the report, and the exact bytes of the last export under a closed "See the file contents" disclosure. The bytes stay one click away because reading them is still how the product earns trust; they no longer fill the screen by default.

**Unticking a tab leaves it out.** The export collects the tabs again when the button is pressed, so an untick cannot be stored by position: a sort, or a tab opened meanwhile, changes positions. It is stored by `tabIdentities`, the window, the address and which copy of that address it is, and applied by `dropUnticked` after every filter, counted in the report as "tabs you unticked left out". A tab that cannot be matched is exported. The page reads the tabs again whenever it becomes visible, so the preview is not a picture of the browser from an hour ago.

**Checkboxes are drawn by the page.** A native checkbox follows the system colour scheme rather than the page's. Every checkbox is now an empty box with a border until it is ticked, filled with the accent and a tick when it is, in both themes. A chosen theme also sets `color-scheme`, so selects and scrollbars follow it.

**Consequence.** Two trees share the manager page, so `PreviewTree` takes an id prefix to keep row ids unique. `totalRemoved` now counts stale and unticked tabs, and it had been missing stale since B-202, so "filters emptied the scope" was not said when only the age filter emptied it.

---

## ADR-047: Automatic snapshots keep a rolling series; manual snapshots are never deleted

Date 2026-09-28. Status accepted. Amends ADR-012 for automatic snapshots only.

**Context.** ADR-012 ruled that TabsPack never deletes a snapshot on its own, and that B-101's automatic series would respect the soft cap and be pruned by explicit user action. The maintainer's direction for B-101 is that the aim is less work for the user managing sessions and tabs, not more: a series that fills the store and then stops, waiting for someone to tidy it, is a chore the product created.

**Options.** Keep ADR-012 exactly: never write an unchanged snapshot, stop automatic saving at the cap, and let the user prune. Amend it: keep the newest N automatic snapshots and remove the older ones as new ones arrive.

**Decision.** Amend it, narrowly.

- An automatic snapshot is TabsPack's own safety copy, not something the user chose to keep. The newest N are kept, N set on the Snapshots pane with a default of 10, and each new automatic snapshot removes the oldest automatic one beyond N.
- **A manual snapshot is never deleted by TabsPack**, whatever the count or the space. ADR-012 stands for everything the user saved themselves.
- An unchanged session writes nothing, so the series is ten different moments, not ten copies of one.
- Removing an automatic snapshot is recorded in the worker log and counted on the Snapshots pane, so it is never silent.
- If the store is at the soft cap because of manual snapshots, automatic saving stops and says so rather than evicting anything the user made.
- Renaming an automatic snapshot makes it manual, which is the one-step way to keep one forever.

**Consequence.** B-101 implements the series and its limit. B-103's tidy action remains, for manual snapshots and for anyone who wants a shorter series than N.

---

## ADR-048: How the worker keeps tabs safe without a page open

Date 2026-09-28. Status accepted. Implements B-101 and B-102 within ARCHITECTURE section 7.

**Context.** Automatic snapshots and the recovery copy have to happen when no TabsPack page is open, which means the background worker, and the worker is terminated whenever it is idle. The recovery copy matters most at the one moment the worker is least likely to be awake: right after a crash.

**Decisions.**

- **`alarms` becomes the fourth required permission.** It is the only way for the worker to run later. It carries no install warning. When both features are off, no alarm is ever set.
- **A change schedules a write; it does not write.** Any change to what the tab strip holds creates a 30 second alarm if one is not already pending, so a storm of tab events costs one capture. A write happens only if the session's signature changed.
- **A window closing never schedules anything.** A browser shutting down reports its tabs closing one by one, and a copy overwritten by that would be a copy of nothing.
- **A new browser session is noticed from `storage.session`, not only from `runtime.onStartup`.** Edge 153 headless did not fire `onStartup` after a killed browser: measured 2026-09-28. `storage.session` is emptied when the browser restarts, so the first wake that finds no mark in it handles the start, once, whatever woke the worker. An install or an update is handled the same way, which also covers a browser that loads the build after it has started and so sends no `onStartup` at all, as Chrome 154 does when the matrix loads it over CDP. On that start the copy is set aside as the previous session. It is not overwritten until the loss check has run, 30 seconds later, once the browser's own restore has settled.
- **An offer needs a real loss.** That means a whole window of at least three tabs, or at least ten tabs that are also a fifth of the session. A browser that restored its own session is offered nothing, and the matrix proves both sides against a killed and relaunched Edge and Chrome.
- **Recovery opens the preview, never the tabs.** DOMAIN business rule 4.
- **`sessions` is optional** and requested from the button that needs it, so the permissions asked at install change by `alarms` alone.
- **Firefox's built-in data consent**, which AMO requires of new extensions, is declared. Nothing is required. The support message's three kinds of data are optional, and they are requested together with the relay's origin in the same click, so there is still one prompt.

**Consequence.**

- The worker gains four top-level listeners and still holds no state in memory.
- `addons-linter` moves to 10.x, the first line that accepts `data_collection_permissions`.
- The permissions lint rule now requires `alarms`.

---

## ADR-049: The recovery copy is on from install, and keeps the last five sessions

Date 2026-09-28. Status accepted. Revises decision D2 of [proposals/next-six.md](proposals/next-six.md) and implements B-104.

**Context.** D2 kept the recovery copy off at install and offered it once, after a first export, on the view that a product which records every open tab from its first minute can surprise people, even when nothing leaves the machine. That left the users who most need it unprotected: anyone whose browser crashes before a first export, and anyone who closed the offer without reading it. A study of an older tab suspender's session page showed the other half of the idea: it kept the last five browser sessions without asking, which answers "what did I have open yesterday" without any setup. The maintainer's direction is that users should not have to manage their own sessions, and that they do not need to be asked.

**Decisions.**

- **The recovery copy is on from install, with no prompt and no notice.** The one-time offer after a first export is removed. The checkbox on the Snapshots pane turns it off, and turning it off also stops recent sessions.
- **Recent sessions.** When the browser starts, the copy as it stood when the last session ended joins a list of the last five, newest first, and the oldest goes. No new permission, no new alarm: it is the moment the copy is already set aside as the previous session.
- **A session where nothing changed is not a new entry.** The same copy seen twice is one entry, and a session holding exactly the tabs of the one before replaces it, so five idle restarts cannot push out a session that mattered.
- **Each entry can be previewed, exported, deleted, or kept as a snapshot.** Keeping it makes it an ordinary snapshot named for when the session ended, and it leaves the rolling list, which can then never remove it. Preview goes to the import preview, never straight to the browser: DOMAIN business rule 4.
- **Automatic snapshots stay off until turned on.** They are a schedule the user picks, and a session history is not.

**What was given up.** Consent before the first write. The privacy policy, version 1.4, says the copy is on from install, what it holds and how to turn it off. Nothing about transmission changes: the copy and the sessions stay in local extension storage.

**Consequence.** `recoveryCopy` defaults to true. Five recent sessions cost about five copies of the tab list without favicons, typically tens of kilobytes each, counted in the storage usage the Snapshots pane shows. The unit tests cover the roll, the no-change rule, keep and delete, and the smoke run checks the default, the list and keep.

## ADR-050: A painted door for cross-device tabs, counted by links rather than by the extension

Date 2026-11-30. Status accepted. Implements T-718. Amends ADR-005 (no telemetry), ADR-039 (one request, to one address) and ADR-040 (the site loads nothing from anyone else). B-604 stays declined while the test runs. Amended by ADR-063 (2026-12-15T07:48:23+00:00): "no analytics in the extension" no longer holds; the counted links themselves are unchanged and still retired.

**Context.** Cross-device sync was declined by design in B-604: the file is the sync mechanism. The maintainer wants to know whether anyone would pay for a way to see and open tabs left on another machine before anything is built, because building it means accounts, a backend and encryption, and sync on its own has a poor record as a product people pay for. The cheapest honest evidence is a priced offer that people can say yes to, plus their own words about when they needed it. TabsPack has no analytics and must not grow any in the extension.

**Decisions.**

- **A Devices pane asks, by the support route.** It says plainly that the feature is not built, describes it, and asks what happened, which devices, how often, and whether a planned $29 a year is worth it. The answer is composed in `core/support.ts`, shown in full, and sent exactly like a support message: same relay, same permission, same mailto fallback. The relay counts these as `tabspack/sync-interest` by matching the visible subject (`kindForSubject`), so no field is added to what leaves.
- **Counted links, on the relay host.** `GET /v1/go/<event>?src=<source>` counts one click and redirects (302) to the site. Events are `founding` and `pay`, sources `ext`, `site` and `post`, anything else counted as `other`. A click without `Sec-Fetch-User: ?1` is counted under a `-u` kind rather than dropped, because not every browser is known to send it. The burst key is `go:<ip>`, apart from support sends. Counts go under the product id `tabspack-demand`, so the ops dashboard never shows a click as a form submission.
- **The extension shows one counted link and no Pay button.** The link to the founding plan, after a message has gone. The Pay now button lives on the site, charges nothing, and lands on a page that says nothing was charged and what one click recorded. `scripts/lint.mjs` allows exactly one `/v1/go/` link in `src/`.

**What was given up.** "No analytics" in its absolute form. What is counted is a click a person chose to make, by link, source and time, kept 400 days, with no address, identifier or tab data. The extension itself still makes no request beyond the relay, and the site still loads nothing from another server. The privacy policy, version 1.5, says this in its own section.

**Consequence.** `server/support-worker/worker.js` gains the route and `kindForSubject`, pinned by `test/unit/worker.test.ts`, which was written against the unchanged worker first. `scripts/check-site.mjs` fails when a redirect target page is missing. `npm run relay:tally` counts any period, since the dashboard reads 30 days. A count is a click, not a person, and anyone can replay one, which is why it is read alongside the people who wrote in.


---

## ADR-051: Optional encrypted sync, a second request to a second address

Date 2026-12-13 (written 2026-12-13T14:51:35+00:00). Status accepted, approved by the owner in an engineering review on 2026-12-13. Decision 2 is superseded by ADR-053 (2026-12-13T18:52:46+00:00). Implements T-719. Supersedes ADR-039 where it says one request, one address and one file. Amends ADR-005 (no telemetry), ADR-040 (the site) and ADR-050 (the painted door, now retired). Supersedes the decline of B-604.

**Context.** B-604 declined sync by design: the file is the sync mechanism. ADR-050 put a painted door in front of the idea to learn whether anyone wanted it before building accounts, a backend and encryption. The owner has reversed that gate and decided to build the first release now, rather than wait for the door to answer. The problem it solves is the one the founding page described: the tabs open on another computer or another browser are out of reach without exporting a file there and carrying it here.

Sync means TabsPack's network surface grows for the first time since ADR-039: a second address, a second file that may make a request, an account identity, and tab data leaving the machine. Every one of those has to be optional, encrypted where it carries tabs, and checkable by a reviewer in minutes.

**Options considered.**

| | Cost |
|---|---|
| Keep the file as the only way (status quo) | Nothing to run or secure. Leaves the cross-device problem to a manual export and import on every machine, every time |
| Sign in by emailed code, with a passphrase for end to end encryption | **Chosen.** An email gives billing and support a stable identity and a recovery path for the account (never for the data). The passphrase keeps every tab unreadable to the server. Costs an account system, a mail sender, and one more thing to remember |
| A pairing key shared between devices, with no email | No personal data at all, but no identity to attach a later subscription or a support request to, and a lost key strands every device. Rejected because billing and support need an email identity |
| Argon2 for the passphrase instead of PBKDF2 | Stronger against offline guessing per unit of cost, but needs WebAssembly, so the extension CSP would have to allow `'wasm-unsafe-eval'`, and a runtime dependency (AGENTS.md hard rule 6). Rejected. PBKDF2-SHA256 is in WebCrypto with no dependency |

**Decisions.** The contract is [SYNC.md](SYNC.md); this records why.

1. **Sign in by a 6 digit code sent to an email address.** No password is stored anywhere. Codes are short lived, attempt limited and stored only as a peppered hash.
2. **A passphrase of at least 12 characters encrypts everything.** PBKDF2-SHA256 with 600,000 iterations derives a key that wraps one random AES-GCM data key per account. Tabs and device names are encrypted with that data key in the extension. The server stores opaque blobs and can read neither. *Superseded by ADR-053 (2026-12-13T18:52:46+00:00): the passphrase is gone and the data key is handed from device to device by an approval. The data key, its encryption in the extension and the opaque blobs are unchanged.*
3. **Each install uploads only its own copy of its open tabs.** No merging, no shared record, nothing the server has to understand. Private windows are never synced.
4. **Sync is independent of the recovery copy.** It takes its own capture and works whether the recovery copy is on or off.
5. **Uploads at most every 5 minutes, and only when the tabs changed.** Other devices are fetched when the popup or the manager opens, not in the background.
6. **Opening another device's tabs goes through the import preview**, exactly like a file. Nothing opens a tab without it (DOMAIN business rule 4).
7. **Sign out, remove a device and reset sync** are all in the extension. Reset deletes every record and the key on the server.
8. **Server limits:** 10 devices per account, 5 MB per record, 50 MB per account, and a device unseen for 180 days is purged.
9. **Where it runs:** Cloudflare (D1 for the index, R2 for the records) at `tabspack-sync.palworks.ai`. Sign-in mail goes through Resend from a sender of its own, not the support sender.
10. **The host is an optional permission, asked for when the person presses Sign in.** A default install holds no sync permission and makes no sync request. On Firefox the same click asks for the `browsingActivity` data collection category.
11. **Exactly two files may make a request,** `src/core/relay.ts` and `src/core/sync/transport.ts`, each to its own fixed origin, and both origins are optional host permissions. `scripts/lint.mjs` enforces the two files, the two origins in both manifests, the sync worker's route, and placeholders in its committed config.
12. **Free during launch.** Billing (a trial, then paid) and send-to-device come later, each in its own pull request and with its own decision where one is needed.
13. **The painted door is retired.** The extension's founding link and the devices-interest message go. The relay keeps its `/v1/go/` route, and nothing links to it: the lint rule now fails any `/v1/go/` link in `src/`. The founding page on the site says sync is here and free during launch, and the thanks page stays, with honest text, because the relay still redirects to it.

**What was given up.**

- "Your tabs never leave your machine" in its absolute form. It now holds for everyone who does not sign in, and for everyone who does, the tabs leave only encrypted with a key the server never sees.
- "No account, ever, for core function" still holds: sync is not core function, and nothing else needs an account.
- A forgotten passphrase cannot be recovered. The only way back is Reset sync, which deletes what the server holds; each device then uploads again under a new passphrase.
- Whoever holds the database can try to guess passphrases offline against the wrapped key. The 12 character minimum and the 600,000 iterations are the defence, and a weak passphrase is still weak.

**Consequence.** `PRIVACY.md` goes to version 1.6 with a section on sync; `SECURITY.md` gains the account, token, email code and offline guessing surfaces; PLAN.md section 4 and Table P8 change; AGENTS.md hard rules 3 and 4 and section 4 change; the version moves to 1.3.0. The store listings describe sync and its permission plainly and say it is optional and free during launch.

---

## ADR-052: AGPL 3.0 with a paid commercial licence, replacing MIT

Date 2026-12-13. Status accepted. Supersedes ADR-008.

**Context.** ADR-008 chose MIT so that other implementers could copy the parser without friction. Since then TabsPack has gained a server and a paid plan on the way (ADR-051, sync), and the maintainer's projects follow one licensing policy: every public repository is either AGPL 3.0 with a paid commercial licence, or PolyForm Noncommercial. MIT lets anyone ship the code inside a closed product, or run the sync server as a closed service, and give nothing back.

**Options.**

| Option | Trade-off |
|---|---|
| Keep MIT | Easiest for other implementers. Anyone can close the code and compete with the paid plan using it. Breaks the maintainer's policy |
| AGPL 3.0 plus a commercial licence | **Chosen.** Still free and open source, still fine for any person or business that only uses it. Anyone who ships or hosts a modified version must publish it, or buy a commercial licence. Copying the reference parser into closed code now needs a commercial licence |
| PolyForm Noncommercial 1.0.0 | Forbids business use outright, which would contradict the pricing page's promise that teams may deploy it freely. Not open source, so store reviewers and contributors read it as a step back |

**Decision.**

1. `LICENSE` holds the unmodified AGPL 3.0 text. Every source file carries `SPDX-License-Identifier: AGPL-3.0-only`. Both `package.json` files say `AGPL-3.0-only`.
2. [COMMERCIAL-LICENSE.md](../COMMERCIAL-LICENSE.md) offers a paid licence for use without the AGPL's obligations. Enquiries go through a GitHub issue, so no personal email or phone is published.
3. The file format stays open. Implementing `.tabspack.json` from the specification and the JSON Schema needs no licence; only copying this repository's code carries the AGPL.
4. Contributions are accepted under AGPL 3.0 with a grant to palworks.ai to relicense them, written into CONTRIBUTING.md, so the commercial licence can cover the whole codebase.
5. Versions released before 13 December 2026, including the `tabspack` npm package versions already published, stay under MIT. A licence already granted cannot be withdrawn.

**Consequence.** The terms of use go to version 1.2 with a rewritten licence section. The site, the store listings and `llms.txt` say AGPL 3.0. Third party implementers who want to reuse our parser in closed code must write their own or buy a licence; the specification's promise that anyone can implement the format still holds. All 90 commits so far have a single author, so no other contributor's consent was needed.

---

## ADR-053: Sync without a passphrase, approved on a device that already syncs

Date 2026-12-13 (written 2026-12-13T18:52:46+00:00). Status accepted, approved by the owner. Implements T-720. Supersedes ADR-051 decision 2 and the passphrase parts of [SYNC.md](SYNC.md), which is updated in the same change.

**Context.** The owner forgot their own sync passphrase between two devices and could not get the second one in. The passphrase did what it was for, keeping tabs unreadable to the server, but it asked a person to invent, remember and type a secret that is used rarely and on a new device only. If the person who built the feature cannot keep it, a first time user will not. The synced data is only each device's current open tabs, and every device uploads its own again, so a lost key costs a re-upload and nothing durable.

**Options considered.**

| Option | Trade-off |
|---|---|
| (a) Email code only, the server holds a key it can read | Simplest: nothing to remember and no approval step. The server, or anyone who gets the database, could read every synced tab and title. Rejected: it gives up the one property ADR-051 was built to keep |
| (b) Approve on a device that already syncs, with a matching number | **Chosen.** The first device makes the data key itself. Each further device is approved with one click on a device that already syncs, after both show the same 2 digit number. The server only relays the key, wrapped so it cannot open it. Nothing to remember. Costs a join flow, three small server routes and a second device being at hand |
| (c) A generated key shown on the first device, copied by the person to the others | Still a secret to keep, copy and type on every new device, and the same forgetting problem with a longer string. Rejected |

**Decisions.** The contract is [SYNC.md](SYNC.md) sections 3, 5, 6 and 7; this records why.

1. **No passphrase.** Nobody types or remembers a secret to sync. Sign in is still an emailed 6 digit code, now in two steps.
2. **The first device makes the data key.** A random AES-GCM 256 key, made in the extension when the account has none, and kept in IndexedDB as an extractable `CryptoKey`, so a device that syncs can hand it on. The server never receives it unencrypted.
3. **Every further device is approved with one click.** The new device makes an ECDH P-256 key pair and sends the public key. A device that already syncs shows a banner with Approve and Not me. The approving device sends the data key wrapped for the new device (ECDH, HKDF-SHA256, AES-GCM), which the server stores and relays once. The server cannot open it.
4. **A 2 digit match number defends the hand over.** Both devices show a number derived from the new device's public key, and the person approves only when they match. It catches a server that swaps in its own public key, except for a 1 in 100 chance per attempt, and every attempt is a visible request the person can refuse.
5. **Join requests are small and short lived.** They last 15 minutes, at most 5 may be pending per account, and 30 may be created per account per hour. A grant is read once and deleted.
6. **Start fresh is the way out when no device can approve.** Under "No other device to hand?", it deletes the server copy and makes a new key. Other devices then see a key mismatch and ask to be approved again. Nothing durable is lost, because each device uploads its own tabs again.
7. **A dot on the toolbar badge shows a browser waiting for approval**, so a pending request is seen without opening anything.
8. **Migration 0002 resets every existing account's key and records.** There were no real users yet, and the old keys were wrapped with passphrases that no longer exist.

**What was given up.**

- A new device needs another signed in device to hand the key on, or Start fresh. Someone with one device who loses it loses nothing durable, but cannot read the other device's old copy.
- The data key is extractable inside the extension, which it has to be to be handed on. Script running in the extension's own origin could export it. That is the same trust boundary as the extension itself, which already holds the tabs.
- A malicious server could stand in the middle of a join. The number check leaves a 1 in 100 chance per attempt.
- The offline passphrase guessing risk is gone, because there is no passphrase and no key derived from one to guess.

**Consequence.** `PRIVACY.md` goes to version 1.7 and its site page changes with it, adding the join public keys, join timestamps and grant ciphertext to what the server sees. `SECURITY.md` drops the passphrase surface and gains the extractable key, the join man in the middle and the join limits. PLAN.md FR-502, FR-507 and NFR-010, the README, the store texts, MANUAL-CHECKS row 7, LIMITATIONS and ARCHITECTURE change. Migration 0002 resets accounts. The sync contract in `docs/SYNC.md` is the source of truth for the client and the server.

---

## ADR-054: Theme switch in the header, settings as rows, restore speed presets

Date 2026-12-13. Status accepted. Amends ADR-028, whose rule of one control per setting it keeps. T-721.

**Context.** The owner reviewed the extension pages at desktop and phone widths and approved a redesign. Three parts of it change where a setting lives or what control it has, which is what ADR-028 governs:

1. The theme was a card on the Settings pane, two clicks from any page, and the only setting a person changes by looking at the screen rather than by thinking about a task.
2. Restore speed was two always visible number fields, "Open in batches of [8] tabs, pausing [40] ms". Nobody chooses a pause in milliseconds; they choose "gentle on this old laptop" or "as fast as it goes".
3. The keyboard shortcuts were listed on About, the one pane that holds no controls, while the button to change them could only sensibly live beside them.

**Options.**

| Option | Trade-off |
|---|---|
| Leave the theme on Settings, and add a header shortcut to it | Two controls for one setting, which is exactly what ADR-028 removed |
| Move the theme to the header, and remove the Appearance card | **Chosen.** One control, on every page and in the popup, repainted from `storage.onChanged`. On a phone the three labelled choices become one button that steps through them, because three pills and a wordmark do not fit in 360 px |
| Replace the restore numbers with presets only | Simplest, but strands anyone who tuned their numbers, and their stored pair would silently read as the nearest preset |
| Presets over the same two numbers, with Custom | **Chosen.** Gentle (4, 150 ms), Balanced (the defaults, 8 and 40 ms) and Fast (16, 0 ms), all inside the bounds in `src/core/settings.ts`, so nothing falls back on save. A pair that matches no preset shows as a fourth state, Custom, and a disclosure keeps the two fields. No storage change: the presets write the same two keys |

**Decision.**

1. The theme switch lives in the manager's header (a radio group, or one cycling button below 600 px) and in the popup's header (one cycling button beside the gear). The Settings pane's Appearance card is removed. `src/ui/shared/theme-switch.ts` is the one implementation of both shapes.
2. Restore speed is a segmented control of presets defined once, `RESTORE_SPEEDS` in `src/core/settings.ts`, with `restoreSpeedOf` deciding which one a stored pair is. Balanced is the default pair, so a fresh install and every untouched install read as Balanced.
3. The shortcut list moves from About to Settings, as a row with a **Change in browser** button. The adapter's `openShortcutSettings` probes `commands.openShortcutSettings` first and otherwise opens the browser's own shortcuts page as a tab; where both fail it answers false and the row shows where the page is. No browser name is checked.
4. Settings is one card of rows, label and description on the left and the control on the right, with reset in a card of its own that offers Undo for 10 seconds instead of asking first. DESIGN section 7.

**Consequence.** ADR-028's count of widgets stays at one per setting, and its list of what Settings holds becomes: suspended tab recovery, restore speed, the keyboard shortcuts, a read only sync line, and reset. AMO's linter reports `commands.openShortcutSettings` as unsupported at the manifest's minimum Firefox, 115; it is a warning, the call is guarded by a probe, and a Firefox without it gets the one line hint.

---

## ADR-055: Local favicons and tab open times on the Devices pane

Date 2026-12-13 (written 2026-12-13T19:16:19+00:00). Status accepted, requested by the owner. Part of T-720. Adds the required permission `favicon` on Chromium only (AGENTS.md hard rule 4) and two optional per-tab fields to the file format (PLAYBOOK section 4). Amends ADR-051 where it says the sync record carries a tab's `favIconUrl`. ADR-054 is reserved by another change.

**Context.** The Devices pane lists another device's tabs as bare titles and addresses. The owner wants to tell tabs apart at a glance, with an icon, the host, and when a tab was opened and last used. Two constraints hold. The extension may not fetch an icon from the network (hard rule 3: exactly two files make a request, each to its own fixed origin), and a synced record should carry no more than it needs. Browsers do not expose when a tab was opened.

**Options for the icon.**

| Option | Trade-off |
|---|---|
| Chrome and Edge `favicon` permission, loading the browser's own local cache from the extension's own address `chrome-extension://<id>/_favicon/?pageUrl=<url>&size=16` | **Chosen for Chromium.** No network request, because the browser serves the icon it already holds. Costs a new required permission. [Unverified] I believe `favicon` shows no install or update warning in Chrome, but it has not been measured the way `alarms` was in ADR-048 |
| Fetch each tab's `favIconUrl` | Rejected by hard rule 3. It would contact every site in the list, and tell each one that the person has the page open on another device |
| Letter avatars only: the first letter of the host on a tinted circle | **Kept as the Firefox path and the fallback.** No permission, no network. Firefox has no equivalent of the `favicon` permission. Less recognisable than an icon |

**Options for the opened time.**

| Option | Trade-off |
|---|---|
| A local note kept by the background worker | **Chosen.** The only way to know, since no browser API gives the opening time. Costs a small record in `storage.local`, and the answer is only as good as the time TabsPack has been running |
| Show only the last used time | Nothing to store, and the browser already supplies `lastAccessed`. Does not answer "how long has this been open", the thing the owner asked for |

**Decisions.**

1. **`favicon` is a required permission in `manifest.chrome.json` only.** The Firefox manifest does not declare it. The page decides by whether the manifest holds the permission, not by the browser's name.
2. **Icons come only from the browser's local cache,** at the extension's own address, built in the adapter. Where the cache returns its generic globe, and on Firefox always, a letter avatar is shown. No icon address is fetched, and none is requested from a site.
3. **No favicon address or icon bytes go into a sync record any more.** Remote `favIconUrl` values other than `data:` ones are stripped before the record is encrypted. Before this, they were included in the encrypted record.
4. **Two optional per-tab format fields.** `openedAt`, an ISO 8601 string, advisory: when the tab was opened as far as the writer knows. `openedAtExact`, a boolean, false when `openedAt` is only the first time the writer saw the tab already open ("at least"). Absence means unknown, never old. Additive, so `schemaVersion` stays 1. A reader keeps the `openedAt` text as found, like `lastAccessed`. They are written in exports, snapshots, the recovery copy and sync records whenever known.
5. **How `openedAt` is known.** The background worker keeps a local note in `storage.local` key `tabOpened` (tab id to {at, exact, url}), and a short lived key `tabOpenedCarry` for 3 minutes after a browser start. A tab created while TabsPack runs is stamped exactly. Tabs already open at install or update are stamped then and marked inexact. At a browser start the note is carried over by address, oldest first, because tab ids restart. Closing a tab by hand drops its entry; a window closing, which is also what shutdown looks like, does not. The note is rebuilt to exactly the open tabs and capped at 3000 entries.
6. **What the pane shows.** A 16px icon, the title, the host, and a muted line such as "Opened 10:42 · open 3 days · last used 2 hours ago", with "Open at least 3 days" when inexact. Full times are in a tooltip, and the exact last used time is visible on wide screens.

**What was given up.**

- A new required permission on Chrome and Edge. Existing Chromium users receive it with the update. [Unverified] whether Chrome shows a warning for it.
- The opened time is known only while TabsPack runs. Tabs open before install or update, and tabs opened while the browser was running without the extension, say "at least".
- Firefox gets letters, not icons.
- The local note holds the address of each open tab, as well as its time, in extension storage on that machine. It does not leave the device except as the `openedAt` fields inside the person's own exports and snapshots, and the encrypted sync record.

**Consequence.** `manifest.chrome.json` adds `favicon`. PLAN.md Table P8 gains the row and NFR-007 says five required permissions on Chromium. `docs/SPEC.md` gains two rows. The schema is regenerated. PRIVACY.md 1.7 and its site page, SECURITY.md, the store permission justifications, MANUAL-CHECKS row 9 and the CHANGELOG change with it. Lint and the manifest assertions expect the permission on Chromium only.

---

## ADR-056: One Sessions page in place of Export, Import, Snapshots and Devices

Date 2026-12-14 (written 2026-12-14T19:51:09+00:00). Status accepted, approved by the owner on the clickable preview, version 4. Task T-722. Amends ADR-054 where it lays out the manager's panes; keeps its tokens and its theme in reach.

**Context.** Seven panes asked a person to know our words before doing anything: an export was a pane with a settings card, an import another pane, a snapshot a third, another device's tabs a fourth. Non technical users read "Snapshots" as jargon, and the same tabs appeared in three places with three different controls.

**Options.** Keep the panes and rename them. Merge them into one page where open tabs, recent sessions and saved sessions share one list with one way to choose tabs. Or a wizard per task.

**Decision.** One **Sessions** page: Open now (every browser profile on every computer, windows, tabs), Recent, Saved. One way to choose tabs, checkboxes everywhere, and one bar that acts on the choice (Copy to, Export, Save). Export and Import become icons in the title row; export settings move into a small panel under "More options", all kept. Duplicates and Combine are buttons, not a menu. The theme control is one icon that cycles System, Light, Dark. Dragging tabs onto a window copies them, and holding **Shift** while dropping moves them: Alt was rejected because most Linux desktops use Alt-drag to move the whole window, and Option-drag means copy on a Mac. Every drag has a click path, Copy to…, with a "Move instead" box.

**Consequence.** The rail has four items. The Export, Import, Snapshots and Devices panes are retired, their engines are not. The browser's own recently closed list had no place on the new page, so the optional `sessions` permission it needed is removed from both manifests and PLAN.md Table P8: one permission fewer, never more. Plan: [plans/sessions-redesign.md](plans/sessions-redesign.md).

---

## ADR-057: Open from Sessions opens directly, asleep, with Undo

Date 2026-12-14 (written 2026-12-14T19:51:09+00:00). Status accepted. Task T-722. Amends DOMAIN business rule 4 ("Nothing opens without an explicit action after the preview").

**Context.** Business rule 4 put a preview between every pack and the tab strip, because a restore once loaded hundreds of pages at once. Two things have changed since: every restored tab is created asleep (ADR-024 to ADR-027), and the Sessions page already shows every window and tab of a session in place, expandable, before anything is pressed.

**Decision.** Open on a session, a window or another device's browser profile opens it at once, asleep, in new windows, through the restore engine and its report. The explicit action is the Open button on a list the person has just seen. Undo closes what was opened. Anything the restore could not open is reported, as rule 5 requires. Business rule 4 now reads: the user chooses what to restore; nothing opens without an explicit action on a list that shows what will open.

**Consequence.** The import preview is no longer a step on the way to opening. Importing a file adds it to Saved and opens nothing.

---

## ADR-058: Saving, waking and restore speed are not settings

Date 2026-12-14 (written 2026-12-14T19:51:09+00:00). Status accepted, requested by the owner. Task T-726. Amends ADR-047 (automatic snapshots off by default), ADR-048 (the recovery copy can be turned off), ADR-024 (opening asleep as a toggle), ADR-023 (recovering suspended tabs as a switch) and ADR-054 (restore speed presets).

**Context.** Each of these switches existed so a person could turn off something that protects them. Nobody is better off with the recovery copy off, with suspended tabs saved as a suspender's page, or with a thousand tabs loading at once, and every switch is a question a first-time user has to answer.

**Decision.** Always on, with no control: the recovery copy, recovering a suspender's real address, opening asleep. Restore speed is fixed at Balanced. Automatic saving is always on, every 30 minutes by default, with 5, 15, 30 minutes, an hour, a day, a week or a custom interval; the newest 10 automatic saves are kept by default, and a session saved by hand is never removed. Stored values are migrated: automatic snapshots that were off become every 30 minutes; any other interval in hours is kept in minutes.

**Consequence.** Settings shrinks to Sync, Saving and Reset. The stored fields stay readable so older settings do not break, but the switches are gone.

---

## ADR-059: Computer and profile names, inside the encrypted label

Date 2026-12-14 (written 2026-12-14T19:51:09+00:00). Status accepted, owner's choice of Table M2 option A. Task T-724. Amends ADR-053's label.

**Context.** Each browser profile is its own install of TabsPack and syncs as its own device. A person with Chrome, Edge, Brave and Firefox on one computer saw four unrelated "devices". An extension cannot read the computer's name or a browser profile's name; Chrome can give the signed-in account's email only behind a permission that warns at install.

**Options.** Ask once (chosen). Read the profile's email (rejected: a warning at install, Chromium only, and an address is not a name). Do not group.

**Decision.** The label plaintext gains `computer` and `profile`. Each browser profile asks once, as soon as it can read the account (right after making the key, or right after its approval opens it): which computer it is on, from the computers already known or a new name, and a name for the profile. Defaults are "<operating system> computer" and "Default", so dismissing the question costs nothing. `name` stays, equal to `computer`, for older readers. No new permission, nothing new the server can see.

**Amended 2026-12-15T02:42:39+00:00 (audit of T-724).** A computer name is stored per browser profile, so renaming the computer from one profile split its group. Renaming the computer from a name the person gave now also sends a sealed inbox command `{"op":"rename","from","to"}` (ADR-060's inbox, docs/SYNC.md section 5) to every other device whose label names the old computer; a receiver whose computer is still `from` takes the new name, keeps its profile name and uploads, and anything else is ignored. The first naming sends none, because two computers that both still carry the default name are not one computer. Nothing new the server can see beyond one more opaque command.

---

## ADR-060: Copy and move tabs between devices through an encrypted inbox

Date 2026-12-14 (written 2026-12-14T19:51:09+00:00). Status accepted. Task T-723, which delivers B-605 (send to device). Amends ADR-051's first release scope, which had no send-to-device.

**Context.** Seeing another device's tabs was a pull. The approved design lets a person copy or move tabs between any windows on any of their devices, by Copy to… or by dragging.

**Decision.** A per-device inbox on the sync server. A sender encrypts a command (open these addresses in that window, or close these tabs) with the account's data key, kind `command`, and posts it to the target's inbox; the target polls every 5 minutes and when a TabsPack page opens, applies it, marks it done and uploads. The server stores opaque blobs, 256 KB at most, 200 pending per device, for 14 days. A **move never removes the source before the copy is confirmed**: between two windows of this browser it is a native `tabs.move`; from another device it closes the source by command after the tabs exist here; to another device it closes the source only after the target has marked the open command done. A close removes a tab only when its address still sits where the command says, so a stale command cannot close the wrong tab. Opened tabs are created asleep with the same URL filtering as a restore.

**What was given up.** A command waits for the target to be on and polling: minutes, not seconds. A window on another device is matched by its position, first address and tab count, and falls back to a new window when it has changed. Undo is offered only for changes inside this browser.

---

## ADR-061: Support messages carry a subject, a required email and attachments

Date 2026-12-14 (written 2026-12-14T19:51:09+00:00). Status accepted, owner's choice of Table R3 option A. Task T-725. Amends ADR-039.

**Context.** A report we cannot answer is half a report, and "it looks wrong" without a screenshot is a guess. Attachments are also the most dangerous thing a public endpoint can accept.

**Decision.** The form asks for a subject, a message and an email, all required, and accepts up to 3 files: PNG, JPEG, WebP or GIF up to 10 MB, MP4 or WebM up to 20 MB, 25 MB together. The type is decided by the file's first bytes, never its name, in the extension and again in the relay; SVG and everything else are refused. The relay strips location and camera metadata from JPEG and PNG, renames every file `attachment-N` with the extension of its real type, attaches it to the email and stores nothing. The relay still accepts the 1.3 payload. When the relay is unreachable the mail client fallback carries the text only, and says so.

**Consequence.** PRIVACY.md 1.8 says an email address and any attached files are sent to support when the person presses Send, are kept only in the support mailbox, and are never stored by the relay. Metadata in WebP, GIF and video is not stripped: LIMITATIONS records it.

---

## ADR-062: The popup is a sync hub, and a tab clicked there opens in this window, asleep

Date 2026-12-15 (written 2026-12-15T07:22:03+00:00). Status accepted, from the owner-approved preview [plans/sessions-redesign-preview-v5.html](plans/sessions-redesign-preview-v5.html). Task T-727. Amends ADR-009's popup (one click export) and extends ADR-057.

**Context.** The product is moving from an export and import tool to a sync provider. The popup spent its space on a scope control, a format sentence, Export and Copy, while the other devices' tabs, the reason to sync, were a list that could only hand off to the manager.

**Options.** Keep export in the popup and add the device list under it (rejected: two products in 360 px, two primary actions). Open a clicked tab in a new window through ADR-057's Open (rejected: a window per page for one tab). Open it in this window, loaded and in front, as the browser's own history menu does (rejected: breaks always asleep, ADR-058). Open it in this window, asleep, behind the tab in front (chosen).

**Decision.** The popup shows the account and an honest status line, a compact banner per browser waiting to join, Save open tabs and Open TabsPack, then one row per other browser profile opening to its first four tabs. A tab click goes through the restore engine with `intoWindow` set to the current window, unloaded, unpinned, duplicates skipped, no placeholder page, and the popup says what happened. Signed out, the popup is a hero with Turn on sync. Export, import and Help are footer links to the manager; export stays on Sessions and the keyboard commands. The join banner cannot name the joining browser, because the request carries no label and adding one would tell the server a browser name (docs/SYNC.md section 7).

**Consequence.** The popup no longer exports, so its toolbar badge after an export is gone (the keyboard commands keep theirs) and the smoke run checks the download from the Sessions page. Every other device's record is fetched once when the popup opens, for the tab counts, which is the same read the Sessions page makes.

---

## ADR-063: Anonymous usage counts through our relay, and site analytics after consent

Date 2026-12-15 (written 2026-12-15T07:48:23+00:00). Status accepted, owner's decision of 2026-12-15. Task T-728. Supersedes ADR-005. Amends ADR-039 (a second path on the relay origin), ADR-040 (the site loads one thing from another server, after consent) and ADR-050 (the extension now has analytics, of a constrained kind).

**Context.** ADR-005 chose no telemetry, accepting that quality and use would be judged from issue reports and store dashboards. Since then the product has grown from an exporter into a sync provider with a Sessions page, a popup hub, copy and move between devices and a support form, and nobody knows which of these people use, where sign in is abandoned, or whether the popup or the manager is where the work happens. The owner decided on 2026-12-15 to add product analytics in PostHog and GA4, on by default in Chrome and Edge with a clear switch, off in Firefox until the person opts in, and to change the privacy policy to say so. Sync stays end to end encrypted.

**Options considered.**

| | Cost |
|---|---|
| Keep no telemetry (ADR-005) | No new disclosure, no new path. Leaves every product question to guesswork, which the owner has decided is the larger cost |
| Bundle the PostHog and GA4 SDKs in the extension | Not an option. MV3 forbids remote code, both SDKs fetch configuration and scripts, the keys would ship in the package, and every event would carry the person's IP to both vendors |
| Call PostHog and GA4 directly from the extension with `fetch` | No SDK, but the PostHog token and the GA4 API secret would ship, both vendors would see the person's IP, and two new origins would need host permissions or would be refused by CORS |
| **Send events to our own relay, which validates and forwards** | **Chosen.** One more path on an origin the extension already knows, no key in the package, the IP stripped before anything leaves Cloudflare, and one place where the allow list is enforced for every client version |

**Decisions.**

1. **What is collected.** An event name from a fixed list (installed, updated, daily_active, popup_opened, manager_opened, session_saved, session_restored, export_done, import_done, sync_signin_started, sync_signed_in, device_approved, tabs_copied, tabs_moved, support_sent, settings_changed, error_shown), each with at most a few properties whose values come from fixed lists: tab counts only as buckets (0, 1, 2-5, 6-20, 21-100, 100+), export and import formats, this browser or another, the support route, a setting's key and an error code. Each batch adds a random install id (`crypto.randomUUID`, kept locally, deleted when the switch goes off and replaced when it goes on), the extension version, the browser family (chrome, edge, firefox, other) and the interface language. The list lives in `src/core/analytics.ts` and, identically, in `server/support-worker/worker.js`; a unit test fails the build if they differ.
2. **What never is.** No URL, title, host, email, sync account id, device or profile name, file name, exact count, free text or IP address. The extension drops unknown names, keys and values before storing; the relay refuses a whole batch containing any of them.
3. **Defaults.** On by default where the build declares no data consent system (Chrome and Edge), off by default where the manifest declares Firefox's `data_collection_permissions` (decided from our own manifest, not a browser name, per AGENTS.md hard rule 2). In Firefox, turning the switch on calls `permissions.request({ data_collection: ["technicalAndInteraction"] })` through the adapter inside the click; declining leaves it off, and revoking it in Firefox stops sending. The switch is on Settings under Privacy, with one line of explanation and a link to the policy. It is not part of `Settings`, so Reset leaves the person's choice alone.
4. **Transport.** Events are queued in `storage.local` (at most 50), a one shot alarm flushes them after 5 minutes, and `sendEvents` in `src/core/relay.ts` posts one batch to `RELAY_ORIGIN/v1/events`. The queue is deleted before the request, so a failure drops the batch with no retry. Nothing is queued while the switch is off. A daily alarm queues `daily_active` at most once per UTC day.
5. **No new permission and no new install warning.** The relay origin stays an optional host permission. The route answers CORS for any origin, so a plain `fetch` from the service worker or a page succeeds without host access. Verified in Chromium by the smoke run, where the request is intercepted from the service worker. [Inference] Edge behaves as Chromium, and Firefox MV3 applies CORS the same way to extension requests without host permission; MANUAL-CHECKS row 14 confirms both against the deployed relay. The extension CSP has no `connect-src`, so nothing there needed to change. Lint is unchanged: the request is from `src/core/relay.ts` to `RELAY_ORIGIN`, the file and origin it already allows.
6. **The relay.** `POST /v1/events`: JSON only, 12 KB cap, strict validation, its own rate limit binding `EVENTS_BURST` keyed `ev:<ip>`, then a 204 and, through `ctx.waitUntil`, a forward to PostHog's batch API (`https://us.i.posthog.com/batch/`, token from the secret `POSTHOG_PROJECT_TOKEN`, `distinct_id` the install id, `$process_person_profile: false`, `$geoip_disable: true`, `$lib: "tabspack-relay"`, no `$ip`) and to the GA4 Measurement Protocol (`G-7X7J3LR59W` as a plain variable, `api_secret` from the secret `GA4_API_SECRET`, `client_id` the install id, 25 events a request). Either destination is skipped when its secret is unset.
7. **The website.** GA4 `G-DYV9JWXYMP`, with Consent Mode v2 defaulting every storage type to denied, an Accept or Reject card of equal weight, remembered in `localStorage`, and the tag requested only after Accept. Ads storage, ads user data and ads personalisation stay denied. `scripts/check-site.mjs` now fails on any remote load in a page and on any remote address in `site.js` other than Google's tag, and checks the denied default.

**What was given up.**

- "No analytics" and "no telemetry", in the extension and on the site. PRIVACY.md 1.9 says what replaced them, in its own section, and the store listings disclose User activity on Chrome and technical and interaction data on Firefox.
- "Out of the box TabsPack cannot reach any address." It still holds no host permission at install and can read no site, but on Chrome and Edge it now sends counts to our relay by default.
- Precision. Bucketed counts and no free text mean the counts say which features are used, not why. That is the point.
- Integrity of the counts. Anyone can post well formed fake events to a public endpoint; the rate limit bounds the volume, and the counts are read as trends, never as an audit.

**Consequence.** New `src/core/analytics.ts`, `src/background/analytics.ts`, five adapter methods (`dataConsentDeclared`, `hasDataCollection`, `requestDataCollection`, `removeDataCollection`, `uiLocale`), the route and its tests in the support worker, a smoke check with the switch on and off, MANUAL-CHECKS row 14, PRIVACY.md 1.9 with the site's privacy and cookie pages, the store listing's privacy answers, SECURITY.md rows for the route, and the lint i18n rule now skipping the browser's own `@@` messages. AGENTS.md hard rule 3, PLAN.md NFR-006 and NFR-009, and Table P8 change with it. Deploying needs the two secrets and `npm run relay:deploy`, documented in `server/support-worker/README.md`.

## ADR-064: An uninstall page that asks why, with short answers in Google Chat

Date 2026-12-15 (written 2026-12-15T15:57:36+00:00). Status accepted, owner's decisions of 2026-12-15 (Tables U1 to U3: go ahead; rough details plus the usage id; a row per answer, Google Chat for short answers and email only for long ones). Task T-729. Amends ADR-063 (two more relay routes, and the usage id leaves in one more place) and ADR-040 (one more script on the site, reaching only the relay).

**Context.** Nothing told us why people remove TabsPack. Every browser we ship to lets an extension name one address to open after it is removed, and the owner's Reply Wizard has run such a page since 2026-11 with useful results. The owner asked for the same here, kept every answer, and asked not to be "spammed with emails": short notices in Google Chat, email only for long ones or ones with attachments.

**Options considered.**

| | Cost |
|---|---|
| Rough details only in the address | Shares the least, but the answer cannot be read beside that install's usage counts |
| **Rough details plus the usage id while counts are on** | **Chosen.** The reason sits on the install's own PostHog timeline. With counts off there is no id and nothing joins |
| Email every answer | Simplest, and the flood the owner ruled out |
| A new D1 database for TabsPack | Works, but the PalWorks relays already share `palworks-feedback` (owner's design of 2026-12-04), which one query reads across products |
| **The shared `palworks-feedback` table, Chat for short answers, email for long ones** | **Chosen.** No new database or schema, one place to read, a quiet channel for the common case |

**Decisions.**

1. **The address.** `runtime.setUninstallURL` through a new adapter method, `setUninstallUrl`, set on install, on every browser start and whenever the usage switch, the sync sign in or the local day counts change. It opens `https://palworks.github.io/tabspack/uninstall/` with `v` version, `b` browser family, `l` language, `d` days since install and `a` days a TabsPack page was opened (each a bucket), `s` sync on or off, and `c` the usage id only while `analyticsOn` is true. The install day and the days of use live in local storage under `usageDays` and nowhere else until then. Installs from before T-729 have no install day and send `d=unknown`.
2. **The page.** One screen, noindex and outside the sitemap, no cookie banner: nine one-tap reasons, an optional comment (2000 characters) and an optional email, one primary button, inline errors, and nothing typed lost on a failed send. `website/assets/uninstall.js` posts JSON to the relay and nowhere else; `scripts/check-site.mjs` fails on any other address in it. With a `c` it also posts once to `/opened`.
3. **The relay.** `POST /v1/feedback/uninstall`: JSON only, 8 KB cap, the reason from a fixed list, the context fields each checked and blanked when malformed, the shared `BURST` limit keyed `fb:<ip>`, at most 1000 rows a day. The operator is told first and the row then records how in `delivered`: a comment of at most 500 characters goes to Google Chat (secret `GCHAT_WEBHOOK_URL`, only a `chat.googleapis.com` webhook is called, thread `tabspack-uninstall`, at most 50 a day plus one closing line); a longer one is an email to support@ with the person's address as Reply-To, at most 30 a day. Nothing falls back from Chat to email. The row goes to `feedback` in `palworks-feedback` with product `tabspack`, kind `uninstall`, the reason as `category`, the words as `message`, the email as `reply_to` and the context as JSON in `extra`; our rows older than 365 days are deleted on the next answer. PostHog gets `uninstall_reason` with the reason, the buckets, `has_comment` and `has_email`, never the words or the email. `POST /v1/feedback/uninstall/opened` sends `uninstall_page_opened` only when the context has a usage id.
4. **The support form stays email.** It always carries a reply address and often attachments, and replying to it is an email thread, so routing it to Chat would make answering harder.

**What was given up.**

- The extension's "TabsPack talks to two addresses" stays true, but the browser now opens a third page after removal. PRIVACY.md 1.10 says so in its own section.
- Answers are not anonymous when someone types their name or email, which is why words and addresses stay in our table and our inbox and never reach PostHog, and are deleted after a year.
- A short answer Chat refuses is only in the table; someone has to read it there.

**Consequence.** New `src/core/uninstall.ts`, `src/background/uninstall.ts`, the adapter method, two relay routes with their tests (the shared schema copied into `test/tools/palworks-feedback/`), the site page and script, a `noindex` front matter field in `scripts/gen-site.mjs`, PRIVACY.md 1.10 and the site's privacy page, MANUAL-CHECKS row 15, and the relay's `.env` gaining `FEEDBACK_D1_ID`. Going live needs `npm run relay:deploy`, the `GCHAT_WEBHOOK_URL` secret and the site deploy; the extension half ships with the next store release.

## ADR-065: The T mark, and store media rebuilt from the product as it is

Date 2026-12-15 (written 2026-12-15T16:53:27+00:00). Status accepted, owner's decision of 2026-12-15 (Table L1, option E, "T monogram"). Task T-730. Supersedes the illustrated mark of T-504 and the raster master described in `scripts/gen-assets.mjs` before this change.

**Context.** The old mark was an illustration of a fan of coloured tabs behind a window with a restore arrow, made when TabsPack only exported and restored. It now also syncs between browsers and computers, shows every device's tabs on one page, and copies or moves tabs between them. The owner felt the mark no longer did justice to that, and the store screenshots, tiles, social card and website shots all showed retired screens (the export pane, the Snapshots pane, the signed out popup).

**Options considered.** Six directions were drawn and compared at 128, 48, 32 and 16 px on light and dark (stacked tabs, bridge, loop, shielded tab, T monogram, parcel). The owner chose the T monogram.

**Decisions.**

1. **The mark.** A T on an indigo tile (#4F46E5): the crossbar is a browser tab, its flared lower corners the shape of a tab in a tab strip, an amber line (#F59E0B) for the active tab, and a light band where the tab meets the stem. `assets/icon.svg` is the master and `assets/icon-16.svg` the 16 px cut, which drops the line and the band. A letter is the one shape that still reads at 16 px, so the mark is geometric and every size is drawn straight from the vector, with no downscale and no sharpening pass.
2. **The icon set.** `npm run assets` writes `assets/icons/icon-16|32|48|128.png`, the 512 px `assets/icon.png` the other scripts read, Edge's 300 px logo and the site's `website/assets/img/icon-128.png`.
3. **Store media from the product as it is now.** `npm run store-art` photographs the built extension signed in to sync, against the stand-in server the smoke run already uses (`scripts/lib/fake-sync.mjs`), so the popup hub, the Sessions page, Copy to, a saved session and Settings show three devices with real encrypted records decrypted by the shipped code. The manager is photographed at 960 CSS pixels so its text stays readable in a 1280 by 800 screenshot. Five screenshots, both promo tiles and the store icon are composed in the new indigo field with the amber line, and the website's product shots are cut from the same captures in both themes.
4. **What is staged, said plainly.** The demo session, the other two devices, and when each tab was opened (a note the extension keeps and no API can set). Nothing else. No capture run reaches the internet; the run fails if a tab leaves its demo address.

**What was given up.** The illustrated mark's warmth and its literal picture of a restore. The T says less about what the product does on its own, which the screenshots and the name now carry.

**Consequence.** New `assets/icon.svg` and `assets/icon-16.svg`; `scripts/gen-assets.mjs`, `scripts/gen-store-art.mjs`, `assets/promo/art.html`, `scripts/gen-og.mjs` and the promo video pages rewritten for the mark; new screenshot file names in `assets/store/` and `store_listing.md` Table S10; the website home page's images and their alternative text. The extension's own pages pick the mark up from `icons/`. Store uploads wait for the owner's go-ahead.


## ADR-066: Health alerts from both workers to a Google Chat space

Date 2026-12-16 (written 2026-12-15T19:35:42+00:00). Status accepted, the owner's decision of 2026-12-16 (Table M2, 3A: build health alerts now; customer and money alerts wait until there are payments). Task T-731.

**Context.** The sync worker and the relay fail quietly: a refused sign-in mail, a used-up mail cap, a D1 or R2 error, a failed hourly purge, a refused support email, usage counts PostHog or Google refused, an uninstall answer not kept or a Chat post refused all end as an error code to one person and nothing to us. The owner set up a "TabsPack Alerts" Google Chat space with a "TP: System Health" webhook.

**Decision.** Both workers read a secret `HEALTH_WEBHOOK_URL` and, when it is a `chat.googleapis.com/v1/spaces/` webhook, post one line to the thread `tabspack-health`: the worker, a kind (`mail_config`, `mail_cap`, `mail_failed`, `storage`, `purge`, `support_cap`, `events_forward`, `feedback_store`, `chat_failed`, `notice_failed`, `feedback_purge`), a fixed sentence with at most a status number or an error class, and the time. Never an address, email, account or device id, typed word or error message (an error message can quote a query or a key). One alert of a kind an hour: a per-isolate guard, plus a marker in D1 (`rate_events`, bucket `health:<kind>`) or KV (`health:<kind>:<hour>`), written only after the post succeeds, so a failed post does not silence the next failure. Alerts go after the response, through `waitUntil`.

**What was given up.** Detail: an alert says what failed, not for whom or why in full, so diagnosis still starts in the Cloudflare dashboard. And completeness: a failure in the first minute of an hour hides a different-cause failure of the same kind for the rest of it.

**Consequence.** A "Health alerts" section in both `worker.js` files, `test/unit/health.test.ts`, the secret on both workers, and a line in each worker's README. The "TP: Customer & Money" webhook is saved and unused.

## ADR-067: The 1.3.0 audit: fail closed on caps, no silent rejoin, no tag on the uninstall page

Date 2026-12-16 (written 2026-12-15T19:35:42+00:00). Status accepted, the owner's request of 2026-12-16 for a strict audit of the whole codebase before the 1.3.0 store submission. Task T-732.

**Context.** Four reviews (sync and its worker; core, adapter and background; the extension pages; the relay, website and scripts) found two high and several medium defects. The ones that change behaviour a person or a reviewer can see are recorded here; the rest are in CHANGELOG.md.

**Decision.**
1. **Sign-in codes.** An attempt is counted in the same statement that checks it, so guesses sent in parallel each count; verify is limited to 30 per IP an hour. New addresses may use at most 80% of the daily mail cap, so a flood of random addresses cannot lock existing users out.
2. **Start fresh.** The account address gets a short notice email. A device whose key was replaced by Start fresh elsewhere no longer asks to join on its own: it shows Ask to join, and only a press starts the request. Before, whoever took over the account and pressed Start fresh could approve the requests the other devices made automatically and read their tabs.
3. **Uninstall answers.** Each answer is kept first, marked with the way it is about to be told, and its place in the day decides whether Chat or email may still be used, so answers arriving together cannot pass the daily rooms; with D1 down nothing is told and the answer is refused. Feedback past a year is purged daily from the first usage-count batch, because the Cloudflare account has no cron to spare.
4. **The uninstall page** never loads Google Analytics and clears its address once read, so the installation number never reaches Google.
5. **Imports and restores.** A text line is an address only with `//` or a known scheme, so titles with a colon survive a titled text round trip; readers say how many entries they left out; a Firefox container that does not exist here, or a private store in an ordinary window, is dropped and reported instead of failing the tab; private tabs are not noted unless private windows are included.
6. **Safety nets.** Sessions page actions run one at a time; a partial Remove duplicates failure is shown as an error with the count; the usage switch repaints from storage when it cannot be stored; lost snapshot index entries are recovered at start; the recovery copy is skipped, not thrown, when storage is full; the inbox run takes a Web Lock; `npm run pack` refuses to write an archive if it finds a key shape or a source map.

**What was given up.** Convenience after Start fresh: every other device needs one press to rejoin. And a little reach for new addresses on a day the mail cap is nearly used.

**Consequence.** Changes across both workers, `src/core`, `src/ui` and `scripts`, about 40 new tests, PRIVACY.md 1.11, docs/SYNC.md, SECURITY.md, and redeployed workers (sync 3fd08e97, relay a5c53bcb). Left for later, in ROADMAP Table R1: the envelope's version and flags bytes in the authenticated data (next envelope version), the `web-ext` 10 upgrade for the remaining dev-only audit warnings, and a UI for the recovery copy's storage-full state.

## ADR-068: Auto sleep with the browser's own discard, off by default, explained

Date 2026-12-16 (written 2026-12-16T17:35:23+00:00). Status accepted, the owner's Option C of 2026-12-16 and the /autoplan gate of the same day. Tasks T-733 to T-736, T-742, T-743. Plan: [plans/auto-sleep.md](plans/auto-sleep.md).

**Context.** A restored tab opens asleep (ADR-024 to ADR-027) and then stays loaded forever once woken. Five extensions were read from their shipped source (The Marvellous Suspender, Auto Tab Discard, The Great Suspender Reloaded, Tab Wrangler, Super Tab Sorter); all are GPL or unlicensed, so ideas were taken and no code. The suspenders that stand their own page in for a tab carry health checks, recovery pages and lose tabs on uninstall; all of them are moving to the browser's discard.

**Decision.**
1. Only `tabs.discard`. No page of our own, no screenshot, no favicon store, no content script, no host permission (ADR-023 already forbids writing our address into a tab).
2. Off by default on every install, because a discarded tab loses unsaved typing and phase 1 cannot see typing; the Settings card says so.
3. One alarm, period `clamp(timeout / 6, 1, 5)` minutes; at most 20 tabs per check; each tab re-read before its discard.
4. Idle time is `now - max(lastAccessed, leftAt, resumedAt)`. `resumedAt` is set when `storage.session` is found empty (a browser restart; `onStartup` is not relied on, ADR-048), when the gap since the last check exceeds `max(2 * period, 10 minutes)` (system sleep), at the end of a pause, and when the feature or its timeout changes. No `idle` permission.
5. Strengths: `auto` checks every protection; `bulk` (the person's many-tab actions) skips the timer and the keep-N floor only; `single` (the person's one-tab action) also skips pinned, never-sleep, keep awake and sound. No strength sleeps a browser page, an unsettled tab or the active tab.
6. Keep awake is the tab's own `autoDiscardable = false` where an extension may set it, else a `storage.session` mark.

**What was given up.** Protection for unsaved typing and paused video until phase 2 (T-736), which needs an ADR superseding AGENTS.md hard rule 4. Per-tab marks do not survive a browser restart where `autoDiscardable` cannot be set.

**Consequence.** New `core/sleep.ts`, `background/sleep.ts`, adapter additions, a Settings card, a popup line, LIMITATIONS and SECURITY rows.

## ADR-069: The right-click menu, only if it costs no install warning

Date 2026-12-16 (written 2026-12-16T17:35:23+00:00). Status accepted on a condition. Task T-734.

**Context.** Every studied extension exposes sleep from a right-click menu, which needs `contextMenus` (Chrome, Edge) or `menus` (Firefox). AGENTS.md hard rule 4 asks an ADR for any new permission. [Unverified] the permission is believed to show no install or update warning.

**Decision.** Declare it as required only after gate P3 measures no install or update warning on Chrome, Edge and Firefox, as `alarms` was measured (ADR-048). If a warning appears, the menu is dropped and sleep ships with commands and the popup only. Chrome has no tab-strip context; Firefox's `tab` context is used where the API reports it.

**Consequence.** PLAN.md Table P8 row; LIMITATIONS row for Chrome's missing tab-strip menu.

## ADR-070: Sort the current window, stable, with Undo

Date 2026-12-16 (written 2026-12-16T17:35:23+00:00). Status accepted; the next release after auto sleep, the owner's gate answer of 2026-12-16. Tasks T-737, T-738.

**Context.** `sortTabs` orders only an export file. Super Tab Sorter shows both the demand and the trap: a version that sorted every window when one was asked, and no Undo.

**Decision.** Current window only. Modes by site, by title, and keep my site order (sites in the order each first appears). Stable, so sorting twice changes nothing. Pinned tabs move only if asked; groups keep their place and are sorted inside; group titles and moves need `tabGroups`, asked only in the click that turns on Order groups by name. The site key comes from our own two- and three-label rule with a short list of shared hosting suffixes, not a public suffix list (no new dependency). Close duplicates while sorting stays as the owner chose (off by default), never closing an active, pinned or audible tab or one with credentials in its address, and Undo reopens closed tabs asleep in their window, place, group and container. Undo restores relative order, not stored indexes.

**What was given up.** A closed duplicate comes back without its history, scroll or typed text; the Settings help line says so. Sorting all windows (T-741).

**Consequence.** New `core/sort-window.ts` (pure planning), `core/sort-run.ts` (apply and Undo, run where asked, no message protocol), a Sorting card and a popup button.

