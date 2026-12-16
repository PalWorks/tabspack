# Design System and UX Specification

| Field | Value |
|---|---|
| Version | 1.3 |
| Date | 2026-09-25 (updated 2026-12-13T19:07:25+00:00: T-721, the header theme switch, settings as rows, restore speed presets, grouped navigation, phone layout; updated 2026-12-14T20:42:53+00:00: T-722, one Sessions page, the feedback bar and arrivals, the theme button in every title row; updated 2026-12-14T21:25:05+00:00: lane 4 of the Sessions redesign, T-724 to T-726, Settings, Support, About, the naming card and the popup's sync section; updated 2026-12-15T02:51:46+00:00: Sessions audit fixes, choices that stay with their tab, the steady feedback bar and its error chip, already open tabs, the device on Recent and Saved rows, export title and focus, 40 px switch and window box; updated 2026-12-15T04:02:42+00:00: owner review, T-722 and T-723: parked tabs shown as their page, Copy address, browser marks, Copy to grouped and wider, 40 px rename fields, phone names that wrap; updated 2026-12-15T04:38:13+00:00: T-727, the popup as a sync hub and the two-line sign in, ADR-062); updated 2026-12-16T19:01:39+00:00: T-734 and T-738, the popup's sleep line and Sort tabs, the Sleep and Sorting cards, Sleep window on Sessions, ADR-068 to ADR-070) |
| Owns | Visual tokens, component behaviour, layout, interaction states, accessibility rules for every TabsPack surface |
| Implemented by | T-008 tokens, T-005 popup, T-108 and T-109 export UI, T-203 manager page, T-501 options, T-502 polish, T-506 accessibility, T-721 redesign, T-722 Sessions page, T-724 to T-726 Settings, Support, About and the naming card, T-727 the popup as a sync hub and the two-line sign in, T-734 and T-738 the sleep line, Sort tabs and their Settings cards |

Read this before writing a line of CSS or markup. A surface that does not follow it is a defect.

What is verified rather than asserted: `npm run smoke` drives the built
extension in a real Chromium and checks the popup as a sync hub (T-727):
signed in against a stand-in sync server that serves real envelopes, the
status line, the device rows with browser marks and tab counts, the first
device open by itself, a parked tab shown as its page, a tab click opening it
here and a second click saying it is already open, Show all, Save open tabs,
the compact join banner and Approve, the signed out hero with one primary
button, every target 40 px and no sideways scroll at 360 px and wider; the
two-line sign in with its inline errors, the code box in place of the email,
no Sign in button and the sixth digit sending the code by itself, Send again
and Change email; the export download through the downloads API from the
Sessions page's Export icon, and on the Sessions page
(T-722): the four item rail, the title row and its theme button, Open now with
this browser open, the opened time and duration format, choosing with
Shift-click, the export panel and every export setting in it, the bar's tone and
words after each action, the arrival tint on new rows, Import into Saved with
nothing opened, Open through the restore engine with Undo and the report, the
placeholder page carrying no links, rename, delete with Undo, Duplicates,
Combine, Copy to, the drag pill, the recovery offer, Recent, and no sideways
scroll at 360 and 320 px. Lane 4 added: the sync switch and its inline sign
in, the interval menu with a custom interval refused inline outside 1 minute
to 7 days, keep 1 to 50, Reset with Undo in the page's bar, About's links,
Support's inline errors, an attachment accepted and an SVG named `.png`
refused by its first bytes, the granted send with its attachment and the mail
fallback that says the attachments were left out, the naming card on the
manager and in the popup, the device list grouped by computer with deferred
removal and rename, and a 40 px check over every control of every page at
360 px. The owner's review added: a tab parked by a suspender showing its real
address, title and moon tooltip and copying to a new window as the page
itself; Copy address on hover with what the adapter wrote checked; the Chrome
mark on the profile row, the Chrome and Edge marks in Settings, a laptop for a
computer named a laptop; Copy to titled "Copy to", grouped, "In a new window"
turning the list into profiles, at most 560 px wide and 70 vh tall, nothing cut
and no sideways scroll, a sheet at 360 px; and the rename fields one 40 px line
at 1280 and 360 px with Escape cancelling. Computed styles for the selected and unselected
segment states were read from the running browser, not eyeballed.

## 1. Design principles

1. **The popup is a launcher, not an application.** One primary action, reachable in one click with zero configuration. Anything that needs thought belongs on the manager page. Since T-727 (ADR-062) the popup is the sync hub: the other devices' tabs are what it launches.
2. **Progressive disclosure.** Default path first, secondary controls next to it, everything else one click away. A first time user should not see a filter.
3. **Every action states its outcome.** Not "done", but "saved 37 tabs to tabspack-20260924-0930.tabspack.json". A count the user can check against reality is the whole trust model of this product.
4. **Nothing silent.** Filtered, skipped and deduplicated tabs are named in the report. A product about not losing tabs cannot be vague about tabs it dropped.
5. **Trust is a visible feature.** The offline and no account promise appears in the interface, not only in the store listing, and so does the usage counts switch, on Settings under Privacy with a link to the policy (ADR-063).
6. **Density with air.** This is a power tool used with 200 tabs open. Compact rows, but a 4 px grid and real breathing room, never a wall of controls.
7. **Accessible by construction.** Keyboard first, 4.5 to 1 contrast minimum, visible focus, live regions for outcomes, reduced motion respected. Retrofitting accessibility at T-506 should find nothing.
8. **No remote anything.** No web font, no icon CDN, no image host. System font stack and inline SVG only. This is a hard rule from NFR-006, and it also happens to make the UI instant.

