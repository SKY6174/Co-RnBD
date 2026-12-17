import { operationsRole, operationsContacts, conferenceClient, currentEdition, escapeHtml, requireData } from './conference-client.js';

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
const PRESENTATIONS = { oral: '구두', poster: '포스터' };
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
      .eq('edition_year', year).order('created_at', { ascending: false })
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
  const format = (row) => row.final_presentation || row.preferred_presentation;
  const oral = accepted.filter((row) => format(row) === 'oral').length;
  const poster = accepted.filter((row) => format(row) === 'poster').length;
  $('#monitor-overview').innerHTML = [
    kpi('참가 예정 인원', `${active}<small>명</small>`, `확정 ${confirmed} · 확인 대기 ${applied}`),
    kpi('참가 확정률', `${percent(confirmed, active)}<small>%</small>`, `체크인 ${checkedIn}명`, meter(confirmed, active, 'lime')),
    kpi('제출된 원고', `${submitted}<small>편</small>`, `심사 대기·진행 ${reviewing}` + (delegated ? '' : ` · 초안 ${paperCount('draft')}`)),
    kpi('채택 / 편성 목표 50', `${accepted.length}<small>편</small>`, `구두 ${oral}/20 · 포스터 ${poster}/30`, meter(oral + poster, 50, 'lime')),
  ].join('');
  $('#monitor-jump-registration').textContent = registrations.length;
  $('#monitor-jump-papers').textContent = papers.length;
}

function renderRegistrations() {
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
  const dayItems = days.map((value) => {
    const onDay = active.filter((row) => row.attendance_days?.includes(value));
    const sure = onDay.filter((row) => row.status === 'confirmed').length;
    const [, month, date] = value.split('-').map(Number);
    return [`${month}월 ${date}일`, onDay.length, 'lime', ` 확정 ${sure}`];
  });
  $('#monitor-registration-days').innerHTML = bars(dayItems, Math.max(1, ...dayItems.map((item) => item[1])), '명', '아직 신청이 없습니다.');
  const categoryItems = Object.entries(CATEGORIES)
    .map(([key, label]) => [label, active.filter((row) => row.category === key).length])
    .filter((item) => item[1]);
  $('#monitor-registration-categories').innerHTML = bars(categoryItems, Math.max(1, active.length), '명', '아직 신청이 없습니다.');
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
  const accepted = papers.filter((row) => row.status === 'accepted');
  const format = (row) => row.final_presentation || row.preferred_presentation;
  const oral = accepted.filter((row) => format(row) === 'oral').length;
  const poster = accepted.filter((row) => format(row) === 'poster').length;
  $('#monitor-paper-targets').innerHTML = bars([
    ['구두 발표 (Oral 1–3)', oral, oral >= 20 ? 'lime' : '', ' / 20', 20],
    ['포스터 (Poster 1)', poster, poster >= 30 ? 'lime' : '', ' / 30', 30],
  ], 1, '편', '');
  const trackItems = Object.entries(TRACKS)
    .filter(([key]) => !LEGACY_TRACK_MAP[key])
    .map(([key, label]) => [label, submittedRows.filter((row) => (LEGACY_TRACK_MAP[row.track] || row.track) === key).length]);
  $('#monitor-paper-tracks').innerHTML = submittedRows.length
    ? bars(trackItems, Math.max(1, ...trackItems.map((item) => item[1])), '편', '')
    : '<p class="monitor-insight-empty">아직 제출된 원고가 없습니다.</p>';
  $('#monitor-paper-count').innerHTML = `<strong>${visible.length}</strong>건 표시 <span>/ 전체 ${total}건</span>`;
  $('#monitor-paper-list').innerHTML = visible.length ? visible.map((row) => {
    const presentation = row.final_presentation || row.preferred_presentation;
    return `<tr>
    <td class="monitor-nowrap">${escapeHtml(row.id.slice(0, 8).toUpperCase())}</td>
    <th scope="row" class="monitor-title-cell">${escapeHtml(row.title || '제목 미입력')}</th>
    <td>${escapeHtml(TRACKS[row.track] || row.track || '-')}</td>
    <td><span class="staff-status" data-state="${escapeHtml(row.status)}">${escapeHtml(PAPER_STATES[row.status] || row.status)}</span></td>
    <td>${escapeHtml(PRESENTATIONS[presentation] || presentation || '-')}${row.final_presentation ? '' : presentation ? '<span class="staff-cell-detail">희망</span>' : ''}</td>
    <td>${row.assigned_session ? escapeHtml(SESSIONS[row.assigned_session] || row.assigned_session) : '-'}</td>
    <td>${escapeHtml(row.contact_name || '미입력')}<span class="staff-cell-detail">${escapeHtml(row.contact_email || '이메일 미입력')}</span></td>
    <td class="monitor-nowrap">${row.submitted_at ? escapeHtml(dateTime(row.submitted_at)) : '-'}<span class="staff-cell-detail">작성 ${escapeHtml(dateTime(row.created_at))}</span></td>
  </tr>`;
  }).join('') : '<tr><td colspan="8">조건에 맞는 논문이 없습니다.</td></tr>';
}

