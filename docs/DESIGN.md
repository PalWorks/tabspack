# Design System and UX Specification

| Field | Value |
|---|---|
| Version | 1.3 |
| Date | 2026-09-25 (updated 2026-12-13T19:07:25+00:00: T-721, the header theme switch, settings as rows, restore speed presets, grouped navigation, phone layout) |
| Owns | Visual tokens, component behaviour, layout, interaction states, accessibility rules for every TabsPack surface |
| Implemented by | T-008 tokens, T-005 popup, T-108 and T-109 export UI, T-203 manager page, T-501 options, T-502 polish, T-506 accessibility, T-721 redesign |

Read this before writing a line of CSS or markup. A surface that does not follow it is a defect.

What is verified rather than asserted: `npm run smoke` drives the built
extension in a real Chromium and checks the popup's live counts, the primary
button label carrying the count, the segmented control responding to arrow keys
as a radio group, the report wording after an export, the disabled private
windows control carrying a visible reason, the import task's preview counts and
flags, the tree responding to arrow keys and space, the restore report, the
placeholder page carrying no links, and a 5000 tab pack previewing in about a
second with only a screenful of rows in the document. Computed styles for the
selected and unselected segment states were read from the running browser, not
eyeballed.

## 1. Design principles

1. **The popup is a launcher, not an application.** One primary action, reachable in one click with zero configuration. Anything that needs thought belongs on the manager page.
2. **Progressive disclosure.** Default path first, secondary controls next to it, everything else one click away. A first time user should not see a filter.
3. **Every action states its outcome.** Not "done", but "saved 37 tabs to tabspack-20260924-0930.tabspack.json". A count the user can check against reality is the whole trust model of this product.
4. **Nothing silent.** Filtered, skipped and deduplicated tabs are named in the report. A product about not losing tabs cannot be vague about tabs it dropped.
5. **Trust is a visible feature.** The offline, no account, no telemetry promise appears in the interface, not only in the store listing.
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

360 px wide, height driven by content, never scrolls in the default state.

```
┌────────────────────────────────────────────┐
│ ▣  TabsPack                   [◐]  [⚙]     │  48px  wordmark, theme, settings
├────────────────────────────────────────────┤
│                                            │
│  2 windows · 37 tabs · 3 groups            │  12px muted, live
│                                            │
│  ┌──────────┬──────────────┬────────────┐  │
│  │ All      │ This window  │ Selection  │  │  segmented, 32px
│  └──────────┴──────────────┴────────────┘  │
│                                            │
│  ┌───────────────────────────┐ ┌────────┐  │
│  │      Export 37 tabs       │ │ Import │  │  primary 40px, secondary 40px
│  └───────────────────────────┘ └────────┘  │
│                                            │
│  Saves as TabsPack file ⌄           Copy   │  12px sentence, quiet copy
│                                            │
│  ✓ Saved 37 tabs to                        │  aria-live polite
│    tabspack-20260924-0930.tabspack.json    │
├────────────────────────────────────────────┤
│ Nothing leaves your device                 │  11px muted footer
└────────────────────────────────────────────┘
```

The intake card is drawn folded, which is how it looks once a pack is loaded:
the drop target is the whole card until there is something to drop, and a
summary line with one way back afterwards. The callout above it is the shape
every pane uses for something to act on before acting.

Decisions behind that layout:

