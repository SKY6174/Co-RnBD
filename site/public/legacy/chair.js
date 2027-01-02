import { createClient } from '/vendor/supabase-2.57.0.js';
import { conferenceConfig, conferenceClient, portalSession, escapeHtml as esc, requireData as data } from './conference-client.js';
import { clearRosterExport, configureRosterExports, exportTime, setRosterExport, setWorkbookExport } from './roster-export.js';
import { setupReviewerImport } from './reviewer-import.js';

const $ = (selector) => document.querySelector(selector);
const TRACKS = { master_eng:'전문기술석사 (공학 분야)',master_sci:'전문기술석사 (자연과학 분야)',industry_joint:'산학공동기술개발과제',convergence_etc:'기타 산학융합과제',applied:'전문기술석사 응용연구',industry:'산학공동기술개발과제 성과발표',convergence:'산업융합기술',education:'TVET 정책·교육연구' };
// Retired track codes stay in TRACKS for labels only; pickers show the four current tracks.
const ACTIVE_TRACKS = Object.entries(TRACKS).filter(([key]) => ['master_eng','master_sci','industry_joint','convergence_etc'].includes(key));
const TRACK_OPTIONS = ACTIVE_TRACKS.map(([, label]) => label);
const STATUS = {submitted:'제출 완료',under_review:'심사 중',revision:'수정 요청',accepted:'채택',rejected:'반려',withdrawn:'철회'};
const REVIEW = {assigned:'심사 대기',draft:'임시저장',submitted:'심사 제출',declined:'배정 거절'};
const RECOMMENDATION = {accept:'Accept · 채택 권고',revise:'Accept after revision · 수정 후 채택 권고',reject:'Reject · 반려 권고'};
const ACTION = {paper_submitted:'원고 제출',paper_status_changed:'진행 상태 변경',review_assigned:'심사위원 배정',review_revoked:'심사 배정 철회',review_submitted:'심사 의견 제출',review_declined:'심사 배정 거절',decision_published:'판정 확정·공개',file_uploaded:'PDF 업로드',final_checked:'최종본 확인 완료'};
const REQUIRED_REVIEWERS = 2;
const FILTERS = [['all','전체 접수'],['unassigned','배정 필요'],['reviewing','심사 중'],['ready','판정 대기'],['revision','수정 요청'],['accepted','채택'],['rejected','반려'],['withdrawn','철회'],['final_pending','최종본 확인 대기']];
const dateFormatter = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short'});
const date = (value) => value ? dateFormatter.format(new Date(value))+' KST' : '—';
const sameTime = (a,b) => Boolean(a && b) && new Date(a).getTime()===new Date(b).getTime();
let client, user, edition, selectedId, selectedPaper, pendingDecision;
let deskRole, isChief=false, canAssign=false, canRemove=false, adminView=false, committee=[];
const DESK_ROLES = {chair:'심사 관리 위원장',co_chair:'공동위원장',program_chair:'학술위원장',associate_editor:'분야 담당 학술위원'};
let papers=[], membersById=new Map(), busy=false;
let papersReady = false;
let paperRequest = 0;
let detailRequest=0;
let priorityFilter='all', countTimer;
const selected = () => selectedPaper;
const OVERVIEW_COLUMNS = 'id,owner_id,title,track,status,submitted_at,contact_name,contact_email,final_presentation,assigned_session,paper_authors(full_name,affiliation,email,sort_order),reviews(reviewer_id,review_state,revoked_at,manuscript_submitted_at),paper_files(id,version,file_stage),paper_final_checks(file_id)';
const editorTracks = () => new Set(committee.filter(c=>c.active && c.committee_role==='associate_editor' && c.email===user.email?.toLowerCase()).map(c=>c.track));
// General RLS also grants author/reviewer reads; the editorial desk has its own scope.
const mayDecide = p => Boolean(p) && (isChief || deskRole==='program_chair' || editorTracks().has(p.track));
const ownAddress = value => Boolean(value) && value.trim().toLowerCase()===user.email?.toLowerCase();
const editorialPaper = p => isChief || ((canAssign || editorTracks().has(p.track)) && p.owner_id!==user.id
  && !ownAddress(p.contact_email) && !(p.paper_authors||[]).some(a=>ownAddress(a.email))
  && !(p.reviews||[]).some(r=>r.reviewer_id===user.id && r.review_state==='declined'));
const currentReviews = (p) => (p.reviews||[]).filter(r=>sameTime(r.manuscript_submitted_at,p.submitted_at));
const activeReviews = (p) => currentReviews(p).filter(r=>!r.revoked_at && r.review_state!=='declined');
const panelReady = (p) => Boolean(p) && activeReviews(p).length===REQUIRED_REVIEWERS;
const complete = (p) => panelReady(p) && activeReviews(p).every(r=>r.review_state==='submitted');
const latestFinal = (p) => (p.paper_files||[]).filter(f=>f.file_stage==='final').sort((a,b)=>b.version-a.version)[0];
const finalCheck = (p) => Array.isArray(p.paper_final_checks) ? p.paper_final_checks[0] : p.paper_final_checks;
const finalConfirmed = (p) => Boolean(latestFinal(p) && finalCheck(p)?.file_id===latestFinal(p).id);
const memberName = (id) => membersById.get(id)?.full_name || membersById.get(id)?.email || '회원';
const badge = (status) => `<span class="chair-badge ${esc(status)}">${esc(STATUS[status]||status)}</span>`;
function notice(text,error=false) { const el=$('#chair-message');el.textContent=text;el.classList.toggle('error',error);el.setAttribute('role',error?'alert':'status'); }
function friendly(error) {
  const text=error?.message||'처리하지 못했습니다. 다시 시도해 주세요.';
  if (/Exactly two active reviewers/.test(text)) return '현재 제출본에 심사위원 2명을 배정해야 판정할 수 있습니다. 거절·철회된 배정은 제외됩니다.';
  if (/Super admin required/.test(text)) return '슈퍼 관리자만 심사위원 풀에서 삭제할 수 있습니다.';
  if (/Reviewer selection changed|Invalid reviewer selection/.test(text)) return '명단이나 회차가 변경되었습니다. 새로고침 후 다시 확인해 주세요.';
  const messages=[[/Active field reviewer membership required/,'해당 분야 명부의 활성 심사위원만 배정할 수 있습니다. 분야별 위원 구성을 확인해 주세요.'],[/Editors require two completed reviews/,'학술위원회는 현재 제출본의 심사 2건이 모두 완료된 뒤 판정할 수 있습니다.'],[/Editors may change decision fields only/,'분야 담당 학술위원은 담당 분야 원고의 판정만 변경할 수 있습니다.'],[/duplicate key|reviews_manuscript_reviewer_key/,'이미 이 제출본에 배정된 심사위원입니다.'],[/Reviewer (is an author|has a conflict|is the contact person|declared a conflict)/,'제출자·공동저자·연락 담당자 또는 이해관계를 신고한 위원은 배정할 수 없습니다.'],[/At most two/,'유효 심사위원은 최대 2명입니다. 기존 배정을 교체해 주세요.'],[/Incomplete reviews/,'미완료 심사에 대한 예외 판정 사유를 5자 이상 입력해 주세요.'],[/Reviews changed|Review snapshot required/,'심사 내용이 변경됐거나 화면이 오래되었습니다. 새로고침 후 최신 심사 의견을 확인해 주세요.'],[/Paper changed|Assignment changed/,'다른 작업으로 원고가 변경됐습니다. 새로고침 후 다시 확인해 주세요.'],[/latest final PDF/,'더 최신인 최종본이 있습니다. 새로고침 후 확인해 주세요.'],[/Chair permission|required.*permission|row-level security/,'이 작업에 필요한 위원장 권한을 확인해 주세요.'],[/Remove the paper from its session/,'프로그램에 편성된 원고입니다. 운영 관리에서 편성을 해제한 뒤 판정·발표 형태를 변경해 주세요.']];
  return messages.find(([pattern])=>pattern.test(text))?.[1]||text;
}
async function allRows(factory) {
  const rows=[];
  for(let offset=0;;offset+=300) { const part=data(await factory().range(offset,offset+299));rows.push(...part);if(part.length<300)return rows; }
}
// Keep delegated operations on the logged staff lists. Never fetch editorial
// details, attachments, individual reviews or the private assignment directory.
async function loadAdminOverview() {
  const request = paperRequest;
  const [list, sessions] = await Promise.all([
    allRows(()=>client.rpc('staff_list_submissions',{p_year:edition.year})
      .select('paper_no,title,track,status,submitted_at,submitter_name,submitter_affiliation,authors,reviewers_assigned,reviews_submitted,final_presentation')
      .not('submitted_at','is',null).order('submitted_at',{ascending:false}).order('paper_no')),
    allRows(()=>client.rpc('admin_paper_overview').select('assigned_session').eq('status','accepted').order('assigned_session')),
  ]);
  if (request !== paperRequest) return;
  papers=list;
  papersReady = true;
  renderList();
  renderProgramStats(sessions);
}

let poolRequest = 0;
function resetPoolExport() {
  clearRosterExport($('#committee-export'));
  return ++poolRequest;
}

