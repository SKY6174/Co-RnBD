import { conferenceClient, currentEdition, escapeHtml, requireData } from './conference-client.js';

const $ = (selector) => document.querySelector(selector);
const ADMIN_ROLES = ['chair', 'secretariat'];
const KINDS = { entrance: '입구', session: '세션', place: '장소' };
const ERRORS = {
  'Check-in admin access required': '위원장과 사무국만 현장 QR을 관리할 수 있습니다.',
  'Check-in point has scans': '이미 스캔 기록이 있는 위치는 삭제할 수 없습니다. 사용 중지로 바꿔 주세요.',
  'Only the current edition can be changed': '현재 회차의 스캔 위치만 변경할 수 있습니다.',
};
const DATE_TIME = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Seoul' });
const INPUT_PARTS = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const NARROW = window.matchMedia('(max-width: 1000px)');
const dateTime = (value) => value ? DATE_TIME.format(new Date(value)) : '';
let client;
let edition;
let points = [];

function notice(text, error = false) {
  const box = $('#qr-message');
  box.hidden = !text;
  box.textContent = text;
  box.classList.toggle('error', error);
}

const errorText = (error) => ERRORS[error?.message] || error?.message || '처리하지 못했습니다.';

function toInput(value) {
  if (!value) return '';
  const part = Object.fromEntries(INPUT_PARTS.formatToParts(new Date(value)).map((p) => [p.type, p.value]));
  return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}`;
}
const fromInput = (value) => value ? new Date(`${value}:00+09:00`).toISOString() : null;

function stat(label, value) {
  return `<div class="monitor-stat"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div>`;
}

function windowText(row) {
  if (!row.valid_from && !row.valid_until) return '사용 시간 제한 없음';
  return `${row.valid_from ? dateTime(row.valid_from) : '처음'} ~ ${row.valid_until ? dateTime(row.valid_until) : '계속'}`;
}

function state(row) {
  const now = Date.now();
  if (!row.active) return ['cancelled', '사용 중지'];
  if (row.valid_from && now < new Date(row.valid_from).getTime()) return ['pending', '시작 전'];
  if (row.valid_until && now >= new Date(row.valid_until).getTime()) return ['cancelled', '종료'];
  return ['confirmed', '사용 중'];
}

function render() {
  $('#qr-list').innerHTML = points.length ? points.map((row) => {
    const [stateKey, stateText] = state(row);
    return `<article class="qr-item qr-station" data-point="${row.id}">
      <div class="qr-body">
        <h3>${escapeHtml(row.label)} <span class="staff-status" data-state="${stateKey}">${escapeHtml(stateText)}</span></h3>
        <p class="operations-meta">${escapeHtml(KINDS[row.kind] || row.kind)} · ${escapeHtml(windowText(row))}</p>
        <dl class="qr-counts"><div><dt>스캔 인원</dt><dd>${row.scanned}</dd></div><div><dt>이 위치에서 체크인</dt><dd>${row.checked_in}</dd></div><div><dt>최근 스캔</dt><dd>${escapeHtml(dateTime(row.last_scan_at) || '—')}</dd></div></dl>
        <div class="operations-actions qr-actions">
          ${stateKey === 'confirmed' ? `<a class="operations-button" href="./checkin-scan.html?p=${row.id}">이 위치로 스캔</a>` : ''}
          <button type="button" class="operations-button secondary" data-action="edit">수정</button>
          <button type="button" class="operations-button secondary" data-action="toggle">${row.active ? '사용 중지' : '다시 사용'}</button>
          ${row.scanned ? '' : '<button type="button" class="operations-button secondary" data-action="delete">삭제</button>'}
        </div>
      </div>
    </article>`;
  }).join('') : '<p class="operations-empty">아직 만든 스캔 위치가 없습니다. 먼저 입구 위치를 추가해 주세요.</p>';
}

async function refresh() {
  $('#qr-refresh').disabled = true;
  try {
    const [list, summary] = await Promise.all([
      client.rpc('checkin_points_list', { p_year: edition.year }),
      client.rpc('checkin_summary', { p_year: edition.year }),
    ]);
    points = requireData(list) || [];
    const total = requireData(summary)?.[0] || { confirmed: 0, checked_in: 0, qr_checked_in: 0 };
    $('#qr-summary').innerHTML = [
      stat('참가 확정', total.confirmed),
      stat('체크인', total.checked_in),
      stat('QR 스캔 체크인', total.qr_checked_in),
      stat('데스크 체크인', Math.max(total.checked_in - total.qr_checked_in, 0)),
      stat('스캔 위치', points.length),
    ].join('');
    render();
    $('#qr-updated').textContent = `갱신 ${dateTime(new Date())} KST`;
    notice('');
  } catch (error) { notice(errorText(error), true); }
  finally { $('#qr-refresh').disabled = false; }
}

function resetForm() {
  $('#qr-form').reset();
  $('#qr-id').value = '';
  $('#qr-active').checked = true;
  $('#qr-form-title').textContent = '스캔 위치 추가';
  $('#qr-submit').textContent = '위치 추가';
  $('#qr-cancel').hidden = true;
}

async function save(row, overrides = {}) {
  const value = { ...row, ...overrides };
  requireData(await client.rpc('checkin_point_save', {
    p_year: edition.year, p_id: value.id || null, p_kind: value.kind, p_label: value.label,
    p_active: value.active, p_valid_from: value.valid_from, p_valid_until: value.valid_until,
  }));
}

$('#qr-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#qr-submit');
  const from = fromInput($('#qr-from').value);
  const until = fromInput($('#qr-until').value);
  if (from && until && from >= until) { notice('사용 종료는 사용 시작보다 뒤여야 합니다.', true); return; }
  button.disabled = true;
  try {
    const editing = Boolean($('#qr-id').value);
    await save({
      id: $('#qr-id').value, kind: $('#qr-kind').value, label: $('#qr-label').value.trim(),
      active: $('#qr-active').checked, valid_from: from, valid_until: until,
    });
    resetForm();
    await refresh();
    if (NARROW.matches) location.hash = 'qr-list-card';
    notice(editing ? '스캔 위치를 수정했습니다.' : '스캔 위치를 추가했습니다. QR 스캔 화면에서 이 위치를 고를 수 있습니다.');
  } catch (error) { notice(errorText(error), true); }
  finally { button.disabled = false; }
});

$('#qr-cancel').addEventListener('click', resetForm);
$('#qr-refresh').addEventListener('click', refresh);

$('#qr-list').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const item = button.closest('[data-point]');
  const row = points.find((point) => point.id === item.dataset.point);
  if (!row) return;
  const { action } = button.dataset;
  if (action === 'edit') {
    $('#qr-id').value = row.id;
    $('#qr-kind').value = row.kind;
    $('#qr-label').value = row.label;
    $('#qr-from').value = toInput(row.valid_from);
    $('#qr-until').value = toInput(row.valid_until);
    $('#qr-active').checked = row.active;
    $('#qr-form-title').textContent = '스캔 위치 수정';
    $('#qr-submit').textContent = '수정 저장';
    $('#qr-cancel').hidden = false;
    if (NARROW.matches) location.hash = 'qr-form-card';
    setTimeout(() => $('#qr-label').focus(), 50);
    return;
  }
  if (action === 'delete' && !window.confirm(`'${row.label}' 스캔 위치를 삭제할까요?`)) return;
  button.disabled = true;
  try {
    if (action === 'toggle') await save(row, { active: !row.active });
    else requireData(await client.rpc('checkin_point_delete', { p_year: edition.year, p_id: row.id }));
    await refresh();
    notice(action === 'delete' ? '스캔 위치를 삭제했습니다.' : row.active ? '이 위치의 스캔을 중지했습니다.' : '이 위치를 다시 사용합니다.');
  } catch (error) { notice(errorText(error), true); button.disabled = false; }
});

async function start() {
  try {
    client = await conferenceClient();
    const auth = await client.auth.getUser();
    if (!auth.data?.user) {
      notice('위원장 또는 사무국 계정으로 로그인해 주세요.', true);
      $('#qr-login').hidden = false;
      return;
    }
    edition = await currentEdition(client);
    const access = requireData(await client.rpc('staff_my_access', { p_year: edition.year }))?.[0];
    if (!ADMIN_ROLES.includes(access?.staff_role)) {
      notice('위원장과 사무국만 현장 QR을 관리할 수 있습니다.', true);
      return;
    }
    $('#qr-edition-label').textContent = `TVET CO-R&BD ${edition.year} / ON-SITE CHECK-IN`;
    $('#qr-workspace').hidden = false;
    await refresh();
  } catch (error) { notice(errorText(error), true); }
}

start();
