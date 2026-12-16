// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The background.
 *
 * It reports what this browser can do when the extension is installed, runs
 * the keyboard commands, and since M9 keeps the recovery copy and the
 * automatic snapshots, which have to happen when no TabsPack page is open.
 * Since T-719 it also uploads this device's sync record when tabs change, and
 * since T-723 it reads this device's sync inbox every 5 minutes. Since T-728
 * it sends the anonymous usage counts, batched, while that switch is on
 * (ADR-063). Since T-729 it keeps the uninstall page's address current
 * (ADR-064). It still holds no state, because the browser terminates it when idle: what it
 * knows between wakes is in storage. It answers no messages, because nothing
 * sends any. See docs/ARCHITECTURE.md section 7.
 *
 * Every listener is registered here, at the top level, synchronously. A
 * listener added later misses the event that woke the worker.
 */
import { events, realAdapter } from "../core/adapter/index.js";
import { ANALYTICS_KEY } from "../core/analytics.js";
import { capabilityNotices, describeCapabilities } from "../core/capabilities.js";
import { runCommand } from "./commands.js";
import * as analytics from "./analytics.js";
import * as durability from "./durability.js";
import * as opened from "./opened.js";
import * as sleep from "./sleep.js";
import * as sleepMenu from "./sleep-menu.js";
import * as sync from "./sync.js";
import * as uninstall from "./uninstall.js";

events.onInstalled((reason) => {
  // An unhandled rejection in a worker is a log line nobody sees.
  report(reason).catch((error: unknown) => console.error("[TabsPack] startup report failed:", error));
  // An install or an update is also a new session as far as the worker can
  // tell, and a browser that loads the build after it has started sends no
  // onStartup at all: ADR-048.
  durability
    .onSettingsChanged(realAdapter)
    .then(() => durability.onStartup(realAdapter))
    .catch(logFailure("start"));
  // ADR-055: tabs already open when TabsPack arrives are noted as "at least".
  opened.onSession(realAdapter, false).catch(logFailure("opened note"));
  // T-723: the inbox alarm, for a device already signed in before the update.
  sync.onStart(realAdapter).catch(logFailure("sync inbox alarm"));
  // T-728: anonymous usage counts, which do nothing at all while switched off.
  analytics.onInstalled(realAdapter, reason).catch(logFailure("usage counts"));
  // T-729: the page the browser opens if TabsPack is removed.
  uninstall.onStart(realAdapter, reason).catch(logFailure("uninstall page"));
  // ADR-068: the auto sleep alarm, when the person has turned it on, and the right-click items (ADR-069).
  sleep.onStart(realAdapter).catch(logFailure("auto sleep"));
  sleepMenu.installMenu(realAdapter).catch(logFailure("sleep menu"));
});

events.onStartup(() => {
  durability.onStartup(realAdapter).catch(logFailure("startup"));
  opened.onSession(realAdapter, true).catch(logFailure("opened note"));
  sync.onStart(realAdapter).catch(logFailure("sync inbox alarm"));
  analytics.onStart(realAdapter).catch(logFailure("usage counts"));
  uninstall.onStart(realAdapter).catch(logFailure("uninstall page"));
  sleep.onStart(realAdapter).catch(logFailure("auto sleep"));
  sleepMenu.installMenu(realAdapter).catch(logFailure("sleep menu"));
});

events.onTabCreated((tab) => {
  opened.onTabCreated(realAdapter, tab).catch(logFailure("opened note"));
});

events.onTabRemoved((tabId, windowClosing) => {
  opened.onTabRemoved(realAdapter, tabId, windowClosing).catch(logFailure("opened note"));
  sleep.onTabRemoved(realAdapter, tabId).catch(logFailure("auto sleep"));
});

// ADR-068: when the person leaves a tab is when it starts to be unused.
events.onTabActivated((tabId, windowId) => {
  sleep.onTabActivated(realAdapter, tabId, windowId).catch(logFailure("auto sleep"));
  sleepMenu.refreshMenu(realAdapter).catch(logFailure("sleep menu"));
});

events.onWindowFocusChanged((windowId) => {
  if (windowId >= 0) sleepMenu.refreshMenu(realAdapter).catch(logFailure("sleep menu"));
});

events.onMenuShown((target) => {
  sleepMenu.refreshMenu(realAdapter, target).catch(logFailure("sleep menu"));
});

events.onMenuClicked((id, checked, target) => {
  void (async () => {
    try {
      const outcome = await sleepMenu.onMenuClicked(realAdapter, id, checked, target);
      if (!outcome) return;
      await realAdapter.setBadge(badgeFor(outcome.tabs), 4000, "success");
      await realAdapter.setActionTitle(outcome.detail);
    } catch (error) {
      await realAdapter.setBadge("!", 6000, "failure");
      console.error(`[TabsPack] menu ${id} failed:`, error);
    }
  })();
});

