import { portalSession, operationsContacts, conferenceClient, escapeHtml, requireData } from './conference-client.js';
import { clearRosterExport, configureRosterExports, exportTime, setRosterExport, setWorkbookExport } from './roster-export.js';

const $ = (selector) => document.querySelector(selector);
const REGISTRATION_STATES = { applied: '확인 대기', confirmed: '참가 확정', cancelled: '취소됨' };
const PAPER_STATES = { draft: '초안', submitted: '접수', under_review: '심사 중', revision: '수정 요청', accepted: '채택', rejected: '반려', withdrawn: '철회' };
const CATEGORIES = { student: '학생·졸업생', faculty: '교원·연구자', industry: '기업·기관', other: '기타', presenter: '논문·사례 발표자' };
const TRACKS = {
  master_eng: '전문기술석사 (공학 분야)',
  master_sci: '전문기술석사 (자연과학 분야)',
  industry_joint: '산학공동기술개발과제',
  convergence_etc: '기타 산학융합과제',
  applied: '전문기술석사 응용연구',
  industry: '산학공동기술개발과제 성과발표',
  convergence: '산업융합기술',
  education: 'TVET 정책·교육연구',
};
const LEGACY_TRACK_MAP = {
  applied: 'master_eng',
  industry: 'industry_joint',
  convergence: 'convergence_etc',
  education: 'convergence_etc',
};
const ACTIVE_TRACKS = Object.entries(TRACKS).filter(([key]) => !LEGACY_TRACK_MAP[key]);
const PRESENTATIONS = { oral: '구두', poster: '포스터', demo: '데모' };
const ORAL_TARGET = 20;
const POSTER_TARGET = 30;
const TOTAL_TARGET = ORAL_TARGET + POSTER_TARGET;
const SESSIONS = {
  oral_1: 'Oral Session 1',
  oral_2: 'Oral Session 2',
  oral_3: 'Oral Session 3',
  poster_1: 'Poster Session 1',
};
const PAGE_SIZE = 500;
let client;
let edition;
let delegated = false;
let registrations = [];
let papers = [];
let report = null;
let request = 0;

const presentation = (row) => row.final_presentation || row.preferred_presentation;
const presentationName = (row) => PRESENTATIONS[presentation(row)] || presentation(row);
const registrationColumns = [
  ['이름', 16, (r) => r.person.full_name || '이름 미입력'],
  ['소속', 26, (r) => r.person.affiliation || '미입력'],
  ['이메일', 34, (r) => r.person.email || '미입력'],
  ['참가 구분', 22, (r) => CATEGORIES[r.category] || r.category, Object.values(CATEGORIES)],
  ['참가일', 28, (r) => (r.attendance_days || []).join(', ')],
  ['상태', 16, (r) => REGISTRATION_STATES[r.status] || r.status, Object.values(REGISTRATION_STATES)],
  ['신청 일시(KST)', 22, (r) => exportTime(r.created_at), 'time'],
  ['체크인(KST)', 22, (r) => exportTime(r.checked_in_at), 'time'],
];
// Build after start() removes the draft option for delegated administrators.
const submissionColumns = () => [
  ['연번', 10, (r) => r.receipt_no, 'number'], // Blank for a draft.
  ['접수번호', 15, (r) => r.id.slice(0, 8).toUpperCase()],
  ['제목', 56, (r) => r.title || '제목 미입력'],
  ['모집 분야', 36, (r) => TRACKS[r.track] || r.track, ACTIVE_TRACKS.map(([, label]) => label)],
  ['상태', 16, (r) => PAPER_STATES[r.status] || r.status, Object.values(PAPER_STATES)],
  ['발표 형식', 15, presentationName, Object.values(PRESENTATIONS)],
  ['희망·확정', 15, (r) => r.final_presentation ? '확정' : r.preferred_presentation ? '희망' : '', ['희망', '확정']],
  ['배정 세션', 22, (r) => SESSIONS[r.assigned_session] || r.assigned_session, Object.values(SESSIONS)],
  ['연락 담당자', 18, (r) => r.contact_name || '미입력'],
  ['이메일', 34, (r) => r.contact_email || '이메일 미입력'],
  ['작성 일시(KST)', 22, (r) => exportTime(r.created_at), 'time'],
  ['제출 일시(KST)', 22, (r) => exportTime(r.submitted_at), 'time'],
];
const summaryColumns = [
  ['구분', 24, (r) => r[0], ['참가신청', '논문 투고', '원고 상태', '발표 편성', '참가일별 예정', '참가일별 확정', '참가 구분', '심사 진행 단계', '모집 분야']],
  ['항목', 38, (r) => r[1]],
  ['값', 14, (r) => r[2], 'number'],
  ['단위', 12, (r) => r[3], ['명', '편', '%']],
];

