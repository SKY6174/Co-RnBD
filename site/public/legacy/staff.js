import { portalSession, conferenceClient, escapeHtml, requireData } from './conference-client.js';
import { clearRosterExport, configureRosterExports, exportTime, setRosterExport } from './roster-export.js';

const $ = (selector) => document.querySelector(selector);
const ROLES = { chair: '위원장', co_chair: '공동위원장', organizing_chair: '조직위원장', organizing_member: '조직위원', program_chair: '학술위원장', program_member: '학술위원', secretariat: '사무국' };
const CATEGORIES = { student: '학생·졸업생', faculty: '교원·연구자', industry: '기업·기관', other: '기타', presenter: '논문·사례 발표자' };
const REG_STATES = { applied: '확인 대기', confirmed: '참가 확정', cancelled: '취소' };
const PAYMENT = { unpaid: '납부 확인 전', paid: '납부 확인', waived: '면제', refunded: '환불' };
const METHODS = { transfer: '계좌이체', cash: '현금', other: '기타' };
const PAPER_STATES = { submitted: '접수', under_review: '심사 중', revision: '수정 요청', accepted: '채택', rejected: '반려', withdrawn: '철회' };
const STAGES = { waiting: '심사 전', reviewing: '심사 중', deciding: '판정 대기', decided: '심사 후', withdrawn: '철회' };
const TRACKS = { master_eng: '전문기술석사 (공학)', master_sci: '전문기술석사 (자연과학)', industry_joint: '산학공동기술개발과제', convergence_etc: '기타 산학융합과제' };
const LEGACY_TRACKS = { applied: 'master_eng', industry: 'industry_joint', convergence: 'convergence_etc', education: 'convergence_etc' };
const COMMITTEE = { reviewer: '심사위원', associate_editor: '분야 담당 학술위원' };
const ORG_ROLES = { co_chair: '공동위원장', organizing_chair: '조직위원장', organizing_member: '조직위원', program_chair: '학술위원장', program_member: '학술위원', secretariat: '사무국' };
const PROVIDERS = { email: '이메일', naver: '네이버', google: 'Google' };
const SESSION_LISTS = ['session_chairs', 'session_attendance'];
const pendingRegistrations = new Set();
const ACTIONS = { confirm: '참가 확정', checkin: '체크인', cancel: '신청 취소' };
const PROMPTS = {
  confirm: '참가를 확정할까요?',
  checkin: '현장 체크인을 기록할까요? 체크인 후에는 신청을 취소할 수 없습니다.',
  cancel: '참가 신청을 취소할까요? 이 처리는 되돌릴 수 없습니다.',
};
const DONE = { confirm: '참가를 확정했습니다.', checkin: '체크인을 기록했습니다.', cancel: '신청을 취소했습니다.' };
const REGISTRATION_ERRORS = {
  'Only confirmed registrations that are not checked in can be checked in': '참가 확정 후 체크인 전인 신청만 처리할 수 있습니다.',
  'Checked-in or cancelled registrations cannot be cancelled': '체크인했거나 이미 취소된 신청입니다.',
  'Only pending registrations can be confirmed': '이미 처리된 신청입니다. 새로고침 후 확인해 주세요.',
  'Registration desk access required': '등록 확인 권한이 없습니다. 새로고침해 주세요.',
  'Registration not found': '신청을 찾을 수 없습니다. 새로고침 후 확인해 주세요.',
};
const providerText = (row) => (row.providers || []).map((key) => PROVIDERS[key] || key).join(' · ') || '—';
const verificationText = (row) => row.verified ? '인증 완료' : '인증 전';
const reviewerTrack = (row) => label(TRACKS, track(row));
const reviewerRole = (row) => label(COMMITTEE, row.committee_role);
const reviewerAccount = (row) => row.has_account ? '연결됨' : '미가입';
const reviewerActive = (row) => row.active ? '예' : '아니오';
const ACCOUNT_STATES = { active: '연결됨', unverified: '인증 대기', pending: '가입 대기', no_email: '이메일 미등록' };
const PRESENTATIONS = { oral: '구두', poster: '포스터', demo: '시연' };
const FINAL_TYPES = { ...PRESENTATIONS, pending: '미확정' };
const BATCH_SIZE = 500;
const PAGE_SIZE = 25;
const DATE_TIME = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Seoul' });
const NUMBER = new Intl.NumberFormat('ko-KR');
const dateTime = (value) => value ? DATE_TIME.format(new Date(value)) : '';
const day = (value) => value.slice(5);
const won = (value) => value == null ? '' : NUMBER.format(value) + '원';
const count = (rows, match) => rows.filter(match).length;
const dates = (rows) => [...new Set(rows.flatMap((row) => row.attendance_days || []))].sort();
const track = (row) => LEGACY_TRACKS[row.track] || row.track;
const finalType = (row) => row.status === 'accepted' ? row.final_presentation || 'pending' : '';
const label = (map, value) => map[value] || value;
const display = (value) => escapeHtml(value == null || value === '' ? '—' : value);
const detail = (...values) => values.filter(Boolean).join(' · ');
const memberName = (row) => row.full_name?.trim() || '이름 미입력';

// A matching name is a review hint only. Keep every account and its own actions.
function groupMemberAccounts(accounts) {
  const groups = new Map();
  for (const account of accounts) {
    const key = account.full_name?.trim().normalize('NFC') || account;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(account);
  }
  return Array.from(groups.values()).flatMap((group) => {
    if (group.length === 1) return group;
    const verified = count(group, (account) => account.verified);
    const state = verified === 0 ? 'none' : verified === 1 ? 'one' : 'multiple';
    for (const account of group) {
      account.sameName = state;
      account.nameNote = `같은 이름의 계정 ${group.length}개 · 인증 완료 ${verified}개`;
    }
    return group.sort((a, b) => Number(b.verified) - Number(a.verified));
  });
}

let superAdmin = false;
function canFillName(row) {
  return superAdmin && row?.email && !row.full_name?.trim() && (row.desk?.id || row.signed_up_at);
}

