// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The boundary between TabsPack and the browser.
 *
 * Nothing outside `src/core/adapter/` may reference `browser.*` or `chrome.*`.
 * Core logic takes a `BrowserAdapter` as a parameter, which is what makes it
 * testable in node and what keeps one codebase serving Chromium and Gecko.
 */

/** A tab as the browser reports it, narrowed to the fields TabsPack reads. */
/** What a badge is telling the user, which decides its colour. */
export type BadgeTone = "working" | "success" | "failure";

export interface RawTab {
  id?: number;
  index: number;
  windowId?: number;
  /** Empty on a tab that has never rendered. Fall back to `pendingUrl`. */
  url?: string;
  pendingUrl?: string;
  title?: string;
  pinned?: boolean;
  active?: boolean;
  highlighted?: boolean;
  /** Chromium and Gecko report -1 for "no group". */
  groupId?: number;
  favIconUrl?: string;
  mutedInfo?: { muted?: boolean };
  discarded?: boolean;
  openerTabId?: number;
  cookieStoreId?: string;
  /**
   * Epoch milliseconds, not reported by every browser. When the tab last
   * became active, not when it was last looked at: measured on Chrome, Edge
   * and Firefox, 2026-12-16 (ADR-068).
   */
  lastAccessed?: number;
  incognito?: boolean;
  /** Playing sound now. */
  audible?: boolean;
  /** False when the person, the browser or an extension asked the browser not to unload this tab. */
  autoDiscardable?: boolean;
}

/** A window as the browser reports it. */
export interface RawWindow {
  id?: number;
  focused?: boolean;
  incognito?: boolean;
  type?: string;
  state?: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  title?: string;
  tabs?: RawTab[];
}

/** A tab group as the browser reports it. */
export interface RawGroup {
  id: number;
  windowId?: number;
  title?: string;
  color?: string;
  collapsed?: boolean;
}

export interface TabQuery {
  currentWindow?: boolean;
  active?: boolean;
  highlighted?: boolean;
  windowId?: number;
}

/**
 * Provenance only. These values are written into `source` in an exported file
 * and are never used to branch behaviour: capability probes do that.
 */
export interface PlatformInfo {
  browser: string;
  browserVersion: string;
  os: string;
  extensionVersion: string;
}

/**
 * What this browser can actually do. Every field is a probe, never a browser
 * name check. `discardOnCreate` is null because no API reports it; it is
 * resolved empirically the first time a restore needs it.
 */
export interface Capabilities {
  tabGroups: boolean;
  containers: boolean;
  downloads: boolean;
  windowBounds: boolean;
  commands: boolean;
  discardOnCreate: boolean | null;
  /** Scheduled wake ups for the worker. Needed by automatic snapshots and the recovery copy. */
  alarms: boolean;
  /** The browser's own recently closed list. Present only once the optional permission is granted. */
  sessions: boolean;
  /** `tabs.discard`, which auto sleep needs: ADR-068. */
  discard: boolean;
  /** `storage.session`, where auto sleep keeps its clock between wakes. */
  sessionStorage: boolean;
}

/** A right-click item, ADR-069. */
export interface MenuItem {
  id: string;
  title: string;
  type?: "normal" | "checkbox";
  checked?: boolean;
  /** Where it shows: the page, the toolbar button, and on Gecko the tab strip. */
  contexts: ("page" | "action" | "tab")[];
}

/** The tab a right-click item was used on: the clicked tab on Gecko's tab strip, else the tab in front. */
export interface MenuTarget {
  tabId: number | null;
  url: string | null;
  windowId: number | null;
}

/** A scheduled wake up of the worker. */
export interface AlarmInfo {
  name: string;
  scheduledTime: number;
  periodInMinutes?: number;
}

/** One entry in the browser's recently closed list, narrowed to what TabsPack shows. */
export interface ClosedItem {
  /** What `restoreClosed` takes. Missing on an entry the browser cannot restore. */
  sessionId: string | null;
  /** Epoch milliseconds. */
  closedAt: number;
  kind: "tab" | "window";
  tabs: { url: string; title: string }[];
}

/** What `tabs.create` is given. Only the fields TabsPack sets. */
export interface CreateTabRequest {
  windowId?: number;
  url: string;
  /** Omitted so the browser appends, which is what keeps pinned ordering right. */
  index?: number;
  active?: boolean;
  pinned?: boolean;
  openerTabId?: number;
  /** Gecko only. Chromium rejects the property, which is how it is probed. */
  discarded?: boolean;
  /** Gecko shows this on a tab that has never rendered. */
  title?: string;
  cookieStoreId?: string;
}

export interface CreateWindowRequest {
  url?: string | string[];
  focused?: boolean;
  incognito?: boolean;
  state?: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}

