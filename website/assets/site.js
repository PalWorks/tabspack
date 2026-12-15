/*
 * Everything this site needs from JavaScript, which is not much.
 *
 * The navigation, every link and all of the content work with scripting turned
 * off. This adds the small mobile menu, and since T-728 (ADR-063) the cookie
 * choice for Google Analytics: nothing from Google loads until a visitor
 * presses Accept, and Reject is remembered just as well. See /cookies/.
 */
(() => {
  const toggle = document.querySelector(".nav-toggle");
  const links = document.querySelector(".nav-links");
  if (!toggle || !links) return;

  const small = window.matchMedia("(max-width: 880px)");
  const apply = () => {
    if (small.matches) {
      links.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
    } else {
      links.hidden = false;
    }
  };
  apply();
  small.addEventListener("change", apply);

  toggle.addEventListener("click", () => {
    const open = links.hidden;
    links.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  });

  links.addEventListener("click", (event) => {
    if (small.matches && event.target.closest("a")) apply();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && small.matches && !links.hidden) {
      apply();
      toggle.focus();
    }
  });
})();

/*
 * Google Analytics, only after Accept. Consent Mode v2 starts with everything
 * denied; the tag itself is not even requested until the visitor accepts, so
 * a visitor who rejects, or who never answers, sends Google nothing at all.
 * Advertising storage and signals stay denied either way: this site runs no
 * ads. The choice is kept in this browser's localStorage, which is not a
 * cookie and is never sent anywhere.
 */
(() => {
  const MEASUREMENT_ID = "G-DYV9JWXYMP";
  const TAG = "https://www.googletagmanager.com/gtag/js?id=";
  const KEY = "tabspack-consent";

  window.dataLayer = window.dataLayer || [];
  function gtag() {
    window.dataLayer.push(arguments);
  }
  gtag("consent", "default", {
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
    analytics_storage: "denied",
  });

  const read = () => {
    try {
      return window.localStorage.getItem(KEY);
    } catch {
      return null;
    }
  };
  const write = (value) => {
    try {
      window.localStorage.setItem(KEY, value);
    } catch {
      /* private mode: the banner simply asks again next time */
    }
  };

  let loaded = false;
  const load = () => {
    if (loaded) return;
    loaded = true;
    gtag("consent", "update", { analytics_storage: "granted" });
    const script = document.createElement("script");
    script.async = true;
    script.src = TAG + MEASUREMENT_ID;
    document.head.appendChild(script);
    gtag("js", new Date());
    gtag("config", MEASUREMENT_ID);
  };

  /** Google's own cookies, removed when a visitor who had accepted changes their mind. */
  const forget = () => {
    const host = window.location.hostname;
    for (const name of document.cookie.split(";").map((part) => part.split("=")[0].trim())) {
      if (!/^_ga/.test(name)) continue;
      for (const domain of ["", `; domain=${host}`, `; domain=.${host}`]) {
        document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${domain}`;
      }
    }
  };

  const cookieLink = document.querySelector(".foot a[href$='cookies/']");
  let banner = null;

  const close = () => {
    if (!banner) return;
    banner.remove();
    banner = null;
    document.body.style.paddingBottom = "";
  };

  const choose = (value) => {
    const before = read();
    write(value);
    close();
    if (value === "granted") {
      load();
      return;
    }
    gtag("consent", "update", { analytics_storage: "denied" });
    if (before === "granted" || loaded) {
      forget();
      // The tag cannot be unloaded from a running page; a fresh page has none.
      window.location.reload();
    }
  };

  const open = () => {
    if (banner) {
      banner.querySelector("button")?.focus();
      return;
    }
    banner = document.createElement("section");
    banner.className = "consent";
    banner.setAttribute("aria-labelledby", "consent-title");
    const title = document.createElement("h2");
    title.id = "consent-title";
    title.className = "consent-title";
    title.textContent = "Count your visit?";
    const text = document.createElement("p");
    text.className = "consent-text";
    text.append("With your OK, Google Analytics sets cookies to count visits to this site. Nothing loads unless you accept. ");
    if (cookieLink) {
      const more = document.createElement("a");
      more.href = cookieLink.getAttribute("href");
      more.textContent = "Cookie notice";
      text.append(more);
    }
    const actions = document.createElement("div");
    actions.className = "consent-actions";
    for (const [value, label] of [
      ["denied", "Reject"],
      ["granted", "Accept"],
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-ghost consent-btn";
      button.textContent = label;
      button.addEventListener("click", () => choose(value));
      actions.append(button);
    }
    banner.append(title, text, actions);
    document.body.append(banner);
    // Room under the page, so the card never hides the end of it.
    document.body.style.paddingBottom = `${banner.offsetHeight + 24}px`;
  };

  const choice = read();
  // T-729: a page someone reaches on the way out asks one thing only, so no banner there,
  // and no tag either: its address carries the installation number, which Google must not see.
  const quiet = document.querySelector("[data-no-consent-banner]") !== null;
  if (quiet) {
    // Nothing loads here, whatever was chosen elsewhere on the site.
  } else if (choice === "granted") load();
  else if (choice !== "denied") open();

  // The footer's Cookie choice reopens the banner, so a choice can always be changed.
  const reopen = document.querySelector("[data-consent-open]");
  if (reopen) {
    reopen.closest("li")?.removeAttribute("hidden");
    reopen.addEventListener("click", () => {
      open();
      banner?.querySelector("button")?.focus();
    });
  }
})();