- **Export and import sit in the same row.** They are the two reasons the popup is opened, so both are one click from the browser toolbar. Export takes the width, because it is the action that happens here; import is sized to its word, because it is a handoff. A popup cannot host a file picker at all, ADR-009, so import opens the manager page already on the import task with the file button focused. What the popup must never do is hide import behind an icon and let a first time user conclude the product only exports.
- **The theme button steps System, Light, Dark.** A 40 px icon button beside the gear, its icon showing the theme in force and its name saying it: "Theme: Light. Change theme". The popup has no room for three labelled choices, and the theme is one press away on every surface rather than two pages deep: ADR-054.
- **The gear is settings, and only settings.** An icon in that corner is read as settings before it is read as anything else, so it opens the manager on its Settings pane rather than on Export. The rest of the page is one click away on the rail from there.
- **Segmented scope control rather than a split button.** The scope changes the primary button's label, so the user reads what will happen before clicking. A split button hides the second half of its own behaviour behind a caret.
- **The primary button carries the count.** "Export 37 tabs" is the confirmation and the action in one place, and it makes a filtered count visible before the click rather than after.
- **The format is a sentence, not a field.** "Saves as TabsPack file ⌄" sits under the actions in caption size: the format name has a dotted underline and a chevron, and on hover it turns accent with an `--accent-soft` wash and a solid underline, so it reads as a link that opens a menu. The format is a setting chosen once and remembered, so it should say what Export will produce without competing with Export and Import for attention. A full width select beside a bordered Copy button made four equal looking choices out of two. Changed 2026-09-28 on the maintainer's review.
- **It is still a native `<select>`**, restyled. A custom menu would cost keyboard and screen reader work and buy nothing. It is as wide as the chosen name, through `field-sizing: content`, or measured where that is not supported.
- **Copy is a quiet word**, not a bordered button, because it is the other way out of the same action.
- **One way formats are labelled in the option text**, so nobody discovers the limitation after trusting a file as a backup.
- **The report is a live region below the action**, so a screen reader announces the outcome without moving focus.
- **The trust line is permanent furniture**, not a toast.

### Table DS3: Popup states

| State | Appearance | Why |
|---|---|---|
| Loading counts | Summary shows a skeleton dash, primary button disabled and labelled "Export" | Counts arrive in milliseconds, so a spinner would flash |
| Ready | As drawn above | |
| Working | Primary button keeps its width, label becomes "Working…", `aria-busy="true"` | Fixed width prevents layout jump |
| Success | Report line with a check in `--success`, filename on a second line, filename is selectable text | The filename is the thing a user needs to find the file |
| Filtered something | Report adds a muted second line, "3 duplicates and 2 pinned tabs skipped" | Rule 4, nothing silent |
| Nothing to export | Primary button and copy disabled, report explains which filter emptied the set. Import and the gear stay enabled | A disabled control without a reason is a dead end, and nothing about an empty window makes importing a pack any less possible |
| Failure | Report line in `--danger` with the actionable message from the core layer | |

## 4. Manager page

The whole of TabsPack outside the popup. A 200 px rail on the left, content capped at 1120 px on the right, 24 px gutters, cards on `--bg`.

Seven destinations in three groups, each under a small uppercase label: **Your tabs** (Export, Import, Snapshots), **Sync** (Devices) and **TabsPack** (Settings, Support, About). The labels sit inside the tab list but are `aria-hidden`, because a tab list owns tabs and each tab names itself. The rail is the ARIA tab pattern turned vertical: up and down move, Home and End jump, selection follows focus. Rows are 40 px; the current one has an `--accent-soft` background and `--accent` text, which `npm run a11y` checks at 4.5 to 1. T-721.

**The header** carries the wordmark, the trust line and the theme switch, top right, always in reach: a pill radio group System, Light, Dark, each a 16 px stroke icon (monitor, sun, moon) and a word, 40 px tall. It writes `settings.theme` the moment it changes and applies through `applyTheme`; every open page repaints its own switch from `storage.onChanged`. Below 600 px the group gives way to one 40 px button with the current icon and word, which steps through the three. Both are in the markup and CSS picks one, so a resize needs no script. ADR-054.

The address follows the pane, so a reload comes back where you were and a pane can be linked to. Below 900 px, and at the 200 percent zoom section 6 commits to, the rail becomes a row of 40 px pill chips that scrolls sideways: same markup, same keys. The group labels drop out, a shadow at either end shows while there is more to scroll to, and the current chip is scrolled into view on a phone.

**On a phone** (600 px and down, checked at 360 and 320 by `npm run smoke`, which fails on any sideways scroll in any pane):

- The export scope becomes a two by two grid of 40 px buttons with full labels, never "All wi...".
- The export settings open folded to their one line summary with an **Options** button, the same fold ADR-031 uses after an export.
- A tab in the preview tree is two lines, title over address, in a 52 px row. The tree reads its row height from `--tree-row-h`, so the stylesheet is the one place the number lives.
- Export and Copy (2fr and 1fr) and Restore sit in a bar stuck to the bottom of the screen, 48 px tall.
- A pane's primary action is full width; secondary actions share a row evenly.