## 2. Tokens

Defined once in `src/ui/shared/theme.css` as custom properties on `:root`, redefined under `@media (prefers-color-scheme: dark)` and again under `[data-theme="dark"]` so the M5 theme switch needs no new tokens. No component may hardcode a colour, radius, duration or font size.

### Table DS1: Colour tokens

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#ffffff` | `#16181c` | Page background |
| `--surface` | `#f7f8fa` | `#1e2127` | Recessed areas, inputs, code blocks |
| `--surface-raised` | `#ffffff` | `#24282f` | Cards on the manager page |
| `--border` | `#e3e5e8` | `#313640` | Hairlines and control borders |
| `--border-strong` | `#878d97` | `#767d8a` | A control's own border, hover borders, dividers that must read. At least 3 to 1 against every surface it sits on, because a border is often the only thing that marks a field: WCAG 1.4.11, checked by `npm run a11y` |
| `--text` | `#16181c` | `#e8eaed` | Primary text |
| `--text-muted` | `#5b616e` | `#9aa1ad` | Secondary text, both above 5 to 1 on their background |
| `--accent` | `#2563eb` | `#60a5fa` | Primary action, selected state, focus |
| `--accent-hover` | `#1d4ed8` | `#93c5fd` | Hover and active |
| `--accent-text` | `#ffffff` | `#0b1220` | Text on an accent fill |
| `--accent-soft` | `#eff4ff` | `#1e293b` | Selected segment background, subtle emphasis |
| `--success` | `#15803d` | `#4ade80` | Successful outcome |
| `--warn` | `#b45309` | `#fbbf24` | Something was dropped or skipped |
| `--danger` | `#b91c1c` | `#f87171` | Failure |
| `--focus` | `#2563eb` | `#93c5fd` | Focus ring, always 2 px with 2 px offset |
| `--success-soft` | `#ecfdf3` | `#12261b` | The feedback bar's success ground, under `--text`, with a `--success` glyph and edge. T-722 |
| `--danger-soft` | `#fef2f2` | `#2c1517` | The feedback bar's error ground, under `--text`, with a `--danger` glyph and edge. T-722 |
| `--tint-0` to `--tint-7`, `--tint-text` | same in both themes | same | Letter avatars for a site or a browser, picked by host; white `--tint-text` on each clears 4.5 to 1. T-722 |
| `--star` | `#f59e0b` | `#f59e0b` | The review card's four and a half stars on Support. Decorative and hidden from assistive technology, never a rating anyone gave, so no contrast pair applies. Lane 4 |

### Table DS2: Dimension and motion tokens

| Token | Value | Note |
|---|---|---|
| `--space-1` to `--space-6` | 4, 8, 12, 16, 24, 32 px | 4 px base grid, no other spacing values |
| `--radius-control` | 6 px | Buttons, inputs, selects |
| `--radius-card` | 10 px | Cards and panels |
| `--radius-pill` | 999 px | Segmented control, badges |
| `--font` | `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Ubuntu, "Helvetica Neue", sans-serif` | System stack. No web font, ever |
| `--font-mono` | `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace` | Output preview only |
| `--text-micro` to `--text-title` | 11, 12, 13, 14, 16, 20 px | Six sizes for everything inside a pane |
| `--text-display` | 22 px | The seventh, added by T-721: a pane's own heading, such as Settings, and nothing else |
| `--control-h` | 40 px | Every button, field and select. Raised from 32 px by T-721: every target is at least 40 px, desktop included |
| `--control-h-primary` | 40 px | The primary action |
| `--control-h-bar` | 48 px | Export, Copy and Restore in the sticky bar on a phone |
| `--dur-fast` | 120 ms | Hover, press, colour change |
| `--dur-slow` | 200 ms | Panel reveal only |
| `--ease` | `cubic-bezier(0.2, 0, 0.2, 1)` | Single easing curve |

All motion sits inside `@media (prefers-reduced-motion: no-preference)`. With reduced motion, states change instantly.

## 3. Popup

360 px wide, height driven by content. A sync hub since T-727 (ADR-062), built
from the owner-approved preview
[plans/sessions-redesign-preview-v5.html](plans/sessions-redesign-preview-v5.html).

Signed in, top to bottom:

```
┌────────────────────────────────────────────┐
│ (P) you@example.com              [◐]  [⚙]  │  account, status line, theme, settings
│     ● Synced just now · 4 devices          │
├────────────────────────────────────────────┤
│ ┌────────────────────────────────────────┐ │  only while a browser waits to join
│ │ [05] Add a new browser?                │ │
│ │      Approve if it shows 05            │ │
│ │ (   Approve   ) (   Not me   )         │ │  two evenly split 40px buttons
│ └────────────────────────────────────────┘ │
│ ( ▯ Save open tabs ) ( ▭ Open TabsPack )   │  evenly split, Save primary
│ ✓ Saved 31 tabs. Find them on Sessions ... │  aria-live polite
│ Tabs from other devices                    │
│ ▭ Office laptop                     (e) ⌄  │  44px row: computer, name, mark
│   Edge · Work · 6 tabs · 2 minutes ago     │
│     [QP] Quarterly plan   docs.example.com │  40px tab rows, real page's icon
│     [PP] Parked page           example.com │  a parked tab as its page
│     Show all 6 tabs                        │  opens Sessions at that device
│ ▭ Home PC                           (f) ›  │
├────────────────────────────────────────────┤
│ ⤓ Export or import a file            Help  │  40px quiet footer
└────────────────────────────────────────────┘
```