function clearExports() {
  report = null;
  for (const id of ['#monitor-export', '#monitor-registration-export', '#monitor-paper-export']) {
    clearRosterExport($(id));
  }
}

function updateExports() {
  if (!report?.registrations || !report.papers) return;
  const attendees = report.registrations;
  const submissions = report.papers;
  const paperColumns = submissionColumns();
  const sheets = [
    { title: '전체 집계', columns: summaryColumns, rows: [...report.overview, ...report.attendance, ...report.submissions] },
    { title: '참가신청', columns: registrationColumns, rows: attendees },
    { title: '논문 투고', columns: paperColumns, rows: submissions },
  ];
  setRosterExport($('#monitor-registration-export'), '참가신청', edition.year, registrationColumns, attendees);
  setRosterExport($('#monitor-paper-export'), '논문 투고', edition.year, paperColumns, submissions);
  setWorkbookExport($('#monitor-export'), '참가·투고 종합 모니터링', edition.year, sheets,
    `참가 ${attendees.length}건 · 투고 ${submissions.length}건`, attendees.length > 0 || submissions.length > 0);
}

function notice(value, error = false) {
  $('#monitor-message').textContent = value;
  $('#monitor-message').classList.toggle('error', error);
}

function dateTime(value) {
  return value ? new Intl.DateTimeFormat('ko-KR', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul',
  }).format(new Date(value)) : '기록 없음';
}

async function allRows(table, columns, year) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const query = delegated && table === 'papers' ? client.rpc('admin_paper_overview') : client.from(table).select(columns);
    const page = requireData(await query
      .eq('edition_year', year).order('created_at', { ascending: false }).order(table === 'papers' ? 'id' : 'user_id')
      .range(offset, offset + PAGE_SIZE - 1));
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

async function registrationProfiles(rows) {
  const ids = [...new Set(rows.map((row) => row.user_id))];
  const profiles = [];
  for (let offset = 0; offset < ids.length; offset += 200) {
    profiles.push(...requireData(await operationsContacts(client, delegated, ids.slice(offset, offset + 200))));
  }
  return new Map(profiles.map((profile) => [profile.user_id, profile]));
}

const percent = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

function meter(value, max, tone = '') {
  const width = max ? Math.min(100, (value / max) * 100) : 0;
  return `<span class="monitor-meter${tone ? ` ${tone}` : ''}" aria-hidden="true"><i style="width:${width.toFixed(1)}%"></i></span>`;
}

function kpi(label, value, detail, bar = '') {
  return `<div class="monitor-kpi"><span class="monitor-kpi-label">${label}</span><strong>${value}</strong>${bar}<span class="monitor-kpi-detail">${detail}</span></div>`;
}

function statButton(target, value, label, number, total, tone) {
  const active = $(target).value === value;
  return `<button type="button" class="monitor-stat" data-tone="${tone}" data-target="${target}" data-value="${value}" aria-pressed="${active}">
    <strong>${number}</strong><span>${label}</span>${meter(number, total)}</button>`;
}

function bars(items, max, unit, empty) {
  return items.length ? items.map(([label, value, tone, detail, ownMax]) => `<div class="monitor-bar">
    <div class="monitor-bar-label"><span>${escapeHtml(label)}</span><strong>${value}${unit}${detail ? `<small>${detail}</small>` : ''}</strong></div>
    ${meter(value, ownMax ?? max, tone)}</div>`).join('') : `<p class="monitor-insight-empty">${empty}</p>`;
}