**Each setting lives once, where it does its work.** The export options are on Export, the restore options are on Import, and both are saved the moment they change. There is no second copy of them anywhere: ADR-028.

```
  TabsPack                                    Nothing leaves your device
  ─────────────────────────────────────────────────────────────────────
  ┌─ Export ──────────────────────────────────────────────────────────┐
  │  Scope    [ All windows | This window | Selection ]               │
  │  Format   [ TabsPack file ▾ ]                                     │
  │                                                                   │
  │  Include    ☐ Titles in text export   ☑ Favicon URLs              │
  │             ☐ Private windows                                     │
  │  Filters    ☑ Remove duplicates  ☐ Web pages only  ☐ Skip pinned  │
  │             ☐ Skip tabs not opened in [ 3 months ▾ ]              │
  │             Order [ As they are ▾ ]  ☐ Reverse                    │
  │                                                                   │
  │  [ Export 37 tabs ]  [ Copy ]                        1 window      │
  │  Last opened: 12 today · 9 this week · 16 over 3 months ago       │
  └───────────────────────────────────────────────────────────────────┘
  ┌─ Output ──────────────────────────────────────────────────────────┐
  │  37 tabs · 12.4 KB                                                │
  │  ┌───────────────────────────────────────────────────────────────┐ │
  │  │ {  "format": "tabspack",                                     │ │
  │  │    "schemaVersion": 1,                            monospace   │ │
  │  └───────────────────────────────────────────────────────────────┘ │
  └───────────────────────────────────────────────────────────────────┘
```

Rules for this page:

- Controls are grouped by what they change: scope and format change what is captured, Include changes what is written, Filters change what is removed. Three labelled rows, never one long list of checkboxes.
- The output panel is the honesty mechanism: the user sees the exact bytes before trusting them. It is read only and monospace, and it never truncates without saying so.
- A checkbox that cannot apply, for example private windows without the browser level permission, is disabled with a one line reason beside it, not hidden.
- The task tabs carry only what has shipped. Disabled UI advertising an unbuilt feature is worse than its absence.
- **The age line appears only when it has something to say.** It is silent when every tab is recent and when the browser gave no dates at all, because a line that is always there is a line nobody reads. It sits above the report and is not a live region: the report announces what just happened, this describes what is there, and announcing it on every filter change would be noise. ADR-044.
- **The exemptions are stated where they apply.** Turning the age filter on reveals one sentence saying that pinned tabs and tabs with no date are always kept. It is hidden while the filter is off, because a rule about a feature nobody is using is clutter.

### The import task

```
  [ Export | Import ]
  ▌⚠ Tab group names will not be restored     [ Allow tab groups ]    │
  │  Your browser only lets an extension name and colour a group if   │
  │  you allow it. Without it the tabs still come back together.      │
  └───────────────────────────────────────────────────────────────────┘
  ┌─ Import ───────────────────────────────── [ Choose another file ] ┐
  │  pack.tabspack.json · 2 windows · 6 tabs · 1 group · 1.4 KB       │
  │  TabsPack file: everything in it can be restored.                 │
  │  ⚠ 2 things to know about this file            (folded away)      │
  └───────────────────────────────────────────────────────────────────┘
  ┌─ Preview ─────────────────────────────────────────────────────────┐
  │  [ Search titles and addresses ] [Select all] [Select none]        │
  │                               6 of 6 selected · 1 cannot be opened │
  │  ┌─────────────────────────────────────────────────────────────┐  │
  │  │ ▾ ☑ Window 1   5 tabs · 1 group · 1 pinned                  │  │
  │  │   ☑ Pinned reference        example.com/pinned              │  │
  │  │   ▾ ☑ ● Reading   2 tabs                                     │  │
  │  │     ☑ Grouped A           example.com/grouped-a             │  │
  │  │   ☑ Settings   chrome://settings/        [cannot be opened]  │  │
  │  └─────────────────────────────────────────────────────────────┘  │
  │  Restore into [ New windows ▾ ]                                   │
  │  Policy  ☑ Skip tabs already open  ☑ List what cannot be opened   │
  │          ☑ Open tabs asleep                                       │
  │          Put to sleep after [20] tabs           (disabled above)  │
  │  [ Restore 5 tabs ]   Nothing opens until you press this.          │
  │  ✓ Restored 5 tabs · 2 windows · 1 group · 1 cannot be opened      │
  │  ⚠ 3 notes about this restore                  (folded away)      │
  └───────────────────────────────────────────────────────────────────┘
```