Signed out, the same header with the TabsPack mark and "Sync is off", then a
hero: the computer and browser marks, "Your tabs on all your computers", one
line of pitch and **Turn on sync**, the one primary button; then Save open
tabs and Open TabsPack, both secondary, and the footer.

Decisions behind that layout:

- **The status line is honest.** hub-model.ts decides it: "Syncing" while the list is fetched, "Synced just now · 4 devices" or "Synced 5 minutes ago" from the later of the last fetch and the last upload, "Offline · As of 10:42" with the cached list still shown, "Sync needs attention" with the error's own sentence under the header, "Sync is paused" with Allow access when the host permission was taken away, "Waiting for approval" with this browser's two digit number while it joins, "Signed out" with Sign in again after a 401. The dot is `--success`, `--accent`, `--warn` or the muted border colour; the words carry the meaning, never the colour alone.
- **Approval is one compact banner on top, and nothing else moves.** The number to compare is a 18px badge at the left and is repeated in the line, "Approve if it shows 05". The join request carries no browser or system name, because the server may not know one (docs/SYNC.md section 7), so the title is "Add a new browser?" rather than the preview's "Add Chrome on Windows?". Settings keeps the full banner.
- **Tabs from other devices reads like the browser's own history menu.** One row per browser profile: a laptop or monitor icon by its computer's name (ADR-059), the computer name, then "Edge · Work · 6 tabs · 2 minutes ago", the browser's mark and a chevron. Every other device's record is fetched in parallel when the popup opens, for the counts; the first device with tabs opens by itself, and any row opens and closes in place. A row shows its first 4 tabs and "Show all 6 tabs", which opens Sessions at that device.
- **A tab click opens that page here.** Into this window, through the restore engine's `intoWindow`, asleep and behind the tab in front (ADR-024, ADR-058), unpinned, with the line under the buttons saying so: "Opened Quarterly plan in this window, asleep. It loads when you click its tab." A page already open is not opened twice, and says so. ADR-062.
- **A parked tab is its page.** Title, icon and address come from `realAddress` in sessions-model.ts, so a suspender's page never shows; the icon is the browser's local favicon for the real page, else the title's initials on a tint, as on Sessions.
- **Save open tabs** saves every open tab of this browser, private windows aside, as one Saved session named by the time, as Sessions' Save does, and says where to find it. The button keeps its width while it works.
- **Files are a footer link.** "Export or import a file" opens Sessions with the Import icon focused and Export beside it: a popup closes when a file picker takes focus, ADR-009. The scope control, the format sentence and the popup's own Export and Copy are gone with it; export lives on Sessions and the keyboard commands.
- **The theme button steps System, Light, Dark.** A 40 px icon button beside settings, its icon showing the theme in force and its name saying it: "Theme: Light. Change theme". System is the half filled circle the manager uses, not a monitor, because a monitor means a computer in the device list. Settings is the sliders icon, as on the manager's rail.
- **The naming card shows here** when the key arrived while the popup was the page open, and the recovery line (B-102) above everything when a start lost tabs.
- **One sleep line for the tab in front, ADR-068.** sleep-line.ts says when this tab will sleep ("Sleeps about 25 min after you leave it"), or why it stays awake ("Stays awake: pinned", "playing sound", "kept awake", "on your never-sleep list", "one of the tabs kept awake in this window"), or "Auto sleep is off" or "paused until 14:30", with the one fix that applies as a text button beside it: Sleep now, Sleep anyway, Allow sleep, Remove from list, Turn on or Resume. Everything else about sleep sits behind **More**: Sleep other tabs, Keep this tab awake, Pause auto sleep for 1 hour. The popup stays a sync hub; this is one line, not a panel.
- **Sort tabs is one secondary button with its mode beside it, ADR-070.** The select (By site, By title, Keep my site order) writes the same setting as the Sorting card. Only the window in front is sorted. The result line under it ("Sorted 24 tabs.", "Sorted 24 tabs and closed 3 duplicates.", with any tab that could not be placed counted) carries **Undo** for 30 seconds, as a live region; if the popup closed half way, the next popup shows the result and, while it lasts, Undo.
- **The report is a live region below the actions**, so a screen reader announces the outcome without moving focus.

### Table DS3: Popup states

| State | Appearance | Why |
|---|---|---|
| Signed out | Hero with Turn on sync as the one primary button; Save and Open secondary; no device list | One reason to sign in, one button |
| Signed out after a 401 | "Signed out" in the status line, the reason under the header, the hero's button reads Sign in again | The person did not choose this, so it says why |
| Joining | "Waiting for approval", this browser's number large, Ask again when refused, Start fresh folded | ADR-053 |
| Paused | "Sync is paused", the reason and Allow access, which opens Settings | The permission can only be granted from a click on a page that stays open |
| Syncing | The cached rows at once, the line says "Syncing" | The popup is open for seconds; a spinner would be all it showed |
| Synced | As drawn above | |
| Offline | "Offline · As of 10:42", the cached rows, a row opened says what is wrong | Rule 4, nothing silent |
| A browser waits to join | The compact banner on top, everything else unchanged | |
| No other devices | One muted line saying how to add one | An empty state says what to do next |
| Working | Save keeps its width, its label becomes "Working", `aria-busy="true"` | Fixed width prevents layout jump |
| Failure | The line under the buttons in `--danger`, with the reason | |

## 4. Manager page

The whole of TabsPack outside the popup. T-722 (ADR-056) replaced the seven panes of T-721 with four: **Sessions**, Settings, Support and About. The approved design is the clickable preview kept beside the plan, [plans/sessions-redesign-preview-v4.html](plans/sessions-redesign-preview-v4.html); this section is what was built from it.