function renderOverview() {
  const regCount = (key) => registrations.filter((row) => row.status === key).length;
  const applied = regCount('applied');
  const confirmed = regCount('confirmed');
  const active = applied + confirmed;
  const checkedIn = registrations.filter((row) => row.checked_in_at).length;
  const paperCount = (key) => papers.filter((row) => row.status === key).length;
  const submitted = papers.length - paperCount('draft');
  const reviewing = paperCount('submitted') + paperCount('under_review');
  const accepted = papers.filter((row) => row.status === 'accepted');
  const oral = accepted.filter((row) => presentation(row) === 'oral').length;
  const poster = accepted.filter((row) => presentation(row) === 'poster').length;
  $('#monitor-overview').innerHTML = [
    kpi('참가 예정 인원', `${active}<small>명</small>`, `확정 ${confirmed} · 확인 대기 ${applied}`),
    kpi('참가 확정률', `${percent(confirmed, active)}<small>%</small>`, `체크인 ${checkedIn}명`, meter(confirmed, active, 'lime')),
    kpi('제출된 원고', `${submitted}<small>편</small>`, `심사 대기·진행 ${reviewing}` + (delegated ? '' : ` · 초안 ${paperCount('draft')}`)),
    kpi(`채택 / 편성 목표 ${TOTAL_TARGET}`, `${accepted.length}<small>편</small>`, `구두 ${oral}/${ORAL_TARGET} · 포스터 ${poster}/${POSTER_TARGET}`, meter(oral + poster, TOTAL_TARGET, 'lime')),
  ].join('');
  $('#monitor-paper-targets').innerHTML = bars([
    ['구두 발표 (Oral 1–3)', oral, oral >= ORAL_TARGET ? 'lime' : '', ` / ${ORAL_TARGET}`, ORAL_TARGET],
    ['포스터 (Poster 1)', poster, poster >= POSTER_TARGET ? 'lime' : '', ` / ${POSTER_TARGET}`, POSTER_TARGET],
  ], 1, '편', '');
  $('#monitor-jump-registration').textContent = registrations.length;
  $('#monitor-jump-papers').textContent = papers.length;
  return [
    ['참가신청', '전체 신청', registrations.length, '명'],
    ['참가신청', '참가 예정 인원', active, '명'],
    ['참가신청', '참가 확정률', percent(confirmed, active), '%'],
    ...Object.entries(REGISTRATION_STATES).map(([key, label]) => ['참가신청', label, regCount(key), '명']),
    ['참가신청', '체크인', checkedIn, '명'],
    ['논문 투고', '전체 원고', papers.length, '편'],
    ['논문 투고', '제출된 원고', submitted, '편'],
    ['논문 투고', '심사 대기·진행', reviewing, '편'],
    ...Object.entries(PAPER_STATES).map(([key, label]) => ['원고 상태', label, paperCount(key), '편']),
    ['발표 편성', '전체 목표', TOTAL_TARGET, '편'],
    ['발표 편성', '구두 목표', ORAL_TARGET, '편'], ['발표 편성', '구두 채택', oral, '편'],
    ['발표 편성', '포스터 목표', POSTER_TARGET, '편'], ['발표 편성', '포스터 채택', poster, '편'],
  ];
}