async function loadAdminPool() {
  const request = resetPoolExport();
  const list=$('#committee-list');
  $('#committee-count').textContent='심사위원 명단을 불러오고 있습니다.';
  list.replaceChildren();
  try {
    const entries=await allRows(()=>client.rpc('staff_list_reviewers',{p_year:edition.year})
      .select('track,committee_role,display_name,email,active,has_account')
      .order('track').order('email').order('committee_role'));
    if (request !== poolRequest) return;
    committee = entries;
    renderCommittee();
  } catch(error) {
    if (request !== poolRequest) return;
    $('#committee-count').textContent='명단을 불러오지 못했습니다. 권한을 확인하고 다시 시도해 주세요.';
    notice(friendly(error),true);
  }
}

function configureAdminView() {
  $('.chair-heading p:last-child').textContent='현재 회차의 원고 접수와 심사 진행, 심사위원 풀, 발표 편성을 조회합니다.';
  $('#chair-status-filter option[value="final_pending"]').remove();
  $('#chair-table thead tr').innerHTML='<th scope="col" class="col-no">연번</th><th scope="col">분야 / 논문제목</th><th scope="col" class="col-author">제출자 / 제출시각</th><th scope="col" class="col-review">심사 진행상황</th><th scope="col" class="col-status">제출현황</th>';
  $('#committee-add').hidden=true;
  $('#committee-hint').textContent='분야별 배정·제출·거절 건수는 심사위원 활동에서 확인하세요.';
  $('#committee-table thead th:nth-child(2)').textContent='담당 분야';
  $('#committee-table thead th:last-child').remove();
  $('#committee-table thead th:last-child').textContent='계정 등록';
}

async function load() {
  clearPaperExports();
  const request = resetPoolExport();
  if(adminView)return loadAdminOverview();
  committee=await allRows(()=>client.from('review_committee').select('*').eq('edition_year',edition.year).order('track').order('display_name'));
  if(canAssign) {
    const accounts=await allRows(()=>client.rpc('review_desk_pool_accounts').order('roster_id'));
    const byRoster=new Map(accounts.map(account=>[account.roster_id,account]));
    committee=committee.map(entry=>{
      const account=byRoster.get(entry.id);
      return {...entry,user_id:account?.account_id,affiliation:account?.affiliation,expertise_tracks:account?.expertise_tracks};
    });
  }
  const tracks=editorTracks();
  if(!canAssign&&!tracks.size){papers=[];selectedId=null;selectedPaper=null;$('#chair-workspace').hidden=true;$('#chair-access').hidden=false;throw Error('활성 분야 담당 학술위원 권한을 확인해 주세요.');}
  const priorTrack=$('#chair-track-filter').value;
  $('#chair-track-filter').innerHTML='<option value="all">전체 분야</option>'+ACTIVE_TRACKS.filter(([key])=>canAssign||tracks.has(key)).map(([key,label])=>`<option value="${key}">${label}</option>`).join('');
  $('#chair-track-filter').value=canAssign||tracks.has(priorTrack)?priorTrack:'all';
  const [list,profiles]=await Promise.all([
    allRows(()=>{const query=client.from('papers').select(OVERVIEW_COLUMNS).eq('edition_year',edition.year).neq('status','draft').not('submitted_at','is',null).order('id');return canAssign?query:query.in('track',[...tracks]).neq('owner_id',user.id);}),
    allRows(()=>client.from('profiles').select('user_id,full_name,email,affiliation,expertise_tracks').order('user_id')),
  ]);
  const roster=committee;
  for(const c of roster)if(c.user_id&&!profiles.some(p=>p.user_id===c.user_id))profiles.push({user_id:c.user_id,full_name:c.display_name,email:c.email,affiliation:c.affiliation,expertise_tracks:c.expertise_tracks || roster.filter(row=>row.user_id===c.user_id&&row.active).map(row=>row.track)});
  if (request !== poolRequest) return;
  if (canAssign) renderCommittee();
  papers=list.filter(editorialPaper).sort((a,b)=>new Date(b.submitted_at)-new Date(a.submitted_at));membersById=new Map(profiles.map(p=>[p.user_id,p]));
  papersReady = true;
  renderList();
  renderProgramStats();
}
const specialties = (entry) => (entry?.specialties || []).join(' · ');
// Pool rows are keyed by the login email, including memberships awaiting verification.
// Keep the individual records in committee for assignment and permission checks.
const fieldsDialog=$('#committee-fields-dialog');
const committeeEmail=entry=>entry.email.trim().toLowerCase();
const committeeRole=entry=>entry.committee_role==='associate_editor'?'분야 담당 학술위원':'심사위원';
const committeeTrack=entry=>TRACKS[entry.track]||entry.track;
const canToggle=entry=>isChief||(canAssign&&entry.committee_role==='reviewer');
function toggleButton(entry,label) {
  if(!canToggle(entry))return '—';
  const action=entry.active?'비활성화':'활성화';
  return `<button type="button" class="chair-open" data-committee-toggle="${esc(entry.id)}" data-chair-write aria-label="${esc(label)} ${action}">${action}</button>`;
}
function renderCommitteeFields(email) {
  const entries=committee.filter(entry=>committeeEmail(entry)===email);
  if(!entries.length){fieldsDialog.close();return;}
  fieldsDialog.dataset.email=email;
  const reviewers=entries.filter(entry=>entry.committee_role==='reviewer');
  $('#committee-remove-all').hidden=!canRemove||!reviewers.length;
  $('#committee-remove-all').textContent=reviewers.length>1?'모든 분야의 심사위원 풀에서 삭제':'심사위원 풀에서 삭제';
  $('#committee-fields-account').textContent=`${entries[0].display_name} · ${email}`;
  $('#committee-fields-list').innerHTML=entries.map(entry=>{
    const label=`${committeeTrack(entry)} ${committeeRole(entry)}`;
    return `<li>
      <div><strong>${esc(committeeTrack(entry))}</strong>
        <small>${esc([committeeRole(entry),specialties(entry)].filter(Boolean).join(' · '))}</small>
        <span class="chair-badge${entry.active?' accepted':''}">${entry.active?'활성':'비활성'}</span>
      </div>
      <div class="committee-field-actions">
        ${toggleButton(entry,label)}
        ${canRemove&&reviewers.length>1&&entry.committee_role==='reviewer'?
          `<button type="button" class="chair-open committee-remove" data-chair-write data-remove-field="${esc(entry.id)}" aria-label="${esc(label)} 분야 삭제">분야 삭제</button>`:''}
      </div>
    </li>`;
  }).join('');
}
function renderCommittee() {
  const connectionStates = adminView
    ? { linked: '등록됨', waiting: '연결 대기' }
    : { linked: '계정 연결 완료', waiting: '계정 연결 대기' };
  const states = { active: '활성', partial: '일부 활성', inactive: '비활성' };
  const byEmail=new Map();
  for(const entry of committee){
    const email=committeeEmail(entry);
    if(!byEmail.has(email))byEmail.set(email,[]);
    byEmail.get(email).push(entry);
  }
  const groups=[...byEmail.values()].sort((a,b)=>a[0].display_name.localeCompare(b[0].display_name,'ko'));
  const activeReviewer=entry=>entry.active&&entry.committee_role==='reviewer';
  const people=groups.filter(entries=>entries.some(activeReviewer)).length;
  $('#committee-count').textContent=`활성 심사위원 ${people}명 · 분야별 등록 ${committee.filter(activeReviewer).length}건`;
  const rows=groups.map(entries=>{
    const first=entries[0];
    const linked=entries.some(entry=>adminView?entry.has_account:entry.user_id);
    const tracks=[...new Set(entries.map(committeeTrack))];
    const expertise=adminView?[]:[...new Set(entries.flatMap(entry=>entry.specialties||[]))];
    const roles=[...new Set(entries.map(committeeRole))];
    const active=entries.filter(entry=>entry.active).length;
    const state=active===entries.length?states.active:active?states.partial:states.inactive;
    const connection = linked ? connectionStates.linked : connectionStates.waiting;
    return {entries, name:first.display_name, email:committeeEmail(first), tracks, expertise, roles, active, state, linked, connection};
  });
  $('#committee-list').innerHTML=rows.map(row=>{
    const {entries, tracks, expertise, roles, active, state, linked, connection}=row;
    const first=entries[0], email=esc(row.email), name=esc(row.name);
    const removable=canRemove&&entries.some(entry=>entry.committee_role==='reviewer');
    const control=adminView?'':entries.length===1&&!removable?toggleButton(first,first.display_name):
      `<button type="button" class="chair-open" data-committee-manage="${email}" aria-haspopup="dialog" aria-label="${name} 분야 관리" data-chair-write>${removable?'관리':'분야 관리'}</button>`;
    return `<tr>
      <th scope="row"><strong>${name}</strong><small>${email}</small></th>
      <td class="committee-tracks">${tracks.map(track=>`<span>${esc(track)}</span>`).join('')}${expertise.length?`<small>${esc(expertise.join(' · '))}</small>`:''}</td>
      <td class="committee-roles">${roles.map(esc).join('<br>')}</td>
      <td><span class="chair-badge${active?' accepted':''}">${state}</span></td>
      <td class="committee-link"><span class="chair-badge${linked?'':' revision'}">${connection}</span></td>
      ${adminView?'':`<td>${control}</td>`}
    </tr>`;
  }).join('')||`<tr><td colspan="${adminView?5:6}" class="chair-roster-empty">등록된 분야별 위원이 없습니다.</td></tr>`;
  if(fieldsDialog.open)renderCommitteeFields(fieldsDialog.dataset.email);
  const columns = [
    ['이름', 16, (r) => r.name],
    ['가입 이메일', 34, (r) => r.email],
    ['담당 분야', 36, (r) => r.tracks.join('\n'), undefined, TRACK_OPTIONS],
    ...(adminView ? [] : [['전문 분야', 32, (r) => r.expertise.join(' · ')]]),
    ['역할', 24, (r) => r.roles.join('\n'), undefined, ['심사위원']],
    ['상태', 15, (r) => r.state, Object.values(states), [states.active, states.inactive]],
    [adminView ? '계정 등록' : '계정 연결', 19, (r) => r.connection, Object.values(connectionStates), null],
  ];
  setRosterExport($('#committee-export'), '심사위원 풀', edition.year, columns, rows);
}
const PRESENTATION_TYPES = { oral: '구두', poster: '포스터', demo: '데모' };
const PROGRAM_SESSIONS = { oral_1: '구두 1', oral_2: '구두 2', oral_3: '구두 3', poster_1: '포스터 1' };

