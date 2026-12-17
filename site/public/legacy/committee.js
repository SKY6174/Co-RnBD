// 마이페이지 위원회 업무: aggregate paper and registration status for linked committee members.
import { currentEdition, escapeHtml as esc, requireData } from './conference-client.js';

const ROLES = { chair: '위원장', co_chair: '공동위원장', organizing_chair: '조직위원장', organizing_member: '조직위원', program_chair: '학술위원장', program_member: '학술위원', secretariat: '사무국' };
const TRACKS = { master_eng: '전문기술석사 (공학)', master_sci: '전문기술석사 (자연과학)', industry_joint: '산학공동기술개발과제', convergence_etc: '기타 산학융합과제' };
const LEGACY_TRACKS = { applied: 'master_eng', industry: 'industry_joint', convergence: 'convergence_etc', education: 'convergence_etc' };
const PAPER_STATES = { submitted: '접수', under_review: '심사 중', revision: '수정 요청', accepted: '채택', rejected: '반려', withdrawn: '철회' };
const CATEGORIES = { student: '학생', faculty: '교원', industry: '산업체', other: '기타' };
const NUMBER = new Intl.NumberFormat('ko-KR');
const DATE_TIME = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' });
const $ = (s) => document.querySelector(s);
let client, year, tab = 'papers', data = null, ticket = 0;

const metrics = (items) => `<dl class="staff-metrics">${items.map(([text, value, unit, note]) => `<div class="staff-metric">
  <dt>${text}</dt><dd>${NUMBER.format(value || 0)}<span>${unit}</span></dd><dd class="staff-metric-note">${note}</dd></div>`).join('')}</dl>`;
const breakdown = (title, description, items, total, unit) => `<section class="staff-breakdown"><h3>${title}</h3><p>${description}</p>
  <ul>${items.map(([text, value]) => `<li><span>${esc(text)}</span><strong>${NUMBER.format(value || 0)}${unit}</strong>
  <meter aria-hidden="true" min="0" max="${Math.max(total, 1)}" value="${value || 0}"></meter></li>`).join('')}</ul></section>`;

function papersView(p) {
  const stage = p.by_stage || {}, status = p.by_status || {};
  const tracks = {};
  for (const [key, n] of Object.entries(p.by_track || {})) { const k = LEGACY_TRACKS[key] || key; tracks[k] = (tracks[k] || 0) + n; }
  const decided = stage.decided || 0;
  return metrics([
    ['제출', p.active, '편', `철회 ${NUMBER.format(stage.withdrawn || 0)}편 제외`],
    ['심사 전', stage.waiting, '편', '심사위원 배정 대기'],
    ['심사 중', stage.reviewing, '편', `심사의견 ${NUMBER.format(p.reviews_submitted)}/${NUMBER.format(p.reviews_assigned)}건 제출`],
    ['판정 대기', stage.deciding, '편', '심사의견 2건 이상 제출'],
    ['심사 완료', decided, '편', '수정 요청 · 채택 · 반려'],
  ]) + `<div class="staff-breakdowns">${breakdown('판정 결과', '심사 완료 원고 기준',
    ['accepted', 'revision', 'rejected'].map((k) => [PAPER_STATES[k], status[k]]), decided, '편')}${breakdown('모집 분야별 제출', '철회를 제외한 제출 원고 기준',
    Object.entries(TRACKS).map(([k, t]) => [t, tracks[k]]), p.active, '편')}</div>`;
}

function registrationsView(r) {
  const cat = r.by_category || {}, status = r.by_status || {};
  const active = (k) => cat[k]?.active || 0, confirmed = (k) => cat[k]?.confirmed || 0;
  const presenter = active('presenter');
  return metrics([
    ['전체 등록', r.active, '명', `취소 ${NUMBER.format(status.cancelled || 0)}명 제외`],
    ...Object.entries(CATEGORIES).map(([k, t]) => [t, active(k), '명', `참가 확정 ${NUMBER.format(confirmed(k))}명`]),
  ]) + `<div class="staff-breakdowns">${breakdown('등록 상태', '취소를 제외한 등록 기준',
    [['확인 대기', status.applied], ['참가 확정', status.confirmed]], r.active, '명')}${presenter ? breakdown('발표자 등록', '논문·사례 발표자 구분은 위 4개 구분과 별도로 집계합니다.',
    [['발표자', presenter], ['그중 참가 확정', confirmed('presenter')]], presenter, '명') : ''}</div>`;
}

function render() {
  for (const button of document.querySelectorAll('[data-committee-tab]')) {
    const on = button.dataset.committeeTab === tab;
    button.setAttribute('aria-selected', String(on)); button.tabIndex = on ? 0 : -1;
  }
  $('#committee-panel').setAttribute('aria-labelledby', `committee-tab-${tab}`);
  if (!data) return;
  $('#committee-panel').innerHTML = tab === 'papers' ? papersView(data.papers) : registrationsView(data.registrations);
  $('#committee-updated').textContent = `${DATE_TIME.format(new Date(data.generated_at))} 기준`;
}

async function refresh() {
  const mine = ++ticket;
  $('#committee-panel').innerHTML = '<p class="staff-feedback" role="status">현황을 불러오고 있습니다.</p>';
  try {
    const result = requireData(await client.rpc('committee_dashboard', { p_year: year }));
    if (mine !== ticket) return;
    data = result; render();
  } catch (error) {
    if (mine !== ticket) return;
    $('#committee-panel').innerHTML = `<p class="staff-feedback error" role="alert">현황을 불러오지 못했습니다: ${esc(error.message)}</p>`;
  }
}

export function hideCommittee() { ticket++; data = null; $('#committee-workspace').hidden = true; }

export async function loadCommittee(supabase, role) {
  client = supabase;
  const mine = ++ticket;
  const edition = await currentEdition(client);
  const access = (requireData(await client.rpc('committee_my_access', { p_year: edition.year })) || [])[0];
  if (mine !== ticket) return;
  if (!access) { hideCommittee(); return; }
  year = edition.year;
  const designation = { super_admin: '슈퍼 관리자', admin: '관리자' }[role];
  $('#committee-role').textContent = `${edition.year} ${designation || ROLES[access.staff_role] || access.staff_role}`
    + (access.expires_at ? ` · ${DATE_TIME.format(new Date(access.expires_at))}까지` : '');
  $('#committee-lists').hidden = !access.can_view_lists;
  $('#committee-workspace').hidden = false;
  await refresh();
}

document.querySelector('.committee-tabs').addEventListener('click', (event) => {
  const button = event.target.closest('[data-committee-tab]');
  if (!button) return;
  tab = button.dataset.committeeTab; render();
});
document.querySelector('.committee-tabs').addEventListener('keydown', (event) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  tab = event.key === 'Home' ? 'papers' : event.key === 'End' ? 'registrations' : tab === 'papers' ? 'registrations' : 'papers';
  render(); $(`#committee-tab-${tab}`).focus();
});
$('#committee-refresh').addEventListener('click', () => { if (client && year) refresh(); });