function renderRegistrations() {
  if (!report) return;
  const search = $('#monitor-registration-search').value.trim().toLocaleLowerCase();
  const status = $('#monitor-registration-status').value;
  const category = $('#monitor-registration-category').value;
  const day = $('#monitor-registration-day').value;
  const visible = registrations.filter((row) => {
    const person = row.person;
    const matches = [person.full_name, person.affiliation, person.email]
      .some((value) => String(value || '').toLocaleLowerCase().includes(search));
    const statusMatch = status === 'all' || (status === 'checked_in' ? Boolean(row.checked_in_at) : row.status === status);
    return matches && statusMatch
      && (category === 'all' || row.category === category)
      && (day === 'all' || row.attendance_days?.includes(day));
  });
  const total = registrations.length;
  const count = (key) => registrations.filter((row) => row.status === key).length;
  const target = '#monitor-registration-status';
  $('#monitor-registration-stats').innerHTML = [
    statButton(target, 'all', '전체 신청', total, total, 'all'),
    statButton(target, 'applied', '확인 대기', count('applied'), total, 'applied'),
    statButton(target, 'confirmed', '참가 확정', count('confirmed'), total, 'confirmed'),
    statButton(target, 'checked_in', '체크인', registrations.filter((row) => row.checked_in_at).length, total, 'checked_in'),
    statButton(target, 'cancelled', '취소', count('cancelled'), total, 'cancelled'),
  ].join('');
  const active = registrations.filter((row) => row.status !== 'cancelled');
  const days = [...new Set(active.flatMap((row) => row.attendance_days || []))].sort();
  const dayCounts = [];
  const dayItems = days.map((value) => {
    const onDay = active.filter((row) => row.attendance_days?.includes(value));
    const sure = onDay.filter((row) => row.status === 'confirmed').length;
    dayCounts.push(['참가일별 예정', value, onDay.length, '명'], ['참가일별 확정', value, sure, '명']);
    const [, month, date] = value.split('-').map(Number);
    return [`${month}월 ${date}일`, onDay.length, 'lime', ` 확정 ${sure}`];
  });
  $('#monitor-registration-days').innerHTML = bars(dayItems, Math.max(1, ...dayItems.map((item) => item[1])), '명', '아직 신청이 없습니다.');
  const categoryItems = Object.entries(CATEGORIES)
    .map(([key, label]) => [label, active.filter((row) => row.category === key).length])
    .filter((item) => item[1]);
  $('#monitor-registration-categories').innerHTML = bars(categoryItems, Math.max(1, active.length), '명', '아직 신청이 없습니다.');
  report.attendance = [...dayCounts, ...categoryItems.map(([label, count]) => ['참가 구분', label, count, '명'])];
  report.registrations = visible;
  updateExports();
  $('#monitor-registration-count').innerHTML = `<strong>${visible.length}</strong>건 표시 <span>/ 전체 ${total}건</span>`;
  $('#monitor-registration-list').innerHTML = visible.length ? visible.map((row) => `<tr>
    <th scope="row">${escapeHtml(row.person.full_name || '이름 미입력')}</th>
    <td>${escapeHtml(row.person.affiliation || '미입력')}</td>
    <td>${escapeHtml(row.person.email || '미입력')}</td>
    <td>${escapeHtml(CATEGORIES[row.category] || row.category)}</td>
    <td>${(row.attendance_days || []).map((value) => escapeHtml(value.slice(5))).join('<br />') || '-'}</td>
    <td><span class="staff-status" data-state="${escapeHtml(row.status)}">${escapeHtml(REGISTRATION_STATES[row.status] || row.status)}</span></td>
    <td class="monitor-nowrap">${escapeHtml(dateTime(row.created_at))}</td>
    <td class="monitor-nowrap">${row.checked_in_at ? escapeHtml(dateTime(row.checked_in_at)) : '-'}</td>
  </tr>`).join('') : `<tr><td colspan="8" class="monitor-empty-row">${total ? '조건에 맞는 참가 신청이 없습니다.' : '아직 접수된 참가 신청이 없습니다.'}</td></tr>`;
}

