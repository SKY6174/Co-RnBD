import { conferenceClient, conferenceConfig, portalSession, renderConferenceContext, escapeHtml, requireData } from './conference-client.js';
import { registrationNo, depositorName, one } from './member-documents.js';

const $ = (selector) => document.querySelector(selector);
const STATES = { applied: '확인 대기', confirmed: '참가 확정', cancelled: '취소됨' };
const CATEGORIES = { student: '학생·졸업생', faculty: '교원·연구자', industry: '기업·기관', other: '기타', presenter: '논문·사례 발표자' };
let client;
let config;
let user;
let registration;
let open = false;
let presenterOpen = false;
let presenterEligible = false;
let edition;
let authGeneration = 0;

const utcShortDayFormatter = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'UTC',
  month: 'long',
  day: 'numeric',
  weekday: 'short',
});
const kstLongDateTimeFormatter = new Intl.DateTimeFormat('ko-KR', {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'Asia/Seoul',
});

function attendanceDays() {
  if (!edition.start_date || !edition.end_date) return [];
  const days = [];
  for (let day = new Date(`${edition.start_date}T00:00:00Z`);
    day <= new Date(`${edition.end_date}T00:00:00Z`) && days.length < 7;
    day.setUTCDate(day.getUTCDate() + 1)) {
    const value = day.toISOString().slice(0, 10);
    const label = utcShortDayFormatter.format(day);
    days.push({ value, label });
  }
  return days;
}

function notice(text, error = false) {
  $('#registration-message').textContent = text;
  $('#registration-message').classList.toggle('error', error);
}

function showWaiver(waived) {
  $('.registration-fee').hidden = waived;
  $('#registration-transfer').hidden = waived;
  $('#registration-waiver').hidden = !waived;
}

function clearAccount() {
  showWaiver(false);
  user = null;
  registration = null;
  $('#registration-account').textContent = '로그인 상태를 확인하는 중입니다.';
  $('#registration-login').hidden = true;
  $('#registration-sign-out-actions').hidden = true;
  $('#registration-current').replaceChildren();
  $('#registration-current').hidden = true;
  $('#registration-form').reset();
  $('#registration-form').hidden = true;
}

function showSignedOut() {
  clearAccount();
  $('#registration-account').textContent = '참가 신청에는 계정 로그인이 필요합니다.';
  $('#registration-login').hidden = false;
  void loadAuthAvailability(config);
}

async function loadAuthAvailability(config) {
  const naverReady = config.naverEnabled === true;
  $('[data-registration-login="custom:naver"]').disabled = !naverReady;
  let settings = {};
  try {
    const settingsResponse = await fetch(`${config.url}/auth/v1/settings`, {
      headers: { apikey: config.publishableKey },
    });
    if (settingsResponse.ok) settings = await settingsResponse.json();
  } catch { /* 제공자 설정을 읽지 못해도 이메일 로그인 링크는 이용할 수 있습니다. */ }
  const googleReady = settings.external?.google === true;
  $('[data-registration-login="google"]').disabled = !googleReady;
  $('#registration-auth-availability').textContent = googleReady || naverReady
    ? '이메일 로그인과 연결된 소셜 계정을 이용할 수 있습니다.'
    : '간편로그인은 연동 준비 중입니다. 이메일로 가입하거나 로그인할 수 있습니다.';
}

$('#registration-login').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-registration-login]');
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    const { error } = await client.auth.signInWithOAuth({
      provider: button.dataset.registrationLogin,
      options: { redirectTo: `${location.origin}/registration.html` },
    });
    if (error) throw error;
  } catch (error) {
    notice(`로그인 설정을 확인해 주세요: ${error.message}`, true);
    button.disabled = false;
  }
});

