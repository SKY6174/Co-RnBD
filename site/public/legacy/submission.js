import { portalSession, conferenceClient, conferenceConfig, renderConferenceContext } from './conference-client.js';

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
// 모집 분야 코드와 화면 표시명 매핑 (신규 4개 분야 및 기존 데이터 호환 코드)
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
const ACTIVE_TRACK_KEYS = ['master_eng', 'master_sci', 'industry_joint', 'convergence_etc'];
const LEGACY_TRACK_MAP = {
  applied: 'master_eng',
  industry: 'industry_joint',
  convergence: 'convergence_etc',
  education: 'convergence_etc',
};
const PRESENTATIONS = { oral: '구두', poster: '포스터', demo: '데모' };
const SESSIONS = {
  oral_1: 'Oral Session 1',
  oral_2: 'Oral Session 2',
  oral_3: 'Oral Session 3',
  poster_1: 'Poster Session 1',
};
const DECISION_LABELS = { accepted: '채택', revision: '수정 후 재제출', rejected: '반려' };
// The decision panel shows the next action and the actual availability of its upload stage.
const DECISION_NEXT = {
  accepted: () => `<ol class="decision-steps">
    <li>${finalUploadsOpen ? '최종본을 <strong>PDF</strong>로 만들어 같은 접수번호에 추가하세요.' : '최종본 제출 단계가 열리면 같은 접수번호에 <strong>최종본 PDF</strong>를 업로드하세요.'} 최초 제출 파일과 수정본은 파일 이력에 보존됩니다.${settings.final_deadline ? ` 최종본 마감 ${esc(formatKst(settings.final_deadline))}.` : ''}</li>
    <li>최종본의 자료집 공개 여부를 선택하고 저장하세요.</li>
    <li><a href="./registration.html">참가 신청</a>에서 <strong>논문·사례 발표자</strong>로 등록하세요. 발표자 등록은 최종본 마감과 같은 날까지 가능합니다.</li>
  </ol>${finalUploadsOpen ? '<a class="text-action" href="#final-file">최종본 첨부로 이동 →</a>' : ''}`,
  revision: () => `<ol class="decision-steps">
    <li>판정 사유와 아래 공개된 심사의견을 확인하고 보완 사항을 반영하세요.</li>
    <li>${revisionsOpen
      ? '같은 접수번호에 <strong>새 HWPX 또는 PDF</strong>를 첨부하고 <strong>수정본 재제출</strong>을 누르세요.'
      : '수정본 재제출 기한이 지났습니다. 학술위원회에 문의해 주세요.'} 최초 제출 파일과 이전 버전은 보존됩니다.</li>
    <li>접수 확인은 투고 이메일로 받습니다. 재제출한 수정본은 다시 심사합니다.</li>
  </ol><p class="field-help">${settings.revision_deadline
    ? `수정본 마감 ${esc(formatKst(settings.revision_deadline))}.`
    : '설정된 수정본 재제출 마감이 없습니다.'}</p>
  ${revisionsOpen ? '<a class="text-action" href="#paper-file">수정본 첨부로 이동 →</a>' : ''}`,
  rejected: () => '<p class="field-help">아쉽지만 이번 학술대회에는 채택되지 않았습니다. 일반 참가 신청은 계속 가능합니다.</p>',
};
const AUTHOR_ACTIONS = { draft: '수정·제출', revision: '수정 요청 확인·재제출', accepted: '채택 결과·최종본 확인' };
const MAX_KEYWORDS = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATUSES = { draft: '초안', submitted: '제출 완료', under_review: '심사 중', revision: '수정 요청', accepted: '채택', rejected: '반려', withdrawn: '철회', declined: '배정 거절' };
const RECOMMENDATIONS = { accept: 'Accept · 채택 권고', revise: 'Accept after revision · 수정 후 채택 권고', reject: 'Reject · 반려 권고' };
const REVIEW_STATES = { assigned: '심사 대기', draft: '임시저장', submitted: '심사 제출', declined: '배정 거절' };
const EMAIL_LINK_TYPES = { 'auth-signup': 'email', 'auth-invite': 'invite', 'auth-magiclink': 'magiclink', 'auth-recovery': 'recovery' };

// 반복 호출되는 날짜 포매터를 싱글톤으로 생성하여 렌더링 속도 최적화
const kstMediumDateTimeFormatter = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const kstMediumDateFormatter = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'medium',
});
const RETURN_DESTINATIONS = { chair: './chair.html', mypage: './mypage.html', 'document-admin': './document-admin.html', registration: './registration.html', staff: './staff.html', 'site-map': './site-map.html', checkin: './checkin.html', 'checkin-scan': './checkin-scan.html' };
let returnTo = location.hash === '#chair' ? 'chair' : new URLSearchParams(location.search).get('returnTo');
try {
  returnTo = returnTo || sessionStorage.getItem('co_rnbd_return_to');
  if (Object.hasOwn(RETURN_DESTINATIONS, returnTo)) sessionStorage.setItem('co_rnbd_return_to', returnTo);
} catch { /* Fixed query destinations work without session storage. */ }
const emailLinkParams = new URLSearchParams(location.hash.slice(1));
// The assignment ID is a navigation hint only. Never fetch or authorize a review by this value.
const reviewLinkId = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value || '') ? value.toLowerCase() : null;
let linkedReview = reviewLinkId(emailLinkParams.get('review'));
let reviewerEntry = Boolean(linkedReview) || new URLSearchParams(location.search).get('reviewer') === '1';
const REVIEW_RETURN = 'co_rnbd_review_return';
try {
  const stored = JSON.parse(sessionStorage.getItem(REVIEW_RETURN) || 'null');
  sessionStorage.removeItem(REVIEW_RETURN);
  if (!reviewerEntry && !returnTo && stored?.until > Date.now()) {
    linkedReview = reviewLinkId(stored.id);
    reviewerEntry = true;
  }
  if (reviewerEntry) sessionStorage.removeItem('co_rnbd_return_to');
} catch { /* Direct links work without session storage. */ }
if (reviewerEntry) {
  returnTo = null;
  $('.portal-main').classList.add('reviewer-entry');
  $('#reviewer-guide').open = true;
  $('#auth-kicker').textContent = 'REVIEWER DESK';
  $('#auth-title').textContent = '심사위원 로그인';
  $('#auth-description').textContent = '심사위원으로 등록한 이메일로 로그인하세요. 처음이라면 아래 순서대로 가입해 주세요.';
  $('#uc-account-option').hidden = true;
}
const emailLink = Object.entries(EMAIL_LINK_TYPES)
  .map(([name, type]) => ({ token_hash: emailLinkParams.get(name), type }))
  .find(({ token_hash }) => token_hash);
let client;
let user;
let profile;
let isChair = false;
let onReviewRoster = false;
let submissionsOpen = false;
let reReviewIds = new Set();
// Reviews of a resubmitted manuscript use the re-review deadline when the chair set one.
const reviewDeadlineFor = (row) => reReviewIds.has(row?.id) && settings.re_review_deadline ? settings.re_review_deadline : settings.review_deadline;
const reviewOpenFor = (row) => settings.reviews_open && beforeDeadline(reviewDeadlineFor(row));
let finalUploadsOpen = false;
let revisionsOpen = true;
let settings;
let edition;
let myPapers = [];
let editor = null;
let reviewRows = [];
let nextWorkspaceAction = () => {};
const countTimers = {};
let isRecovery = new URLSearchParams(location.hash.slice(1)).get('type') === 'recovery'
  || new URLSearchParams(location.search).get('type') === 'recovery'
  || emailLink?.type === 'recovery';