function renderProgramStats(sessionRows) {
  const accepted = papers.filter((paper) => paper.status === 'accepted');
  const targets = Object.entries({ oral: 20, poster: 30 }).map(([key, target]) => ({
    key, label: PRESENTATION_TYPES[key], target,
    count: accepted.filter((paper) => paper.final_presentation === key).length,
  }));
  const sessions = Object.entries(PROGRAM_SESSIONS).map(([key, label]) => ({
    label, count: (sessionRows ?? accepted).filter((paper) => paper.assigned_session === key).length,
  }));
  const tracks = Object.entries(TRACKS).filter(([key]) =>
    ACTIVE_TRACKS.some(([active]) => active === key) || papers.some((paper) => paper.track === key)
  ).map(([key, label]) => ({
    label, received: papers.filter((paper) => paper.track === key).length,
    selected: accepted.filter((paper) => paper.track === key).length,
  }));
  if (papersReady) setProgramExport(targets, sessions, tracks, accepted);
  $('#chair-program-stats').innerHTML=`
    <div class="chair-program-targets">${targets.map(({key,label,target,count})=>{
      return `<div class="chair-program-target chair-program-target-${key}">
        <h3>${label} 채택</h3>
        <div class="chair-program-figure"><strong>${count}<small>편</small></strong><span>최소 ${target}편 목표</span></div>
        <progress class="chair-program-progress" aria-label="${label} 채택 목표" max="${target}" value="${Math.min(count,target)}"></progress>
      </div>`;
    }).join('')}</div>
    <div class="chair-program-breakdown">
      <section aria-labelledby="chair-session-title">
        <h3 id="chair-session-title">세션별 편성</h3>
        <dl class="chair-program-sessions">${sessions.map(({label,count})=>{
          return `<div><dt>${label}</dt><dd>${count}<small>편</small></dd></div>`;
        }).join('')}</dl>
      </section>
      <section aria-labelledby="chair-track-title">
        <h3 id="chair-track-title">분야별 접수·채택</h3>
        <div class="chair-program-tracks">
          <table class="chair-data-table" aria-labelledby="chair-track-title">
            <thead><tr><th scope="col">분야</th><th scope="col">접수</th><th scope="col">채택</th></tr></thead>
            <tbody>${tracks.map(({label,received,selected})=>{
              return `<tr><th scope="row">${esc(label)}</th><td>${received}</td><td>${selected}</td></tr>`;
            }).join('')}</tbody>
          </table>
        </div>
      </section>
    </div>`;
}
function setProgramExport(targets, sessions, tracks, accepted) {
  const columns = [
    ...paperIdentityColumns(),
    ['발표 형태', 16, (p) => PRESENTATION_TYPES[p.final_presentation] || '추후 결정', [...Object.values(PRESENTATION_TYPES), '추후 결정']],
  ];
  // The admin query supplies only session totals, with no paper-to-session link.
  if (!adminView) columns.push(['배정 세션', 16, (p) => PROGRAM_SESSIONS[p.assigned_session] || '추후 편성',
    [...Object.values(PROGRAM_SESSIONS), '추후 편성']]);
  const sheets = [
    { title: '발표 유형별 목표', rows: targets, columns: [
      ['발표 형태', 18, (r) => r.label, [PRESENTATION_TYPES.oral, PRESENTATION_TYPES.poster]],
      ['최소 목표(편)', 20, (r) => r.target, 'number'],
      ['채택(편)', 15, (r) => r.count, 'number'],
    ] },
    { title: '세션별 편성', rows: sessions, columns: [
      ['세션', 18, (r) => r.label, Object.values(PROGRAM_SESSIONS)],
      ['편성(편)', 15, (r) => r.count, 'number'],
    ] },
    { title: '분야별 접수·채택', rows: tracks, columns: [
      ['분야', 38, (r) => r.label, TRACK_OPTIONS],
      ['접수(편)', 15, (r) => r.received, 'number'],
      ['채택(편)', 15, (r) => r.selected, 'number'],
    ] },
    { title: '채택 원고', rows: accepted, columns },
  ];
  setWorkbookExport($('#chair-program-export'), '발표 편성', edition.year, sheets,
    `채택 ${accepted.length.toLocaleString('ko-KR')}편`, papers.length > 0);
}

function matches(p,status) {
  const pending=['submitted','under_review'].includes(p.status);
  if(status==='all')return true;
  if(adminView && pending) {
    // These totals are the only review detail exposed by the staff list.
    if(status==='unassigned')return p.reviewers_assigned<REQUIRED_REVIEWERS;
    if(status==='reviewing')return p.reviewers_assigned>=REQUIRED_REVIEWERS && p.reviews_submitted<REQUIRED_REVIEWERS;
    if(status==='ready')return p.reviews_submitted>=REQUIRED_REVIEWERS;
  }
  if(status==='unassigned')return pending && activeReviews(p).length<REQUIRED_REVIEWERS;
  if(status==='reviewing')return pending && panelReady(p) && !complete(p);
  if(status==='ready')return pending && complete(p);
  if(status==='final_pending')return p.status==='accepted' && latestFinal(p) && !finalConfirmed(p);
  return p.status===status;
}
const sortedAuthors = (p) => [...p.paper_authors].sort((a, b) => a.sort_order - b.sort_order);
const FINAL_STATES = { missing: '최종본 미제출', waiting: '최종본 확인 대기', confirmed: '최종본 확인 완료' };
const finalStatus = (p) => p.status !== 'accepted' ? '' : !latestFinal(p) ? FINAL_STATES.missing
  : finalConfirmed(p) ? FINAL_STATES.confirmed : FINAL_STATES.waiting;

function clearPaperExports() {
  paperRequest++;
  papersReady = false;
  for (const button of [$('#chair-dashboard-export'), $('#chair-list-export'), $('#chair-program-export')]) {
    clearRosterExport(button);
  }
}

function paperIdentityColumns() {
  return [
    ['접수번호', 15, (p) => adminView ? p.paper_no : p.id.slice(0, 8).toUpperCase()],
    ['원고 제목', 56, (p) => p.title],
    ['모집 분야', 30, (p) => TRACKS[p.track] || p.track, TRACK_OPTIONS],
    [adminView ? '제출자' : '대표저자', 16, (p) => adminView ? p.submitter_name : sortedAuthors(p)[0]?.full_name || p.contact_name],
    ['소속기관', 26, (p) => adminView ? p.submitter_affiliation : sortedAuthors(p)[0]?.affiliation],
  ];
}

function paperColumns() {
  const columns = [
    ...paperIdentityColumns(),
    ['제출일(KST)', 22, (p) => exportTime(p.submitted_at), 'time'],
    ['원고 상태', 16, (p) => STATUS[p.status] || p.status, Object.values(STATUS)],
    ['심사 배정(명)', 17, (p) => adminView ? p.reviewers_assigned : activeReviews(p).length, 'number'],
    ['심사 제출(명)', 17, (p) => adminView ? p.reviews_submitted : activeReviews(p).filter((r) => r.review_state === 'submitted').length, 'number'],
  ];
  if (!adminView) columns.push(
    ['최종본', 22, finalStatus, Object.values(FINAL_STATES)],
    ['저자', 36, (p) => sortedAuthors(p).map((a) => a.full_name).join(', ')],
  );
  return columns;
}