function nameAction(row) {
  if (!canFillName(row)) return '';
  return `<button type="button" class="operations-button secondary" data-name-row="${rows.indexOf(row)}"
    aria-haspopup="dialog" aria-label="${escapeHtml(row.email)} 이름 등록">이름 등록</button>`;
}

function stage(row) {
  if (row.status === 'withdrawn') return 'withdrawn';
  if (['revision', 'accepted', 'rejected'].includes(row.status)) return 'decided';
  if (row.reviews_submitted >= 2) return 'deciding';
  return row.reviewers_assigned ? 'reviewing' : 'waiting';
}

function registrationActions(row) {
  if (!row.desk?.id || row.checked_in_at || row.status === 'cancelled') return '';
  const primary = row.status === 'applied' ? 'confirm' : 'checkin';
  const disabled = pendingRegistrations.has(row.desk.id) ? ' disabled' : '';
  return `<div class="desk-actions">${[primary, 'cancel'].map((action) =>
    `<button type="button" class="operations-button${action === 'cancel' ? ' secondary' : ''}" data-registration="${escapeHtml(row.desk.id)}" data-action="${action}" aria-label="등록연번 ${escapeHtml(row.registration_serial)} ${ACTIONS[action]}"${disabled}>${ACTIONS[action]}</button>`
  ).join('')}</div>`;
}

const DESK_COLUMN = ['등록 확인',
  (r) => r.desk?.action ? detail(ACTIONS[r.desk.action], r.desk.by || '운영진') : '처리 기록 없음',
  (r) => dateTime(r.desk?.at), null, registrationActions];