function renderPapers() {
  if (!report) return;
  const search = $('#monitor-paper-search').value.trim().toLocaleLowerCase();
  const status = $('#monitor-paper-status').value;
  const track = $('#monitor-paper-track').value;
  const visible = papers.filter((row) => [row.title, row.contact_name, row.contact_email]
    .some((value) => String(value || '').toLocaleLowerCase().includes(search))
    && (status === 'all' || row.status === status)
    && (track === 'all' || (LEGACY_TRACK_MAP[row.track] || row.track) === track));
  const total = papers.length;
  const count = (key) => papers.filter((row) => row.status === key).length;
  const target = '#monitor-paper-status';
  $('#monitor-paper-stats').innerHTML = [
    statButton(target, 'all', '전체 원고', total, total, 'all'),
    ...Object.entries(PAPER_STATES).map(([key, label]) => statButton(target, key, label, count(key), total, key)),
  ].join('');
  const submittedRows = papers.filter((row) => row.status !== 'draft');
  const stages = ['submitted', 'under_review', 'revision', 'accepted', 'rejected', 'withdrawn']
    .map((key) => [key, count(key)]).filter(([, value]) => value);
  $('#monitor-paper-pipeline').innerHTML = submittedRows.length
    ? `<div class="monitor-stack" role="img" aria-label="${stages.map(([key, value]) => `${PAPER_STATES[key]} ${value}편`).join(', ')}">${stages.map(([key, value]) => `<i data-tone="${key}" style="flex-grow:${value}"></i>`).join('')}</div>
      <ul class="monitor-legend">${stages.map(([key, value]) => `<li data-tone="${key}"><span>${PAPER_STATES[key]}</span><strong>${value}</strong><small>${percent(value, submittedRows.length)}%</small></li>`).join('')}</ul>`
    : '<p class="monitor-insight-empty">아직 제출된 원고가 없습니다.</p>';
  const trackItems = ACTIVE_TRACKS
    .map(([key, label]) => [label, submittedRows.filter((row) => (LEGACY_TRACK_MAP[row.track] || row.track) === key).length]);
  $('#monitor-paper-tracks').innerHTML = submittedRows.length
    ? bars(trackItems, Math.max(1, ...trackItems.map((item) => item[1])), '편', '')
    : '<p class="monitor-insight-empty">아직 제출된 원고가 없습니다.</p>';
  report.submissions = [
    ...stages.map(([key, value]) => ['심사 진행 단계', PAPER_STATES[key] + ' 비율', percent(value, submittedRows.length), '%']),
    ...trackItems.map(([label, count]) => ['모집 분야', label, count, '편']),
  ];
  report.papers = visible;
  updateExports();
  $('#monitor-paper-count').innerHTML = `<strong>${visible.length}</strong>건 표시 <span>/ 전체 ${total}건</span>`;
  $('#monitor-paper-list').innerHTML = visible.length ? visible.map((row) => {
    return `<tr>
    <td class="monitor-nowrap">${escapeHtml(row.id.slice(0, 8).toUpperCase())}</td>
    <th scope="row" class="monitor-title-cell">${escapeHtml(row.title || '제목 미입력')}</th>
    <td>${escapeHtml(TRACKS[row.track] || row.track || '-')}</td>
    <td><span class="staff-status" data-state="${escapeHtml(row.status)}">${escapeHtml(PAPER_STATES[row.status] || row.status)}</span></td>
    <td>${escapeHtml(presentationName(row) || '-')}${!row.final_presentation && row.preferred_presentation ? '<span class="staff-cell-detail">희망</span>' : ''}</td>
    <td>${row.assigned_session ? escapeHtml(SESSIONS[row.assigned_session] || row.assigned_session) : '-'}</td>
    <td>${escapeHtml(row.contact_name || '미입력')}<span class="staff-cell-detail">${escapeHtml(row.contact_email || '이메일 미입력')}</span></td>
    <td class="monitor-nowrap">${row.submitted_at ? escapeHtml(dateTime(row.submitted_at)) : '-'}<span class="staff-cell-detail">작성 ${escapeHtml(dateTime(row.created_at))}</span></td>
  </tr>`;
  }).join('') : '<tr><td colspan="8">조건에 맞는 논문이 없습니다.</td></tr>';
}

function clearMonitor() {
  clearExports();
  registrations = [];
  papers = [];
  for (const id of [
    'updated', 'overview', 'jump-registration', 'jump-papers',
    'registration-stats', 'registration-days', 'registration-categories', 'registration-count', 'registration-list',
    'paper-stats', 'paper-pipeline', 'paper-targets', 'paper-tracks', 'paper-count', 'paper-list',
  ]) $('#monitor-' + id).replaceChildren();
}