function renderList() {
  const filter=$('#chair-status-filter').value, track=$('#chair-track-filter').value, search=$('#chair-search').value.trim().toLocaleLowerCase();
  const scoped=papers.filter(p=>track==='all'||p.track===track);
  const filters=adminView?FILTERS.filter(([key])=>key!=='final_pending'):FILTERS;
  if(!$('#chair-stats').children.length)$('#chair-stats').innerHTML=filters.map(([key,label])=>`<button class="chair-stat" type="button" data-filter="${key}" aria-pressed="false"><span>${label}</span><strong>0</strong><small>원고 보기 <span aria-hidden="true">↗</span></small></button>`).join('');
  for(const [key] of filters){const button=$(`[data-filter="${key}"]`);button.setAttribute('aria-pressed',String(filter===key));button.querySelector('strong').textContent=scoped.filter(p=>matches(p,key)).length;}
  const unassigned=scoped.filter(p=>matches(p,'unassigned')).length, ready=scoped.filter(p=>matches(p,'ready')).length, reviewing=scoped.filter(p=>matches(p,'reviewing')).length, finals=scoped.filter(p=>matches(p,'final_pending')).length;
  priorityFilter=canAssign&&unassigned?'unassigned':ready?'ready':isChief&&finals?'final_pending':reviewing?'reviewing':unassigned?'unassigned':'all';
  $('#chair-priority-text').textContent=priorityFilter==='unassigned'?(canAssign?`${unassigned}편에 심사위원 배정이 필요합니다. 현재 제출본마다 2명을 구성해 주세요.`:`${unassigned}편이 심사위원 배정을 기다리고 있습니다. 공동위원장 또는 학술위원장이 배정하면 심사가 시작됩니다.`):priorityFilter==='ready'?`${ready}편의 2인 심사가 완료되었습니다. 학술위원장 또는 분야 담당 학술위원이 판정합니다.`:priorityFilter==='final_pending'?`${finals}편의 최신 최종 PDF가 확인을 기다리고 있습니다.`:priorityFilter==='reviewing'?`${reviewing}편의 심사가 진행 중입니다. 현재 제출본의 의견 제출 현황을 확인하세요.`:scoped.length?'공개된 판정과 원고 진행 상태를 확인하세요.':'접수된 원고가 아직 없습니다. 제출이 완료되면 이곳에서 업무를 시작할 수 있습니다.';
  $('#chair-priority-action').textContent=(FILTERS.find(([key])=>key===priorityFilter)?.[1]||'전체 원고')+' 보기 →';
  const list=scoped.filter(p=>matches(p,filter) && (!search || (adminView?[p.paper_no,p.title,p.submitter_name,p.submitter_affiliation,p.authors]:[p.id,p.title,...p.paper_authors.flatMap(a=>[a.full_name,a.affiliation])]).join(' ').toLocaleLowerCase().includes(search)));
  if (papersReady) {
    const columns = paperColumns();
    setRosterExport($('#chair-dashboard-export'), '심사 현황', edition.year, columns, scoped);
    setRosterExport($('#chair-list-export'), '접수 원고', edition.year, columns, list);
  }
  clearTimeout(countTimer);countTimer=setTimeout(()=>{$('#chair-count').textContent=`${list.length}편 표시 · 전체 접수 ${papers.length}편 · 작성 중인 초안 제외`;},180);
  $('#chair-empty').hidden=list.length>0;$('#chair-table').hidden=list.length===0;
  $('#chair-empty').textContent=papers.length?'검색 조건에 맞는 원고가 없습니다. 검색어 또는 필터를 변경해 주세요.':'접수된 원고가 없습니다. 저자가 제출을 완료하면 여기에 표시됩니다.';
  // papers are sorted newest submission first, so the latest one carries the highest number;
  // numbering the full list keeps each number the same while searching or filtering.
  const serial=new Map(papers.map((p,index)=>[p,papers.length-index]));
  $('#chair-rows').innerHTML=list.map(p=>{
    if(adminView)return `<tr>
      <td class="col-no" data-label="연번">${serial.get(p)}</td>
      <td data-label="분야 / 논문제목"><small>${esc(p.paper_no)} · ${esc(TRACKS[p.track]||p.track)}</small><strong>${esc(p.title)}</strong></td>
      <td data-label="제출자 / 제출시각">${esc(p.submitter_name||'—')}<small>${esc(p.submitter_affiliation||'')}</small><small>${esc(date(p.submitted_at))}</small></td>
      <td data-label="심사 진행상황">배정 ${p.reviewers_assigned}명<small>의견 제출 ${p.reviews_submitted}/${p.reviewers_assigned}명</small></td>
      <td data-label="제출현황">${badge(p.status)}</td></tr>`;
    const authors=sortedAuthors(p), reviews=activeReviews(p), done=reviews.filter(r=>r.review_state==='submitted').length;
    const final=finalStatus(p);
    return `<tr><td class="col-no" data-label="연번">${serial.get(p)}</td><td data-label="분야 / 논문제목"><small>${esc(p.id.slice(0,8).toUpperCase())} · ${esc(TRACKS[p.track]||p.track)}</small><strong>${esc(p.title)}</strong></td><td data-label="대표저자 / 제출시각">${esc(authors[0]?.full_name||p.contact_name)}<small>${esc(authors[0]?.affiliation||'')}</small><small>${esc(date(p.submitted_at))}</small></td><td data-label="심사위원 / 진행상황">${reviews.length?reviews.map(r=>esc(memberName(r.reviewer_id))).join('<br>'):'미배정'}<progress class="review-progress" value="${done}" max="${REQUIRED_REVIEWERS}" aria-label="${esc(p.title)} 심사 제출 ${done}/${REQUIRED_REVIEWERS}명"></progress><small>배정 ${reviews.length}/${REQUIRED_REVIEWERS}명 · 심사 제출 ${done}/${REQUIRED_REVIEWERS}명</small><small>${['submitted','under_review'].includes(p.status)?complete(p)?'판정 가능':!panelReady(p)?'추가 배정 필요':'':'판정 공개 완료'}</small></td><td data-label="제출현황">${badge(p.status)}<small>${final}</small></td><td><button class="chair-open" type="button" data-open="${p.id}" aria-label="${esc(p.title)} 관리">관리 →</button></td></tr>`;
  }).join('');
}
function reviewerOptions() {
  const p=selected();if(!p)return;
  const q=$('#chair-reviewer-search').value.trim().toLocaleLowerCase();
  const authorEmails=new Set([...p.paper_authors.map(a=>a.email?.trim().toLowerCase()),p.contact_email?.trim().toLowerCase()].filter(Boolean));
  const assigned=new Set(currentReviews(p).map(r=>r.reviewer_id));
  const declaredConflict=new Set((p.reviews||[]).filter(r=>r.review_state==='declined').map(r=>r.reviewer_id));
  const prior=$('#chair-reviewer').value;
  const fieldCommittee=committee.filter(c=>c.committee_role==='reviewer' && c.track===p.track && c.active && c.user_id);
  const eligible=fieldCommittee.filter(c=>c.user_id!==p.owner_id && !authorEmails.has(c.email)
    && !assigned.has(c.user_id) && !declaredConflict.has(c.user_id));
  const available=eligible.filter(c=>!q || `${c.display_name} ${c.email} ${c.affiliation||''} ${specialties(c)}`.toLocaleLowerCase().includes(q));
  const chooser=$('#chair-reviewer');
  chooser.innerHTML='<option value="">심사위원을 선택하세요</option>'+available.map(c=>{
    const count=papers.filter(paper=>['submitted','under_review'].includes(paper.status)).flatMap(activeReviews)
      .filter(r=>r.reviewer_id===c.user_id && r.review_state!=='submitted').length;
    return `<option value="${c.user_id}">${esc(c.display_name)}${specialties(c)?` · ${esc(specialties(c))}`:''} · ${esc(c.affiliation||'소속 미입력')} · 진행 ${count}편</option>`;
  }).join('');
  if(available.some(c=>c.user_id===prior))chooser.value=prior;
  const help=$('#chair-reviewer-info');
  help.dataset.empty=available.length?'후보를 선택해 가입 이메일과 전문 분야를 확인하세요.':
    eligible.length?'검색 조건에 맞는 심사위원이 없습니다.':
    fieldCommittee.length?'배정 가능한 후보가 없습니다. 이 분야의 풀에 심사위원을 추가해 주세요.':
    '이 분야에 활성 상태의 인증 계정이 없습니다. 분야별 심사위원 풀을 먼저 구성해 주세요.';
  $('#chair-roster-link').hidden=eligible.length>0;
  chooser.disabled=!available.length;
  $('#chair-assignment-submit').disabled=busy||!available.length;
  reviewerInfo();
}
function reviewerInfo() {
  const info=$('#chair-reviewer-info');
  const id=$('#chair-reviewer').value;
  const entry=committee.find(c=>c.user_id===id && c.track===selected()?.track && c.committee_role==='reviewer' && c.active);
  const expertise=specialties(entry) || (entry?.expertise_tracks||[]).map(t=>TRACKS[t]||t).join(', ');
  info.textContent=entry?`${entry.email} · 전문 분야 ${expertise||'미입력'}`:info.dataset.empty;
}
function renderReviews(p) {
  const ordered=[...p.reviews].sort((a,b)=>new Date(b.assigned_at)-new Date(a.assigned_at));
  $('#chair-review-progress').textContent=`배정 ${activeReviews(p).length}/${REQUIRED_REVIEWERS}명 · 심사 제출 ${activeReviews(p).filter(r=>r.review_state==='submitted').length}/${REQUIRED_REVIEWERS}명`;
  $('#chair-assignment-status').textContent=panelReady(p)?'2명 배정 완료. 변경하려면 기존 심사위원을 선택해 교체해 주세요.':`${REQUIRED_REVIEWERS-activeReviews(p).length}명을 추가 배정해 주세요. 거절·철회된 배정은 정원에서 제외됩니다.`;
  $('#chair-reviews').innerHTML=ordered.map(r=>{
    const current=sameTime(r.manuscript_submitted_at,p.submitted_at), m=membersById.get(r.reviewer_id);
    const state=r.revoked_at?'배정 철회':REVIEW[r.review_state];
    return `<article class="chair-review ${current&&!r.revoked_at?'':'history'}"><header><strong>${esc(memberName(r.reviewer_id))}</strong><span class="chair-badge">${current?'현재 제출본':'이전 제출본'} · ${esc(state)}</span></header><p>${esc(m?.affiliation||'')} · ${esc((m?.expertise_tracks||[]).map(t=>TRACKS[t]||t).join(', ')||'전문 분야 미입력')}</p>${r.review_state==='submitted'?`<strong>${esc(RECOMMENDATION[r.recommendation])}</strong><p class="chair-prose">${esc(r.comments)}</p><small>${esc(date(r.submitted_at))}</small>`:r.review_state==='declined'?`<p>거절 사유: ${esc(r.decline_reason)}</p>`:'<p>제출된 심사 의견이 없습니다.</p>'}${r.revoked_at?`<p>교체 사유: ${esc(r.revocation_reason)}</p>`:''}</article>`;
  }).join('')||'<p class="operations-meta">배정된 심사위원이 없습니다.</p>';
  $('#chair-assignment-form').hidden=!canAssign||!['submitted','under_review'].includes(p.status);
  $('#chair-replace').required=panelReady(p);
  $('#chair-replace').innerHTML=`<option value=""${panelReady(p)?' disabled':''}>${panelReady(p)?'교체할 배정을 선택하세요':'추가 배정'}</option>`+currentReviews(p).filter(r=>!r.revoked_at && (!panelReady(p)||r.review_state!=='declined')).map(r=>`<option value="${r.id}">${esc(memberName(r.reviewer_id))} 배정 교체${r.review_state==='declined'?' (거절)':''}</option>`).join('');
  $('#chair-replace').value='';
  $('#chair-replace-reason').value='';$('#chair-replace-reason').required=false;$('#chair-replace-reason-label').hidden=true;
  $('#chair-reviewer-search').value='';reviewerOptions();
}
function renderDecision(p) {
  $('#chair-decision-form').hidden=!mayDecide(p);
  $('#chair-decision-handoff').hidden=mayDecide(p);
  $('#desk-decision').value=['accepted','rejected','revision'].includes(p.status)?p.status:'';
  $('#desk-presentation').value=p.final_presentation||'';$('#desk-session').value=p.assigned_session||'';
  $('#desk-note').value=p.decision_note||'';$('#desk-exception').value='';
  $('#chair-exception-panel').hidden=!isChief||!panelReady(p)||complete(p);$('#desk-exception').required=isChief&&panelReady(p)&&!complete(p);
  $('#chair-decision-requirement').textContent=!panelReady(p)?'판정하려면 현재 제출본의 심사위원 2명을 먼저 구성해 주세요.':complete(p)?'2명의 심사가 모두 제출되었습니다. 의견을 검토하고 판정해 주세요.':(isChief?'2명의 심사 제출을 기다리고 있습니다. 완료 전 예외 판정은 저자에게 공개할 사유를 입력해야 합니다.':'현재 제출본의 심사 2건이 완료된 뒤 저자에게 판정·수정 요청을 공개할 수 있습니다.');
  $('#chair-decision-submit').disabled=busy||!mayDecide(p)||!panelReady(p)||(!isChief&&!complete(p));
  $('#chair-accepted-fields').hidden=p.status!=='accepted';
  $('#chair-decision-current').textContent=p.decision_published_at?`최근 공개 ${date(p.decision_published_at)} · ${memberName(p.decided_by)}`:'아직 공개한 판정이 없습니다.';
}
function renderFiles(p) {
  $('#chair-files').innerHTML=[...p.paper_files].sort((a,b)=>b.version-a.version).map(f=>`<div class="chair-file"><div><strong>${f.file_stage==='final'?'최종본':'심사용 원고'} v${f.version}</strong><small>${esc(f.original_name)} · ${esc(date(f.created_at))}</small></div><button type="button" class="chair-open" data-file="${f.id}">${f.storage_path.endsWith('.hwpx') ? 'HWPX 내려받기' : 'PDF 열기 ↗'}</button></div>`).join('')||'<p>제출된 원고 파일이 없습니다.</p>';
  const final=latestFinal(p),check=finalCheck(p);
  $('#chair-final-status').textContent=p.status!=='accepted'?'채택 후 최종본을 확인할 수 있습니다.':!final?'아직 최종본이 제출되지 않았습니다.':finalConfirmed(p)?`최종본 v${final.version} 확인 완료 · ${memberName(check.checked_by)} · ${date(check.checked_at)}`:`최종본 v${final.version} 확인 대기${check?' · 이전 버전 확인 기록은 보존됩니다.':''}`;
  if(p.status==='accepted'){const c=Array.isArray(p.paper_publication_consents)?p.paper_publication_consents[0]:p.paper_publication_consents;$('#chair-final-status').textContent+=` · 자료집 공개: ${!c?'미선택(수록 제외)':c.consented?'동의 (공동저자 동의 확인)':'비동의'}${c?' · '+date(c.decided_at):''}`;}
  $('#chair-final-form').hidden=!isChief||p.status!=='accepted'||!final||finalConfirmed(p);$('#chair-final-confirm').checked=false;
}
function eventDetail(event) {
  const a=event.after_data||{}, b=event.before_data||{};
  if(event.action==='decision_published')return `${STATUS[b.status]||b.status} → ${STATUS[a.status]||a.status}\n${a.note||''}${a.exception_reason?'\n예외 사유: '+a.exception_reason:''}${a.session?'\n세션: '+a.session:''}`;
  if(event.action.startsWith('review_'))return `${memberName(a.reviewer_id)} · ${RECOMMENDATION[a.recommendation]||REVIEW[a.review_state]||''}\n${a.revocation_reason||a.decline_reason||a.comments||''}`;
  if(event.action==='file_uploaded')return `${a.stage==='final'?'최종본':'심사용 원고'} v${a.version} · ${a.name}`;
  if(event.action==='final_checked') { const f=selected()?.paper_files.find(f=>f.id===a.file_id);return f?`최종본 v${f.version} 확인`:'최종본 확인'; }
  return `${STATUS[b.status]||b.status||''} → ${STATUS[a.status]||a.status||''}`;
}
function renderEmailStatus(result) {
  const states={queued:'발송 대기',sending:'발송 처리 중',retry:'자동 재시도 대기',sent:'발송 서비스 접수 완료',failed:'발송 실패 · 운영자 확인 필요',cancelled:'후속 발송 취소',uncertain:'처리 결과 불확실 · 자동 재전송 중지'};
  if(result.error){$('#chair-email-status').textContent='이메일 처리 상태를 불러오지 못했습니다. 새로고침해 주세요.';return;}
  const rows=result.data||[];
  const deliveries={delivered:'수신 서버 전달 완료',delayed:'전달 지연 · 자동 재시도 중',bounced:'반송됨 · 수신 주소 확인 필요',complained:'스팸 신고됨 · 이후 발송 중지'};
  const needsAttention=row=>['failed','uncertain','retry'].includes(row.status)||['bounced','complained'].includes(row.delivery_state)||row.last_error==='recipient_suppressed';
  const attention=rows.filter(needsAttention).length;
  const item=row=>`<li><strong>${({reviewer_assignment:'심사 배정 요청',review_reminder:'심사 마감 알림',decision:'판정·수정 요청',review_submitted:'심사의견 제출 알림',paper_submitted:'신규 논문 투고 알림',paper_resubmitted:'수정본 재제출 알림',author_submission_receipt:'저자 신규 투고 접수 확인',author_resubmission_receipt:'저자 수정본 접수 확인'})[row.kind]||'이메일 알림'} · ${esc(row.last_error==='recipient_suppressed'?'수신 거부 주소로 발송 취소':row.status==='sent'&&deliveries[row.delivery_state]?deliveries[row.delivery_state]:states[row.status]||row.status)}</strong><br>${esc(row.recipient_email||'인증된 수신 주소 없음')} · ${esc(date(row.sent_at||row.created_at))}<br><small>시도 ${row.attempts}회${!row.enabled&&['queued','retry'].includes(row.status)?' · 자동 발송 설정 대기':''}${row.last_error?' · 처리 코드 '+esc(row.last_error):''}</small></li>`;
  $('#chair-email-status').innerHTML=rows.length?`<p class="operations-meta">최근 기록 ${Math.min(3,rows.length)}건 · 조회된 전체 ${rows.length}건${attention ? ` · 확인 필요 ${attention}건` : ''}</p><ul class="chair-author-list chair-mail-list">${rows.slice(0,3).map(item).join('')}</ul>${rows.length>3?`<details class="chair-mail-history"${attention ? ' open' : ''}><summary>이전 알림 ${rows.length-3}건 펼치기</summary><ul class="chair-author-list chair-mail-list">${rows.slice(3).map(item).join('')}</ul></details>`:''}`:'아직 이메일 알림 내역이 없습니다.';
}
async function openPaper(id,focus=true) {
  selectedId=id;selectedPaper=null;pendingDecision=null;
  const request=++detailRequest;
  $('#chair-detail').hidden=true;
  notice('원고와 최신 심사 의견을 불러오고 있습니다.');
  let p, events;
  try {
    const [paperResult, history, mailResult]=await Promise.all([
      client.from('papers').select('*,paper_authors(*),reviews(*),paper_files(*),paper_final_checks(*),paper_publication_consents(consented,coauthors_confirmed,decided_at)').eq('id',id).eq('edition_year',edition.year).neq('status','draft').not('submitted_at','is',null).single(),
      allRows(()=>client.from('paper_events').select('*').eq('paper_id',id).order('created_at',{ascending:false}).order('id')),
      client.rpc('review_email_status',{p_id:id}),
    ]);
    p=data(paperResult);events=history;
    if(!editorialPaper(p))throw Error('담당 분야의 이해관계가 없는 원고만 편집 화면에서 처리할 수 있습니다. 개인 심사 배정은 내 투고·심사에서 확인해 주세요.');
    renderEmailStatus(mailResult);
  } catch(error) {
    if(request!==detailRequest)return;
    closePaper('chair-list-tab');
    throw error;
  }
  if(request!==detailRequest)return;
  selectedPaper=p;
  $('#paper-delete-open').hidden=!canRemove;
  papers=papers.map(paper=>paper.id===id?p:paper);
  renderList();
  renderProgramStats();
  $('#chair-overview').hidden=true;$('#chair-detail').hidden=false;
  $('#chair-paper-number').textContent=`${p.id.slice(0,8).toUpperCase()} / ${TRACKS[p.track]||p.track}`;
  $('#chair-paper-title').textContent=p.title;$('#chair-paper-badges').innerHTML=badge(p.status)+`<span class="chair-badge">제출 ${esc(date(p.submitted_at))}</span>`;
  $('#chair-next-step').textContent=p.status==='withdrawn'?`저자가 투고를 철회했습니다 · ${date(p.withdrawn_at)}${p.withdrawal_reason?' · 사유: '+p.withdrawal_reason:''}. 심사가 중단되었으며 위원장만 상태를 바꿀 수 있습니다.`:p.status==='revision'?'다음 단계 · 저자의 수정본 재제출 대기. 재제출 후 새 심사 배정으로 이어집니다.':p.status==='accepted'?'다음 단계 · 채택 원고의 최종본 제출·발표 편성을 확인하세요.':p.status==='rejected'?'판정 공개 완료 · 저자에게 판정과 심사의견이 공개되었습니다.':complete(p)?(mayDecide(p)?'다음 단계 · 2인의 심사의견을 검토하고 판정·수정 요청을 공개하세요.':'다음 단계 · 학술위원회 판정 대기. 2인의 의견 제출이 완료되었습니다.'):!panelReady(p)?(canAssign?'다음 단계 · 현재 제출본에 심사위원 2명을 배정하세요.':'다음 단계 · 분야별 심사위원 배정과 2인의 심사 완료를 기다리고 있습니다.'):'다음 단계 · 2인의 심사 제출 대기. 최신 의견을 불러와 진행 상태를 확인하세요.';
  $('#chair-paper-abstract').textContent=p.abstract;
  $('#chair-paper-authors').innerHTML='<ol class="chair-author-list">'+[...p.paper_authors].sort((a,b)=>a.sort_order-b.sort_order).map(a=>`<li><strong>${esc(a.full_name)}</strong> · ${esc(a.affiliation)}<br><span>${esc(a.email)}${a.note?' · '+esc(a.note):''}</span></li>`).join('')+'</ol>';
  $('#chair-contact').textContent=`연락 담당자: ${p.contact_name} · ${p.contact_email}`;
  renderReviews(p);renderDecision(p);renderFiles(p);
  if(focus){
    showPaperTab('chair-manuscript-tab');
    $('#chair-paper-title').focus({preventScroll:true});
    $('#chair-detail').scrollIntoView({block:'start',behavior:'instant'});
  }
  $('#chair-events').innerHTML=events.map(e=>`<li><strong>${esc(ACTION[e.action]||e.action)}</strong><time datetime="${esc(e.created_at)}">${esc(date(e.created_at))} · ${esc(e.actor_label)}</time><p>${esc(eventDetail(e))}</p></li>`).join('')||'<li>아직 기록된 처리 이력이 없습니다.</li>';
  notice('최신 원고와 심사 의견을 불러왔습니다.');
}
async function run(action) {
  if(busy)return;busy=true;document.querySelectorAll('[data-chair-write],#chair-refresh,#chair-detail-refresh').forEach(b=>b.disabled=true);
  try {await action();}catch(error){if ($('#chair-publish-dialog').open) $('#chair-publish-dialog').close();notice(friendly(error),true);$('#chair-message').scrollIntoView({block:'center',behavior:'smooth'});}
  finally {busy=false;document.querySelectorAll('[data-chair-write],#chair-refresh,#chair-detail-refresh').forEach(b=>b.disabled=false);$('#chair-assignment-submit').disabled=$('#chair-reviewer').disabled;$('#chair-decision-submit').disabled=!mayDecide(selected())||!panelReady(selected())||(!isChief&&!complete(selected()));}
}
async function reloadDetail() {await load();if(selectedId)await openPaper(selectedId,false);}