function message(text, error = false, before = $('#phase-overview')) {
  const target = $('#message');
  if (target.nextElementSibling !== before) before.before(target);
  target.textContent = text;
  target.classList.toggle('error', error);
  target.hidden = !text;
  if (text) target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

const UC_DOMAIN = '@uc.ac.kr';
const ucAccount = $('#uc-account');
const emailFields = { login: $('#auth-email'), signup: $('#signup-email'), pending: $('#verify-email') };
const verificationCode = $('#verify-code');
const resendButton = $('#resend-email');

function updateAddressFields() {
  const school = ucAccount.checked;
  for (const input of Object.values(emailFields)) {
    input.setCustomValidity('');
    input.type = school ? 'text' : 'email';
    input.placeholder = school ? '학교 이메일 아이디' : 'name@example.edu';
    input.nextElementSibling.hidden = !school || input.value.includes('@');
  }
  $('#uc-account-help').hidden = !school;
}

function accountEmail(input) {
  const value = input.value.trim().toLowerCase();
  const email = ucAccount.checked && value && !value.includes('@') ? value + UC_DOMAIN : value;
  if (ucAccount.checked && value && (!email.endsWith(UC_DOMAIN) || !EMAIL_RE.test(email))) {
    input.setCustomValidity('사무국 명단에 등록된 @uc.ac.kr 이메일을 입력해 주세요.');
  }
  return input.reportValidity() ? email : '';
}

ucAccount.addEventListener('change', updateAddressFields);
for (const input of Object.values(emailFields)) {
  input.addEventListener('input', updateAddressFields);
}

function showAuthMode(mode) {
  const previous = Object.values(emailFields).find((field) => !field.form.hidden);
  if (previous) emailFields[mode].value = previous.value.trim();
  verificationCode.value = '';
  $('#email-auth-form').hidden = mode !== 'login';
  $('#signup-form').hidden = mode !== 'signup';
  $('#signup-pending').hidden = mode !== 'pending';
  updateAddressFields();
  $('#auth-title').textContent = mode === 'signup' ? '이메일 회원가입' : mode === 'pending' ? '이메일 인증' : reviewerEntry ? '심사위원 로그인' : '계정으로 시작하기';
  $('#auth-description').textContent = mode === 'signup'
    ? reviewerEntry ? '심사위원으로 등록한 이름과 이메일을 입력하고 이메일 인증을 마쳐 주세요.' : '참가자 명단과 증빙에 사용할 이름을 입력하고 이메일 인증을 진행해 주세요.'
    : mode === 'pending' ? '가입·초대 메일을 확인하세요. 버튼이 열리지 않으면 이 화면에 인증번호를 입력하세요. 발송 후 48시간 동안 한 번만 사용할 수 있습니다.'
      : reviewerEntry ? '심사위원으로 등록한 이메일로 로그인하세요. 처음이라면 아래 순서대로 가입해 주세요.'
        : '이메일로 가입하거나 로그인해 원고를 관리하세요. 심사위원에게는 배정된 원고가 추가로 표시됩니다.';
}

function openVerification() {
  showAuthMode('pending');
  (emailFields.pending.value ? verificationCode : emailFields.pending).focus();
}

// A mail link opened in the same tab can change only the fragment, without rerunning start().
window.addEventListener('hashchange', () => {
  const params = new URLSearchParams(location.hash.slice(1));
  if (reviewLinkId(params.get('review')) || Object.keys(EMAIL_LINK_TYPES).some((key) => params.get(key))) location.reload();
  else if (location.hash === '#email-verification' && !user && !isRecovery) openVerification();
});

const ERROR_TEXT = [
  ['A new revision manuscript is required', '이전 파일은 보존됩니다. 수정 요청 이후에 준비한 새 HWPX 또는 PDF를 첨부해 주세요.'],
  ['A submission PDF is required', '원고 파일(HWPX 또는 PDF)을 첨부해야 제출할 수 있습니다.'],
  ['Uploaded manuscript file not found', '저장소에서 원고 파일을 확인할 수 없습니다. 파일을 다시 선택해 주세요.'],
  ['Invalid file format for manuscript stage', '이 제출 단계에서 허용되는 파일 형식을 확인해 주세요.'],
  ['Submissions are not open', '현재 원고 접수 기간이 아닙니다. 초안으로 저장해 두고 접수 일정을 확인해 주세요.'],
  ['revision resubmission deadline has passed', '수정본 재제출 기한이 지났습니다. 학술위원회에 문의해 주세요.'],
  ['Complete your name and affiliation', '원고 제출 전에 내 정보에서 이름·소속기관을 저장해 주세요.'],
  ['Name and affiliation are required', '내 정보에서 이름·소속기관을 저장해 주세요.'],
  ['Complete your profile and expertise', '심사 제출 전에 내 정보에서 이름·소속을 저장하고, 심사위원 명부에 없는 경우 전문 분야(1~3개)도 선택해 주세요.'],
  ['At least one author is required', '저자를 1명 이상 입력해 주세요.'],
  ['Provide 1 to 30 authors', '저자는 1~30명 입력해 주세요.'],
  ['Paper is not editable', '지금은 이 원고를 수정할 수 없습니다. 새로고침 후 상태를 확인해 주세요.'],
  ['Paper cannot change', '지금은 이 원고를 수정할 수 없습니다. 새로고침 후 상태를 확인해 주세요.'],
  ['cannot be withdrawn in its current status', '현재 상태에서는 투고를 철회할 수 없습니다.'],
  ['Review submission is closed', '심사 입력 기간이 아닙니다. 마감 시각을 확인해 주세요.'],
  ['Recommendation, comment and conflict confirmation are required', '권고, 의견(10자 이상), 이해관계 확인을 모두 입력해 주세요.'],
  ['Comment and conflict confirmation are required', '의견과 이해관계 확인을 입력해 주세요.'],
  ['A conflict reason is required', '배정 거절 사유를 입력해 주세요.'],
  ['Submitted reviews cannot return to draft', '제출한 심사는 임시저장으로 되돌릴 수 없습니다. 내용을 고쳐 다시 제출해 주세요.'],
  ['Previous manuscript reviews are read only', '이전 제출본에 대한 심사는 수정할 수 없습니다.'],
  ['Declined review assignments cannot be edited', '거절한 배정은 수정할 수 없습니다.'],
  ['Revoked assignments are read only', '해제된 배정은 수정할 수 없습니다.'],
  ['papers_keywords', `키워드는 쉼표로 구분해 최대 ${MAX_KEYWORDS}개까지 입력할 수 있습니다.`],
  ['The object exceeded the maximum allowed size', '원고 파일은 20 MB 이하만 올릴 수 있습니다.'],
  ['row-level security', '권한이 없어 저장하지 못했습니다. 새로고침 후 다시 시도해 주세요.'],
  ['Failed to fetch', '네트워크 연결을 확인한 뒤 다시 시도해 주세요.'],
];
// DB triggers report English messages; show Korean text to authors and reviewers.
function friendly(error, fallback = '처리하지 못했습니다. 다시 시도해 주세요.') {
  const text = error?.message || '';
  return ERROR_TEXT.find(([key]) => text.includes(key))?.[1] || text || fallback;
}

function check(result) {
  if (result.error) throw result.error;
  return result.data;
}

function needsExpertise() {
  return !onReviewRoster && !(profile?.expertise_tracks || []).length;
}

function hasCompleteProfile() {
  return Boolean(profile?.full_name?.trim() && profile?.affiliation?.trim());
}

const lastDiagnostic = new Map();

function reportSubmissionFailure(stage, reason) {
  const key = stage + '/' + reason;
  const now = Date.now();
  if (now - (lastDiagnostic.get(key) || 0) < 10000) return;
  lastDiagnostic.set(key, now);
  // No session, URL, error text, file name or form values. Never await diagnostics.
  void Promise.resolve().then(() => fetch('/api/submission-diagnostics', {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage, reason }),
  })).catch(() => {});
}

