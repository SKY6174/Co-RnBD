"""Run a local production build with synthetic Supabase settings only.
In site/ run:
export SUPABASE_URL=http://127.0.0.1:3427 SUPABASE_PUBLISHABLE_KEY=synthetic
npm run build && PORT=3426 npm run start
From the repository root in another terminal run:
uv run --with playwright --with openpyxl python scripts/verify-roster-export.py
This script serves mock Auth and portal_access on 127.0.0.1:3427 for the real Next.js route.
Set PORT for a different Next.js port. BROWSER can be chromium or webkit.
"""
from contextlib import contextmanager
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from threading import Thread
from unicodedata import normalize
from zipfile import ZipFile

from openpyxl import load_workbook
from playwright.sync_api import expect, sync_playwright

BASE = f"http://127.0.0.1:{int(os.getenv('PORT', '3426'))}"
EXPORT = BASE + '/api/roster-export'
REPORTS = {'등록자 명단', '회원가입 현황', '위원회 현황', '좌장 현황', '세션 참석 현황', '심사위원 활동',
           '접수·판정 통계', '심사 현황', '접수 원고', '심사위원 풀', '발표 편성', '참가·투고 종합 모니터링',
           '참가신청', '논문 투고'}
USER = {'id': '00000000-0000-4000-8000-000000000999', 'email': 'desk@example.test'}
ROLES = {
    'desk': {'staff_role': 'secretariat'},
    'staff': {'staff_role': 'secretariat'},
    'chair': {'staff_role': 'secretariat', 'desk_role': 'program_chair'},
    'editor': {'staff_role': 'secretariat', 'desk_role': 'associate_editor'},
    'admin': {'staff_role': 'secretariat', 'role': 'admin'},
    'super_admin': {'staff_role': 'chair', 'role': 'super_admin'},
    'session': {'session_chair': True},
    'committee': {'staff_role': 'organizing_member'},
    'review': {'desk_role': 'program_chair'},
    'admin_only': {'role': 'admin'},
    'revoked': {'staff_role': 'secretariat'},
    'none': {},
}
ACCESS = {mode: {'role': 'member', 'staff_role': None, 'desk_role': None, 'session_chair': False,
                 'user_id': USER['id'], 'edition': {'year': 2026}, **roles} for mode, roles in ROLES.items()}


class SupabaseFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, path, auth=False):
        mode = self.headers.get('Authorization', '').removeprefix('Bearer synthetic-')
        if self.path.split('?')[0] != path or mode not in ACCESS or self.headers.get('apikey') != 'synthetic':
            return self.send_error(401)
        access = ACCESS['committee' if mode == 'revoked' else mode]
        body = json.dumps(USER if auth else access).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.respond('/auth/v1/user', auth=True)

    def do_POST(self):
        self.respond('/rest/v1/rpc/portal_access')


@contextmanager
def supabase_fixture():
    with ThreadingHTTPServer(('127.0.0.1', 3427), SupabaseFixture) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield
        finally:
            server.shutdown()