**The shell.** A 176 px side column on the left holds the wordmark and the rail; the page sits on the right, capped at 1120 px with 40 px between. The rail is the ARIA tab pattern turned vertical (up and down move, Home and End jump, selection follows focus), four 40 px pill rows, the current one in `--accent-soft` with `--accent` text. The trust line sits at the foot of the page. Every page opens with a title row: the page's name at `--text-display`, its actions, and at the end of the row the **theme button**, one 40 px icon that steps System, Light, Dark, with "Theme: Light. Change theme" as its name and tooltip. There is one button in the markup, and the shell moves it into the title row of whichever page shows. The System icon is a half filled circle, not a monitor, because a monitor on this page means a computer.

The address follows the page. The retired addresses (`#export`, `#import`, `#snapshots`, `#devices`) land on Sessions and are cleaned. `#import` from the popup's Export or import a file focuses the Import icon, `#devices=<id>` opens that browser profile in Open now and scrolls to it, and `#export=<scope>` still exports on arrival for the keyboard command. Nothing opens because of an address.

### Sessions

```
  Sessions            [⧉ Duplicates 3] [↳ Combine] │ [↑] [↓] [◐]
  ▌recovery offer · groups callout · rating ask (when they apply)
  Open now 94  ● Synced just now
  🖥 This computer  Linux · 2 browser profiles · 41 tabs
  ⌄ ◉ Chrome    Personal profile  [This browser]          RL ⟨⟩ ●
        2 windows · 32 tabs
      ⌄ ☐ Window 1 [This window]                        [save][export]
          20 tabs · 7 asleep · oldest opened 4w ago
             Opened         Page                  Address        Open for
          ☐ 15-Dec, 00:12  RL Recipe: lentil soup  cooking.exa… ⧉ 1h 15m
          ☐ 14-Dec, 13:47  ⟨⟩ Pull request #482 ☾  code.exampl…  11h 40m
          Show all 20 tabs
  ─────────────────────────────────────────────────────────────
  Recent 4      ›  Session until 14 Dec, 00:26   1 window · 29 tabs · 14 Dec   [open][⋯]
  ─────────────────────────────────────────────────────────────
  Saved 4       ›  Trip planning  [Automatic]    1 window · 8 tabs · Saved 12 Dec
                ( 3 tabs chosen  ×  ⧉ Copy to…  ↓ Export  [▯ Save] )
```

