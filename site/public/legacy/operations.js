import { portalSession, operationsContacts, conferenceClient, editionDateRange, escapeHtml, kstTime, requireData } from './conference-client.js';

import { permissionPanel } from './permission-groups.js';

const $ = (selector) => document.querySelector(selector);
// Narrow screens show the program panel's lists and forms as separate views (components/page-views.tsx).
const NARROW = window.matchMedia('(max-width: 1000px)');
const CATEGORIES = { student: '학생·졸업생', faculty: '교원·연구자', industry: '기업·기관', other: '기타', presenter: '논문·사례 발표자' };
const STATES = { applied: '확인 대기', confirmed: '참가 확정', cancelled: '취소됨' };
let client;
let speakers = [];
let sessions = [];
let links = [];
let sessionChairs = [];
let sessionPresentations = [];
let edition;
let delegated = false;
let showPermissions;

const kstInputPartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const kstLongDateTimeFormatter = new Intl.DateTimeFormat('ko-KR', {
  dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Seoul',
});

function notice(text, error = false) {
  $('#operations-message').textContent = text;
  $('#operations-message').classList.toggle('error', error);
}

function toInput(value) {
  if (!value) return '';
  const parts = kstInputPartsFormatter.formatToParts(new Date(value));
  const part = (name) => parts.find((item) => item.type === name).value;
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}

function toUtc(value) {
  return value ? new Date(`${value}:00+09:00`).toISOString() : null;
}

async function loadPaperSettings() {
  const settings = requireData(await client.from('conference_settings')
    .select('submissions_open,submission_deadline,revision_deadline,reviews_open,review_deadline,re_review_deadline,final_uploads_open,final_deadline,notice')
    .eq('edition_year', edition.year).single());
  $('#paper-submissions-open').checked = settings.submissions_open;
  $('#paper-submission-deadline').value = toInput(settings.submission_deadline);
  $('#paper-revision-deadline').value = toInput(settings.revision_deadline);
  $('#paper-reviews-open').checked = settings.reviews_open;
  $('#paper-review-deadline').value = toInput(settings.review_deadline);
  $('#paper-re-review-deadline').value = toInput(settings.re_review_deadline);
  $('#paper-final-open').checked = settings.final_uploads_open;
  $('#paper-final-deadline').value = toInput(settings.final_deadline);
  $('#paper-notice').value = settings.notice || '';
  const phase = (open, deadline) => open && (!deadline || Date.now() <= new Date(deadline).getTime()) ? '열림' : '닫힘';
  $('#paper-management-status').textContent = `원고 접수 ${phase(settings.submissions_open, settings.submission_deadline)} · 수정본 ${phase(true, settings.revision_deadline)} · 심사 ${phase(settings.reviews_open, settings.review_deadline)} · 재심사 ${phase(settings.reviews_open, settings.re_review_deadline || settings.review_deadline)} · 최종본 ${phase(settings.final_uploads_open, settings.final_deadline)}`;
}

async function loadRegistrations() {
  const settings = requireData(await client.from('conference_settings')
    .select('registration_open,registration_deadline').eq('edition_year', edition.year).single());
  $('#registration-open').checked = settings.registration_open;
  $('#registration-deadline').value = toInput(settings.registration_deadline);
  $('#registration-deadline-note').textContent = settings.registration_deadline
    ? `현재 ${settings.registration_open && Date.now() <= new Date(settings.registration_deadline).getTime() ? '접수 중' : '접수 종료'} · 마감: ${kstLongDateTimeFormatter.format(new Date(settings.registration_deadline))} KST.`
    : '신청을 열기 전에 마감 시각을 입력해 주세요.';
  await loadPresenterStatus();
}

function presenterState(row) {
  if (!row.has_account) return { text: '계정 없음 (같은 이메일로 가입·인증 필요)', done: false };
  if (!row.registration_id) return { text: '참가 미신청', done: false };
  if (row.registration_status === 'cancelled') return { text: '신청 취소됨', done: false };
  if (row.registration_category !== 'presenter') {
    return { text: `${CATEGORIES[row.registration_category] || '일반'}으로 신청 (발표자 구분 아님)`, done: false };
  }
  return { text: `발표자 ${STATES[row.registration_status]}`, done: true };
}

async function loadPresenterStatus() {
  const rows = requireData(await client.rpc('chair_presenter_status', { p_year: edition.year }));
  const papers = new Map();
  rows.forEach((row) => {
    if (!papers.has(row.paper_id)) papers.set(row.paper_id, { title: row.paper_title, people: [] });
    papers.get(row.paper_id).people.push({ ...row, state: presenterState(row) });
  });
  const list = [...papers.values()];
  const covered = list.filter((paper) => paper.people.some((person) => person.state.done)).length;
  $('#presenter-status-summary').textContent = list.length
    ? `채택 ${list.length}편 · 발표자 등록 ${covered}편 · 미등록 ${list.length - covered}편 (취소되지 않은 '논문·사례 발표자' 신청이 있으면 등록으로 봅니다)`
    : '아직 채택된 원고가 없습니다.';
  list.sort((a, b) => Number(a.people.some((p) => p.state.done)) - Number(b.people.some((p) => p.state.done)));
  $('#presenter-status-list').innerHTML = list.map((paper) => {
    const done = paper.people.some((person) => person.state.done);
    return `<article class="operations-item"><h4>${escapeHtml(paper.title)}</h4>
      <ul>${paper.people.map((person) => `<li>${escapeHtml(person.author_name || '이름 미입력')} · ${escapeHtml(person.author_email || '이메일 없음')} — ${escapeHtml(person.state.text)}</li>`).join('')}</ul>
      <span class="operations-meta">${done ? '발표자 등록됨' : '발표자 미등록'}</span></article>`;
  }).join('');
}