async function load() {
  const generation = ++authGeneration;
  const [editionResult, session] = await Promise.all([
    client.from('conference_editions')
      .select('year,title,start_date,end_date,venue,status,conference_settings(registration_open,registration_deadline,final_deadline)')
      .eq('status', 'current').single(),
    portalSession(client).then(account => {
      // Email login does not depend on the event calendar or OAuth providers.
      if (generation === authGeneration && !account.user) showSignedOut();
      return account;
    }),
  ]);
  if (generation !== authGeneration) return;
  const currentEdition = requireData(editionResult);
  const settings = one(currentEdition.conference_settings);
  if (!settings || (session.user && session.access.edition.year !== currentEdition.year)) {
    throw new Error('현재 학회와 신청 설정을 확인하지 못했습니다. 새로고침해 주세요.');
  }
  edition = currentEdition;
  open = Boolean(edition.start_date && settings.registration_open
    && Date.now() <= new Date(settings.registration_deadline).getTime());
  presenterOpen = Boolean(edition.start_date && (settings.final_deadline
    ? Date.now() <= new Date(settings.final_deadline).getTime() : open));
  const presenterDeadlineText = settings.final_deadline
    ? `${kstLongDateTimeFormatter.format(new Date(settings.final_deadline))} KST` : '';
  const days = attendanceDays();
  $('#attendance-days').innerHTML = days.map(({ value, label }) =>
    `<label class="inline-check"><input type="checkbox" name="attendance-day" value="${value}" /> ${escapeHtml(label)}</label>`).join('');
  $('#registration-edition-label').textContent = `TVET CO-R&BD ${edition.year} / ATTENDANCE`;
  const deadlineText = settings.registration_deadline
    ? `${kstLongDateTimeFormatter.format(new Date(settings.registration_deadline))} KST`
    : '확정 전';
  const presenterWindow = !open && presenterOpen;
  renderConferenceContext(edition);
  $('#registration-intro').innerHTML = `
    <div class="operations-spec-grid">
      <div class="operations-spec-item"><span>REGISTRATION</span><strong>${open ? '참가신청 접수 중' : presenterWindow ? '채택 원고 발표자 등록 중' : '참가신청 마감 또는 준비 중'}</strong></div>
      <div class="operations-spec-item"><span>${presenterWindow ? '발표자 등록 마감' : '일반 참가신청 마감'}</span><strong>${escapeHtml(presenterWindow ? presenterDeadlineText : deadlineText)}</strong></div>
      <div class="operations-spec-item"><span>APPROVAL</span><strong>논문 투고와 별도 신청 · 사무국 확인 후 확정</strong></div>
    </div>
  `;
  document.title = `참가 신청 | ${edition.title}`;
  user = session.user;
  $('#registration-login').hidden = Boolean(user);
  $('#registration-sign-out-actions').hidden = !user;
  if (!user) {
    notice(presenterWindow
      ? `채택 원고 발표자는 ${presenterDeadlineText}까지 신청할 수 있습니다. 로그인 후 '논문·사례 발표자'를 선택해 주세요.`
      : open ? '신청을 받는 중입니다. 로그인 후 참가 날짜를 선택해 주세요.' : '참가 신청은 현재 열려 있지 않습니다.');
    return;
  }
  const currentUser = user;
  const [profileResult, registrationResult, eligibilityResult] = await Promise.all([
    client.from('profiles')
      .select('full_name,affiliation,email').eq('user_id', currentUser.id).single(),
    client.from('attendee_registrations')
      .select('id,registration_serial,category,attendance_days,status,checked_in_at,created_at,staff_registered,registration_billing(status)')
      .eq('edition_year', edition.year).eq('user_id', currentUser.id).maybeSingle(),
    client.rpc('presenter_registration_eligible', { p_year: edition.year }),
  ]);
  if (generation !== authGeneration || user?.id !== currentUser.id) return;
  const profile = requireData(profileResult);
  registration = requireData(registrationResult);
  presenterEligible = Boolean(requireData(eligibilityResult));
  const complete = Boolean(profile.full_name?.trim() && profile.affiliation?.trim());
  $('#registration-account').innerHTML = complete
    ? `<strong>${escapeHtml(profile.full_name)}</strong> · ${escapeHtml(profile.affiliation)}<br><small>${escapeHtml(profile.email || currentUser.email)}</small>`
    : '참가 신청에는 이름과 소속기관이 필요합니다. <a href="./submission.html?returnTo=registration#profile">내 정보 입력하기 →</a>';
  const presenterOption = $('#registration-category option[value="presenter"]');
  const presenterOnly = presenterWindow && presenterEligible;
  presenterOption.hidden = presenterOption.disabled = !(presenterEligible && presenterOpen) && registration?.category !== 'presenter';
  $('#registration-category').querySelectorAll('option[value]:not([value=""]):not([value="presenter"])').forEach((option) => {
    option.disabled = presenterOnly;
  });
  const payment = one(registration?.registration_billing)?.status;
  const waived = registration?.status !== 'cancelled' && payment === 'waived';
  showWaiver(waived);
  const current = $('#registration-current');
  current.hidden = !registration;
  if (registration) {
    const selectedDays = registration.attendance_days.map((day) => days.find((entry) => entry.value === day)?.label || day).join(' · ');
    const paymentNote = waived ? ' · <strong>등록비 면제</strong>'
      : registration.status !== 'cancelled' && (!payment || payment === 'unpaid')
        ? ` · 개인 계좌이체 입금자명 <strong>${escapeHtml(depositorName(profile.full_name, registration))}</strong>` : '';
    const source = registration.staff_registered && registration.status !== 'cancelled' ? ' · 운영진 자동 등록' : '';
    current.innerHTML = `<div class="operations-note"><strong>${escapeHtml(STATES[registration.status])}</strong>${source}<br>${escapeHtml(selectedDays)} · ${escapeHtml(CATEGORIES[registration.category])}<br><small>등록연번 <strong>${escapeHtml(registrationNo(registration))}</strong>${paymentNote}</small></div>`
      + (registration.status !== 'cancelled' && !registration.checked_in_at
        ? '<div class="operations-actions"><button id="cancel-registration" type="button" class="operations-button secondary">신청 취소</button></div>' : '');
    $('#cancel-registration')?.addEventListener('click', cancelRegistration);
    $('#registration-category').value = registration.category;
  }
  if (presenterOnly && (!registration || registration.status === 'cancelled' || registration.category !== 'presenter')) {
    $('#registration-category').value = 'presenter';
  }
  if (registration) {
    document.querySelectorAll('[name="attendance-day"]').forEach((input) => {
      input.checked = registration.attendance_days.includes(input.value);
    });
  }
  const canApply = open || (presenterEligible && presenterOpen);
  $('#registration-form').hidden = !canApply || !complete || (registration && registration.status === 'confirmed');
  $('#registration-form button[type="submit"]').textContent = registration?.status === 'cancelled' ? '다시 신청' : registration ? '신청 내용 변경' : '참가 신청 제출';
  notice(presenterOnly && complete && registration?.status !== 'confirmed'
    ? `일반 참가 신청은 마감되었습니다. 채택 원고 발표자는 ${presenterDeadlineText}까지 '논문·사례 발표자'로 신청할 수 있습니다.`
    : !canApply ? '참가 신청은 현재 열려 있지 않습니다. 기존 신청 상태는 아래에서 확인할 수 있습니다.'
    : registration?.staff_registered && registration.status === 'applied'
      ? complete ? '운영진으로 자동 등록되었습니다. 참가 날짜와 구분을 확인해 주세요.' : '운영진으로 자동 등록되었습니다. 이름과 소속기관을 확인해 주세요.'
    : !complete ? '이름과 소속기관을 먼저 입력해 주세요.'
      : registration?.status === 'confirmed' ? '참가가 확정되었습니다.'
        : registration?.status === 'applied' ? '신청이 접수되었습니다. 사무국 확인을 기다려 주세요.'
          : '참가 날짜와 구분을 선택해 신청해 주세요.');
}

