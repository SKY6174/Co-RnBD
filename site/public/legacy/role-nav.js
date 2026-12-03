// 로그인한 계정의 역할에 맞는 업무 메뉴를 공통 헤더 아래에 표시합니다.
// 메뉴는 이동 편의를 위한 것이며, 각 화면과 데이터의 권한은 페이지 스크립트와 RLS가 따로 확인합니다.
const nav = document.getElementById('role-nav');

const PAGES = {
  operations: ['./operations.html', '학회 운영 관리'],
  chair: ['./chair.html', '원고 심사 관리'],
  staff: ['./staff.html', '운영 현황'],
  registrationDesk: ['./registration-desk.html', '등록 확인'],
  checkinAdmin: ['./checkin-admin.html', '현장 QR'],
  documents: ['./document-admin.html', '증빙 발급 관리'],
  monitor: ['./monitor.html', '현황 모니터링'],
  committee: ['./mypage.html#committee-workspace', '위원회 업무'],
  sessionChair: ['./session-chair.html', '좌장 업무'],
  submission: ['./submission.html', '내 원고·심사'],
  presentation: ['./submission.html', '내 원고·발표'],
  registration: ['./registration.html', '참가 신청 확인'],
  mypage: ['./mypage.html', '마이페이지'],
};

const COMMITTEE_ROLES = ['co_chair', 'organizing_chair', 'organizing_member', 'program_chair', 'program_member'];
const PRESENTER_STATUSES = ['submitted', 'under_review', 'revision', 'accepted'];

function hasStoredSession() {
  try {
    return Object.keys(window.localStorage).some((key) => key.startsWith('sb-') && key.endsWith('-auth-token'));
  } catch {
    return false;
  }
}

function groupsFor({ staffRole, superAdmin, associateEditor, sessionChair, presenter, reviewer }) {
  const groups = [];
  if (staffRole === 'chair') {
    groups.push({ label: superAdmin ? '슈퍼 관리자' : '위원장', pages: ['operations', 'chair', 'staff', 'registrationDesk', 'checkinAdmin', 'documents', ...(superAdmin ? ['monitor'] : [])] });
  }
  if (COMMITTEE_ROLES.includes(staffRole) || associateEditor || sessionChair) {
    const pages = [];
    if (COMMITTEE_ROLES.includes(staffRole)) pages.push('committee', 'staff');
    if (associateEditor && staffRole !== 'chair') pages.push('chair');
    if (sessionChair) pages.push('sessionChair');
    groups.push({ label: '조직위원', pages });
  }
  if (staffRole === 'secretariat') groups.push({ label: '사무국', pages: ['staff', 'registrationDesk', 'checkinAdmin'] });
  groups.push({
    label: presenter ? '발표 참여자' : '일반 참여자',
    pages: [presenter ? 'presentation' : null, reviewer && !presenter ? 'submission' : null, 'registration', 'mypage'].filter(Boolean),
  });
  return groups;
}

function samePage(href) {
  const target = new URL(href, location.href);
  return target.pathname === location.pathname && (!target.hash || target.hash === location.hash);
}

function render(groups) {
  const seen = new Set();
  const inner = document.createElement('div');
  inner.className = 'shell work-nav-inner';
  groups.forEach((group) => {
    const links = group.pages.filter((key) => !seen.has(PAGES[key][0]));
    if (!links.length) return;
    const label = document.createElement('span');
    label.className = 'work-nav-label';
    label.textContent = group.label;
    inner.append(label);
    links.forEach((key) => {
      const [href, text] = PAGES[key];
      seen.add(href);
      const link = document.createElement('a');
      link.href = href;
      link.textContent = text;
      if (samePage(href)) link.setAttribute('aria-current', 'page');
      inner.append(link);
    });
  });
  nav.replaceChildren(inner);
  nav.hidden = false;
}

async function loadRoles(client, user) {
  const { currentEdition } = await import('./conference-client.js');
  const edition = await currentEdition(client);
  const [access, ownRole, committee, chairs, papers, reviews] = await Promise.all([
    client.rpc('staff_my_access', { p_year: edition.year }),
    client.from('staff_roles').select('role,is_super_admin').eq('user_id', user.id).maybeSingle(),
    client.from('review_committee').select('committee_role,active,edition_year').eq('user_id', user.id),
    client.from('session_chairs').select('session_id').eq('user_id', user.id).limit(1),
    client.from('papers').select('id').eq('owner_id', user.id).eq('edition_year', edition.year)
      .in('status', PRESENTER_STATUSES).limit(1),
    client.from('reviews').select('id').eq('reviewer_id', user.id).limit(1),
  ]);
  const staffRole = access.data?.[0]?.staff_role || null;
  return {
    staffRole,
    superAdmin: staffRole === 'chair' && ownRole.data?.role === 'chair' && Boolean(ownRole.data?.is_super_admin),
    associateEditor: (committee.data || []).some((row) => row.active && row.committee_role === 'associate_editor' && row.edition_year === edition.year),
    sessionChair: Boolean(chairs.data?.length),
    presenter: Boolean(papers.data?.length),
    reviewer: Boolean(reviews.data?.length),
  };
}

async function start() {
  if (!nav) return;
  // 로그인 기록이 없는 방문자에게는 데이터 연결을 불러오지 않습니다(로그인 화면이 있는 페이지는 예외).
  if (!hasStoredSession() && !nav.hasAttribute('data-auth-page')) return;
  try {
    const { conferenceClient } = await import('./conference-client.js');
    const client = await conferenceClient();
    let generation = 0;
    let shownUserId = null;
    const refresh = async (user) => {
      if ((user?.id || null) === shownUserId) return;
      const ticket = ++generation;
      shownUserId = user?.id || null;
      if (!user) { nav.hidden = true; nav.replaceChildren(); return; }
      const roles = await loadRoles(client, user);
      if (ticket === generation) render(groupsFor(roles));
    };
    const { data } = await client.auth.getUser();
    await refresh(data?.user || null);
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') refresh(session?.user || null).catch(() => {});
    });
    window.addEventListener('hashchange', () => {
      nav.querySelectorAll('a').forEach((link) => {
        if (samePage(link.getAttribute('href'))) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      });
    });
  } catch {
    nav.hidden = true;
  }
}

start();