async function loadProgram() {
  // 연사 목록과 세션 목록을 병렬(Promise.all)로 동시에 조회
  const [speakersResult, sessionsResult] = await Promise.all([
    client.from('program_speakers')
      .select('id,full_name,affiliation,bio,is_published')
      .eq('edition_year', edition.year).order('full_name'),
    client.from('program_sessions')
      .select('id,title,session_type,starts_at,ends_at,room,description,moderator,is_published')
      .eq('edition_year', edition.year).order('starts_at', { nullsFirst: false }),
  ]);
  speakers = requireData(speakersResult);
  sessions = requireData(sessionsResult);
  links = sessions.length
    ? requireData(await client.from('program_session_speakers')
      .select('session_id,speaker_id,sort_order').in('session_id', sessions.map((row) => row.id)))
    : [];
  $('#speaker-list').innerHTML = speakers.length ? speakers.map((row) => `<article class="operations-item">
    <h3>${escapeHtml(row.full_name)}</h3><p>${escapeHtml(row.affiliation)}</p>
    <span class="operations-meta">${row.is_published ? '공개' : '초안'}</span>
    <div class="operations-actions"><button type="button" class="operations-button secondary" data-edit-speaker="${row.id}">수정</button>
    <button type="button" class="operations-button secondary" data-delete-speaker="${row.id}">삭제</button></div></article>`).join('')
    : '<p class="operations-empty">등록된 연사가 없습니다.</p>';
  $('#session-speakers').innerHTML = speakers.length ? speakers.map((row) =>
    `<label><input type="checkbox" value="${row.id}" /> ${escapeHtml(row.full_name)}${row.is_published ? '' : ' (비공개)'}</label>`).join('')
    : '<p>먼저 연사를 등록해 주세요.</p>';
  $('#session-list').innerHTML = sessions.length ? sessions.map((row) => `<article class="operations-item">
    <h3>${escapeHtml(row.title)}</h3>
    <p>${row.starts_at ? `${escapeHtml(toInput(row.starts_at).replace('T', ' '))}–${escapeHtml(kstTime(row.ends_at))}` : '시간 미정'} · ${escapeHtml(row.room || '장소 미정')}</p>
    <span class="operations-meta">${row.is_published ? '공개' : '초안'}</span>
    <div class="operations-actions"><button type="button" class="operations-button secondary" data-edit-session="${row.id}">수정</button>
    <button type="button" class="operations-button secondary" data-delete-session="${row.id}">삭제</button></div></article>`).join('')
    : '<p class="operations-empty">등록된 세션이 없습니다.</p>';
}

async function loadSessionChairs() {
  const eligible = sessions.filter((row) => ['oral', 'poster'].includes(row.session_type));
  if (!eligible.length) {
    $('#session-chair-list').innerHTML = '<p class="operations-empty">구두·포스터 세션을 먼저 만드세요.</p>';
    return;
  }
  const ids = eligible.map((row) => row.id);
  // 좌장 배정, 발표 배정, 채택 원고 목록 3개 쿼리를 병렬(Promise.all)로 동시에 조회
  const [chairsResult, presentationsResult, acceptedResult] = await Promise.all([
    client.from('session_chairs')
      .select('session_id,user_id,report_note,report_submitted_at').in('session_id', ids),
    client.from('session_presentations')
      .select('id,session_id,paper_id,paper_title,presenter_name,attendance,award_recommended,chair_note')
      .in('session_id', ids).order('created_at'),
    (delegated ? client.rpc('admin_paper_overview') : client.from('papers').select('id,title,final_presentation'))
      .eq('edition_year', edition.year).eq('status', 'accepted').order('title'),
  ]);
  sessionChairs = requireData(chairsResult);
  sessionPresentations = requireData(presentationsResult);
  const accepted = requireData(acceptedResult);
  const userIds = [...new Set(sessionChairs.map((row) => row.user_id))];
  const profiles = userIds.length ? requireData(await operationsContacts(client, delegated, userIds)) : [];
  const people = new Map(profiles.map((row) => [row.user_id, row]));
  const scheduled = new Set(sessionPresentations.map((row) => row.paper_id));
  $('#session-chair-list').innerHTML = eligible.map((session) => {
    const assignment = sessionChairs.find((row) => row.session_id === session.id);
    const person = assignment && people.get(assignment.user_id);
    const items = sessionPresentations.filter((row) => row.session_id === session.id);
    const available = accepted.filter((paper) => paper.final_presentation === session.session_type && !scheduled.has(paper.id));
    return `<article class="operations-item"><h3>${escapeHtml(session.title)}</h3>
      <p>${escapeHtml(session.session_type === 'oral' ? '구두발표' : '포스터')} · ${escapeHtml(session.room || '장소 미정')}</p>
      <p>좌장 계정: ${escapeHtml(person ? `${person.full_name || '이름 미입력'} (${person.email})` : '미배정')}
      ${assignment?.report_submitted_at ? ' · 보고서 제출 완료' : assignment ? ' · 보고 대기' : ''}</p>
      <form class="session-chair-assign" data-session="${session.id}"><label>좌장 계정 이메일
        <input type="email" name="email" required value="${escapeHtml(person?.email || '')}" placeholder="가입된 계정 이메일" /></label>
        <div class="operations-actions"><button class="operations-button" type="submit" ${assignment?.report_submitted_at ? 'disabled' : ''}>좌장 배정·교체</button>
        ${assignment ? `<button class="operations-button secondary" type="button" data-remove-chair="${session.id}" ${assignment.report_submitted_at ? 'disabled' : ''}>배정 해제</button>` : ''}
        ${assignment?.report_submitted_at ? `<button class="operations-button secondary" type="button" data-reopen-report="${session.id}">보고서 재개</button>` : ''}</div></form>
      <p class="operations-meta">발표 ${items.length}편${assignment?.report_submitted_at ? ` · 좌장 메모: ${escapeHtml(assignment.report_note || '없음')}` : ''}</p>
      <div class="operations-list">${items.map((row) => `<div class="operations-item"><strong>${escapeHtml(row.paper_title)}</strong>
        <p>발표자 ${escapeHtml(row.presenter_name)} · ${escapeHtml({ pending: '확인 전', presented: '발표', absent: '불참' }[row.attendance])}${row.award_recommended ? ' · 우수발표 후보 추천' : ''}</p>
        ${row.chair_note ? `<p>좌장 메모: ${escapeHtml(row.chair_note)}</p>` : ''}
        <button type="button" class="operations-button secondary" data-remove-presentation="${row.id}" ${assignment?.report_submitted_at ? 'disabled' : ''}>발표 배정 해제</button></div>`).join('') || '<p class="operations-empty">배정된 발표가 없습니다.</p>'}</div>
      <form class="session-presentation-add" data-session="${session.id}"><div class="operations-form-grid">
        <label>채택 원고 <select name="paper_id" required><option value="">선택하세요</option>${available.map((paper) =>
          `<option value="${paper.id}">${escapeHtml(paper.title)}</option>`).join('')}</select></label>
        <label>실제 발표자 이름 <input name="presenter_name" maxlength="120" required /></label></div>
        <button class="operations-button secondary" type="submit" ${available.length && !assignment?.report_submitted_at ? '' : 'disabled'}>발표 배정</button></form>
    </article>`;
  }).join('');
}

