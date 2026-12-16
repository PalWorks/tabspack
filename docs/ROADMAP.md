# Roadmap

**North star document.** Every unit of work on TabsPack is enumerated here, from the next commit to the parked ideas. If work is not in this file, it is not agreed, and if it is in this file, it has a phase, a bucket, a problem it solves and a recommended solution.

| Field | Value |
|---|---|
| Version | 1.7 |
| Date | 2026-12-13 (updated 2026-12-16T19:01:56+00:00: tab care merged (PR #20, #21), relay redeployed and site live (PR #22), local 1.3.0 builds packed for hand testing; updated 2026-12-16T18:37:24+00:00: T-737 and T-738 built; updated 2026-12-16T17:58:59+00:00: T-733 to T-735, T-742 and T-743 built; updated 2026-12-16T13:19:10+00:00: 1.3.0 live on Chrome and AMO, promo video on the Chrome listing, T-509; updated 2026-12-16T12:32:36+00:00: Edge Add-ons listing deferred, T-509; updated 2026-12-16T08:42:17+00:00: Firefox 1.3.0 submitted to AMO, T-509; updated 2026-12-15T19:35:42+00:00: T-730 done, T-731 health alerts, ADR-066, T-732 the 1.3.0 audit, ADR-067; updated 2026-12-15T16:53:27+00:00: T-730 the T mark and new store media, ADR-065; updated 2026-12-15T16:10:09+00:00: T-729 relay and site live; updated 2026-12-15T15:57:36+00:00: T-729 the uninstall page, ADR-064; updated 2026-12-15T12:32:50+00:00: the live check of MANUAL-CHECKS rows 4, 7, 10 to 14 in Chrome, T-722 to T-728; updated 2026-12-15T07:48:23+00:00: T-728 anonymous usage counts and site analytics after consent, ADR-063; updated 2026-12-15T07:22:11+00:00: T-727 the popup as a sync hub and the two-line sign in, ADR-062; updated 2026-12-13T19:16:19+00:00: T-720 sync without a passphrase, ADR-053; per-tab details on the Devices pane, ADR-055; T-721 extension pages redesign, ADR-054) |
| Scope and requirement ids | [../PLAN.md](../PLAN.md) |
| Decisions behind these choices | [DECISIONS.md](DECISIONS.md) |
| Procedures for doing the work | [PLAYBOOK.md](PLAYBOOK.md) |
| Supersedes | `docs/TASKS.md`, now removed. A separate task file would drift against this one |

No calendar dates anywhere. A solo build with agent assistance has no measured velocity yet, and inventing dates would make this document dishonest by the second week. Phases ship in order, and each has an exit test that must pass before the next begins.

## 1. Master backlog

Every task and backlog item, in one place and in order. Read the phase detail
sections below for constraints and acceptance criteria.

The split is by state: **Table R1 is what is left**, and Table R1b is
everything already closed, kept because a roadmap that deletes its history
stops being able to answer "why is it like this".

Table R1 is sorted by rank, cheapest win first. Table R1b is sorted by id,
because a closed row is history and history reads in order.

### How an id is made

There is no cleverness in the number. The letter is the only part that carries
meaning, and it answers one question: has this been agreed into the build?

| Prefix | Means | Where it lives | Example |
|---|---|---|---|
| `T-` | **Task.** Agreed work on a numbered milestone. It has a phase, acceptance criteria in section 3, and a test or a check that proves it | Phases `M0` to `M8` | `T-509` Store submissions |
| `B-` | **Backlog.** An idea for after v1. Not agreed, no acceptance criteria yet. Sequencing rule 5 says it cannot enter the build until somebody writes both | Releases `v1.1` to `v5`, or `Parked` | `B-101` Scheduled snapshots |

The digits are a serial, allocated in the order the row was written down, and
they are **not** a phase number. `T-717` was the seventeenth row of the T-7
series and belongs to phase M5; `T-511` was written into a gap in the T-5
series and belongs to M7. The Phase column is the authority on when a row
happens, and the Rank column on what to pick up first. The `B-` hundreds do
follow the release, from `B-1xx` in v1.1 to `B-6xx` parked, but that is a
convenience, not a rule to lean on.

**A promoted row keeps its id.** When a `B-` row is agreed into the build it
gains a phase and acceptance criteria, and it does not become a `T-`. `B-202`
shipped in M5 and is still `B-202`, because renumbering it would break every
reference for the sake of a letter. The prefix then records where the row came
from, which is worth knowing: it says this started as an idea rather than as
planned work.

The prefixes stay because they are load bearing. Measured on 2026-09-26, the
ids appear **472 times across 83 files**: in code comments next to the line
that implements them, in test names, in ADRs, in the pull request template, and
in fourteen commit subjects that can never be rewritten on a published branch.
Renumbering would buy a shorter id and cost every one of those references, with
git history left pointing at numbers that no longer exist. The count only ever
goes up, which is the argument rather than the number. ADR-042.

### Table R1: Open work

19 rows. Status values: `next` the immediate work, `todo` agreed
and queued, `doing` in progress, `for a person` blocked on a human rather than
on effort, `parked` deliberately not now.

**Effort** is engineering time for one person with agent assistance, and it is
a size not a date: `Small` under a day, `Medium` a few days, `Large` a week or
more, `Extra large` a milestone of its own. **Impact** is how much the row changes what a user
actually gets: `Critical` blocks the release, `High` is a reason somebody would
install or keep it, `Medium` is a real improvement to something that already
works, `Low` is worth doing and nobody would miss it.

Both are judgements, written down so they can be argued with a row at a time
rather than in the abstract. Rows closed before they were ever estimated carry
`--`: inventing an estimate after the fact is hindsight dressed as planning.
Rows that were estimated keep the estimate when they close.

**Date raised** is the day the row entered this document, not the day the
problem started existing. Most of the backlog arrived with the roadmap on
2026-09-24; the M6 rows came out of the first real export on 2026-09-25, and
the M7 and M8 rows out of the maintainer's own session on 2026-09-26. A row
that has been open a long time is worth a second look, which is the only
reason the column is here.

**Rank** is the pick up order, and it puts the low hanging fruit at the top.
It is computed, not chosen: `impact / effort`, with `Critical 4, High 3,
Medium 2, Low 1` over `Small 1, Medium 2, Large 4, Extra large 8`. A tie goes to the higher impact,
then to the lower id. So rank 1 is the largest return for the least work
currently on the board, and rank 15 is the most work for the least return.

The arithmetic is deliberately dumb, because that makes it arguable. To move a
row up the list, change its Effort or its Impact and say why in the same
commit. Nobody gets to promote a row by preferring it. Two things the rank
does not know: a dependency, which sequencing rule 1 and the Problem column
carry instead, and who can do the work, which is what `for a person` in Status
means. Rank 1 is a human's twenty minutes, not an agent's.

Problem and solution are the last two columns because they are the long ones.
Everything you scan for, a rank, an id, a size and a state, is to the left of
them and stays readable without scrolling.

| Rank | Id | Date raised | Task | Phase | Bucket | Effort | Impact | Status | Problem | Recommended solution |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | T-507 | 2026-09-24 | Full cross browser matrix | M5 | Quality | Small | High | for a person | Engine differences surface at the worst possible moment, in review | Automated in `npm run matrix`. Re-run 2026-09-26 against the tree as it ships, headed on a virtual display with a window manager and with `--grant-groups --keys`: **Chrome 27/27, Edge 27/27, Firefox 26 of 28 with 2 skipped, nothing failed**. Re-run 2026-09-28 against 1.1.0 the same way: **Chrome 30/30, Edge 30/30, Firefox 26 of 28 with 2 skipped, nothing failed**, the new rows being the three recovery rows. Four rows are left that only a person can do, and the twenty minute checklist for them is [MANUAL-CHECKS.md](MANUAL-CHECKS.md). **2026-09-28**: the checklist grew by the export preview and a killed browser recovery check, about thirty minutes |
| 2 | T-509 | 2026-09-24 | Store submissions | M5 | Release | Medium | Critical | next | Three review queues with different rules and different turnaround | Submit to Chrome Web Store, Edge Add-ons and AMO, with a Gecko source archive and build instructions. **Staged 2026-09-26**: version at 1.0.0, four audited packages in `dist/artifacts/`, the Chrome credentials verified read only, and the exact upload call written down in [store/submission.md](store/submission.md) Table T6. Blocked on three things a person has to do: the maintainer's go for a public listing under their own account, an Edge account, and an AMO account. **2026-09-28**: Chrome 1.0.0, resubmitted after a keyword spam rejection (Yellow Argon, other products named in the description), is **live**, and its listing now drives the rating ask and the site's install buttons. 1.1.0 was uploaded through the API the same day, submitted from the dashboard, and is pending review. By the maintainer's decision the next release, 1.1.0, carries the export preview and M9 together, and is the first version Edge and AMO receive. The Firefox manifest now declares Mozilla's data consent, which AMO requires of new extensions. **2026-12-16T08:42:17+00:00**: AMO 1.1.0 has been live since 2026-10-01 at https://addons.mozilla.org/firefox/addon/tabspack/; Chrome 1.3.0 (2026-12-15) and AMO 1.3.0 (2026-12-16T08:42:17+00:00) are submitted and pending review; the Firefox listing is now in `LISTINGS` and on the site. Edge Add-ons has never been submitted: a public search for the name finds nothing. **2026-12-16T12:32:36+00:00**: the maintainer deferred an Edge Add-ons listing. Edge installs from the Chrome Web Store after one "allow extensions from other stores" click; the anonymous usage counts already report `edge` as its own browser family, and that share decides when to list. Revisit at about 10 percent of active users or on user requests. **2026-12-16T13:19:10+00:00**: 1.3.0 approved and live on the Chrome Web Store and AMO; the promo video is Public and on the Chrome listing (listing update pending review); AMO's 1.3.0 licence corrected to AGPL 3.0 |
| 3 | B-204 | 2026-09-26 | Archive the stale tabs, then close them | v2 | Hygiene | Medium | High | todo | Seeing which tabs died is only half of it. The user still closes three hundred tabs by hand, which is the work they came to avoid, and the obvious shortcut is the one destructive thing TabsPack would ever do | Export the tabs the age filter selects, and only once the file is on disk, close exactly those. Needs a confirmation naming the count, a guarantee that no tab closes before its bytes are written, and an undo that is the file itself. Blocked on nothing but care. B-202, ADR-044 |
| 4 | B-401 | 2026-09-24 | Pack rendered as a readable page | v4 | Sharing | Medium | High | todo | Sending a colleague a JSON file is not sharing, it is homework | Explored 2026-09-26: [proposals/web-surface.md](proposals/web-surface.md). Splits into a `/viewer/` on the site, which needs no store review and is also a free format converter, and an HTML export in the extension, which is the weaker half. The viewer reuses `src/core/` unchanged: one parser, two surfaces |
| 5 | T-720 | 2026-12-13 | Sync without a passphrase | M11 | Sync | Medium | High | doing | The owner forgot their own sync passphrase between two devices and could not get the second one in. A secret that is typed rarely, on a new device only, is not remembered, and a first time user will not remember it either. The synced data is only each device's current open tabs, so a lost key costs a re-upload | Remove the passphrase. The first device makes the data key itself; each further device is approved with one click on a device that already syncs, after both show the same 2 digit number; the server only relays the data key, wrapped for the new device, and cannot open it. "Start fresh" is the way out when no device is at hand. Scope added the same day at the owner's request: the Devices pane and the popup's device list show per tab an icon (Chrome and Edge: the browser's local favicon cache through a required `favicon` permission, no network; Firefox: a letter), the host, and when the tab was opened and last used, from two new optional format fields `openedAt` and `openedAtExact`. Contract [SYNC.md](SYNC.md), acceptance criteria in Table R17. ADR-053, ADR-055 |
| 6 | B-503 | 2026-09-24 | Specification site and adoption outreach | v5 | Ecosystem | Medium | Medium | todo | A format is a standard only when a second implementation exists | Explored 2026-09-26: [proposals/web-surface.md](proposals/web-surface.md). `/spec/` generated from `docs/SPEC.md` so the two cannot drift, plus a resolvable schema URL, the example corpus and the conformance fixtures. The outreach half waits until there is a published extension to point at |
| 7 | B-605 | 2026-12-13 | Send a tab to another device | v1.4 | Sync | Medium | Medium | built in T-723 | Seeing another device's tabs is a pull; there is no way to push a tab you have open here to the machine you are about to use | A per-device inbox on the sync server, encrypted like a record, read when that device's popup or manager opens, opened through the import preview. Its own pull request, after T-719 ships. Acceptance criteria to be written before it starts, sequencing rule 5. ADR-051 |
| 8 | B-301 | 2026-09-24 | Workspaces | v3 | Workspaces | Large | Medium | todo | Power users run several projects at once and want to switch, not merge | Named sets of windows, one active at a time, switching by close and restore |
| 9 | B-606 | 2026-12-13 | Sync billing: a trial, then paid | v1.4 | Sync | Large | Medium | todo | Sync costs real money to run (storage, mail, a server) and is free during launch only | A trial, then a paid plan tied to the sync account's email. Stripe, with Creem as the fallback if Stripe cannot serve the account. Its own pull request, with its own ADR and a privacy policy update. Acceptance criteria to be written before it starts, sequencing rule 5 |
| 10 | B-501 | 2026-09-24 | Validating CLI | v5 | Ecosystem | Medium | Low | todo | A specification nobody can validate against without installing a browser extension will not be adopted | Small node CLI to validate, convert and diff packs, published from the same types |
| 11 | T-719 | 2026-12-13 | Cross-browser sync, first release | M11 | Sync | Extra large | High | doing | The tabs open on another computer or browser are out of reach without exporting a file there and importing it here, every time. B-604 declined sync and T-718 asked about it; the owner reversed the gate | Optional, end to end encrypted sync to `tabspack-sync.palworks.ai`: sign in by emailed code, end to end encryption with a key the first device makes (a passphrase until T-720, ADR-053), each install uploads only its own encrypted copy of its open tabs at most every 5 minutes, other devices listed when the popup or manager opens and opened through the import preview. Free during launch. Contract [SYNC.md](SYNC.md), acceptance criteria in Table R16. ADR-051. Merged in PR #3 and the server deployed on 2026-12-13; still open: MANUAL-CHECKS rows 7 and 8, then the 1.3.0 store submissions |
| 12 | T-721 | 2026-12-13 | Extension pages redesign | M11 | Interface | Large | High | doing | The theme was two clicks deep, restore speed asked for milliseconds, the snapshot rows crammed five controls on one line, and at 360 px the scope labels truncated to "All wi...", tree rows to a few characters and the Export button sat a long scroll down | The owner approved preview: the theme switch in the header, Settings as rows with restore speed presets and Undo on reset, grouped navigation, a phone layout with chips, a 2 by 2 scope grid, folded options, two line tree rows and sticky action bars, snapshot actions behind More, 40 px targets everywhere. ADR-054. Branch `feat/ui-redesign` (2026-12-13T19:08:15+00:00); still open: a person's look at it, MANUAL-CHECKS row 4 |
| 13 | B-602 | 2026-09-24 | Safari support | Parked | Release | Extra large | Medium | parked | Safari users cannot migrate at all | Needs Xcode packaging and a paid Apple developer account. Revisit after v1 traction |
| 14 | B-603 | 2026-09-24 | Encrypted and signed packs | Parked | Format | Large | Low | parked | A pack shared over an untrusted channel could be tampered with | Contradicts the human readable principle and adds key management. Only if a concrete user need appears |
| 15 | B-607 | 2026-12-14 | Opt-in website icons from a favicon service | v1.4 | Sync | Small | Low | todo | Firefox has no local favicon cache, and Chrome or Edge have none for sites that browser never visited, so those rows show a letter (ADR-055) | A Settings switch, off by default, that loads icons from Google's favicon service. Each person turns it on knowingly; it needs its own ADR, an optional host permission, a lint exception and privacy and store text, because Google would see the domains of the listed tabs. Its own pull request, with Google sign-in |
| 16 | T-722 | 2026-12-14 | One Sessions page | M12 | Interface | Large | High | Chrome checked live 2026-12-15, Firefox for a person | Seven panes asked people to learn our words (Snapshots, Devices) and showed the same tabs in three places with three different controls | ADR-056, ADR-057. Open now, Recent and Saved on one page, checkboxes everywhere, one action bar, Export and Import as icons, drag to copy with Shift to move, Open opens asleep with Undo. Plan: [plans/sessions-redesign.md](plans/sessions-redesign.md) lane 1. Done when the four old panes are gone, every tab on every device can be chosen, copied, moved, exported and saved from the one page at 360 px and on a desktop, and smoke covers it |
| 17 | T-723 | 2026-12-14 | Copy and move tabs between devices | M12 | Sync | Large | Medium | Chrome checked live 2026-12-15, Firefox for a person | Another device's tabs could be seen, not acted on; B-605 asked for send to device | ADR-060. An encrypted per-device inbox, polled every 5 minutes, and `transferTabs` for the four cases. Done when a move between two real browsers never loses a tab, a stale close never closes the wrong one, and the worker tests cover every route and cap. Lane 2 |
| 18 | T-724 | 2026-12-14 | Computer and profile names | M12 | Sync | Small | Medium | Chrome checked live 2026-12-15, Firefox for a person | Four browser profiles on one computer looked like four unrelated devices | ADR-059. Two names inside the encrypted label, asked once per browser profile, grouped on Sessions and in Settings. Lanes 2 and 4 |
| 19 | T-725 | 2026-12-14 | Support with a subject, a required email and attachments | M12 | Support | Medium | Medium | Chrome checked live 2026-12-15, Firefox for a person | A report we cannot answer, or without a screenshot, is half a report | ADR-061. Type by magic bytes on both ends, metadata stripped from JPEG and PNG, nothing stored by the relay. PRIVACY 1.8. Lanes 3 and 4 |
| 21 | T-727 | 2026-12-15 | The popup as a sync hub, and a two-line sign in | M12 | Sync | Medium | High | Chrome checked live 2026-12-15, Firefox for a person | The popup was an export tool while the product became a sync provider, and the sign in took three steps and a Sign in button | ADR-062. The owner-approved preview v5: account and status line, compact join banner, Save open tabs, Tabs from other devices opened here asleep, signed out hero; the sign in in two lines with auto-submit on the sixth digit. Done when smoke covers signed in, approval, signed out and the sign in at 360 px and wide, e2e-sync passes, and MANUAL-CHECKS row 13 is done. Branch `feat/popup-sync-hub` (2026-12-15T07:22:03+00:00) |
| 20 | T-726 | 2026-12-14 | Saving and waking always on | M12 | Durability | Small | High | for a person | Switches that only ever let a person turn off their own protection | ADR-058. Recovery copy, suspender recovery and opening asleep always on, restore speed fixed, automatic saving always on every 30 minutes by default with 5 minutes to a week or custom. Lanes 3 and 4 |
| 22 | T-728 | 2026-12-15 | Anonymous usage counts, and site analytics after consent | M12 | Product | Medium | High | Chrome checked live 2026-12-15, Firefox for a person | Nothing told us which features people use, so work went by guesswork; the owner decided on 2026-12-15 to add PostHog and GA4 | ADR-063, superseding ADR-005. Extension events from a fixed allow list, batched to the relay's `POST /v1/events`, validated and forwarded to PostHog and GA4 without the IP; on by default in Chrome and Edge, off and consent-gated in Firefox; switch in Settings; no new host permission. Site: GA4 behind a Consent Mode v2 banner. Done when verify, smoke and e2e-sync pass, the secrets are set and the relay deployed, the site deployed, and MANUAL-CHECKS row 14 is done. Branch `feat/analytics` (2026-12-15T07:48:23+00:00) |
| 23 | T-729 | 2026-12-15 | An uninstall page that asks why | M12 | Product | Medium | High | relay and site live 2026-12-15T16:10:09+00:00, extension half waits for the store release | Nobody told us why people removed TabsPack; the owner asked for an uninstall survey like Reply Wizard's, with short answers in Google Chat and email only for long ones | ADR-064. `setUninstallURL` to the site's uninstall page with rough details as buckets and the usage id while counts are on; nine reasons, a comment and an email; the relay keeps each answer in the shared `palworks-feedback` table, sends the reason to PostHog, posts short answers to Google Chat and emails long ones. Done when verify, smoke and e2e-sync pass, the relay and site are deployed with `GCHAT_WEBHOOK_URL` set, MANUAL-CHECKS row 15 passes, and the extension half ships. Branch `feat/uninstall-survey` (2026-12-15T15:57:36+00:00) |
| 24 | T-730 | 2026-12-15 | A new mark and store media of the product as it is | M12 | Product | Medium | High | done | The illustrated mark and every store and site image showed TabsPack before sync and the Sessions redesign; the owner chose the T monogram (Table L1, option E) | ADR-065. Vector master and 16 px cut, icon set, store icon and logo, five recaptured screenshots signed in to a stand-in sync server, both promo tiles, social card, website shots in both themes, refreshed promo video and explainer. Done when verify and smoke pass, the owner approves the media, and the store uploads go out with the next release. Branch `feat/new-mark-store-media` (2026-12-15T16:53:27+00:00). Owner approved the media and merged PR #12 on 2026-12-16; the store uploads go with 1.3.0 (2026-12-15T19:35:42+00:00) Chrome 1.3.0 submitted for review 2026-12-15T19:51:28+00:00 with the new media |
| 25 | T-731 | 2026-12-16 | Health alerts to Google Chat | M12 | Operations | Small | High | done | Sign-in mail, storage, support mail, usage counts and uninstall answers could fail without anyone hearing of it | ADR-066. Both workers post to the "TP: System Health" space, one alert of a kind an hour, no personal data. Live 2026-12-15T19:35:42+00:00 (sync 3fd08e97, relay a5c53bcb) |
| 26 | T-732 | 2026-12-16 | The 1.3.0 audit | M12 | Quality | Large | Critical | done | The owner asked for a strict audit of the whole codebase before the 1.3.0 submission | ADR-067. Four reviews; every high and medium finding fixed with tests; PRIVACY.md 1.11. Left: envelope header in the authenticated data at the next envelope version, `web-ext` 10 for the dev-only audit warnings, a UI for the recovery copy's storage-full state, a manual Firefox container restore check (MANUAL-CHECKS row 16) |
| 27 | T-733 | 2026-12-16 | Auto sleep: core and worker | M13 | Sleep | Large | High | merged, matrix green 2026-12-16, MANUAL-CHECKS row 17 for a person | Tabs woken after a restore stay loaded forever; heavy tab users pay in memory and battery for tabs unused for hours | ADR-068. `core/sleep.ts` and `background/sleep.ts`: one alarm, reasons by strength, idle from leaving the tab, cap 20 per check, restart and system-sleep rule, keep awake as `autoDiscardable`. Done when the unit tests of the plan's test artifact pass and the matrix sleeps a background tab on Chrome, Edge and Firefox. Plan: [plans/auto-sleep.md](plans/auto-sleep.md) |
| 28 | T-734 | 2026-12-16 | Auto sleep: popup line, commands and menu | M13 | Sleep | Medium | High | merged, matrix green 2026-12-16, MANUAL-CHECKS row 18 for a person | Nothing tells a person why a tab is still awake, and there is no quick way to sleep tabs | ADR-068, ADR-069. Popup status line with More; five commands; right-click menu only if gate P3 shows no install warning. Done when smoke reads the line at 360 px and wide and the matrix runs each command |
| 29 | T-735 | 2026-12-16 | Auto sleep: Settings card | M13 | Sleep | Small | High | merged, smoke green | The schedule and protections need one place | Off by default, the data-loss sentence, after, keep N awake, collapsed groups, pinned, never-sleep sites, disabled with a reason where discard or session storage is missing. Done when smoke covers the card at 360 px and wide |
| 30 | T-736 | 2026-12-16 | Auto sleep phase 2: page protections | M13 | Sleep | Large | Medium | blocked | Unsaved typing and paused video are lost when a tab sleeps | Needs `scripting` and an optional all-sites host permission, which AGENTS.md hard rule 4 forbids: blocked on an ADR superseding that rule by name, asked at point of use |
| 31 | T-737 | 2026-12-16 | Sort this window: core and apply | M13 | Sort | Large | Medium | merged, matrix green 2026-12-17, MANUAL-CHECKS row 19 for a person | Tabs stay in the order they were opened, so one site's tabs sit scattered across a window | ADR-070. `core/sort-window.ts` and `core/sort-run.ts`: by site, by title, keep my site order; stable; groups kept; lock, fallback moves, group repair, Undo by relative order; close duplicates while sorting, off by default. Next release after T-733 to T-735 |
| 32 | T-738 | 2026-12-16 | Sort this window: popup, Settings, commands | M13 | Sort | Medium | Medium | merged, matrix green 2026-12-17 | Sort needs a button, Undo and a mode | Popup Sort tabs with Undo line; Sorting card; groups permission only in the Order groups by name click |
| 33 | T-739 | 2026-12-16 | Nudge after a restore to turn on auto sleep | M13 | Sleep | Small | Low | todo | A restore is the moment the person sees tabs open asleep | One line after a restore, once. Deferred by the CEO review |
| 34 | T-740 | 2026-12-16 | Group tabs by site into tab groups | M13 | Sort | Medium | Low | todo | Sorting by site is half of grouping | Needs its own permission flow and Undo. Deferred by the CEO review |
| 35 | T-741 | 2026-12-16 | Sort all windows | M13 | Sort | Small | Low | todo | Someone with many windows sorts each by hand | Deferred: an unasked sort of every window is the failure that cost another sorter its rating |
| 36 | T-742 | 2026-12-16 | Sleep this window on the Sessions page | M13 | Sleep | Small | Medium | merged, matrix green 2026-12-16 | The Sessions page shows how many tabs are asleep but cannot sleep them | Bulk strength, eligible tabs only. Done when smoke shows the control and the matrix leaves the window's eligible tabs asleep |
| 37 | T-743 | 2026-12-16 | Usage counts and privacy text for sleep and sort | M13 | Product | Small | Medium | done: relay redeployed 2026-12-16, site privacy 1.12 live (PR #22) | Without counts nobody can tell whether the features are used (plan section 7a) | `sleep_used`, `sleep_auto`, `sleep_toggled`, `sort_used`, settings keys, in the client and relay allow lists, PRIVACY.md and the site privacy page in one commit |

### Table R1b: Closed

90 rows. `done` means the acceptance criteria were demonstrably
met; `declined` means decided against, with a record in
[DECISIONS.md](DECISIONS.md); `superseded` means a later decision reversed it, named in the row.

| Rank | Id | Date raised | Task | Phase | Bucket | Effort | Impact | Status | Problem | Recommended solution |
|---|---|---|---|---|---|---|---|---|---|---|
| -- | B-202 | 2026-09-24 | Tab age and staleness report | M5 | Hygiene | -- | -- | done | Users keep hundreds of tabs because they cannot see which ones died months ago, and `lastAccessed` was collected, serialized and in the schema but read by nothing | Promoted from v2 into M5 under sequencing rule 5, keeping its id. `src/core/staleness.ts` bands the scope by last use, the export pane states them before anything is written, and one filter drops tabs outside a chosen window. Off by default. A pinned tab and a tab with no timestamp are never stale. ADR-044 |
| -- | B-601 | 2026-09-24 | New tab page override | Parked | UI | -- | -- | declined | Competitors replace the new tab page to drive engagement | Declined for v1 per ADR-013. Revisit only if users ask, and always as an explicit opt in |
| -- | B-604 | 2026-09-24 | Cloud sync and accounts | Parked | Format | -- | -- | superseded | Users ask for sync because every competitor sells it | Declined by design on 2026-09-24: the file is the sync mechanism. A demand test ran under T-718. **Superseded by ADR-051 on 2026-12-13**: the owner reversed the gate, and optional encrypted sync is built under T-719. The file stays the way to move tabs with no account |
| -- | T-001 | 2026-09-24 | Initialise the repository | M0 | Foundation | -- | -- | done | No version control, so no history, no branch protection and nothing for CI to trigger on | `git init` on `main`, commit the documentation set, `.gitignore` covering local reference material and build output |
| -- | T-002 | 2026-09-24 | Build pipeline | M0 | Foundation | -- | -- | done | TypeScript cannot run in a browser and two engines need two outputs from one source | esbuild with a single config producing `dist/chrome` and `dist/firefox`, plus typecheck and lint scripts |
| -- | T-003 | 2026-09-24 | Manifests for both engines | M0 | Foundation | -- | -- | done | Chromium and Gecko differ in manifest requirements, and a wrong permission set is a store rejection | Two manifests over one source tree. Three required permissions, `tabGroups` optional, `browser_specific_settings` id for Gecko, restrictive CSP |
| -- | T-004 | 2026-09-24 | Adapter boundary and capability probe | M0 | Foundation | -- | -- | done | Engine differences leak into feature code and degenerate into browser sniffing | `src/core/adapter/*` wrapping every `browser.*` call, `capabilities.ts` probing for APIs, an eslint rule failing the build on any `browser.*` outside the adapter |
| -- | T-005 | 2026-09-24 | Popup shell | M0 | UI | -- | -- | done | Users need a one click path, and a popup must never host a file dialog because it closes on focus loss | Popup shows live window and tab counts, one click export, an import button that opens the manager on the import task, and a gear that opens settings |
| -- | T-006 | 2026-09-24 | Continuous integration | M0 | Quality | -- | -- | done | Regressions land silently without a gate | GitHub Actions running typecheck, lint, unit tests and both builds on every push and pull request |
| -- | T-007 | 2026-09-24 | Placeholder icon set | M0 | Foundation | -- | -- | done | A manifest without icons loads with warnings, and final artwork is an M5 concern | Simple 16, 32, 48 and 128 set now, replaced at T-504 |
| -- | T-008 | 2026-09-24 | Theme tokens and base stylesheet | M0 | UI | -- | -- | done | Retrofitting light and dark late means restyling three surfaces twice | CSS custom properties with system, light and dark defined once in `ui/shared` |
| -- | T-101 | 2026-09-24 | Collect browser state | M1 | Export | -- | -- | done | Naive reads lose unloaded tabs, include popup windows that cannot be restored, and miss group membership | One `windows.getAll({populate:true})` read plus `tabGroups.query` per normal window, `pendingUrl` fallback, non normal windows skipped |
| -- | T-102 | 2026-09-24 | Types and schema generation | M1 | Format | -- | -- | done | A hand written schema drifts from the code, and a published schema that drifts is worse than none | `src/types/tabspack.ts` as the single source, `schema/tabspack.v1.schema.json` generated in CI, build fails on a hand edit |
| -- | T-103 | 2026-09-24 | Serialize to the file format | M1 | Format | -- | -- | done | Unstable output makes diffs meaningless and breaks the round trip test | Deterministic key and array order, `data:` favicon stripping by default, `exportedAt` the only non deterministic field |
| -- | T-104 | 2026-09-24 | Filter pipeline | M1 | Export | -- | -- | done | Users export noise: duplicates, internal pages, pinned tabs they do not want, unsorted lists | Dedupe, scheme filter, skip pinned, wildcard exclude and sort, composed in one documented order |
| -- | T-105 | 2026-09-24 | File write and clipboard | M1 | Export | -- | -- | done | A service worker cannot reach the clipboard and cannot create object URLs | `downloads` API for the file, clipboard from the page context on both engines |
| -- | T-106 | 2026-09-24 | One way text and flat JSON export | M1 | Export | -- | -- | done | Users want a paste friendly list and will otherwise assume it round trips | Ship both, label them one way in the UI, titles behind a toggle per ADR-011 |
| -- | T-107 | 2026-09-24 | Fixture corpus | M1 | Quality | -- | -- | done | Nothing can be tested or measured without deterministic sample data | Commit valid, invalid, foreign and synthetic fixtures, including the 3 window 40 tab 3 group case and 1000 and 5000 tab files |
| -- | T-108 | 2026-09-24 | Export scope UI | M1 | UI | -- | -- | done | The four scopes are the main control surface and must not be buried | Scope selector in popup and manager: current window, all windows, current tab, selection |
| -- | T-109 | 2026-09-24 | Badge and export report | M1 | UI | -- | -- | done | A silent export leaves the user unsure anything happened, and unaware of what a filter removed | Badge flash with the count, plus a report panel naming what was filtered and why |
| -- | T-110 | 2026-09-24 | Performance harness | M1 | Quality | -- | -- | done | NFR-002 and NFR-003 are unfalsifiable without a measurement | Scripted run over the synthetic fixtures recording export duration and file size, failing above threshold |
| -- | T-201 | 2026-09-24 | Validation and version gate | M2 | Import | -- | -- | done | A bare failure tells the user nothing, and a future file must never be half parsed | Errors carry a JSON path and a suggested fix. A higher `schemaVersion` is refused by name, never best effort parsed |
| -- | T-202 | 2026-09-24 | Deserialize with unknown field retention | M2 | Format | -- | -- | done | Passing a file through TabsPack must not delete fields a newer version or a third party tool added | Unknown field bag per object, written back on serialize, asserted byte for byte |
| -- | T-203 | 2026-09-24 | Manager page and preview | M2 | UI | -- | -- | done | A popup loses its state when a file picker takes focus, and a 5000 tab file must still render | Dedicated extension page with picker and drag and drop, and a virtualised preview tree of windows, groups and tabs |
| -- | T-204 | 2026-09-24 | Restore engine | M2 | Restore | -- | -- | done | Wrong ordering closes the new window, misplaces pinned tabs and loses groups, and a bulk restore freezes the browser | The nine step order in ARCHITECTURE section 6, throttled batches, discard beyond threshold, grouping as a second pass |
| -- | T-205 | 2026-09-24 | Unopenable URL handling | M2 | Restore | -- | -- | done | Extensions cannot open `chrome://`, `about:`, `javascript:` or `data:` URLs, and dropping them silently destroys part of the user's session | Keep them in the file, list them on a placeholder page as inert text, count them in the report |
| -- | T-206 | 2026-09-24 | Duplicate detection | M2 | Restore | -- | -- | done | Restoring a pack over a live session silently doubles tabs | Normalised URL comparison against open tabs, offering skip or open anyway |
| -- | T-207 | 2026-09-24 | Import report | M2 | Restore | -- | -- | done | Silence about a skipped tab is indistinguishable from data loss | A returned report object counting restored, skipped, duplicate, unopenable and ungrouped tabs |
| -- | T-208 | 2026-09-24 | Migration scaffold | M2 | Format | -- | -- | done | The first format change will arrive with nowhere to put a migration | A version keyed registry of pure migration functions, with before and after fixtures |
| -- | T-209 | 2026-09-24 | Round trip harness | M2 | Quality | -- | -- | done | The product's central claim stays untested until export, import and re export are compared mechanically | Scripted field by field comparison ignoring `exportedAt`, `source` and `counts`, run on all three browsers |
| -- | T-301 | 2026-09-24 | Selection and search in the preview | M3 | UI | -- | -- | done | Users usually want part of a pack, not all of it | Per window and per tab checkboxes, select all, and search across title and URL |
| -- | T-302 | 2026-09-24 | Shape based format detection | M3 | Import | -- | -- | done | File extensions lie, users rename files, and competitors all use `.json` | `detect.ts` dispatching on document shape only, never on filename |
| -- | T-303 | 2026-09-24 | Tab Session Manager adapter | M3 | Import | -- | -- | done | The largest open source competitor's users have no way out of its private dump format | Read its id keyed `windows` plus `windowsInfo` and `tabGroups` into a TabsPack file at high fidelity |
| -- | T-304 | 2026-09-24 | Session Buddy adapters, JSON and CSV | M3 | Import | -- | -- | done | The largest installed competitor is closed source and its users are locked in | Two adapters, high fidelity from JSON, URLs and titles only from CSV, both declaring their fidelity |
| -- | T-305 | 2026-09-24 | OneTab adapter | M3 | Import | -- | -- | done | A very large installed base whose export is a plain text list with group boundaries | Parse the vertical bar format, treat blank line separated blocks as windows |
| -- | T-306 | 2026-09-24 | URL list and Markdown adapters | M3 | Import | -- | -- | done | The most common hand made inputs, from notes, chats and AI output | One URL per line with comment support, and `[title](url)` lines with headings as window boundaries |
| -- | T-307 | 2026-09-24 | Netscape bookmark adapter | M3 | Import | -- | -- | done | Every browser exports bookmarks in this format, so it is the universal fallback input | Parse the DOCTYPE, folders become windows, links become tabs |
| -- | T-308 | 2026-09-24 | Flat JSON adapter | M3 | Import | -- | -- | done | Scripts and other tools emit an array of URLs or objects | Accept an array of strings or of objects carrying a url field |
| -- | T-309 | 2026-09-24 | Filter UI and exclude list | M3 | UI | -- | -- | done | The filter pipeline from T-104 is useless if it is not reachable | Filter controls in the manager plus a wildcard exclude list in options |
| -- | T-310 | 2026-09-24 | Fidelity disclosure | M3 | Import | -- | -- | done | A low fidelity source silently yields a low fidelity pack, and the user blames TabsPack | The preview states what the source format carried and what it could not |
| -- | T-401 | 2026-09-24 | Snapshot storage layer | M4 | Snapshots | -- | -- | done | Files are the wrong unit for a daily habit, and a single storage key would block the list on a large snapshot | Metadata index plus one `snapshot:<uuid>` key per snapshot in `storage.local` |
| -- | T-402 | 2026-09-24 | Snapshot management UI | M4 | Snapshots | -- | -- | done | A saved snapshot nobody can find, rename or delete is a leak, not a feature | List, rename, tag, delete and restore from the manager page |
| -- | T-403 | 2026-09-24 | Snapshot import and export without restore | M4 | Snapshots | -- | -- | done | Users need to move a pack between machines without opening 200 tabs to do it | Export any snapshot to a file, and import a file as a snapshot |
| -- | T-404 | 2026-09-24 | Keyboard commands | M4 | UI | -- | -- | done | The fastest users never open a popup | Commands for export all windows, export current window and save snapshot, with defaults that avoid common conflicts |
| -- | T-405 | 2026-09-24 | Quota guard and retention | M4 | Snapshots | -- | -- | done | `storage.local` fills silently and then writes start failing | Warn at 80 percent of the soft cap, never auto delete, per ADR-012 |
| -- | T-501 | 2026-09-24 | Options page | M5 | UI | -- | -- | done | Defaults, filters and restore policy need a home outside the task flow | Options page covering FR-401 to FR-405 |
| -- | T-502 | 2026-09-24 | Theme and visual polish | M5 | UI | -- | -- | done | Three surfaces built at different times look like three products | Single pass over popup, manager and options against the T-008 tokens |
| -- | T-503 | 2026-09-24 | i18n scaffold | M5 | UI | -- | -- | done | Retrofitting `__MSG_*` after launch touches every string in the product | Scaffold with English complete, locale files open to contribution afterwards. Covers every string the interface renders; the core's issue messages are the English fallback layer, per ADR-022 |
| -- | T-504 | 2026-09-24 | Final icons and store assets | M5 | Release | -- | -- | done | Three stores each demand specific icon sizes, screenshots and promo tiles | One asset set generated to the strictest of the three requirements |
| -- | T-505 | 2026-09-24 | Store listings and permission justifications | M5 | Release | -- | -- | done | Chrome requires a per permission justification and a privacy policy, and an improvised answer invites rejection | Listings written from PLAN Table P8 and `PRIVACY.md`, identical across stores |
| -- | T-506 | 2026-09-24 | Accessibility pass | M5 | Quality | -- | -- | done | A preview tree of thousands of rows is unusable by keyboard or screen reader unless designed for it | Keyboard navigation, visible focus, contrast check, ARIA on the tree and the reports |
| -- | T-508 | 2026-09-24 | Performance verification | M5 | Quality | -- | -- | done | NFR-001 to NFR-005 must hold on the shipped build, not on a dev build | Measured run of all five against the shipped artifact |
| -- | T-510 | 2026-09-24 | Issue and pull request templates | M5 | Release | -- | -- | done | An import bug reported without its file is usually unfixable | Bug template demanding browser, version, expected, actual and a sanitised file. Security issues routed to `SECURITY.md` |
| -- | T-511 | 2026-09-26 | One page, not two | M7 | UI | -- | -- | done | A settings page of its own held a second widget for fifteen settings that already existed on Export and Import and wrote the same stored values. A user asked why there were two pages | One document, a rail of five: Export, Import, Snapshots, then Settings and About. Each setting lives once, with the task that uses it. ADR-028 |
| -- | T-601 | 2026-09-25 | `src/core/unsuspend.ts` | M6 | Core | -- | -- | done | A suspended tab reads as an extension page, so it is unopenable, dedupes against nothing and sorts under the suspender | Four rules read from the suspenders' own source, then a generic rule by shape. ADR-023 |
| -- | T-602 | 2026-09-25 | Two call sites | M6 | Core | -- | -- | done | A new export and a file already on disk are both wrong in the same way | Recovery before the filters on export, and at the import boundary for every format |
| -- | T-603 | 2026-09-25 | Counting and copy | M6 | UI | -- | -- | done | A rewritten address must never be silent | The export report and the file line both name the count |
| -- | T-604 | 2026-09-25 | The setting | M6 | UI | -- | -- | done | A rule that judges a shape needs an off switch | `recoverSuspended`, on by default, in Settings |
| -- | T-605 | 2026-09-25 | Preview | M6 | UI | -- | -- | done | The preview has to show what will open | The tree shows the recovered address, proven in the browser run |
| -- | T-606 | 2026-09-25 | Tests | M6 | Test | -- | -- | done | A rewrite of a user's session cannot be trusted to a reading of the code | 30 cases: every family, both legacy forms, the raw `uri=`, double wrapping, and twelve negatives |
| -- | T-607 | 2026-09-25 | Fixture | M6 | Test | -- | -- | done | The conformance corpus had no suspended pack | `test/fixtures/valid/suspended.tabspack.json`, five tabs, three of them recovered |
| -- | T-608 | 2026-09-25 | Browser proof | M6 | Test | -- | -- | done | Recovery has to survive the real thing | The smoke pack carries a suspended tab, and the restored window holds the page it stood for |
| -- | T-609 | 2026-09-25 | Unloaded restores | M6 | Core, UI | -- | -- | done | 50 to 200 pages loading at once is the moment the browser stops answering | `unloadRestored` on by default, flushed per batch with one batch of lag. ADR-024 |
| -- | T-610 | 2026-09-25 | The cross browser matrix, automated | M6 | Test | -- | -- | done | Table X2 was a list of things nobody had done, and the one row about unloading hid two defects | `scripts/matrix.mjs` and `scripts/matrix-firefox.mjs` drive real Chrome, Edge and Firefox. 26 rows on the Chromium family, 25 on Firefox |
| -- | T-611 | 2026-09-25 | What the matrix found | M6 | Core | -- | -- | done | A tab unloaded before its address commits loses it, and Chromium changes the id when it unloads | Wait for the address, follow the new id, recount the report from the browser. ADR-025 |
| -- | T-612 | 2026-09-25 | What the matrix still missed | M6 | Core, Test | -- | -- | done | `pendingUrl` was accepted as proof that a navigation had committed, which it disproves. On a real 50 tab session 47 of 48 tabs came back blank; every matrix row pointed at a refused local port, where the difference cannot show | Only a committed `url` counts, and a tab that has not committed is left loaded rather than unloaded. A slow server row in the matrix, and `commitReads` in the fake browser. ADR-026 |
| -- | T-613 | 2026-09-25 | The same defect on the other engine | M6 | Core, Test | -- | -- | done | Firefox refuses to create a pinned tab unloaded, and the capability probe read that one refusal as a verdict about the browser, so one pinned tab downgraded every tab after it. Those tabs then reported `about:blank` while navigating, which the new guard counted as a committed address | A pinned tab never asks to be created unloaded, and `about:blank` counts only for a tab that asked for it. Two matrix rows at 40 and 200 tabs, and a `gecko` mode in the fake browser. ADR-027 |
| -- | T-701 | 2026-09-26 | A success looks like a warning | M7 | UI | -- | -- | done | Any filter removing anything made the export report amber with a warning triangle, and dedupe is on by default, so a normal successful export looked like a problem | A written file is a success. Filters are detail. ADR-029 |
| -- | T-702 | 2026-09-26 | Group names lost on export | M7 | Core, UI | -- | -- | done | Without the optional permission the `browser.tabGroups` namespace does not exist, so the collector writes bare membership and the file loses every group name. The offer to grant it only ever existed on the import side | The callout on the export pane too, before the file is written, and a count of unnamed groups in the report. ADR-030 |
| -- | T-703 | 2026-09-26 | The permission notice was invisible | M7 | UI | -- | -- | done | An inline row at the bottom of a card below fifty rows of tree | A callout at the top of the pane: coloured bar, glyph, sentence, action. ADR-031 |
| -- | T-704 | 2026-09-26 | Export defaults, and a switch that lied | M7 | Core | -- | -- | done | Titles off made the text export unreadable. Favicons on cost 7 to 9 percent for something nothing reads. And clearing the favicon box removed only embedded icons, not the remote ones its label named | Titles on, favicons off, and off now means none. ADR-032 |
| -- | T-705 | 2026-09-26 | The drop target never got out of the way | M7 | UI | -- | -- | done | A poster sized dropzone above the thing the user came to look at | The intake folds to its summary line once a pack is loaded. ADR-031 |
| -- | T-706 | 2026-09-26 | An import that showed no list | M7 | UI | -- | -- | done, cause not confirmed | Reported once, not reproduced in 15 consecutive attempts on three real packs | Two causes removed: the preview is revealed before the tree measures itself, and a throw in the read reaches the screen instead of becoming an unhandled rejection. ADR-031 |
| -- | T-707 | 2026-09-26 | The toolbar said almost nothing | M7 | UI | -- | -- | done | A bare count in one colour, only for an export from the popup. An import set nothing, so a restore could finish behind three windows with no sign | A badge tone and a tooltip sentence, from every surface, through one module. ADR-033 |
| -- | T-708 | 2026-09-26 | "Unloaded" is the browser's word | M7 | UI | -- | -- | done | Users say suspended or asleep, not unloaded | "Asleep". Not "suspended", which already means a third party suspender's wrapper two panes away. ADR-033 |
| -- | T-709 | 2026-09-26 | Firefox refuses an unsigned build | M7 | Release | -- | -- | done | `about:addons` says "appears to be corrupt", which is about signing and does not say so | `npm run pack` builds every archive including the `.xpi` and the source zip, and the two routes that work are documented. ADR-034 |
| -- | T-710 | 2026-09-26 | Support and feedback | M7 | UI, Release | -- | -- | done | No way to reach us from inside the product | A Support pane. Composed in core, shown in full, handed to the user's mail client: no request, no key. ADR-035 |
| -- | T-711 | 2026-09-26 | A rating ask | M7 | UI | -- | -- | done | Nothing asks, and the obvious version of asking is the thing that makes people uninstall | Earned by use, three times in a lifetime, three answers, two of which end it. ADR-036 |
| -- | T-713 | 2026-09-26 | A mark that is not generic | M7 | Design | -- | -- | done | Three bars and a download arrow is the most generic possible extension icon | Chosen 2026-09-26: the maintainer's own illustration, a fan of tabs behind a window with a restore arrow. Two vector redraws were tried and both came out worse, so the raster is the master and `scripts/gen-assets.mjs` renders it down with a sharpening pass. ADR-041 |
| -- | T-714 | 2026-09-26 | Who made it | M7 | UI | -- | -- | done | Nothing on any surface says who is behind it | One quiet line at the foot of About, under the privacy paragraph. ADR-037 |
| -- | T-715 | 2026-09-26 | Send without a mail client | M7 | UI, Release | -- | -- | done | The Support pane's only route assumed a configured mail client, and a large share of people have none: pressing Send opened nothing | The relay in `server/support-worker/` holds the key; the extension asks for its host at the moment Send is pressed and falls back to the mail client on every failure. ADR-039 |
| -- | T-716 | 2026-09-26 | A public site | M7 | Release, Design | -- | -- | done | Nowhere to link a store listing to, and the privacy policy and terms had no stable public address | Ten pages on GitHub Pages, rendered from one layout by `scripts/gen-site.mjs` and committed, with two checkers and no third party requests. ADR-040 |
| -- | T-717 | 2026-09-26 | The format's canonical URL points nowhere | M5 | Format | -- | -- | done | `schema/tabspack.v1.schema.json` declared `$id: https://tabspack.dev/...` and tabspack.dev was never registered. A second implementer following the canonical address of the format found nothing, and anybody could have bought it | The `$id` is now `https://palworks.github.io/tabspack/schema/tabspack.v1.schema.json`, the site publishes the schema at exactly that path, and `ruleSchemaId` fails the build on any of three drifts. The Gecko id moved to `tabspack@palworks.ai` in the same change. ADR-043 |
| -- | T-718 | 2026-11-30 | Cross-device demand test | M10 | Demand | Medium | High | done, retired | Nobody had asked for cross-device tabs, and building them means accounts, a backend and encryption | Shipped in 1.2.0 as a Devices pane that asked by the support route and counted links to a founding plan with a Pay now button that charged nothing. Table R15. **Retired by ADR-051 on 2026-12-13**, when the owner decided to build sync (T-719) without waiting on the test: the extension's founding link and devices-interest message are removed, the relay's `/v1/go/` route stays with nothing linking to it, and the founding page says sync is here and free during launch. ADR-050 |
| -- | B-101 | 2026-09-24 | Scheduled automatic snapshots | M9 | Durability | Medium | High | done | A user who forgets to save loses the session, which is the failure the product exists to prevent | Interval based snapshot with a rolling limit, off by default, using alarms rather than a timer in a terminated worker. **Built 2026-09-28 in M9**, Table R14: off by default, hourly, four hourly or daily, an unchanged session writes nothing, and the newest N automatic snapshots are kept while older automatic ones are removed, ADR-047. Manual snapshots are never removed |
| -- | B-102 | 2026-09-24 | Crash and last session recovery | M9 | Durability | Large | High | done | The moment of greatest need is right after a crash, when nothing was exported | Opt in use of the `sessions` API plus the most recent automatic snapshot, surfaced on the manager page. **Built 2026-09-28 in M9**, Table R14 and ADR-048: a rolling recovery copy, set aside on each browser start and compared with what came back once the browser's own restore settles. A real loss is offered on the toolbar, in the popup and on the manager, and opens the preview. Proved in the matrix against a killed and relaunched browser, both ways |
| -- | B-103 | 2026-09-24 | Snapshot diff and pruning | M9 | Durability | Medium | Low | done | Fifty near identical automatic snapshots are noise, not safety | Show what changed between consecutive snapshots and prune the unchanged ones. **Built 2026-09-28 in M9**, Table R14: compare any snapshot with the one before, open the added or removed tabs in the preview, and tidy runs of unchanged snapshots after a confirmation that names them |
| -- | B-104 | 2026-09-28 | Recent sessions | M9 | Durability | Small | High | done | A user who wants yesterday's tabs back has one previous session, or a snapshot they remembered to take | Keep the last five browser sessions automatically, as an older tab suspender's session page does. **Built 2026-09-28 in M9**, Table R14 and ADR-049: each browser start adds the session that ended, a session with no change is not a new entry, and each can be previewed, exported, deleted or kept as a snapshot. With it, the recovery copy is on from install with no prompt, D2 as revised by the maintainer |
| -- | B-201 | 2026-09-24 | Cross snapshot duplicate detection | M9 | Hygiene | Medium | Low | done | The same fifty tabs live in twelve snapshots and the user cannot tell | Report URLs common to multiple snapshots and offer consolidation. **Built 2026-09-28 in M9**, Table R14: addresses in three or more snapshots, and combine selected snapshots into one with every address once. The originals are deleted only by a separate, confirmed action |
| -- | B-502 | 2026-09-24 | Published parser package | M9 | Ecosystem | Small | Low | done | Third parties will reimplement the parser badly, or not at all | Publish the reference reader and writer as a package with the JSON Schema. **Built 2026-09-28 in M9**, Table R14: `packages/tabspack`, compiled from the extension's own reader and writer, proved by `npm run package:test` from an installed tarball. **Published 2026-09-28** as [`tabspack` 1.0.0](https://www.npmjs.com/package/tabspack) by the company account `palworks`, with two factor approved in the browser. Checked after publishing: `npm install tabspack` in an empty project reads, writes and validates |


## 2. Release themes

### Table R2: Release themes

| Release | Theme | Contents | Contains |
|---|---|---|---|
| v1 | Migration | Export, import, preview, restore, snapshots, three stores, published specification | M0 to M5 |
| v1.1 | Durability | Scheduled snapshots, crash recovery, snapshot pruning | B-101 to B-103 |
| v2 | Hygiene | Cross snapshot duplicates, staleness reporting | B-201, B-202 |
| v3 | Workspaces | Named project sets and switching | B-301 |
| v4 | Sharing | A pack as a readable page | B-401 |
| v5 | Ecosystem | CLI, parser package, adoption of the format | B-501 to B-503 |
| v1.2 | Demand test | Whether cross-device tabs are worth building. Retired by ADR-051 | T-718 |
| v1.3 | Sync | Optional end to end encrypted sync of open tabs across browsers and devices, free during launch | T-719, T-720 |
| v1.4 | Sync, continued | Send a tab to another device, and billing for sync | B-605, B-606 |

## 3. Phase detail

Phases are in order. **Table numbers are stable identifiers, not an order**: they
are cited from DECISIONS.md, TESTING.md and the changelog, so a table keeps its
number for life and a new one takes the next free number rather than pushing
everyone else along.

### Table R3: M0 Foundation

| Id | Requirements | Constraints | Acceptance criteria | Status |
|---|---|---|---|---|
| T-001 | None | Default branch `main`. MIT `LICENSE` present. Local reference material ignored | One commit, clean working tree, `git status` shows no untracked documentation | done |
| T-002 | None | No framework. No runtime dependency other than the vendored polyfill | `npm run build` produces both directories. `npm run typecheck` passes with `strict: true` | done |
| T-003 | FR-404 | Permissions exactly `tabs`, `storage`, `downloads`. `tabGroups` optional. No host permissions. CSP `script-src 'self'; object-src 'none'` | Both builds load unpacked with a clean console and no permission warning beyond the three | done |
| T-004 | None | Capability probes only. Any browser name or user agent check fails review | Lint fails on `browser.` or `chrome.` outside `src/core/adapter/`. The probe reports a capability table on both engines | done |
| T-005 | FR-001, FR-003 | No file dialog and no long running work in the popup | Opens within 150 ms with 200 tabs open, counts correct, NFR-001 measured | done |
| T-006 | None | No secrets. No publish step | A red test blocks a pull request | done |
| T-007 | None | Placeholder quality is fine, licence clean | Both builds load with icons present at all four sizes | done |
| T-008 | FR-405 | Tokens defined once. No CSS framework | Popup renders correctly in system, light and dark | done |

**M0 exit test.** Loads unpacked in Chrome, Edge and Firefox with a clean console. `npm run build` produces both targets. CI green on a pull request.

### Table R4: M1 Export

| Id | Requirements | Constraints | Acceptance criteria | Status |
|---|---|---|---|---|
| T-101 | FR-001 to FR-003, FR-010 | Single populate read. `pendingUrl` fallback mandatory. Skip non `normal` windows. Incognito excluded unless opted in | Unit test over a mocked adapter reproduces order, pinned, active, group membership and unloaded tabs | done |
| T-102 | FR-006 | Generator runs in CI. A hand edit of the generated schema fails the build | Generated schema accepts every `fixtures/valid` file and rejects every `fixtures/invalid` file | done |
| T-103 | FR-006, FR-008, FR-009 | Stable ordering. No `Date.now()` outside `exportedAt` | The same fixture exported twice differs only in `exportedAt` | done |
| T-104 | FR-402 | Documented composition order. Sorting must not break pinned ordering on restore | A unit test per filter plus one composition test | done |
| T-105 | FR-007, FR-008 | Offscreen document closes itself after the write | Correct filename on both engines, clipboard content identical to the file | done |
| T-106 | FR-004, FR-005 | Both formats labelled one way in the UI | Output matches fixtures, titles toggle works, UI states no round trip | done |
| T-107 | None | Deterministic, no personal URLs | NFR-002 and NFR-003 measured against the 1000 tab fixture | done |
| T-108 | FR-001 to FR-003 | Scope is explicit, never inferred silently | Each scope exports exactly the expected tab set | done |
| T-109 | None | Badge clears itself. Report is data, not a log line | Filtered counts shown and correct after each export | done |
| T-110 | NFR-002, NFR-003 | Runs in CI where possible, otherwise scripted locally | Threshold breach fails the run | done |

**M1 exit test.** A 3 window, 40 tab, 3 group, 2 pinned fixture exports byte stably twice in a row. The generated schema validates every valid fixture. The format is frozen at this point, and any later change follows PLAYBOOK section 4.

### Table R5: M2 Import and restore

| Id | Requirements | Constraints | Acceptance criteria | Status |
|---|---|---|---|---|
| T-201 | FR-104, FR-109 | Every error carries a JSON path and a suggested fix. No bare booleans | Each invalid fixture yields a distinct actionable message. A higher version is refused by name | done |
| T-202 | FR-108 | Per ADR-004, ignore for behaviour and preserve on rewrite | A file with an unrecognised field at every level survives import and re export byte identically | done |
| T-203 | FR-105, FR-107 | Renders a 5000 tab file without freezing, per NFR-005 | Preview counts match the file and selection drives the restore payload | done |
| T-204 | FR-201 to FR-203, FR-206 to FR-208, FR-210 | The nine step order. Placeholder tab removed only after the first real tab exists | The round trip test passes on Chrome, Edge and Firefox. NFR-004 measured | done |
| T-205 | FR-204 | Never drop silently. Dangerous schemes listed as inert text, not links | A fixture with `chrome://settings`, `about:config`, `javascript:`, `view-source:` and a `file://` URL produces a placeholder page listing all five and a report count | done |
| T-206 | FR-205 | Normalisation rules documented in code | A fixture overlapping the open set by 5 tabs reports exactly 5 duplicates | done |
| T-207 | FR-209 | A returned object, not a console line | Report asserted inside the round trip test | done |
| T-208 | FR-109 | Migrations are pure and one directional | A migration fixture pair passes, and a v1 reader refuses a v2 file by name | done |
| T-209 | All FR-2xx | Comparison ignores `exportedAt`, `source` and `counts` | Documented exceptions only: the unopenable tab, and renumbered group ids with matching membership and metadata | done |

**M2 exit test.** On a clean profile, export then import reproduces window count, tab order, pinned tabs, active tab and groups, verified by comparing a fresh export against the original file field by field.

### Table R6: M3 Selection and foreign formats

| Id | Requirements | Acceptance criteria | Status |
|---|---|---|---|
| T-301 | FR-002 | Selecting 7 of 40 tabs restores exactly 7 | done |
| T-302 | FR-106 | A renamed file of each supported type is still detected. An unrecognised file fails with a message naming what was tried | done |
| T-303 | FR-106 | A real Tab Session Manager export imports with windows, order, pinned and groups intact | done |
| T-304 | FR-106 | A real Session Buddy JSON export imports with windows and order intact. Its CSV imports URLs and titles, declared as low fidelity | done |
| T-305 | FR-106 | A real OneTab export imports with group boundaries as windows | done |
| T-306 | FR-102, FR-103 | A URL list and a Markdown list import with no loss of URL or title | done |
| T-307 | FR-106 | A browser bookmark export imports with folders as windows | done |
| T-308 | FR-103 | Both array shapes import | done |
| T-309 | FR-402 | Every filter reachable from the UI and persisted | done |
| T-310 | FR-106 | The preview names the fidelity for every adapter, and a malformed variant of each fixture fails actionably | done |

**M3 exit test.** Every adapter fixture imports without loss of URL or title, states its fidelity, and its malformed variant fails with an actionable message.

### Table R7: M4 Snapshots

| Id | Requirements | Acceptance criteria | Status |
|---|---|---|---|
| T-401 | FR-301 | 50 snapshots totalling 5 MB store and list without a quota error, surviving an extension reload and a browser restart | done |
| T-402 | FR-302 | Rename, tag and delete persist. Deleting removes the body key, not only the index entry | done |
| T-403 | FR-303 | A snapshot exports to a file and a file imports as a snapshot without opening a tab | done |
| T-404 | FR-304 | Commands work on all three browsers and are listed in the browser shortcut settings | done |
| T-405 | FR-301 | A warning appears at 80 percent of the soft cap. Nothing is ever auto deleted | done |

**M4 exit test.** 50 snapshots totalling 5 MB stored, listed and restored without a quota error, surviving an extension reload and a browser restart.

### Table R8: M5 Ship

| Id | Requirements | Acceptance criteria | Status |
|---|---|---|---|
| T-501 | FR-401, FR-403, FR-404 | Every setting persists and takes effect without a reload | done |
| T-502 | FR-405 | Three surfaces consistent in system, light and dark | done |
| T-503 | FR-406 | No hard coded user facing string outside `_locales/en` | done |
| T-504 | None | Assets accepted by all three stores at first upload | done |
| T-505 | None | Justifications match PLAN Table P8 exactly, and the privacy policy is linked in all three listings | done |
| T-506 | None | The preview tree is fully keyboard operable, focus is visible, contrast passes, the tree and reports carry ARIA roles | done |
| T-507 | None | TESTING Table X2 green on real Chrome 154, Edge 153 and Firefox 156, by `npm run matrix` and `npm run matrix:firefox`, which drive the installed browsers rather than a downloaded one. Four rows remain for a person: the permission prompt, a real suspender, a Firefox keyboard command, and how it all looks | done |
| T-508 | NFR-001 to NFR-005 | All five hold on the shipped artifact | done |
| T-509 | None | Accepted by Chrome Web Store, Edge Add-ons and AMO, and the three listing URLs written into `LISTINGS` in `src/core/rating.ts` and the lint allowlist, which is what turns the rating ask on. Blocked on three developer accounts, which is not something an agent can hold | next |
| T-510 | None | A bug report cannot be filed without browser, version and reproduction detail | done |

**M5 exit test.** Review packages accepted by all three stores, and the cross browser matrix fully green.

### Table R11: M6 Recovery, after the first real session went through the product

Added 2026-09-25, from a real export: 34 tabs, of which 30 were parked by a tab
suspender and one was an `edge://` page, leaving 3 that would open anywhere.

| Id | What | Bucket | Problem | Solution | Status |
|---|---|---|---|---|---|
| T-601 | `src/core/unsuspend.ts` | Core | A suspended tab reads as an extension page, so it is unopenable, dedupes against nothing and sorts under the suspender | Four rules read from the suspenders' own source, then a generic rule by shape. ADR-023 | done |
| T-602 | Two call sites | Core | A new export and a file already on disk are both wrong in the same way | Recovery before the filters on export, and at the import boundary for every format | done |
| T-603 | Counting and copy | UI | A rewritten address must never be silent | The export report and the file line both name the count | done |
| T-604 | The setting | UI | A rule that judges a shape needs an off switch | `recoverSuspended`, on by default, in Settings | done |
| T-605 | Preview | UI | The preview has to show what will open | The tree shows the recovered address, proven in the browser run | done |
| T-606 | Tests | Test | A rewrite of a user's session cannot be trusted to a reading of the code | 30 cases: every family, both legacy forms, the raw `uri=`, double wrapping, and twelve negatives | done |
| T-607 | Fixture | Test | The conformance corpus had no suspended pack | `test/fixtures/valid/suspended.tabspack.json`, five tabs, three of them recovered | done |
| T-608 | Browser proof | Test | Recovery has to survive the real thing | The smoke pack carries a suspended tab, and the restored window holds the page it stood for | done |
| T-609 | Unloaded restores | Core, UI | 50 to 200 pages loading at once is the moment the browser stops answering | `unloadRestored` on by default, flushed per batch with one batch of lag. ADR-024 | done |

| T-610 | The cross browser matrix, automated | Test | Table X2 was a list of things nobody had done, and the one row about unloading hid two defects | `scripts/matrix.mjs` and `scripts/matrix-firefox.mjs` drive real Chrome, Edge and Firefox. 26 rows on the Chromium family, 25 on Firefox | done |
| T-611 | What the matrix found | Core | A tab unloaded before its address commits loses it, and Chromium changes the id when it unloads | Wait for the address, follow the new id, recount the report from the browser. ADR-025 | done |
| T-612 | What the matrix still missed | Core, Test | `pendingUrl` was accepted as proof that a navigation had committed, which it disproves. On a real 50 tab session 47 of 48 tabs came back blank; every matrix row pointed at a refused local port, where the difference cannot show | Only a committed `url` counts, and a tab that has not committed is left loaded rather than unloaded. A slow server row in the matrix, and `commitReads` in the fake browser. ADR-026 | done |
| T-511 | One page, not two | UI | A settings page of its own held a second widget for fifteen settings that already existed on Export and Import and wrote the same stored values. A user asked why there were two pages | One document, a rail of five: Export, Import, Snapshots, then Settings and About. Each setting lives once, with the task that uses it. ADR-028 | done |
| T-613 | The same defect on the other engine | Core, Test | Firefox refuses to create a pinned tab unloaded, and the capability probe read that one refusal as a verdict about the browser, so one pinned tab downgraded every tab after it. Those tabs then reported `about:blank` while navigating, which the new guard counted as a committed address | A pinned tab never asks to be created unloaded, and `about:blank` counts only for a tab that asked for it. Two matrix rows at 40 and 200 tabs, and a `gecko` mode in the fake browser. ADR-027 | done |

**M6 exit test.** The user's own export imports with 30 addresses recovered and
33 of its 34 tabs openable, the last being an `edge://` page no extension may
open. Met on 2026-09-25.

**M6 second exit test**, added the same day after T-612. A real 50 tab session
restores with every address intact: 48 opened, 0 blank, the 2 left being
extension pages no browser will let any extension open. Measured in Chrome 154
and Edge 153, not in a fake browser and not against a local port. Any pack whose
pages are real is the test; a pack whose pages resolve instantly is not.

### Table R13: M8 Reachable and public

Added 2026-09-26. Two things the product needed before it could be submitted to
a store: a support channel that works for people with no mail client, and a
public address for the listing, the privacy policy and the terms.

| Id | Requirements | Constraints | Acceptance criteria | Status |
|---|---|---|---|---|
| T-715 | Send a support message from inside the extension | No key may ship in the package. No host permission at install. Every failure must fall back, never dead end | The relay is deployed, the extension reaches it from a real browser, the message arrives with a body identical to what was on screen, and declining the permission still gets the message out | done |
| T-716 | A public site with the legal pages at stable addresses | No third party requests, on a site whose product claims it makes none. Every link relative, so the site can move | Ten pages live on GitHub Pages, every link and image resolving, structured data parsing, no horizontal overflow at 320 px, and zero requests to any other origin measured on the deployed site | done |

**M8 exit test.** A support message written in the shipped extension arrives in
the inbox, and the same message goes to the mail client when the permission is
declined. Every page of the site returns 200 and loads nothing from anywhere
else. Both verified against production on 2026-09-26.

### Table R14: M9 Durability and the format package

Promoted 2026-09-28 under sequencing rule 5, each keeping its id (ADR-042).
The decisions behind this phase are in
[proposals/next-six.md](proposals/next-six.md) Table P3b. It ships as one
release, 1.1.0.

| Id | Requirements | Constraints | Acceptance criteria | Status |
|---|---|---|---|---|
| B-502 | None | Built from the extension's own source files, no copy. Zero runtime dependencies. Nothing in it reaches `core/adapter/`, the interface or the worker | `npm install tabspack` in an empty project exposes `read`, `write`, `validate`, the types and `tabspack/schema.json`, in Node 18 or later. Every fixture behaves through the installed tarball as through the extension. The major version is `schemaVersion`. Proved by `npm run package:test` in CI. Published 2026-09-28 | done |
| B-101 | None | Off by default. `alarms` is the only new required permission. The worker holds no state in memory. Manual snapshots are never deleted by TabsPack | An interval setting of off, hourly, every four hours or daily. When due, a snapshot named for its time and tagged `auto` is written, unless the tabs are unchanged since the last automatic snapshot, when nothing is written. The newest N automatic snapshots are kept, N set by the user, default 10, and older automatic ones are removed, ADR-047. A worker terminated between alarms loses nothing | done |
| B-102 | None | On from install with no prompt, D2 as revised 2026-09-28, ADR-049. Was: off at install, offered after the first export. `sessions` stays optional and is asked for only when the user opens the recently closed list. Never restores on its own: DOMAIN business rule 4 | With the recovery copy on, one rolling record of the current session, at most a minute old, in a single storage key. On browser start, after the browser's own restore goes quiet, a meaningful loss (a whole window, or at least ten tabs and a fifth of the session) is offered on the toolbar, in the popup and on the manager, as a count and a time. Preview and restore opens the missing tabs, in their windows and groups, in the import preview. A clean restart the browser restored itself offers nothing. Proved in the real browser matrix with a killed and relaunched profile | done |
| B-103 | None | Pure comparison in `src/core/compare.ts`. Deleting is a confirmed action that names what it deletes | Any snapshot compares with the one before it: tabs added, removed, moved to another window and regrouped, each list openable in the import preview. Tidy finds runs of snapshots with no difference, keeps the newest of each run, names the rest, and deletes them only on confirmation | done |
| B-201 | None | Combining never deletes the originals on its own | An overlap view lists the addresses found in three or more snapshots, with how many and which. Combine saves the selected snapshots as one new snapshot with every address once: the newest one's windows, plus one window of addresses found only in older ones | done |
| B-104 | None | No new permission or alarm. Shares the recovery copy's checkbox. Never restores on its own: DOMAIN business rule 4 | Each browser start adds the ended session to a list of five, newest first, unless its tabs are the same as the entry before. Preview opens the import preview, Keep as snapshot makes an ordinary snapshot and removes it from the list, Export writes a TabsPack file, Delete asks twice | done |

### Table R15: M10 Demand test

Written 2026-11-30 from the T-718 specification and its engineering review. It
ships as 1.2.0. ADR-050. Retired 2026-12-13 by ADR-051: these criteria describe
1.2.0 and are kept as history; T-719 removes the extension's half of it.

| # | Acceptance criterion | Proved by |
|---|---|---|
| 1 | The popup's "Tabs on all your devices?" line opens `manager.html#devices` with the Devices pane selected, in Chromium and Firefox | `npm run smoke`; MANUAL-CHECKS Table M1 row 5 for Firefox |
| 2 | Send is disabled under ten characters; the first Send asks only for the relay host; declining falls back to the mail app with the founding link shown; granting sends | `npm run smoke`; MANUAL-CHECKS row 5 |
| 3 | The relay receives a body byte-identical to the preview, with the subject `TabsPack 1.2.0: Tabs on all my devices` | `test/unit/support.test.ts`, smoke preview check |
| 4 | `kindForSubject` returns `sync-interest` for the composed devices subject and `support` for anything else | `test/unit/worker.test.ts` |
| 5 | `GET /v1/go/pay?src=site` with `Sec-Fetch-User: ?1` returns 302 to `founding-thanks/` and writes one key `tabspack-demand/pay-click-site/...` | `test/unit/worker.test.ts` |
| 6 | Without the header the same 302, counted as `pay-click-site-u`; an unknown source is `other`; an unknown event is 404 with no key | `test/unit/worker.test.ts` |
| 7 | A KV failure or a burst limit still redirects; clicks never use up a support send's burst allowance | `test/unit/worker.test.ts` |
| 8 | Every existing `POST /v1/support` behaviour is unchanged | `test/unit/worker.test.ts`, written against the unchanged worker |
| 9 | In a real browser, Pay now on the founding page lands on the thanks page, and one `pay-click-site` key appears in KV within a minute | MANUAL-CHECKS row 6 |
| 10 | `npm run verify` passes, including the counted-link lint rule and the site check of every redirect target | `npm run verify` |
| 11 | Neither manifest gains a permission or a host; only the version moves to 1.2.0 | `git diff main -- manifest.*.json` |
| 12 | Every test names what it protects, what it rejects and what green does not prove | The headers of the test files |
| 13 | The cross browser smoke runs are as green as on `main` | `npm run smoke`, `npm run smoke:firefox` |

### Table R16: M11 Sync, first release

Written 2026-12-13T14:51:35+00:00 from [SYNC.md](SYNC.md) and the engineering
review the owner approved that day. It ships as 1.3.0. ADR-051.

| # | Acceptance criterion | Proved by |
|---|---|---|
| 1 | A default install holds no sync host permission and makes no sync request. The first request happens only after Sign in is pressed and the browser's prompt is granted; on Firefox the same click asks for `browsingActivity`, retried without it on 115 to 139 | `npm run smoke`, `npm run smoke:firefox`; MANUAL-CHECKS Table M1 row 7 |
| 2 | Sign in by email and a 6 digit code: one code per email per minute, 5 a day, 20 starts per IP an hour, codes valid 10 minutes with at most 5 attempts; the same answer for known and unknown emails | Sync worker unit tests |
| 3 | Superseded by T-720 (Table R17): no passphrase. Was: a passphrase under 12 characters is refused before anything is derived. PBKDF2-SHA256 at 600,000 iterations wraps a random AES-GCM data key; a wrong passphrase is an unwrap failure that stores nothing | Sync crypto unit tests |
| 4 | Every record and device label the server receives is ciphertext bound to account, device, key and counter; a swapped record fails to decrypt, and a lower counter than one seen is refused | Sync crypto and engine unit tests |
| 5 | Upload cadence: a tab change arms an alarm 30 s later; nothing is sent when the tabs are unchanged; at most one upload every 5 minutes, with a trailing upload for the last change | Sync engine unit tests |
| 6 | Private windows are never in a record, whatever the export setting says, and sync works with the recovery copy on or off | Sync engine unit tests |
| 7 | Opening the popup or the manager shows the cached list at once, then refreshes it; Open here goes to the import preview with the same scheme filtering as a file, and nothing opens a tab without it | Unit tests; `npm run smoke`; MANUAL-CHECKS row 7 |
| 8 | Every error state shows its next step: offline with "as of" time, signed out (401), a device that cannot be read, device cap, too large, key mismatch ("wrong passphrase" went with the passphrase, T-720) | Unit tests; `npm run smoke` |
| 9 | Sign out deletes this device's record, row, token and local key; remove deletes another device's record, row and tokens; reset deletes every record and the key and needs a fresh code | Sync worker unit tests; MANUAL-CHECKS row 7 |
| 10 | Limits hold: an 11th device is refused with `device_cap`, a record over 5 MB with `too_large`, an account over 50 MB with `account_quota`; devices unseen 180 days are purged by the daily cron | Sync worker unit tests |
| 11 | `scripts/lint.mjs` allows `fetch` in exactly `src/core/relay.ts` and `src/core/sync/transport.ts`, each to its own origin; both manifests list exactly the two optional hosts; the sync worker's route names the sync host and its config holds placeholders only; any `/v1/go/` link in `src/` fails | `test/unit/lint-rules.test.ts`, `npm run lint` |
| 12 | `PRIVACY.md` 1.6, the site privacy page, `SECURITY.md`, the README and the store texts say what sync sends, what the server cannot read, where it is stored and how to delete it, and that it is optional and free during launch | Review of the diff |
| 13 | The browser matrix is as green as on `main`, and a two-device sync in real Chromium and Firefox works end to end | `npm run matrix`, `npm run matrix:firefox`; MANUAL-CHECKS rows 7 and 8 |
| 14 | `npm run verify` passes | `npm run verify` |

## 4. Sequencing rules

1. No phase starts while the previous exit test is red.
2. The file format freezes at the end of M1. After that, a field change needs an ADR and a `schemaVersion` decision, per PLAYBOOK section 4.
3. Every phase ends with a CHANGELOG entry under Unreleased. M5 converts it to a version heading.
4. Performance requirements are tested at the phase that introduces the code path, not deferred to M5.
5. A backlog item is only promoted into a phase with a problem statement and acceptance criteria. Nothing enters the build as an idea.
6. Anything not in Table R1 is not agreed work. Add the row first.

## 5. What is left, and who has to do it

### Table R17: T-720 Sync without a passphrase

Written 2026-12-13T18:52:46+00:00 from [SYNC.md](SYNC.md) sections 3, 5, 6 and 7. It changes Table R16 rows 3 and 8 (no passphrase, no wrong passphrase) and adds the approve flow. ADR-053.

| # | Acceptance criterion | Proved by |
|---|---|---|
| 1 | No screen asks for, shows or stores a passphrase. After the emailed code, the first device of an account makes a random AES-GCM 256 data key, registers its id and uploads at once | Sync crypto and engine unit tests; MANUAL-CHECKS row 7 |
| 2 | A new device shows a 2 digit number and "Waiting for approval". A device that already syncs shows a banner with the same number, Approve and Not me. After Approve the new device shows the other device's tabs within a few seconds | Unit tests; `npm run smoke`; MANUAL-CHECKS row 7 |
| 3 | The grant is ECDH P-256, HKDF-SHA256 and AES-GCM, bound to account, new device and key id; a grant moved to another device, account or key fails to open, and the server stores and relays it without being able to open it | Sync crypto unit tests |
| 4 | The match number comes from the new device's public key. A public key swapped on the way gives a different number on the two devices, except by the 1 in 100 chance | Sync crypto unit tests |
| 5 | Join requests last 15 minutes; at most 5 are pending per account and 30 created per account per hour; a grant is read once and deleted; Not me makes the new device say it was denied, with a button to ask again | Sync worker unit tests; MANUAL-CHECKS row 7 |
| 6 | Start fresh deletes the server copy and every join request and makes a new key. Another device then shows "Approve this browser again" and uploads again once approved | Sync worker and engine unit tests; MANUAL-CHECKS row 7 |
| 7 | A dot on the toolbar badge shows while a browser is waiting for approval, and goes when none is. It leaves alone the badge of the recovery offer | Unit tests |
| 8 | Migration 0002 adds `joins`, drops the passphrase columns and clears every account's key and records | Sync worker unit tests |
| 9 | `PRIVACY.md` 1.7, the site privacy page, `SECURITY.md`, the README, the store texts and the sync pages say there is no passphrase and what the server now sees (join public keys, timestamps, the grant ciphertext) | Review of the diff; `npm run site:check` |
| 10 | `npm run verify` passes | `npm run verify` |
| 11 | Each tab of another device shows a 16px icon, title, host and a muted line "Opened 10:42 · open 3 days · last used 2 hours ago" ("Open at least 3 days" when inexact), with full times in a tooltip. ADR-055 | Unit tests; `npm run smoke`; MANUAL-CHECKS row 9 |
| 12 | The `favicon` permission is in `manifest.chrome.json` only; icons load from the extension's own `_favicon` address with no network request; Firefox and the generic globe fall back to a letter; no favicon address other than a `data:` one is in a sync record | Manifest and lint assertions; sync record unit test; MANUAL-CHECKS row 9 |
| 13 | `openedAt` and `openedAtExact` are optional, additive (no `schemaVersion` change), kept as found by a reader, and written to exports, snapshots, the recovery copy and sync records when known; the schema is regenerated | Schema and round trip unit tests; `docs/SPEC.md` |

### Table R18: T-722 to T-726, the Sessions redesign, what is left

Written 2026-12-15T02:57:44+00:00. Built on branch `feat/sessions-redesign` from the plan in [plans/sessions-redesign.md](plans/sessions-redesign.md), audited by two reviewers that did not write it, and every finding fixed with a regression test. `npm run verify` (646 tests), `npm run smoke`, `npm run smoke:firefox` (install) and `node scripts/e2e-sync.mjs` pass. What no automated run here can do:

| Step | Who | What |
|---|---|---|
| 1 | Maintainer | Merge the pull request |
| 2 | Agent, after merge | `npm run sync:deploy` (applies migration 0003, hourly cron) and `npm run relay:deploy`, then live checks on both workers |
| 3 | A person | MANUAL-CHECKS rows 4, 7, 10, 11 and 12 in Chrome and Firefox: the four pages by hand, the naming card, a real support message with attachments, and copy and move between two real browsers |
| 4 | A person | Decide the Workers plan for the relay: a 25 MB attachment likely needs more CPU than the free plan gives a request [Unverified]. Confirm the paid plan, or measure one large send with `npx wrangler tail` |
| 5 | Agent, after 3 | Store screenshots and site images of the new pages, then the 1.3.0 submission when the owner says go |

, from a real user's first proper session

Added 2026-09-26, from a review with the user after they ran the product on
their own tabs in Chrome, Edge and Firefox.

| Id | What | Bucket | Problem | Solution | Status |
|---|---|---|---|---|---|
| T-701 | A success looks like a warning | UI | Any filter removing anything made the export report amber with a warning triangle, and dedupe is on by default, so a normal successful export looked like a problem | A written file is a success. Filters are detail. ADR-029 | done |
| T-702 | Group names lost on export | Core, UI | Without the optional permission the `browser.tabGroups` namespace does not exist, so the collector writes bare membership and the file loses every group name. The offer to grant it only ever existed on the import side | The callout on the export pane too, before the file is written, and a count of unnamed groups in the report. ADR-030 | done |
| T-703 | The permission notice was invisible | UI | An inline row at the bottom of a card below fifty rows of tree | A callout at the top of the pane: coloured bar, glyph, sentence, action. ADR-031 | done |
| T-704 | Export defaults, and a switch that lied | Core | Titles off made the text export unreadable. Favicons on cost 7 to 9 percent for something nothing reads. And clearing the favicon box removed only embedded icons, not the remote ones its label named | Titles on, favicons off, and off now means none. ADR-032 | done |
| T-705 | The drop target never got out of the way | UI | A poster sized dropzone above the thing the user came to look at | The intake folds to its summary line once a pack is loaded. ADR-031 | done |
| T-706 | An import that showed no list | UI | Reported once, not reproduced in 15 consecutive attempts on three real packs | Two causes removed: the preview is revealed before the tree measures itself, and a throw in the read reaches the screen instead of becoming an unhandled rejection. ADR-031 | done, cause not confirmed |
| T-707 | The toolbar said almost nothing | UI | A bare count in one colour, only for an export from the popup. An import set nothing, so a restore could finish behind three windows with no sign | A badge tone and a tooltip sentence, from every surface, through one module. ADR-033 | done |
| T-708 | "Unloaded" is the browser's word | UI | Users say suspended or asleep, not unloaded | "Asleep". Not "suspended", which already means a third party suspender's wrapper two panes away. ADR-033 | done |
| T-709 | Firefox refuses an unsigned build | Release | `about:addons` says "appears to be corrupt", which is about signing and does not say so | `npm run pack` builds every archive including the `.xpi` and the source zip, and the two routes that work are documented. ADR-034 | done |
| T-710 | Support and feedback | UI, Release | No way to reach us from inside the product | A Support pane. Composed in core, shown in full, handed to the user's mail client: no request, no key. ADR-035 | done |
| T-711 | A rating ask | UI | Nothing asks, and the obvious version of asking is the thing that makes people uninstall | Earned by use, three times in a lifetime, three answers, two of which end it. ADR-036 | done |
| T-713 | A mark that is not generic | Design | Three bars and a download arrow is the most generic possible extension icon | The maintainer's own illustration, cleaned and rendered down with a sharpening pass. Two agent vector redraws were tried and both were worse. ADR-041 | done |
| T-714 | Who made it | UI | Nothing on any surface says who is behind it | One quiet line at the foot of About, under the privacy paragraph. ADR-037 | done |
| T-715 | Send without a mail client | UI, Release | The Support pane's only route assumed a configured mail client, and a large share of people have none: pressing Send opened nothing | The relay in `server/support-worker/` holds the key; the extension asks for its host at the moment Send is pressed and falls back to the mail client on every failure. ADR-039 | done |
| T-716 | A public site | Release, Design | Nowhere to link a store listing to, and the privacy policy and terms had no stable public address | Ten pages on GitHub Pages, rendered from one layout by `scripts/gen-site.mjs` and committed, with two checkers and no third party requests. ADR-040 | done |

**M7 exit test.** The user's own three exports import with every group named
once the permission is granted, a successful export reads as a success on every
surface, and the toolbar reports the outcome of an export and a restore started
from any surface. Verified in real Chrome 154, Edge 153 and Firefox 156.

### Table R10: The work an agent cannot finish

Most of this table was emptied on 2026-09-25 by `npm run matrix`, which drives
the installed Chrome, Edge and Firefox rather than a downloaded browser. What is
left is what a machine genuinely cannot do.

| Id | What | Why it needs a person |
|---|---|---|
| T-507 | Grant the `tabGroups` permission at the prompt | No driver can answer a browser's own prompt. `--grant-groups` exercises everything behind it |
| T-507 | Check a recovered suspended tab against the suspender that made it | The suspender has to be installed, and its pages exist only in a real profile |
| T-507 | Press a keyboard command in Firefox | The key arrives and the command does not fire on a virtual display. The same key fires the same command in Chrome and Edge, so the product is not what is in doubt |
| T-507 | Look at it | Nothing automated has an opinion about how it looks |
| T-719, T-720 | Sign in from two real browsers against the deployed sync server and approve the second from the first, MANUAL-CHECKS row 7 | The code arrives in a real mailbox and the host prompt is the browser's own; no driver reads either |
| T-509 | Submit to Edge (deferred 2026-12-16T12:32:36+00:00, until the usage counts show Edge demand) | The Partner Center form has no API. Chrome 1.1.0 and AMO 1.1.0 are live; 1.3.0 is pending review on both (2026-12-16T08:42:17+00:00). `dist/artifacts/tabspack-1.3.0-edge.zip` is ready |
| T-733 to T-738 | MANUAL-CHECKS rows 17 to 19: close the laptop lid for 30 minutes and check nothing sleeps in the first hour after; right-click a background tab in Firefox's tab strip; sort a real messy window and press Undo | A system sleep, Firefox's tab strip menu and a person's own messy window cannot be driven headless |
| T-733 to T-743 | Release 1.4.0 to Chrome and AMO | Version bump, packages and the store forms, which the maintainer submits |

Everything up to those lines is done, and `docs/store/` holds the listing text and
every answer each store asks for, so the submissions are a sitting rather than a
piece of work.

The four `T-507` rows have a page of their own now:
[MANUAL-CHECKS.md](MANUAL-CHECKS.md), written so the sitting is twenty minutes
with one document open rather than an afternoon with three. It ends in Table M1,
where the result of each check goes. Every row of it reads `not yet`, which is
the honest state of a check nobody has done.

## 6. Done

### Table R9: Completed

| Phase | Tasks | Verified by |
|---|---|---|
| M0 Foundation | T-001 to T-008 | Both builds produced, clean typecheck and lint, CI workflow in place, capability probe reporting on a real Chromium |
| M1 Export | T-101 to T-110 | 55 unit tests, 19 conformance fixtures, byte stable fixture comparison, performance budgets met with room to spare, 13 check browser smoke run |
| M2 Import and restore | T-201 to T-209 | 129 unit tests including the round trip harness, 20 conformance fixtures, a 34 check browser smoke run that imports a pack and restores it in a real Chromium, and NFR-005 measured at about a second for 5000 tabs |
| M3 Selection and foreign formats | T-301 to T-310 | 163 unit tests, eight foreign fixtures and eight malformed siblings, a 40 check smoke run that imports a OneTab export by shape alone and searches the preview in a real browser |
| M4 Snapshots | T-401 to T-405 | 185 unit tests, and a 50 check smoke run that saves a snapshot in a real Chromium, reads both storage keys back, previews it, and deletes it with the body |
| M5 Ship, except the submissions | T-501 to T-506, T-508, T-510 | 190 unit tests and a 59 check browser run at the time. An options page driving every setting, a theme switch, 200 translated strings with three lint rules behind them, a generated icon and tile set, a contrast check over 38 token pairs in `npm run verify`, AMO's own linter reporting zero errors on the Firefox package, that package installing in a real Firefox, and NFR-001, NFR-004 and NFR-005 measured on the built package |
| M7 A real user's session | T-511, T-701 to T-714 | 247 unit tests and an 81 check browser run. A success that reads as a success, the tab groups permission offered where it is actually lost, a callout that can be seen, titles on and favicons off, an intake that folds away, a toolbar that reports from every surface, packaging for all three stores, a support form that sends no request, and a rating ask that stops by itself |
| M8 Reachable and public | T-715, T-716 | 260 unit tests and a 97 check browser run, with the matrix green on all three browsers. A support relay deployed at `tabspack-support.palworks.ai` and proven end to end from the shipped extension in a real browser, with the host asked for at the point of use and a fallback for every way it can fail. A ten page site on GitHub Pages, rendered from one layout and committed, loading nothing from any other server |
| M6 Recovery | T-601 to T-609 | 223 unit tests and a 70 check browser run. A suspender's wrapper read back to the page it stands for, on export and on import, from four named families and by shape for the rest, with every recovery counted. Restores create every tab unloaded by default, flushed per batch so a large restore never holds more than a batch loaded at once |
| M5 loose ends, before the first submission | T-717, B-202 | 275 unit tests, a 107 check browser run, and the matrix re-run against the shipping tree: Chrome 27/27, Edge 27/27, Firefox 26 of 28 with 2 skipped, nothing failed. The format's canonical URL points at us and resolves, guarded by a lint rule that was tested by breaking it three ways. Tab age reported from data the pack already carried, with a filter that is off by default and two exemptions: a pinned tab and a tab with no timestamp are never called old |

M1 exit test result: a 3 window, 40 tab, 3 group, 2 pinned fixture exports byte
stably twice in a row, and the generated schema validates every valid fixture
while rejecting every invalid one. The format is frozen: a field change now
follows PLAYBOOK.md section 4.

Measured against the budgets in PLAN.md Table P7: 1000 tabs export in 4 ms
against a 2000 ms budget and produce a 279 KB file against a 400 KB budget;
5000 tabs take 15 ms. NFR-001, the 150 ms popup, and the manual cross browser
matrix still need a human at a browser, which is the one thing an agent cannot
sign off.

M2 exit test result: the round trip holds. A three window, forty tab, three
group, two pinned session exports, imports, restores and re exports with no
difference outside the exceptions in TESTING.md Table X3, on a browser that
groups and on one that does not, with discarding off and on. In a real Chromium
the same path restores the pinned tab at index 0, both grouped tabs into one
group, two windows, and lists the one `chrome://` address on the placeholder
page rather than dropping it.

M3 exit test result: every adapter fixture imports without losing an address or
a title, states its fidelity in the preview, and its malformed sibling fails with
a message that says what to do. Detection is by document shape only: the suite
reads the same bytes with no file name in play, and a renamed file is still
recognised. The Tab Session Manager reader was written against that project's own
`src/background/save.js` rather than against a guess.

M5 exit test result: **half met, as of 2026-09-26.** The test is "review
packages accepted by all three stores, and the cross browser matrix fully
green".

The matrix half is green: Chrome 30 of 30, Edge 30 of 30, Firefox 26 of 28 with
2 skipped, nothing failed, on 2026-09-28 for 1.1.0, run headed on a display with a window manager and
with `--grant-groups --keys` against the tree that ships. The two skips and four
other rows still need a person, and they are in
[MANUAL-CHECKS.md](MANUAL-CHECKS.md) with the keys to press. Every row of that
page's results table currently reads `not yet`.

The store half is not met and cannot be met from here. Version 1.0.0 is built,
packaged and audited, the Chrome Web Store credentials are verified, and the
exact upload call is written down in [store/submission.md](store/submission.md)
Table T6. What is missing is the maintainer's go for a public listing under
their own account, an Edge Add-ons account and an AMO account. Two of those
three do not exist yet.

M4 exit test result: fifty snapshots of a 200 tab session store and list without
a quota error in the unit suite, and in a real Chromium a snapshot is written as
an index entry plus a body, previewed, and deleted with both keys removed. The
storage line reports usage against the ten megabyte soft cap, and nothing is ever
deleted to make room.

Three things were measured in a real browser rather than assumed, and each
changed the design. A Chromium service worker has no `URL.createObjectURL` but
its downloads API does accept a data URL, which removed the offscreen document
from the product entirely (ADR-021). Chrome silently refuses some suggested
shortcuts: `Alt+Shift+W`, `Alt+Shift+C` and `Alt+Shift+T` came back empty, while
`E`, `D`, `S`, `K`, `1`, `2` and `Ctrl+Shift+U` were accepted.

Four defects that only a real browser could find were fixed in M2 and are
recorded in LIMITATIONS.md: `tabs.create` rejecting `title` on Chromium, a CSS
rule defeating the `hidden` attribute, `tabs.group` working without the
`tabGroups` permission while its metadata does not, and a preview that
deselected the tabs it was supposed to report.