function showTab(name) {
  if (name === 'chair') { if (isChair) location.assign('./chair.html'); return; }
  if (!$(`[data-tab="${name}"]`) || $(`[data-tab="${name}"]`).hidden) return;
  document.querySelectorAll('[data-tab]').forEach((button) => {
    const active = button.dataset.tab === name;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => { panel.hidden = panel.id !== `tab-${name}`; });
  message('');
}

function beforeDeadline(value) {
  return !value || Date.now() <= new Date(value).getTime();
}

function formatKst(value) {
  if (!value) return '마감 시각 미설정';
  return `${kstMediumDateTimeFormatter.format(new Date(value))} KST`;
}

function phaseCard(title, configured, deadline) {
  const open = configured && beforeDeadline(deadline);
  const status = open ? '진행 중' : configured && deadline ? '마감' : '닫힘';
  return `<article><strong>${title}</strong><span class="${open ? 'phase-open' : 'phase-closed'}">${status}</span><br><span>${esc(formatKst(deadline))}</span></article>`;
}

const SETTINGS_COLUMNS = 'submissions_open,submission_deadline,revision_deadline,reviews_open,review_deadline,re_review_deadline,final_uploads_open,final_deadline,notice';

async function loadSettings(editionSettings) {
  const embedded = Array.isArray(editionSettings) ? editionSettings[0] : editionSettings;
  settings = embedded ?? check(await client.from('conference_settings')
    .select(SETTINGS_COLUMNS)
    .eq('edition_year', edition.year).single());
  submissionsOpen = settings.submissions_open && beforeDeadline(settings.submission_deadline);
  finalUploadsOpen = settings.final_uploads_open && beforeDeadline(settings.final_deadline);
  revisionsOpen = beforeDeadline(settings.revision_deadline);
  const publicNotice = settings.notice?.trim() || (submissionsOpen ? '투고 접수 중입니다.' : '투고 접수 준비 중입니다.');
  $('#notice').textContent = settings.submissions_open && !submissionsOpen
    ? `투고 접수 기간이 종료되었습니다. ${publicNotice}`
    : publicNotice;
  $('#submission-pilot-status').textContent = `원고 접수가 ${submissionsOpen ? '열려 있습니다.' : '닫혀 있습니다.'}`;
  $('#phase-overview').innerHTML = phaseCard('원고 접수', settings.submissions_open, settings.submission_deadline)
    + phaseCard('수정본 재제출', true, settings.revision_deadline)
    + phaseCard('심사 입력', settings.reviews_open, settings.review_deadline)
    + (settings.re_review_deadline ? phaseCard('재심사 (수정본)', settings.reviews_open, settings.re_review_deadline) : '')
    + phaseCard('최종본 제출', settings.final_uploads_open, settings.final_deadline);
  $('#new-paper').disabled = !submissionsOpen;
  if (user && profile) renderWorkspaceOverview();
}

async function loadAuthAvailability(config) {
  let authSettings = {};
  try {
    const response = await fetch(`${config.url}/auth/v1/settings`, {
      headers: { apikey: config.publishableKey },
    });
    if (response.ok) authSettings = await response.json();
  } catch { /* Leave providers disabled; the rest of the portal can still load. */ }
  const googleReady = authSettings.external?.google === true;
  const naverReady = config.naverEnabled === true;
  $('[data-login="google"]').disabled = !googleReady;
  $('[data-login="custom:naver"]').disabled = !naverReady;
  $('#auth-availability').textContent = googleReady || naverReady
    ? '이메일 로그인과 연결된 소셜 계정을 이용할 수 있습니다.'
    : '소셜 로그인은 연동 준비 중입니다. 이메일로 가입하거나 로그인할 수 있습니다.';
}

let workspaceReady = false;
let workspaceGeneration = 0;
let workspaceLoad = null;
function loadWorkspace() {
  if (!workspaceLoad) {
    const pending = refreshWorkspace(workspaceGeneration).finally(() => {
      if (workspaceLoad === pending) workspaceLoad = null;
    });
    workspaceLoad = pending;
  }
  return workspaceLoad;
}

async function refreshWorkspace(generation) {
  let current = null;
  let access;
  try {
    ({ user: current, access } = await portalSession(client));
  } catch (error) {
    if (generation !== workspaceGeneration) return;
    if (!/Auth session missing/i.test(error.message)) throw error;
    await client.auth.signOut({ scope: 'local' });
    message('로그인 세션이 만료되었습니다. 다시 로그인해 주세요.');
  }
  if (generation !== workspaceGeneration) return;
  if (!current || current.id !== user?.id) {
    closeAuthor();
    $('#review-form').hidden = true;
    $('#review-form').reset();
    $('#review-id').value = '';
    $('#review-title').textContent = '심사 입력';
    for (const id of ['review-authors', 'review-paper-summary', 'review-state-notice', 'review-due']) {
      document.getElementById(id).textContent = '';
    }
    document.getElementById('review-file-links')?.remove();
  }
  user = current;
  $('.portal-main').classList.toggle('has-workspace', Boolean(user) && !isRecovery);
  $('#recovery-panel').hidden = !isRecovery;
  $('#auth-panel').hidden = Boolean(user) || isRecovery;
  if (!user || isRecovery) {
    $('#workspace').hidden = true;
    if (reviewerEntry && !isRecovery) requestAnimationFrame(() => $('#auth-panel').scrollIntoView({ block: 'start' }));
    return;
  }
  const [profileResult, committeeResult] = await Promise.all([
    client.from('profiles').select('*').eq('user_id', user.id).single(),
    client.from('review_committee').select('committee_role,active,edition_year').eq('user_id', user.id),
  ]);
  if (generation !== workspaceGeneration) return;
  profile = check(profileResult);
  isChair = ['super_admin', 'chair'].includes(access.role);
  $('#welcome').textContent = `${profile.full_name || '회원'}님의 작업 공간`;
  $('#account-email').textContent = profile.email || user.email || '이메일 정보 없음';
  $('#profile-name').value = profile.full_name || '';
  $('#profile-affiliation').value = profile.affiliation || '';
  $('#profile-department').value = profile.department || '';
  $('#profile-position').value = profile.position_title || '';
  $('#profile-orcid').value = profile.orcid || '';
  $('#profile-email').value = profile.email || user.email || '';
  $('#profile-listing-consent').checked = Boolean(profile.committee_listing_consent);
  const normalizedExpertise = (profile.expertise_tracks || []).map((track) => LEGACY_TRACK_MAP[track] || track);
  document.querySelectorAll('[name="expertise-track"]').forEach((input) => {
    input.checked = normalizedExpertise.includes(input.value);
  });
  const committeeRows = check(committeeResult);
  // Reviewers on this year's active roster need no separate expertise selection (same rule as the DB).
  onReviewRoster = committeeRows.some((c) => c.active && c.edition_year === edition.year);
  const adminView = access.role === 'admin' && !access.desk_role;
  $('#submission-chair-links').hidden = !isChair && !access.desk_role && !adminView;
  $('#submission-chair-links strong').textContent = adminView ? '원고 심사 현황 →' : '원고 배정·심사 관리 →';
  const missingName = !profile.full_name?.trim();
  const promptProfile = missingName || ((reviewerEntry || location.hash === '#profile') && !hasCompleteProfile());
  $('#profile-name-prompt').hidden = !missingName;
  if (Object.hasOwn(RETURN_DESTINATIONS, returnTo) && !isRecovery && !promptProfile) {
    try { sessionStorage.removeItem('co_rnbd_return_to'); } catch {}
    location.replace(RETURN_DESTINATIONS[returnTo]);
    return;
  }
  await Promise.all([loadMyPapers(), loadReviews()]);
  // Do not accept input until the initial profile response has populated fields.
  // A late load must also never reopen the workspace after signout/account change.
  if (generation === workspaceGeneration && user?.id === current.id) {
    $('#workspace').hidden = false;
    if (promptProfile) {
      showTab('profile');
      // On narrow screens PageViews reveals the workspace after this DOM update.
      requestAnimationFrame(() => {
        if (generation === workspaceGeneration && user?.id === current.id) {
          $(missingName ? '#profile-name' : '#profile-affiliation').focus();
        }
      });
    } else if (linkedReview) {
      const match = reviewRows.find((row) => row.id === linkedReview && row.review_state !== 'declined');
      if (match) {
        showTab('reviewer');
        await openReview(match.paper_id, match.id);
        linkedReview = null;
      } else {
        $('#review-form').hidden = true;
        message('현재 계정에서 이 심사 배정을 열 수 없습니다. 배정 메일을 받은 계정으로 로그인했는지, 배정이 변경되었는지 확인해 주세요.', true);
      }
    } else if (reviewerEntry && reviewRows.length) {
      showTab('reviewer');
    }
  }
}

function paperCard(paper, action, label) {
  const submitted = paper.submitted_at ? kstMediumDateFormatter.format(new Date(paper.submitted_at)) : '아직 제출하지 않음';
  const sessionLabel = paper.assigned_session
    ? ` · ${SESSIONS[paper.assigned_session] || paper.assigned_session}`
    : paper.final_presentation
      ? ` · ${PRESENTATIONS[paper.final_presentation] || paper.final_presentation} 확정`
      : '';
  const detail = paper.status === 'declined' ? '원고 열람 권한이 종료됐습니다.' : `${TRACKS[paper.track] || '분야 미지정'} · ${submitted}${sessionLabel}`;
  const review = action === 'review' ? reviewRows.find(r => r.paper_id === paper.id) : null;
  const step = ({draft:0,submitted:1,under_review:2,revision:3,accepted:3,rejected:3})[paper.status] ?? 0;
  const next = review ? `내 심사 · ${REVIEW_STATES[review.review_state] || '확인 필요'}` : ({draft:submissionsOpen?'원고 파일과 저자 정보를 확인하고 제출해 주세요.':'초안을 보관하고 투고 접수 기간을 확인해 주세요.',submitted:'접수가 완료되었습니다. 심사 배정을 기다려 주세요.',under_review:'심사가 진행 중입니다. 판정이 공개되면 알려드립니다.',revision:revisionsOpen?'같은 원고에 수정한 파일을 올려 수정본을 제출해 주세요.':'수정본 재제출 기한이 지났습니다. 위원장에게 문의해 주세요.',accepted:finalUploadsOpen?'채택되었습니다. 최종본 PDF 제출과 발표자 등록 절차를 확인해 주세요.':'채택되었습니다. 최종본 제출 단계와 발표자 등록 안내를 확인해 주세요.',rejected:'판정 결과와 심사의견을 확인해 주세요.',withdrawn:paper.submitted_at?'투고를 철회했습니다.':'접수 전에 초안을 철회했습니다.'})[paper.status] || '';
  const journey = paper.status === 'withdrawn' ? '' : review ? `<span class="review-state-tag">${esc(REVIEW_STATES[review.review_state] || '')}</span>` : `<ol class="paper-steps" role="list" aria-label="원고 진행 단계">${['작성','접수','심사','판정'].map((text,index) => `<li class="${index < step ? 'done' : index === step ? 'current' : ''}"${index === step ? ' aria-current="step"' : ''}>${text}</li>`).join('')}</ol>`;
  return `<article class="paper-card"><div class="paper-card-top"><span class="status status-${esc(paper.status)}">${STATUSES[paper.status] || esc(paper.status)}</span><span class="paper-id">${esc(paper.id.slice(0, 8).toUpperCase())}</span></div><h3>${esc(paper.title)}</h3><p>${esc(detail)}</p>${journey}<p class="paper-next">${esc(next)}</p><button type="button" class="card-action" data-action="${action}" data-id="${esc(paper.id)}" aria-label="${esc(label + ' · ' + paper.title)}">${label} <span aria-hidden="true">↗</span></button></article>`;
}

const pendingReview = r => ['assigned','draft'].includes(r.review_state) && ['submitted','under_review'].includes(r.papers?.status);
function goToList(name, filter = 'all') {
  $(`#${name}-search`).value = '';
  $(`#${name}-filter`).value = filter;
  showTab(name);
  renderPaperLists(name);
  $(`#${name}-search`).focus();
}
function renderWorkspaceOverview() {
  const revisions = myPapers.filter(p => p.status === 'revision');
  const drafts = myPapers.filter(p => p.status === 'draft');
  const pending = reviewRows.filter(pendingReview);
  $('#workspace-metrics').innerHTML = [['author','all','내 원고',myPapers.length],['author','revision','수정 요청',revisions.length],['reviewer','pending','남은 심사',pending.length]].map(([name,filter,label,count]) => `<button type="button" data-workspace-list="${name}" data-workspace-filter="${filter}"${name === 'reviewer' && !reviewRows.length ? ' disabled' : ''}><span>${label}</span><strong>${count}<small>편</small></strong><span class="metric-arrow" aria-hidden="true">↗</span></button>`).join('');
  let text, label;
  if (!hasCompleteProfile() || (pending.length && needsExpertise())) {
    text = hasCompleteProfile() ? '심사를 제출하려면 내 정보에서 전문 분야를 1~3개 선택해 주세요.' : '제출 전에 이름·소속기관을 저장해 주세요.';
    label = '내 정보 완성하기'; nextWorkspaceAction = () => {showTab('profile'); $('#profile-name').focus();};
  } else if (revisions.length) {
    text = revisionsOpen ? `수정 요청 원고 ${revisions.length}편이 있습니다. 판정 사유를 확인하고 같은 원고에 수정본을 제출하세요${settings.revision_deadline ? ` (마감 ${formatKst(settings.revision_deadline)})` : ''}.` : `수정 요청 원고 ${revisions.length}편이 있습니다. 수정본 재제출 기한이 지났습니다. 위원장에게 문의하세요.`;
    label = '수정 요청 확인'; nextWorkspaceAction = () => goToList('author','revision');
  } else if (pending.length) {
    text = pending.some(reviewOpenFor) ? `작성할 심사가 ${pending.length}편 있습니다. 이해관계를 확인하고 의견을 제출하세요.` : `작성 대기 심사는 ${pending.length}편이며 현재 심사 입력이 닫혀 있습니다. 운영 단계를 확인하세요.`;
    label = '심사 배정 확인'; nextWorkspaceAction = () => goToList('reviewer','pending');
  } else if (drafts.length) {
    text = `작성 중인 초안이 ${drafts.length}편 있습니다. 초안 저장만으로는 접수되지 않습니다.`;
    label = '작성 중 원고 보기'; nextWorkspaceAction = () => goToList('author','draft');
  } else {
    text = myPapers.length ? '등록된 원고의 접수·심사·판정 상태를 확인하세요. 새 알림은 인증 이메일로도 안내합니다.' : '새 원고를 작성하거나 배정된 업무를 확인하세요. 현재 접수 단계는 위 운영 현황에서 볼 수 있습니다.';
    label = '내 원고 확인'; nextWorkspaceAction = () => goToList('author');
  }
  $('#workspace-next-text').textContent = text;
  $('#workspace-next-action').textContent = label;
}
function renderPaperLists(name) {
  const search = $(`#${name}-search`).value.trim().toLocaleLowerCase();
  const filter = $(`#${name}-filter`).value;
  const all = name === 'author' ? myPapers : reviewRows;
  const rows = all.filter(row => {
    const paper = name === 'author' ? row : row.papers;
    const statusMatches = filter === 'all' || (name === 'author' ? row.status === filter : filter === 'pending' ? pendingReview(row) : row.review_state === filter);
    return statusMatches && (!search || `${paper?.id || row.paper_id} ${paper?.title || ''}`.toLocaleLowerCase().includes(search));
  });
  const target = name === 'author' ? $('#my-papers') : $('#review-list');
  target.innerHTML = rows.map(row => {
    if (name === 'author') return paperCard(row,'author',AUTHOR_ACTIONS[row.status] || '원고 보기');
    const paper = row.papers || {id:row.paper_id,title:'배정 거절 내역',status:'declined'};
    const closed = !reviewOpenFor(row) || !['submitted','under_review'].includes(paper.status);
    return paperCard(paper,'review',row.review_state === 'declined' ? '거절 사유 확인' : closed ? '심사 기록 확인' : row.review_state === 'submitted' ? '심사 확인·수정' : '심사 입력');
  }).join('') || `<p class="empty-state">${all.length ? '검색 조건에 맞는 원고가 없습니다. 검색어 또는 필터를 변경해 주세요.' : name === 'author' ? '아직 작성한 원고가 없습니다. 접수가 시작되면 새 원고를 작성할 수 있습니다.' : '배정된 원고가 없습니다.'}</p>`;
  clearTimeout(countTimers[name]);
  countTimers[name] = setTimeout(() => {$(`#${name}-count`).textContent = `${rows.length}편 표시 · 전체 ${all.length}편`;},180);
}

async function loadMyPapers() {
  const generation = workspaceGeneration, userId = user.id;
  const result = await client.from('papers').select('*')
    .eq('edition_year', edition.year).eq('owner_id', userId).order('created_at', { ascending: false });
  if (generation !== workspaceGeneration || user?.id !== userId) return;
  myPapers = check(result);
  renderPaperLists('author'); renderWorkspaceOverview();
}

async function loadReviews() {
  const generation = workspaceGeneration, userId = user.id;
  const result = await client.from('reviews').select('id,paper_id,review_state,recommendation,comments,conflict_confirmed,submitted_at,decline_reason,manuscript_submitted_at,revoked_at,papers(id,title,abstract,track,status,owner_id,submitted_at,edition_year)').eq('reviewer_id', userId).order('assigned_at', { ascending: false });
  if (generation !== workspaceGeneration || user?.id !== userId) return;
  const rows = check(result)
    .filter((review) => review.papers?.edition_year === edition.year && !review.revoked_at
      && new Date(review.manuscript_submitted_at).getTime() === new Date(review.papers.submitted_at).getTime());
  const ids = rows.length ? check(await client.rpc('my_re_review_ids')) : [];
  if (generation !== workspaceGeneration || user?.id !== userId) return;
  reReviewIds = new Set((ids || []).map((row) => typeof row === 'string' ? row : row.my_re_review_ids));
  reviewRows = rows;
  $('[data-tab="reviewer"]').hidden = reviewRows.length === 0;
  if (!reviewRows.length && $('[data-tab="reviewer"]').getAttribute('aria-selected') === 'true') showTab('author');
  renderPaperLists('reviewer'); renderWorkspaceOverview();
}

$('#workspace-next-action').addEventListener('click', () => nextWorkspaceAction());
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-goto-tab]');
  if (!button) return;
  showTab(button.dataset.gotoTab);
  if (button.dataset.gotoTab === 'profile') $('#profile-name').focus();
});
$('#workspace-metrics').addEventListener('click', event => {
  const button = event.target.closest('[data-workspace-list]');
  if (button) goToList(button.dataset.workspaceList,button.dataset.workspaceFilter);
});
for (const name of ['author','reviewer']) {
  $(`#${name}-search`).addEventListener('input', () => renderPaperLists(name));
  $(`#${name}-filter`).addEventListener('change', () => renderPaperLists(name));
  $(`[data-reset-list="${name}"]`).addEventListener('click', () => goToList(name));
}
$('.portal-tabs').addEventListener('keydown', event => {
  if (!event.target.matches('[data-tab]')) return;
  const tabs = [...document.querySelectorAll('[data-tab]')].filter(tab => !tab.hidden);
  const index = tabs.indexOf(event.target);
  const next = event.key === 'ArrowRight' ? (index+1)%tabs.length : event.key === 'ArrowLeft' ? (index-1+tabs.length)%tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length-1 : -1;
  if (next < 0) return;
  event.preventDefault(); showTab(tabs[next].dataset.tab); tabs[next].focus();
});