const LISTS = {
  registrations: {
    title: '등록 현황',
    description: '참가 신청, 등록비 납부, 행사일별 참가 확정 인원을 확인합니다.',
    rpc: 'staff_list_registrations',
    exportTitle: '등록자 명단',
    exportColumns: [
      ['등록연번', 14, (r) => r.registration_serial],
      ['등록번호', 15, (r) => r.registration_no],
      ['이름', 16, (r) => r.full_name],
      ['소속기관', 26, (r) => r.affiliation],
      ['부서·학과', 24, (r) => r.department],
      ['직위', 16, (r) => r.position_title],
      ['이메일', 34, (r) => r.email],
      ['등록 상태', 16, (r) => label(REG_STATES, r.status), Object.values(REG_STATES)],
      ['운영진 역할', 18, (r) => ROLES[r.appointment], Object.values(ROLES)],
      ['자동 등록', 15, (r) => r.staff_registered ? '예' : '아니요', ['예', '아니요']],
      ['참가 구분', 21, (r) => label(CATEGORIES, r.category), Object.values(CATEGORIES)],
      ['참가일', 27, (r) => (r.attendance_days || []).join(', ')],
      ['납부 상태', 18, (r) => label(PAYMENT, r.payment_status), Object.values(PAYMENT)],
      ['등록비(원)', 16, (r) => r.fee_amount, 'number'],
      ['납부 방법', 15, (r) => METHODS[r.payment_method], Object.values(METHODS)],
      ['납부일(KST)', 22, (r) => exportTime(r.paid_at), 'time'],
      ['체크인(KST)', 22, (r) => exportTime(r.checked_in_at), 'time'],
      ['신청일(KST)', 22, (r) => exportTime(r.applied_at), 'time'],
    ],
    search: '등록연번, 등록번호, 이름, 소속, 이메일, 입금자명',
    searchExtra: (r) => (r.full_name || '').replace(/\s+/g, '') + r.registration_serial,
    filters: [
      ['status', '등록 상태', { ...REG_STATES, waiting: '확정 · 체크인 전', checked: '체크인 완료' },
        (r) => r.status === 'confirmed' ? ['confirmed', r.checked_in_at ? 'checked' : 'waiting'] : r.status],
      ['category', '참가 구분', { general: '일반 참가 전체', ...CATEGORIES }, (row) => row.category],
      ['payment', '납부 상태', PAYMENT, (row) => row.payment_status],
      ['day', '참가일', null, (row) => row.attendance_days || []],
    ],
    columns: [
      ['등록자', memberName, (r) => detail(`등록연번 ${r.registration_serial || '—'}`, `등록번호 ${r.registration_no}`, r.affiliation, r.department, r.position_title, r.email), null, nameAction],
      ['등록 상태', (r) => label(REG_STATES, r.status),
        (r) => detail(ROLES[r.appointment], r.staff_registered ? '운영진 자동 등록' : ''), (r) => r.status],
      ['참가 구분·일자', (r) => label(CATEGORIES, r.category), (r) => (r.attendance_days || []).map(day).join(', ')],
      ['납부', (r) => label(PAYMENT, r.payment_status), (r) => detail(won(r.fee_amount), METHODS[r.payment_method], dateTime(r.paid_at)), (r) => r.payment_status],
      ['체크인', (r) => dateTime(r.checked_in_at)],
      ['신청일', (r) => dateTime(r.applied_at)],
    ],
    summary(rows) {
      const active = rows.filter((r) => r.status !== 'cancelled');
      const confirmed = active.filter((r) => r.status === 'confirmed');
      const paid = active.filter((r) => r.payment_status === 'paid');
      const paidAmount = paid.reduce((sum, r) => sum + (r.fee_amount || 0), 0);
      return metrics([
        ['유효 등록', active.length, '명', `운영진 자동 등록 ${count(active, (r) => r.staff_registered)}명 포함 · 취소 ${count(rows, (r) => r.status === 'cancelled')}명`],
        ['확인 대기', count(active, (r) => r.status === 'applied'), '명', '신청 접수'],
        ['참가 확정', confirmed.length, '명', `발표자 ${count(confirmed, (r) => r.category === 'presenter')}명`],
        ['체크인', count(confirmed, (r) => r.checked_in_at), '명', '확정 인원 기준'],
      ]) + breakdowns(
        breakdown('등록비 납부', `유효 등록 기준 · 납부 확인 ${won(paidAmount)}`,
          Object.entries(PAYMENT).map(([key, text]) => [text, count(active, (r) => r.payment_status === key)]), active.length, '명'),
        breakdown('일자별 참가 확정', '양일 참가자는 각 날짜에 한 번씩 집계합니다.',
          dates(active).map((value) => [day(value), count(confirmed, (r) => r.attendance_days?.includes(value))]), confirmed.length, '명'),
      );
    },
  },
  submissions: {
    title: '접수·판정 통계',
    description: '현재 제출본의 심사 진행과 판정, 희망·확정 발표 유형을 확인합니다.',
    rpc: 'staff_list_submissions',
    exportColumns: [
      ['연번', 10, (r) => r.receipt_no, 'number'],
      ['접수번호', 15, (r) => r.paper_no],
      ['원고 제목', 56, (r) => r.title],
      ['모집 분야', 30, (r) => label(TRACKS, track(r)), Object.values(TRACKS)],
      ['제출자', 16, (r) => r.submitter_name],
      ['소속기관', 26, (r) => r.submitter_affiliation],
      ['이메일', 34, (r) => r.submitter_email],
      ['저자', 40, (r) => r.authors],
      ['제출일(KST)', 22, (r) => exportTime(r.submitted_at), 'time'],
      ['심사 단계', 16, (r) => STAGES[stage(r)], Object.values(STAGES)],
      ['심사 배정(명)', 17, (r) => r.reviewers_assigned, 'number'],
      ['심사 제출(명)', 17, (r) => r.reviews_submitted, 'number'],
      ['원고 상태', 16, (r) => label(PAPER_STATES, r.status), Object.values(PAPER_STATES)],
      ['희망 발표', 15, (r) => label(PRESENTATIONS, r.preferred_presentation), Object.values(PRESENTATIONS)],
      ['확정 발표', 15, (r) => label(FINAL_TYPES, finalType(r)), Object.values(FINAL_TYPES)],
    ],
    search: '접수번호, 원고 제목, 제출자, 저자',
    filters: [
      ['stage', '심사 단계', STAGES, stage],
      ['status', '원고 상태', PAPER_STATES, (row) => row.status],
      ['track', '모집 분야', TRACKS, track],
      ['preferred', '희망 발표', PRESENTATIONS, (row) => row.preferred_presentation],
      ['final', '확정 발표', FINAL_TYPES, finalType],
    ],
    columns: [
      ['원고', (r) => r.title, (r) => detail(r.paper_no, label(TRACKS, track(r)))],
      ['심사 단계', (r) => STAGES[stage(r)], (r) => r.reviewers_assigned ? `의견 제출 ${r.reviews_submitted}/${r.reviewers_assigned}` : '', stage],
      ['원고 상태', (r) => label(PAPER_STATES, r.status), null, (r) => r.status],
      ['희망 발표', (r) => label(PRESENTATIONS, r.preferred_presentation)],
      ['확정 발표', (r) => label(FINAL_TYPES, finalType(r))],
      ['제출자·저자', (r) => r.submitter_name, (r) => detail(r.submitter_affiliation, r.submitter_email, r.authors)],
      ['제출일', (r) => dateTime(r.submitted_at)],
    ],
    summary(rows) {
      const active = rows.filter((r) => r.status !== 'withdrawn');
      const accepted = active.filter((r) => r.status === 'accepted');
      const byStage = (key) => count(rows, (r) => stage(r) === key);
      const byStatus = (key) => count(rows, (r) => r.status === key);
      return metrics([
        ['유효 투고', active.length, '편', `철회 ${byStage('withdrawn')}편`],
        ['심사 전', byStage('waiting'), '편', '심사위원 배정 대기'],
        ['심사 중', byStage('reviewing'), '편', '심사의견 제출 진행'],
        ['판정 대기', byStage('deciding'), '편', '심사의견 2건 이상 제출'],
        ['심사 후', byStage('decided'), '편', '수정 요청 · 채택 · 반려'],
      ]) + breakdowns(
        breakdown('판정 결과', '현재 원고 상태 기준',
          ['revision', 'accepted', 'rejected'].map((key) => [PAPER_STATES[key], byStatus(key)]), byStage('decided'), '편'),
        breakdown('희망 발표 유형', '철회를 제외한 제출 원고 기준',
          Object.entries(PRESENTATIONS).map(([key, text]) => [text, count(active, (r) => r.preferred_presentation === key)]), active.length, '편'),
        breakdown('확정 발표 유형', '채택 원고 기준',
          Object.entries(FINAL_TYPES).map(([key, text]) => [text, count(accepted, (r) => finalType(r) === key)]), accepted.length, '편'),
      );
    },
  },
  reviewers: {
    title: '심사위원 활동',
    description: '배정·제출·거절 건수는 이번 회차의 계정별 합계입니다. 여러 분야에 등록한 위원은 각 행에 같은 건수가 표시됩니다.',
    rpc: 'staff_list_reviewers',
    exportColumns: [
      ['이름', 16, (r) => r.display_name],
      ['소속기관', 26, (r) => r.affiliation],
      ['이메일', 34, (r) => r.email],
      ['분야', 30, reviewerTrack, Object.values(TRACKS)],
      ['역할', 24, reviewerRole, Object.values(COMMITTEE)],
      ['계정', 15, reviewerAccount, ['연결됨', '미가입']],
      ['활성', 12, reviewerActive, ['예', '아니오']],
      ['배정(계정 전체)', 21, (r) => r.assigned, 'number'],
      ['제출(계정 전체)', 21, (r) => r.submitted, 'number'],
      ['거절(계정 전체)', 21, (r) => r.declined, 'number'],
    ],
    search: '이름, 소속, 이메일, 분야',
    columns: [
      ['이름', (r) => r.display_name, (r) => detail(r.affiliation, r.email)],
      ['분야', reviewerTrack],
      ['역할', reviewerRole],
      ['계정', reviewerAccount],
      ['활성', reviewerActive],
      ['배정·제출·거절', (r) => `${r.assigned} · ${r.submitted} · ${r.declined}`],
    ],
  },
  session_chairs: {
    title: '좌장 현황',
    description: '발표 세션별 좌장과 보고서 제출 여부를 확인합니다.',
    rpc: 'staff_list_session_chairs',
    get exportColumns() {
      return [
        ['세션명', 42, (r) => r.session_title],
        ['발표 유형', 15, (r) => label(PRESENTATIONS, r.session_type), Object.values(PRESENTATIONS)],
        ['장소', 22, (r) => r.room],
        ['시작(KST)', 22, (r) => exportTime(r.starts_at), 'time'],
        ['종료(KST)', 22, (r) => exportTime(r.ends_at), 'time'],
        ['좌장 이름', 16, (r) => r.chair_name],
        ['소속기관', 26, (r) => r.chair_affiliation],
        ...(sessionChairOnly ? [] : [['이메일', 34, (r) => r.chair_email]]),
        ['발표 수', 13, (r) => r.presentations, 'number'],
        ['보고서', 14, (r) => r.report_submitted_at ? '제출' : '미제출', ['제출', '미제출']],
        ['제출일(KST)', 22, (r) => exportTime(r.report_submitted_at), 'time'],
        ['공개 여부', 15, (r) => r.is_published ? '공개' : '비공개', ['공개', '비공개']],
      ];
    },
    search: '세션명, 좌장 이름, 소속, 이메일',
    columns: [
      ['세션', (r) => r.session_title, (r) => detail(label(PRESENTATIONS, r.session_type), r.room)],
      ['시간', (r) => dateTime(r.starts_at), (r) => r.ends_at ? `종료 ${dateTime(r.ends_at)}` : ''],
      ['좌장', (r) => r.chair_name, (r) => detail(r.chair_affiliation, r.chair_email)],
      ['발표', (r) => `${r.presentations}편`],
      ['보고서', (r) => r.report_submitted_at ? `제출 ${dateTime(r.report_submitted_at)}` : '미제출'],
      ['공개', (r) => r.is_published ? '공개' : '비공개'],
    ],
  },
  session_attendance: {
    title: '세션 참석 현황',
    description: '입구에서 개인 QR을 스캔한 참석자를 세션별로 확인합니다.',
    rpc: 'checkin_session_attendees',
    get exportColumns() {
      const selected = $('#staff-session-point').value;
      const point = sessionPoints.find((row) => row.point_id === selected);
      const name = point ? sessionName(point) : '';
      const start = exportTime(point?.starts_at);
      return [
        ['세션명', 42, () => name],
        ['시작(KST)', 22, () => start, 'time'],
        ['이름', 16, (r) => r.full_name],
        ['소속기관', 26, (r) => r.affiliation],
        ...(sessionChairOnly ? [] : [
          ['등록연번', 14, (r) => String(r.registration_serial ?? '')],
          ['스캔 시각(KST)', 22, (r) => exportTime(r.scanned_at), 'time'],
        ]),
      ];
    },
    search: '등록연번, 이름, 소속',
    columns: [
      ['참석자', (row) => row.full_name, (row) => row.affiliation],
      ['등록연번', (row) => row.registration_serial],
      ['스캔 시각 (KST)', (row) => dateTime(row.scanned_at)],
    ],
    summary() {
      const total = sessionPoints.reduce((sum, point) => sum + point.scanned, 0);
      return metrics([
        ['스캔 준비 세션', count(sessionPoints, (row) => row.point_id), '개', '스캔 위치가 연결된 세션'],
        ['세션 참석 합계', total, '명', '여러 세션에 참석하면 세션마다 집계'],
      ]) + breakdowns(breakdown(
        '세션별 참석 인원', '한 세션에서 한 사람을 한 번씩 집계합니다.',
        sessionPoints.map((point) => [sessionName(point), point.scanned]),
        Math.max(1, ...sessionPoints.map((point) => point.scanned)), '명',
      ));
    },
  },
  members: {
    title: '회원가입 현황',
    description: '같은 이름의 계정이 여러 개면 이메일 인증을 마친 계정을 먼저 표시합니다. 동명이인일 수 있으니 소속과 이메일을 확인하세요.',
    rpc: 'staff_list_members',
    exportColumns: [
      ['이름', 16, memberName],
      ['소속기관', 26, (r) => r.affiliation],
      ['이메일', 34, (r) => r.email],
      ['가입 방식', 24, providerText],
      ['이메일 인증', 17, verificationText, ['인증 완료', '인증 전']],
      ['가입일(KST)', 22, (r) => exportTime(r.signed_up_at), 'time'],
      ['최근 로그인(KST)', 23, (r) => exportTime(r.last_sign_in_at), 'time'],
      ['같은 이름의 계정', 38, (r) => r.nameNote],
    ],
    search: '이름, 소속, 이메일',
    filters: [
      ['provider', '가입 방식', PROVIDERS, (row) => row.providers || []],
      ['verified', '이메일 인증', { yes: '인증 완료', no: '인증 전' }, (row) => row.verified ? 'yes' : 'no'],
      ['same-name', '같은 이름의 계정', { all: '2개 이상', one: '인증 1개', multiple: '인증 2개 이상', none: '모두 인증 전' },
        (row) => row.sameName ? ['all', row.sameName] : []],
    ],
    columns: [
      ['회원', memberName, (r) => detail(r.affiliation, r.email, r.nameNote), null, nameAction],
      ['가입 방식', providerText],
      ['이메일 인증', verificationText, null, (r) => r.verified ? 'active' : 'pending'],
      ['가입일', (r) => dateTime(r.signed_up_at)],
      ['최근 로그인', (r) => dateTime(r.last_sign_in_at)],
    ],
    summary(rows) {
      const by = (key) => count(rows, (r) => (r.providers || []).includes(key));
      return metrics([
        ['전체 계정', rows.length, '개', `인증 완료 ${NUMBER.format(count(rows, (r) => r.verified))}개 · 인증 전 ${NUMBER.format(count(rows, (r) => !r.verified))}개`],
        ['이메일', by('email'), '개', '이메일·비밀번호 가입'],
        ['네이버', by('naver'), '개', '네이버 로그인'],
        ['Google', by('google'), '개', 'Google 로그인'],
      ]) + breakdowns(breakdown('가입 방식', '여러 방식을 연결한 회원은 각 방식에 한 번씩 집계합니다.',
        Object.entries(PROVIDERS).map(([key, text]) => [text, by(key)]), rows.length, '개'),
      breakdown('이용 현황', '전체 계정 기준',
        [['이메일 인증 완료', count(rows, (r) => r.verified)], ['로그인한 적 있음', count(rows, (r) => r.last_sign_in_at)]], rows.length, '개'));
    },
  },
  committee: {
    title: '위원회 현황',
    description: '위원장·위원·사무국의 계정 연결과 열람 권한 상태를 확인합니다.',
    rpc: 'staff_list_committee',
    exportColumns: [
      ['이름', 16, (r) => r.full_name],
      ['소속기관', 26, (r) => r.affiliation],
      ['이메일', 34, (r) => r.email],
      ['역할', 17, (r) => label(ORG_ROLES, r.staff_role), Object.values(ORG_ROLES)],
      ['계정 상태', 18, (r) => label(ACCOUNT_STATES, r.account_state), Object.values(ACCOUNT_STATES)],
      ['열람 기한(KST)', 22, (r) => exportTime(r.expires_at), 'time'],
      ['최근 열람(KST)', 22, (r) => exportTime(r.last_access_at), 'time'],
    ],
    search: '이름, 소속, 이메일',
    filters: [
      ['role', '역할', ORG_ROLES, (row) => row.staff_role],
      ['account', '계정 상태', ACCOUNT_STATES, (row) => row.account_state],
    ],
    columns: [
      ['이름', (r) => r.full_name, (r) => detail(r.affiliation, r.email)],
      ['역할', (r) => label(ORG_ROLES, r.staff_role)],
      ['계정 상태', (r) => label(ACCOUNT_STATES, r.account_state), null, (r) => r.account_state],
      ['열람 기한', (r) => dateTime(r.expires_at)],
      ['최근 열람', (r) => dateTime(r.last_access_at)],
    ],
    summary(rows) {
      const state = (key) => count(rows, (r) => r.account_state === key);
      return metrics([
        ['위원회 인원', rows.length, '명', '공동위원장 · 조직 · 학술 · 사무국'],
        ['연결됨', state('active'), '명', '로그인해 현황 열람 가능'],
        ['가입 대기', state('pending') + state('unverified'), '명', `인증 대기 ${state('unverified')}명 포함`],
        ['이메일 미등록', state('no_email'), '명', '운영 관리에서 등록'],
      ]) + breakdowns(breakdown('역할별 연결', '연결됨 / 전체',
        Object.entries(ORG_ROLES).map(([key, text]) => [`${text} (${count(rows, (r) => r.staff_role === key)}명 중)`,
          count(rows, (r) => r.staff_role === key && r.account_state === 'active')]), rows.length, '명'));
    },
  },
};

