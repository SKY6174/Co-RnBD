import { conferenceClient, requireData } from './conference-client.js';

const $ = (selector) => document.querySelector(selector);
const CODE_KEY = 'co_rnbd_checkin_code';
const KINDS = { entrance: '입구', session: '세션', place: '장소' };
const TIME = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' });

function show(kicker, title, detail = '', { ok = false, error = false } = {}) {
  $('#checkin-kicker').textContent = kicker;
  $('#checkin-title').textContent = title;
  $('#checkin-detail').textContent = detail;
  $('#checkin-result').classList.toggle('success', ok);
  $('#checkin-result').classList.toggle('error', error);
}

function storedCode() {
  const fromUrl = (new URLSearchParams(location.search).get('c') || '').trim().toLowerCase();
  try {
    if (fromUrl) sessionStorage.setItem(CODE_KEY, fromUrl);
    return fromUrl || sessionStorage.getItem(CODE_KEY) || '';
  } catch { return fromUrl; }
}

function forgetCode() {
  try { sessionStorage.removeItem(CODE_KEY); } catch { /* storage blocked */ }
}

async function start() {
  const code = storedCode();
  if (!/^[0-9a-f]{24}$/.test(code)) {
    show('QR CODE', 'QR 코드를 인식하지 못했습니다.', '행사장에 게시된 QR 코드를 휴대폰 기본 카메라로 다시 스캔해 주세요.', { error: true });
    return;
  }
  if (!new URLSearchParams(location.search).get('c')) history.replaceState(null, '', `?c=${code}`);
  try {
    const client = await conferenceClient();
    const auth = await client.auth.getUser();
    if (!auth.data?.user) {
      show('LOGIN', '로그인이 필요합니다.', '참가 신청에 사용한 계정으로 로그인하면 이 화면으로 돌아와 바로 체크인됩니다.');
      $('#checkin-login').hidden = false;
      return;
    }
    const row = requireData(await client.rpc('attendee_check_in', { p_code: code }))?.[0];
    const place = row?.point_label ? `${KINDS[row.point_kind] || ''} · ${row.point_label}` : '';
    const at = row?.checked_in_at ? TIME.format(new Date(row.checked_in_at)) : '';
    switch (row?.result) {
      case 'checked_in':
        forgetCode();
        show('CHECKED IN', '체크인되었습니다.', `${place} · ${at} KST. 즐거운 행사 되세요.`, { ok: true });
        break;
      case 'already':
        forgetCode();
        show('CHECKED IN', '이미 체크인되어 있습니다.', `처음 체크인한 시각: ${at} KST. 이 QR 스캔(${place})은 참석 통계에 반영했습니다.`, { ok: true });
        break;
      case 'not_confirmed':
        show('NOT CONFIRMED', '아직 참가 확정 전입니다.', '참가가 확정된 후 체크인할 수 있습니다. 현장 등록 데스크로 와 주세요.', { error: true });
        $('#checkin-registration').hidden = false;
        break;
      case 'cancelled':
        show('CANCELLED', '취소된 참가 신청입니다.', '현장 등록 데스크로 와 주세요.', { error: true });
        break;
      case 'no_registration':
        show('NO REGISTRATION', '이 계정의 참가 신청이 없습니다.', '참가 신청한 계정으로 로그인했는지 확인하거나 현장 등록 데스크로 와 주세요.', { error: true });
        $('#checkin-registration').hidden = false;
        break;
      case 'inactive':
        show('NOT ACTIVE', '지금은 사용할 수 없는 QR 코드입니다.', `${place ? place + ' QR은 ' : ''}운영 시간이 아니거나 사용이 중지되었습니다. 등록 데스크에 문의해 주세요.`, { error: true });
        break;
      default:
        forgetCode();
        show('QR CODE', '유효하지 않은 QR 코드입니다.', '행사장에 게시된 QR 코드인지 확인해 주세요.', { error: true });
    }
  } catch {
    show('ERROR', '체크인하지 못했습니다.', '네트워크 상태를 확인하고 QR 코드를 다시 스캔해 주세요. 계속되면 등록 데스크에 문의해 주세요.', { error: true });
  }
}

start();