async function refresh() {
  const button = $('#monitor-refresh');
  if (!edition || button.disabled) return;
  const current = ++request;
  button.disabled = true;
  clearExports();
  notice('현황을 불러오는 중입니다.');
  try {
    const [applicationRows, paperRows] = await Promise.all([
      allRows('attendee_registrations', 'user_id,category,attendance_days,status,checked_in_at,created_at', edition.year),
      allRows('papers', 'id,receipt_no,title,track,status,preferred_presentation,final_presentation,assigned_session,contact_name,contact_email,created_at,submitted_at', edition.year),
    ]);
    if (current !== request) return;
    const profiles = await registrationProfiles(applicationRows);
    if (current !== request) return;
    registrations = applicationRows.map((row) => ({ ...row, person: profiles.get(row.user_id) || {} }));
    // Never-submitted withdrawals are private drafts, not conference submissions.
    papers = paperRows.filter(row => row.status === 'draft' ? !delegated : row.submitted_at);
    const dayFilter = $('#monitor-registration-day');
    const selectedDay = dayFilter.value;
    const days = [...new Set(registrations.flatMap((row) => row.attendance_days || []))].sort();
    dayFilter.innerHTML = '<option value="all">전체</option>' + days.map((day) => `<option value="${escapeHtml(day)}">${escapeHtml(day.slice(5))}</option>`).join('');
    dayFilter.value = days.includes(selectedDay) ? selectedDay : 'all';
    report = { overview: renderOverview() };
    renderRegistrations();
    renderPapers();
    $('#monitor-updated').textContent = `${dateTime(new Date())} 기준`;
    notice('현재 회차의 신청·투고 현황을 불러왔습니다.');
  } catch {
    if (current !== request) return;
    clearMonitor();
    notice('현황을 불러올 수 없습니다. 열람 권한을 확인한 뒤 새로고침해 주세요.', true);
  } finally {
    if (current === request) button.disabled = false;
  }
}

$('#monitor-refresh').addEventListener('click', refresh);
$('#monitor-registration-search').addEventListener('input', renderRegistrations);
$('#monitor-registration-status').addEventListener('change', renderRegistrations);
$('#monitor-registration-category').addEventListener('change', renderRegistrations);
$('#monitor-registration-day').addEventListener('change', renderRegistrations);
$('#monitor-paper-search').addEventListener('input', renderPapers);
$('#monitor-paper-status').addEventListener('change', renderPapers);
$('#monitor-paper-track').addEventListener('change', renderPapers);

function bindStatFilters(container, render) {
  $(container).addEventListener('click', (event) => {
    const button = event.target.closest('[data-target]');
    if (!button) return;
    const select = $(button.dataset.target);
    select.value = select.value === button.dataset.value ? 'all' : button.dataset.value;
    render();
  });
}
bindStatFilters('#monitor-registration-stats', renderRegistrations);
bindStatFilters('#monitor-paper-stats', renderPapers);
$('#monitor-registration-reset').addEventListener('click', () => {
  $('#monitor-registration-search').value = '';
  ['#monitor-registration-status', '#monitor-registration-category', '#monitor-registration-day'].forEach((id) => { $(id).value = 'all'; });
  renderRegistrations();
});
$('#monitor-paper-reset').addEventListener('click', () => {
  $('#monitor-paper-search').value = '';
  ['#monitor-paper-status', '#monitor-paper-track'].forEach((id) => { $(id).value = 'all'; });
  renderPapers();
});

async function start() {
  try {
    client = await conferenceClient();
    const { user, access } = await portalSession(client);
    if (!user) throw new Error('관리자 계정으로 로그인해 주세요. 투고·심사 화면에서 로그인할 수 있습니다.');
    const { role } = access;
    delegated = role === 'admin';
    if (!delegated && role !== 'super_admin') throw new Error('관리자 권한이 필요합니다.');
    configureRosterExports(client, access);
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && session?.user?.id !== user.id)) {
        request++;
        edition = null;
        clearMonitor();
        $('#monitor-workspace').hidden = true;
        location.reload();
      }
    });
    if (delegated) {
      delete PAPER_STATES.draft;
      $('#monitor-paper-status option[value="draft"]').remove();
      $('#monitor-papers a[href="./chair.html"]').remove();
      $('#monitor-papers .monitor-rule p').textContent = '현재 회차에 제출된 원고만 집계합니다.';
    }
    edition = access.edition;
    $('#monitor-edition-label').textContent = `TVET CO-R&BD ${edition.year} / ${delegated ? '관리자' : '슈퍼 관리자'}`;
    $('#monitor-intro').textContent = `${edition.title}의 참가신청과 논문투고를 모니터링합니다.`;
    document.title = `참가·투고 현황 | ${edition.title}`;
    $('#monitor-workspace').hidden = false;
    await refresh();
  } catch (error) { notice(error.message, true); }
}

start();
