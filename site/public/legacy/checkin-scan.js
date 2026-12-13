import { conferenceClient, currentEdition, escapeHtml, requireData } from './conference-client.js';

import { bindScanSettings } from './checkin-admin.js';

const $ = (selector) => document.querySelector(selector);
const SCAN_ROLES = ['chair', 'secretariat'];
const POINT_KEY = 'co_rnbd_scan_point';
const KINDS = { entrance: '입구', session: '세션', place: '장소' };
const CATEGORIES = { student: '학생·졸업생', faculty: '교원·연구자', industry: '기업·기관', other: '기타', presenter: '논문·사례 발표자' };
const TIME = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', timeStyle: 'medium' });
const DATE_TIME = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' });
const RESULTS = {
  ready: { tone: 'warn', kicker: 'READY', title: '담당 세션을 확인하고 기록을 눌러 주세요.' },
  checked_in: { tone: 'ok', kicker: 'CHECKED IN', title: '체크인되었습니다.' },
  counted: { tone: 'ok', kicker: 'COUNTED', title: '이미 체크인한 참가자 · 이 위치 참석으로 집계했습니다.' },
  repeat: { tone: 'warn', kicker: 'ALREADY SCANNED', title: '이 위치에서 이미 스캔한 참가자입니다.' },
  not_confirmed: { tone: 'error', kicker: 'NOT CONFIRMED', title: '참가 확정 전입니다. 체크인하지 않았습니다.' },
  cancelled: { tone: 'error', kicker: 'CANCELLED', title: '취소된 참가 신청입니다. 체크인하지 않았습니다.' },
  invalid: { tone: 'error', kicker: 'UNKNOWN QR', title: '인식할 수 없는 QR입니다.' },
  inactive: { tone: 'error', kicker: 'STATION OFF', title: '이 스캔 위치는 지금 사용 중이 아닙니다.' },
};
const ERRORS = {
  'Check-in admin access required': '위원장과 사무국만 참가자 QR을 스캔할 수 있습니다.',
  'Check-in point not found': '스캔 위치를 찾을 수 없습니다. 목록을 새로 불러왔습니다.',
};
let client;
let edition;
let points = [];
let queue = Promise.resolve();
let last = { key: '', at: 0 };
const log = [];
const tally = { checked_in: 0, counted: 0, repeat: 0, refused: 0 };

// A keyboard-wedge scanner types into whatever input method is active. In Korean (2-beolsik)
// mode the URL's letters arrive as Hangul, so map them back to the QWERTY keys that were pressed.
const CHO = 'rRseEfaqQtTdwWczxvg';
const JUNG = ['k', 'o', 'i', 'O', 'j', 'p', 'u', 'P', 'h', 'hk', 'ho', 'hl', 'y', 'n', 'nj', 'np', 'nl', 'b', 'm', 'ml', 'l'];
const JONG = ['', 'r', 'R', 'rt', 's', 'sw', 'sg', 'e', 'f', 'fr', 'fa', 'fq', 'ft', 'fx', 'fv', 'fg', 'a', 'q', 'qt', 't', 'T', 'd', 'w', 'c', 'z', 'x', 'v', 'g'];
const JAMO = ['r', 'R', 'rt', 's', 'sw', 'sg', 'e', 'E', 'f', 'fr', 'fa', 'fq', 'ft', 'fx', 'fv', 'fg', 'a', 'q', 'Q', 'qt', 't', 'T', 'd', 'w', 'W', 'c', 'z', 'x', 'v', 'g',
  ...JUNG];
function qwerty(text) {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) {
      const index = code - 0xac00;
      out += CHO[Math.floor(index / 588)] + JUNG[Math.floor((index % 588) / 28)] + JONG[index % 28];
    } else if (code >= 0x3131 && code <= 0x3163) out += JAMO[code - 0x3131];
    else out += char;
  }
  return out;
}

function parseToken(raw) {
  const text = qwerty(String(raw || '').trim()).toLowerCase();
  const match = text.match(/[?&]t=([0-9a-f]{24})(?![0-9a-f])/) || text.match(/^([0-9a-f]{24})$/);
  return match ? match[1] : '';
}

function notice(text, error = false) {
  const box = $('#scan-message');
  box.hidden = !text;
  box.textContent = text;
  box.classList.toggle('error', error);
}