function connectTabs(list, onChange) {
  const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));
  function show(id) {
    if (!tabs.some(tab => tab.id === id && !tab.hidden)) return;
    tabs.forEach((tab, index) => {
      const active = tab.id === id;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      panels[index].hidden = !active;
    });
    onChange?.(id);
  }
  list.addEventListener('click', event => {
    const tab = event.target.closest('[role="tab"]');
    if (tab) show(tab.id);
  });
  list.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const available = tabs.filter(tab => !tab.hidden);
    const current = available.indexOf(event.target);
    if (current < 0) return;
    event.preventDefault();
    let next;
    if (event.key === 'Home') next = available[0];
    else if (event.key === 'End') next = available.at(-1);
    else {
      const step = event.key === 'ArrowRight' ? 1 : -1;
      next = available[(current + step + available.length) % available.length];
    }
    show(next.id);
    next.focus();
  });
  return show;
}

const overviewHashes = new Map([
  ['chair-dashboard-tab', '#overview'],
  ['chair-list-tab', '#submissions'],
  ['chair-committee-tab', '#reviewers'],
  ['chair-program-tab', '#presentations'],
]);
const showOverviewTab = connectTabs($('#chair-overview-tabs'), (id) => {
  if(adminView && id==='chair-committee-tab')void loadAdminPool();
  const hash = overviewHashes.get(id);
  if (location.hash !== hash) history.replaceState(history.state, '', hash);
});