VENDOR = r"""
const mode = new URLSearchParams(location.search).get('mode') || 'desk';
const user = __USER__;
const roles = __ACCESS__;
const edition = {year:2026,title:'컨퍼런스 테스트',start_date:'2027-01-20',end_date:'2027-01-21',
    venue:'테스트관',conference_settings:{registration_open:true,registration_deadline:'2099-01-01T00:00:00Z'}};
const access={...(roles[mode] || roles.none),edition};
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
  id:'0000000'+i+'-private-paper-id',paper_no:'0000000'+i,receipt_no:4-i,title:i===0?'=1+1 & <제목>':'원고'+i,
  track:i===1?'master_sci':'master_eng',status:['accepted','submitted','withdrawn','accepted'][i],submitted_at:time,
  final_presentation:['oral',null,null,'poster'][i],assigned_session:['oral_1',null,null,'poster_1'][i],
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
const sessions = [2,1,0,0].map((scanned,i)=>({
  session_id:'private-session-'+i,session_title:'발표'+i,session_type:'oral',room:'강의실'+i,
  starts_at:i?'2026-12-31T01:00:00Z':time,ends_at:'2026-12-31T03:00:00Z',
  chair_name:'예시좌장',chair_affiliation:'좌장대학',presentations:i,is_published:!i,
  report_submitted_at:i?null:time,report_body:'private-report',connected:true,scanned,
}));
const attendance = ({p_session,p_point})=>{
  const i=sessions.findIndex((s,n)=>p_session?s.session_id===p_session:'private-point-'+n===p_point);
  return Array.from({length:sessions[i].scanned},(_,n)=>({
    full_name:'입장자'+i+n,affiliation:'참석대학',qr:'private-qr',
    ...(p_session?{}:{registration_serial:n+7,scanned_at:time}),
  }));
};
window.testCalls=[];

const sources = {
 portal_access:access, staff_list_registrations:list,staff_list_members:members,
 staff_list_committee:[
   {full_name:'예시위원',affiliation:'위원대학',email:'org@example.test',staff_role:'organizing_member',
    account_state:'active',expires_at:time,last_access_at:time,user_id:'private-member'},
   {full_name:'대기위원',staff_role:'program_member',account_state:'pending'},
 ],
 staff_list_session_chairs:sessions.map(s=>({...s,chair_email:'chair@example.test'})),
 staff_my_sessions:sessions.slice(0,3),
 checkin_session_summary:sessions.map((s,i)=>({...s,title:s.session_title,point_id:'private-point-'+i,
   label:i===3?'긴 세션 이름 '.repeat(10):'입구'+i})),
 checkin_chair_attendees:attendance,checkin_session_attendees:attendance,
 staff_list_submissions:manuscripts.map(({receipt_no,paper_no,title,track,status,submitted_at,submitter_name,
       submitter_affiliation,submitter_email,authors,reviewers_assigned,reviews_submitted,final_presentation})=>
       ({receipt_no,paper_no,title,track,status,submitted_at,submitter_name,submitter_affiliation,final_presentation,
        ...(mode==='admin'?{}:{submitter_email}),authors,reviewers_assigned,reviews_submitted})),
 admin_paper_overview:[{assigned_session:'poster_1'},{assigned_session:'oral_1'}],
 review_committee:pool,papers:manuscripts,
 staff_list_reviewers:pool.map((r,i)=>({...r,affiliation:'위원대학',has_account:i!==2,
   assigned:i<2?4:0,submitted:i<2?3:0,declined:0})),
 review_desk_pool_accounts:[{roster_id:'private-roster-1',account_id:'private-pool-id'}],
 conference_editions:edition,attendee_registrations:null,presenter_registration_eligible:false,
 profiles:mode==='empty'?{full_name:'   ',affiliation:'예시대학',email:user.email}:
   mode==='filled'?{full_name:'본인이름테스트',affiliation:'예시대학',email:user.email}:
   [{user_id:'reviewer-id-secret',full_name:'심사자기밀'}],
};
if(location.pathname.startsWith('/monitor')) {
  const people = list.slice(0,3).map((r,i)=>({...r,user_id:'private-member-'+i}));
  const submitted = manuscripts.slice(0,2).map((p,i)=>({...p,created_at:time,preferred_presentation:'poster',
    contact_name:'연락자'+i,contact_email:p.submitter_email,abstract:'private-abstract'}));
  Object.assign(sources,{
    profiles:people,admin_contacts:people,
    attendee_registrations:people.map(({user_id,category,attendance_days},i)=>({
      user_id,category,attendance_days,created_at:time,checked_in_at:i===1?time:null,
      status:['applied','confirmed','cancelled'][i],
    })),
    admin_paper_overview:submitted,
    papers:[...submitted,{id:'00000002-private-paper-id',title:'작성중인 원고',status:'draft',created_at:time}],
  });
}
function query(source,args={}) {
 let a=0,b=999;
 const q={
   select(){return q},order(){return q},not(){return q},neq(){return q},eq(){return q},in(){return q},
   single(){return q},maybeSingle(){return q},abortSignal(){return q},
   range(x,y){a=x;b=y;return q},
   then(resolve,reject) {
    window.testCalls.push(source);
    if(source==='import_pool_reviewers'){
      window.importRequest=structuredClone(args);
      let added=0, skipped=0;
      for(const {email,display_name,tracks,specialties,active} of args.p_reviewers){
        if(pool.some(entry=>entry.email.toLowerCase()===email.toLowerCase())){skipped++;continue;}
        for(const track of tracks)pool.push({id:'private-roster-'+(pool.length+1),committee_role:'reviewer',
          email,display_name,track,specialties,active});
        added++;
      }
      return resolve({data:{added,skipped}});
    }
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
    if(window.deny && (source.startsWith('staff_list_') || source==='attendee_registrations'))
      return resolve({error:{message:'Staff list access required'}});
    if(window.emptyPool && source==='staff_list_reviewers')return resolve({data:[]});
    if(window.emptyPapers && source==='papers')return resolve({data:[]});
    if (source==='staff_list_registrations' && window.testCalls.includes('registration_desk_update')) {
      window.deskDuringRefresh = [document.querySelector('#staff-results').inert,
                                  document.querySelector('#staff-body').rows.length];
    }
    const rows=typeof sources[source]==='function'?sources[source](args):sources[source];
    setTimeout(()=>resolve({data:structuredClone(Array.isArray(rows)?rows.slice(a,b+1):rows)}),
               source==='staff_list_registrations'?175:5);
   }
 };
 return q;
}
export function createClient(){
 return {rpc:query,from:query,auth:{
   getSession:async()=>({data:{session:{user,access_token:'synthetic-'+mode}}}),
   getUser:async()=>({data:{user}}),onAuthStateChange(){}
 }};
}
""".replace('__USER__', json.dumps(USER)).replace('__ACCESS__', json.dumps(ACCESS))