let audio;
function beep(ok) {
  try {
    audio ||= new AudioContext();
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.frequency.value = ok ? 1046 : 330;
    gain.gain.setValueAtTime(0.12, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + (ok ? 0.15 : 0.4));
    tone.connect(gain).connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + (ok ? 0.15 : 0.4));
  } catch { /* audio unavailable */ }
}

const usable = (point) => point.active && (!point.valid_from || Date.now() >= new Date(point.valid_from).getTime())
  && (!point.valid_until || Date.now() < new Date(point.valid_until).getTime());

function renderPoints(selected) {
  const select = $('#scan-point');
  select.innerHTML = '<option value="">세션·위치를 선택하세요</option>' + points.map((point) => `<option value="${point.id}"${usable(point) ? '' : ' disabled'}>${escapeHtml(KINDS[point.kind] || point.kind)} · ${escapeHtml(point.label)}${usable(point) ? '' : ' (사용 중 아님)'}</option>`).join('');
  const choice = points.find((point) => point.id === selected && usable(point));
  select.value = choice ? choice.id : '';
  setAttendanceLink();
}

function setAttendanceLink() {
  $('#scan-camera-toggle').disabled = !$('#scan-point').value;
  const point = points.find(row => row.id === $('#scan-point').value && row.kind === 'session');
  $('#scan-attendance-link').href = point ? `./staff.html?p=${point.id}#session_attendance` : './staff.html#session_attendance';
}

function showResult(kind, row, extra = '') {
  const meta = RESULTS[kind] || { tone: 'error', kicker: 'ERROR', title: extra || '기록하지 못했습니다.' };
  const box = $('#scan-result');
  box.dataset.tone = meta.tone;
  $('#scan-result-kicker').textContent = meta.kicker;
  $('#scan-result-title').textContent = meta.title;
  $('#scan-result-name').textContent = row?.full_name ? `${row.full_name}${row.affiliation ? ` · ${row.affiliation}` : ''}` : '';
  const parts = [];
  if (row?.category) parts.push(CATEGORIES[row.category] || row.category);
  if (row?.point_label) parts.push(`위치: ${row.point_label}`);
  if (kind === 'repeat' && row?.scanned_at) parts.push(`처음 스캔 ${TIME.format(new Date(row.scanned_at))}`);
  if (row?.checked_in_at && kind !== 'checked_in') parts.push(`체크인 ${DATE_TIME.format(new Date(row.checked_in_at))}`);
  if (kind === 'checked_in' && row?.checked_in_at) parts.push(`체크인 ${TIME.format(new Date(row.checked_in_at))}`);
  if (kind === 'not_confirmed') parts.push('운영 현황의 등록 현황에서 참가를 확정한 뒤 다시 스캔하세요.');
  if (extra && RESULTS[kind]) parts.push(extra);
  $('#scan-result-detail').textContent = parts.join(' · ');
}

function renderLog() {
  $('#scan-tally').innerHTML = [['체크인', tally.checked_in], ['위치 집계', tally.counted], ['중복', tally.repeat], ['거부', tally.refused]]
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('');
  $('#scan-log').innerHTML = log.length ? log.map((item) => `<li data-tone="${item.tone}"><time>${escapeHtml(TIME.format(item.at))}</time><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml(item.label)}</span></li>`).join('')
    : '<li class="operations-empty">이 화면에서 아직 스캔하지 않았습니다.</li>';
}

async function recordScan(token, pointId, key) {
  try {
    const row = requireData(await client.rpc('checkin_scan', { p_point: pointId, p_token: token }))?.[0];
    const kind = row?.result || 'invalid';
    showResult(kind, row);
    beep(RESULTS[kind]?.tone === 'ok');
    if (kind in tally) tally[kind] += 1; else tally.refused += 1;
    log.unshift({ at: new Date(), tone: RESULTS[kind]?.tone || 'error', name: row?.full_name || '알 수 없는 QR', label: [row?.point_label, RESULTS[kind]?.kicker || kind].filter(Boolean).join(' · ') });
    log.length = Math.min(log.length, 30);
    renderLog();
  } catch (error) {
    beep(false);
    showResult('', null, ERRORS[error?.message] || '기록하지 못했습니다. 네트워크를 확인하고 다시 스캔하세요.');
    if (last.key === key) last = { key: '', at: 0 };
    if (error?.message === 'Check-in point not found') {
      await loadPoints().catch(() => notice('스캔 위치를 다시 불러오지 못했습니다.', true));
    }
  }
}