function renumberAuthorRows() {
  const rows = [...$('#paper-authors').querySelectorAll('tr')];
  rows.forEach((row, index) => {
    row.querySelectorAll('input').forEach((input) => {
      input.setAttribute('aria-label', `${index + 1}번째 저자 ${input.dataset.authorFieldLabel}`);
    });
    const remove = row.querySelector('[data-remove-author]');
    remove.setAttribute('aria-label', `${index + 1}번째 저자 삭제`);
    remove.disabled = rows.length === 1 || row.querySelector('input').disabled;
  });
  $('#add-author').disabled = rows.length >= 30 || rows[0]?.querySelector('input').disabled;
}

function addAuthorRow(author = {}) {
  const row = document.createElement('tr');
  row.innerHTML = '<td data-label="이름"><input data-author="full_name" data-author-field-label="이름" maxlength="120" required placeholder="이름" /></td><td data-label="소속"><input data-author="affiliation" data-author-field-label="소속" maxlength="200" required placeholder="소속 기관" /></td><td data-label="이메일"><input data-author="email" data-author-field-label="이메일" type="email" maxlength="254" required placeholder="name@example.com" /></td><td data-label="비고"><input data-author="note" data-author-field-label="비고" maxlength="200" placeholder="선택" /></td><td data-label="관리"><button type="button" data-remove-author class="text-action">삭제</button></td>';
  row.querySelectorAll('[data-author]').forEach(input => {
    const rule = $('#author-' + input.dataset.author + '-rule');
    input.value = author[input.dataset.author] || '';
    input.setAttribute('aria-describedby', rule.id);
    const help = document.createElement('small');
    help.className = 'author-limit';
    help.setAttribute('aria-hidden', 'true');
    help.textContent = rule.textContent;
    input.after(help);
  });
  $('#paper-authors').append(row);
  renumberAuthorRows();
  return row;
}

function setAuthorRows(authors) {
  $('#paper-authors').replaceChildren();
  (authors.length ? authors : [{}]).forEach(addAuthorRow);
}

function renderPaperErrors(errors = []) {
  const summary = $('#paper-errors');
  summary.replaceChildren();
  summary.hidden = !errors.length;
  for (const field of $('#paper-form').querySelectorAll('[aria-invalid="true"]')) {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-errormessage');
  }
  $('#paper-form').querySelectorAll('.paper-field-error').forEach(node => node.remove());
  if (editor) editor.errors = errors;
  if (!errors.length) return;
  summary.textContent = `확인이 필요한 항목이 ${errors.length}개 있습니다. 항목을 누르면 입력란으로 이동합니다.`;
  errors.forEach(({ field, text }, index) => {
    const link = document.createElement('button');
    link.type = 'button';
    link.textContent = text;
    link.addEventListener('click', () => field.focus());
    summary.append(link);
    const hint = document.createElement('small');
    hint.id = `paper-field-error-${index}`;
    hint.className = 'paper-field-error';
    hint.textContent = text;
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-errormessage', hint.id);
    field.after(hint);
  });
}

// Share the same trimmed Unicode character count with save-time validation.
function paperTextState(field) {
  const value = field.value.trim();
  const count = [...value].length;
  const min = field.minLength;
  const max = Number(field.dataset.maxLength);
  const problem = count < min ? `${min - count}자 더 입력` : count > max ? `${(count - max).toLocaleString('ko-KR')}자 초과` : '';
  return { value, problem, label: `${count.toLocaleString('ko-KR')} / ${max.toLocaleString('ko-KR')}자` };
}

function keywordState(field) {
  const value = field.value.split(',').map(word => word.trim()).filter(Boolean);
  let problem = '';
  if (value.length > MAX_KEYWORDS) problem = `${value.length - MAX_KEYWORDS}개 줄여 주세요`;
  else if (new Set(value.map(word => word.toLowerCase())).size !== value.length) problem = '중복 키워드를 삭제해 주세요';
  else if (value.some(word => [...word].length > 50)) problem = '키워드별 50자 이하로 줄여 주세요';
  return { value, problem, label: `${value.length} / ${MAX_KEYWORDS}개` };
}

function updatePaperMeter(field) {
  const counter = $('#' + field.id + '-count');
  const keywords = field.id === 'paper-keywords';
  const { value, problem, label } = keywords ? keywordState(field) : paperTextState(field);
  counter.dataset.state = problem ? 'invalid' : 'valid';
  const status = problem || (keywords && !value.length ? '입력 생략 가능' : '요건 충족');
  counter.textContent = `${label} · ${status}`;
}

const meteredFields = [$('#paper-title'), $('#paper-abstract'), $('#paper-keywords')];
for (const field of meteredFields) {
  field.addEventListener('input', () => updatePaperMeter(field));
  field.addEventListener('compositionend', () => updatePaperMeter(field));
}

function readPaperInput(submit) {
  const errors = [];
  const invalid = (field, reason, text) => errors.push({ field, reason, text });
  const { value: title, problem: titleProblem } = paperTextState($('#paper-title'));
  const { value: abstract, problem: abstractProblem } = paperTextState($('#paper-abstract'));
  if (titleProblem) invalid($('#paper-title'), 'title', '원고 제목은 앞뒤 공백을 제외하고 5~250자 입력해 주세요.');
  for (const [id, label] of [['track', '모집 분야'], ['type', '제출 유형'], ['presentation', '희망 발표 형태']]) {
    const field = $('#paper-' + id);
    if (!field.value) invalid(field, 'selection', label + (id === 'type' ? '을' : '를') + ' 선택해 주세요.');
  }
  if (abstractProblem) invalid($('#paper-abstract'), 'abstract', '초록은 앞뒤 공백을 제외하고 20~5,000자 입력해 주세요.');
  const { value: keywords, problem: keywordProblem } = keywordState($('#paper-keywords'));
  if (keywordProblem) invalid($('#paper-keywords'), 'keywords', `키워드 ${keywords.length}개 입력 · ${keywordProblem}. 최대 ${MAX_KEYWORDS}개까지 입력하거나 비워 두세요.`);
  const contact_name = $('#paper-contact-name').value.trim();
  const contact_email = $('#paper-contact-email').value.trim();
  const validEmail = field => !field.validity.typeMismatch && EMAIL_RE.test(field.value.trim());
  if (submit && !contact_name) invalid($('#paper-contact-name'), 'contact', '연락 담당자 이름을 입력해 주세요.');
  if ((submit || contact_email) && !validEmail($('#paper-contact-email'))) {
    invalid($('#paper-contact-email'), 'contact', '연락 이메일을 올바르게 입력해 주세요.');
  }
  const rows = [...$('#paper-authors').rows];
  if (!rows.length || rows.length > 30) invalid($('#add-author'), 'author', '저자는 1~30명 입력해 주세요.');
  const authors = rows.map((row, index) => {
    const field = key => row.querySelector(`[data-author="${key}"]`);
    const full_name = field('full_name').value.trim();
    const affiliation = field('affiliation').value.trim();
    const email = field('email').value.trim();
    const note = field('note').value.trim();
    const label = `${index + 1}번째 저자`;
    if (!full_name) invalid(field('full_name'), 'author', label + ' 이름을 입력해 주세요.' + (rows.length > 1 ? ' 불필요한 행은 삭제해 주세요.' : ''));
    if (!affiliation) invalid(field('affiliation'), 'author', label + ' 소속을 입력해 주세요.');
    if (!validEmail(field('email'))) invalid(field('email'), 'author', label + ' 이메일을 올바르게 입력해 주세요.');
    return { sort_order: index + 1, full_name, affiliation, email, note: note || null };
  });
  if (submit && !hasCompleteProfile()) {
    $('#paper-profile-warning').hidden = false;
    invalid($('#paper-profile-warning button'), 'profile', '제출 전에 내 정보에서 이름과 소속기관을 저장해 주세요. 초안은 먼저 저장할 수 있습니다.');
  }
  const input = {
    title, abstract, keywords, contact_name, contact_email,
    track: $('#paper-track').value, paper_type: $('#paper-type').value,
    preferred_presentation: $('#paper-presentation').value,
  };
  return { input, authors, errors };
}

function attachmentError(reason, text) {
  return Object.assign(new Error(text), { attachmentReason: reason });
}

async function preparePaperUpload(file, fileStage = 'submission') {
  if (!file) return null;
  const extension = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase();
  const acceptsHwpx = fileStage === 'submission';
  const hwpx = acceptsHwpx && extension === 'hwpx';
  const isPdf = extension === 'pdf';
  if (file.size > 20 * 1024 * 1024 || (!isPdf && !hwpx)) {
    throw attachmentError(file.size > 20 * 1024 * 1024 ? 'size' : 'format', `20 MB 이하 ${acceptsHwpx ? 'HWPX 또는 PDF' : 'PDF'} 파일을 선택해 주세요.`);
  }
  if (isPdf) {
    const header = await file.slice(0, 1024).arrayBuffer();
    if (!new TextDecoder().decode(header).includes('%PDF-')) throw attachmentError('pdf', 'PDF 형식을 확인할 수 없습니다. 파일을 다시 저장해 주세요.');
    return { file, extension, contentType: 'application/pdf' };
  }
  const { isHwpx } = await import('./hwpx.js').catch(() => {
    throw attachmentError('checker', '파일 검사 기능을 불러오지 못했습니다. 연결을 확인한 뒤 초안을 다시 열어 첨부해 주세요.');
  });
  if (!await isHwpx(file)) {
    throw attachmentError('hwpx', 'HWPX 형식을 확인할 수 없습니다. 한글에서 HWPX로 다시 저장하거나 PDF를 선택해 주세요.');
  }
  return { file, extension, contentType: 'application/hwp+zip' };
}