- **Title row.** Sessions, then Duplicates with a count badge that hides at zero, Combine (a toggle, `aria-pressed`), a divider, Import (icon) and Export (icon), then the theme button. Every icon button has a tooltip and an accessible name.
- **Open now** groups every browser profile under its computer, then windows, then tabs. This browser comes from the browser itself, read once from `getWindows` with the same filters and order as `collectSession` and the sync record (private windows left out), so window 2 here is window 2 to `transferTabs` and to the other devices. Other devices come from `openDevice`, fetched in parallel when the page opens and kept in memory by device and counter, so a device whose counter has not moved is not fetched again. A device that cannot be read says so on its own row. A computer with one browser profile still shows the profile row, so every window sits at the same depth. This browser's row starts open; everything else starts closed. The heading carries the total and the sync state: "Synced 3 minutes ago", "Sync is off", or "Sync is paused".
- **Window row.** Chevron, a tri-state box for all its tabs, "Window N", "This window" on the window this page is in, "N tabs · K asleep · oldest opened X ago" (the last part only when some tab knows its opening; "oldest opened just now" under a minute; no profile tag, because the browser profile row above says it), up to three site icons (hidden once the window is open), and actions in a fixed width slot that show on hover and focus and always on touch: Save, Export and a moon, **Sleep window N**, on this browser (pinned, playing and never-sleep tabs stay awake; the bar says how many slept), Open here and Save on another device.
- **Browser profile row.** Chevron, the browser's mark (below), the browser, the profile, "This browser" on this one, and "N windows · N tabs". The mark is a small inline SVG of our own drawing per browser (Chrome, Edge, Brave, Firefox, Opera, Vivaldi, Safari), simplified shapes in each browser's own colours from the `--mark-*` tokens, 20 px, with a stroked globe for any other browser. The same marks stand in Copy to and in Settings' device list. A computer heading has a desktop monitor, or a laptop when its name says laptop, notebook or MacBook.
- **Tab row.** A box, the opened time as `06-Dec, 14:30` (24 hour, no day name; `06-Dec 14:30` on a phone), the site icon, the title, a moon for a tab that is asleep (discarded, or parked on a suspender's page that `unsuspend.ts` recognises; a parked tab's moon says "Asleep, parked by a tab suspender. Opens as the page itself"), the address without its scheme, cut with an ellipsis and whole on hover, with a 40 px **Copy address** button at the end of the cell on hover and keyboard focus (always on touch) that copies that one address through the adapter and says "Address copied" in the bar, and how long it has been open (`12m`, `3h 10m`, `8d`, `2w`). A tab with no known opening shows nothing in those two columns and says "Opened time unknown" to assistive technology: unknown is not a value, DOMAIN rule 7. An opening TabsPack only saw rather than witnessed says "at least" in its tooltip. A tab parked by a suspender is shown everywhere on the page as the page it stands for: its real address, the title the suspender kept, its icon looked up by the real address; opening, Copy to, Save and Export use the real address too, while choosing and closing still match the address the browser holds (ADR-023, docs/SYNC.md section 6). The site icon is the browser's own cached icon on Chromium (ADR-055), else the initials of the title's first two words, else the host's first letter, on one of eight tints picked by host. A word is a run of letters, so punctuation and digits never make an initial: "(32) WhatsApp" reads "W", never "3W". The first 8 tabs show, then "Show all N tabs".
- **Recent and Saved.** Each row has a chevron, the name, "N windows · N tabs · when · device", three site icons, and Open and More on hover. More on Recent: Save, Export, Delete. More on Saved: Rename (inline; Enter saves, Escape cancels), Export, Delete. A menu is a `role="menu"` list that up and down move through, that Escape closes, and that opens upward near the bar. The device part is shown only while sync is on and the computer is known: the session's own `source.deviceName` first (a save from this page writes the computer and profile it came from into the session's source; a file may carry one), else, for what this browser recorded itself (Recent and the automatic saves), this browser's computer from its sync label; otherwise it is left out, never guessed. Renaming is never interrupted: the list waits while a name is being typed, and only Enter, Escape or leaving the field ends it. The storage note appears above Saved only past 80 percent of the room kept for snapshots. Saved's empty state says what to do.
- **Choosing.** Every tab on every device has a box. Click toggles; Shift-click chooses everything between in screen order. A choice belongs to its tab, never to a place in the list: this browser's tabs are held by tab id, another device's by window, place and address. Each time the list is read again a choice either still finds its tab, follows its address when that address appears exactly once in the same window, or is dropped; it never passes to the tab that moved into its place. Copy, Move, Save and Export read this browser again first, so they act on the tabs as they are. While any tab is chosen, the selection bar shows in the bar's slot at the bottom (below).
- **Copy to and dragging.** Copy to is a panel titled "Copy to", centred above the bar, up to 560 px wide and 70 vh tall (a sheet at the bottom on a phone), with a close button. It lists every window as "Window N" with its tab count, under a heading with the browser's mark and "Chrome · Work", under the computer's icon and name; long names wrap, nothing scrolls sideways. Two boxes sit at its foot: "In a new window", which turns the list into one row per browser profile that makes the new window there, and "Move instead of copy". Both are for one use: unticked again after each transfer and whenever Copy to closes. Tab rows drag; window rows and open window lists take the drop. Dropping copies; holding Shift while dropping moves, because Alt-drag moves the whole window on most Linux desktops and Option-drag means copy on a Mac (ADR-056). A pill by the pointer says "Copy 3 tabs here · hold Shift to move" or "Move 3 tabs here". Both paths call `transferTabs`. Every drag has the Copy to path.
- **Open** opens the session or window at once, asleep, in new windows, through the restore engine and its report (ADR-057). Undo closes the windows it made. What the restore could not open is counted in the bar with Details, which opens the restore report. Tabs already open are skipped, and there is no switch for it, so the bar always says so and offers a way past it: when every tab is already open it says "All 5 tabs are already open" in the neutral tone (not as an error) with **Open anyway**; when some were, it adds "4 were already open" to what opened, with **Open those too**. Either opens exactly the tabs that were skipped, without skipping and without opening the page that lists unopenable addresses a second time.
- **The export panel** opens under the Export icon from the icon, a window's Export, a session's Export or the bar, and its title says what it exports ("Export 3 chosen tabs", "Export all 32 open tabs", "Export Window 2, 12 tabs"). The count is what the file will hold: shown at once before the filters, then counted again through the same recovery and filters the export runs, and again whenever an option changes. Closing the panel returns focus to what opened it, found again after any repaint: a session's Export returns to that row's More. File type first, then "More options": page titles, site icon addresses, private windows; leave out duplicate tabs, pinned tabs, browser pages, tabs not opened in a chosen time; order and reverse; addresses to leave out. These are the export settings T-721 had on its own pane, kept and moved, each saved the moment it changes. Export writes the file, Copy puts it on the clipboard. On a phone the panel is a sheet at the bottom of the screen.
- **Import** is the up arrow icon. The file goes through `loadPack` and joins Saved; nothing opens until Open is pressed there. A file that is not a pack is refused in red with Details.
- **Duplicates** is one dialog with three lists: tabs open more than once in this browser (the first copy stays), repeats inside each saved session, and saved sessions that hold exactly what the one before held. All ticked; untick to keep. The button counts what will go. Undo opens closed tabs again asleep in their windows, and writes back the sessions it changed.
- **Combine** puts Saved into pick mode; the bar asks for two or more and Combine merges them with the existing core `combine`, replacing them with one, with Undo.
- **Moved here as they were:** the recovery offer (whose button now opens the missing tabs asleep, with Undo, ADR-057), the tab groups permission callout and the rating ask, at the top of Sessions.
- **Signed out**, Open now shows this browser only and one quiet line, "See tabs from your other computers here", with "Turn on sync", which goes to the sync section of Settings.

### The feedback bar, and arrivals

One bar at the bottom of the Sessions page, sticky 16 px from the bottom, centred on a wide screen and spanning the width on a phone, carries both the choice and every action's outcome, one at a time. While tabs are chosen it is the dark selection bar: "N tabs chosen" ("N chosen" on a phone), clear, Copy to…, Export and Save; on a phone Copy to and Export become icons. In Combine's pick mode it asks for two or more sessions. After an action it shows the outcome:

### Table DS6: Feedback bar tones

| Tone | Ground, edge and glyph | Words | Stays | Role |
|---|---|---|---|---|
| Success | `--success-soft`, `--success` edge, check | Past tense with the count: "Saved 32 tabs as Mon 15 Dec, 01:30", "20 tabs moved to Window 2". Undo when the action can be undone | About 5 s, 10 s with Undo | `status`, polite |
| Error, and partial | `--danger-soft`, `--danger` edge, alert | What failed and the next step: "3 tabs opened, 1 could not open", Details or Retry; a partial result gives both counts | Until dismissed | `alert` |
| Neutral or pending | `--surface`, `--border-strong` edge, info | "3 tabs on their way to Office laptop. They arrive when it next syncs" | About 6 s | `status`, polite |