def local_only(route):
    url = route.request.url
    if url == EXPORT and route.request.method == 'POST':
        payload = route.request.post_data_json
        assert set(payload) == {'year', 'report'} and payload['year'] == 2026 and payload['report'] in REPORTS
        assert route.request.headers['authorization'].startswith('Bearer synthetic-')
        return route.continue_()
    if url == BASE + '/api/config':
        return route.fulfill(json={'url':BASE, 'publishableKey':'synthetic'})
    if url.startswith(BASE + '/vendor/supabase-'):
        return route.fulfill(content_type='text/javascript', body=VENDOR)
    if url.startswith(BASE + '/') and route.request.method == 'GET' and '/api/' not in url:
        return route.continue_()
    return route.abort()


def read_workbook(page, selector):
    template = selector.endswith('-template')
    expect(page.locator(selector)).to_be_visible()
    expect(page.locator(selector)).to_be_enabled()
    if template:
        expect(page.locator(selector)).to_contain_text('엑셀서식')
    calls = page.evaluate('window.testCalls')
    with page.expect_download() as event, page.expect_response(EXPORT) as response:
        page.locator(selector).click()
    assert response.value.status == 200
    file = event.value
    report = response.value.request.post_data_json['report']
    suffix = '_서식' if template else ''
    assert normalize('NFC', file.suggested_filename) == f'Co-RnBD_2026_{report}{suffix}.xlsx'
    content = file.path().read_bytes()
    with ZipFile(BytesIO(content)) as archive:
        assert archive.testzip() is None
        xml = ''.join(archive.read(path).decode() for path in archive.namelist())
        if template:
            for value in ['@example.test', '예시대학', '가위원', '입구0', '참가자001', '기계 · 설계']:
                assert value not in xml
        for secret in ['private-desk-id-', 'private-paper-id', 'reviewer-id-secret',
                       'review-content-secret', 'file-id-secret', '심사자기밀', 'private-roster-', 'private-pool-id',
                       'private-member', 'private-session-', 'private-point-', 'private-qr', 'private-report',
                       'private-abstract']:
            assert secret not in xml
    book = load_workbook(BytesIO(content))
    for sheet in book:
        assert sheet.freeze_panes == 'A2' and sheet.auto_filter.ref == sheet.dimensions
        assert not any(cell.data_type == 'f' for row in sheet for cell in row)
        assert sheet.print_title_rows == '$1:$1' and sheet.page_setup.fitToWidth == 1
        assert sheet['A1'].font.bold and sheet['A1'].fill.patternType == 'solid'
        if sheet.max_row >= 3:
            assert sheet['A2'].fill.fgColor != sheet['A3'].fill.fgColor
        if template:
            assert sheet.max_row == 101
            if sheet.title == '심사위원 풀':
                assert any(rule.type == 'expression' and 'COUNTIF($B$2:$B$101,B2)' in rule.formula[0]
                           for region in sheet.conditional_formatting if 'B2' in region.sqref
                           for rule in region.rules)
            assert all(cell.value is None and cell.has_style for row in sheet.iter_rows(min_row=2) for cell in row)
        if sheet.max_row > 1:
            check_columns(sheet, 'mode=admin' in page.url, template)
    assert page.evaluate('window.testCalls') == calls
    return report, book


def check_columns(sheet, admin, template):
    fields = {cell.value: cell.column_letter for cell in sheet[1]}
    for label, column in fields.items():
        if label.endswith('(KST)'):
            expected = 'yyyy-mm-dd hh:mm'
        elif label in {'등록연번', '등록번호', '접수번호'}:
            expected = '@'
        elif label.endswith(('(명)', '(편)', '(원)', '(계정 전체)')) or label in {'연번', '발표 수'}:
            expected = '#,##0'
        else:
            continue
        assert sheet[column + '2'].number_format == expected, (sheet.title, label)

    def choices(label):
        column = fields[label]
        for rule in sheet.data_validations.dataValidation:
            if rule.type == 'list' and column + '2' in rule:
                assert column + str(sheet.max_row) in rule and not rule.showDropDown
                return set(rule.formula1.strip('"').split(','))
        return set()

    if sheet.title == '심사위원 풀':
        assert ('전문 분야' in fields) != admin
        account = '계정 등록' if admin else '계정 연결'
        if template:
            assert choices('상태') == {'활성', '비활성'} and not choices(account)
            assert choices('역할') == {'심사위원'}
            assert choices('담당 분야') == {'전문기술석사 (공학 분야)', '전문기술석사 (자연과학 분야)',
                                       '산학공동기술개발과제', '기타 산학융합과제'}
            assert any('C2' in rule and not rule.showErrorMessage for rule in sheet.data_validations.dataValidation)
        else:
            assert choices('상태') == {'활성', '일부 활성', '비활성'}
            assert choices(account) == ({'등록됨', '연결 대기'} if admin else {'계정 연결 완료', '계정 연결 대기'})
            assert not choices('담당 분야') and not choices('역할')
        assert any(fields['상태'] + '2' in rule.sqref for rule in sheet.conditional_formatting)
    elif sheet.title == '논문 투고':
        assert '접수' in choices('상태') and ('초안' in choices('상태')) == (not admin)
    elif sheet.title in {'심사 현황', '접수 원고', '접수·판정 통계'}:
        assert ('접수' if sheet.title == '접수·판정 통계' else '제출 완료') in choices('원고 상태')
    elif sheet.title == '등록자 명단':
        assert '취소' in choices('등록 상태')
    elif sheet.title == '참가신청':
        assert '취소됨' in choices('상태')