events.onTabReplaced((added, removed) => {
  sleep.onTabReplaced(realAdapter, added, removed).catch(logFailure("auto sleep"));
});

events.onGroupCollapsed((groupId, collapsed) => {
  sleep.onGroupCollapsed(realAdapter, groupId, collapsed).catch(logFailure("auto sleep"));
});

events.onTabsChanged((change) => {
  durability.onTabsChanged(realAdapter, change).catch(logFailure("tab change"));
  // T-719. Its own alarm, so a storm of tab events costs one upload decision.
  sync.onTabsChanged(realAdapter, change).catch(logFailure("sync schedule"));
});

events.onAlarm((name) => {
  if (name === sleep.ALARM_SLEEP || name === sleep.ALARM_SLEEP_GROUPS) {
    sleep
      .onAlarm(realAdapter, name)
      .then((detail) => console.info(`[TabsPack] ${detail}`))
      .catch(logFailure(name));
    return;
  }
  if (name === analytics.ALARM_FLUSH || name === analytics.ALARM_DAILY) {
    analytics
      .onAlarm(realAdapter, name)
      .then((detail) => console.info(`[TabsPack] ${detail}`))
      .catch(logFailure(name));
    return;
  }
  if (name === sync.ALARM_INBOX) {
    sync
      .onInboxAlarm(realAdapter)
      .then((detail) => console.info(`[TabsPack] ${detail}`))
      .catch(logFailure(name));
    return;
  }
  if (name === sync.ALARM_SYNC) {
    opened
      .refresh(realAdapter)
      .catch(() => undefined)
      .then(() => sync.onAlarm(realAdapter))
      .then((detail) => console.info(`[TabsPack] ${detail}`))
      .catch(logFailure(name));
    return;
  }
  opened
    .refresh(realAdapter)
    .catch(() => undefined)
    .then(() => durability.onAlarm(realAdapter, name))
    .then((detail) => console.info(`[TabsPack] ${detail}`))
    .catch(logFailure(name));
});

realAdapter.onStorageChanged((keys) => {
  if (keys.includes("settings")) {
    durability.onSettingsChanged(realAdapter).catch(logFailure("alarms"));
    sleep.onSettingsChanged(realAdapter).catch(logFailure("auto sleep"));
  }
  if (keys.includes(ANALYTICS_KEY)) analytics.onSwitchChanged(realAdapter).catch(logFailure("usage counts"));
  uninstall.onStorageChanged(realAdapter, keys).catch(logFailure("uninstall page"));
});

// T-729: consent taken back in the browser's own settings changes no storage.
realAdapter.onPermissionsRemoved(() => {
  uninstall.onPermissionsRemoved(realAdapter).catch(logFailure("uninstall page"));
});

function logFailure(what: string): (error: unknown) => void {
  return (error) => console.error(`[TabsPack] ${what} failed:`, error);
}

/**
 * A keyboard command is the one place the worker does real work, and there is
 * no page open to report into, so the toolbar is the whole interface: a colour
 * and a count on the badge, and the sentence in the tooltip. The detail still
 * goes to the log for anyone who opens the worker: ADR-033.
 */
events.onCommand((command) => {
  void (async () => {
    // Bounded, so a worker killed mid command cannot leave a badge behind.
    await realAdapter.setBadge("…", 120_000, "working").catch(() => undefined);
    try {
      const outcome = await runCommand(realAdapter, command);
      await realAdapter.setBadge(badgeFor(outcome.tabs), 4000, "success");
      await realAdapter.setActionTitle(outcome.detail);
      console.info(`[TabsPack] ${command}: ${outcome.detail}`);
    } catch (error) {
      await realAdapter.setBadge("!", 6000, "failure");
      await realAdapter.setActionTitle(realAdapter.getMessage("badgeExportFailed"));
      console.error(`[TabsPack] ${command} failed:`, error);
    }
  })();
});

function badgeFor(tabs: number): string {
  if (tabs <= 0) return "0";
  return tabs < 100 ? String(tabs) : "99+";
}

/** T-004: the probe reports a capability table on whichever engine is running. */
async function report(reason: string | undefined): Promise<void> {
  const platform = await realAdapter.platform();
  const caps = await realAdapter.capabilities();
  console.info(
    `[TabsPack] ${reason ?? "startup"} on ${platform.browser} ${platform.browserVersion} (${platform.os}), extension ${platform.extensionVersion}\n${describeCapabilities(caps)}`,
  );
  for (const notice of capabilityNotices(caps)) {
    console.info(`[TabsPack] ${notice.id}: ${notice.message}`);
  }
}