function openOverviewFromHash() {
  const tab = [...overviewHashes].find(([, hash]) => hash === location.hash)?.[0];
  if (!tab || document.getElementById(tab).hidden) return;
  closePaper(tab);
}
const showPaperTab = connectTabs($('#chair-paper-tabs'));

function closePaper(tab) {
  const previous = selectedId;
  selectedId = null;
  selectedPaper = null;
  detailRequest++;
  $('#paper-delete-open').hidden = true;
  $('#chair-detail').hidden = true;
  $('#chair-overview').hidden = false;
  showOverviewTab(tab);
  return previous;
}

const deleteDialog=$('#paper-delete-dialog');
const deletePassword=$('#paper-delete-password');
let deletionTarget=null;
$('#paper-delete-open').addEventListener('click',()=>{
  const p=selected();
  if(!canRemove||busy||!p)return;
  deletionTarget=p;
  $('#paper-delete-target').textContent=`접수번호 ${p.id.slice(0,8).toUpperCase()} · ${STATUS[p.status]} · ${p.contact_name}`;
  $('#paper-delete-name').textContent=p.title;
  $('#paper-delete-summary').textContent=`첨부 파일 ${p.paper_files.length}개 · 심사 기록 ${p.reviews.length}건`;
  $('#paper-delete-error').textContent='';
  deletePassword.value='';
  deleteDialog.showModal();
});
$('#paper-delete-cancel').addEventListener('click',()=>deleteDialog.close());
deleteDialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
deleteDialog.addEventListener('close',()=>{deletePassword.value='';deletionTarget=null;});

async function pendingFiles(request=null) {
  return data(await client.rpc('pending_paper_files',{p_request:request}));
}
async function checkCleanup() {
  try {$('#paper-cleanup').hidden=!(await pendingFiles()).length;}
  catch {$('#paper-cleanup').hidden=false;}
}
// Storage is outside the SQL transaction. Only confirmed, still-unlinked files
// can pass its DELETE policy, including on a retry after a network failure.
async function cleanupFiles(request) {
  try {
    const files=await pendingFiles(request);
    for(let i=0;i<files.length;i+=100) {
      data(await client.storage.from('paper-pdfs').remove(files.slice(i,i+100)));
    }
    if((await pendingFiles(request)).length)throw Error('Cleanup pending');
    await checkCleanup();
    return true;
  } catch {
    $('#paper-cleanup').hidden=false;
    return false;
  }
}
$('#paper-cleanup-retry').addEventListener('click',()=>run(async()=>{
  if(!canRemove)return;
  const done=await cleanupFiles(null);
  notice(done?'삭제한 논문의 첨부 파일을 모두 정리했습니다.':'첨부 파일 정리가 끝나지 않았습니다. 다시 시도해 주세요.',!done);
}));