def download_workbook(page, selector):
    report, book = read_workbook(page, selector)
    # Exercise every report and role, without downloading the same blank file for each filter.
    key = (report, page.url)
    if key not in checked_templates:
        title, template = read_workbook(page, selector.removesuffix('-export') + '-template')
        assert title == report and template.sheetnames == book.sheetnames
        for blank, filled in zip(template, book):
            assert next(blank.values) == next(filled.values)
            if filled.max_row > 1:
                assert [cell.number_format for cell in blank[2]] == [cell.number_format for cell in filled[2]]
        checked_templates.add(key)
    return book


def download(page, selector, count):
    sheet, = download_workbook(page, selector)
    assert sheet.max_row == count + 1
    headers, *rows = sheet.values
    return [dict(zip(headers, row)) for row in rows]


def desk_action(page, serial, action):
    row = page.locator('#staff-body tr').filter(has_text='참가자' + serial)
    button = row.locator(f'button[data-action="{action}"]')
    button.evaluate("b => b.scrollIntoView({behavior:'instant', block:'center', inline:'nearest'})")
    assert 24 <= button.bounding_box()['height'] < 44
    # Playwright can scroll again before dispatching the click. Compare with the actual press.
    button.evaluate("""b => b.addEventListener('pointerdown', () => {
        window.deskPressTop = b.closest('tr').getBoundingClientRect().top;
    }, {once:true})""")
    button.click()
    done = {'confirm': '참가를 확정', 'checkin': '체크인을 기록', 'cancel': '신청을 취소'}
    expect(page.locator('#staff-loading')).to_contain_text(done[action])
    expect(page.locator('#staff-loading')).to_contain_text('참가자' + serial)
    expect(page.locator('#staff-results')).to_have_js_property('inert', False)
    assert page.evaluate('window.deskDuringRefresh') == [True, 25]
    expect(page.locator('#staff-page')).to_have_text('2 / 2')
    expect(page.locator('#staff-search')).to_have_value('예시대학')
    expect(row).to_be_in_viewport()
    assert abs(row.bounding_box()['y'] - page.evaluate('window.deskPressTop')) <= 2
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
    assert read_workbook(page, '#staff-template')[0] == '등록자 명단'
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.evaluate('window.deny=true')
    page.locator('#staff-refresh').click()
    expect(page.locator('#staff-loading.error')).to_be_visible()
    expect(page.locator(button)).to_be_hidden()
    expect(page.locator('#staff-template')).to_be_hidden()
    page.goto(BASE + '/staff.html?mode=staff#submissions')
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
    # Refresh while authorization is pending. A late response must not save a stale workbook.
    assert page.evaluate("""async () => {
        const saved = [], original = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function() { saved.push(this.download); };
        try {
            const pending = document.querySelector('#staff-template').onclick();
            window.deny = true;
            document.querySelector('#staff-refresh').click();
            await pending;
            return saved;
        } finally { HTMLAnchorElement.prototype.click = original; }
    }""") == []
    expect(page.locator('#staff-loading.error')).to_be_visible()
    expect(page.locator('#staff-export')).to_be_hidden()
    assert page.locator('#staff-template').evaluate('b => b.disabled && b.onclick === null')


def committee_export(page):
    page.goto(BASE + '/staff.html?mode=staff#committee')
    expect(page.locator('#staff-results')).to_be_visible()
    if page.viewport_size['width'] == 390:
        page.locator('.page-subnav [data-view=list]').click()
    rows = download(page, '#staff-export', 2)
    kst = datetime(2026, 12, 31, 5, 7)
    assert rows[0] == {'이름': '예시위원', '소속기관': '위원대학', '이메일': 'org@example.test',
                       '역할': '조직위원', '계정 상태': '연결됨', '열람 기한(KST)': kst, '최근 열람(KST)': kst}
    page.locator('#staff-filter-fields [name=role]').select_option('program_member')
    assert download(page, '#staff-export', 1)[0]['계정 상태'] == '가입 대기'
    page.locator('#staff-filter-fields [name=account]').select_option('active')
    expect(page.locator('#staff-export')).to_be_disabled()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')


