import { conferenceClient, currentEdition, escapeHtml, requireData } from './conference-client.js';

const $ = (selector) => document.querySelector(selector);
const DESK_ROLES = ['chair', 'secretariat'];
const CATEGORIES = { student: '학생·졸업생', faculty: '교원·연구자', industry: '기업·기관', other: '기타', presenter: '논문·사례 발표자' };
const STATES = { applied: '확인 대기', confirmed: '참가 확정', cancelled: '취소됨' };
const PAYMENTS = { unpaid: '미납', paid: '납부 확인', waived: '면제', refunded: '환불' };
const PAYMENT_STATES = { unpaid: 'unpaid', paid: 'paid', waived: 'confirmed', refunded: 'cancelled' };
const ACTIONS = { confirm: '확정', checkin: '체크인', cancel: '취소' };
const TABS = [
  ['applied', '확인 대기', (row) => row.status === 'applied'],
  ['confirmed', '참가 확정 · 체크인 전', (row) => row.status === 'confirmed' && !row.checked_in_at],
  ['checked_in', '체크인 완료', (row) => Boolean(row.checked_in_at)],
  ['cancelled', '취소', (row) => row.status === 'cancelled'],
  ['all', '전체', () => true],
];
const ERRORS = {
  'Registration desk access required': '위원장과 사무국만 참가 등록을 처리할 수 있습니다.',
  'Only pending registrations can be confirmed': '이미 처리된 신청입니다. 새로고침 후 다시 확인해 주세요.',
  'Only confirmed registrations that are not checked in can be checked in': '참가 확정 후 아직 체크인하지 않은 신청만 체크인할 수 있습니다.',
  'Checked-in or cancelled registrations cannot be cancelled': '체크인했거나 이미 취소된 신청은 취소할 수 없습니다.',
  'Attendance days must be unique dates within the conference': '현재 회차의 신청만 처리할 수 있습니다.',
  'Registration not found': '신청을 찾을 수 없습니다. 새로고침해 주세요.',
};
const DATE_TIME = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Seoul' });
const dateTime = (value) => value ? DATE_TIME.format(new Date(value)) : '';
const won = new Intl.NumberFormat('ko-KR');
let client;
let edition;
let rows = [];
let tab = 'applied';

function notice(text, error = false) {
  const box = $('#desk-message');
  box.hidden = !text;
  box.textContent = text;
  box.classList.toggle('error', error);
}

const errorText = (error) => ERRORS[error?.message] || error?.message || '처리하지 못했습니다.';
const dayLabel = (value) => { const [, month, date] = value.split('-').map(Number); return `${month}/${date}`; };

function actionsFor(row) {
  const buttons = [];
  if (row.status === 'applied') buttons.push(['confirm', '참가 확정', '']);
  if (row.status === 'confirmed' && !row.checked_in_at) buttons.push(['checkin', '체크인', '']);
  if (row.status !== 'cancelled' && !row.checked_in_at) buttons.push(['cancel', '취소', ' secondary']);
  return buttons.map(([action, label, tone]) => `<button type="button" class="operations-button${tone} desk-action" data-id="${row.id}" data-action="${action}">${label}</button>`).join('');
}

function render() {
  const search = $('#desk-search').value.trim().toLocaleLowerCase();
  const day = $('#desk-day').value;
  const payment = $('#desk-payment').value;
  const [, tabLabel, inTab] = TABS.find(([key]) => key === tab);
  $('#desk-tabs').innerHTML = TABS.map(([key, label, test]) => `<button type="button" class="desk-tab" data-tab="${key}" aria-pressed="${key === tab}"><strong>${rows.filter(test).length}</strong><span>${label}</span></button>`).join('');
  $('#desk-list-title').textContent = tabLabel;
  const visible = rows.filter((row) => inTab(row)
    && (day === 'all' || row.attendance_days?.includes(day))
    && (payment === 'all' || row.payment_status === payment)
    && (!search || [row.full_name, row.affiliation, row.email, row.registration_no, row.registration_serial,
      `${String(row.full_name || '').replace(/\s+/g, '')}${row.registration_serial || ''}`]
      .some((value) => String(value || '').toLocaleLowerCase().includes(search))));
  $('#desk-count').textContent = `${tabLabel} ${rows.filter(inTab).length}건 중 ${visible.length}건 표시`;
  $('#desk-list').innerHTML = visible.length ? visible.map((row) => `<tr data-row="${row.id}">
    <th scope="row">${escapeHtml(row.full_name || '이름 미입력')}<span class="staff-cell-detail">${escapeHtml(row.email || '')} · 등록연번 ${escapeHtml(row.registration_serial || '—')} · 등록번호 ${escapeHtml(row.registration_no)}</span></th>
    <td>${escapeHtml(row.affiliation || '-')}</td>
    <td>${escapeHtml(CATEGORIES[row.category] || row.category)}</td>
    <td class="monitor-nowrap">${(row.attendance_days || []).map((value) => escapeHtml(dayLabel(value))).join(', ') || '-'}</td>
    <td><span class="staff-status" data-state="${PAYMENT_STATES[row.payment_status] || 'unpaid'}">${escapeHtml(PAYMENTS[row.payment_status] || row.payment_status)}</span>${row.fee_amount ? `<span class="staff-cell-detail">${won.format(row.fee_amount)}원</span>` : ''}</td>
    <td><span class="staff-status" data-state="${escapeHtml(row.status)}">${escapeHtml(STATES[row.status] || row.status)}</span>${row.checked_in_at ? `<span class="staff-cell-detail">체크인 ${escapeHtml(dateTime(row.checked_in_at))}</span>` : `<span class="staff-cell-detail">신청 ${escapeHtml(dateTime(row.applied_at))}</span>`}</td>
    <td>${row.last_action ? `${escapeHtml(ACTIONS[row.last_action] || row.last_action)} · ${escapeHtml(row.last_action_by || '운영진')}<span class="staff-cell-detail">${escapeHtml(dateTime(row.last_action_at))}</span>` : '<span class="staff-cell-detail">-</span>'}</td>
    <td><div class="desk-actions">${actionsFor(row) || '<span class="staff-cell-detail">처리 완료</span>'}</div></td>
  </tr>`).join('') : `<tr><td colspan="8" class="desk-empty">${rows.length ? '조건에 맞는 신청이 없습니다.' : '아직 접수된 참가 신청이 없습니다.'}</td></tr>`;
}

