import { escapeHtml as esc, requireData } from './conference-client.js';

const $ = (selector) => document.querySelector(selector);
const lists = '위원회 집계와 운영 현황 명단을 조회합니다.';
const groups = {
  co_chair: ['공동위원장', `${lists} 심사위원 풀을 관리하고 원고별 심사위원을 배정합니다. 슈퍼 관리자는 이 목록에서 제외됩니다.`],
  organizing_chair: ['조직위원장', `${lists} 등록·참석과 행사 준비 현황을 확인합니다.`],
  organizing_member: ['조직위원', `${lists} 등록·참석 현황을 확인합니다.`],
  program_chair: ['학술위원장', `${lists} 심사위원 풀과 배정을 관리하고 원고 심사 결과를 판정합니다.`],
  program_member: ['학술위원', `${lists} 원고 판정은 분야 담당 학술위원으로 별도 지정된 경우에만 가능합니다.`],
  reviewer: ['심사위원', '배정받은 원고 열람, 이해관계 신고, 심사의견 작성·제출이 가능합니다. 심사위원 풀에서 분야별로 지정하거나 해제하세요.', './chair.html#reviewers', '심사위원 지정·해제'],
  session_chair: ['좌장', '담당 세션의 발표·참석 현황을 확인하고 좌장 보고서를 제출합니다. 프로그램에서 세션별로 지정하거나 해제하세요.', '#session-chair-management', '좌장 지정·해제'],
  secretariat_1: ['사무국 1티어', '관리자 권한으로 2티어 업무와 함께 접수 일정, 프로그램·좌장, 공지, 납부·증빙, 발급기관 설정과 종합 모니터링을 관리합니다. 권한 설정과 심사 판정은 제외됩니다.'],
  secretariat_2: ['사무국 2티어', '일반 사무국 권한으로 운영 현황과 명단을 조회하고 등록 확인, 현장 체크인과 세션 출석을 처리합니다.'],
};
const feedback = [
  ['Super admin required','슈퍼 관리자만 이 작업을 할 수 있습니다.'],
  ['Verified non-chair account required','이메일 인증을 완료한 일반 회원 계정을 입력하세요. 슈퍼 관리자와 시스템 위원장은 지정할 수 없습니다.'],
  ['Already appointed','이미 담당자로 지정된 계정입니다. 사무국은 티어 변경을 이용하고 다른 그룹으로 이동할 때는 기존 지정을 먼저 해제하세요.'],
  ['Appointment changed','담당자 정보가 바뀌었습니다. 새로고침 후 다시 확인하세요.'],
  ['Check roster link','위원회 명단에서 이름과 사무국 계정 연결을 확인하세요.'],
  ['duplicate key','같은 명단 정보가 있습니다. 위원회·권한에서 기존 연결을 확인하세요.'],
];