def session_export(page):
    page.goto(BASE + '/staff.html?mode=desk#session_chairs')
    rows = download(page, '#staff-export', 4)
    kst = datetime(2026, 12, 31, 5, 7)
    expected = {'세션명': '발표0', '발표 유형': '구두', '장소': '강의실0', '시작(KST)': kst,
                '종료(KST)': datetime(2026, 12, 31, 12), '좌장 이름': '예시좌장', '소속기관': '좌장대학',
                '이메일': 'chair@example.test', '발표 수': 0, '보고서': '제출', '제출일(KST)': kst, '공개 여부': '공개'}
    assert rows[0] == expected
    page.locator('#staff-search').fill('발표1')
    assert download(page, '#staff-export', 1)[0]['보고서'] == '미제출'
    page.locator('[data-list=session_attendance]').click()
    expect(page.locator('#staff-body')).to_contain_text('입장자00')
    if page.viewport_size['width'] == 390:
        page.locator('.page-subnav [data-view=list]').click()
    first = download(page, '#staff-export', 2)[0]
    attendee = {'세션명': '입구0', '시작(KST)': kst, '이름': '입장자00', '소속기관': '참석대학',
                '등록연번': '7', '스캔 시각(KST)': kst}
    assert first == attendee
    point = page.locator('#staff-session-point')
    point.select_option(index=1)
    expect(page.locator('#staff-body')).to_contain_text('입장자10')
    second = download(page, '#staff-export', 1)[0]
    assert second['세션명'] == '입구1'
    assert second['이름'] == '입장자10' and second['시작(KST)'] == datetime(2026, 12, 31, 10)
    point.select_option(index=2)
    expect(page.locator('#staff-body')).to_contain_text('아직 등록된 항목이 없습니다')
    expect(page.locator('#staff-export')).to_be_disabled()
    assert page.locator('#staff-export').evaluate('b => b.onclick === null')
    assert read_workbook(page, '#staff-template')[0] == '세션 참석 현황'
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')


def view_only(page):
    def no_export():
        buttons = page.locator('button[id$="-export"], button[id$="-template"]')
        assert buttons.count() and buttons.evaluate_all('items => items.every(b => b.hidden && b.onclick === null)')

    page.goto(BASE + '/staff.html?mode=session#session_chairs')
    expect(page.locator('#staff-body tr')).to_have_count(3)
    expect(page.locator('[data-list=committee]')).to_be_hidden()
    no_export()
    page.locator('[data-list=session_attendance]').click()
    expect(page.locator('#staff-body')).to_contain_text('입장자00')
    no_export()
    assert not {'staff_list_session_chairs', 'checkin_session_summary', 'checkin_session_attendees'}.intersection(
        page.evaluate('window.testCalls'))
    page.goto(BASE + '/staff.html?mode=committee#committee')
    expect(page.locator('#staff-body')).to_contain_text('예시위원')
    no_export()
    page.goto(BASE + '/chair.html?mode=review#submissions')
    expect(page.locator('#chair-rows tr')).to_have_count(3)
    # A program chair can add reviewers without the secretariat's export permission.
    page.locator('#chair-committee-tab').click()
    expect(page.locator('#committee-upload')).to_be_visible()
    no_export()
    page.goto(BASE + '/monitor.html?mode=admin_only')
    expect(page.locator('#monitor-paper-list tr')).to_have_count(2)
    no_export()

    # The initial UI sees a secretariat assignment. The live role check no longer does.
    for kind in ['export', 'template']:
        selector = '#staff-' + kind
        page.goto(BASE + f'/staff.html?mode=revoked&kind={kind}#reviewers')
        with page.expect_response(EXPORT) as response:
            page.locator(selector).click()
        assert response.value.status == 403
        expect(page.locator(selector)).to_be_hidden()
        no_export()


def reviewer_activity_export(page):
    page.goto(BASE + '/staff.html?mode=staff#reviewers')
    rows = download(page, '#staff-export', 4)
    assert rows[2] == {'이름': '나위원', '소속기관': '위원대학', '이메일': 'waiting@example.test',
                       '분야': '산학공동기술개발과제', '역할': '심사위원', '계정': '미가입', '활성': '아니오',
                       '배정(계정 전체)': 0, '제출(계정 전체)': 0, '거절(계정 전체)': 0}
    page.locator('#staff-search').fill('pool@example.test')
    rows = download(page, '#staff-export', 2)
    assert [r['분야'] for r in rows] == ['전문기술석사 (공학)', '전문기술석사 (자연과학)']
    assert all((r['배정(계정 전체)'], r['제출(계정 전체)'], r['거절(계정 전체)']) == (4, 3, 0) for r in rows)
    page.locator('#staff-search').fill('검색결과없음')
    expect(page.locator('#staff-export')).to_be_disabled()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')


