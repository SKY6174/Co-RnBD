import type { PageId } from "@/lib/pages";

// One header for every page. Content files mark its place with <!--site-header-->.
// Row 1: logo, the staff work menu (filled after sign-in), 마이페이지 and the two highlighted actions.
// Row 2: the conference sections, the same for everyone. On narrow screens row 2 is replaced by a
// horizontally scrolling submenu of the home page's views (home-views.tsx shows one view at a time),
// and row 1 keeps compact 마이페이지 / 참가 신청 / 논문 투고 links.

type NavKey = "about" | "dates" | "program" | "visit" | "mypage" | "registration" | "submission";

type NavItem = { key: NavKey; label: string; href: string; homeAnchor?: boolean; className?: string };

const SECTION_NAV: NavItem[] = [
  { key: "about", label: "학회 소개", href: "#about", homeAnchor: true },
  { key: "dates", label: "주요 일정", href: "#important-dates", homeAnchor: true },
  { key: "program", label: "학술 프로그램", href: "./program.html" },
  { key: "visit", label: "참가 안내", href: "#visit", homeAnchor: true },
];

// Narrow-screen submenu: one chip per home page view. On other pages the chips open the home page
// at that view; 프로그램 opens the timetable page.
type SubnavItem = { view: string; label: string; anchor: string };
const MOBILE_SUBNAV: SubnavItem[] = [
  { view: "home", label: "홈", anchor: "#top" },
  { view: "dates", label: "주요 일정", anchor: "#important-dates" },
  { view: "about", label: "학회 소개", anchor: "#about" },
  { view: "themes", label: "발표 분야", anchor: "#themes" },
  { view: "program", label: "프로그램", anchor: "#program" },
  { view: "cfp", label: "논문 모집", anchor: "#cfp" },
  { view: "committee", label: "운영진", anchor: "#committee" },
  { view: "visit", label: "참가 안내", anchor: "#visit" },
];
const SUBNAV_CURRENT: Partial<Record<PageId, string>> = { program: "program", cfp: "cfp" };

function mobileSubnav(pageId: PageId): string {
  const isHome = pageId === "index";
  const links = MOBILE_SUBNAV.map((item) => {
    const href = isHome ? item.anchor : item.view === "program" ? "./program.html" : `./index.html${item.anchor}`;
    const current = isHome ? item.view === "home" : SUBNAV_CURRENT[pageId] === item.view;
    return `<a href="${href}" data-view="${item.view}"${current ? ' aria-current="page"' : ""}>${item.label}</a>`;
  }).join("");
  return `<nav class="mobile-subnav" aria-label="학술대회 메뉴"><div class="shell mobile-subnav-track">${links}</div></nav>`;
}

const MYPAGE_ICON = '<svg class="nav-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

const ACTION_NAV: NavItem[] = [
  { key: "mypage", label: "마이페이지", href: "./mypage.html", className: "nav-mypage" },
  { key: "registration", label: "참가 신청", href: "./registration.html", className: "nav-register" },
  { key: "submission", label: "논문 투고", href: "./submission.html", className: "nav-submit" },
];

const CURRENT_MAIN: Partial<Record<PageId, NavKey>> = {
  program: "program",
  mypage: "mypage",
  registration: "registration",
  submission: "submission",
};

// program.js shows these links only while the viewed edition is current (and the CFP only for 2026).
const MAIN_NAV_IDS: Partial<Record<PageId, Partial<Record<NavKey, string>>>> = {
  program: { registration: "program-registration-link", submission: "program-submission-link" },
};

// Pages with a sign-in form load the role menu even before a session is stored.
const AUTH_PAGES: PageId[] = ["submission", "mypage", "registration", "checkin"];

function navLinks(pageId: PageId, items: NavItem[]): string {
  const isHome = pageId === "index";
  const current = CURRENT_MAIN[pageId];
  const ids = MAIN_NAV_IDS[pageId] ?? {};
  return items.map((item) => {
    const href = item.homeAnchor && !isHome ? `./index.html${item.href}` : item.href;
    const attrs = [
      ids[item.key] ? `id="${ids[item.key]}"` : "",
      item.className ? `class="${item.className}"` : "",
      current === item.key ? 'aria-current="page"' : "",
    ].filter(Boolean).join(" ");
    const arrow = item.key === "submission" ? ' <span aria-hidden="true">↗</span>' : "";
    const label = item.key === "mypage" ? `${MYPAGE_ICON}<span class="nav-label">${item.label}</span>` : item.label;
    return `<a href="${href}"${attrs ? ` ${attrs}` : ""}${item.key === "mypage" ? ` aria-label="${item.label}"` : ""}>${label}${arrow}</a>`;
  }).join("");
}

// Filled by /legacy/role-nav.js after sign-in, for staff roles only.
function workMenu(pageId: PageId): string {
  const authPage = AUTH_PAGES.includes(pageId) ? " data-auth-page" : "";
  return `<div id="role-nav" class="work-menu"${authPage} hidden>`
    + `<button type="button" class="work-menu-toggle" aria-expanded="false" aria-controls="work-menu-panel">업무 메뉴 <span aria-hidden="true">▾</span></button>`
    + `<nav id="work-menu-panel" class="work-menu-panel" aria-label="업무 메뉴" hidden></nav></div>`;
}

export function siteHeader(pageId: PageId): string {
  const brandHref = pageId === "index" ? "#top" : "./index.html";
  const brandLabel = pageId === "index" ? "TVET Co-R&BD Conference 2026, 맨 위로" : "TVET Co-R&BD Conference 2026, 홈으로";
  return `<header class="site-header conference-header"><div class="shell header-inner">`
    + `<a class="brand" href="${brandHref}" aria-label="${brandLabel}"><span class="brand-logo" aria-hidden="true"><img src="./assets/t-vet-co-rbd-conference-logo.png" alt="" width="2920" height="706" /></span></a>`
    + `<div class="header-actions">${workMenu(pageId)}${navLinks(pageId, ACTION_NAV)}</div>`
    + `</div><nav id="primary-nav" class="primary-nav section-nav" aria-label="학회 안내 메뉴"><div class="shell section-nav-inner">`
    + navLinks(pageId, SECTION_NAV)
    + `</div></nav>${mobileSubnav(pageId)}</header>`;
}
