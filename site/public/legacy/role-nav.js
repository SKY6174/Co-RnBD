// 운영진(슈퍼 관리자·관리자·위원장, 조직위원, 사무국)에게만 공통 헤더 첫 줄에 '업무 메뉴'를 표시합니다.
// 일반·발표 참여자는 헤더의 마이페이지·참가 신청·논문 투고로 충분하므로 표시하지 않습니다.
// 메뉴는 이동 편의를 위한 것이며, 각 화면과 데이터의 권한은 페이지 스크립트와 RLS가 따로 확인합니다.
const nav = document.getElementById('role-nav');
const toggle = nav?.querySelector('.work-menu-toggle');
const panel = nav?.querySelector('.work-menu-panel');

const PAGES = {
  operations: ['./operations.html', '학회 운영 관리'],
  chair: ['./chair.html', '원고 심사 관리'],
  permissions: ['./operations.html#permission-management', '권한 설정'],
  staff: ['./staff.html', '운영 현황'],
  committee: ['./mypage.html#committee-workspace', '위원회 업무'],
  sessionChair: ['./session-chair.html', '좌장 업무'],
  siteMap: ['./site-map.html', '사이트맵'],
};

const COMMITTEE_ROLES = {
  co_chair: '공동위원장', organizing_chair: '조직위원장', organizing_member: '조직위원',
  program_chair: '학술위원장', program_member: '학술위원',
};
const sitemap = document.getElementById('work-sitemap');
const sitemapLinks = document.getElementById('work-sitemap-links');
const sitemapStatus = document.getElementById('work-sitemap-status');
const sitemapLogin = document.getElementById('work-sitemap-login');

function hasStoredSession() {
  try {
    return Object.keys(window.localStorage).some((key) => key.startsWith('sb-') && key.endsWith('-auth-token'));
  } catch {
    return false;
  }
}

function groupsFor({ staffRole, superAdmin, deskRole, sessionChair }) {
  const groups = [];
  if (staffRole === 'chair') {
    groups.push({ label: superAdmin ? '슈퍼 관리자' : '위원장', pages: ['operations', 'chair', 'staff', ...(superAdmin ? ['permissions'] : [])] });
  } else if (staffRole === 'admin') {
    groups.push({ label: '관리자', pages: ['operations', 'chair', 'staff'] });
  } else if (staffRole === 'secretariat') {
    groups.push({ label: '사무국', pages: ['staff', ...(deskRole ? ['chair'] : [])] });
  } else if (staffRole || deskRole) {
    const pages = [];
    if (Object.hasOwn(COMMITTEE_ROLES, staffRole)) pages.push('committee');
    if (deskRole) pages.push('chair');
    if (staffRole) pages.push('staff');
    groups.push({ label: COMMITTEE_ROLES[staffRole] || '분야 담당 학술위원', pages });
  }
  if (sessionChair) groups.push({ label: '세션 운영', pages: staffRole ? ['sessionChair'] : ['sessionChair', 'staff'] });
  return groups;
}

function subpagesFor({ staffRole, superAdmin, deskRole }) {
  const hasPool = (staffRole === 'admin' && !deskRole) || ['chair', 'co_chair', 'program_chair'].includes(deskRole);
  const delegated = staffRole === 'admin';
  const handlesRegistrations = superAdmin || delegated || staffRole === 'secretariat';
  const academicLists = [
    ['./staff.html#submissions', '접수·판정 통계'],
    ['./staff.html#reviewers', '심사위원 활동'],
  ];
  return {
    operations: [
      ['./operations.html#paper-management', '접수·심사 단계 설정'],
      ['./operations.html#registration-management', '참가 신청 설정'],
      ['./document-admin.html', '증빙 발급 관리'],
      ['./operations.html#program-management', '프로그램·좌장 설정'],
      ['./operations.html#announcement-management', '공지 메일'],
      ...(delegated ? [] : [
        ['./operations.html#staff-management', '위원회·권한 설정'],
        ['./operations.html#edition-management', '연도·아카이브'],
      ]),
    ],
    chair: [
      ['./chair.html#overview', '심사 현황'],
      ['./chair.html#submissions', '접수 원고'],
      ...(hasPool ? [['./chair.html#reviewers', '심사위원 풀']] : []),
      ['./chair.html#presentations', '발표 편성'],
      ...(hasPool && staffRole ? academicLists : []),
    ],
    staff: [
      ...(staffRole ? [
        ['./staff.html#registrations', handlesRegistrations ? '등록 현황(등록 확인)' : '등록 현황'],
        ['./staff.html#members', '회원가입 현황'],
        ['./staff.html#committee', '위원회 현황'],
      ] : []),
      ['./staff.html#session_chairs', '좌장 현황'],
      ['./staff.html#session_attendance', '세션 참석 현황'],
      ...(staffRole && !hasPool ? academicLists : []),
      ...(superAdmin || delegated ? [['./monitor.html', '참가·투고 종합 모니터링']] : []),
    ],
  };
}