def program_export(page, mode):
    page.goto(BASE + f'/chair.html?mode={mode}&program=1#submissions')
    page.locator('#chair-search').fill('검색결과없음')
    page.locator('#chair-program-tab').click()
    book = download_workbook(page, '#chair-program-export')
    assert book.sheetnames == ['발표 유형별 목표', '세션별 편성', '분야별 접수·채택', '채택 원고']
    targets, sessions, tracks, accepted = [list(sheet.values) for sheet in book]
    admin = mode == 'admin'
    oral, poster = int(mode != 'editor'), int(admin)
    assert targets == [('발표 형태', '최소 목표(편)', '채택(편)'), ('구두', 20, oral), ('포스터', 30, poster)]
    assert sessions == [('세션', '편성(편)'), ('구두 1', oral), ('구두 2', 0), ('구두 3', 0), ('포스터 1', poster)]
    assert tracks[0] == ('분야', '접수(편)', '채택(편)')
    assert [r[1:] for r in tracks[1:]] == [(2 * oral + poster, oral + poster), (1, 0), (0, 0), (0, 0)]
    assert accepted[0] == ('연번', '접수번호', '원고 제목', '모집 분야', '제출자' if admin else '대표저자',
                           '소속기관', '발표 형태') + (() if admin else ('배정 세션',))
    assert len(accepted) == 1 + oral + poster
    if oral:
        assert accepted[1] == (4, '00000000', '=1+1 & <제목>', '전문기술석사 (공학 분야)',
                               '제출자0' if admin else '대표저자0', '예시대학', '구두') + (() if admin else ('구두 1',))
    if admin:
        assert accepted[2][:2] == (1, '00000003') and accepted[2][-1] == '포스터'
        calls = page.evaluate('window.testCalls')
        assert 'admin_paper_overview' in calls and not {'papers', 'profiles', 'review_committee'}.intersection(calls)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    if mode in ('admin', 'editor'):
        page.locator('#chair-list-tab').click()
        page.evaluate('window.deny=true' if admin else 'window.emptyPapers=true')
        page.locator('#chair-refresh').click()
        expect(page.locator('#chair-refresh')).to_be_enabled()
        expect(page.locator('#chair-program-export')).to_be_disabled()
        assert page.locator('#chair-program-export').evaluate('b => b.onclick === null')
        if admin:
            assert page.locator('#chair-program-template').evaluate('b => b.disabled && b.onclick === null')
        else:
            page.locator('#chair-program-tab').click()
            assert read_workbook(page, '#chair-program-template')[1].sheetnames == book.sheetnames


def monitor_export(page, mode):
    page.goto(BASE + f'/monitor.html?mode={mode}')
    if mode == 'none':
        expect(page.locator('#monitor-message.error')).to_be_visible()
        expect(page.locator('#monitor-workspace')).to_be_hidden()
        assert set(page.evaluate('window.testCalls')) == {'portal_access'}
        return

    book = download_workbook(page, '#monitor-export')
    assert book.sheetnames == ['전체 집계', '참가신청', '논문 투고']
    summary, registrations, papers = [list(sheet.values) for sheet in book]
    assert summary[0] == ('구분', '항목', '값', '단위')
    totals = {name: value for _, name, value, _ in summary[1:]}
    assert totals['참가 예정 인원'] == 2 and totals['참가 확정률'] == 50
    assert totals['제출된 원고'] == 2 and totals['채택'] == 1
    assert totals['채택 비율'] == 50 and totals['전체 목표'] == 50
    assert totals['구두 채택'] == 1 and totals['포스터 채택'] == 0
    assert registrations[0] == ('이름', '소속', '이메일', '참가 구분', '참가일', '상태', '신청 일시(KST)', '체크인(KST)')
    assert papers[0] == ('연번', '접수번호', '제목', '모집 분야', '상태', '발표 형식', '희망·확정', '배정 세션',
                         '연락 담당자', '이메일', '작성 일시(KST)', '제출 일시(KST)')
    calls = set(page.evaluate('window.testCalls'))
    if mode == 'admin':
        assert {'admin_contacts', 'admin_paper_overview'} <= calls and not {'profiles', 'papers'} & calls
        assert '초안' not in totals and len(papers) == 3
        expect(page.locator('#monitor-paper-status option[value=draft]')).to_have_count(0)
    else:
        assert {'profiles', 'papers'} <= calls
        assert totals['초안'] == 1 and len(papers) == 4 and papers[-1][4] == '초안' and papers[-1][0] is papers[-1][-1] is None

    page.locator('#monitor-registration-status').select_option('checked_in')
    reg, = download_workbook(page, '#monitor-registration-export')
    assert list(reg.values) == [registrations[0], registrations[2]]
    assert registrations[2][0] == '참가자002' and registrations[2][-1] == datetime(2026, 12, 31, 5, 7)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    if page.viewport_size['width'] == 390:
        page.locator('.monitor-jump [href="#monitor-papers"]').click()
    search = page.locator('#monitor-paper-search')
    search.fill('연락자0')
    paper, = download_workbook(page, '#monitor-paper-export')
    assert list(paper.values) == [papers[0], papers[1]]
    assert papers[1][:3] == (4, '00000000', '=1+1 & <제목>') and papers[1][5:7] == ('구두', '확정')
    assert papers[2][5:7] == ('포스터', '희망')
    filtered = download_workbook(page, '#monitor-export')
    assert [list(sheet.values) for sheet in filtered] == [summary, list(reg.values), list(paper.values)]
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    search.fill('검색결과없음')
    expect(page.locator('#monitor-paper-export')).to_be_disabled()
    assert download_workbook(page, '#monitor-export')['논문 투고'].max_row == 1
    if page.viewport_size['width'] == 390:
        page.locator('.monitor-jump [href="#monitor-registration"]').click()
    page.locator('#monitor-registration-search').fill('검색결과없음')
    expect(page.locator('#monitor-export')).to_be_disabled()
    assert read_workbook(page, '#monitor-template')[1].sheetnames == book.sheetnames
    if page.viewport_size['width'] == 390:
        page.locator('.monitor-jump [href="#monitor-papers"]').click()
    page.locator('#monitor-paper-reset').click()
    page.evaluate('window.deny=true')
    page.locator('#monitor-refresh').click()
    expect(page.locator('#monitor-message.error')).to_be_visible()
    for prefix in ['#monitor', '#monitor-registration', '#monitor-paper']:
        for suffix in ['-export', '-template']:
            expect(page.locator(prefix + suffix)).to_be_disabled()
            assert page.locator(prefix + suffix).evaluate('b => b.onclick === null')