async function refreshSessionChairs() {
  try {
    await loadSessionChairs();
  } catch (error) {
    if (error.code !== 'PGRST205' && error.code !== '42P01'
      && !/could not find the table|relation .* does not exist/i.test(error.message)) throw error;
    $('#session-chair-list').innerHTML = '<p class="operations-empty">좌장 운영 DB 변경이 아직 적용되지 않았습니다. 기존 참가·프로그램 관리는 계속 이용할 수 있습니다.</p>';
  }
}

async function loadEditions() {
  const rows = requireData(await client.from('conference_editions')
    .select('year,title,start_date,end_date,venue,summary,proceedings_url,status,archive_published')
    .order('year', { ascending: false }));
  $('#edition-list').innerHTML = rows.map((row) => `<article class="operations-item">
    <h3>${escapeHtml(row.title)} <span class="operations-meta">${row.status === 'current' ? '현재' : row.status === 'archived' ? '지난 학회' : '준비 중'}</span></h3>
    <p>${escapeHtml(editionDateRange(row))} · ${escapeHtml(row.venue || '장소 미정')}</p>
    <form class="edition-form" data-edition="${row.year}">
      <label>학회명 <input name="title" required maxlength="160" value="${escapeHtml(row.title)}" ${row.status === 'archived' ? 'disabled' : ''} /></label>
      <div class="operations-form-grid">
        <label>시작일 <input name="start_date" type="date" value="${row.start_date || ''}" ${row.status === 'archived' ? 'disabled' : ''} /></label>
        <label>종료일 <input name="end_date" type="date" value="${row.end_date || ''}" ${row.status === 'archived' ? 'disabled' : ''} /></label>
      </div>
      <label>장소 <input name="venue" maxlength="240" value="${escapeHtml(row.venue)}" ${row.status === 'archived' ? 'disabled' : ''} /></label>
      <label>공개 소개 <textarea name="summary" maxlength="2000">${escapeHtml(row.summary)}</textarea></label>
      <label>승인된 자료집 URL (선택) <input name="proceedings_url" type="url" pattern="https://.*" maxlength="500" value="${escapeHtml(row.proceedings_url || '')}" /></label>
      ${row.status === 'archived' ? `<label class="inline-check"><input name="archive_published" type="checkbox" ${row.archive_published ? 'checked' : ''} /> 아카이브 공개</label>` : ''}
      <div class="operations-actions"><button type="submit" class="operations-button secondary">정보 저장</button>
      ${row.status === 'draft' ? `<button type="button" class="operations-button" data-activate="${row.year}">현재 학회로 전환</button>` : ''}
      ${row.status === 'archived' && row.archive_published ? `<a class="operations-button secondary" href="./edition.html?year=${row.year}">공개 화면</a>` : ''}
      </div>
    </form></article>`).join('');
}

function clearSpeaker() {
  $('#speaker-form').reset();
  $('#speaker-id').value = '';
}

function clearSession() {
  $('#session-form').reset();
  $('#session-id').value = '';
}

$('#paper-settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#paper-settings-form button[type="submit"]');
  button.disabled = true;
  try {
    const noticeText = $('#paper-notice').value.trim();
    if (!noticeText || noticeText.length > 500) throw new Error('공개 투고 안내문을 1~500자로 입력해 주세요.');
    requireData(await client.from('conference_settings').update({
      submissions_open: $('#paper-submissions-open').checked,
      submission_deadline: toUtc($('#paper-submission-deadline').value),
      revision_deadline: toUtc($('#paper-revision-deadline').value),
      reviews_open: $('#paper-reviews-open').checked,
      review_deadline: toUtc($('#paper-review-deadline').value),
      re_review_deadline: toUtc($('#paper-re-review-deadline').value),
      final_uploads_open: $('#paper-final-open').checked,
      final_deadline: toUtc($('#paper-final-deadline').value),
      notice: noticeText,
    }).eq('edition_year', edition.year).select('edition_year').single());
    await loadPaperSettings();
    notice('논문투고·심사 운영 설정을 저장했습니다. 공개 투고 화면에 바로 반영됩니다.');
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
});

$('#registration-settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const deadline = toUtc($('#registration-deadline').value);
    if ($('#registration-open').checked && !deadline) throw new Error('참가 신청 마감 시각을 입력해 주세요.');
    requireData(await client.from('conference_settings')
      .update({ registration_open: $('#registration-open').checked, registration_deadline: deadline })
      .eq('edition_year', edition.year));
    await loadRegistrations();
    notice($('#registration-open').checked ? '일반 참가 신청을 열었습니다.' : '일반 참가 신청을 닫았습니다.');
  } catch (error) { notice(error.message, true); }
});