async function refresh() {
  const button = $('#monitor-refresh');
  button.disabled = true;
  notice('현황을 불러오는 중입니다.');
  try {
    const [applicationRows, paperRows] = await Promise.all([
      allRows('attendee_registrations', 'user_id,category,attendance_days,status,checked_in_at,created_at', edition.year),
      allRows('papers', 'id,title,track,status,preferred_presentation,final_presentation,assigned_session,contact_name,contact_email,created_at,submitted_at', edition.year),
    ]);
    const profiles = await registrationProfiles(applicationRows);
    registrations = applicationRows.map((row) => ({ ...row, person: profiles.get(row.user_id) || {} }));
    papers = paperRows;
    const dayFilter = $('#monitor-registration-day');
    const selectedDay = dayFilter.value;
    const days = [...new Set(registrations.flatMap((row) => row.attendance_days || []))].sort();
    dayFilter.innerHTML = '<option value="all">전체</option>' + days.map((day) => `<option value="${escapeHtml(day)}">${escapeHtml(day.slice(5))}</option>`).join('');
    dayFilter.value = days.includes(selectedDay) ? selectedDay : 'all';
    renderOverview();
    renderRegistrations();
    renderPapers();
    $('#monitor-updated').textContent = `${dateTime(new Date())} 기준`;
    notice('현재 회차의 신청·투고 현황을 불러왔습니다.');
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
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
    const auth = await client.auth.getUser();
    if (auth.error && !/Auth session missing/i.test(auth.error.message)) throw auth.error;
    if (!auth.data?.user) throw new Error('관리자 계정으로 로그인해 주세요. 투고·심사 화면에서 로그인할 수 있습니다.');
    const role = await operationsRole(client, auth.data.user.id);
    delegated = role === 'admin';
    if (!delegated && role !== 'super_admin') throw new Error('관리자 권한이 필요합니다.');
    if (delegated) {
      delete PAPER_STATES.draft;
      $('#monitor-paper-status option[value="draft"]').remove();
      $('#monitor-papers a[href="./chair.html"]').remove();
      $('#monitor-papers .monitor-rule p').textContent = '현재 회차에 제출된 원고만 집계합니다.';
    }
    edition = await currentEdition(client);
    $('#monitor-edition-label').textContent = `TVET CO-R&BD ${edition.year} / ${delegated ? '관리자' : '슈퍼 관리자'}`;
    $('#monitor-intro').textContent = `${edition.title}의 참가신청과 논문투고를 모니터링합니다.`;
    document.title = `참가·투고 현황 | ${edition.title}`;
    $('#monitor-workspace').hidden = false;
    await refresh();
  } catch (error) { notice(error.message, true); }
}

start();