function deletionError(error) {
  switch(error.message) {
    case 'Paper selection changed':return '논문이나 관련 기록이 변경되었습니다. 창을 닫고 최신 내용을 다시 불러오세요.';
    case 'Remove the paper from its session':return '발표 편성을 먼저 해제한 후 삭제해 주세요.';
    case 'Paper email in progress':return '관련 메일 발송이 끝난 뒤 다시 시도해 주세요.';
    case 'Paper file path mismatch':return '첨부 파일 경로가 일치하지 않아 삭제를 중단했습니다.';
    case 'Session expired':
    case 'Super admin required':return '슈퍼관리자 권한과 로그인 상태를 다시 확인해 주세요.';
    case 'Fresh password required':return '비밀번호 확인 시간이 만료되었습니다. 다시 시도해 주세요.';
    default:return '삭제 결과를 확인하지 못했습니다. 목록을 새로고침한 뒤 확인해 주세요.';
  }
}

async function confirmDeletion(p,password) {
  const request=data(await client.rpc('begin_paper_deletion',{
    p_id:p.id,p_updated_at:p.updated_at,p_reviews:p.reviews.length,p_files:p.paper_files.length
  }));
  // Isolate the one-use password session from the original portal login and other tabs.
  const {url,publishableKey}=await conferenceConfig();
  const proof=createClient(url,publishableKey,{auth:{
    storageKey:'paper-delete-'+crypto.randomUUID(),persistSession:false,autoRefreshToken:false,detectSessionInUrl:false
  }});
  try {
    const verified=await proof.auth.signInWithPassword({email:user.email,password});
    if(verified.error||verified.data.user?.id!==user.id) {
      $('#paper-delete-error').textContent=verified.error?.status===429
        ?'인증 시도가 많습니다. 잠시 후 다시 시도해 주세요.':'본인 비밀번호를 확인해 주세요.';
      return null;
    }
    if(selected()!==p||!deleteDialog.open)throw Error('Paper selection changed');
    data(await proof.rpc('delete_paper',{p_request:request}));
    return request;
  } finally {
    await proof.auth.signOut({scope:'local'}).catch(()=>{});
  }
}
$('#paper-delete-form').addEventListener('submit',event=>{
  event.preventDefault();
  const p=deletionTarget;
  if(!canRemove||busy||!deleteDialog.open||!p||p!==selected())return;
  run(async()=>{
    const password=deletePassword.value;
    deletePassword.value='';
    deletePassword.disabled=true;
    $('#paper-delete-error').textContent='';
    let request;
    try {request=await confirmDeletion(p,password);}
    catch(error){$('#paper-delete-error').textContent=deletionError(error);}
    finally {deletePassword.disabled=false;}
    if(!request){deletePassword.focus();return;}
    deleteDialog.close();
    closePaper('chair-list-tab');
    papers=papers.filter(row=>row.id!==p.id);
    renderList();
    renderProgramStats();
    $('#chair-search').focus({preventScroll:true});
    notice('논문을 삭제했습니다. 첨부 파일을 정리하고 있습니다.');
    $('#chair-message').scrollIntoView({block:'center'});
    const done=await cleanupFiles(request);
    notice(`접수번호 ${p.id.slice(0,8).toUpperCase()} 논문을 삭제했습니다. `+
      (done?'저자가 새 논문을 등록할 수 있습니다.':'첨부 파일 정리를 다시 시도해 주세요.'),!done);
  });
});

function showFilteredPapers(filter) {
  $('#chair-search').value = '';
  $('#chair-status-filter').value = filter;
  renderList();
  showOverviewTab('chair-list-tab');
  $('#chair-search').focus();
}

