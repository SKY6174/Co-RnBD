"use client";

import { useEffect } from "react";

// Long pages on narrow screens: elements marked data-page-view="key" (with data-view-label on the
// first one of each key) become views shown one at a time, chosen by a chip bar and by the URL
// hash. styles.css hides the other views only on narrow screens once <main> has .has-page-views;
// wide screens keep the full page and the hash only scrolls.
// - The chip bar is built before the first view, unless the page already has a jump menu marked
//   nav[data-page-subnav]; its links then serve as the chips and set the order.
// - Otherwise views follow document order; data-view-order (a number on the labelled part) moves one.
// - A view whose parts are all inside a [hidden] element (signed-out workspace, a role-only card,
//   a closed detail screen) loses its chip; with fewer than two views left the page is shown whole
//   and the reader's last choice is forgotten.
const NARROW = "(max-width: 1000px)";

type View = { key: string; label: string; rank: number };

export function PageViews() {
  useEffect(() => {
    const main = document.querySelector<HTMLElement>("main");
    // An element listing several keys (data-page-view="a b") is a shared container shown with any of
    // them; views, their order, chips and pagers come from the single-key parts.
    const all = Array.from(document.querySelectorAll<HTMLElement>("[data-page-view]"));
    const keysOf = (part: HTMLElement) => part.dataset.pageView!.trim().split(/\s+/);
    const parts = all.filter((part) => keysOf(part).length === 1);
    if (!main || parts.length < 2) return;
    const narrow = window.matchMedia(NARROW);

    function viewFor(hash: string): string | null {
      if (!hash || hash === "#") return null;
      let target: Element | null = null;
      try { target = document.querySelector(hash); } catch { return null; }
      const part = target?.closest<HTMLElement>("[data-page-view]");
      return part ? keysOf(part)[0] : null;
    }

    const existing = document.querySelector<HTMLElement>("nav[data-page-subnav]");
    const linkKeys = existing ? Array.from(existing.querySelectorAll<HTMLAnchorElement>("a[href^='#']")).map((link) => viewFor(link.hash)) : [];
    const order: View[] = [];
    parts.forEach((part, index) => {
      const key = part.dataset.pageView!;
      const known = order.find((item) => item.key === key);
      const rank = existing ? linkKeys.indexOf(key) : Number(part.dataset.viewOrder ?? index);
      if (!known) order.push({ key, label: part.dataset.viewLabel || key, rank });
      else if (part.dataset.viewLabel) Object.assign(known, { label: part.dataset.viewLabel, rank: existing ? known.rank : Number(part.dataset.viewOrder ?? known.rank) });
    });
    order.sort((a, b) => a.rank - b.rank);
    const anchorFor = (key: string) => `#${parts.find((part) => part.dataset.pageView === key && part.id)?.id ?? ""}`;
    const isAvailable = (key: string) => parts.some((part) => part.dataset.pageView === key && !part.closest("[hidden]"));

    let bar: HTMLElement;
    let chips: HTMLAnchorElement[];
    if (existing) {
      bar = existing;
      chips = Array.from(existing.querySelectorAll<HTMLAnchorElement>("a[href^='#']"));
      chips.forEach((chip, index) => { if (linkKeys[index]) chip.dataset.view = linkKeys[index]!; });
    } else {
      bar = document.createElement("nav");
      bar.className = "page-subnav";
      bar.setAttribute("aria-label", "이 페이지의 화면");
      bar.innerHTML = `<div class="page-subnav-track">${order.map((item) => `<a href="${anchorFor(item.key)}" data-view="${item.key}">${item.label}</a>`).join("")}</div>`;
      all[0].before(bar);
      chips = Array.from(bar.querySelectorAll<HTMLAnchorElement>("a"));
    }

    const pagers = order.map(() => {
      const pager = document.createElement("nav");
      pager.className = "home-pager page-pager";
      pager.setAttribute("aria-label", "이전·다음 화면");
      return pager;
    });

    let current = order[0].key;
    let availableKey: string | null = null;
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
      if (!existing) bar.hidden = !enabled;
      if (!enabled) chosen = false;
      chips.forEach((chip) => { if (chip.dataset.view) chip.hidden = !available.some((item) => item.key === chip.dataset.view); });
      const link = (target: View, rel: "prev" | "next") => `<a class="home-pager-${rel}" href="${anchorFor(target.key)}"><small>${rel === "prev" ? "← 이전" : "다음 →"}</small><strong>${target.label}</strong></a>`;
      order.forEach((item, index) => {
        const at = available.findIndex((entry) => entry.key === item.key);
        pagers[index].innerHTML = at < 0 ? "" : `<div>${at > 0 ? link(available[at - 1], "prev") : "<span></span>"}${at < available.length - 1 ? link(available[at + 1], "next") : ""}</div>`;
      });
      // Until the reader picks a view, keep the first available one (e.g. the workspace once it loads).
      if (enabled && (!chosen || !available.some((item) => item.key === current))) show(available[0].key, false);
    }

    function show(key: string, scroll: boolean) {
      current = key;
      all.forEach((part) => part.classList.toggle("is-active-view", keysOf(part).includes(key)));
      chips.forEach((chip) => {
        if (chip.dataset.view === key) {
          chip.setAttribute("aria-current", "true");
          const track = chip.parentElement!;
          if (track.scrollWidth > track.clientWidth) track.scrollTo({ left: chip.offsetLeft - (track.clientWidth - chip.offsetWidth) / 2, behavior: "smooth" });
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

    // A link to the hash already in the URL fires no hashchange (e.g. the same chip after opening
    // another record), so handle that case directly.
    function onClick(event: MouseEvent) {
      const link = (event.target as Element | null)?.closest<HTMLAnchorElement>("a[href^='#']");
      if (!link || link.hash !== location.hash) return;
      const key = viewFor(link.hash);
      if (key) { chosen = true; show(key, true); }
    }

    const initial = viewFor(location.hash);
    chosen = Boolean(initial);
    show(initial ?? order[0].key, Boolean(initial));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(main, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
    window.addEventListener("hashchange", onHashChange);
    main.addEventListener("click", onClick);
    return () => {
      observer.disconnect();
      window.removeEventListener("hashchange", onHashChange);
      main.removeEventListener("click", onClick);
      main.classList.remove("has-page-views");
      all.forEach((part) => part.classList.remove("is-active-view"));
      pagers.forEach((pager) => pager.remove());
      chips.forEach((chip) => { chip.hidden = false; chip.removeAttribute("aria-current"); });
      if (!existing) bar.remove();
    };
  }, []);

  return null;
}
