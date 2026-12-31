import { readReviewerWorkbook } from './reviewer-workbook.js';

const $ = (selector) => document.querySelector(selector);
const normalized = (value) => value.normalize('NFC').replace(/\s+/g, '');
const tokens = (value) => value.split(/[,，;·\r\n]/).map(part => part.trim()).filter(Boolean);
const validText = (value, max) => value && [...value].length <= max && !/[\x00-\x1f\x7f-\x9f]/.test(value);

function reviewRows(rows, existing, tracks) {
  const keys = new Map(tracks.map(([key, label]) => [normalized(label), key]));
  const seen = new Set();
  const batch = [];
  const counts = { 신규: 0, 기존: 0, 중복: 0, 오류: 0 };
  const preview = document.createDocumentFragment();
  for (const row of rows) {
    const name = row.name.trim(), email = row.email.trim().toLowerCase();
    const fields = [...new Set(tokens(row.tracks).map(label => keys.get(normalized(label))))];
    const specialties = [...new Set(tokens(row.specialties))];
    const role = row.role.trim(), state = row.state.trim();
    let status, detail;
    if (existing.has(email)) {
      status = '기존';
      detail = '등록된 이메일로 변경 없이 유지합니다.';
    } else if (seen.has(email)) {
      status = '중복';
      detail = '첫 번째 유효한 행만 추가합니다.';
    } else {
      const errors = [];
      if (!validText(name, 120)) errors.push('이름 1~120자');
      if (!validText(email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('가입 이메일 형식');
      if (!fields.length || fields.includes(undefined)) errors.push('담당 분야 명칭');
      if (specialties.length > 8 || specialties.some(value => !validText(value, 40))) errors.push('전문 분야 40자 이내 최대 8개');
      if (role && role !== '심사위원') errors.push('역할은 심사위원만 가능');
      if (state && !['활성', '비활성'].includes(state)) errors.push('상태는 활성 또는 비활성');
      if (errors.length) {
        status = '오류';
        detail = errors.join(' · ');
      } else {
        status = '신규';
        detail = tracks.filter(([key]) => fields.includes(key)).map(([, label]) => label).join(', ') + ' · ' + (state || '활성');
        batch.push({ display_name: name, email, tracks: fields, specialties, active: state !== '비활성' });
        seen.add(email);
      }
    }
    counts[status]++;
    const line = document.createElement('li');
    const badge = document.createElement('strong');
    badge.className = status === '신규' ? 'new' : status === '오류' ? 'invalid' : '';
    badge.textContent = status;
    const person = document.createElement('span');
    person.textContent = [name, email].filter(Boolean).join(' · ');
    const note = document.createElement('small');
    note.textContent = detail;
    person.append(note);
    line.append(row.row + '행', badge, person);
    preview.append(line);
  }
  return { batch, preview, counts };
}

export function setupReviewerImport({ tracks, existingEmails, run, save, reload }) {
  const open = $('#committee-upload'), dialog = $('#reviewer-import-dialog');
  const file = $('#reviewer-import-file'), summary = $('#reviewer-import-summary');
  const preview = $('#reviewer-import-preview'), error = $('#reviewer-import-error');
  const cancel = $('#reviewer-import-cancel'), confirm = $('#reviewer-import-confirm');
  const result = $('#reviewer-import-result');
  let batch = [], generation = 0;
  function reset() {
    generation++;
    batch = [];
    summary.textContent = error.textContent = '';
    preview.replaceChildren();
    preview.hidden = confirm.disabled = true;
    confirm.textContent = '신규 추가';
  }
  function close() {
    reset();
    file.value = '';
    dialog.close();
    open.focus({ preventScroll: true });
  }
  for (const [, label] of tracks) {
    const item = document.createElement('li');
    item.textContent = label;
    $('#reviewer-import-tracks').append(item);
  }
  open.hidden = false;
  open.addEventListener('click', () => {
    result.hidden = true;
    dialog.showModal();
  });
  cancel.addEventListener('click', close);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!cancel.disabled) close();
  });
  file.addEventListener('change', async () => {
    reset();
    const request = generation;
    if (!file.files.length) return;
    summary.textContent = '파일을 확인하고 있습니다.';
    let rows;
    try {
      rows = await readReviewerWorkbook(file.files[0]);
    } catch (err) {
      if (request === generation) summary.textContent = err.message;
      return;
    }
    if (request !== generation) return;
    if (!rows.length) {
      summary.textContent = '작성된 행이 없습니다. 두 번째 행부터 심사위원을 입력해 주세요.';
      return;
    }
    const review = reviewRows(rows, existingEmails(), tracks);
    const counts = review.counts;
    summary.textContent = '신규 ' + counts.신규 + '명 · 기존 ' + counts.기존 + '명 · 중복 ' + counts.중복 + '명 · 오류 ' + counts.오류 + '행';
    preview.append(review.preview);
    preview.hidden = false;
    if (counts.신규 > 500) {
      error.textContent = '신규 심사위원을 500명 이하로 나눠서 등록해 주세요.';
    } else if (counts.신규) {
      batch = review.batch;
      confirm.textContent = '신규 ' + batch.length + '명 추가';
      confirm.disabled = false;
    }
  });

  confirm.addEventListener('click', async () => {
    await run(importBatch);
    if (!dialog.open && !open.hidden) open.focus({ preventScroll: true });
  });

  async function importBatch() {
    if (!dialog.open || !batch.length || confirm.disabled) return;
    const request = generation;
    file.disabled = confirm.disabled = cancel.disabled = true;
    confirm.textContent = '추가 중…';
    error.textContent = '';
    try {
      const { added, skipped } = await save(batch);
      if (request !== generation) return;
      let message = '심사위원 ' + added + '명 추가 완료';
      if (skipped) message += ' · 먼저 등록된 ' + skipped + '명 제외';
      try {
        await reload();
      } catch {
        message += ' · 최신 명단을 불러오지 못했습니다. 새로고침해 주세요.';
      }
      if (request !== generation) return;
      result.textContent = message;
      result.hidden = false;
      close();
    } catch (err) {
      if (request !== generation) return;
      error.textContent = err.code === '42501' ? '현재 회차와 심사위원 등록 권한을 확인해 주세요.'
        : err.code === '22023' ? '입력값을 확인한 뒤 파일을 다시 선택해 주세요.'
        : '등록 결과를 확인하지 못했습니다. 명단을 새로고침한 뒤 다시 시도해 주세요.';
      confirm.textContent = '신규 ' + batch.length + '명 추가';
      confirm.disabled = false;
    } finally {
      file.disabled = cancel.disabled = false;
    }
  }

  return () => {
    open.hidden = result.hidden = true;
    close();
  };
}