function pageLink([href, text]) {
  const link = document.createElement('a');
  link.href = href;
  link.textContent = text;
  return link;
}

function renderSitemap(groups, roles) {
  if (!sitemap) return;
  const subpages = roles ? subpagesFor(roles) : {};
  sitemapLinks.replaceChildren(...groups.flatMap(({ pages }) => pages.map((key) => {
    const card = document.createElement('div');
    card.className = 'operations-card site-map-card';
    const heading = document.createElement('h3');
    heading.append(pageLink(PAGES[key]));
    card.append(heading);
    if (subpages[key]?.length) {
      const list = document.createElement('ul');
      subpages[key].forEach((page) => {
        const item = document.createElement('li');
        item.append(pageLink(page));
        list.append(item);
      });
      card.append(list);
    }
    return card;
  })));
  sitemap.hidden = !groups.length;
  sitemapStatus.hidden = Boolean(groups.length);
  sitemapStatus.textContent = roles
    ? '현재 계정에서 열 수 있는 운영진 업무 메뉴가 없습니다.'
    : '운영진 계정으로 로그인하면 담당 업무와 하위 메뉴가 표시됩니다.';
  sitemapLogin.hidden = Boolean(roles);
}

function updateCurrentLink() {
  const pathname = location.pathname.replace(/\.html$/, '');
  const pageLinks = [...panel.querySelectorAll('a')].filter((link) => link.pathname.replace(/\.html$/, '') === pathname);
  const currentLink = pageLinks.find((link) => link.hash === location.hash) || pageLinks.find((link) => !link.hash);
  panel.querySelector('[aria-current="page"]')?.removeAttribute('aria-current');
  currentLink?.setAttribute('aria-current', 'page');
}

function setOpen(open) {
  toggle.setAttribute('aria-expanded', String(open));
  panel.hidden = !open;
}

function hide() {
  setOpen(false);
  panel.replaceChildren();
  nav.hidden = true;
}

function render(groups) {
  if (!groups.length) { hide(); return; }
  const sections = [...groups, { pages: ['siteMap'] }].map((group) => {
    const section = document.createElement('div');
    section.className = 'work-menu-group';
    if (group.label) {
      const label = document.createElement('p');
      label.className = 'work-menu-label';
      label.textContent = group.label;
      section.append(label);
    }
    section.append(...group.pages.map((key) => pageLink(PAGES[key])));
    return section;
  });
  setOpen(false);
  panel.replaceChildren(...sections);
  updateCurrentLink();
  nav.hidden = false;
}

function bindMenu() {
  toggle.addEventListener('click', () => setOpen(panel.hidden));
  panel.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('a')) setOpen(false);
  });
  document.addEventListener('click', (event) => {
    if (!panel.hidden && event.target instanceof Node && !nav.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) { setOpen(false); toggle.focus(); }
  });
}

async function loadRoles(client, user) {
  const { currentEdition, operationsRole } = await import('./conference-client.js');
  const edition = await currentEdition(client);
  const [access, role, desk, chairs] = await Promise.all([
    client.rpc('staff_my_access', { p_year: edition.year }),
    operationsRole(client, user.id),
    client.rpc('review_desk_role'),
    client.from('session_chairs').select('session_id').eq('user_id', user.id).limit(1),
  ]);
  const staffRole = access.data?.[0]?.staff_role || null;
  return {
    staffRole: staffRole === 'secretariat' && role === 'admin' ? 'admin' : staffRole,
    superAdmin: staffRole === 'chair' && role === 'super_admin',
    deskRole: desk.data,
    sessionChair: Boolean(chairs.data?.length),
  };
}

async function start() {
  if (!nav || !toggle || !panel) return;
  // 로그인 기록이 없는 방문자에게는 데이터 연결을 불러오지 않습니다(로그인 화면이 있는 페이지는 예외).
  if (!hasStoredSession() && !nav.hasAttribute('data-auth-page')) return;
  try {
    const { conferenceClient } = await import('./conference-client.js');
    const client = await conferenceClient();
    bindMenu();
    let generation = 0;
    let shownUserId = null;
    const refresh = async (user) => {
      if ((user?.id || null) === shownUserId) return;
      const ticket = ++generation;
      shownUserId = user?.id || null;
      hide();
      renderSitemap([], null);
      if (!user) return;
      const roles = await loadRoles(client, user);
      if (ticket !== generation) return;
      const groups = groupsFor(roles);
      render(groups);
      renderSitemap(groups, roles);
    };
    const { data } = await client.auth.getUser();
    await refresh(data?.user || null);
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
        setTimeout(() => refresh(session?.user || null).catch(() => {}), 0);
      }
    });
    window.addEventListener('hashchange', updateCurrentLink);
  } catch {
    hide();
  }
}

start();

// Narrow-screen submenu: bring the current page's chip into view.
const currentChip = document.querySelector('.mobile-subnav a[aria-current="page"]');
if (currentChip) {
  const track = currentChip.parentElement;
  track.scrollLeft = currentChip.offsetLeft - (track.clientWidth - currentChip.offsetWidth) / 2;
}