$('#speaker-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#speaker-form button[type="submit"]');
  button.disabled = true;
  try {
    const values = {
      full_name: $('#speaker-name').value.trim(), affiliation: $('#speaker-affiliation').value.trim(),
      bio: $('#speaker-bio').value.trim(), is_published: $('#speaker-published').checked,
    };
    const id = $('#speaker-id').value;
    if (id) requireData(await client.from('program_speakers').update(values).eq('id', id));
    else requireData(await client.from('program_speakers').insert({ ...values, edition_year: edition.year }));
    clearSpeaker();
    await loadProgram();
    if (NARROW.matches) location.hash = 'speaker-list';
    notice('연사 정보를 저장했습니다.');
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
});

$('#session-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#session-form button[type="submit"]');
  button.disabled = true;
  try {
    const selected = [...document.querySelectorAll('#session-speakers input:checked')].map((input) => input.value);
    const published = $('#session-published').checked;
    if (published && selected.some((id) => !speakers.find((row) => row.id === id)?.is_published)) {
      throw new Error('공개 세션의 연사는 먼저 공개 상태로 저장해 주세요.');
    }
    const values = {
      title: $('#session-title').value.trim(), session_type: $('#session-type').value,
      room: $('#session-room').value.trim(), starts_at: toUtc($('#session-start').value),
      ends_at: toUtc($('#session-end').value), description: $('#session-description').value.trim(),
      moderator: $('#session-moderator').value.trim(), is_published: published,
    };
    if (published && (!values.starts_at || !values.ends_at || !values.room)) {
      throw new Error('공개 세션은 시작·종료 시각과 장소가 필요합니다.');
    }
    const existingId = $('#session-id').value;
    const saved = existingId
      ? requireData(await client.from('program_sessions').update(values).eq('id', existingId).select('id').single())
      : requireData(await client.from('program_sessions').insert({ ...values, edition_year: edition.year }).select('id').single());
    requireData(await client.from('program_session_speakers').delete().eq('session_id', saved.id));
    if (selected.length) requireData(await client.from('program_session_speakers').insert(
      selected.map((speakerId, index) => ({ session_id: saved.id, speaker_id: speakerId, sort_order: index + 1 }))
    ));
    clearSession();
    await loadProgram();
    await refreshSessionChairs();
    if (NARROW.matches) location.hash = 'session-list';
    notice('세션을 저장했습니다. 공개 설정은 프로그램 페이지에 바로 반영됩니다.');
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
});

$('#speaker-clear').addEventListener('click', clearSpeaker);
$('#session-clear').addEventListener('click', clearSession);

$('#create-edition-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const year = Number($('#new-edition-year').value);
  try {
    requireData(await client.rpc('create_conference_edition', { p_year: year }));
    $('#new-edition-year').value = '';
    await loadEditions();
    notice(`${year}년 학회 초안을 만들었습니다. 날짜와 장소가 확정되면 입력해 주세요.`);
  } catch (error) { notice(error.message, true); }
});

$('#edition-list').addEventListener('submit', async (event) => {
  const form = event.target.closest('.edition-form');
  if (!form) return;
  event.preventDefault();
  const values = {
    summary: form.elements.summary.value.trim(),
    proceedings_url: form.elements.proceedings_url.value.trim() || null,
  };
  if (!form.elements.title.disabled) values.title = form.elements.title.value.trim();
  if (!form.elements.start_date.disabled) {
    values.start_date = form.elements.start_date.value || null;
    values.end_date = form.elements.end_date.value || null;
    values.venue = form.elements.venue.value.trim();
  }
  if (form.elements.archive_published) values.archive_published = form.elements.archive_published.checked;
  try {
    requireData(await client.from('conference_editions').update(values).eq('year', Number(form.dataset.edition)));
    await loadEditions();
    notice('학회 정보를 저장했습니다.');
  } catch (error) { notice(error.message, true); }
});

$('#edition-list').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-activate]');
  if (!button) return;
  const year = Number(button.dataset.activate);
  if (!window.confirm(`${year}년 학회를 현재 회차로 전환할까요? 기존 회차의 투고·심사·참가 신청은 닫히고 지난 학회로 이동합니다.`)) return;
  button.disabled = true;
  try {
    requireData(await client.rpc('activate_conference_edition', { p_year: year }));
    location.reload();
  } catch (error) { notice(error.message, true); button.disabled = false; }
});

$('#speaker-list').addEventListener('click', async (event) => {
  const edit = event.target.closest('[data-edit-speaker]');
  const remove = event.target.closest('[data-delete-speaker]');
  if (edit) {
    const row = speakers.find((item) => item.id === edit.dataset.editSpeaker);
    $('#speaker-id').value = row.id;
    $('#speaker-name').value = row.full_name;
    $('#speaker-affiliation').value = row.affiliation;
    $('#speaker-bio').value = row.bio;
    $('#speaker-published').checked = row.is_published;
    if (NARROW.matches) location.hash = 'speaker-form';
    $('#speaker-form').scrollIntoView({ behavior: 'smooth' });
  }
  if (remove && window.confirm('연사를 삭제하면 세션과의 연결도 제거됩니다. 삭제할까요?')) {
    try {
      requireData(await client.from('program_speakers').delete().eq('id', remove.dataset.deleteSpeaker));
      await loadProgram(); notice('연사를 삭제했습니다.');
    } catch (error) { notice(error.message, true); }
  }
});

$('#session-list').addEventListener('click', async (event) => {
  const edit = event.target.closest('[data-edit-session]');
  const remove = event.target.closest('[data-delete-session]');
  if (edit) {
    const row = sessions.find((item) => item.id === edit.dataset.editSession);
    $('#session-id').value = row.id;
    $('#session-title').value = row.title;
    $('#session-type').value = row.session_type;
    $('#session-room').value = row.room;
    $('#session-start').value = toInput(row.starts_at);
    $('#session-end').value = toInput(row.ends_at);
    $('#session-description').value = row.description;
    $('#session-moderator').value = row.moderator;
    $('#session-published').checked = row.is_published;
    const linked = new Set(links.filter((link) => link.session_id === row.id).map((link) => link.speaker_id));
    document.querySelectorAll('#session-speakers input').forEach((input) => { input.checked = linked.has(input.value); });
    if (NARROW.matches) location.hash = 'session-form';
    $('#session-form').scrollIntoView({ behavior: 'smooth' });
  }
  if (remove && window.confirm('세션을 삭제할까요? 공개 프로그램에서도 사라집니다.')) {
    try {
      requireData(await client.from('program_sessions').delete().eq('id', remove.dataset.deleteSession));
      await loadProgram(); await refreshSessionChairs(); notice('세션을 삭제했습니다.');
    } catch (error) { notice(error.message, true); }
  }
});

