"""Synthetic browser tests against a local Next.js production build only.
Start the site locally, then run from the repository root:
uv run --with playwright --with openpyxl python scripts/verify-roster-export.py
Set PORT for a different local port. BROWSER can be chromium or webkit.
"""
from datetime import datetime
from io import BytesIO
import os
from zipfile import ZipFile

from openpyxl import load_workbook
from playwright.sync_api import expect, sync_playwright

BASE = f"http://127.0.0.1:{int(os.getenv('PORT', '3000'))}"
VENDOR = r"""
const mode = new URLSearchParams(location.search).get('mode') || 'desk';
const user = { id:'mock-id-999', email:'desk@example.test' };
const edition = {year:2026,title:'컨퍼런스 테스트',start_date:'2027-01-20',end_date:'2027-01-21',
    venue:'테스트관',conference_settings:{registration_open:true,registration_deadline:'2099-01-01T00:00:00Z'}};
const access={user_id:user.id,edition,staff_role:mode==='none'?null:'secretariat',
  role:mode==='admin'?'admin':'member',desk_role:mode==='chair'?'program_chair':mode==='editor'?'associate_editor':null};
const time = '2026-12-30T20:07:00Z';
const list = Array.from({length:59},(_,index)=>{
  const n=index+1, tag=String(n).padStart(3,'0');
  return {registration_serial:tag,registration_no:'00AA0'+tag,full_name:'참가자'+tag,
    affiliation:n<=50?'예시대학':'가상학교',department:'한글&영문 <학과>',position_title:'연구원',
    email:'reg'+tag+'@example.test',category:'faculty',payment_status:n===1?'waived':'paid',
    status:n%2?'applied':'confirmed',fee_amount:n===1?0:100000,applied_at:time,
    attendance_days:['2027-01-20','2027-01-21'],desk:{id:'private-desk-id-'+tag}};
});
const manuscripts = Array.from({length:4},(_,i)=>({
  id:'0000000'+i+'-private-paper-id',paper_no:'0000000'+i,title:i===0?'=1+1 & <제목>':'원고'+i,
  track:i===1?'master_sci':'master_eng',status:i===2?'withdrawn':'submitted',submitted_at:time,
  owner_id:i===3?user.id:'other',submitter_name:'제출자'+i,submitter_affiliation:'예시대학',
  submitter_email:'submitter'+i+'@example.test',authors:'대표저자'+i,
  paper_authors:[{full_name:'대표저자'+i,sort_order:1,affiliation:'예시대학'}],
  reviews:[{review_state:'submitted',reviewer_id:'reviewer-id-secret',manuscript_submitted_at:time,
    comment:'review-content-secret'}],reviewers_assigned:1,reviews_submitted:1,
  paper_files:[{id:'file-id-secret',file_stage:'submission'}],
}));
const members = Array.from({length:30}, (_, i) => ({
  full_name:i<2?'같은이름':i===2?'':'회원'+i, affiliation:'회원대학', email:'member'+i+'@example.test',
  verified:i!==0, providers:i===1?['email','google']:['email'], signed_up_at:time, last_sign_in_at:i===0?null:time,
}));
const pool = [
  {id:'private-roster-1',display_name:'가위원',email:'POOL@example.test',track:'master_eng',
   committee_role:'reviewer',specialties:['기계','설계'],active:true,has_account:true},
  {id:'private-roster-2',display_name:'가위원',email:'pool@example.test',track:'master_sci',
   committee_role:'associate_editor',specialties:['설계','재료'],active:false},
  {id:'private-roster-3',display_name:'나위원',email:'waiting@example.test',track:'industry_joint',
   committee_role:'reviewer',active:false},
  {id:'private-roster-4',display_name:'다위원',email:user.email,track:'master_sci',
   committee_role:'associate_editor',active:true},
];
window.testCalls=[];

const sources = {
 portal_access:access, staff_list_registrations:list,staff_list_members:members,staff_list_committee:[],
 staff_list_submissions:manuscripts.map(({paper_no,title,track,status,submitted_at,submitter_name,
       submitter_affiliation,submitter_email,authors,reviewers_assigned,reviews_submitted})=>
       ({paper_no,title,track,status,submitted_at,submitter_name,submitter_affiliation,
        ...(mode==='admin'?{}:{submitter_email}),authors,reviewers_assigned,reviews_submitted})),
 admin_paper_overview:[],review_committee:pool,staff_list_reviewers:pool,papers:manuscripts,
 review_desk_pool_accounts:[{roster_id:'private-roster-1',account_id:'private-pool-id'}],
 conference_editions:edition,attendee_registrations:null,presenter_registration_eligible:false,
 profiles:mode==='empty'?{full_name:'   ',affiliation:'예시대학',email:user.email}:
   mode==='filled'?{full_name:'본인이름테스트',affiliation:'예시대학',email:user.email}:
   [{user_id:'reviewer-id-secret',full_name:'심사자기밀'}],
};
function query(source,args={}) {
 let a=0,b=999;
 const q={
   select(){return q},order(){return q},not(){return q},neq(){return q},eq(){return q},in(){return q},
   single(){return q},maybeSingle(){return q},abortSignal(){return q},
   range(x,y){a=x;b=y;return q},
   then(resolve,reject) {
    window.testCalls.push(source);
    if(source==='registration_desk_update'){
      const {p_id,p_action}=args;
      const row=list.find(r=>r.desk.id===p_id);
      if(!row)return reject(Error('Unexpected desk row'));
      if(p_action==='confirm')row.status='confirmed';
      if(p_action==='cancel')row.status='cancelled';
      if(p_action==='checkin')row.checked_in_at=time;
      Object.assign(row.desk,{action:p_action,by:'사무국',at:time});
      return setTimeout(()=>resolve({data:row.status}),65);
    }
    if(!(source in sources))return reject(Error('Unexpected source '+source));
    if(window.deny && source.startsWith('staff_list_'))
      return resolve({error:{message:'Staff list access required'}});
    if(window.emptyPool && source==='staff_list_reviewers')return resolve({data:[]});
    if (source==='staff_list_registrations' && window.testCalls.includes('registration_desk_update')) {
      window.deskDuringRefresh = [document.querySelector('#staff-results').inert,
                                  document.querySelector('#staff-body').rows.length];
    }
    const rows=sources[source];
    setTimeout(()=>resolve({data:structuredClone(Array.isArray(rows)?rows.slice(a,b+1):rows)}),
               source==='staff_list_registrations'?175:5);
   }
 };
 return q;
}
export function createClient(){
 return {rpc:query,from:query,auth:{
   getSession:async()=>({data:{session:{user}}}),getUser:async()=>({data:{user}}),onAuthStateChange(){}
 }};
}
"""


