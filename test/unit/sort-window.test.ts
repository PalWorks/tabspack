// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { duplicatesToClose, planSort, siteOf, siteOfHost, type SortOptions, type SortTab } from "../../src/core/sort-window.js";

let next = 0;
function tabOf(url: string, extra: Partial<SortTab> = {}): SortTab {
  next += 1;
  return { id: next, index: next, url, title: extra.title ?? url, pinned: false, groupId: -1, active: false, audible: false, ...extra };
}
const BY_SITE: SortOptions = { mode: "site", insideSite: false, sortPinned: false, groupsByName: false, groupTitles: null };
const urls = (tabs: SortTab[], ids: number[]) => ids.map((id) => tabs.find((t) => t.id === id)!.url);

test("the site rule groups subdomains and knows country second levels and shared hosting", () => {
  assert.equal(siteOfHost("mail.google.com"), "google.com");
  assert.equal(siteOfHost("www.bbc.co.uk"), "bbc.co.uk");
  assert.equal(siteOfHost("abc.net.au"), "abc.net.au");
  assert.equal(siteOfHost("news.abc.net.au"), "abc.net.au");
  assert.equal(siteOfHost("alice.github.io"), "alice.github.io");
  assert.equal(siteOfHost("docs.alice.github.io"), "alice.github.io");
  assert.equal(siteOfHost("localhost"), "localhost");
  assert.equal(siteOfHost("192.168.1.10"), "192.168.1.10");
  assert.equal(siteOf("file:///home/a.html"), "file:");
  assert.equal(siteOf("chrome://settings"), "");
});

test("by site: sites together, subdomains near each other, browser pages last in their own order", () => {
  const tabs = [
    tabOf("https://drive.google.com/x"),
    tabOf("chrome://settings"),
    tabOf("https://ebay.com/b"),
    tabOf("https://mail.google.com/y"),
    tabOf("about:blank"),
    tabOf("https://ebay.com/a"),
  ];
  assert.deepEqual(urls(tabs, planSort(tabs, BY_SITE)), [
    "https://ebay.com/a",
    "https://ebay.com/b",
    "https://drive.google.com/x",
    "https://mail.google.com/y",
    "chrome://settings",
    "about:blank",
  ]);
});

test("sorting is stable: twice is the same as once", () => {
  const tabs = [tabOf("https://b.test/1"), tabOf("https://a.test/2"), tabOf("https://b.test/1"), tabOf("https://a.test/1")];
  const once = planSort(tabs, BY_SITE);
  const again = planSort(once.map((id, index) => ({ ...tabs.find((t) => t.id === id)!, index })), BY_SITE);
  assert.deepEqual(again, once);
});

test("keep my site order: sites in the order each first appears, tabs inside as they were", () => {
  const tabs = [tabOf("https://z.test/2"), tabOf("https://a.test/1"), tabOf("https://z.test/1"), tabOf("https://a.test/0")];
  const custom: SortOptions = { ...BY_SITE, mode: "custom" };
  assert.deepEqual(urls(tabs, planSort(tabs, custom)), ["https://z.test/2", "https://z.test/1", "https://a.test/1", "https://a.test/0"]);
  assert.deepEqual(urls(tabs, planSort(tabs, { ...custom, insideSite: true })), ["https://z.test/1", "https://z.test/2", "https://a.test/0", "https://a.test/1"]);
});

test("by title ignores case and orders numbers as numbers", () => {
  const tabs = [tabOf("https://x.test/a", { title: "item 10" }), tabOf("https://x.test/b", { title: "Item 9" })];
  assert.deepEqual(urls(tabs, planSort(tabs, { ...BY_SITE, mode: "title" })), ["https://x.test/b", "https://x.test/a"]);
});

test("pinned tabs stay put unless asked, and then sort only among themselves", () => {
  const tabs = [tabOf("https://z.test/", { pinned: true }), tabOf("https://a.test/", { pinned: true }), tabOf("https://m.test/")];
  assert.deepEqual(urls(tabs, planSort(tabs, BY_SITE)), ["https://z.test/", "https://a.test/", "https://m.test/"]);
  assert.deepEqual(urls(tabs, planSort(tabs, { ...BY_SITE, sortPinned: true })), ["https://a.test/", "https://z.test/", "https://m.test/"]);
});

test("groups keep their place and are sorted inside; by name they come first, numbers first", () => {
  const tabs = [
    tabOf("https://z.test/"),
    tabOf("https://y.test/", { groupId: 7 }),
    tabOf("https://b.test/", { groupId: 7 }),
    tabOf("https://c.test/"),
    tabOf("https://a.test/"),
    tabOf("https://q.test/", { groupId: 8 }),
  ];
  assert.deepEqual(urls(tabs, planSort(tabs, BY_SITE)), [
    "https://z.test/",
    "https://b.test/",
    "https://y.test/",
    "https://a.test/",
    "https://c.test/",
    "https://q.test/",
  ]);
  const titles = new Map([
    [7, "Work"],
    [8, "1. Reading"],
  ]);
  assert.deepEqual(urls(tabs, planSort(tabs, { ...BY_SITE, groupsByName: true, groupTitles: titles })), [
    "https://q.test/",
    "https://b.test/",
    "https://y.test/",
    "https://a.test/",
    "https://c.test/",
    "https://z.test/",
  ]);
});

test("duplicates: the left-most stays, protected copies are never closed, credentials and containers never", () => {
  const a1 = tabOf("https://dup.test/x");
  const a2 = tabOf("https://DUP.test/x");
  const b1 = tabOf("https://pin.test/");
  const b2 = tabOf("https://pin.test/", { pinned: true });
  const c1 = tabOf("https://user:pw@cred.test/");
  const c2 = tabOf("https://user:pw@cred.test/");
  const d1 = tabOf("https://box.test/", { cookieStoreId: "firefox-container-1" });
  const d2 = tabOf("https://box.test/", { cookieStoreId: "firefox-container-1" });
  const e1 = tabOf("https://q.test/?a=1");
  const e2 = tabOf("https://q.test/?a=2");
  assert.deepEqual(duplicatesToClose([a1, a2, b1, b2, c1, c2, d1, d2, e1, e2]).sort(), [a2.id, b1.id].sort());
});