def pool_export(page, mode):
    page.goto(BASE + '/chair.html?mode=' + mode + '#reviewers')
    expect(page.locator('#chair-workspace')).to_be_visible()
    button = page.locator('#committee-export')
    if mode in ('editor', 'admin'):
        expect(page.locator('#committee-upload')).to_be_hidden()
    if mode == 'editor':
        expect(page.locator('#chair-committee-tab')).to_be_hidden()
        expect(button).to_be_disabled()
        expect(page.locator('#committee-template')).to_be_disabled()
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
        assert page.locator('#committee-template').evaluate('b => b.disabled && b.onclick === null')
        page.evaluate('window.deny=false; window.emptyPool=true')
        page.locator('#chair-committee-tab').click()
        expect(page.locator('.chair-roster-empty')).to_be_visible()
        expect(button).to_be_disabled()
        assert read_workbook(page, '#committee-template')[0] == '심사위원 풀'
    else:
        assert rows[0]['전문 분야'] == '기계 · 설계 · 재료'
        assert rows[0]['계정 연결'] == '계정 연결 완료' and rows[1]['계정 연결'] == '계정 연결 대기'
        reviewer_import(page)


def reviewer_import(page):
    upload = page.locator('#committee-upload')
    dialog = page.locator('#reviewer-import-dialog')
    field = page.locator('#reviewer-import-file')
    summary = page.locator('#reviewer-import-summary')
    confirm = page.locator('#reviewer-import-confirm')
    cancel = page.locator('#reviewer-import-cancel')

    def choose(content):
        field.set_input_files({'name': '심사위원.xlsx', 'buffer': content,
                               'mimeType': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})

    # Test the site's uncompressed workbook and a compressed copy of the actual template.
    with page.expect_download() as event:
        page.locator('#committee-export').click()
    current = event.value.path().read_bytes()
    _, book = read_workbook(page, '#committee-template')
    sheet = book['심사위원 풀']
    eng, sci = '전문기술석사 (공학 분야)', '전문기술석사 (자연과학 분야)'
    entries = [
        ('기존 변경 금지', ' pool@EXAMPLE.test ', '기타 산학융합과제'),
        ('비활성 보존', 'WAITING@example.test', eng, '', '심사위원', '활성'),
        (' 신규위원 ', ' New@Example.Test ', eng + '\n' + sci, '기계 · 설계'),
        ('중복 제외', 'new@example.test', sci),
        ('신규비활성', 'inactive@example.test', sci, '', '심사위원', '비활성', '계정 연결 완료'),
        ('이메일 오류', 'invalid', eng),
        ('분야 오류', 'track@example.test', '잘못된 분야'),
        ('역할 오류', 'role@example.test', eng, '', '분야 담당 학술위원'),
    ]
    for row, entry in enumerate(entries, start=2):
        for column, value in enumerate(entry, start=1):
            sheet.cell(row, column, value)
    filled = BytesIO()
    book.save(filled)
    sheet['A4'] = '=1+1'
    formula = BytesIO()
    book.save(formula)

    upload.click()
    expect(dialog).to_be_visible()
    expect(field).to_be_visible()
    choose(current)
    expect(summary).to_contain_text('기존 3명')
    expect(confirm).to_be_disabled()
    choose(filled.getvalue())
    for label in ['신규 2명', '기존 2명', '중복 1명', '오류 3행']:
        expect(summary).to_contain_text(label)
    expect(confirm).to_be_enabled()
    assert dialog.evaluate('d => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().width <= innerWidth')
    choose(formula.getvalue())
    expect(summary).to_contain_text('수식')
    expect(confirm).to_be_disabled()
    choose(filled.getvalue())
    expect(confirm).to_be_enabled()
    cancel.click()
    expect(dialog).to_be_hidden()
    expect(field).to_have_value('')
    assert 'import_pool_reviewers' not in page.evaluate('window.testCalls')

    upload.click()
    expect(confirm).to_be_disabled()
    choose(filled.getvalue())
    expect(summary).to_contain_text('신규 2명')
    confirm.click()
    expect(page.locator('#reviewer-import-result')).to_contain_text('2명 추가')
    expect(upload).to_be_focused()
    assert page.evaluate('window.importRequest') == {'p_year': 2026, 'p_reviewers': [
        {'display_name': '신규위원', 'email': 'new@example.test', 'tracks': ['master_eng', 'master_sci'],
         'specialties': ['기계', '설계'], 'active': True},
        {'display_name': '신규비활성', 'email': 'inactive@example.test', 'tracks': ['master_sci'],
         'specialties': [], 'active': False},
    ]}
    calls = page.evaluate('window.testCalls')
    assert {'review_committee', 'review_desk_pool_accounts'} <= set(calls[calls.index('import_pool_reviewers') + 1:])
    rows = page.locator('#committee-list tr')
    expect(rows).to_have_count(5)
    for label in [eng, sci, '기계 · 설계']:
        expect(rows.filter(has_text='new@example.test')).to_contain_text(label)
    expect(rows.filter(has_text='waiting@example.test')).to_contain_text('비활성')
    expect(rows.filter(has_text='inactive@example.test')).to_contain_text('계정 연결 대기')
    upload.click()
    choose(filled.getvalue())
    expect(summary).to_contain_text('신규 0명')
    expect(confirm).to_be_disabled()
    cancel.click()
    assert page.evaluate('window.testCalls').count('import_pool_reviewers') == 1