async function uploadFile(paperId, upload, fileStage = 'submission', firstFile = false, onRecord = () => {}) {
  const owner = user.id;
  const { file, extension, contentType } = upload;
  const oldFiles = firstFile ? [] : check(await client.from('paper_files').select('version').eq('paper_id', paperId).order('version', { ascending: false }).limit(1));
  const version = (oldFiles[0]?.version || 0) + 1;
  const path = `${owner}/${paperId}/${crypto.randomUUID()}.${extension}`;
  // Storage uses the multipart part's MIME type when the SDK sends a Blob.
  const body = file.slice(0, file.size, contentType);
  check(await client.storage.from('paper-pdfs').upload(path, body, { contentType, upsert: false }));
  onRecord(path);
  const row = { paper_id: paperId, storage_path: path, original_name: file.name, version, file_stage: fileStage, uploaded_by: owner };
  const result = await client.from('paper_files').insert(row).select('*').single();
  if (!result.error) return result.data;
  // A lost response does not imply a failed insert. Never remove a confirmed file.
  const existing = await client.from('paper_files').select('*').eq('storage_path', path).maybeSingle();
  if (existing.data) return existing.data;
  if (!existing.error && result.status >= 400 && result.status < 500) {
    await client.storage.from('paper-pdfs').remove([path]);
  }
  throw result.error;
}

function hasPendingAttachment() {
  return Boolean(editor && $('#paper-file').files.length);
}

function canLeaveAuthor() {
  if (editor?.saving) return false;
  if (editor?.dirty) return window.confirm('저장하지 않은 원고 내용이 있습니다. 변경 사항을 버리고 이동할까요?');
  return !hasPendingAttachment() || window.confirm('선택한 파일은 저장되지 않았습니다. 첨부를 취소하고 이동할까요?');
}

function closeAuthor() {
  renderPaperErrors();
  editor = null;
  if ($('#tab-author #message')) message('');
  $('#paper-form').hidden = true;
  $('#paper-form').reset();
  $('#cancel-paper').disabled = false;
  $('#paper-authors').replaceChildren();
  $('#paper-id').value = '';
  $('#paper-receipt').textContent = '';
  $('#withdraw-draft').hidden = true;
  $('#paper-file-help').textContent = '초안은 파일 없이 저장할 수 있습니다.';
  $('#clear-paper-file').hidden = true;
  $('#clear-paper-file').disabled = false;
  $('#paper-file-links')?.remove();
  $('#author-review-feedback').hidden = true;
  $('#author-review-feedback').replaceChildren();
  $('#final-form').hidden = true;
  $('#final-form').reset();
  $('#final-paper-id').value = '';
  $('#withdraw-panel').hidden = true;
  $('#withdraw-reason').value = '';
}

function showAuthorFiles(files) {
  editor.files = files;
  showFiles(files, $('#paper-form'), 'paper-file-links');
  const latest = files.find(file => file.file_stage === 'submission');
  $('#paper-file-help').textContent = latest
    ? `저장된 파일 v${latest.version} · ${latest.original_name} (새 파일을 선택하면 버전 추가)`
    : '초안은 파일 없이 저장할 수 있습니다.';
}

async function openAuthor(paperId = '') {
  if (!canLeaveAuthor()) return;
  closeAuthor();
  const state = { files: [], dirty: false, saving: false };
  editor = state;
  $('#paper-id').value = paperId;
  const paper = myPapers.find((item) => item.id === paperId);
  const isRevision = paper?.status === 'revision';
  const editable = !paper || ['draft', 'revision'].includes(paper.status);
  $('#paper-form-title').textContent = isRevision ? '수정본 제출'
    : paper?.status === 'withdrawn' ? (paper.submitted_at ? '철회한 원고' : '철회한 초안')
    : paper ? (editable ? '초안 수정' : '제출 원고 확인') : '새 원고';
  $('#paper-file-label').textContent = isRevision ? '수정본 파일' : '원고 파일';
  $('[data-save="submitted"]').textContent = isRevision ? '수정본 재제출' : '저장하고 제출';
  $('#paper-receipt').hidden = true;
  $('#paper-save-help').hidden = !editable;
  if (paper) {
    $('#paper-title').value = paper.title;
    $('#paper-abstract').value = paper.abstract;
    $('#paper-track').value = ACTIVE_TRACK_KEYS.includes(paper.track) ? paper.track : (LEGACY_TRACK_MAP[paper.track] || 'master_eng');
    $('#paper-type').value = paper.paper_type;
    $('#paper-presentation').value = paper.preferred_presentation;
    $('#paper-keywords').value = (paper.keywords || []).join(', ');
    $('#paper-contact-name').value = paper.contact_name || '';
    $('#paper-contact-email').value = paper.contact_email || '';
    // 저자 목록(paper_authors)과 첨부 파일(paper_files)을 병렬(Promise.all)로 동시에 조회
    const [authorsResult, filesResult, finalCheckResult, consentResult, feedbackResult] = await Promise.all([
      client.from('paper_authors').select('*').eq('paper_id', paperId).order('sort_order'),
      client.from('paper_files').select('*').eq('paper_id', paperId).order('version', { ascending: false }),
      paper.status === 'accepted' && client.from('paper_final_checks').select('file_id,checked_at').eq('paper_id', paperId).maybeSingle(),
      paper.status === 'accepted' && client.from('paper_publication_consents').select('consented,coauthors_confirmed,decided_at').eq('paper_id', paperId).maybeSingle(),
      !paper.submitted_at ? { data: [] } : client.rpc('author_review_feedback', { p_id: paperId }),
    ]);
    if (editor !== state) return;
    const files = check(filesResult);
    setAuthorRows(check(authorsResult));
    showAuthorFiles(files);
    if (paper.submitted_at) {
      const submitted = kstMediumDateTimeFormatter.format(new Date(paper.submitted_at));
      const assignedText = paper.assigned_session
        ? ` · 배정 세션 ${SESSIONS[paper.assigned_session] || paper.assigned_session}`
        : paper.final_presentation
          ? ` · 확정 발표 형태 ${PRESENTATIONS[paper.final_presentation] || paper.final_presentation}`
          : '';
      $('#paper-receipt').textContent = `접수번호 ${paper.id.slice(0, 8).toUpperCase()} · 최근 제출 ${submitted} · 현재 상태 ${STATUSES[paper.status] || paper.status}${assignedText}. 이 화면에서 접수 상태와 파일 버전을 다시 확인할 수 있습니다.`;
      $('#paper-receipt').hidden = false;
    }
    $('#withdraw-panel').hidden = !['submitted', 'under_review', 'revision', 'accepted'].includes(paper.status);
    if (paper.status === 'withdrawn') message(`${paper.submitted_at ? '투고를' : '초안을'} 철회했습니다 (${kstMediumDateTimeFormatter.format(new Date(paper.withdrawn_at))})${paper.withdrawal_reason ? ' · 사유: ' + paper.withdrawal_reason : ''}.`);
    const feedback = check(feedbackResult);
    const feedbackPanel=$('#author-review-feedback');
    const decided=Object.hasOwn(DECISION_NEXT,paper.status);
    feedbackPanel.hidden=!feedback.length&&!decided;
    const decisionSummary = decided ? `
      <div class="decision-summary decision-${esc(paper.status)}">
        <span class="portal-kicker">학술위원회 판정</span>
        <h3>${esc(DECISION_LABELS[paper.status])}</h3>
        ${paper.decision_note ? `<p class="chair-prose">${esc(paper.decision_note)}</p>` : ''}
        ${paper.decision_exception_reason ? `<p class="field-help">예외 판정 사유 ${esc(paper.decision_exception_reason)}</p>` : ''}
        ${paper.decision_published_at ? `<p class="field-help">공개 ${esc(kstMediumDateTimeFormatter.format(new Date(paper.decision_published_at)))}</p>` : ''}
        ${DECISION_NEXT[paper.status]()}
      </div>` : '';
    const reviewComments = feedback.map((review, index) =>
      `<article><h4>심사 의견 ${index + 1} · ${esc(RECOMMENDATIONS[review.recommendation] || '')}</h4><p class="chair-prose">${esc(review.comments)}</p></article>`
    ).join('');
    feedbackPanel.innerHTML = decisionSummary + (feedback.length ? '<h3>공개된 심사의견</h3>' + reviewComments : '');
    if (paper.status === 'accepted') {
      $('#final-paper-id').value = paperId;
      $('#final-status').textContent = (finalUploadsOpen ? '최종본 제출이 열려 있습니다.' : '현재 최종본 제출이 닫혀 있습니다.')
        + (settings.final_deadline ? ` 마감 ${formatKst(settings.final_deadline)}.` : '');
      const finalCheck = check(finalCheckResult);
      const latestFinal = files.find((file) => file.file_stage === 'final');
      if (latestFinal) $('#final-status').textContent += finalCheck?.file_id === latestFinal.id
        ? ` 최종본 v${latestFinal.version} 위원장 확인 완료 (${kstMediumDateTimeFormatter.format(new Date(finalCheck.checked_at))}).`
        : ` 최종본 v${latestFinal.version} 위원장 확인 대기.`;
      $('#final-file').disabled = !finalUploadsOpen;
      $('#final-submit').disabled = !finalUploadsOpen;
      renderConsent(check(consentResult));
      $('#final-form').hidden = false;
    }
  } else {
    $('#paper-contact-name').value = profile.full_name || '';
    $('#paper-contact-email').value = profile.email || user.email || '';
    // The submitting author is usually the first author: start from the saved profile.
    setAuthorRows([{ full_name: profile.full_name || '', affiliation: profile.affiliation || '', email: profile.email || user.email || '' }]);
    document.getElementById('paper-file-links')?.remove();
  }
  $('#paper-form').querySelectorAll('input:not([type="hidden"]),select,textarea,button[type="submit"],[data-remove-author],#add-author').forEach((field) => { field.disabled = !editable; });
  renumberAuthorRows();
  if (editable && (isRevision ? !revisionsOpen : !submissionsOpen)) {
    $('#paper-form').querySelector('[data-save="submitted"]').disabled = true;
  }
  $('#paper-profile-warning').hidden = !editable || hasCompleteProfile();
  $('#paper-revision-note').hidden = !isRevision;
  meteredFields.forEach(updatePaperMeter);
  $('#withdraw-draft').hidden = paper?.status !== 'draft' || Boolean(paper.submitted_at);
  $('#paper-form').hidden = false;
  const feedbackPanel = $('#author-review-feedback');
  (feedbackPanel.hidden ? $('#paper-form') : feedbackPanel).scrollIntoView({ block: 'start' });
}

function showFiles(files, container, elementId, latestIsRevision = false) {
  document.getElementById(elementId)?.remove();
  if (!files.length) return;
  const list = document.createElement('div');
  list.id = elementId;
  list.className = 'file-list';
  const isAuthorView = elementId === 'paper-file-links';
  const title = isAuthorView ? '파일 이력' : '업로드된 원고 파일';
  list.innerHTML = `<strong>${title}</strong>${files.map((file, index) => {
    let stage = isAuthorView ? '투고·수정본' : '투고본';
    if (file.file_stage === 'final') stage = '최종본';
    else if (latestIsRevision && index === 0) stage = '최신 수정본';
    return `<button type="button" data-file="${esc(file.storage_path)}" data-filename="${esc(file.original_name)}">${stage} v${file.version} · ${esc(file.original_name)}</button>`;
  }).join('')}`;
  if (isAuthorView) $('#paper-receipt').after(list);
  else $('#review-state-notice').after(list);
}