let client;
let edition;
let current;
let rows = [];
let page = 1;
let request;

function metrics(items) {
  return `<dl class="staff-metrics">${items.map(([text, value, unit, note]) => `<div class="staff-metric">
    <dt>${text}</dt><dd>${NUMBER.format(value)}<span>${unit}</span></dd><dd class="staff-metric-note">${note}</dd>
  </div>`).join('')}</dl>`;
}

function breakdowns(...cards) {
  return `<div class="staff-breakdowns">${cards.join('')}</div>`;
}

function breakdown(title, description, items, total, unit) {
  return `<section class="staff-breakdown"><h3>${title}</h3><p>${description}</p>
    ${items.length ? `<ul>${items.map(([text, value]) => `<li><span>${escapeHtml(text)}</span><strong>${NUMBER.format(value)}${unit}</strong>
      <meter aria-hidden="true" min="0" max="${Math.max(total, 1)}" value="${value}"></meter></li>`).join('')}</ul>`
    : '<p class="staff-feedback">집계할 참가일이 없습니다.</p>'}
  </section>`;
}

function renderFilters() {
  const fields = $('#staff-filter-fields');
  const previous = new Map([...fields.querySelectorAll('select')].map((input) => [input.name, input.value]));
  fields.innerHTML = (LISTS[current].filters || []).map(([key, text, options]) => {
    const choices = options ? Object.entries(options) : dates(rows).map((value) => [value, day(value)]);
    return `<label>${text}<select name="${key}"><option value="">전체</option>${choices.map(([value, option]) =>
      `<option value="${escapeHtml(value)}">${escapeHtml(option)}</option>`).join('')}</select></label>`;
  }).join('');
  fields.querySelectorAll('select').forEach((input) => {
    const value = previous.get(input.name);
    if ([...input.options].some((option) => option.value === value)) input.value = value;
  });
}