Decisions behind that layout:

- **The file, then the preview, then the restore, then the outcome.** The page is in the order of the decisions a person makes, and each card answers one question: what is in this file, what shall I take from it, what happens when I press the button.
- **Unloading is a toggle, not a number.** Every restored tab is created unloaded, ADR-024, because the person moving fifty tabs is the person who cannot afford fifty pages loading. The threshold stays for the other shape of the same idea and is disabled, not hidden, while the toggle is on: a control that can do nothing must look like one, and the number the user chose is still legible.
- **The button counts what will actually open**, while the line above the tree counts what is selected. A tab whose address no extension may open stays selected and flagged rather than being quietly deselected, so the restore can report it: ADR-018.
- **Search filters the tree, and "all" means what is shown.** With a search running, Select all and Select none act on the matches, because in a filtered list that is the only reading of "all" that does not surprise. The count line says how many are shown.
- **The fidelity line is two clauses**: what came through, and what the source format has no way to hold. It turns amber for a source that cannot carry everything, so a low fidelity import is visible before the restore rather than discovered after it.
- **Notes are folded away, never hidden.** A warning is a summary line with a count, openable in place. An error is never folded.
- **Restore notes sit with the restore**, not with the file. Two regions, each next to the thing it describes.
- **Nothing opens until the primary button is pressed**, and the sentence beside the button says so.

### Table DS5: The preview tree

| Rule | Detail |
|---|---|
| Structure | `role="tree"`, rows are `role="treeitem"` with `aria-level` and `aria-expanded`. Selection is `aria-checked` on the row, `true`, `false` or `mixed`, not a nested checkbox input, so a row is announced as one thing |
| Keyboard | One tab stop. Up and down move, right expands or descends, left collapses or goes to the parent, Home and End jump, space or enter toggles the row and everything under it |
| Rendering | Fixed rows, 40 px, or 52 px on a phone where a tab is title over address. The height comes from `--tree-row-h` on the tree and is read again when the window crosses the breakpoint. Rows are absolutely positioned inside a spacer of the full height, only the visible rows plus six either side in the document, so a 5000 tab pack keeps about 25 rows in the document |
| Height | Grows with the content between 120 and 480 px, so a small pack is not a tall empty box and a large one does not push the restore controls off the screen |
| Group rows | Carry the group's colour as an 8 px dot in the browser's own palette, its title, and its tab count |
| Flags | A tab that cannot be opened carries a right aligned pill in `--warn`. The flag is text, never colour alone |
| Search | Filters to matching tabs and the windows and groups that hold them, and opens collapsed rows while it runs. Matching is on title and address together |

## 5. Components

### Table DS4: Component inventory

| Component | Rules |
|---|---|
| Button, primary | Accent fill, `--accent-text`, 40 px everywhere, 48 px in a phone's sticky bar, weight 500. Hover `--accent-hover`, active shifts 1 px down, disabled at 45 percent opacity with `cursor: not-allowed` |
| Button, secondary | Transparent fill, 1 px `--border-strong`, `--text`, 40 px. Hover borrows `--surface` |
| Button, danger | `.btn-danger`: transparent fill, `--danger` border and label. Outlined, never filled, because every destructive action here can be undone or asks twice |
| Switch | `button role="switch"` with `aria-checked`, a 44 by 26 track inside a 40 px hit area. Off: `--surface` track, `--border-strong` thumb. On: `--accent` track, `--accent-text` thumb. For a setting that is on or off and takes effect at once |
| Setting row | One card of rows: label (14 px, weight 500) and one line of description (13 px, `--text-muted`) on the left, the control on the right, 18 px vertical padding, a hairline between rows. Anything longer, a list or a disclosure, runs full width under the row. On a phone a choice of three and a button go full width under the words |
| Segmented control | Pill container on `--surface`, 40 px tall (34 px segments inside 2 px of padding), selected segment gets `--surface-raised` plus `--accent` text and a subtle shadow. `role="radiogroup"`, arrow keys move selection and skip a hidden option, `aria-checked` on each option |
| Select | Native, 40 px, `--surface` background, `--border` border. Never restyled to hide the platform caret |
| Checkbox | Native input with a 13 px label, 8 px gap, whole label clickable and at least 40 px tall. A box with no visible label sits in a 40 px square label |
| Card | `--surface-raised`, 1 px `--border`, `--radius-card`, 16 px padding, a 13 px weight 600 legend |
| Report line | Leading 14 px status glyph as inline SVG, text at 13 px, filename on its own line at 12 px in `--text-muted`, container is `aria-live="polite"` |
| Output preview | Monospace 12 px, `--surface`, 1.5 line height, fixed height with vertical scroll, `readonly`, `spellcheck="false"` |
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