function displaySavedPaper(row) {
  $('#withdraw-draft').hidden = row.status !== 'draft' || Boolean(row.submitted_at);
  const index = myPapers.findIndex(paper => paper.id === row.id);
  if (index < 0) myPapers.unshift(row);
  else myPapers[index] = row;
  $('#author-search').value = '';
  $('#author-filter').value = 'all';
  renderPaperLists('author');
  renderWorkspaceOverview();
}

async function savePaper(event) {
  event.preventDefault();
  if (!editor || editor.saving || $('#paper-form').hidden) return;
  const state = editor;
  const submit = event.submitter?.dataset.save === 'submitted';
  const paperId = $('#paper-id').value;
  const paper = myPapers.find(row => row.id === paperId);
  const isRevision = paper?.status === 'revision';
  const inline = (text, error = false) => message(text, error, $('#paper-form .form-actions'));
  const controls = [...$('#paper-form').querySelectorAll('input:enabled, select:enabled, textarea:enabled, button:enabled')];
  let saved;
  let stage = 'validation';
  let guidance = '';
  state.saving = true;
  try {
    renderPaperErrors();
    const { input, authors, errors } = readPaperInput(submit);
    const usableFile = state.files.some(file => file.file_stage === 'submission' &&
      (!isRevision || Date.parse(file.created_at) > Math.max(Date.parse(paper.submitted_at), Date.parse(paper.decision_published_at) || 0)));
    let file = $('#paper-file').files[0];
    if (submit && !file && !usableFile) {
      errors.push({ field: $('#paper-file'), reason: 'missing_file', text: isRevision
        ? '수정한 HWPX 또는 PDF 파일을 선택해 주세요.'
        : '원고 파일(HWPX 또는 PDF)을 선택해 주세요. 파일 없이 보관하려면 ‘초안 저장’을 누르세요.' });
    }
    if (errors.length) {
      renderPaperErrors(errors);
      const first = errors[0];
      reportSubmissionFailure('validation', first.reason);
      if (first.reason === 'missing_file') {
        first.field.focus({ preventScroll: true });
        inline(first.text, true);
      } else {
        message('');
        first.field.focus({ preventScroll: true });
        first.field.scrollIntoView({ block: 'center' });
      }
      return;
    }

    controls.forEach(control => { control.disabled = true; });
    inline('원고를 저장하고 있습니다…');
    stage = 'draft';
    guidance = '원고 저장을 확인하지 못했습니다. 연결을 확인한 뒤 이 화면에서 다시 저장해 주세요.';
    // Reuse the same ID after a lost INSERT response, even when confirmation also failed.
    let id = paperId;
    if (!id && state.pendingId) {
      const existing = check(await client.from('papers').select('id').eq('id', state.pendingId).maybeSingle());
      if (state !== editor) return;
      id = existing?.id;
    }
    if (id) {
      saved = check(await client.from('papers').update(input).eq('id', id).select('*').single());
    } else {
      state.pendingId ||= crypto.randomUUID();
      saved = check(await client.from('papers').insert({ ...input, id: state.pendingId, owner_id: user.id, edition_year: edition.year }).select('*').single());
    }
    if (state !== editor) return;
    $('#paper-id').value = saved.id;
    stage = 'authors';
    guidance = '원고 내용은 저장됐습니다. 저자 정보를 저장하지 못했습니다.';
    check(await client.rpc('replace_paper_authors', { p_paper_id: saved.id, p_authors: authors }));
    if (state !== editor) return;
    state.dirty = false;
    // An INSERT and its immediate read-back may both lose their responses.
    // Reconcile the exact path before writing or submitting another version.
    if (state.pendingUpload) {
      stage = 'file_record';
      const pending = state.pendingUpload;
      const previous = check(await client.from('paper_files').select('*').eq('paper_id', saved.id)
        .eq('storage_path', pending.path).maybeSingle());
      if (state !== editor) return;
      state.pendingUpload = null;
      if (previous) {
        showAuthorFiles([previous, ...state.files]);
        if (pending.file === file) {
          file = null;
          $('#paper-file').value = '';
          $('#clear-paper-file').hidden = true;
        } else if (!file && submit) {
          displaySavedPaper(saved);
          inline('이전에 첨부한 파일의 저장을 확인했습니다. 파일 이력을 확인한 뒤 다시 제출해 주세요.');
          return;
        }
      }
    }
    // A selected file must succeed before submission, even if a previous version exists.
    if (file) {
      stage = 'attachment';
      inline('원고와 저자를 저장했습니다. 첨부 파일을 확인하고 있습니다…');
      const upload = await preparePaperUpload(file);
      if (state !== editor) return;
      stage = 'upload';
      inline('원고 파일을 업로드하고 있습니다…');
      const uploaded = await uploadFile(saved.id, upload, 'submission', !id, path => {
        stage = 'file_record';
        state.pendingUpload = { path, file };
      });
      state.pendingUpload = null;
      if (state !== editor) return;
      showAuthorFiles([uploaded, ...state.files]);
      $('#paper-file').value = '';
      $('#clear-paper-file').hidden = true;
    }
    if (submit) {
      stage = 'submit';
      guidance = '원고는 저장됐습니다. 접수 여부를 확인하려면 새로고침 후 내 원고를 확인해 주세요.';
      inline('접수 결과를 확인하고 있습니다…');
      const result = await client.from('papers').update({ status: 'submitted' }).eq('id', saved.id).select('*').single();
      if (state !== editor) return;
      // Re-review assignment can change status in an AFTER trigger. Also reconcile lost responses.
      if (isRevision || result.error) {
        const latest = await client.from('papers').select('*').eq('id', saved.id).maybeSingle();
        if (state !== editor) return;
        if (latest.data && ['submitted', 'under_review'].includes(latest.data.status)) saved = latest.data;
        else saved = check(result);
      } else saved = result.data;
    }
    displaySavedPaper(saved);
    if (!submit) {
      if (!isRevision) $('#paper-form-title').textContent = '초안 수정';
      inline(`초안을 저장했습니다. 아직 접수되지 않았습니다. 파일과 저자를 확인한 뒤 ‘${$('[data-save="submitted"]').textContent}’을 눌러 주세요.`);
      return;
    }
    closeAuthor();
    const receipt = saved.id.slice(0, 8).toUpperCase();
    message(isRevision
      ? `수정한 원고가 제출되었습니다. 접수번호 ${receipt} · 이전 파일은 보존되며 수정본은 재심사를 받습니다.`
      : `원고가 제출되었습니다. 접수번호 ${receipt} · 내 원고에서 접수 상태를 확인할 수 있습니다.`, false, $('#my-papers'));
  } catch (error) {
    if (state !== editor) return;
    if (saved) displaySavedPaper(saved);
    if (['attachment', 'upload', 'file_record'].includes(stage)) {
      const detail = stage === 'attachment'
        ? (error?.attachmentReason ? error.message : '파일을 읽을 수 없습니다. 파일을 다시 선택해 주세요.')
        : '첨부 저장을 확인하지 못했습니다. 연결과 파일 이력을 확인한 뒤 다시 시도해 주세요.';
      if (!isRevision) $('#paper-form-title').textContent = '초안 수정';
      renderPaperErrors([{ field: $('#paper-file'), text: detail }]);
      const status = isRevision
        ? '수정 내용과 저자를 저장했습니다. 재제출되지 않았습니다.'
        : '원고와 저자를 초안으로 저장했습니다. 아직 제출되지 않았습니다.';
      inline(`${status} ${detail}`, true);
    } else {
      inline([guidance, friendly(error, '저장 중 오류가 발생했습니다.')].filter(Boolean).join(' '), true);
    }
    reportSubmissionFailure(stage, stage === 'attachment' ? (error?.attachmentReason || 'read') : 'request');
  } finally {
    state.saving = false;
    if (editor === state) controls.forEach(control => { control.disabled = false; });
  }
}

