"use client";

import { useEffect } from "react";

// Long pages (CFP, privacy policy, terms, registration, my page, submission) on narrow screens:
// elements marked data-page-view="key" (with data-view-label on the first one of each key) become
// views shown one at a time, chosen by a chip bar placed before the first view and by the URL hash.
// styles.css hides the other views only on narrow screens once <main> has .has-page-views; wide
// screens keep the full page and the hash only scrolls. A view whose parts are all inside a
// [hidden] element (signed-out workspace, a role-only card) loses its chip; with fewer than two
// views left the page is shown whole.
const NARROW = "(max-width: 1000px)";

export function PageViews() {
  useEffect(() => {
    const main = document.querySelector<HTMLElement>("main");
    const parts = Array.from(document.querySelectorAll<HTMLElement>("[data-page-view]"));
    if (!main || parts.length < 2) return;
    const order: { key: string; label: string }[] = [];
    parts.forEach((part) => {
      const key = part.dataset.pageView!;
      if (!order.some((item) => item.key === key)) order.push({ key, label: part.dataset.viewLabel || key });
    });
    const narrow = window.matchMedia(NARROW);
    const anchorFor = (key: string) => `#${parts.find((part) => part.dataset.pageView === key && part.id)?.id ?? ""}`;
    const isAvailable = (key: string) => parts.some((part) => part.dataset.pageView === key && !part.closest("[hidden]"));

    const bar = document.createElement("nav");
    bar.className = "page-subnav";
    bar.setAttribute("aria-label", "이 페이지의 화면");
    bar.innerHTML = `<div class="page-subnav-track">${order.map((item) => `<a href="${anchorFor(item.key)}" data-view="${item.key}">${item.label}</a>`).join("")}</div>`;
    parts[0].before(bar);
    const chips = Array.from(bar.querySelectorAll<HTMLAnchorElement>("a"));

    const pagers = order.map((item) => {
      const last = parts.filter((part) => part.dataset.pageView === item.key).at(-1)!;
      const pager = document.createElement("nav");
      pager.className = "home-pager page-pager";
      pager.setAttribute("aria-label", "이전·다음 화면");
      last.append(pager);
      return pager;
    });

    let current = order[0].key;
    let availableKey = "";
    let chosen = false;

    // Chips and previous/next links follow the views that are currently available.
    function sync() {
      const available = order.filter((item) => isAvailable(item.key));
      // Each view's previous/next links sit at the end of its last visible part.
      order.forEach((item, index) => {
        const host = parts.filter((part) => part.dataset.pageView === item.key && !part.closest("[hidden]")).at(-1);
        if (host && pagers[index].parentElement !== host) host.append(pagers[index]);
      });
      const signature = available.map((item) => item.key).join(" ");
      if (signature === availableKey) return;
      availableKey = signature;
      const enabled = available.length >= 2;
      main!.classList.toggle("has-page-views", enabled);
      bar.hidden = !enabled;
      chips.forEach((chip) => { chip.hidden = !available.some((item) => item.key === chip.dataset.view); });
      const link = (target: { key: string; label: string }, rel: "prev" | "next") => `<a class="home-pager-${rel}" href="${anchorFor(target.key)}"><small>${rel === "prev" ? "← 이전" : "다음 →"}</small><strong>${target.label}</strong></a>`;
      order.forEach((item, index) => {
        const at = available.findIndex((entry) => entry.key === item.key);
        pagers[index].innerHTML = at < 0 ? "" : `<div>${at > 0 ? link(available[at - 1], "prev") : "<span></span>"}${at < available.length - 1 ? link(available[at + 1], "next") : ""}</div>`;
      });
      // Until the reader picks a view, keep the first available one (e.g. the workspace once it loads).
      if (enabled && (!chosen || !available.some((item) => item.key === current))) show(available[0].key, false);
    }

    function viewFor(hash: string): string | null {
      if (!hash || hash === "#") return null;
      let target: Element | null = null;
      try { target = document.querySelector(hash); } catch { return null; }
      return target?.closest<HTMLElement>("[data-page-view]")?.dataset.pageView ?? null;
    }

    function show(key: string, scroll: boolean) {
      current = key;
      parts.forEach((part) => part.classList.toggle("is-active-view", part.dataset.pageView === key));
      chips.forEach((chip) => {
        if (chip.dataset.view === key) {
          chip.setAttribute("aria-current", "true");
          const track = chip.parentElement!;
          track.scrollTo({ left: chip.offsetLeft - (track.clientWidth - chip.offsetWidth) / 2, behavior: "smooth" });
        } else chip.removeAttribute("aria-current");
      });
      if (!scroll || !narrow.matches) return;
      const header = document.querySelector<HTMLElement>(".site-header")?.offsetHeight ?? 0;
      const target = location.hash ? document.querySelector<HTMLElement>(location.hash) : null;
      const deep = target && !target.matches("[data-page-view]") && target.closest("[data-page-view]");
      const anchor = deep ? target : bar;
      window.scrollTo({ top: Math.max(0, anchor.getBoundingClientRect().top + window.scrollY - header - 8) });
    }

    function onHashChange() {
      const key = viewFor(location.hash);
      if (key) { chosen = true; show(key, true); }
    }

    const initial = viewFor(location.hash);
    chosen = Boolean(initial);
    show(initial ?? order[0].key, Boolean(initial));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(main, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
    window.addEventListener("hashchange", onHashChange);
    return () => {
      observer.disconnect();
      window.removeEventListener("hashchange", onHashChange);
      main.classList.remove("has-page-views");
      parts.forEach((part) => part.classList.remove("is-active-view"));
      pagers.forEach((pager) => pager.remove());
      bar.remove();
    };
  }, []);

  return null;
}