$('#session-chair-list').addEventListener('submit', async (event) => {
  const assign = event.target.closest('.session-chair-assign');
  const add = event.target.closest('.session-presentation-add');
  if (!assign && !add) return;
  event.preventDefault();
  const form = assign || add;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    if (assign) {
      const email = assign.elements.email.value.trim().toLowerCase();
      const lookup = delegated ? client.rpc('admin_contacts', { p_email: email })
        : client.from('profiles').select('user_id').ilike('email', email);
      const profile = requireData(await lookup.maybeSingle());
      if (!profile) throw new Error('가입된 계정을 찾을 수 없습니다. 좌장이 먼저 로그인했는지 확인해 주세요.');
      const existing = sessionChairs.find((row) => row.session_id === assign.dataset.session);
      if (existing) requireData(await client.from('session_chairs').update({ user_id: profile.user_id })
        .eq('session_id', assign.dataset.session).select('session_id').single());
      else requireData(await client.from('session_chairs').insert({
        session_id: assign.dataset.session, user_id: profile.user_id,
      }).select('session_id').single());
      notice('좌장 계정을 배정했습니다. 공개용 좌장 표기는 세션 편집에서 별도로 확인해 주세요.');
    } else {
      requireData(await client.from('session_presentations').insert({
        session_id: add.dataset.session,
        paper_id: add.elements.paper_id.value,
        presenter_name: add.elements.presenter_name.value.trim(),
      }).select('id').single());
      notice('발표를 세션에 배정했습니다.');
    }
    await refreshSessionChairs();
  } catch (error) { notice(error.message, true); button.disabled = false; }
});

$('#session-chair-list').addEventListener('click', async (event) => {
  const removeChair = event.target.closest('[data-remove-chair]');
  const removePresentation = event.target.closest('[data-remove-presentation]');
  const reopen = event.target.closest('[data-reopen-report]');
  const button = removeChair || removePresentation || reopen;
  if (!button) return;
  if ((removeChair || removePresentation) && !window.confirm('이 배정을 해제할까요? 기존 좌장 기록도 함께 삭제됩니다.')) return;
  button.disabled = true;
  try {
    if (removeChair) requireData(await client.from('session_chairs').delete()
      .eq('session_id', removeChair.dataset.removeChair));
    else if (removePresentation) requireData(await client.from('session_presentations').delete()
      .eq('id', removePresentation.dataset.removePresentation));
    else requireData(await client.from('session_chairs').update({ report_submitted_at: null })
      .eq('session_id', reopen.dataset.reopenReport).select('session_id').single());
    await refreshSessionChairs();
    notice(reopen ? '좌장 보고서를 다시 열었습니다.' : '배정을 해제했습니다.');
  } catch (error) { notice(error.message, true); button.disabled = false; }
});

const STAFF_ROLES = { chair: '위원장', session_chair: '좌장', co_chair: '공동위원장', organizing_chair: '조직위원장', organizing_member: '조직위원', program_chair: '학술위원장', program_member: '학술위원', secretariat: '사무국' };
const STAFF_LISTS = { registrations: '등록자', submissions: '논문 제출자', reviewers: '심사위원', session_chairs: '좌장', committee: '위원회', members: '회원가입', registration_desk: '등록 확인', session_attendance: '세션 참석' };

async function loadStaff() {
  const [staffResult, logResult, rosterResult] = await Promise.all([
    client.rpc('chair_list_staff', { p_year: edition.year }),
    client.rpc('chair_staff_access_log', { p_year: edition.year, p_limit: 50 }),
    client.rpc('chair_list_committee', { p_year: edition.year }),
  ]);
  const roster = requireData(rosterResult) || [];
  $('#committee-roster').innerHTML = roster.length ? roster.map((row) => `<article class="operations-item">
    <h3>${escapeHtml(STAFF_ROLES[row.staff_role] || row.staff_role)} · ${escapeHtml(row.full_name)}${row.affiliation ? ` (${escapeHtml(row.affiliation)})` : ''}</h3>
    <p>${row.active ? `연결됨 · ${escapeHtml(row.linked_email)} · ${escapeHtml(kstLongDateTimeFormatter.format(new Date(row.expires_at)))}까지`
      : row.linked_email && row.expires_at ? `인증 대기 · ${escapeHtml(row.linked_email)}`
      : row.linked_email ? `권한 없음 (회수·만료) · 이전 연결 ${escapeHtml(row.linked_email)}`
      : row.invited_email ? `가입 대기 · ${escapeHtml(row.invited_email)}로 가입·인증하면 자동 연결` : '이메일 미등록 · 권한 없음'}</p>
    <form class="operations-actions" data-link-committee="${row.id}"><label>계정 이메일 <input type="email" name="email" required autocomplete="off" /></label>
      <button type="submit" class="operations-button secondary">${row.active ? '다시 연결' : row.invited_email ? '이메일 변경' : '연결·등록'}</button>
      </form></article>`).join('')
    : '<p class="operations-empty">등록된 위원회 명단이 없습니다.</p>';
  const staff = requireData(staffResult) || [];
  const log = requireData(logResult) || [];
  $('#staff-list').innerHTML = staff.length ? staff.map((row) => `<article class="operations-item">
    <h3>${escapeHtml(row.full_name || '이름 미입력')} · ${escapeHtml(STAFF_ROLES[row.staff_role] || row.staff_role)}</h3>
    <p>${escapeHtml(row.email)} · ${row.active ? `${escapeHtml(kstLongDateTimeFormatter.format(new Date(row.expires_at)))}까지` : row.revoked_at ? '회수됨' : Date.parse(row.expires_at) > Date.now() ? '인증 대기' : '만료됨'}${row.last_access_at ? ` · 최근 열람 ${escapeHtml(kstLongDateTimeFormatter.format(new Date(row.last_access_at)))}` : ''}</p>
    <span class="operations-meta">${row.active ? '조회 가능' : '권한 없음'}</span>
    ${!row.revoked_at && Date.parse(row.expires_at) > Date.now() ? `<div class="operations-actions"><button type="button" class="operations-button secondary" data-revoke-staff="${row.id}">권한 회수</button></div>` : ''}</article>`).join('')
    : '<p class="operations-empty">부여한 운영진 권한이 없습니다.</p>';
  $('#staff-log').innerHTML = log.length ? log.map((row) => `<p>${escapeHtml(kstLongDateTimeFormatter.format(new Date(row.accessed_at)))} · ${escapeHtml(row.actor_email)} (${escapeHtml(STAFF_ROLES[row.staff_role] || row.staff_role)}) · ${escapeHtml(STAFF_LISTS[row.list_name] || row.list_name)} ${row.row_count}건</p>`).join('')
    : '<p class="operations-empty">열람 기록이 없습니다.</p>';
}