## 7. Settings and About

Settings holds what belongs to no task: suspended tab recovery, restore speed,
the keyboard shortcuts, a read only sync line, and reset. Everything else is on
the page that uses it, and the theme is in the header. About holds the version
and the privacy line. T-721 laid Settings out as rows, section 5.

- **Title and one line.** "Settings" at 22 px, then: changes save as you make
  them, and export and import options stay with those pages.
- **Recover suspended tabs** is a switch.
- **Restore speed is three presets**, Gentle, Balanced and Fast, over the two
  numbers it has always been (batch size, pause): Gentle 4 tabs and 150 ms,
  Balanced the defaults (8 and 40), Fast 16 and 0. A stored pair that matches
  none shows a fourth state, Custom, and a **Custom** disclosure under the row
  keeps the two number fields for anyone who wants them. ADR-054.
- **Keyboard shortcuts** lists what the browser reports, with a **Change in
  browser** button. Chromium has no API for its shortcut page but lets an
  extension open it as a tab; Gecko has `commands.openShortcutSettings`. The
  adapter probes for both, and where neither works the row says in one line
  where the page is.
- **Sync** says Off, or who is signed in and how many devices, read from the
  sync state in storage, and **Manage devices** goes to the Devices pane. It
  changes nothing.
- **Reset settings** is a card of its own with an outlined danger button. After
  a reset, a success line carries **Undo** for 10 seconds, which puts back the
  whole settings object the reset replaced. Undo rather than a confirmation,
  because the action is reversible.

- **Say where the rest are.** Settings opens with one line: export and restore
  options live on those pages, and what you pick there is saved. Someone who
  opens Settings looking for their export defaults must not find an empty room.
- **No Save button.** Every control writes its setting when it changes. A
  settings page with a Save button invents a state where what you see is not what
  is in force, and then has to defend it with a dialog on the way out.
- **A number outside its range falls back to the default**, and the field
  repaints to show what was actually stored rather than leaving a value that is
  not in effect on screen.
- **The keyboard shortcuts are read from the browser**, not restated here, because
  the browser owns them and the user may have changed them. A command the browser
  refused a key for says "not set" rather than lying about a key that does nothing.
- **The theme is three choices, System first, in the header.** It writes one
  attribute on the root element, which the tokens already answer to: no new
  colour is defined for a theme switch, ever.
- **Support is a pane, not a mailto link in the footer.** Pick the topic, say
  what happened, optionally leave an address, and read the five diagnostic lines
  before they go anywhere. They are shown whether or not they are switched on,
  greyed when off, because a checkbox about what you are sharing is only a real
  choice if you can see what it means. ADR-035.
- **Plain words.** A setting is read by someone who wants to change it and leave,
  so the label says what it does and the hint says why you would want it. Short
  sentences, no jargon, and never an explanation longer than the thing it
  explains. "Open in batches of 8 tabs, pausing 40 ms", not a paragraph about
  throttling.

## 8. Copy style

Sentence case everywhere, including buttons. Verbs for actions, "Export 37 tabs" rather than "Export tabs (37)". Numbers before nouns. Never "oops", never an exclamation mark, never an emoji. Failures state what happened and what to do, in that order, in one sentence. Counts are always exact; the interface never says "some tabs".