A timer pauses while the pointer or focus is on the bar. Colour is never the only signal: the glyph and the words change too, and every pair clears `npm run a11y` in both themes. The selection and the message share the slot: a new choice replaces a success or a neutral message, never an error until it is dismissed, and an outcome is not hidden by the choice it came from. An error is never left without an answer to a choice: while tabs are chosen it folds into a small "1 problem" chip beside the selection (danger tone, 40 px to press), which opens the error again; a new choice folds it again, and clearing the choice shows it in full until it is dismissed. The page repaints the bar on every change of the list, so a message's nodes are built once, when it is said: a repaint that finds the slot already showing the same thing touches nothing, focus on Undo stays put, and the live region is inserted once, so a screen reader reads each message once. Details opens the existing report view in a dialog (the native `<dialog>`, so focus moves in, stays and comes back). Every Sessions action reports here: open, save, export, import, delete, rename, combine, duplicates, copy, move, drag, and what other devices sent here since a page last looked.

**Arrivals.** When tabs land in a window shown on the page (copy, move, drag, Copy to, Open into this browser), or a row lands in Saved (Save, Import, Combine, an Undo of a delete), the destination opens if it was closed and scrolls into view only if it is off screen. The new rows take an `--accent-soft` tint, a fill and never a coloured bar, that holds and fades over about 1.6 s (class `is-arrived`). A move fades its source rows out the same way before they leave the list (`is-leaving`). With reduced motion there is no animation: the tint shows for 1.6 s and is removed. When the destination is another device, the tabs cannot appear until that device applies the command, so they show at once as muted rows with an "On its way" pill, and a move's source rows carry "Moving" (also for moves still waiting in `syncMoves`). Both resolve on the refresh after the other device confirms; if that device synced without them, the pill says "Not arrived yet" rather than the rows vanishing.

### Phones

At 760 px and down, checked at 360 and 320 by `npm run smoke`, which fails on any sideways scroll: the rail becomes a row of 40 px buttons that scrolls sideways; the title row shows icons only, with the Duplicates badge on the button's corner; nested rows indent less; names and their tags wrap rather than being cut, and so do the lines under them; tab rows drop the address column (and with it Copy address) and use the short time; the export panel and Copy to become sheets at the bottom; the bar spans the width. Row actions are always visible on touch, and every target is 40 px.

## 5. Components

### Table DS4: Component inventory

| Component | Rules |
|---|---|
| Button, primary | Accent fill, `--accent-text`, 40 px everywhere, 48 px in a phone's sticky bar, weight 500. Hover `--accent-hover`, active shifts 1 px down, disabled at 45 percent opacity with `cursor: not-allowed` |
| Button, secondary | Transparent fill, 1 px `--border-strong`, `--text`, 40 px. Hover borrows `--surface` |
| Button, danger | `.btn-danger`: transparent fill, `--danger` border and label. Outlined, never filled, because every destructive action here can be undone or asks twice |
| Switch | `button role="switch"` with `aria-checked`. The button itself is the 40 px target, 52 by 40, with a 44 by 26 track drawn by `::before` and side margins of -4 px so the row lays out as wide as the track; the focus ring goes round the track. Off: `--surface` track, `--border-strong` thumb. On: `--accent` track, `--accent-text` thumb. For a setting that is on or off and takes effect at once |
| Setting row | One card of rows: label (14 px, weight 500) and one line of description (13 px, `--text-muted`) on the left, the control on the right, 18 px vertical padding, a hairline between rows. Anything longer, a list or a disclosure, runs full width under the row. On a phone a choice of three and a button go full width under the words |
| Segmented control | Pill container on `--surface`, 40 px tall (34 px segments inside 2 px of padding), selected segment gets `--surface-raised` plus `--accent` text and a subtle shadow. `role="radiogroup"`, arrow keys move selection and skip a hidden option, `aria-checked` on each option |
| Select | Native, 40 px, `--surface` background, `--border` border. Never restyled to hide the platform caret |
| Checkbox | Native input with a 13 px label, 8 px gap, whole label clickable and at least 40 px tall. A box with no visible label sits in a 40 px square label (the window row's box: 40 by 40, drawn 32 wide by -4 px side margins) |
| Card | `--surface-raised`, 1 px `--border`, `--radius-card`, 16 px padding, a 13 px weight 600 legend |
| Report line | Leading 14 px status glyph as inline SVG, text at 13 px, filename on its own line at 12 px in `--text-muted`, container is `aria-live="polite"` |
| Output preview | Monospace 12 px, `--surface`, 1.5 line height, fixed height with vertical scroll, `readonly`, `spellcheck="false"` |
| Browser mark | `browserMark()` in `sessions-icons.ts`: 20 px inline SVG, a simplified shape per browser in the `--mark-*` tokens, the same in both themes, `aria-hidden` beside the browser's name as text. Unknown browsers get the stroked globe in `--text-muted` |
| Inline rename field | One line, `--control-h` tall, the field's own width (240 px for a profile, up to 320 px for a computer, the row's width in Saved), in place of the name it edits. Enter saves, Escape cancels, leaving it saves |
| Footer trust line | 11 px `--text-muted`, above a 1 px `--border` rule |

## 6. Accessibility contract