$('#staff-grant-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    requireData(await client.rpc('chair_grant_staff', {
      p_year: edition.year, p_email: $('#staff-email').value.trim(), p_role: $('#staff-role').value,
      p_expires_at: toUtc($('#staff-expires').value),
    }));
    $('#staff-grant-form').reset();
    await loadStaff();
    notice('운영진 조회 권한을 부여했습니다.');
  } catch (error) { notice(error.message, true); }
});

$('#committee-roster').addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-link-committee]');
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const result = requireData(await client.rpc('chair_link_committee', { p_roster_id: form.dataset.linkCommittee, p_email: form.elements.email.value.trim() }));
    await loadStaff();
    notice(result === 'linked' ? '위원 계정을 연결하고 권한을 부여했습니다.'
      : '이메일을 등록했습니다. 해당 이메일로 가입·인증을 마치면 자동으로 연결됩니다. 메일은 발송되지 않습니다.');
  } catch (error) { notice(error.message, true); button.disabled = false; }
});

$('#staff-list').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-revoke-staff]');
  if (!button || !window.confirm('이 운영진의 명단 조회 권한을 회수할까요?')) return;
  button.disabled = true;
  try {
    requireData(await client.rpc('chair_revoke_staff', { p_id: button.dataset.revokeStaff }));
    await loadStaff();
    notice('권한을 회수했습니다.');
  } catch (error) { notice(error.message, true); button.disabled = false; }
});

// Operational announcements: save → test to yourself → confirm with the recipient count.
const SEGMENTS = {
  registrants_confirmed: '참가 확정자', registrants_active: '참가 신청자', authors_submitted: '투고자',
  authors_accepted: '채택 원고 투고자', authors_draft: '초안만 있는 회원', reviewers_active: '심사위원',
  marketing_consented: '홍보 수신 동의자 (광고)',
};
const MAILS_PER_MINUTE = 2;
let announcement = null;
let announcementCount = null;
let announcementBusy = false;

function announcementDirty() {
  return !announcement || announcement.segment !== $('#announcement-segment').value
    || announcement.subject !== $('#announcement-subject').value.trim()
    || announcement.body !== $('#announcement-body').value.trim();
}

function renderAnnouncementState() {
  const dirty = announcementDirty();
  const tested = announcement?.test_sent_at && !dirty;
  $('#announcement-test').disabled = announcementBusy || !announcement || dirty;
  $('#announcement-confirm').disabled = announcementBusy || !tested || !announcementCount;
  $('#announcement-state').textContent = !announcement ? '새 공지를 작성하고 저장하세요.'
    : dirty ? '변경 내용이 있습니다. 저장한 뒤 다시 테스트 발송해 주세요.'
      : !announcement.test_sent_at ? '저장됨. 나에게 테스트 발송으로 내용을 확인해 주세요.'
        : `테스트 발송 ${kstLongDateTimeFormatter.format(new Date(announcement.test_sent_at))}. 받은 메일을 확인한 뒤 발송을 확정하세요.`;
}

async function previewAnnouncement() {
  const segment = $('#announcement-segment').value;
  $('#announcement-count').textContent = '수신자 수를 확인하는 중입니다.';
  $('#announcement-ad-note').hidden = segment !== 'marketing_consented';
  try {
    announcementCount = requireData(await client.rpc('chair_announcement_preview', { p_segment: segment }));
    if (segment !== $('#announcement-segment').value) return;
    const minutes = Math.ceil(announcementCount / MAILS_PER_MINUTE);
    $('#announcement-count').textContent = announcementCount
      ? `${SEGMENTS[segment]} ${announcementCount}명 · 발송 예상 약 ${minutes}분 (분당 ${MAILS_PER_MINUTE}통)`
      : `${SEGMENTS[segment]}: 현재 받을 수 있는 수신자가 없습니다.`;
  } catch (error) {
    announcementCount = null;
    $('#announcement-count').textContent = `수신자 수를 불러오지 못했습니다: ${error.message}`;
  }
  renderAnnouncementState();
}