async function openReview(paperId, reviewId) {
  const generation = workspaceGeneration;
  const review = reviewRows.find((row) => row.paper_id === paperId && (!reviewId || row.id === reviewId));
  if (!review) return;
  $('#review-form').hidden = true;
  const declined = review.review_state === 'declined';
  const assigned = !declined && review.papers?.status === 'under_review';
  const isReReview = reReviewIds.has(review.id);
  const editable = assigned && reviewOpenFor(review);
  $('#review-id').value = review.id;
  $('#review-due').textContent = `${isReReview ? '수정본 재심' : '1차 심사'} 마감 · ${formatKst(reviewDeadlineFor(review))}`;
  $('#review-title').textContent = review.papers?.title || '배정 거절 내역';
  $('#review-paper-summary').textContent = review.papers?.abstract || '거절한 원고는 더 이상 열람할 수 없습니다.';
  $('#review-conflict').checked = review.conflict_confirmed;
  $('#review-recommendation').value = review.recommendation || '';
  $('#review-comments').value = review.comments || '';
  $('#review-decline-reason').value = review.decline_reason || '';
  $('#review-decline-panel').open = false;
  $('#review-decline-panel').hidden = !assigned;
  const reviewNotice = declined
    ? `배정 거절 사유: ${review.decline_reason}`
    : editable ? `현재 상태: ${REVIEW_STATES[review.review_state] || '심사 대기'}. 임시저장한 의견은 판정에 반영되지 않습니다.`
      : assigned ? `심사 입력 단계가 닫혀 있습니다. ${formatKst(reviewDeadlineFor(review))}.`
        : `현재 상태: ${REVIEW_STATES[review.review_state] || '심사 대기'}. 위원장 판정 후에는 수정할 수 없습니다.`;
  $('#review-state-notice').textContent = assigned && isReReview
    ? '수정본 재심입니다. 아래에서 최신 수정본을 열어 보완 사항을 확인해 주세요. ' + reviewNotice
    : reviewNotice;
  $('#review-form').querySelectorAll('#review-conflict,#review-recommendation,#review-comments,[data-review-action]').forEach((field) => { field.disabled = !editable; });
  $('[data-review-action="draft"]').disabled = !editable || review.review_state === 'submitted';
  if (declined) {
    $('#review-authors').hidden = true;
    document.getElementById('review-file-links')?.remove();
  } else {
    // 심사 대상 원고의 저자 목록과 첨부 파일을 병렬(Promise.all)로 동시에 조회
    const [authorsResult, filesResult] = await Promise.all([
      client.from('paper_authors').select('full_name,affiliation').eq('paper_id', paperId).order('sort_order'),
      client.from('paper_files').select('*').eq('paper_id', paperId).order('version', { ascending: false }),
    ]);
    if (generation !== workspaceGeneration || $('#review-id').value !== review.id) return;
    const authors = check(authorsResult);
    const files = check(filesResult);
    $('#review-authors').textContent = `저자·소속 확인: ${authors.map((author) => `${author.full_name} (${author.affiliation})`).join(', ') || '저자 정보 없음'}`;
    $('#review-authors').hidden = false;
    showFiles(files, $('#review-form'), 'review-file-links', isReReview);
  }
  $('#review-form').hidden = false;
  $('#review-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

document.addEventListener('click', async (event) => {
  const login = event.target.closest('[data-login]');
  if (login) {
    if (reviewerEntry && !isRecovery) {
      try { sessionStorage.setItem(REVIEW_RETURN, JSON.stringify({ id: linkedReview, until: Date.now() + 30 * 60 * 1000 })); } catch {}
    }
    try { check(await client.auth.signInWithOAuth({ provider: login.dataset.login, options: { redirectTo: `${location.origin}/submission.html` } })); }
    catch (error) { message(`로그인 설정을 확인해 주세요: ${error.message}`, true); }
  }
  const tab = event.target.closest('[data-tab]');
  if (tab) showTab(tab.dataset.tab);
  const action = event.target.closest('[data-action]');
  if (action) {
    try {
      if (action.dataset.action === 'author') await openAuthor(action.dataset.id);
      if (action.dataset.action === 'review') await openReview(action.dataset.id);
    } catch (error) { message(friendly(error), true); }
  }
  const file = event.target.closest('[data-file]');
  if (file) {
    try {
      const blob = check(await client.storage.from('paper-pdfs').download(file.dataset.file));
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = file.dataset.filename; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) { message(friendly(error), true); }
  }
});

$('#new-paper').addEventListener('click', () => openAuthor());
$('#add-author').addEventListener('click', () => {
  if ($('#paper-authors').rows.length >= 30) return;
  editor.dirty = true;
  addAuthorRow().querySelector('[data-author="full_name"]').focus();
});
$('#paper-authors').addEventListener('click', (event) => {
  const remove = event.target.closest('[data-remove-author]');
  if (!remove || $('#paper-authors').rows.length === 1) return;
  editor.dirty = true;
  renderPaperErrors();
  remove.closest('tr').remove();
  renumberAuthorRows();
});
$('#cancel-paper').addEventListener('click', () => { if (canLeaveAuthor()) closeAuthor(); });
$('#paper-file').addEventListener('change', () => {
  $('#clear-paper-file').hidden = !$('#paper-file').files.length;
});
$('#clear-paper-file').addEventListener('click', () => {
  $('#paper-file').value = '';
  $('#clear-paper-file').hidden = true;
  $('#paper-file').dispatchEvent(new Event('input', { bubbles: true }));
  $('#paper-file').focus();
});
$('#paper-form').addEventListener('input', event => {
  if (editor?.errors?.some(error => error.field === event.target)) {
    renderPaperErrors(editor.errors.filter(error => error.field !== event.target));
  }
  if (editor && event.target !== $('#paper-file')) editor.dirty = true;
  if ($('#paper-form #message')) message('');
});
window.addEventListener('beforeunload', event => {
  if (editor?.dirty || editor?.saving || hasPendingAttachment()) {
    event.preventDefault();
    event.returnValue = true;
  }
});
$('#withdraw-draft').addEventListener('click', async () => {
  const state = editor;
  const paper = myPapers.find(row => row.id === $('#paper-id').value);
  if (!state || state.saving || paper?.status !== 'draft' || paper.submitted_at) return;
  const unsaved = state.dirty || hasPendingAttachment() ? '저장하지 않은 변경 사항과 선택한 파일은 사라집니다. ' : '';
  if (!window.confirm(`「${paper.title}」 초안을 철회할까요?\n${unsaved}저장된 원고와 저자, 첨부는 보존됩니다. 철회 후에는 수정하거나 제출할 수 없습니다.`)) return;
  state.saving = true;
  const controls = [...$('#paper-form').querySelectorAll('input:enabled, select:enabled, textarea:enabled, button:enabled')];
  controls.forEach(control => { control.disabled = true; });
  const inline = (text, error = false) => message(text, error, $('#paper-form .form-actions'));
  inline('초안 철회를 확인하고 있습니다…');
  try {
    const result = await client.rpc('withdraw_draft', { p_paper_id: paper.id, p_updated_at: paper.updated_at }).single();
    if (editor !== state) return;
    let row = result.data;
    if (result.error) {
      // A response can be lost after commit. Never retry against a newer version.
      const latest = await client.from('papers').select('*').eq('id', paper.id).maybeSingle();
      if (editor !== state) return;
      row = latest.data;
    }
    if (row?.id !== paper.id || row.status !== 'withdrawn' || row.submitted_at) {
      inline('초안 철회를 확인하지 못했습니다. 다른 창에서 원고가 바뀌었을 수 있습니다. 내 원고를 새로고침해 상태를 확인해 주세요.', true);
      return;
    }
    displaySavedPaper(row);
    closeAuthor();
    message('초안을 철회했습니다. 저장된 원고와 저자, 파일은 내 원고에서 확인할 수 있습니다.', false, $('#my-papers'));
  } catch {
    if (editor === state) inline('연결을 확인한 뒤 내 원고에서 철회 여부를 확인해 주세요.', true);
  } finally {
    state.saving = false;
    if (!editor || editor === state) controls.forEach(control => { control.disabled = false; });
  }
});

$('#withdraw-paper').addEventListener('click', async () => {
  const paperId = $('#paper-id').value;
  const paper = myPapers.find((row) => row.id === paperId);
  if (!paperId || !paper || !canLeaveAuthor()) return;
  if (!window.confirm(`"${paper.title}" 투고를 철회할까요? 철회하면 심사가 중단되고 다시 제출할 수 없습니다.`)) return;
  const button = $('#withdraw-paper');
  button.disabled = true;
  try {
    check(await client.rpc('withdraw_paper', { p_paper_id: paperId, p_reason: $('#withdraw-reason').value.trim() }));
    closeAuthor();
    await loadMyPapers();
    await openAuthor(paperId);
    message('투고를 철회했습니다. 위원장과 심사위원 화면에도 철회로 표시됩니다.');
  } catch (error) {
    message(/session/i.test(error.message) ? '세션에 배정된 채택 원고입니다. 위원장에게 배정 해제를 요청한 뒤 철회해 주세요.' : friendly(error, '투고를 철회하지 못했습니다.'), true);
  } finally { button.disabled = false; }
});
// Keep native field semantics while showing all errors together on every browser.
$('#paper-form').noValidate = true;
$('#paper-form').addEventListener('submit', savePaper);
$('#final-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const paperId = $('#final-paper-id').value;
    if (!finalUploadsOpen || myPapers.find((paper) => paper.id === paperId)?.status !== 'accepted') {
      throw new Error('채택 원고의 최종본 제출 기간을 확인해 주세요.');
    }
    const upload = await preparePaperUpload($('#final-file').files[0], 'final');
    if (!upload) throw new Error('최종 PDF 파일을 선택해 주세요.');
    await uploadFile(paperId, upload, 'final');
    await openAuthor(paperId);
    message('최종 PDF를 업로드했습니다. 같은 접수번호의 파일 이력에서 최종본과 이전 버전을 확인할 수 있습니다.');
  } catch (error) { message(friendly(error, '최종본을 업로드하지 못했습니다.'), true); }
});
function renderConsent(row) {
  document.querySelectorAll('[name="publication-consent"]').forEach((input) => { input.checked = row ? input.value === (row.consented ? 'yes' : 'no') : false; });
  $('#consent-coauthors').checked = Boolean(row?.coauthors_confirmed);
  $('#consent-status').textContent = row
    ? `현재: ${row.consented ? '자료집 수록·공개 동의' : '수록·공개 비동의'} · ${kstMediumDateTimeFormatter.format(new Date(row.decided_at))} 저장`
    : '아직 공개 여부를 선택하지 않았습니다. 선택하지 않은 원고는 자료집에 수록하지 않습니다.';
}
$('#consent-save').addEventListener('click', async () => {
  const button = $('#consent-save');
  button.disabled = true;
  try {
    const paperId = $('#final-paper-id').value;
    const choice = document.querySelector('[name="publication-consent"]:checked')?.value;
    if (!choice) throw new Error('자료집 공개 여부를 선택해 주세요.');
    const consented = choice === 'yes';
    const coauthors = $('#consent-coauthors').checked;
    if (consented && !coauthors) throw new Error('공개에 동의하려면 공동저자 전원의 동의를 받았는지 확인해 주세요.');
    const row = check(await client.from('paper_publication_consents')
      .upsert({ paper_id: paperId, consented, coauthors_confirmed: consented && coauthors }, { onConflict: 'paper_id' })
      .select('consented,coauthors_confirmed,decided_at').single());
    renderConsent(row);
    message(consented ? '자료집 수록·공개 동의를 저장했습니다.' : '자료집 수록·공개 비동의를 저장했습니다.');
  } catch (error) { message(friendly(error, '공개 여부를 저장하지 못했습니다.'), true); }
  finally { button.disabled = false; }
});
$('#cancel-review').addEventListener('click', () => { $('#review-form').hidden = true; });
$('#sign-out').addEventListener('click', async () => { if (!canLeaveAuthor()) return; await client.auth.signOut(); closeAuthor(); user = null; isChair = false; onReviewRoster = false; $('#workspace').hidden = true; $('#auth-panel').hidden = false; showAuthMode('login'); showTab('author'); });

document.querySelectorAll('[data-guide-mode]').forEach((button) => button.addEventListener('click', () => {
  document.querySelector(`[data-auth-mode="${button.dataset.guideMode}"]`).click();
}));
document.querySelectorAll('[data-auth-mode]').forEach((button) => button.addEventListener('click', () => {
  $('#auth-password').value = '';
  $('#signup-password').value = '';
  $('#signup-confirm').value = '';
  message('');
  if (button.dataset.authMode === 'pending') return openVerification();
  showAuthMode(button.dataset.authMode);
  if (button.id === 'signup-recover') {
    message('기존 계정의 이메일을 확인한 뒤 비밀번호 재설정을 눌러 주세요.');
  }
  (button.dataset.authMode === 'signup' ? $('#signup-name') : emailFields.login).focus();
}));

async function loadSignedInUser(signedIn) {
  // Discard any anonymous/old-account load before queued SIGNED_IN callbacks compare users.
  workspaceGeneration++;
  workspaceLoad = null;
  user = signedIn.user;
  $('#workspace').hidden = true;
  await loadWorkspace();
}

$('#email-auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = accountEmail($('#auth-email'));
  if (!email) return;
  const password = $('#auth-password').value;
  try {
    const signedIn = check(await client.auth.signInWithPassword({ email, password }));
    await loadSignedInUser(signedIn);
    if (!reviewerEntry && profile?.full_name?.trim()) message('로그인했습니다.');
  } catch (error) {
    if (error.code === 'email_not_confirmed') {
      openVerification();
      message('로그인하려면 먼저 이메일을 인증해 주세요. 인증번호가 없다면 인증 메일을 다시 받으세요.');
    } else message(error.message || '이메일 인증을 완료하지 못했습니다.', true);
  }
  finally { $('#auth-password').value = ''; }
});