- Every interactive element is reachable and operable by keyboard in DOM order. Tab order matches visual order on every surface.
- `:focus-visible` shows a 2 px `--focus` outline at 2 px offset. Focus is never removed, and never replaced by a colour change alone.
- Contrast: body text at 4.5 to 1 or better, large text, glyphs and the borders that identify a control at 3 to 1 or better, in both themes. `npm run a11y` computes all 38 pairs from the tokens themselves and fails the build on a regression, which is how the `--border-strong` of the first draft was found at 1.58 to 1 and fixed.
- Status output uses `aria-live="polite"`, never an alert, and never steals focus.
- The segmented control is a radio group, so a screen reader announces "All windows, selected, 1 of 3".
- Disabled controls carry a visible textual reason, because `aria-disabled` alone tells a sighted user nothing.
- Icons are inline SVG with `aria-hidden="true"` when decorative, and a text label otherwise. No icon carries meaning alone.
- The interface is legible and usable at 200 percent browser zoom, which the popup's fixed 360 px width must tolerate by wrapping rather than clipping.

## 6b. The callout, and the toolbar

Two things that speak outside a card.

**A callout** is a banner at the top of a pane, above the cards, for something
the user should act on before they act. Tone is carried by its left bar, its
glyph and its words, never by the background alone. It is never a modal: a
dialog in front of a permission the browser is about to ask about itself is one
layer too many. Two tones: `warn` for something that will cost them if ignored,
and `quiet` for a favour, which is the rating ask. ADR-031 and ADR-036.

**The toolbar** is the only surface every context can write to, and it has
exactly two slots. The badge is four characters and a colour: blue `…` working,
green and a count for done, red `!` for failed. The tooltip is the sentence.
Colour is never the only signal, because the count, the `!` and the words
change too. ADR-033.

## 7. Settings, Support and About

Rebuilt by lane 4 of the Sessions redesign (T-724, T-725, T-726; ADR-058,
ADR-059, ADR-061) in the language of section 4, against the approved preview.
Every page opens with the same title row and theme button. A section is a
16 px heading over one bordered list of rows: a row is its name and one line
of why on the left and its control on the right, with anything longer running
full width under it; below 600 px the control drops under the words and a
button takes the row. Each page has its own feedback bar in the bottom slot,
with the tones of Table DS6, so an outcome on Settings or Support reads the
way one on Sessions does.

```
  Settings                                                    [◐]
  Sync
  ┌──────────────────────────────────────────────────────────────┐
  │ Sync tabs across devices                               (●━)  │
  │ On as you@example.com. Encrypted before it leaves this ...   │
  │ 🖥 Home PC              Linux · 2 browser profiles        ✎  │
  │     ◉ Chrome    Personal profile [This browser]           ✎  │
  │     ◉ Chrome    Work profile     Synced 2 minutes ago     🗑  │
  │ 🖥 Office laptop        Windows · 1 browser profile          │
  │     ◉ Edge      Work profile     Synced 3 minutes ago     🗑  │
  └──────────────────────────────────────────────────────────────┘
  ▸ Start fresh
  Saving
  ┌──────────────────────────────────────────────────────────────┐
  │ Save sessions automatically            [Every 30 minutes ⌄]  │
  │ Keep the last [10] automatic saves. Ones you save ...        │
  │ Keyboard shortcut                                  [Change]  │
  └──────────────────────────────────────────────────────────────┘
  │ Reset settings                                      [Reset]  │
```

**Sync** is one switch. Off and pressed, the sign in opens under it, where it
is, in two lines (T-727): the email box and **Email me a code** on one line,
an email that does not look right said under the box in `--danger` when the
button is pressed and cleared as soon as the person types; the button shows a
spinner and "Sending" at the width it had. Then, in the same place, a 6 digit
box (`inputmode="numeric"`, `autocomplete="one-time-code"`) beside "Code sent
to you@example.com. It signs you in on the sixth digit, within 10 minutes.",
and under it two small links, **Send again** and **Change email**, each still
40 px to press. There is no Sign in button: the sixth digit, typed, pasted
with spaces or filled in by the browser, sends the code, and the line becomes
a spinner and "Signing in". A wrong code is said under the box, which empties
and keeps focus. Then the key made here or the two digit number and
"Waiting for approval" (ADR-053), with "No other device to hand?" folded
under it. Pressed again during the sign in, it closes. Sessions' and the
popup's "Turn on sync" arrive here with the sign in already open and the email
field focused. On, the row says which email, and under it the device list
grouped by computer, as Open now on Sessions groups it: a computer icon, its
name and "Linux · 2 browser profiles", then each browser profile indented with
its browser's mark, its browser and profile name, "This browser" on this one,
and when it last synced. Every computer keeps its profile rows even with one
profile, as Sessions does, so a profile always sits at the same depth.

- **Rename** is a pencil on this browser's computer and on this browser's
  profile, and nowhere else: a browser profile can only change its own label.
  The name becomes a one line, 40 px field in place, inside its row at every
  width; Enter or leaving it saves through
  `setDeviceNames`, Escape cancels. Renaming the computer from a browser that
  shares it with other profiles says plainly that those keep the old name until
  renamed in them.
- **Remove** is a bin on every other browser profile. The row goes at once and
  the bar offers Undo; the device is removed from the account only when the
  message leaves without Undo (it times out, is dismissed, or another message
  takes its place) or the page is hidden. The server cannot undo a removal, so
  nothing is sent until Undo has run out.
- **Turning the switch off** signs out the same way: deferred behind Undo,
  because joining again needs an approval on another device.
- A browser waiting to join shows a banner above the list with its number,
  Approve and Not me. The list and the banners are fetched when Settings is
  shown and when the page becomes visible again.
