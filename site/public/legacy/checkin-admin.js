import { escapeHtml, requireData } from './conference-client.js';

const $ = (selector) => document.querySelector(selector);
const KINDS = { entrance: '입구', session: '세션', place: '장소' };
const ERRORS = {
  'Check-in admin access required': '위원장과 사무국만 스캔 위치를 설정할 수 있습니다.',
  'Check-in point has scans': '이미 스캔 기록이 있는 위치는 삭제할 수 없습니다. 사용 중지로 바꿔 주세요.',
  'Only the current edition can be changed': '현재 회차의 스캔 위치만 변경할 수 있습니다.',
  'Choose a program session in this edition': '현재 회차의 프로그램 세션을 선택해 주세요.',
};
const DATE_TIME = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Seoul' });
const INPUT_PARTS = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateTime = (value) => value ? DATE_TIME.format(new Date(value)) : '';
let client;
let edition;
let points = [];
let sessions = [];
let updateScanner;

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
          ${stateKey === 'confirmed' ? `<a class="operations-button" href="./checkin-scan.html?p=${row.id}">이 세션·위치에서 스캔</a>` : ''}
          <button type="button" class="operations-button secondary" data-action="edit">수정</button>
          <button type="button" class="operations-button secondary" data-action="toggle">${row.active ? '사용 중지' : '다시 사용'}</button>
          ${row.scanned ? '' : '<button type="button" class="operations-button secondary" data-action="delete">삭제</button>'}
        </div>
      </div>
    </article>`;
  }).join('') : '<p class="operations-empty">아직 만든 스캔 위치가 없습니다. 세션에 연결할 스캔 위치를 추가해 주세요.</p>';
}

async function refresh() {
  $('#qr-refresh').disabled = true;
  try {
    const [list, program] = await Promise.all([
      client.rpc('checkin_points_list', { p_year: edition.year }),
      client.rpc('checkin_session_summary', { p_year: edition.year }),
    ]);
    points = requireData(list) || [];
    sessions = (requireData(program) || []).filter(row => row.session_id);
    renderSessions($('#qr-id').value);
    render();
    updateScanner(points);
    $('#qr-updated').textContent = `갱신 ${dateTime(new Date())} KST`;
    notice('');
  } catch (error) { notice(errorText(error), true); }
  finally { $('#qr-refresh').disabled = false; }
}

const nameFor = (session) => [session.room, session.title].filter(Boolean).join(' · ');

function renderSessions(pointId) {
  const select = $('#qr-session');
  const linked = sessions.find(row => row.point_id === pointId)?.session_id;
  const selected = linked || select.value;
  select.replaceChildren(new Option(pointId && !linked ? '프로그램 세션 연결 (선택)' : '프로그램 세션 선택', ''));
  sessions.filter(row => !row.point_id || row.point_id === pointId).forEach((row) => {
    const label = [dateTime(row.starts_at), nameFor(row)].filter(Boolean).join(' · ');
    select.add(new Option(label, row.session_id));
  });
  select.value = selected || '';
  select.disabled = Boolean(linked);
  updateSessionField();
}

function updateSessionField() {
  const isSession = $('#qr-kind').value === 'session';
  $('#qr-session-field').hidden = !isSession;
  $('#qr-session').required = isSession && !$('#qr-id').value;
}

function resetForm() {
  $('#qr-form').reset();
  $('#qr-id').value = '';
  $('#qr-active').checked = true;
  renderSessions('');
  $('#qr-kind').disabled = false;
  $('#qr-form-title').textContent = '스캔 위치 추가';
  $('#qr-submit').textContent = '위치 추가';
  $('#qr-cancel').hidden = true;
}

async function save(row, overrides = {}) {
  const value = { ...row, ...overrides };
  requireData(await client.rpc('checkin_point_save_for_session', {
    p_year: edition.year, p_id: value.id || null, p_kind: value.kind, p_label: value.label,
    p_active: value.active, p_valid_from: value.valid_from, p_valid_until: value.valid_until,
    p_session_id: value.session_id || null,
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
      session_id: $('#qr-kind').value === 'session' ? $('#qr-session').value : null,
    });
    resetForm();
    await refresh();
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
    $('#qr-session').value = '';
    renderSessions(row.id);
    $('#qr-kind').disabled = Boolean($('#qr-session').value);
    $('#qr-label').focus();
    return;
  }
  if (action === 'delete' && !window.confirm(`'${row.label}' 스캔 위치를 삭제할까요?`)) return;
  button.disabled = true;
  try {
    if (action === 'toggle') await save(row, { active: !row.active, session_id: sessions.find(session => session.point_id === row.id)?.session_id });
    else requireData(await client.rpc('checkin_point_delete', { p_year: edition.year, p_id: row.id }));
    await refresh();
    notice(action === 'delete' ? '스캔 위치를 삭제했습니다.' : row.active ? '이 위치의 스캔을 중지했습니다.' : '이 위치를 다시 사용합니다.');
  } catch (error) { notice(errorText(error), true); button.disabled = false; }
});

$('#qr-kind').addEventListener('change', updateSessionField);
$('#qr-session').addEventListener('change', (event) => {
  const session = sessions.find(item => item.session_id === event.target.value);
  if (session) $('#qr-label').value = [...nameFor(session)].slice(0, 80).join('');
});

export function bindScanSettings(scanClient, scanEdition, onRefresh, open) {
  client = scanClient;
  edition = scanEdition;
  updateScanner = onRefresh;
  const details = $('#scan-settings');
  details.addEventListener('toggle', () => { if (details.open) refresh(); });
  if (open) details.open = true;
}