def chair(page, mode):
    page.goto(BASE + '/chair.html?mode=' + mode)
    total = 4 if mode == 'admin' else 3  # Editorial view excludes an author's own paper.
    rows = download(page, '#chair-dashboard-export', total)
    assert rows[0]['원고 제목'] == '=1+1 & <제목>' and rows[0]['접수번호'] == '00000000'
    assert [r['연번'] for r in rows] == [int(n) for n in page.locator('#chair-rows .col-no').all_inner_texts()] and rows[0]['연번'] == 4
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


def check_export_api(client):
    def check(mode, status, report='등록자 명단', year=2026):
        headers = {'Authorization': 'Bearer synthetic-' + mode} if mode else {}
        response = client.post(EXPORT, headers=headers, data={'year': year, 'report': report})
        assert response.status == status and 'no-store' in response.headers['cache-control'], (mode, report)
        if status == 200:
            files = response.json()['files']
            assert 'xl/workbook.xml' in files and not any('worksheets/' in path for path in files)

    for report in REPORTS:
        check('admin', 200, report)
    for mode in [None, 'invalid']:
        check(mode, 401)
    for mode in ['committee', 'session', 'review', 'revoked', 'admin_only', 'none']:
        check(mode, 403)
    check('staff', 403, '발표 편성')
    check('staff', 403, '참가신청')
    check('admin', 403, year=2025)
    check('admin', 400, '알 수 없는 목록')


with supabase_fixture(), sync_playwright() as pw:
    engine = {'chromium': pw.chromium, 'webkit': pw.webkit}[os.getenv('BROWSER', 'chromium')]
    browser = engine.launch(executable_path=os.getenv('BROWSER_PATH'))
    for width in [1440, 390]:
        checked_templates = set()
        context = browser.new_context(viewport={'width': width, 'height': 844}, locale='ko-KR',
                                      service_workers='block', reduced_motion='reduce')
        context.route('**/*', local_only)
        config = context.request.get(BASE + '/api/config').json()
        assert config['url'] == 'http://127.0.0.1:3427' and config['publishableKey'] == 'synthetic'
        if width == 1440:
            check_export_api(context.request)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('dialog', lambda dialog: dialog.accept())
        staff(page)
        member_export(page)
        committee_export(page)
        session_export(page)
        view_only(page)
        reviewer_activity_export(page)
        for mode in ['chair', 'admin', 'editor']:
            pool_export(page, mode)
            program_export(page, mode)
        chair(page, 'chair')
        chair(page, 'admin')
        for mode in ['super_admin', 'admin', 'none']:
            monitor_export(page, mode)
        assert {report for report, _ in checked_templates} == REPORTS
        for mode in ['empty', 'filled']:
            page.goto(BASE + '/registration.html?mode=' + mode)
            expect(page.locator('#registration-sign-out')).to_be_visible()
            expect(page.locator('#registration-form')).to_be_visible(visible=mode == 'filled')
            expect(page.locator('#registration-apply')).to_contain_text('본인')
        assert not errors, errors
        print(f'PASS: {width}px reviewer import, {len(REPORTS)} templates and exports, desk position and registration name')
        context.close()
    browser.close()