def local_only(route):
    url = route.request.url
    if url == BASE + '/api/config':
        return route.fulfill(json={'url':BASE, 'publishableKey':'synthetic'})
    if url.startswith(BASE + '/vendor/supabase-'):
        return route.fulfill(content_type='text/javascript', body=VENDOR)
    if url.startswith(BASE + '/') and route.request.method == 'GET' and '/api/' not in url:
        return route.continue_()
    return route.abort()


def download(page, selector, count):
    expect(page.locator(selector)).to_be_visible()
    expect(page.locator(selector)).to_be_enabled()
    calls = page.evaluate('window.testCalls')
    with page.expect_download() as event:
        page.locator(selector).click()
    file = event.value
    assert '2026' in file.suggested_filename and file.suggested_filename.endswith('.xlsx')
    content = file.path().read_bytes()
    with ZipFile(BytesIO(content)) as archive:
        assert archive.testzip() is None
        xml = ''.join(archive.read(path).decode() for path in archive.namelist())
        for secret in ['private-desk-id-', 'private-paper-id', 'reviewer-id-secret',
                       'review-content-secret', 'file-id-secret', '심사자기밀', 'private-roster-', 'private-pool-id']:
            assert secret not in xml
    sheet = load_workbook(BytesIO(content)).active
    assert sheet.freeze_panes == 'A2' and sheet.auto_filter.ref
    assert sheet.max_row == count + 1
    assert not any(cell.data_type == 'f' for row in sheet for cell in row)
    assert page.evaluate('window.testCalls') == calls
    headers, *rows = sheet.values
    return [dict(zip(headers, row)) for row in rows]