$('#chair-login').addEventListener('click',()=>{try { sessionStorage.setItem('co_rnbd_return_to','chair'); } catch { /* Fixed login query is the fallback. */ }});
$('#chair-search').addEventListener('input',renderList);
$('#chair-status-filter').addEventListener('change',renderList);
$('#chair-track-filter').addEventListener('change',renderList);
$('#chair-reviewer-search').addEventListener('input',reviewerOptions);
$('#chair-reviewer').addEventListener('change',reviewerInfo);
$('#chair-roster-link').addEventListener('click',()=>{
  closePaper('chair-committee-tab');
  $('#chair-committee-tab').focus();
});
$('#chair-replace').addEventListener('change',()=>{const replacing=Boolean($('#chair-replace').value);$('#chair-replace-reason-label').hidden=!replacing;$('#chair-replace-reason').required=replacing;});
$('#chair-back').addEventListener('click',()=>{
  const previous = closePaper('chair-list-tab');
  ($(`[data-open="${previous}"]`) || $('#chair-search')).focus();
});
$('#chair-reset-filters').addEventListener('click',()=>{$('#chair-search').value='';$('#chair-status-filter').value='all';$('#chair-track-filter').value='all';renderList();$('#chair-search').focus();});
$('#chair-priority-action').addEventListener('click',()=>showFilteredPapers(priorityFilter));
document.querySelectorAll('#chair-refresh,#chair-detail-refresh').forEach(button=>button.addEventListener('click',()=>run(async()=>{await reloadDetail();notice(adminView?'최신 접수·심사 현황을 불러왔습니다.':'최신 원고와 심사 의견을 불러왔습니다.');})));
$('#chair-stats').addEventListener('click',event=>{const el=event.target.closest('[data-filter]');if(el)showFilteredPapers(el.dataset.filter);});
$('#chair-rows').addEventListener('click',event=>{const el=event.target.closest('[data-open]');if(el)run(()=>openPaper(el.dataset.open));});
$('#chair-files').addEventListener('click', (event) => {
  const button = event.target.closest('[data-file]');
  if (!button) return;
  run(async () => {
    const file = selected()?.paper_files.find((item) => item.id === button.dataset.file);
    if (!file) throw Error('파일을 찾을 수 없습니다.');
    const isHwpx = file.storage_path.endsWith('.hwpx');
    const options = isHwpx ? { download: file.original_name } : undefined;
    const link = data(await client.storage.from('paper-pdfs').createSignedUrl(file.storage_path, 60, options));
    if (isHwpx) {
      const download = document.createElement('a');
      download.href = link.signedUrl;
      download.click();
    } else {
      window.open(link.signedUrl, '_blank', 'noopener,noreferrer');
    }
  });
});
$('#chair-assignment-form').addEventListener('submit',event=>{event.preventDefault();run(async()=>{data(await client.rpc('chair_assign_reviewer',{p_paper_id:selectedId,p_reviewer_id:$('#chair-reviewer').value,p_replace_review_id:$('#chair-replace').value||null,p_reason:$('#chair-replace-reason').value.trim()}));await reloadDetail();notice('심사위원 배정과 원고 상태를 저장했습니다. 이메일 알림 처리 상태를 확인해 주세요.');});});
$('#desk-decision').addEventListener('change',()=>{$('#chair-accepted-fields').hidden=$('#desk-decision').value!=='accepted';});
$('#desk-session').addEventListener('change',()=>{const value=$('#desk-session').value;if(value)$('#desk-presentation').value=value.startsWith('oral')?'oral':'poster';});
$('#desk-presentation').addEventListener('change',()=>{const value=$('#desk-presentation').value,s=$('#desk-session').value;if((s.startsWith('oral')&&value!=='oral')||(s==='poster_1'&&value!=='poster'))$('#desk-session').value='';});
$('#chair-decision-form').addEventListener('submit',event=>{
  event.preventDefault();if(busy)return;const p=selected(),accepted=$('#desk-decision').value==='accepted';
  if(!mayDecide(p)||(!isChief&&!complete(p))){notice('담당 학술위원은 심사 2건이 모두 완료된 뒤 판정할 수 있습니다.',true);return;}
  if(!panelReady(p)){notice('현재 제출본에 심사위원 2명을 배정해야 판정할 수 있습니다.',true);return;}
  pendingDecision={p_paper_id:p.id,p_status:$('#desk-decision').value,p_note:$('#desk-note').value.trim(),p_presentation:accepted?$('#desk-presentation').value||null:null,p_session:accepted?$('#desk-session').value||null:null,p_exception_reason:!isChief||complete(p)?'':$('#desk-exception').value.trim(),p_expected_updated_at:p.updated_at,p_expected_reviews:currentReviews(p).slice().sort((a,b)=>a.id.localeCompare(b.id))};
  $('#chair-publish-paper').textContent=p.title;$('#chair-publish-status').textContent=STATUS[pendingDecision.p_status];$('#chair-publish-note').textContent=pendingDecision.p_note;$('#chair-publish-exception').textContent=pendingDecision.p_exception_reason?'예외 사유: '+pendingDecision.p_exception_reason:'';$('#chair-publish-dialog').showModal();
});
$('#chair-publish-cancel').addEventListener('click',()=>{$('#chair-publish-dialog').close();pendingDecision=null;});
$('#chair-publish-confirm').addEventListener('click',()=>run(async()=>{if(!pendingDecision)return;data(await client.rpc('chair_publish_decision',pendingDecision));pendingDecision=null;$('#chair-publish-dialog').close();await reloadDetail();notice('판정을 확정하고 저자 포털에 공개했습니다. 이메일 알림 처리 상태를 확인해 주세요.');}));
$('#chair-final-form').addEventListener('submit',event=>{event.preventDefault();run(async()=>{const p=selected(),file=latestFinal(p);data(await client.from('paper_final_checks').upsert({paper_id:p.id,file_id:file.id,checked_by:user.id},{onConflict:'paper_id'}).select('paper_id').single());await reloadDetail();notice(`최종본 v${file.version} 확인 완료를 기록했습니다.`);});});
const committeeDialog=$('#committee-dialog');
const committeeForm=$('#committee-form');
const committeeStatus=$('#committee-form-status');
$('#committee-add').addEventListener('click',()=>{
  if(busy||!canAssign)return;
  committeeForm.reset();
  committeeStatus.textContent='';
  committeeStatus.classList.remove('error');
  committeeDialog.showModal();
});
$('#committee-cancel').addEventListener('click',()=>committeeDialog.close());
committeeDialog.addEventListener('cancel',event=>{
  if(busy)event.preventDefault();
});
committeeForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy||!canAssign||!committeeDialog.open)return;
  const fields=[...new Set($('#committee-specialties').value.split(/[,，]/).map(value=>value.trim()).filter(Boolean))];
  if(fields.length>8 || fields.some(field=>[...field].length>40)){
    committeeStatus.classList.add('error');
    committeeStatus.textContent='전문 분야는 각 40자 이내로 최대 8개까지 입력해 주세요.';
    $('#committee-specialties').focus();
    return;
  }
  committeeStatus.classList.remove('error');
  committeeStatus.textContent='저장 중입니다.';
  let saved=false;
  await run(async()=>{
    try {
      data(await client.from('review_committee').upsert({
        edition_year:edition.year,
        track:$('#committee-track').value,
        ...(fields.length ? {specialties:fields} : {}),
        committee_role:$('#committee-role').value,
        display_name:$('#committee-name').value.trim(),
        email:$('#committee-email').value.trim().toLowerCase(),
        active:true,
      },{onConflict:'edition_year,track,email,committee_role'}));
    } catch(error) {
      committeeStatus.classList.add('error');
      committeeStatus.textContent=friendly(error);
      return;
    }
    saved=true;
    try {
      await load();
      notice('분야별 위원 구성을 저장했습니다.');
    } catch {
      notice('위원 구성을 저장했습니다. 새로고침으로 명부를 다시 불러와 주세요.',true);
    }
  });
  if(saved)committeeDialog.close();
});
$('#committee-list').addEventListener('click',event=>{
  const manage=event.target.closest('[data-committee-manage]');
  if(!manage||busy||!canAssign)return;
  renderCommitteeFields(manage.dataset.committeeManage);
  $('#committee-fields-status').textContent='';
  fieldsDialog.showModal();
});
fieldsDialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
fieldsDialog.addEventListener('close',()=>{
  // Saving a membership replaces the table, including the original opener.
  ($(`[data-committee-manage="${CSS.escape(fieldsDialog.dataset.email)}"]`) || $('#committee-add')).focus({preventScroll:true});
});
const removalDialog=$('#committee-removal');
let removal=null;
function confirmRemoval(id) {
  if(!canRemove||busy||!fieldsDialog.open)return;
  const email=fieldsDialog.dataset.email;
  const rows=committee.filter(c=>committeeEmail(c)===email && c.committee_role==='reviewer' && (!id||c.id===id));
  if(!rows.length)return;
  removal={p_year:edition.year,p_email:email,p_ids:rows.map(row=>row.id)};
  $('#removal-target').textContent=`${rows[0].display_name} · ${email} · ${edition.year}년 ${rows.length}개 분야`;
  $('#removal-tracks').innerHTML=rows.map(row=>`<li>${esc(committeeTrack(row))}</li>`).join('');
  $('#removal-error').textContent='';
  removalDialog.showModal();
}
$('#committee-remove-all').addEventListener('click',()=>confirmRemoval());
$('#committee-fields-list').addEventListener('click',event=>{
  const button=event.target.closest('[data-remove-field]');
  if(button)confirmRemoval(button.dataset.removeField);
});
removalDialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
removalDialog.addEventListener('close',()=>{removal=null;});
$('#removal-cancel').addEventListener('click',()=>removalDialog.close());
$('#removal-confirm').addEventListener('click',async()=>{
  if(!canRemove||busy||!removalDialog.open||!removal)return;
  await run(async()=>{
    let count;
    try {
      count=data(await client.rpc('remove_pool_reviewers',removal));
    } catch(error) {
      $('#removal-error').textContent=friendly(error);
      return;
    }
    removalDialog.close();
    fieldsDialog.close();
    try {
      await load();
      notice(`심사위원 풀에서 ${count}개 분야 등록을 삭제했습니다. 기존 배정과 심사 기록은 유지됩니다.`);
    } catch {
      notice('삭제를 완료했습니다. 새로고침하여 최신 명단을 확인해 주세요.',true);
    }
  });
  if(!fieldsDialog.open)$('#chair-committee-tab').focus({preventScroll:true});
});
async function toggleMembership(event) {
  const button=event.target.closest('[data-committee-toggle]');
  if(!button||busy)return;
  const entry=committee.find(item=>item.id===button.dataset.committeeToggle);
  if(!entry||!canToggle(entry))return;
  const status=$('#committee-fields-status');
  await run(async()=>{
    try {
      data(await client.from('review_committee').update({active:!entry.active}).eq('id',entry.id).select('id').single());
      await load();
      const message=`${committeeTrack(entry)} ${committeeRole(entry)} 역할을 ${entry.active?'비활성화':'활성화'}했습니다.`;
      if(fieldsDialog.open)status.textContent=message;
      notice(message);
    } catch(error) {
      if(!fieldsDialog.open)throw error;
      status.textContent=friendly(error);
    }
  });
  $(`[data-committee-toggle="${entry.id}"]`)?.focus({preventScroll:true});
}
$('#committee-list').addEventListener('click',toggleMembership);
$('#committee-fields-list').addEventListener('click',toggleMembership);
async function start() {
  try {
    client=await conferenceClient();
    const session=await portalSession(client);
    user=session.user;
    if(!user){$('#chair-access').hidden=false;notice('위원장 계정으로 로그인해 주세요.');return;}
    const {access}=session;
    const {role}=access;
    deskRole=access.desk_role;
    adminView=role==='admin'&&!deskRole;
    canRemove=role==='super_admin'&&deskRole==='chair';
    isChief=deskRole==='chair';
    canAssign=isChief||deskRole==='co_chair'||deskRole==='program_chair';
    if(!deskRole&&!adminView){$('#chair-access').hidden=false;$('#chair-access-text').textContent='현재 계정의 심사 관리 권한을 확인해 주세요.';$('#chair-login').textContent='계정 확인';notice('운영 관리자와 심사 담당자가 이용할 수 있습니다.',true);return;}
    edition=access.edition;
    configureRosterExports(client, access);
    let clearImport;
    client.auth.onAuthStateChange((event,session)=>{
      if(event==='SIGNED_OUT'||(event==='SIGNED_IN'&&session?.user?.id!==user.id)){
        clearImport?.();
        clearPaperExports();
        resetPoolExport();
        committee=[];
        papers=[];
        membersById.clear();
        $('#chair-workspace').hidden=true;
        location.reload();
      }
    });
    document.title=`원고 심사 관리 | ${edition.title}`;$('#chair-edition').textContent=`TVET CO-R&BD ${edition.year} / CHAIR DESK`;
    document.querySelectorAll('[data-chief-only]').forEach(el=>el.hidden=!isChief);
    if(adminView) {
      configureAdminView();
      $('.chair-heading a').hidden=false;
    }
    $('#chair-committee-tab').hidden=!canAssign&&!adminView;
    $('#committee-role').querySelector('[value=associate_editor]').disabled=!isChief;
    $('#chair-edition').textContent=`TVET CO-R&BD ${edition.year} / ${adminView?'관리자 · 조회':canRemove?'슈퍼 관리자':DESK_ROLES[deskRole]}`;
    $('#committee-track').innerHTML='<option value="">분야를 선택하세요</option>'+ACTIVE_TRACKS.map(([key,label])=>`<option value="${key}">${label}</option>`).join('');
    $('#chair-track-filter').innerHTML='<option value="all">전체 분야</option>'+ACTIVE_TRACKS.map(([value,label])=>`<option value="${value}">${label}</option>`).join('');
    await load();
    if (canAssign) {
      clearImport = setupReviewerImport({
        tracks: ACTIVE_TRACKS,
        existingEmails: () => new Set(committee.map(committeeEmail)),
        run,
        save: async batch => data(await client.rpc('import_pool_reviewers', { p_year: edition.year, p_reviewers: batch })),
        reload: load,
      });
    }
    if ((canAssign || adminView) && access.staff_role) {
      document.querySelectorAll('[data-chair-staff-list]').forEach(link => { link.hidden = false; });
    }
    if(canRemove)void checkCleanup();
    openOverviewFromHash();
    window.addEventListener('hashchange', openOverviewFromHash);
    $('#chair-workspace').hidden=false;notice(adminView?'관리자 조회 화면입니다. 원고별 진행 상황과 분야별 집계를 확인하세요.':'현재 회차의 접수 원고를 불러왔습니다. 원고를 선택해 담당 분야의 심사 진행·판정을 확인하세요.');
  }catch(error){notice(friendly(error),true);}
}
start();
