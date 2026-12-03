"use client";

import { useEffect } from "react";

// Opens and closes the shared header menu on narrow screens.
export function SiteMenu() {
  useEffect(() => {
    const menuToggle = document.querySelector<HTMLButtonElement>(".menu-toggle");
    const primaryNav = document.querySelector<HTMLElement>(".primary-nav");
    if (!menuToggle || !primaryNav) return;

    function setMenuOpen(isOpen: boolean) {
      menuToggle!.setAttribute("aria-expanded", String(isOpen));
      menuToggle!.setAttribute("aria-label", isOpen ? "메뉴 닫기" : "메뉴 열기");
      primaryNav!.classList.toggle("is-open", isOpen);
    }

    function onMenuClick() {
      setMenuOpen(menuToggle!.getAttribute("aria-expanded") !== "true");
    }

    function onNavigationClick(event: MouseEvent) {
      if (event.target instanceof Element && event.target.closest("a")) setMenuOpen(false);
    }

    function onDocumentKeydown(event: KeyboardEvent) {
      if (event.key === "Escape" && menuToggle!.getAttribute("aria-expanded") === "true") {
        setMenuOpen(false);
        menuToggle!.focus();
      }
    }

    menuToggle.addEventListener("click", onMenuClick);
    primaryNav.addEventListener("click", onNavigationClick);
    document.addEventListener("keydown", onDocumentKeydown);
    return () => {
      menuToggle.removeEventListener("click", onMenuClick);
      primaryNav.removeEventListener("click", onNavigationClick);
      document.removeEventListener("keydown", onDocumentKeydown);
    };
  }, []);

  return null;
}
