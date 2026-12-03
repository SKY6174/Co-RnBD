import type { PageId } from "@/lib/pages";

// One header for every page. Content files mark its place with <!--site-header-->.
// The first five items are sections of the home page; the last two are highlighted actions.

type NavKey = "about" | "dates" | "program" | "cfp" | "visit" | "mypage" | "registration" | "submission";

type NavItem = { key: NavKey; label: string; href: string; homeAnchor?: boolean; className?: string };

const MAIN_NAV: NavItem[] = [
  { key: "about", label: "학회 소개", href: "#about", homeAnchor: true },
  { key: "dates", label: "주요 일정", href: "#important-dates", homeAnchor: true },
  { key: "program", label: "학술 프로그램", href: "./program.html" },
  { key: "cfp", label: "논문 모집", href: "./cfp.html" },
  { key: "visit", label: "참가 안내", href: "#visit", homeAnchor: true },
  { key: "mypage", label: "마이페이지", href: "./mypage.html" },
  { key: "registration", label: "참가 신청", href: "./registration.html", className: "nav-register" },
  { key: "submission", label: "논문 투고", href: "./submission.html", className: "nav-submit" },
];

const CURRENT_MAIN: Partial<Record<PageId, NavKey>> = {
  program: "program",
  cfp: "cfp",
  mypage: "mypage",
  registration: "registration",
  submission: "submission",
};

// program.js shows these links only while the viewed edition is current (and the CFP only for 2026).
const MAIN_NAV_IDS: Partial<Record<PageId, Partial<Record<NavKey, string>>>> = {
  program: { cfp: "program-cfp-link", registration: "program-registration-link", submission: "program-submission-link" },
};

// Pages with a sign-in form load the role menu even before a session is stored.
const AUTH_PAGES: PageId[] = ["submission", "mypage", "registration", "checkin"];

function mainNav(pageId: PageId): string {
  const isHome = pageId === "index";
  const current = CURRENT_MAIN[pageId];
  const ids = MAIN_NAV_IDS[pageId] ?? {};
  return MAIN_NAV.map((item) => {
    const href = item.homeAnchor && !isHome ? `./index.html${item.href}` : item.href;
    const attrs = [
      ids[item.key] ? `id="${ids[item.key]}"` : "",
      item.className ? `class="${item.className}"` : "",
      current === item.key ? 'aria-current="page"' : "",
    ].filter(Boolean).join(" ");
    const arrow = item.key === "submission" ? ' <span aria-hidden="true">↗</span>' : "";
    return `<a href="${href}"${attrs ? ` ${attrs}` : ""}>${item.label}${arrow}</a>`;
  }).join("");
}

// Filled by /legacy/role-nav.js after sign-in, according to the account's roles.
function roleNav(pageId: PageId): string {
  const authPage = AUTH_PAGES.includes(pageId) ? " data-auth-page" : "";
  return `<nav id="role-nav" class="work-nav" aria-label="내 업무 메뉴"${authPage} hidden></nav>`;
}

export function siteHeader(pageId: PageId): string {
  const brandHref = pageId === "index" ? "#top" : "./index.html";
  const brandLabel = pageId === "index" ? "TVET Co-R&BD Conference 2026, 맨 위로" : "TVET Co-R&BD Conference 2026, 홈으로";
  return `<header class="site-header conference-header"><div class="shell header-inner">`
    + `<a class="brand" href="${brandHref}" aria-label="${brandLabel}"><span class="brand-logo" aria-hidden="true"><img src="./assets/t-vet-co-rbd-conference-logo.png" alt="" width="2920" height="706" /></span></a>`
    + `<button class="menu-toggle" type="button" aria-expanded="false" aria-controls="primary-nav" aria-label="메뉴 열기"><span></span><span></span><span></span></button>`
    + `<nav id="primary-nav" class="primary-nav" aria-label="주 메뉴">${mainNav(pageId)}</nav>`
    + `</div></header>${roleNav(pageId)}`;
}