export function permissionPanel(client, year, refreshStaff) {
  const groupList = $('#permission-groups');
  const detail = $('#permission-detail');
  const people = $('#permission-people');
  const actions = $('#permission-actions');
  const status = $('#permission-status');
  let selected = 'co_chair';
  let members = [];
  let busy = false;
  const ofGroup = (key) => members.filter(row => row.group_key === key);

  function render() {
    const [label, scope, link, action] = groups[selected];
    groupList.innerHTML = Object.entries(groups).map(([key,[name]]) =>
      `<button type="button" data-permission-group="${key}" aria-pressed="${selected===key}" aria-controls="permission-detail">
        ${name}<span>${ofGroup(key).length}명</span></button>`).join('');
    $('#permission-name').textContent = label;
    $('#permission-scope').textContent = scope;
    actions.innerHTML = link
      ? `<a class="operations-button" href="${link}">${action} →</a>`
      : `<form id="permission-appoint" class="operations-actions">
          <label>인증된 계정 이메일<input type="email" name="email" autocomplete="off" placeholder="name@example.org" maxlength="254" required /></label>
          <button type="submit" class="operations-button">담당자 지정</button>
        </form>`;
    const rows = ofGroup(selected);
    people.innerHTML = rows.map((row,index) => {
      const tier = selected === 'secretariat_1' ? '2티어' : '1티어';
      const expiry = row.expires_at ? ' · ' + new Date(row.expires_at).toLocaleDateString('ko-KR',{timeZone:'Asia/Seoul'}) + ' 만료' : '';
      return `<li><div><strong>${esc(row.name)}</strong> <small class="permission-state" data-active="${row.active}">${row.active?'활성':row.appointment_id?'인증 대기':'권한 없음'}</small>
        <p>${esc(row.email || '이메일 미등록')}${esc(expiry)}</p>
        ${row.detail?`<p>${esc(row.detail)}</p>`:''}</div>
        ${row.appointment_id?`<div class="operations-actions">
          ${row.active&&selected.startsWith('secretariat_')?`<button type="button" class="operations-button secondary" data-index="${index}" data-member-action="switch_tier">${tier}로 변경</button>`:''}
          <button type="button" class="operations-button secondary" data-index="${index}" data-member-action="remove">지정 해제</button>
        </div>`:''}</li>`;
    }).join('') || '<li>현재 이 그룹에 등록된 담당자가 없습니다.</li>';
    detail.hidden = false;
  }

  function lock(value) {
    busy = value;
    $('#permission-management').querySelectorAll('button, input').forEach(el=>{ el.disabled=value; });
  }

  async function refresh(message='') {
    if (busy) return;
    lock(true);
    status.textContent = '그룹별 명단을 불러오고 있습니다.';
    try {
      members = requireData(await client.rpc('permission_group_members',{p_year:year}));
      render();
      status.textContent = message;
    } catch {
      detail.hidden = true;
      members = [];
      groupList.replaceChildren();
      people.replaceChildren();
      status.textContent = '명단을 불러오지 못했습니다. 슈퍼 관리자 권한과 현재 회차를 확인하세요.';
    } finally { lock(false); }
  }

  async function change(action, email, row) {
    if (busy || !email) return;
    const label = groups[selected][0];
    const next = selected==='secretariat_1'?'secretariat_2':'secretariat_1';
    const target = action==='switch_tier'?next:selected;
    const subject = row ? `${row.name} (${email})` : email;
    let question = action==='remove' ? `${subject} 님의 ${label} 지정을 해제할까요? 계정은 유지됩니다.`
      : action==='switch_tier' ? `${subject} 님을 ${label}에서 ${groups[next][0]}로 변경할까요? 만료일은 유지됩니다.`
      : `${email} 계정을 ${label} 담당자로 지정할까요? 권한은 행사 종료 30일 후까지 유효합니다.`;
    if (action!=='remove' && target.startsWith('secretariat_')) question += '\n\n' + groups[target][1];
    if (action!=='remove' && target==='secretariat_1' && !row?.roster_linked) {
      question += '\n사무국 명단에 없는 경우 이 계정의 이름, 소속과 이메일로 명단에도 등록합니다.';
    }
    if (!window.confirm(question)) return;
    lock(true);
    status.textContent = '권한을 저장하고 있습니다.';
    try {
      requireData(await client.rpc('manage_permission_member',{
        p_year:year, p_group:selected, p_email:email, p_action:action, p_id:row?.appointment_id || null,
      }));
    } catch (error) {
      status.textContent = feedback.find(([key])=>error.message?.includes(key))?.[1] || '권한을 저장하지 못했습니다. 명단과 계정을 확인하세요.';
      lock(false);
      return;
    }
    selected = target;
    lock(false);
    await refresh(action==='remove' ? `${label} 지정을 해제했습니다.` : `${groups[target][0]} 권한을 적용했습니다.`);
    try { await refreshStaff(); }
    catch { status.textContent += ' 위원회 명단은 새로고침 후 확인하세요.'; }
  }

  groupList.addEventListener('click',event=>{
    const key=event.target.closest('[data-permission-group]')?.dataset.permissionGroup;
    if (busy || !Object.hasOwn(groups,key)) return;
    selected=key;
    status.textContent='';
    render();
    groupList.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
  });
  actions.addEventListener('submit',event=>{
    event.preventDefault();
    void change('appoint',event.target.elements.email.value.trim().toLowerCase());
  });
  people.addEventListener('click',event=>{
    const button=event.target.closest('[data-member-action]');
    if (!button) return;
    const row=ofGroup(selected)[Number(button.dataset.index)];
    if (row?.appointment_id) void change(button.dataset.memberAction,row.email,row);
  });
  $('#permission-refresh').addEventListener('click',()=>refresh());
  return refresh;
}