async function refresh() {
  $('#desk-refresh').disabled = true;
  try {
    rows = requireData(await client.rpc('registration_desk_list', { p_year: edition.year })) || [];
    const daySelect = $('#desk-day');
    const selected = daySelect.value;
    const days = [...new Set(rows.flatMap((row) => row.attendance_days || []))].sort();
    daySelect.innerHTML = '<option value="all">전체</option>' + days.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(dayLabel(value))}</option>`).join('');
    daySelect.value = days.includes(selected) ? selected : 'all';
    render();
    $('#desk-updated').textContent = `갱신 ${dateTime(new Date())} KST`;
    notice('');
  } catch (error) { notice(errorText(error), true); }
  finally { $('#desk-refresh').disabled = false; }
}

const CONFIRM_TEXT = {
  confirm: (name) => `${name}님의 참가를 확정할까요?\n확정 안내 메일이 신청자에게 발송됩니다.`,
  checkin: (name) => `${name}님을 현장 체크인 처리할까요?\n체크인 후에는 신청을 취소할 수 없습니다.`,
  cancel: (name) => `${name}님의 참가 신청을 취소할까요?\n취소 안내 메일이 신청자에게 발송되며 되돌릴 수 없습니다.`,
};
const DONE_TEXT = { confirm: '참가를 확정했습니다. 확정 안내 메일이 발송됩니다.', checkin: '체크인을 기록했습니다.', cancel: '신청을 취소했습니다. 취소 안내 메일이 발송됩니다.' };

$('#desk-list').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const row = rows.find((item) => item.id === button.dataset.id);
  if (!row) return;
  const { action } = button.dataset;
  const name = row.full_name || '신청자';
  if (!window.confirm(CONFIRM_TEXT[action](name))) return;
  button.closest('.desk-actions').querySelectorAll('button').forEach((item) => { item.disabled = true; });
  try {
    requireData(await client.rpc('registration_desk_update', { p_id: row.id, p_action: action }));
    await refresh();
    notice(`${name}님: ${DONE_TEXT[action]}`);
  } catch (error) {
    notice(errorText(error), true);
    await refresh();
  }
});

$('#desk-tabs').addEventListener('click', (event) => {
  const button = event.target.closest('[data-tab]');
  if (!button) return;
  tab = button.dataset.tab;
  render();
});
$('#desk-search').addEventListener('input', render);
$('#desk-day').addEventListener('change', render);
$('#desk-payment').addEventListener('change', render);
$('#desk-reset').addEventListener('click', () => {
  $('#desk-search').value = '';
  $('#desk-day').value = 'all';
  $('#desk-payment').value = 'all';
  render();
});
$('#desk-refresh').addEventListener('click', refresh);

async function start() {
  try {
    client = await conferenceClient();
    const auth = await client.auth.getUser();
    if (!auth.data?.user) {
      notice('위원장 또는 사무국 계정으로 로그인해 주세요.', true);
      $('#desk-login').hidden = false;
      return;
    }
    edition = await currentEdition(client);
    const access = requireData(await client.rpc('staff_my_access', { p_year: edition.year }))?.[0];
    if (!DESK_ROLES.includes(access?.staff_role)) {
      notice('위원장과 사무국만 참가 등록을 확인할 수 있습니다.', true);
      return;
    }
    $('#desk-edition-label').textContent = `TVET CO-R&BD ${edition.year} / REGISTRATION DESK`;
    $('#desk-workspace').hidden = false;
    await refresh();
  } catch (error) { notice(errorText(error), true); }
}

start();
