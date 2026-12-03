"use client";

import { useEffect } from "react";

// On narrow screens the home page shows one view at a time (styles.css hides the others once
// <main> has .has-views), chosen by the URL hash and the header submenu. Wide screens keep the
// single long page; the hash then only scrolls, as before.
const NARROW = "(max-width: 1000px)";

export function HomeViews() {
  useEffect(() => {
    const main = document.querySelector<HTMLElement>(".conference-home");
    const parts = Array.from(document.querySelectorAll<HTMLElement>("[data-home-view]"));
    const chips = Array.from(document.querySelectorAll<HTMLAnchorElement>(".mobile-subnav a[data-view]"));
    if (!main || !parts.length || !chips.length) return;
    const order = chips.map((chip) => chip.dataset.view!);
    const narrow = window.matchMedia(NARROW);

    // Previous / next links at the end of each view (shown on narrow screens only).
    const pagers = order.map((view, index) => {
      const last = parts.filter((part) => part.dataset.homeView === view).at(-1);
      if (!last) return null;
      const pager = document.createElement("nav");
      pager.className = "home-pager";
      pager.setAttribute("aria-label", "이전·다음 안내");
      const link = (target: number, rel: string) => {
        const chip = chips[target];
        return `<a class="home-pager-${rel}" href="${chip.getAttribute("href")}"><small>${rel === "prev" ? "← 이전" : "다음 →"}</small><strong>${chip.textContent}</strong></a>`;
      };
      pager.innerHTML = `<div class="shell">${index > 0 ? link(index - 1, "prev") : "<span></span>"}${index < order.length - 1 ? link(index + 1, "next") : ""}</div>`;
      last.append(pager);
      return pager;
    });

    function viewFor(hash: string): string | null {
      if (!hash || hash === "#") return "home";
      let target: Element | null = null;
      try { target = document.querySelector(hash); } catch { return null; }
      return target?.closest<HTMLElement>("[data-home-view]")?.dataset.homeView ?? null;
    }

    function show(view: string, scroll: boolean) {
      parts.forEach((part) => part.classList.toggle("is-active-view", part.dataset.homeView === view));
      chips.forEach((chip) => {
        if (chip.dataset.view === view) {
          chip.setAttribute("aria-current", "page");
          const track = chip.parentElement!;
          track.scrollTo({ left: chip.offsetLeft - (track.clientWidth - chip.offsetWidth) / 2, behavior: "smooth" });
        } else chip.removeAttribute("aria-current");
      });
      if (!scroll || !narrow.matches) return;
      const target = location.hash ? document.querySelector(location.hash) : null;
      const isViewTop = !target || target.matches("[data-home-view]");
      if (isViewTop) window.scrollTo({ top: 0 });
      else target.scrollIntoView();
    }

    function onHashChange() {
      const view = viewFor(location.hash);
      if (view) show(view, true);
    }

    main.classList.add("has-views");
    show(viewFor(location.hash) ?? "home", true);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      main.classList.remove("has-views");
      parts.forEach((part) => part.classList.remove("is-active-view"));
      pagers.forEach((pager) => pager?.remove());
    };
  }, []);

  return null;
}