function render(preserveScroll = false) {
  const spec = LISTS[current];
  const columns = current === 'registrations' && rows.some((row) => row.desk?.id)
    ? [...spec.columns, DESK_COLUMN] : spec.columns;
  const search = $('#staff-search').value.trim().toLocaleLowerCase();
  const activeFilters = (spec.filters || []).map(([key, , , get]) =>
    [$(`#staff-filter-fields [name="${key}"]`).value, get]).filter(([value]) => value);
  const visible = rows.filter((row) => activeFilters.every(([value, get]) => {
    const actual = get(row);
    if (value === 'general') return actual !== 'presenter';
    return Array.isArray(actual) ? actual.includes(value) : value === actual;
  }) && (!search || spec.searchExtra?.(row).toLocaleLowerCase().includes(search) || columns.some(([, main, sub]) =>
    detail(main(row), sub?.(row)).toLocaleLowerCase().includes(search))));
  setRosterExport($('#staff-export'), spec.exportTitle ?? spec.title, edition.year, spec.exportColumns, visible);
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  page = Math.min(page, pages);
  const startIndex = (page - 1) * PAGE_SIZE;
  $('#staff-head').innerHTML = `<tr>${columns.map(([title]) => `<th scope="col">${title}</th>`).join('')}</tr>`;
  const displayed = visible.slice(startIndex, startIndex + PAGE_SIZE);
  $('#staff-body').innerHTML = displayed.map((row) => `<tr>${
    columns.map(([title, main, sub, tone, action], index) => {
      const extra = sub?.(row);
      const value = tone ? `<span class="staff-status" data-state="${escapeHtml(tone(row))}">${display(main(row))}</span>` : display(main(row));
      const cell = `${value}${extra ? `<span class="staff-cell-detail">${escapeHtml(extra)}</span>` : ''}${action?.(row) || ''}`;
      return index === 0 ? `<th scope="row">${cell}</th>` : `<td data-label="${title}">${cell}</td>`;
    }).join('')
  }</tr>`).join('') || `<tr><td colspan="${columns.length}">${rows.length ? '검색 조건에 맞는 항목이 없습니다.' : '아직 등록된 항목이 없습니다.'}</td></tr>`;
  $('#staff-count').textContent = visible.length
    ? `전체 ${rows.length}건 중 ${visible.length}건 일치 · ${startIndex + 1}–${Math.min(startIndex + PAGE_SIZE, visible.length)}건 표시`
    : `전체 ${rows.length}건 중 0건 일치`;
  $('#staff-pagination').hidden = pages === 1;
  $('#staff-page').textContent = `${page} / ${pages}`;
  $('#staff-prev').disabled = page === 1;
  $('#staff-next').disabled = page === pages;
  if (!preserveScroll) $('#staff-table-wrap').scrollTop = 0;
  return displayed;
}

