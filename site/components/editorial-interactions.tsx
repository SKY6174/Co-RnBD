"use client";

import { useEffect } from "react";

type PublicConfig = { url?: string; publishableKey?: string };
type CurrentEdition = { year?: number };

type EditorialInteractionsProps = { redirectToCurrentEdition?: boolean };

export function EditorialInteractions({ redirectToCurrentEdition: shouldRedirect = true }: EditorialInteractionsProps) {
  useEffect(() => {
    const dayTabs = Array.from(document.querySelectorAll<HTMLButtonElement>(".day-tab"));
    const controller = new AbortController();

    function activateDayTab(activeTab: HTMLButtonElement, focusTab = false) {
      dayTabs.forEach((tab) => {
        const isActive = tab === activeTab;
        const panelId = tab.getAttribute("aria-controls");
        const panel = panelId ? document.getElementById(panelId) : null;
        tab.classList.toggle("active", isActive);
        tab.setAttribute("aria-selected", String(isActive));
        tab.tabIndex = isActive ? 0 : -1;
        if (panel) panel.hidden = !isActive;
      });
      if (focusTab) activeTab.focus();
    }

    const tabCleanups = dayTabs.map((tab, index) => {
      const onClick = () => activateDayTab(tab);
      const onKeydown = (event: KeyboardEvent) => {
        let nextIndex = index;
        if (event.key === "ArrowRight") nextIndex = (index + 1) % dayTabs.length;
        else if (event.key === "ArrowLeft") nextIndex = (index - 1 + dayTabs.length) % dayTabs.length;
        else if (event.key === "Home") nextIndex = 0;
        else if (event.key === "End") nextIndex = dayTabs.length - 1;
        else return;
        event.preventDefault();
        activateDayTab(dayTabs[nextIndex], true);
      };
      tab.addEventListener("click", onClick);
      tab.addEventListener("keydown", onKeydown);
      return () => {
        tab.removeEventListener("click", onClick);
        tab.removeEventListener("keydown", onKeydown);
      };
    });


    async function redirectToCurrentEdition() {
      try {
        const configResponse = await fetch("/api/config", { signal: controller.signal });
        if (!configResponse.ok) return;
        const config: PublicConfig = await configResponse.json();
        if (!config.url || !config.publishableKey) return;
        const editionResponse = await fetch(
          config.url + "/rest/v1/conference_editions?status=eq.current&select=year",
          {
            headers: {
              apikey: config.publishableKey,
              Authorization: "Bearer " + config.publishableKey,
            },
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (!editionResponse.ok) return;
        const editions: CurrentEdition[] = await editionResponse.json();
        if (editions[0]?.year && editions[0].year > 2026) {
          window.location.replace("/edition.html");
        }
      } catch {
        // The editorial 2026 pages remain available when the data service is offline.
      }
    }

    // Open the day named in the URL (e.g. program.html#day-two-tab from the home page summary).
    const linkedTab = dayTabs.find((tab) => `#${tab.id}` === window.location.hash);
    if (linkedTab) activateDayTab(linkedTab);

    if (shouldRedirect) void redirectToCurrentEdition();

    return () => {
      controller.abort();
      tabCleanups.forEach((cleanup) => cleanup());
    };
  }, [shouldRedirect]);

  return null;
}