$('#signup-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = $('#signup-name').value.trim();
  if (!name || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) {
    $('#signup-name').setCustomValidity('공백만 입력할 수 없습니다. 이름을 1~120자로 입력해 주세요.');
    $('#signup-name').reportValidity();
    return;
  }
  const email = accountEmail($('#signup-email'));
  if (!email) return;
  const password = $('#signup-password').value;
  if (password.length < 10) { message('회원가입 비밀번호는 10자 이상으로 입력해 주세요.', true); return; }
  if (password !== $('#signup-confirm').value) { message('비밀번호 확인이 일치하지 않습니다.', true); return; }
  const submitButton = event.submitter;
  if (submitButton) submitButton.disabled = true;
  try {
    const result = check(await client.auth.signUp({ email, password, options: {
      data: { full_name: name },
      emailRedirectTo: `${location.origin}/submission.html`,
    } }));
    if (result.session) {
      await client.auth.signOut();
      throw new Error('가입 확인 메일 설정을 확인해 주세요. 운영자에게 문의해 주세요.');
    }
    $('#signup-name').value = '';
    openVerification();
    message('가입 확인 메일을 요청했습니다. 이미 인증한 계정은 로그인하거나 비밀번호를 재설정해 주세요.');
  } catch (error) { message(error.message || '가입 확인 메일을 요청하지 못했습니다.', true); }
  finally {
    $('#signup-password').value = '';
    $('#signup-confirm').value = '';
    if (submitButton) submitButton.disabled = false;
  }
});

$('#signup-name').addEventListener('input', (event) => event.target.setCustomValidity(''));

resendButton.addEventListener('click', async () => {
  const email = accountEmail(emailFields.pending);
  if (!email) return;
  resendButton.disabled = true;
  try {
    check(await client.auth.resend({ type: 'signup', email, options: {
      emailRedirectTo: `${location.origin}/submission.html`,
    } }));
    verificationCode.value = '';
    verificationCode.focus();
    message('인증 대기 중인 주소라면 새 메일이 발송됩니다. 이미 인증했다면 로그인해 주세요.');
    const label = resendButton.textContent;
    resendButton.textContent = '1분 후 다시 요청할 수 있습니다';
    setTimeout(() => {
      resendButton.textContent = label;
      resendButton.disabled = false;
    }, 60000);
  } catch (error) {
    resendButton.disabled = false;
    message(error.status === 429 ? '요청이 많습니다. 잠시 후 다시 요청해 주세요.'
      : '인증 메일을 요청하지 못했습니다. 주소와 네트워크 연결을 확인해 주세요.', true);
  }
});

async function verifyEmail(credentials) {
  const result = check(await client.auth.verifyOtp(credentials));
  // Resending an invitation issues a signup email. Use the verified account to recognize it.
  if (result.user?.invited_at && ['email', 'invite'].includes(credentials.type)) isRecovery = true;
  return result;
}

$('#signup-pending').addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = accountEmail(emailFields.pending);
  if (!email) return;
  const button = $('#signup-pending button[type=submit]');
  button.disabled = true;
  let verified;
  try {
    verified = await verifyEmail({ type: 'email', email, token: verificationCode.value });
  } catch (error) {
    verificationCode.focus();
    const retry = error.status === 429 ? '인증 요청이 많습니다. 잠시 후 다시 시도해 주세요.'
      : '이메일과 최신 인증번호를 확인해 주세요. 번호가 만료되었다면 인증 메일을 다시 받으세요.';
    message(error.status === 0 || error.status >= 500 ? '서버 연결을 확인하고 다시 시도해 주세요.' : retry, true);
    return;
  } finally {
    verificationCode.value = '';
    button.disabled = false;
  }
  try {
    await loadSignedInUser(verified);
    message(isRecovery ? '이메일 인증이 완료되었습니다. 첫 비밀번호를 설정해 주세요.' : '이메일 인증이 완료되었습니다.');
  } catch (error) { message(friendly(error), true); }
});

$('#request-reset').addEventListener('click', async () => {
  const email = accountEmail($('#auth-email'));
  if (!email) return;
  try {
    check(await client.auth.resetPasswordForEmail(email, {
      redirectTo: `${location.origin}/submission.html`,
    }));
    message('해당 계정이 있으면 비밀번호 재설정 메일을 보냅니다. 받은 편지함을 확인해 주세요.');
  } catch (error) { message(error.message || '재설정 메일을 보내지 못했습니다.', true); }
});

$('#recovery-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = $('#recovery-password').value;
  if (password !== $('#recovery-confirm').value) {
    message('새 비밀번호가 서로 다릅니다.', true);
    return;
  }
  try {
    check(await client.auth.updateUser({ password }));
    $('#recovery-form').reset();
    isRecovery = false;
    history.replaceState(null, '', `${location.pathname}${location.search}`);
    await loadWorkspace();
    message('비밀번호가 변경되었습니다.');
  } catch (error) { message(error.message || '비밀번호를 변경하지 못했습니다.', true); }
});

$('#profile-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const expertiseTracks = [...document.querySelectorAll('[name="expertise-track"]:checked')].map((input) => input.value);
    if (expertiseTracks.length > 3) throw new Error('전문 분야는 최대 3개 선택할 수 있습니다.');
    const input = {
      full_name: $('#profile-name').value.trim(), affiliation: $('#profile-affiliation').value.trim(),
      department: $('#profile-department').value.trim(), position_title: $('#profile-position').value.trim(),
      orcid: $('#profile-orcid').value.trim(), expertise_tracks: expertiseTracks,
      committee_listing_consent: $('#profile-listing-consent').checked,
    };
    if (!input.full_name || !input.affiliation) throw new Error('이름과 소속기관을 입력해 주세요.');
    if (input.orcid && !/^([0-9]{4}-){3}[0-9]{3}[0-9X]$/.test(input.orcid)) throw new Error('ORCID iD 형식을 확인해 주세요.');
    check(await client.from('profiles').update(input).eq('user_id', user.id).select('user_id').single());
    await loadWorkspace();
    if (!reviewerEntry || ($('#review-form').hidden && !linkedReview)) message('내 정보를 저장했습니다.');
  } catch (error) { message(friendly(error), true); }
});

$('#review-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const draft = event.submitter?.dataset.reviewAction === 'draft';
    const comments = $('#review-comments').value.trim();
    if (!draft && (!hasCompleteProfile() || needsExpertise())) {
      throw new Error(hasCompleteProfile() ? '심사 제출 전에 내 정보에서 전문 분야를 1~3개 선택해 주세요.' : '심사 제출 전에 내 정보에서 이름·소속기관을 저장해 주세요.');
    }
    if (!draft && (!$('#review-conflict').checked || !$('#review-recommendation').value || comments.length < 10)) {
      throw new Error('이해관계 확인, 권고, 10자 이상의 의견을 입력해 주세요.');
    }
    check(await client.from('reviews').update({
      review_state: draft ? 'draft' : 'submitted',
      conflict_confirmed: $('#review-conflict').checked,
      recommendation: draft ? null : $('#review-recommendation').value,
      comments,
    }).eq('id', $('#review-id').value).select('id').single());
    $('#review-form').hidden = true;
    await loadReviews();
    message(draft ? '심사 의견을 임시저장했습니다. 아직 제출되지 않았습니다.' : '심사 의견을 제출했습니다.');
  } catch (error) { message(friendly(error), true); }
});

$('#decline-review').addEventListener('click', async () => {
  const reason = $('#review-decline-reason').value.trim();
  if (reason.length < 5) { message('배정 거절 사유를 5자 이상 적어 주세요.', true); return; }
  if (!window.confirm('배정을 거절하면 이 원고와 첨부 파일을 더 이상 열람할 수 없습니다. 계속할까요?')) return;
  try {
    check(await client.from('reviews').update({ review_state: 'declined', decline_reason: reason }).eq('id', $('#review-id').value).select('id').single());
    $('#review-form').hidden = true;
    await loadReviews();
    message('배정을 거절했습니다. 위원장이 사유를 확인하고 다른 심사위원을 배정할 수 있습니다.');
  } catch (error) { message(friendly(error), true); }
});

async function start() {
  try {
    const config = await conferenceConfig();
    client = await conferenceClient(config);
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        closeAuthor();
        workspaceGeneration++;
        workspaceLoad = null;
        isRecovery = true;
        $('#recovery-panel').hidden = false;
        $('#auth-panel').hidden = true;
        $('#workspace').hidden = true;
      } else if (workspaceReady && !isRecovery && event !== 'INITIAL_SESSION'
        && event !== 'TOKEN_REFRESHED' && session?.user?.id !== user?.id) {
        closeAuthor();
        workspaceGeneration++;
        workspaceLoad = null;
        setTimeout(() => {
          if (session?.user?.id !== user?.id) loadWorkspace().catch((error) => message(friendly(error), true));
        }, 0);
      }
    });
    const [, editionResult] = await Promise.all([
      loadAuthAvailability(config),
      client.from('conference_editions')
        .select(`year,title,status,start_date,end_date,venue,conference_settings(${SETTINGS_COLUMNS})`)
        .eq('status', 'current').single(),
    ]);
    edition = check(editionResult);
    renderConferenceContext(edition);
    document.title = `논문 투고·심사 | ${edition.title}`;
    $('#submission-edition-label').textContent = `TVET CO-R&BD ${edition.year} / PAPER PORTAL`;
    $('#submission-footer-edition').textContent = edition.title;
    const is2026Edition = edition.year === 2026;
    $('#submission-cfp-link').href = is2026Edition ? './cfp.html' : './edition.html';
    $('#submission-cfp-link').textContent = is2026Edition ? '모집공고 보기' : '학회 안내 보기';
    $('#submission-template-link').hidden = !is2026Edition;
    $('#submission-template-guide').hidden = !is2026Edition;
    let emailLinkMessage;
    let emailLinkError = false;
    if (emailLink) {
      try {
        await verifyEmail(emailLink);
        emailLinkMessage = isRecovery
          ? '이메일 인증이 완료되었습니다. 새 비밀번호를 설정해 주세요.'
          : emailLink.type === 'email' ? '이메일 인증이 완료되어 회원가입이 완료되었습니다. 내 정보를 입력해 주세요.'
            : '이메일 인증이 완료되었습니다.';
      } catch (error) {
        isRecovery = false;
        emailLinkError = true;
        emailLinkMessage = emailLink.type === 'recovery'
          ? '링크가 유효하지 않거나 만료되었습니다. 비밀번호 재설정을 다시 요청해 주세요.'
          : '링크가 만료되었거나 이미 사용되었습니다. 이미 인증했다면 로그인하고, 인증 전이라면 메일을 다시 받으세요.';
      }
      history.replaceState(null, '', `${location.pathname}${location.search}`);
    }
    // 일반 심사 목록과 배정 링크 모두 첫 렌더에 마감 설정이 필요하다.
    await loadSettings(edition.conference_settings);
    await loadWorkspace();
    workspaceReady = true;
    if (!user && !isRecovery && (location.hash === '#email-verification' || emailLinkParams.get('error_code') === 'otp_expired'
      || (emailLinkError && ['email', 'invite'].includes(emailLink?.type)))) openVerification();
    if (emailLink?.type === 'email' && !emailLinkError && !user) {
      showAuthMode('login');
      emailLinkMessage = '이메일 인증이 완료되어 회원가입이 완료되었습니다. 이메일과 비밀번호로 로그인해 주세요.';
    }
    if (emailLinkMessage) message(emailLinkMessage, emailLinkError);
  } catch (error) { $('#notice').textContent = error.message; message(friendly(error), true); }
}
start();