let sessionPoints = [];
const sessionName = (row) => row.label || detail(row.room, row.title);

async function readPages(rpc, args, signal) {
  const rows = [];
  for (let offset = 0; ; offset += BATCH_SIZE) {
    const batch = requireData(await client.rpc(rpc, args).range(offset, offset + BATCH_SIZE - 1).abortSignal(signal)) || [];
    rows.push(...batch);
    if (batch.length < BATCH_SIZE) return rows;
  }
}

function renderSessionControls(preferred) {
  const field = $('#staff-session-point');
  const configured = sessionPoints.filter((row) => row.point_id);
  field.replaceChildren(...configured.map((row) => new Option(detail(dateTime(row.starts_at), sessionName(row)), row.point_id)));
  if (!configured.length) field.add(new Option('스캔 위치가 연결된 세션이 없습니다.', ''));
  field.disabled = !configured.length;
  field.value = configured.some((row) => row.point_id === preferred) ? preferred : configured[0]?.point_id || '';
  const scanLink = $('#staff-scan-link');
  if (sessionChairOnly) return;
  scanLink.href = field.value ? `./checkin-scan.html?p=${field.value}` : './checkin-scan.html?settings=1';
}
// Keep the row in place inside the desktop scroll region or the mobile page.
// A status filter can remove the processed row or even the last page.
function rememberDeskPosition(button) {
  const table = $('#staff-table-wrap');
  const row = button.closest('tr');
  const index = row?.sectionRowIndex ?? -1;
  const bounds = row?.getBoundingClientRect();
  const { scrollTop, scrollLeft } = table;
  const y = window.scrollY;
  const priorPage = page;
  return (displayed) => {
    table.scrollTop = scrollTop;
    table.scrollLeft = scrollLeft;
    window.scrollTo({ top: y, behavior: 'instant' });
    if (index < 0) return;
    const match = displayed.findIndex((item) => item.desk?.id === button.dataset.registration);
    const fallback = page < priorPage ? displayed.length - 1 : Math.min(index, displayed.length - 1);
    const target = $('#staff-body').rows[match >= 0 ? match : fallback];
    if (target && page < priorPage) {
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      table.scrollLeft = scrollLeft;
    } else if (target && bounds.top < window.innerHeight && bounds.bottom > 0) {
      const delta = target.getBoundingClientRect().top - bounds.top;
      if (table.scrollHeight > table.clientHeight) table.scrollTop += delta;
      else window.scrollBy({ top: delta, behavior: 'instant' });
    }
    if (document.activeElement === document.body) {
      if (target) target.tabIndex = -1;
      (target || table).focus({ preventScroll: true });
    }
  };
}

