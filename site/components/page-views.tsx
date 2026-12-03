"use client";

import { useEffect } from "react";

// Long reading pages (CFP, privacy policy, terms) on narrow screens: elements marked
// data-page-view="key" (with data-view-label on the first one of each key) become views shown one
// at a time, chosen by a chip bar placed before the first view and by the URL hash. styles.css
// hides the other views only on narrow screens once <main> has .has-page-views; wide screens keep
// the full page and the hash only scrolls.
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

    const bar = document.createElement("nav");
    bar.className = "page-subnav";
    bar.setAttribute("aria-label", "이 페이지의 화면");
    bar.innerHTML = `<div class="page-subnav-track">${order.map((item) => `<a href="${anchorFor(item.key)}" data-view="${item.key}">${item.label}</a>`).join("")}</div>`;
    parts[0].before(bar);
    const chips = Array.from(bar.querySelectorAll<HTMLAnchorElement>("a"));

    const pagers = order.map((item, index) => {
      const last = parts.filter((part) => part.dataset.pageView === item.key).at(-1)!;
      const pager = document.createElement("nav");
      pager.className = "home-pager page-pager";
      pager.setAttribute("aria-label", "이전·다음 화면");
      const link = (target: number, rel: "prev" | "next") => `<a class="home-pager-${rel}" href="${anchorFor(order[target].key)}"><small>${rel === "prev" ? "← 이전" : "다음 →"}</small><strong>${order[target].label}</strong></a>`;
      pager.innerHTML = `<div>${index > 0 ? link(index - 1, "prev") : "<span></span>"}${index < order.length - 1 ? link(index + 1, "next") : ""}</div>`;
      last.append(pager);
      return pager;
    });

    function viewFor(hash: string): string | null {
      if (!hash || hash === "#") return null;
      let target: Element | null = null;
      try { target = document.querySelector(hash); } catch { return null; }
      return target?.closest<HTMLElement>("[data-page-view]")?.dataset.pageView ?? null;
    }

    function show(key: string, scroll: boolean) {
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
      if (key) show(key, true);
    }

    main.classList.add("has-page-views");
    const initial = viewFor(location.hash);
    show(initial ?? order[0].key, Boolean(initial));
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      main.classList.remove("has-page-views");
      parts.forEach((part) => part.classList.remove("is-active-view"));
      pagers.forEach((pager) => pager.remove());
      bar.remove();
    };
  }, []);

  return null;
}