async function loadAnnouncements() {
  const rows = requireData(await client.rpc('chair_announcements', { p_limit: 20 })) || [];
  $('#announcement-list').innerHTML = rows.length ? rows.map((row) => {
    const state = row.cancelled_at ? '취소됨' : row.confirmed_at ? `발송 확정 ${kstLongDateTimeFormatter.format(new Date(row.confirmed_at))}`
      : row.test_sent_at ? '테스트 발송됨 · 미확정' : '작성 중';
    const counts = row.confirmed_at ? `수신자 ${row.recipient_count}명 · 대기 ${row.pending} · 발송 ${row.sent} · 전달 ${row.delivered}`
      + `${row.bounced ? ` · 반송 ${row.bounced}` : ''}${row.complained ? ` · 스팸 신고 ${row.complained}` : ''}`
      + `${row.failed ? ` · 실패 ${row.failed}` : ''}${row.cancelled ? ` · 취소 ${row.cancelled}` : ''}` : '';
    const actions = [
      !row.confirmed_at && !row.cancelled_at ? `<button type="button" class="operations-button secondary" data-edit-announcement="${row.id}">이어서 작성</button>` : '',
      !row.cancelled_at && (!row.confirmed_at || row.pending) ? `<button type="button" class="operations-button secondary" data-cancel-announcement="${row.id}">${row.confirmed_at ? '남은 발송 취소' : '공지 취소'}</button>` : '',
    ].join('');
    return `<article class="operations-item"><h3>${escapeHtml(row.subject)}</h3>
      <p>${escapeHtml(SEGMENTS[row.segment] || row.segment)} · ${escapeHtml(state)}</p>
      ${counts ? `<span class="operations-meta">${escapeHtml(counts)}</span>` : ''}
      ${actions ? `<div class="operations-actions">${actions}</div>` : ''}</article>`;
  }).join('') : '<p class="operations-empty">아직 작성한 공지가 없습니다.</p>';
  $('#announcement-list').dataset.rows = JSON.stringify(rows.map(({ id, segment, subject, body, test_sent_at }) => ({ id, segment, subject, body, test_sent_at })));
}

async function announcementAction(task) {
  if (announcementBusy) return;
  announcementBusy = true;
  renderAnnouncementState();
  try { await task(); } catch (error) { notice(error.message, true); }
  finally { announcementBusy = false; renderAnnouncementState(); }
}

$('#announcement-segment').addEventListener('change', previewAnnouncement);
['#announcement-subject', '#announcement-body'].forEach((id) => $(id).addEventListener('input', renderAnnouncementState));

$('#announcement-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const subject = $('#announcement-subject').value.trim();
  const body = $('#announcement-body').value.trim();
  if (subject.length < 2 || body.length < 10) { notice('제목은 2자 이상, 본문은 10자 이상 입력해 주세요.', true); return; }
  announcementAction(async () => {
    const segment = $('#announcement-segment').value;
    const id = requireData(await client.rpc('chair_announcement_save', { p_id: announcement?.id || null, p_segment: segment, p_subject: subject, p_body: body }));
    const unchanged = announcement && !announcementDirty();
    announcement = { id, segment, subject, body, test_sent_at: unchanged ? announcement.test_sent_at : null };
    await loadAnnouncements();
    notice('공지를 저장했습니다.');
  });
});

$('#announcement-test').addEventListener('click', () => announcementAction(async () => {
  const address = requireData(await client.rpc('chair_announcement_test', { p_id: announcement.id }));
  announcement.test_sent_at = new Date().toISOString();
  await loadAnnouncements();
  notice(`테스트 메일을 ${address}(으)로 보냈습니다. 1–2분 안에 도착합니다.`);
}));

$('#announcement-confirm').addEventListener('click', () => announcementAction(async () => {
  await previewAnnouncement();
  const typed = window.prompt(`${SEGMENTS[announcement.segment]} ${announcementCount}명에게 "${announcement.subject}"을(를) 보냅니다. 발송 후에는 회수할 수 없습니다.\n확정하려면 수신자 수(${announcementCount})를 입력하세요.`);
  if (typed === null) return;
  if (Number(typed) !== announcementCount) throw new Error('입력한 수신자 수가 일치하지 않아 발송하지 않았습니다.');
  const sent = requireData(await client.rpc('chair_announcement_confirm', { p_id: announcement.id, p_expected_count: announcementCount }));
  announcement = null;
  $('#announcement-form').reset();
  await Promise.all([loadAnnouncements(), previewAnnouncement()]);
  notice(`${sent}명에게 발송을 확정했습니다. 분당 ${MAILS_PER_MINUTE}통씩 순서대로 발송됩니다.`);
}));

$('#announcement-new').addEventListener('click', () => {
  announcement = null;
  $('#announcement-form').reset();
  previewAnnouncement();
});

$('#announcement-list').addEventListener('click', (event) => {
  const edit = event.target.closest('[data-edit-announcement]');
  const cancel = event.target.closest('[data-cancel-announcement]');
  const rows = JSON.parse($('#announcement-list').dataset.rows || '[]');
  if (edit) {
    const row = rows.find((item) => item.id === edit.dataset.editAnnouncement);
    if (!row) return;
    announcement = { ...row };
    $('#announcement-segment').value = row.segment;
    $('#announcement-subject').value = row.subject;
    $('#announcement-body').value = row.body;
    previewAnnouncement();
    $('#announcement-subject').focus();
  }
  if (cancel) {
    if (!window.confirm('이 공지의 남은 발송을 취소할까요? 이미 발송된 메일은 회수할 수 없습니다.')) return;
    announcementAction(async () => {
      const n = requireData(await client.rpc('chair_announcement_cancel', { p_id: cancel.dataset.cancelAnnouncement }));
      if (announcement?.id === cancel.dataset.cancelAnnouncement) { announcement = null; $('#announcement-form').reset(); }
      await loadAnnouncements();
      notice(`공지를 취소했습니다. 대기 중이던 ${n}통을 보내지 않습니다.`);
    });
  }
});