- **Start fresh** for the whole account stays folded under the list.

**Saving** has no switch, because saving is always on (ADR-058): "Save
sessions automatically" offers every 5, 15 or 30 minutes, an hour, a day, a
week, or Custom. Custom shows a number and a minutes, hours or days menu on
the same line, starting from the interval in force in its own unit. A value
outside 1 minute to 7 days, or not a whole number, is said in red under the
row as it is typed, the field is marked invalid, and nothing is stored until
it is right. "Keep the last N automatic saves" takes 1 to 50 the same way; a
stored value from 51 to 100, which an older version could keep, shows as it
is, without an error, and stays until it is changed.
Every valid change is stored at once and said in the bar ("Sessions are saved
every 2 hours."). Restore speed, recovering suspended tabs and opening asleep
are not here, and nothing explains their absence.

**Keyboard shortcut** lists what the browser reports (each command's
description comes from the manifest's `__MSG_cmd…__` keys; the save command
reads "Save your open tabs", `cmdSaveSnapshot`, in ADR-056's words), and Change opens the
browser's own shortcut page where the adapter can; where it cannot, one line
says where the page is. **Reset settings** puts every setting back and offers
Undo in the bar, which writes back the whole object the reset replaced.

**The naming card** (ADR-059) is asked once on each browser profile, right
after it makes the key or its approval opens it, and after the device list is
fetched so it can offer what is known. On the manager it sits at the top of
whichever page shows, under the title row, and moves with the rail; in the
popup it sits in Other devices. "Name this browser", then "Which computer is
this?" as a radio group of the computers the other devices are on plus "A new
computer" with a field prefilled with "<OS> computer" (a field alone when no
computer is known), then "Name this profile" prefilled "Default". One Save
button stores both through `setDeviceNames`, and closes the card only when
they were stored: a refusal or a failure keeps the card open with what was
typed, an error under the button, and the button reads Retry; the close button and Escape keep
the defaults through `setNamesConfirmed`. Every target is 40 px, the group has
a legend, and focus returns to the rail, or to the popup's Save open tabs, when the
card closes.

**Support** is a form on the left and a smaller card on the right, stacked
below 860 px. Subject (placeholder "Something is broken / Idea / Question", up
to 120 characters), Message with a counter to 4,000, and "Email, so we can
reply", all marked required. Screenshots or a recording come by the Attach
button or by dropping them on the dashed zone, which says the limits in its
own words from `ATTACHMENT_LIMITS`. Each file is judged by its first
`SNIFF_BYTES` with `checkAttachments` the moment it is attached, together with
the files already there, so a refusal (wrong type, too big, one too many, over
the total) is said next to the zone at once; an accepted file shows as a
40 px thumbnail, or a play mark for a video, with its name, size and a bin.
"What the details include" folds open the diagnostic lines, greyed when
"Include version and browser details" is off (ADR-035). Send calls
`sendSupport` directly in the click, says "Sending…" without changing width,
and on an invalid draft shows an error under each field from `draftProblems`,
marks it invalid and focuses the first; an error clears as the field becomes
right. Outcomes go to the bar: sent (green; subject, message and files clear,
the email stays), the mail app or the clipboard (grey, with why and, when
there were files, that the attachments were not included), failed (red, with
Retry and the address to write to). Nothing typed is cleared by any outcome but
sent.

**Enjoying TabsPack?** is a quiet card: a line, four and a half gold stars and
"Review on the Chrome Web Store". The stars are decorative: hidden from
assistive technology and the tab order, and a second, larger way to the same
page as the button, which opens the review page through `openExternal`.

**Sleep** (ADR-068) is one switch, "Put unused tabs to sleep", with a line that says a sleeping tab reloads and loses unsaved typing, and the New tag until the card has been seen. Under it, After: 15 minutes to 1 day unused, or Custom, a whole number of minutes from 1 to 10080 checked inline. **More** folds the rest: keep at least N tabs awake in each window (automatic sleep only), never sleep pinned tabs (on), sleep a tab group a minute after it is collapsed (asks for the tab groups permission when ticked, and says so and changes nothing if refused), and the never-sleep sites, one per line. Off by default. Where the browser cannot discard, the switch is disabled and one line says why.

**Sorting** (ADR-070) sets what the popup's Sort tabs does: the mode, Also sort inside each site (for Keep my site order), Sort pinned tabs too, Order tab groups by name (asks for the tab groups permission, as above), and Close duplicates while sorting, whose line says Undo reopens a closed tab without its history or typed text. All off by default, mode By site.

**About** is one list: "TabsPack 1.3.0" with "Free and open source under AGPL
3.0." and What's new, which opens the change log; Privacy with the privacy
line and Read, which opens the policy on the site. Who made it sits under the
list. Every address is a page the person opens, never a request, and each is
in the lint allowlist.

Principles kept from T-721 and still true:

- **No Save button.** Every control writes its setting when it holds a valid
  value. A settings page with a Save button invents a state where what you see
  is not what is in force.
- **The keyboard shortcuts are read from the browser**, not restated here,
  because the browser owns them. A command with no key says "not set".
- **The theme is one button that steps System, Light, Dark.** It writes one
  attribute on the root element, which the tokens already answer to.
- **Plain words.** A label says what it does and its line says why you would
  want it. Short sentences, no jargon.

## 8. Copy style

Sentence case everywhere, including buttons. Verbs for actions, "Export 37 tabs" rather than "Export tabs (37)". Numbers before nouns. Never "oops", never an exclamation mark, never an emoji. Failures state what happened and what to do, in that order, in one sentence. Counts are always exact; the interface never says "some tabs".