async function load(list, refresh = false, deskButton = null) {
  if (!refresh && list === current) return;
  if (nameDialog.open) nameDialog.close();
  request?.abort();
  const controller = new AbortController();
  request = controller;
  current = list;
  const spec = LISTS[list];
  const feedback = $('#staff-loading');
  if (!refresh) {
    $('#staff-search').value = '';
    $('#staff-filter-fields').replaceChildren();
  }
  // Disable both files without shifting the currently processed registration row.
  clearRosterExport($('#staff-export'), { keepLayout: Boolean(deskButton) });
  if (!deskButton) {
    rows = [];
    $('#staff-body').replaceChildren();
    $('#staff-summary').replaceChildren();
    $('#staff-updated').textContent = '';
    feedback.textContent = '현황을 불러오는 중입니다.';
    feedback.classList.remove('error', 'desk-result');
  }
  if (!refresh) page = 1;
  $('#staff-panel').classList.toggle('registration-panel', list === 'registrations');
  if (!refresh) $('#staff-results').hidden = true;
  $('#staff-results').inert = true;
  $('#staff-refresh').disabled = true;
  document.querySelectorAll('[data-list]').forEach((link) => {
    if (link.dataset.list === list) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
  const academic = list === 'submissions' || list === 'reviewers';
  $('#staff-academic-nav').hidden = !academic;
  const academicLink = $('#staff-academic-link');
  if (academic) academicLink.setAttribute('aria-current', 'location');
  else academicLink.removeAttribute('aria-current');
  const reviewLink = $('#staff-review-workspace');
  reviewLink.hidden = !academic || !reviewManagement;
  if (academic && reviewManagement) {
    reviewLink.href = `./chair.html#${list}`;
    reviewLink.textContent = list === 'reviewers' ? '심사위원 풀' : '접수 원고';
  }
  const isSessionReport = list === 'session_attendance';
  $('#staff-session-controls').hidden = !isSessionReport;
  $('#staff-scan-link').hidden = !isSessionReport || !scanAccess;
  $('#staff-list-title').textContent = spec.title;
  $('#staff-list-description').textContent = spec.description;
  $('#staff-search').placeholder = spec.search;
  try {
    let args = { p_year: edition.year };
    if (isSessionReport) {
      const summary = await readPages(sessionChairOnly ? 'staff_my_sessions' : 'checkin_session_summary', args, controller.signal);
      if (controller.signal.aborted) return;
      const field = $('#staff-session-point');
      const preferred = field.value || new URLSearchParams(location.search).get('p');
      sessionPoints = sessionChairOnly ? summary.map((s) => ({
        ...s, title: s.session_title, point_id: s.connected ? s.session_id : null,
      })) : summary;
      renderSessionControls(preferred);
      args = sessionChairOnly ? { p_session: field.value } : { ...args, p_point: field.value };
    }
    const data = isSessionReport && !$('#staff-session-point').value
      ? [] : await readPages(spec.rpc, args, controller.signal);
    if (controller.signal.aborted) return;
    const restore = deskButton && rememberDeskPosition(deskButton);
    rows = list === 'members' ? groupMemberAccounts(data) : data;
    renderFilters();
    $('#staff-summary').innerHTML = spec.summary?.(rows) || '';
    $('#staff-summary').hidden = !$('#staff-summary').childElementCount;
    const displayed = render(Boolean(restore));
    $('#staff-results').inert = false;
    $('#staff-results').hidden = false;
    $('#staff-updated').textContent = `갱신 ${dateTime(new Date())} KST`;
    if (!deskButton) feedback.textContent = '';
    restore?.(displayed);
    return true;
  } catch (error) {
    if (controller.signal.aborted) return;
    clearRosterExport($('#staff-export'));
    rows = [];
    $('#staff-body').replaceChildren();
    $('#staff-summary').replaceChildren();
    $('#staff-results').hidden = true;
    feedback.classList.remove('desk-result');
    feedback.classList.add('error');
    feedback.textContent = ['Staff list access required', 'Member list access restricted', 'Assigned session chair required'].includes(error.message)
      ? '현재 회차의 열람 권한이 없습니다. 위원장에게 권한을 확인해 주세요.'
      : '현황을 불러오지 못했습니다. 새로고침을 눌러 다시 시도해 주세요.';
  } finally {
    if (request === controller) $('#staff-refresh').disabled = false;
  }
}

let scanAccess = false;
let sessionChairOnly = false;
let reviewManagement = false;
function openSelectedList() {
  const list = location.hash.slice(1);
  if (sessionChairOnly && !SESSION_LISTS.includes(list)) {
    if (list && !Object.hasOwn(LISTS, list) && current) return;
    return load('session_chairs');
  }
  if (Object.hasOwn(LISTS, list)) return load(list);
  if (!list || !current) return load('registrations');
}

$('#staff-refresh').addEventListener('click', () => load(current, true));
$('#staff-session-point').addEventListener('change', () => load('session_attendance', true));
function applyFilters() {
  page = 1;
  render();
}
$('#staff-search').addEventListener('input', applyFilters);
$('#staff-filter-fields').addEventListener('change', applyFilters);
$('#staff-reset').addEventListener('click', () => {
  $('#staff-search').value = '';
  $('#staff-filter-fields').querySelectorAll('select').forEach((input) => { input.selectedIndex = 0; });
  applyFilters();
  $('#staff-search').focus();
});
const nameDialog = $('#staff-name-dialog');
const nameInput = $('#staff-name');
const nameError = $('#staff-name-error');
const nameSave = $('#staff-name-save');
const nameCancel = $('#staff-name-cancel');
let nameTarget;

$('#staff-body').addEventListener('click', (event) => {
  const button = event.target.closest('[data-name-row]');
  if (!button || nameSave.disabled) return;
  const row = rows[button.dataset.nameRow];
  if (!canFillName(row)) return;
  nameTarget = row;
  $('#staff-name-account').textContent = detail(row.registration_serial && `등록연번 ${row.registration_serial}`, row.email);
  nameError.textContent = '';
  nameInput.value = '';
  nameDialog.showModal();
});
nameCancel.addEventListener('click', () => nameDialog.close());
nameDialog.addEventListener('cancel', (event) => {
  if (nameSave.disabled) event.preventDefault();
});
$('#staff-name-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const row = nameTarget;
  if (nameSave.disabled || !canFillName(row) || !rows.includes(row)) return;
  const name = nameInput.value.trim();
  if (!name) {
    nameError.textContent = '이름을 입력해 주세요.';
    nameInput.focus();
    return;
  }
  nameError.textContent = '';
  nameInput.readOnly = nameSave.disabled = nameCancel.disabled = true;
  nameSave.textContent = '저장 중…';
  try {
    const saved = requireData(await client.rpc('fill_missing_member_name', {
      p_name: name, p_email: row.email,
      p_registration_id: row.desk?.id ?? null, p_signed_up_at: row.signed_up_at ?? null,
    }));
    if (!rows.includes(row)) return;
    row.full_name = saved;
    if (current === 'members') rows = groupMemberAccounts(rows);
    nameDialog.close();
    render(true);
    $('#staff-table-wrap').focus({ preventScroll: true });
    $('#staff-loading').classList.remove('error', 'desk-result');
    $('#staff-loading').textContent = `${saved} 님의 이름을 등록했습니다.`;
  } catch (error) {
    if (!rows.includes(row)) return;
    nameError.textContent = ({
      'Member name or account changed': '이미 이름이 등록되었거나 계정 정보가 바뀌었습니다. 창을 닫고 목록을 새로고침해 주세요.',
      'Super admin required': '슈퍼관리자만 이름을 등록할 수 있습니다.',
      'Invalid member name': '이름을 1~120자로 입력해 주세요.',
    })[error.message] || '이름을 등록하지 못했습니다. 다시 시도해 주세요.';
    nameInput.focus();
  } finally {
    nameInput.readOnly = nameSave.disabled = nameCancel.disabled = false;
    nameSave.textContent = '이름 등록';
  }
});

let deskNoticeTimer;
function deskNotice(text, error = false) {
  const feedback = $('#staff-loading');
  clearTimeout(deskNoticeTimer);
  feedback.classList.toggle('error', error);
  feedback.classList.add('desk-result');
  feedback.textContent = text;
  deskNoticeTimer = setTimeout(() => {
    if (!feedback.classList.contains('desk-result') || feedback.textContent !== text) return;
    feedback.textContent = '';
    feedback.classList.remove('desk-result', 'error');
  }, 5000);
}

$('#staff-body').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-registration]');
  if (!button || current !== 'registrations') return;
  const { registration: id, action } = button.dataset;
  const row = rows.find((item) => item.desk?.id === id);
  if (!row || pendingRegistrations.has(id) || !Object.hasOwn(PROMPTS, action)) return;
  const who = `${row.full_name || '신청자'} (등록연번 ${row.registration_serial})`;
  if (!window.confirm(`${who} · ${PROMPTS[action]}`)) return;

  pendingRegistrations.add(id);
  button.closest('.desk-actions').querySelectorAll('button').forEach((item) => { item.disabled = true; });
  try {
    requireData(await client.rpc('registration_desk_update', { p_id: id, p_action: action }));
    if (current === 'registrations' && await load('registrations', true, button)) {
      deskNotice(`${who} · ${DONE[action]}`);
    }
  } catch (error) {
    if (current !== 'registrations') return;
    deskNotice(REGISTRATION_ERRORS[error.message] || '등록을 처리하지 못했습니다. 새로고침 후 다시 시도해 주세요.', true);
  } finally {
    pendingRegistrations.delete(id);
    document.querySelectorAll(`#staff-body button[data-registration="${CSS.escape(id)}"]`).forEach((item) => { item.disabled = false; });
  }
});
$('#staff-prev').addEventListener('click', () => { page -= 1; render(); });
$('#staff-next').addEventListener('click', () => { page += 1; render(); });
$('#staff-table-wrap').addEventListener('keydown', (event) => {
  const table = event.currentTarget;
  if (event.target !== table || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if (table.scrollWidth <= table.clientWidth || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  table.scrollBy(event.key === 'ArrowRight' ? 40 : -40, 0);
});

async function start() {
  const message = $('#staff-message');
  try {
    client = await conferenceClient();
    const { user, access: result } = await portalSession(client);
    if (!user) {
      message.textContent = '운영 현황을 보려면 운영진 계정으로 로그인해 주세요.';
      $('#staff-login').hidden = false;
      return;
    }

    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && session?.user?.id !== user.id)) {
        request?.abort();
        clearRosterExport($('#staff-export'));
        rows = [];
        $('#staff-body').replaceChildren();
        $('#staff-workspace').hidden = true;
        $('#staff-access-card').hidden = true;
        location.reload();
      }
    });

    edition = result.edition;
    const { role, desk_role: deskRole, session_chair: hasSession } = result;
    const access = result.staff_role ? result : null;
    sessionChairOnly = !access && hasSession;
    if (!access && !hasSession) {
      message.textContent = '현재 회차의 명단 열람 권한이 없습니다. 위원회 위원은 마이페이지의 위원회 업무에서 집계를 확인할 수 있습니다.';
      return;
    }
    $('#staff-edition-label').textContent = `TVET CO-R&BD ${edition.year}`;
    $('#staff-access').textContent = sessionChairOnly ? '좌장' : ROLES[access.staff_role] || access.staff_role;
    $('#staff-access-period').textContent = sessionChairOnly ? '현재 회차 담당 세션만 열람'
      : access.expires_at ? `열람 기한 · ${dateTime(access.expires_at)} KST` : '현재 회차 열람 권한';
    $('#staff-access-card').hidden = false;
    $('#staff-chair-link').hidden = !hasSession;
    reviewManagement = (role === 'admin' && !deskRole) || ['chair', 'co_chair', 'program_chair'].includes(deskRole);
    $('#staff-academic-link').hidden = sessionChairOnly || reviewManagement;
    $('#staff-review-link').hidden = sessionChairOnly || !reviewManagement;
    if (sessionChairOnly) {
      document.querySelectorAll('[data-list]').forEach((link) => { link.hidden = !SESSION_LISTS.includes(link.dataset.list); });
      $('.staff-hero h1 + p').textContent = '담당 세션과 해당 세션의 참석자를 확인하세요.';
      Object.assign(LISTS.session_chairs, {
        description: '담당 세션과 좌장 보고서 제출 여부를 확인합니다.',
        rpc: 'staff_my_sessions', search: '세션명, 좌장 이름, 소속',
      });
      Object.assign(LISTS.session_attendance, {
        description: '담당 세션에 입장한 참석자 이름과 소속을 확인합니다.',
        rpc: 'checkin_chair_attendees', search: '이름, 소속',
        columns: LISTS.session_attendance.columns.slice(0, 1),
      });
    }
    configureRosterExports(client, result);
    scanAccess = ['chair', 'secretariat'].includes(access?.staff_role);
    superAdmin = role === 'super_admin';
    const canProcess = superAdmin || access?.staff_role === 'secretariat';
    if (superAdmin) $('#staff-access').textContent = '슈퍼 관리자';
    if (role === 'admin') $('#staff-access').textContent = '관리자';
    $('#staff-admin-monitor').hidden = !superAdmin && role !== 'admin';
    $('#staff-desk-label').hidden = !canProcess;
    if (canProcess) {
      LISTS.registrations.title = '등록 현황(등록 확인)';
      LISTS.registrations.description = '상세 목록에서 참가 확정, 체크인, 신청 취소를 처리합니다. 체크인 후에는 취소할 수 없습니다.';
    }
    message.hidden = true;
    $('#staff-workspace').hidden = false;
    window.addEventListener('hashchange', openSelectedList);
    await openSelectedList();
  } catch {
    message.textContent = '권한을 확인하지 못했습니다. 페이지를 새로고침해 주세요.';
    message.classList.add('error');
  }
}

start();