function submitInput() {
  const raw = $('#scan-input').value;
  if (!raw.trim()) return;
  const token = parseToken(raw);
  if (!token) {
    beep(false);
    showResult('invalid', null, 'Co-R&BD 개인 참가 QR인지 확인하세요.');
    $('#scan-input').value = '';
    return;
  }
  enqueueScan(token);
}

function enqueueScan(token) {
  const point = $('#scan-point').value;
  if (!point) {
    showResult('', null, '담당 세션을 선택한 뒤 기록을 눌러 주세요.');
    $('#scan-point').focus();
    return;
  }
  $('#scan-input').value = '';
  const key = `${point}:${token}`;
  const now = Date.now();
  if (key === last.key && now - last.at < 2500) return;
  last = { key, at: now };
  queue = queue.then(() => recordScan(token, point, key));
}

function setPoints(rows) {
  points = rows;
  const fromUrl = new URLSearchParams(location.search).get('p');
  let saved = '';
  try { saved = localStorage.getItem(POINT_KEY) || ''; } catch { /* storage blocked */ }
  renderPoints($('#scan-point').value || fromUrl || saved);
  const available = points.some(usable);
  notice(available ? '' : '사용 중인 스캔 위치가 없습니다. 아래 스캔 위치 설정에서 세션을 추가해 주세요.', !available);
}

async function loadPoints() {
  setPoints(requireData(await client.rpc('checkin_points_list', { p_year: edition.year })) || []);
}

let typing;
$('#scan-input').addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(() => { if (parseToken($('#scan-input').value)) submitInput(); }, 180);
});
$('#scan-form').addEventListener('checkin-camera-read', (event) => {
  const token = parseToken(event.detail);
  if (token) enqueueScan(token);
  else showResult('invalid', null, 'Co-R&BD 개인 참가 QR인지 확인하세요.');
});
$('#scan-form').addEventListener('submit', (event) => {
  event.preventDefault();
  clearTimeout(typing);
  setTimeout(submitInput, 0);
});
$('#scan-point').addEventListener('change', () => {
  const point = $('#scan-point').value;
  try { localStorage.setItem(POINT_KEY, point); } catch { /* storage blocked */ }
  const url = new URL(location.href);
  if (point) url.searchParams.set('p', point);
  else url.searchParams.delete('p');
  history.replaceState(history.state, '', url);
  setAttendanceLink();
  $('#scan-input').focus();
});

async function start() {
  const params = new URLSearchParams(location.search);
  const urlToken = parseToken(`?t=${params.get('t') || ''}`);
  try {
    client = await conferenceClient();
    const auth = await client.auth.getUser();
    const guest = urlToken
      ? '이 QR은 행사 당일 등록 데스크와 세션 입구에서 운영진이 스캔하는 개인 참가 QR입니다. 본인 QR은 마이페이지에서 언제든 다시 볼 수 있습니다.'
      : '위원장 또는 사무국 계정으로 로그인해 주세요.';
    if (!auth.data?.user) { notice(guest, !urlToken); $('#scan-guest').hidden = false; return; }
    edition = await currentEdition(client);
    const access = requireData(await client.rpc('staff_my_access', { p_year: edition.year }))?.[0];
    if (!SCAN_ROLES.includes(access?.staff_role)) {
      notice(urlToken ? guest : '위원장과 사무국만 참가자 QR을 스캔할 수 있습니다.', !urlToken);
      $('#scan-guest').hidden = false;
      $('#scan-login').hidden = true;
      return;
    }
    if (params.has('t')) {
      params.delete('t');
      history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}`);
    }
    $('#scan-edition-label').textContent = `TVET CO-R&BD ${edition.year} / QR SCAN`;
    $('#scan-workspace').hidden = false;
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && session?.user?.id !== auth.data.user.id)) location.reload();
    });
    await loadPoints();
    bindScanSettings(client, edition, setPoints, params.get('settings') === '1' || !points.some(usable));
    renderLog();
    if (urlToken) {
      $('#scan-input').value = urlToken;
      showResult('ready', null, '촬영한 QR을 읽었습니다.');
      ($('#scan-point').value ? $('#scan-submit') : $('#scan-point')).focus();
    } else if (points.some(usable)) $('#scan-input').focus();
  } catch (error) { notice(ERRORS[error?.message] || error?.message || '화면을 불러오지 못했습니다.', true); }
}

start();
