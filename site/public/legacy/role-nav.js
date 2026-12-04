// 운영진(슈퍼 관리자·위원장, 조직위원, 사무국)에게만 공통 헤더 첫 줄에 '업무 메뉴'를 표시합니다.
// 일반·발표 참여자는 헤더의 마이페이지·참가 신청·논문 투고로 충분하므로 표시하지 않습니다.
// 메뉴는 이동 편의를 위한 것이며, 각 화면과 데이터의 권한은 페이지 스크립트와 RLS가 따로 확인합니다.
const nav = document.getElementById('role-nav');
const toggle = nav?.querySelector('.work-menu-toggle');
const panel = nav?.querySelector('.work-menu-panel');

const PAGES = {
  operations: ['./operations.html', '학회 운영 관리'],
  chair: ['./chair.html', '원고 심사 관리'],
  staff: ['./staff.html', '운영 현황'],
  members: ['./staff.html#members', '회원 가입 현황'],
  registrationDesk: ['./registration-desk.html', '등록 확인'],
  checkinAdmin: ['./checkin-admin.html', '현장 QR'],
  checkinScan: ['./checkin-scan.html', 'QR 스캔'],
  documents: ['./document-admin.html', '증빙 발급 관리'],
  monitor: ['./monitor.html', '현황 모니터링'],
  committee: ['./mypage.html#committee-workspace', '위원회 업무'],
  sessionChair: ['./session-chair.html', '좌장 업무'],
};

const COMMITTEE_ROLES = ['co_chair', 'organizing_chair', 'organizing_member', 'program_chair', 'program_member'];

function hasStoredSession() {
  try {
    return Object.keys(window.localStorage).some((key) => key.startsWith('sb-') && key.endsWith('-auth-token'));
  } catch {
    return false;
  }
}

function groupsFor({ staffRole, superAdmin, associateEditor, sessionChair }) {
  const groups = [];
  if (staffRole === 'chair') {
    groups.push({ label: superAdmin ? '슈퍼 관리자' : '위원장', pages: [
      'operations', 'chair', 'staff', ...(superAdmin ? ['members'] : []),
      'registrationDesk', 'checkinAdmin', 'checkinScan', 'documents', ...(superAdmin ? ['monitor'] : []),
    ] });
  }
  if (COMMITTEE_ROLES.includes(staffRole) || associateEditor || sessionChair) {
    const pages = [];
    if (COMMITTEE_ROLES.includes(staffRole)) pages.push('committee', 'staff');
    if (associateEditor && staffRole !== 'chair') pages.push('chair');
    if (sessionChair) pages.push('sessionChair');
    groups.push({ label: '조직위원', pages });
  }
  if (staffRole === 'secretariat') groups.push({ label: '사무국', pages: ['staff', 'registrationDesk', 'checkinAdmin', 'checkinScan'] });
  return groups;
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
  const seen = new Set();
  const sections = [];
  groups.forEach((group) => {
    const links = group.pages.filter((key) => !seen.has(PAGES[key][0]));
    if (!links.length) return;
    const section = document.createElement('div');
    section.className = 'work-menu-group';
    const label = document.createElement('p');
    label.className = 'work-menu-label';
    label.textContent = group.label;
    section.append(label);
    links.forEach((key) => {
      const [href, text] = PAGES[key];
      seen.add(href);
      const link = document.createElement('a');
      link.href = href;
      link.textContent = text;
      section.append(link);
    });
    sections.push(section);
  });
  if (!sections.length) { hide(); return; }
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
  const { currentEdition } = await import('./conference-client.js');
  const edition = await currentEdition(client);
  const [access, ownRole, committee, chairs] = await Promise.all([
    client.rpc('staff_my_access', { p_year: edition.year }),
    client.from('staff_roles').select('role,is_super_admin').eq('user_id', user.id).maybeSingle(),
    client.from('review_committee').select('committee_role,active,edition_year').eq('user_id', user.id),
    client.from('session_chairs').select('session_id').eq('user_id', user.id).limit(1),
  ]);
  const staffRole = access.data?.[0]?.staff_role || null;
  return {
    staffRole,
    superAdmin: staffRole === 'chair' && ownRole.data?.role === 'chair' && Boolean(ownRole.data?.is_super_admin),
    associateEditor: (committee.data || []).some((row) => row.active && row.committee_role === 'associate_editor' && row.edition_year === edition.year),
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
      if (!user) { hide(); return; }
      const roles = await loadRoles(client, user);
      if (ticket === generation) render(groupsFor(roles));
    };
    const { data } = await client.auth.getUser();
    await refresh(data?.user || null);
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') refresh(session?.user || null).catch(() => {});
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
