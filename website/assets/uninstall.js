/* SPDX-License-Identifier: AGPL-3.0-only */
/*
 * The uninstall page, T-729 and ADR-064. The browser opens this page after
 * TabsPack is removed, with rough details in the address (see
 * `src/core/uninstall.ts`). This sends the answer to TabsPack's own relay and
 * nowhere else. `scripts/check-site.mjs` fails the build if any other remote
 * address appears here.
 */
(() => {
  "use strict";
  const RELAY = "https://tabspack-support.palworks.ai/v1/feedback/uninstall";
  const form = document.getElementById("uf");
  if (!form) return;

  // Only the keys the address may carry; the relay checks every value again.
  const query = new URLSearchParams(window.location.search);
  const ctx = {};
  for (const key of ["v", "b", "l", "d", "a", "s", "c"]) {
    const value = query.get(key);
    if (value && value.length <= 40) ctx[key] = value;
  }
  // Read once, then out of the address bar, so nothing else on the page, a
  // bookmark or a shared link carries the installation number.
  if (window.location.search) window.history.replaceState(null, "", window.location.pathname);

  const post = (url, body) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
      credentials: "omit",
    });

  // The opening is counted only when usage counts were on, which `c` means.
  if (ctx.c) post(`${RELAY}/opened`, { ctx }).catch(() => undefined);

  const reasonError = document.getElementById("uf-reason-error");
  const emailError = document.getElementById("uf-email-error");
  const sendError = document.getElementById("uf-send-error");
  const email = document.getElementById("uf-email");
  const button = form.querySelector(".uf-send");

  const show = (node, on) => {
    node.hidden = !on;
  };

  form.addEventListener("change", () => show(reasonError, false));
  email.addEventListener("input", () => {
    show(emailError, false);
    email.removeAttribute("aria-invalid");
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    show(sendError, false);
    const data = new FormData(form);
    const reason = String(data.get("reason") || "");
    const comment = String(data.get("comment") || "").trim();
    const address = String(data.get("email") || "").trim();
    let ok = true;
    if (!reason && !comment) {
      show(reasonError, true);
      form.querySelector('input[name="reason"]').focus();
      ok = false;
    }
    if (address && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      show(emailError, true);
      email.setAttribute("aria-invalid", "true");
      if (ok) email.focus();
      ok = false;
    }
    if (!ok) return;

    // Busy without changing size: the label stays, the button is only disabled.
    button.setAttribute("aria-disabled", "true");
    button.disabled = true;
    try {
      const response = await post(RELAY, { reason, comment, email: address, ctx, website: String(data.get("website") || "") });
      if (!response.ok) throw new Error(String(response.status));
      form.hidden = true;
      const done = document.getElementById("uf-done");
      const help = document.getElementById("uf-help");
      help.hidden = !(["restore_wrong", "sync_broken", "hard_to_use"].includes(reason) && !address);
      done.hidden = false;
      done.focus();
    } catch {
      // Nothing typed is lost: the form stays as it was.
      show(sendError, true);
    } finally {
      button.removeAttribute("aria-disabled");
      button.disabled = false;
    }
  });
})();