// 운영 메뉴: 상단 제목·상태는 그대로 두고 아래 영역만 메뉴별 화면으로 바꿉니다.
// 기존 링크(#paper-management, #registration-management 등)는 해당 화면을 엽니다.
const OPS_DEFAULT_TAB = 'papers';
function opsTabFor(hash) {
  const id = decodeURIComponent((hash || '').replace(/^#/, ''));
  const target = id ? document.getElementById(id) : null;
  return target?.closest('[data-ops-panel]')?.dataset.opsPanel || OPS_DEFAULT_TAB;
}
// Retain initialized forms so changing tabs preserves edits. Share a pending
// load on rapid navigation, but allow a failed tab to be retried independently.
const tabLoads = new Map();
const tabLoaders = {
  papers: loadPaperSettings,
  registration: loadRegistrations,
  program: async () => { await loadProgram(); await refreshSessionChairs(); },
  announcements: () => Promise.all([loadAnnouncements(), previewAnnouncement()]),
  committee: loadStaff,
  editions: loadEditions,
  permissions: () => showPermissions(),
};
let selectedTab;
async function showOpsTab(tab) {
  if (!edition) return;
  if ((delegated && ['committee', 'editions'].includes(tab)) ||
      (tab === 'permissions' && !showPermissions)) tab = OPS_DEFAULT_TAB;
  if (selectedTab === tab) return;
  selectedTab = tab;
  document.querySelectorAll('[data-ops-tab]').forEach((link) => {
    if (link.dataset.opsTab === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  centerOpsTab();
  document.querySelectorAll('[data-ops-panel]').forEach(panel => { panel.hidden = true; });
  notice('선택한 메뉴의 데이터를 불러오고 있습니다.');
  try {
    if (!tabLoads.has(tab)) tabLoads.set(tab, tabLoaders[tab]());
    await tabLoads.get(tab);
    // Memberships may have changed in another view. Fetch on each return.
    if (tab === 'permissions') tabLoads.delete(tab);
    if (tab !== selectedTab) return;
    document.querySelector(`[data-ops-panel="${tab}"]`).hidden = false;
    notice('운영 데이터를 불러왔습니다. 공개 설정을 변경하면 사이트에 바로 반영됩니다.');
  } catch {
    tabLoads.delete(tab);
    if (tab !== selectedTab) return;
    selectedTab = null;
    notice('선택한 메뉴의 데이터를 불러오지 못했습니다. ', true);
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'operations-button secondary';
    retry.textContent = '다시 시도';
    retry.addEventListener('click', () => showOpsTab(tab));
    $('#operations-message').append(retry);
  }
}
// 좁은 화면에서는 메뉴가 가로로 스크롤되므로, 페이지는 그대로 두고 메뉴 줄만 현재 화면 쪽으로 옮깁니다.
function centerOpsTab() {
  const menu = document.querySelector('.operations-menu');
  const current = menu?.querySelector('[aria-current="page"]');
  if (menu && current && menu.scrollWidth > menu.clientWidth) {
    menu.scrollLeft = current.offsetLeft - (menu.clientWidth - current.offsetWidth) / 2;
  }
}
document.querySelectorAll('[data-ops-tab]').forEach((link) => {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    if (location.hash !== link.hash) history.pushState(null, '', link.hash);
    showOpsTab(link.dataset.opsTab);
    // 다른 화면으로 바꿀 때 아래로 스크롤된 상태라면 메뉴 바로 아래(새 화면의 시작)로 돌아갑니다.
    const header = document.querySelector('.site-header')?.offsetHeight || 0;
    const top = $('#operations-workspace').getBoundingClientRect().top + window.scrollY - header;
    if (window.scrollY > top) window.scrollTo({ top });
  });
});
window.addEventListener('popstate', () => showOpsTab(opsTabFor(location.hash)));
window.addEventListener('hashchange', () => showOpsTab(opsTabFor(location.hash)));
function syncOpsHeaderHeight() {
  const header = document.querySelector('.site-header');
  if (header) document.documentElement.style.setProperty('--ops-header-h', `${header.offsetHeight}px`);
}
syncOpsHeaderHeight();
window.addEventListener('resize', syncOpsHeaderHeight);

async function start() {
  try {
    client = await conferenceClient();
    const { user, access } = await portalSession(client);
    if (!user) throw new Error('관리자 또는 위원장 계정으로 로그인해 주세요.');
    const { role, edition: current } = access;
    if (!role) throw new Error('관리자 또는 위원장 권한이 필요합니다.');
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && session?.user?.id !== user.id)) {
        $('#operations-workspace').hidden = true;
        location.reload();
      }
    });
    edition = current;
    delegated = role === 'admin';
    const permissionsLink = $('[data-ops-tab="permissions"]');
    if (role === 'super_admin') {
      showPermissions = permissionPanel(client, edition.year, async () => {
        // Avoid fetching staff and audit records for an unopened tab.
        if (tabLoads.has('committee')) {
          await tabLoads.get('committee');
          await loadStaff();
        }
      });
      permissionsLink.hidden = false;
    } else {
      permissionsLink.remove();
      $('[data-ops-panel="permissions"]').remove();
    }
    const label = { admin: '관리자', super_admin: '슈퍼 관리자', chair: '위원장' }[role];
    $('#operations-edition-label').textContent = `TVET CO-R&BD ${edition.year} / ${label}`;
    $('#operations-intro').textContent = delegated
      ? `${edition.title}의 접수 일정, 참가 신청, 프로그램과 공지 메일을 관리합니다.`
      : `${edition.title}의 논문투고·심사, 참가신청, 프로그램과 연도별 학회 기록을 관리합니다.`;
    $('#operations-review-link').hidden = false;
    $('#operations-monitor-link').hidden = !delegated;
    if (delegated) {
      $('#operations-review-link span').textContent = '원고 심사 관리';
      $('#operations-review-link small').textContent = '접수·심사 현황과 발표 편성';
      $('#operations-workspace a[href="./chair.html"]').textContent = '원고 심사 현황';
      document.querySelectorAll('[data-ops-tab="committee"], [data-ops-tab="editions"]')
        .forEach((node) => node.remove());
    }
    document.title = `학회 운영 관리 | ${edition.title}`;
    if (edition.start_date && edition.end_date) {
      $('#session-start').min = `${edition.start_date}T00:00`;
      $('#session-start').max = `${edition.end_date}T23:59`;
      $('#session-end').min = `${edition.start_date}T00:00`;
      $('#session-end').max = `${edition.end_date}T23:59`;
    }
    $('#operations-workspace').hidden = false;
    await showOpsTab(opsTabFor(location.hash));
  } catch (error) { notice(error.message, true); }
}
start();