async function cancelRegistration() {
  if (!window.confirm('참가 신청을 취소할까요?')) return;
  try {
    requireData(await client.from('attendee_registrations').update({ status: 'cancelled' }).eq('id', registration.id));
    await load();
  } catch (error) { notice(error.message, true); }
}

$('#registration-sign-out').addEventListener('click', async () => {
  const button = $('#registration-sign-out');
  button.disabled = true;
  try {
    const { error } = await client.auth.signOut();
    if (error) throw error;
    notice('로그아웃했습니다.');
  } catch (error) {
    notice(`로그아웃하지 못했습니다: ${error.message}`, true);
  } finally {
    button.disabled = false;
  }
});

$('#registration-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const days = [...document.querySelectorAll('[name="attendance-day"]:checked')].map((input) => input.value);
  if (!days.length) { notice('참가 날짜를 한 개 이상 선택해 주세요.', true); return; }
  const button = $('#registration-form button[type="submit"]');
  button.disabled = true;
  try {
    const values = { category: $('#registration-category').value, attendance_days: days, status: 'applied' };
    if (registration) {
      requireData(await client.from('attendee_registrations').update(values).eq('id', registration.id));
    } else {
      requireData(await client.from('attendee_registrations').insert({ ...values, user_id: user.id, edition_year: edition.year }));
    }
    // Optional promotional consent is recorded only when ticked; leaving it unticked changes nothing.
    let consentFailed = false;
    if ($('#registration-marketing').checked) {
      try { requireData(await client.rpc('set_marketing_consent', { p_consent: true, p_source: 'registration' })); }
      catch { consentFailed = true; }
    }
    await load();
    if (consentFailed) notice('참가 신청은 저장했지만 홍보 메일 수신 동의는 저장하지 못했습니다. 마이페이지에서 다시 동의해 주세요.', true);
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
});

async function start() {
  try {
    config = await conferenceConfig();
    client = await conferenceClient(config);
    let accountId = requireData(await client.auth.getSession()).session?.user?.id;
    client.auth.onAuthStateChange((event, session) => {
      const nextId = session?.user?.id;
      if (event === 'TOKEN_REFRESHED' || (event !== 'USER_UPDATED' && nextId === accountId)) return;
      accountId = nextId;
      const ticket = ++authGeneration;
      clearAccount();
      setTimeout(() => {
        if (ticket === authGeneration) load().catch(error => notice(error.message, true));
      }, 0);
    });
    await load();
  } catch (error) {
    const preparing = ['PGRST204', 'PGRST205', '42703'].includes(error.code)
      || /could not find (the table|the .*column)/i.test(error.message);
    $('#registration-account').textContent = preparing ? '참가 신청 시스템을 준비 중입니다.' : '신청 정보를 불러오지 못했습니다.';
    notice(preparing ? '참가 신청은 운영 준비 후 시작됩니다.' : '신청 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.', !preparing);
  }
}
start();