export interface UpdateTabRequest {
  active?: boolean;
  /** False keeps the browser from unloading the tab on its own; how Keep this tab awake is stored. ADR-068. */
  autoDiscardable?: boolean;
  openerTabId?: number;
  muted?: boolean;
  pinned?: boolean;
  url?: string;
}

export interface UpdateWindowRequest {
  state?: string;
  focused?: boolean;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  /** Gecko only, ignored elsewhere. */
  titlePreface?: string;
}

export interface UpdateGroupRequest {
  title?: string;
  color?: string;
  collapsed?: boolean;
}

export interface DownloadRequest {
  /** A blob or data URL created by the calling page. */
  url: string;
  filename: string;
  saveAs?: boolean;
}

/** A tab that changed id, which is what unloading does on Chromium. */
export interface TabMove {
  from: number;
  to: number;
}

export interface BrowserAdapter {
  platform(): Promise<PlatformInfo>;
  capabilities(): Promise<Capabilities>;
  getWindows(populate: boolean): Promise<RawWindow[]>;
  getCurrentWindow(populate: boolean): Promise<RawWindow>;
  queryTabs(query: TabQuery): Promise<RawTab[]>;
  /** Returns an empty array when the browser has no tab groups API. */
  queryGroups(windowId?: number): Promise<RawGroup[]>;
  /**
   * Creating browser state. Every one of these can reject, and the restore
   * engine treats a rejection as a reportable event rather than a crash: see
   * docs/ARCHITECTURE.md section 6.
   */
  createWindow(request: CreateWindowRequest): Promise<RawWindow>;
  createTab(request: CreateTabRequest): Promise<RawTab>;
  updateTab(tabId: number, request: UpdateTabRequest): Promise<void>;
  removeTabs(tabIds: number[]): Promise<void>;
  /**
   * Moves live tabs into a window at an index, -1 for the end, keeping each
   * tab as it is: loaded or asleep, its history, its form state. `tabs.move`,
   * which needs nothing beyond `tabs` (T-723). Answers the moved tabs.
   */
  moveTabs(tabIds: number[], to: { windowId: number; index: number }): Promise<RawTab[]>;
  /** One tab by id, or null when it is gone. */
  getTab(tabId: number): Promise<RawTab | null>;
  /**
   * Best effort. A browser that refuses leaves the tab loaded, so this answers
   * with the tabs it actually unloaded: the restore report counts those, not
   * the ones it asked for.
   *
   * Chromium hands the tab a **new id** when it unloads it, so each entry says
   * which id became which. A browser that keeps the id answers `from === to`.
   */
  discardTabs(tabIds: number[]): Promise<TabMove[]>;
  /**
   * Returns the group id, or null when this browser cannot group tabs. With
   * `groupId` the tabs join that group, which needs no `tabGroups` permission:
   * measured on Chrome 158, Edge 158 and Firefox 161, 2026-12-16.
   */
  groupTabs(request: { tabIds: number[]; windowId?: number; groupId?: number }): Promise<number | null>;
  /** Takes tabs out of their groups. Best effort. */
  ungroupTabs(tabIds: number[]): Promise<void>;
  updateGroup(groupId: number, request: UpdateGroupRequest): Promise<void>;
  updateWindow(windowId: number, request: UpdateWindowRequest): Promise<void>;
  /** Whether the browser lets this extension open `file://` URLs. */
  isAllowedFileSchemeAccess(): Promise<boolean>;
  hasPermissions(permissions: string[]): Promise<boolean>;
  requestPermissions(permissions: string[]): Promise<boolean>;
  /**
   * Host access, which is a separate list from the named permissions above and
   * has to be asked for separately. TabsPack has no host permissions at all by
   * default; the only one it can ever hold is the support relay's origin, and
   * only after the user presses Send and agrees: ADR-039.
   */
  hasOrigins(origins: string[]): Promise<boolean>;
  /**
   * Chromium only honours this inside the click that caused it, so a caller
   * must not await anything before calling it. Already granted resolves true
   * with no prompt.
   */
  /**
   * `dataCollection` names what the request will send, in Firefox's data
   * consent vocabulary. A browser that has that consent system asks for both in
   * one prompt; any other browser ignores it.
   */
  requestOrigins(origins: string[], dataCollection?: string[]): Promise<boolean>;
  /**
   * Whether this build declares optional data collection in its own manifest,
   * which is Firefox's data consent system (ADR-048). Read from the manifest,
   * not from a browser name, and synchronous so a caller can decide inside a
   * click. Usage counts are off by default where this is true: ADR-063.
   */
  dataConsentDeclared(): boolean;
  /**
   * Whether the browser holds consent for these data collection categories.
   * True where no consent system is declared, and on a Firefox too old to
   * know the key, where the in-product switch is the only consent there is.
   */
  hasDataCollection(categories: string[]): Promise<boolean>;
  /**
   * Asks for data collection consent alone, with no host. Same rule as
   * `requestOrigins`: call it inside the click, before any await. Resolves
   * true with no prompt where no consent system is declared.
   */
  requestDataCollection(categories: string[]): Promise<boolean>;
  /** Gives the consent back. Best effort: a browser without the call does nothing. */
  removeDataCollection(categories: string[]): Promise<void>;
  /** The browser's interface language, such as `en` or `pt-BR`. */
  uiLocale(): string;
  /**
   * The page the browser opens after the extension is removed, T-729. Best
   * effort: a browser without the call, or one that refuses the address, is
   * left as it was.
   */
  setUninstallUrl(url: string): Promise<void>;
  isAllowedIncognitoAccess(): Promise<boolean>;
  download(request: DownloadRequest): Promise<number | null>;
  storageGet<T extends Record<string, unknown>>(defaults: T): Promise<T>;
  storageSet(values: Record<string, unknown>): Promise<void>;
  storageRemove(keys: string[]): Promise<void>;
  /** Every stored key. `storageGet` only returns the keys it was given. */
  storageGetAll(): Promise<Record<string, unknown>>;
  /** Bytes in use, or null when the browser does not report it. */
  storageBytesInUse(): Promise<number | null>;
  /** Fires when another page or the background changes stored data. */
  onStorageChanged(handler: (keys: string[]) => void): void;
  /**
   * Fires when a permission, a host or Firefox's data consent is taken back,
   * including from the browser's own add-on settings, where no stored value
   * changes. A browser without the event never calls it.
   */
  onPermissionsRemoved(handler: () => void): void;
  /**
   * The toolbar badge. `tone` colours it, because four characters cannot say
   * whether something worked: ADR-033.
   */
  setBadge(text: string, durationMs?: number, tone?: BadgeTone): Promise<void>;
  /**
   * The toolbar tooltip, which is where the sentence goes. The badge says that
   * something happened, this says what.
   */
  setActionTitle(title: string): Promise<void>;
  extensionUrl(path: string): string;
  /**
   * The browser's own cached icon for a page, as an address inside this
   * extension, or null where the browser has no such cache (ADR-055). Never a
   * remote address: AGENTS.md hard rule 3.
   */
  faviconUrl(pageUrl: string): string | null;
  /** A translated string. Synchronous, because the browser's own API is. */
  getMessage(key: string, subs?: string[]): string;
  /** The keyboard commands the browser knows about, with their current keys. */
  listCommands(): Promise<{ name: string; shortcut: string; description: string }[]>;
  /** Opens the extension's own options page, wherever the browser puts it. */
  openOptions(): Promise<void>;
  /**
   * Opens the browser's own page for changing extension keyboard shortcuts.
   * Resolves false where no API reaches it, and the caller says where it is.
   */
  openShortcutSettings(): Promise<boolean>;
  /** A page of this extension, by its path inside the package. */
  openExtensionPage(path: string): Promise<void>;
  /**
   * An address that is not ours: a store listing, a `mailto:`. Separate from
   * `openExtensionPage` because that one resolves its argument against the
   * extension's own origin, so handing it an absolute URL produces
   * `chrome-extension://<id>/https://...` and opens nothing: ADR-038.
   */
  openExternal(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  /**
   * Storage that lives only as long as this browser session. Null from
   * `sessionGet` where the browser has none, which the caller treats as unknown.
   */
  sessionGet(key: string): Promise<unknown>;
  sessionSet(values: Record<string, unknown>): Promise<void>;
  /** Whether right-click items can be added, and whether the tab strip is one of the places: ADR-069. */
  menuSupport(): { menus: boolean; tabContext: boolean };
  /** Replaces every item of this extension's with these. */
  menusReplace(items: MenuItem[]): Promise<void>;
  menusUpdate(id: string, props: { title?: string; checked?: boolean; visible?: boolean }): Promise<void>;
  alarmGet(name: string): Promise<AlarmInfo | null>;
  /** Replaces an alarm of the same name. */
  alarmCreate(name: string, when: { delayInMinutes?: number; periodInMinutes?: number }): Promise<void>;
  alarmClear(name: string): Promise<void>;
  /** Null when the list cannot be read, which without the permission it cannot. */
  recentlyClosed(): Promise<ClosedItem[] | null>;
  restoreClosed(sessionId: string): Promise<void>;
  /**
   * The sync data key, T-719. A non-extractable `CryptoKey` kept in IndexedDB
   * (database `tabspack-sync`, store `keys`), because `storage.local` can only
   * hold what JSON can, and a key that could be serialised could be read back
   * out as bytes. The raw key never exists outside WebCrypto: docs/SYNC.md
   * section 5. Null when nothing is stored under the id.
   */
  keyGet(id: string): Promise<CryptoKey | null>;
  keyPut(id: string, key: CryptoKey): Promise<void>;
  keyDelete(id: string): Promise<void>;
}