def desk_action(page, serial, action):
    row = page.locator('#staff-body tr').filter(has_text='참가자' + serial)
    button = row.locator(f'button[data-action="{action}"]')
    button.evaluate("b => b.scrollIntoView({behavior:'instant', block:'center', inline:'nearest'})")
    assert 24 <= button.bounding_box()['height'] < 44
    top = row.bounding_box()['y']
    button.click()
    done = {'confirm': '참가를 확정', 'checkin': '체크인을 기록', 'cancel': '신청을 취소'}
    expect(page.locator('#staff-loading')).to_contain_text(done[action])
    expect(page.locator('#staff-loading')).to_contain_text('참가자' + serial)
    expect(page.locator('#staff-results')).to_have_js_property('inert', False)
    assert page.evaluate('window.deskDuringRefresh') == [True, 25]
    expect(page.locator('#staff-page')).to_have_text('2 / 2')
    expect(page.locator('#staff-search')).to_have_value('예시대학')
    expect(row).to_be_in_viewport()
    assert abs(row.bounding_box()['y'] - top) <= 2
    if action == 'confirm':
        expect(row.locator('[data-action=checkin]')).to_be_visible()
    else:
        expect(row.locator('[data-registration]')).to_have_count(0)


def staff(page):
    page.goto(BASE + '/staff.html#registrations')
    expect(page.locator('#staff-results')).to_be_visible()
    if page.viewport_size['width'] == 390:
        page.locator('.page-subnav [data-view=list]').click()
    button = '#staff-export'
    rows = download(page, button, 59)
    assert rows[0]['등록연번'] == '001' and rows[0]['등록비(원)'] == 0 and rows[1]['등록비(원)'] == 100000
    assert rows[0]['신청일(KST)'] == datetime(2026, 12, 31, 5, 7)
    assert '한글&영문 <학과>' in rows[0].values()
    search = page.locator('#staff-search')
    search.fill('예시대학')
    page.locator('#staff-next').click()
    assert download(page, button, 50)[-1]['등록연번'] == '050'
    desk_action(page, '037', 'confirm')
    desk_action(page, '037', 'checkin')
    desk_action(page, '039', 'cancel')
    search.fill('참가자039')
    assert download(page, button, 1)[0]['등록 상태'] == '취소'
    search.fill('매칭없음')
    expect(page.locator(button)).to_be_disabled()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.evaluate('window.deny=true')
    page.locator('#staff-refresh').click()
    expect(page.locator('#staff-loading.error')).to_be_visible()
    expect(page.locator(button)).to_be_hidden()
    page.goto(BASE + '/staff.html?mode=staff#committee')
    expect(page.locator('#staff-results')).to_be_visible()
    expect(page.locator(button)).to_be_hidden()
    page.goto(BASE + '/staff.html#submissions')
    expect(page.locator('#staff-results')).to_be_visible()
    if page.viewport_size['width'] == 390:
        page.locator('.page-subnav [data-view=list]').click()
    assert download(page, button, 4)[0]['원고 제목'] == '=1+1 & <제목>'
    page.locator('#staff-filter-fields [name=status]').select_option('withdrawn')
    assert download(page, button, 1)[0]['원고 제목'] == '원고2'
    page.goto(BASE + '/staff.html?mode=none')
    expect(page.locator('#staff-message')).to_contain_text('권한이 없습니다')
    expect(page.locator(button)).to_be_hidden()


def member_export(page):
    page.goto(BASE + '/staff.html#members')
    expect(page.locator('#staff-results')).to_be_visible()
    if page.viewport_size['width'] == 390:
        page.locator('.page-subnav [data-view=list]').click()
    page.locator('#staff-next').click()
    rows = download(page, '#staff-export', 30)
    assert [r['이메일'] for r in rows[:2]] == ['member1@example.test', 'member0@example.test']
    assert rows[0]['가입 방식'] == '이메일 · Google' and rows[1]['이메일 인증'] == '인증 전'
    assert rows[0]['가입일(KST)'] == datetime(2026, 12, 31, 5, 7) and rows[1]['최근 로그인(KST)'] is None
    assert rows[2]['이름'] == '이름 미입력'
    page.locator('#staff-filter-fields [name=same-name]').select_option('one')
    assert len(download(page, '#staff-export', 2)) == 2
    page.locator('#staff-filter-fields [name=provider]').select_option('google')
    assert download(page, '#staff-export', 1)[0]['이메일'] == 'member1@example.test'
    page.locator('#staff-search').fill('검색결과없음')
    expect(page.locator('#staff-export')).to_be_disabled()
    page.locator('#staff-reset').click()
    page.evaluate('window.deny=true')
    page.locator('#staff-refresh').click()
    expect(page.locator('#staff-loading.error')).to_be_visible()
    expect(page.locator('#staff-export')).to_be_hidden()


def pool_export(page, mode):
    page.goto(BASE + '/chair.html?mode=' + mode + '#reviewers')
    expect(page.locator('#chair-workspace')).to_be_visible()
    button = page.locator('#committee-export')
    if mode == 'editor':
        expect(page.locator('#chair-committee-tab')).to_be_hidden()
        expect(button).to_be_disabled()
        return
    rows = download(page, '#committee-export', 3)
    expect(page.locator('#committee-list tr')).to_have_count(3)
    assert [r['상태'] for r in rows] == ['일부 활성', '비활성', '활성']
    assert rows[0]['가입 이메일'] == 'pool@example.test' and len(rows[0]['담당 분야'].splitlines()) == 2
    assert rows[0]['역할'].splitlines() == ['심사위원', '분야 담당 학술위원']
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    if mode == 'admin':
        assert '전문 분야' not in rows[0] and rows[0]['계정 등록'] == '등록됨'
        assert not {'review_committee', 'review_desk_pool_accounts'}.intersection(page.evaluate('window.testCalls'))
        page.evaluate('window.deny=true')
        page.locator('#chair-committee-tab').click()
        expect(page.locator('#committee-count')).to_contain_text('불러오지 못했습니다')
        expect(button).to_be_disabled()
        assert button.evaluate('b => b.onclick === null')
        page.evaluate('window.deny=false; window.emptyPool=true')
        page.locator('#chair-committee-tab').click()
        expect(page.locator('.chair-roster-empty')).to_be_visible()
        expect(button).to_be_disabled()
    else:
        assert rows[0]['전문 분야'] == '기계 · 설계 · 재료'
        assert rows[0]['계정 연결'] == '계정 연결 완료' and rows[1]['계정 연결'] == '계정 연결 대기'


def chair(page, mode):
    page.goto(BASE + '/chair.html?mode=' + mode)
    total = 4 if mode == 'admin' else 3  # Editorial view excludes an author's own paper.
    rows = download(page, '#chair-dashboard-export', total)
    assert rows[0]['원고 제목'] == '=1+1 & <제목>' and rows[0]['접수번호'] == '00000000'
    if mode == 'admin':
        assert not {'papers', 'profiles', 'review_committee'}.intersection(page.evaluate('window.testCalls'))
        assert '최종본' not in rows[0]
    page.locator('#chair-list-tab').click()
    page.locator('#chair-track-filter').select_option('master_eng')
    page.locator('#chair-search').fill('원고2')
    assert download(page, '#chair-list-export', 1)[0]['원고 제목'] == '원고2'
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.locator('#chair-search').fill('매칭없음')
    expect(page.locator('#chair-list-export')).to_be_disabled()
    page.locator('#chair-dashboard-tab').click()
    download(page, '#chair-dashboard-export', total - 1)


with sync_playwright() as pw:
    engine = {'chromium': pw.chromium, 'webkit': pw.webkit}[os.getenv('BROWSER', 'chromium')]
    browser = engine.launch(executable_path=os.getenv('BROWSER_PATH'))
    for width in [1440, 390]:
        context = browser.new_context(viewport={'width': width, 'height': 844}, locale='ko-KR',
                                      service_workers='block', reduced_motion='reduce')
        context.route('**/*', local_only)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('dialog', lambda dialog: dialog.accept())
        staff(page)
        member_export(page)
        for mode in ['chair', 'admin', 'editor']:
            pool_export(page, mode)
        chair(page, 'chair')
        chair(page, 'admin')
        for mode in ['empty', 'filled']:
            page.goto(BASE + '/registration.html?mode=' + mode)
            expect(page.locator('#registration-sign-out')).to_be_visible()
            expect(page.locator('#registration-form')).to_be_visible(visible=mode == 'filled')
            expect(page.locator('#registration-apply')).to_contain_text('본인')
        assert not errors, errors
        print(f'PASS: {width}px roster exports, desk position and registration name')
        context.close()
    browser.close()
