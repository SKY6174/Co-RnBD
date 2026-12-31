"""Authenticated editorial workflow against a disposable LOCAL Supabase only.
Build site/, then prepare-lifecycle-env.py --output /tmp/new-run.
uv run --with playwright --with pymupdf python scripts/verify-field-editor-review.py --environment /tmp/new-run
Never reads production credentials, sends external mail, or creates remote records.
"""
import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse
from zipfile import ZIP_DEFLATED, ZipFile

import pymupdf
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--environment', required=True, type=Path)
OUT = parser.parse_args().environment.resolve()
META = json.loads((OUT / 'environment.json').read_text())
STATUS = json.loads((OUT / '.env.local-status.json').read_text())
API, BASE = META['api'], META['base']
assert META['project'].startswith('co-rnbd-e2e-')
assert all(urlparse(u).hostname == '127.0.0.1' for u in [API, BASE, STATUS['DB_URL']])
assert not (Path(META['local']) / 'supabase/.temp/project-ref').exists()
KEY = STATUS.get('PUBLISHABLE_KEY') or STATUS['ANON_KEY']
PASSWORD = secrets.token_urlsafe(24)
ACTORS, TOKENS, PAGES = {}, {}, {}
RESULT = {'checks': [], 'browser_errors': [], 'blocked_requests': []}


def record(name):
    RESULT['checks'].append(name)
    (OUT / 'editorial-results.json').write_text(json.dumps(RESULT, ensure_ascii=False, indent=2))
    print('PASS: ' + name, flush=True)


def request(role, method, path, payload=None, admin=False):
    key = STATUS['SERVICE_ROLE_KEY'] if admin else KEY
    headers = {'apikey': key, 'Authorization': 'Bearer ' + (TOKENS.get(role) or key), 'Prefer': 'return=representation'}
    body = None
    if payload is not None:
        headers['Content-Type'] = 'application/json'
        body = json.dumps(payload).encode()
    try:
        with urllib.request.urlopen(urllib.request.Request(API + path, data=body, headers=headers, method=method), timeout=30) as response:
            body = response.read()
            return response.status, json.loads(body) if 'json' in response.headers.get('Content-Type', '') else body
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()


def ok(role, method, path, payload=None):
    code, data = request(role, method, path, payload)
    assert 200 <= code < 300, (role, method, path, code, data)
    return data


def denied(role, method, path, payload=None):
    code, data = request(role, method, path, payload)
    assert code >= 400 or (method == 'PATCH' and data == []), (role, method, path, code, data)


def paper(pid):
    return ok('chief', 'GET', f'/rest/v1/papers?id=eq.{pid}&select=*,paper_authors(*),reviews(*),paper_files(*)')[0]


def snapshot(pid, status='revision'):
    p = paper(pid)
    return {'p_paper_id': pid, 'p_status': status, 'p_note': '합성 원고 판정입니다. 검증 방법을 보완해 주세요.',
            'p_presentation': None, 'p_session': None, 'p_exception_reason': '',
            'p_expected_updated_at': p['updated_at'],
            'p_expected_reviews': sorted([r for r in p['reviews'] if r['manuscript_submitted_at'] == p['submitted_at']], key=lambda r: r['id'])}


def fresh(page, path='/submission.html'):
    page.goto(BASE + path, wait_until='networkidle')


def open_desk(page, pid, tab='manuscript'):
    fresh(page, '/chair.html')
    expect(page.locator('#chair-workspace')).to_be_visible()
    page.locator('#chair-list-tab').click()
    page.locator(f'[data-open="{pid}"]').click()
    expect(page.locator('#chair-detail')).to_be_visible()
    expect(page.locator('#chair-decision-section h3')).to_have_text('학술위원장 판정·저자 통보')
    expect(page.locator('#chair-message')).to_contain_text('최신')
    page.locator(f'#chair-{tab}-tab').click()


def assign(pid, assigning_role='chief'):
    page = PAGES[assigning_role]
    open_desk(page, pid, 'review')
    for count, role in enumerate(['reviewer1', 'reviewer2'], start=1):
        page.locator('#chair-reviewer').select_option(ACTORS[role]['id'])
        page.locator('#chair-assignment-form button[type=submit]').click()
        expect(page.locator('#chair-review-progress')).to_contain_text(f'배정 {count}/2명')
        expect(page.locator('#chair-message')).to_contain_text('배정과 원고 상태를 저장')


def review(role, pid, recommendation, *, revised=False):
    page = PAGES[role]
    fresh(page)
    page.locator('[data-workspace-list=reviewer]').click()
    expect(page.locator('#reviewer-filter')).to_have_value('pending')
    page.locator('#reviewer-search').fill('NO MATCH SYNTHETIC FILTER')
    expect(page.locator('#review-list')).to_contain_text('검색 조건에 맞는 원고가 없습니다')
    page.locator('[data-reset-list=reviewer]').click()
    page.locator('#reviewer-filter').select_option('pending')
    expect(page.locator(f'[data-action=review][data-id="{pid}"]')).to_be_visible()
    if not (OUT / 'reviewer-workspace-390.png').exists():
        for width in [1440, 390]:
            page.set_viewport_size({'width': width, 'height': 1000})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Reviewer overflow'
            page.screenshot(path=str(OUT / f'reviewer-workspace-{width}.png'), full_page=True)
        page.set_viewport_size({'width': 1440, 'height': 1000})
    page.locator(f'[data-action=review][data-id="{pid}"]').click()
    if revised:
        expect(page.locator('#review-state-notice')).to_contain_text('수정본 재심')
        expect(page.locator('#review-file-links').get_by_role('button', name='최신 수정본 v2 · revision.pdf')).to_be_visible()
    page.locator('#review-comments').fill('합성 심사의견: 연구 결과와 검증 방법을 확인했습니다. ' + recommendation)
    page.locator('#review-recommendation').select_option(recommendation)
    page.locator('#review-conflict').check()
    page.locator('[data-review-action=submit]').click()
    expect(page.locator('#message')).to_contain_text('심사 의견을 제출했습니다')


def publish(role, pid, status):
    page = PAGES[role]
    print('Checking AE publication: ' + role + ' -> ' + status, flush=True)
    open_desk(page, pid, 'decision')
    page.locator('#desk-decision').select_option(status)
    if status == 'accepted':
        page.locator('#desk-session').select_option('oral_1')
    page.locator('#desk-note').fill('합성 AE 판정: 검증 방법을 보완한 수정본을 제출해 주세요.' if status == 'revision' else '합성 AE 판정: 심사 의견을 검토하여 ' + status)
    page.locator('#chair-decision-submit').click()
    expect(page.locator('#chair-publish-dialog')).to_be_visible()
    page.locator('#chair-publish-confirm').click()
    expect(page.locator('#chair-message')).to_contain_text('판정을 확정하고 저자 포털에 공개')
    assert paper(pid)['status'] == status
    assert paper(pid)['decided_by'] == ACTORS[role]['id']


def submit(track='master_eng'):
    page = PAGES['author']
    requests = []
    def capture(request):
        if request.url.startswith(API + '/rest/') and request.method != 'OPTIONS':
            requests.append((request.method, urlparse(request.url).path))
    page.on('request', capture)
    fresh(page)
    assert ('POST', '/rest/v1/rpc/my_re_review_ids') not in requests
    page.locator('#author-filter').select_option('submitted')
    page.locator('#new-paper').click()
    page.locator('#paper-title').fill('[LOCAL TEST ONLY] 편집위원 심사 ' + secrets.token_hex(4))
    page.locator('#paper-abstract').fill('실제 개인정보나 연구 자료가 없는 격리 환경의 합성 논문 심사 테스트입니다.')
    page.locator('#paper-track').select_option(track)
    page.locator('[data-author=full_name]').fill('합성 저자')
    page.locator('[data-author=affiliation]').fill('합성 기관')
    page.locator('[data-author=email]').fill(ACTORS['author']['email'])
    requests.clear()
    for width in (390, 1440):
        page.set_viewport_size({'width': width, 'height': 900})
        page.locator('[data-save=submitted]').click()
        expect(page.locator('#paper-form #message')).to_contain_text('파일 없이')
        page.wait_for_function("""() => {
          const box = document.querySelector('#message').getBoundingClientRect();
          return box.top >= document.querySelector('.site-header').getBoundingClientRect().bottom
            && box.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
        }""", timeout=3000)
        expect(page.locator('#paper-title')).not_to_have_value('')
    assert not requests
    invalid = {'name': 'invalid.hwpx', 'mimeType': 'application/octet-stream', 'buffer': b'Not a manuscript'}
    source = OUT / 'synthetic.pdf'
    if track == 'industry_joint':
        source = OUT / 'reordered.HWPX'
        with ZipFile(ROOT / 'site/public/downloads/co-rnbd-2026-paper-template.hwpx') as template, \
                ZipFile(source, 'w', ZIP_DEFLATED) as repacked:
            for entry in reversed(template.namelist()):
                repacked.writestr(entry, template.read(entry))
        page.locator('#paper-file').set_input_files(invalid)
        with page.expect_response(BASE + '/api/submission-diagnostics') as diagnostic:
            page.locator('[data-save=submitted]').click()
        expect(page.locator('#message')).to_contain_text('초안으로 저장했습니다')
        assert diagnostic.value.status == 204
        assert diagnostic.value.request.post_data_json == {'stage': 'attachment', 'reason': 'hwpx'}
        assert 'cookie' not in diagnostic.value.request.all_headers()
        draft = paper(page.locator('#paper-id').input_value())
        assert draft['status'] == 'draft' and draft['paper_files'] == []
        assert draft['title'] == page.locator('#paper-title').input_value()
        assert draft['abstract'] == page.locator('#paper-abstract').input_value()
        assert draft['paper_authors'][0]['email'] == ACTORS['author']['email']
        record('invalid-hwpx-draft-with-author-and-anonymous-diagnostic')
    page.locator('#paper-file').set_input_files(str(source))
    # Exercise a failed author write after the paper INSERT, then retry on the same draft.
    page.route(API + '/rest/v1/rpc/replace_paper_authors', lambda route: route.fulfill(
        status=503, json={'message': 'synthetic author failure'}), times=1)
    page.locator('[data-save=draft]').evaluate('button => {button.click(); button.click()}')
    expect(page.locator('#paper-form #message')).to_contain_text('저자 정보')
    pid = page.locator('#paper-id').input_value()
    assert pid and requests.count(('POST', '/rest/v1/papers')) == 1
    expect(page.locator('#paper-file')).not_to_have_value('')
    page.locator('[data-save=draft]').click()
    expect(page.locator('#message')).to_contain_text('초안을 저장했습니다')
    expect(page.locator('#paper-form')).to_be_visible()
    expect(page.locator('#paper-file')).to_have_value('')
    expect(page.locator('#paper-file-links')).to_contain_text('v1')
    expect(page.locator('#author-filter')).to_have_value('all')
    assert ('GET', '/rest/v1/papers') not in requests
    rows = ok('author', 'GET', '/rest/v1/papers?status=eq.draft&select=id')
    assert rows == [{'id': pid}]
    previous = paper(pid)['paper_files']
    stored = '/storage/v1/object/authenticated/paper-pdfs/' + previous[0]['storage_path']
    assert ok('author', 'GET', stored) == source.read_bytes()
    if track == 'industry_joint':
        # A failed replacement must not silently submit the previous version.
        page.route(API + '/storage/v1/object/paper-pdfs/**', lambda route: route.fulfill(
            status=403, json={'message': 'synthetic upload failure'}), times=1)
        page.locator('#paper-file').set_input_files(str(source))
        page.locator('[data-save=submitted]').click()
        expect(page.locator('#message')).to_contain_text('첨부 저장을 확인하지 못했습니다')
        assert paper(pid)['status'] == 'draft' and paper(pid)['paper_files'] == previous
        assert ok('author', 'GET', stored) == source.read_bytes()
        page.locator('#clear-paper-file').click()
        record('compressed-hwpx-bytes-and-failed-replacement-preserve-v1')
    assert ok('reviewer1', 'GET', f'/rest/v1/papers?id=eq.{pid}') == []
    fresh(page)
    page.locator('#author-filter').select_option('draft')
    requests.clear()
    page.locator(f'[data-action=author][data-id="{pid}"]').click()
    expect(page.locator('#paper-file-links')).to_be_visible()
    assert sorted(requests) == [('GET', '/rest/v1/paper_authors'), ('GET', '/rest/v1/paper_files')]
    page.locator('[data-save=submitted]').click()
    expect(page.locator('#message')).to_contain_text('원고가 제출되었습니다')
    expect(page.locator('#message')).to_contain_text(pid[:8].upper())
    expect(page.locator('#my-papers .paper-card').filter(has_text=pid[:8].upper())).to_contain_text('제출 완료')
    assert len(paper(pid)['paper_files']) == 1 and ('GET', '/rest/v1/papers') not in requests
    page.remove_listener('request', capture)
    record('inline-validation-retry-one-draft-file-and-visible-receipt')
    return pid


def verify_draft_withdrawal(page):
    fresh(page)
    page.set_viewport_size({'width': 390, 'height': 844})
    page.locator('#new-paper').click()
    withdraw = page.locator('#withdraw-draft')
    expect(withdraw).to_be_hidden()
    title = '철회할초안'
    for name, invalid, valid in [
        ('title', title[:-1], title),
        ('abstract', '가' * 19, '가' * 20),
        ('keywords', '가,나,다,라,마,바,사,아,자', ', '.join(letter * 50 for letter in '가나다라마바사아')),
    ]:
        field, counter = page.locator(f'#paper-{name}'), page.locator(f'#paper-{name}-count')
        field.fill(invalid)
        expect(counter).to_be_visible()
        expect(counter).to_have_attribute('data-state', 'invalid')
        field.fill(valid)
        expect(counter).to_have_attribute('data-state', 'valid')

    # Keep this fixture separate from the engineering submission used by the mail checks.
    page.locator('#paper-track').select_option('master_sci')
    page.locator('#paper-contact-name').fill('')
    page.locator('#paper-contact-email').fill('')
    page.locator('[data-save=draft]').click()
    expect(page.locator('#message')).to_contain_text('초안을 저장했습니다')
    expect(withdraw).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Draft editor overflow'
    pid = page.locator('#paper-id').input_value()
    draft = paper(pid)
    assert draft['status'] == 'draft' and draft['title'] == title and draft['paper_authors']
    assert draft['keywords'] == [letter * 50 for letter in '가나다라마바사아']
    denied('author', 'PATCH', f'/rest/v1/papers?id=eq.{pid}', {'keywords': list('가나다라마바사아자')})
    assert not draft['contact_name'] and not draft['contact_email'] and not draft['paper_files']
    rpc = '/rest/v1/rpc/withdraw_draft'
    payload = {'p_paper_id': pid, 'p_updated_at': draft['updated_at']}
    for role in [None, 'outsider']:
        denied(role, 'POST', rpc, payload)
    denied('author', 'POST', rpc, {**payload, 'p_updated_at': '2000-01-01T00:00:00Z'})
    page.once('dialog', lambda dialog: dialog.dismiss())
    withdraw.click()
    expect(page.locator('#paper-form')).to_be_visible()
    assert paper(pid) == draft

    fresh(page)
    page.locator('#author-filter').select_option('draft')
    card = page.locator('#my-papers .paper-card').filter(has=page.locator(f'[data-id="{pid}"]'))
    card.locator('[data-action=author]').click()
    expect(page.locator('#paper-keywords-count')).to_contain_text('8 / 8개 · 요건 충족')
    page.once('dialog', lambda dialog: dialog.accept())
    withdraw.click()
    expect(page.locator('#message')).to_contain_text('초안을 철회했습니다')
    expect(page.locator('#paper-form')).to_be_hidden()
    expect(page.locator('#author-filter')).to_have_value('all')
    expect(card.locator('.status-withdrawn')).to_be_visible()
    withdrawn = paper(pid)
    assert withdrawn['status'] == 'withdrawn' and withdrawn['withdrawn_at'] and withdrawn['submitted_at'] is None
    assert withdrawn['title'] == title and withdrawn['paper_authors'] == draft['paper_authors']
    assert not withdrawn['paper_files'] and not withdrawn['contact_name'] and not withdrawn['contact_email']
    denied('author', 'POST', rpc, {**payload, 'p_updated_at': withdrawn['updated_at']})
    fresh(page)
    expect(card.locator('.status-withdrawn')).to_be_visible()
    card.locator('[data-action=author]').click()
    expect(page.locator('#paper-title')).to_be_disabled()
    expect(withdraw).to_be_hidden()
    record('mobile-live-field-limits-and-owner-only-draft-withdrawal-preserves-authors-after-reload')


def verify_portal_loading(chief):
    requests = []
    def capture(r):
        if r.url.startswith(API + '/') and r.method != 'OPTIONS':
            requests.append(urlparse(r.url).path)
    chief.on('request', capture)
    try:
        fresh(chief, '/operations.html')
        expect(chief.locator('#paper-management')).to_be_visible()
        assert sorted(requests) == sorted(['/auth/v1/user', '/rest/v1/rpc/portal_access',
                                           '/rest/v1/conference_settings']), requests
        assert not chief.evaluate("performance.getEntriesByType('resource').some(r=>r.name.includes('cdn.jsdelivr.net'))")
        chief.locator('#paper-notice').fill('보존할 편집 내용')
        for tab in ['registration', 'program', 'committee', 'editions']:
            chief.locator(f'[data-ops-tab={tab}]').click()
            expect(chief.locator(f'[data-ops-panel={tab}]')).to_be_visible()
        assert '/rest/v1/rpc/chair_announcements' not in requests
        assert '/rest/v1/rpc/permission_group_members' not in requests
        chief.route('**/rpc/chair_announcements', lambda route: route.fulfill(
            status=503, json={'message': 'local test'}, headers={'access-control-allow-origin': BASE}), times=1)
        chief.locator('[data-ops-tab=announcements]').click()
        expect(chief.locator('#announcement-management')).to_be_hidden()
        chief.locator('#operations-message button').click()
        expect(chief.locator('#announcement-management')).to_be_visible()
        chief.locator('[data-ops-tab=permissions]').click()
        expect(chief.locator('#permission-detail')).to_be_visible()
        chief.go_back()
        expect(chief.locator('#announcement-management')).to_be_visible()
        chief.locator('[data-ops-tab=papers]').click()
        expect(chief.locator('#paper-notice')).to_have_value('보존할 편집 내용')
        assert requests.count('/rest/v1/rpc/portal_access') == 1
        assert requests.count('/rest/v1/rpc/chair_announcements') == 2
        record('self-only-access-shared-once-and-lazy-operations-tabs-retry-history-and-unsaved-edits')
    finally:
        chief.remove_listener('request', capture)


def verify_group_permissions(chief, manager):
    endpoint = '/rest/v1/rpc/permission_group_members'
    update = '/rest/v1/rpc/manage_permission_member'
    base = {'p_year':2026, 'p_group':'secretariat_1', 'p_email':'outsider@example.test',
            'p_action':'switch_tier', 'p_id':None}
    for role in [None, 'outsider', 'cochair', 'programchair']:
        denied(role,'POST',endpoint,{'p_year':2026})
        denied(role,'POST',update,base)
    denied('chief','POST',endpoint,{'p_year':2099})
    denied('chief','POST',update,{**base,'p_action':'appoint','p_email':'chief@example.test'})
    denied('chief','POST',update,{**base,'p_action':'appoint','p_group':'super_admin'})
    fresh(manager, '/operations.html#permission-management')
    expect(manager.locator('#operations-workspace')).to_be_visible()
    expect(manager.locator('[data-ops-tab=permissions],#permission-management')).to_have_count(0)
    fresh(chief,'/operations.html#permission-management')
    expect(chief.locator('[data-permission-group]')).to_have_count(9)
    expect(chief.locator('#permission-people')).not_to_contain_text('chief@example.test')
    expect(chief.locator('#permission-people')).to_contain_text('cochair@example.test')
    for group, href in [('reviewer','./chair.html#reviewers'), ('session_chair','#session-chair-management')]:
        chief.locator(f'[data-permission-group={group}]').click()
        expect(chief.locator('#permission-actions a')).to_have_attribute('href',href)
    chief.locator('[data-permission-group=secretariat_1]').click()
    person = chief.locator('#permission-people li').filter(has_text='outsider@example.test')
    expect(person).to_have_count(1)
    for width in [1440,390]:
        chief.set_viewport_size({'width':width,'height':1250})
        assert chief.evaluate('document.documentElement.scrollWidth<=innerWidth')
        chief.locator('#permission-management').screenshot(path=str(OUT / f'permissions-{width}.png'))
    chief.once('dialog', lambda dialog:dialog.dismiss())
    person.locator('[data-member-action=switch_tier]').click()
    assert ok('outsider','POST','/rest/v1/rpc/is_conference_admin',{}) is True
    for tier, is_admin in [(2,False),(1,True)]:
        chief.once('dialog', lambda dialog:dialog.accept())
        person.locator('[data-member-action=switch_tier]').click()
        expect(chief.locator('#permission-name')).to_have_text(f'사무국 {tier}티어')
        assert ok('outsider','POST','/rest/v1/rpc/is_conference_admin',{}) is is_admin
    chief.locator('[data-permission-group=organizing_member]').click()
    chief.locator('#permission-appoint input').fill('author@example.test')
    chief.once('dialog', lambda dialog:dialog.accept())
    chief.locator('#permission-appoint button').click()
    member = chief.locator('#permission-people li').filter(has_text='author@example.test')
    expect(member).to_have_count(1)
    chief.once('dialog', lambda dialog:dialog.accept())
    member.locator('[data-member-action=remove]').click()
    expect(member).to_have_count(0)
    record('super-only-nine-groups-cancel-promote-demote-appoint-revoke-desktop-and-mobile')


def verify_admin_roster(pid):
    # The disposable editor flow has already checked ordinary staff and chair access.
    chief, manager = PAGES['chief'], PAGES['outsider']
    email = ACTORS['reviewer1']['email']
    path = '/rest/v1/review_committee?email=eq.' + email
    entries = ok('chief', 'GET', path)
    ids = [r['id'] for r in entries if r['committee_role'] == 'reviewer']
    editor = next(r['id'] for r in entries if r['committee_role'] == 'associate_editor')
    assert len(ids) == 2
    rpc = '/rest/v1/rpc/remove_pool_reviewers'
    payload = {'p_year': 2026, 'p_email': email, 'p_ids': ids}
    for role in [None, 'cochair', 'programchair', 'reviewer1', 'outsider', 'chief']:
        denied(role, 'POST', rpc, payload)
    denied('chief', 'DELETE', path)
    assert len(ok('chief', 'GET', path)) == 3

    sql = """
      update public.staff_roles set is_super_admin=true where user_id='%s';
      insert into app_private.committee_roster(edition_year,staff_role,full_name,invited_email,user_id,invited_by)
      values(2026,'secretariat','합성 관리자','outsider@example.test','%s','%s');
      insert into app_private.conference_staff(edition_year,user_id,staff_role,expires_at,is_admin,granted_by)
      values(2026,'%s','secretariat',now()+interval '1 day',true,'%s');
    """ % (chief_id, ACTORS['outsider']['id'], chief_id, ACTORS['outsider']['id'], chief_id)
    subprocess.run(['docker','exec','-i','supabase_db_' + META['project'],'psql','-U','postgres',
                    '-v','ON_ERROR_STOP=1','-q'], input=sql, text=True, check=True)
    denied('outsider', 'POST', rpc, payload)
    denied('chief', 'POST', rpc, {**payload, 'p_ids': [ids[0], editor]})
    denied('chief', 'POST', rpc, {**payload, 'p_ids': [ids[0], ids[0]]})
    denied('chief', 'POST', rpc, {**payload, 'p_year': 2025})
    denied('chief', 'POST', rpc, {**payload, 'p_email': 'reviewer2@example.test'})
    assert len(ok('chief', 'GET', path)) == 3
    record('super-only-removal-denies-direct-delete-wrong-year-email-duplicate-and-mixed-roles')

    requested = []
    manager.on('request', lambda r: requested.append(urlparse(r.url).path))
    fresh(manager, '/chair.html#reviewers')
    expect(manager.locator('#chair-workspace')).to_be_visible()
    expect(manager.locator('#chair-overview-tabs [role=tab]:visible')).to_have_count(4)
    expect(manager.locator('#committee-list')).to_contain_text(email)
    expect(manager.locator('#committee-list button, #committee-add:visible')).to_have_count(0)
    expect(manager.locator('#committee-table th[scope=col]')).to_have_count(5)
    for width in [1440, 390]:
        manager.set_viewport_size({'width': width, 'height': 1100})
        manager.locator('#chair-committee-tab').click()
        expect(manager.locator('#committee-list')).to_contain_text(email)
        assert manager.evaluate('document.documentElement.scrollWidth <= innerWidth')
        manager.locator('#chair-overview').screenshot(path=str(OUT / f'admin-pool-{width}.png'))
        manager.locator('#chair-dashboard-tab').click()
        manager.locator('[data-filter=accepted]').click()
        expect(manager.locator('#chair-rows tr')).to_have_count(1)
        expect(manager.locator('#chair-rows')).to_contain_text('의견 제출 2/2명')
        expect(manager.locator('#chair-rows button, #chair-detail:visible')).to_have_count(0)
        assert manager.evaluate('document.documentElement.scrollWidth <= innerWidth')
        manager.locator('#chair-program-tab').click()
        expect(manager.locator('#chair-program-stats table')).to_be_visible()
    assert not set(requested).intersection('/rest/v1/' + endpoint for endpoint in
        ['review_committee', 'reviews', 'papers', 'profiles', 'paper_files', 'rpc/review_desk_pool_accounts'])
    manager.set_viewport_size({'width': 1440, 'height': 1100})
    fresh(manager, '/site-map.html')
    expect(manager.locator('#work-sitemap-links a[href="./chair.html#reviewers"]')).to_be_visible()
    expect(manager.locator('#work-sitemap-links a[href*="staff-management"], #work-sitemap-links a[href*="edition-management"]')).to_have_count(0)
    fresh(manager, '/operations.html#staff-management')
    expect(manager.locator('#operations-review-link')).to_be_visible()
    expect(manager.locator('[data-ops-tab="committee"],[data-ops-tab="editions"]')).to_have_count(0)
    fresh(manager, '/staff.html#reviewers')
    expect(manager.locator('#staff-review-workspace')).to_have_attribute('href','./chair.html#reviewers')
    record('delegated-admin-read-only-four-tabs-desktop-mobile-and-navigation')

    reviews = {r['id'] for r in paper(pid)['reviews']}
    # Hash-only navigation reuses the chair session loaded before the fixture's role change.
    chief.reload(wait_until='networkidle')
    fresh(chief, '/chair.html#reviewers')
    target = chief.locator('#committee-list tr').filter(has_text=email)
    expect(target.get_by_role('button')).to_have_text('관리')
    for width in [1440, 390]:
        chief.set_viewport_size({'width': width, 'height': 1100})
        chief.locator('#chair-overview').screenshot(path=str(OUT / f'super-pool-{width}.png'))
        target.locator('[data-committee-manage]').click()
        fields = chief.locator('#committee-fields-dialog')
        expect(fields.locator('[data-remove-field]')).to_have_count(2)
        fields.screenshot(path=str(OUT / f'super-manage-{width}.png'))
        fields.locator('[data-remove-field]').first.click()
        expect(chief.locator('#removal-cancel')).to_be_focused()
        expect(chief.locator('#removal-tracks li')).to_have_count(1)
        chief.locator('#removal-cancel').click()
        expect(fields.locator('li')).to_have_count(3)
        chief.keyboard.press('Escape')
        expect(fields).to_be_hidden()
    target.locator('[data-committee-manage]').click()
    fields.locator('[data-remove-field]').first.click()
    chief.locator('#removal-confirm').click()
    expect(chief.locator('#chair-message')).to_contain_text('1개 분야 등록을 삭제')
    assert len(ok('chief', 'GET', path)) == 2
    denied('chief','POST',rpc,payload)
    assert len(ok('chief', 'GET', path)) == 2
    target.locator('[data-committee-manage]').click()
    chief.locator('#committee-remove-all').click()
    chief.locator('#removal-confirm').click()
    expect(target.locator('button[data-committee-toggle]')).to_have_count(1)
    assert [r['id'] for r in ok('chief','GET',path)] == [editor]
    assert {r['id'] for r in paper(pid)['reviews']} == reviews and reviews
    single = chief.locator('#committee-list tr').filter(has_text='outsider@example.test')
    single.locator('[data-committee-manage]').click()
    chief.locator('#committee-remove-all').click()
    chief.locator('#removal-confirm').click()
    expect(single).to_have_count(0)
    assert ok('outsider','POST','/rest/v1/rpc/is_conference_admin',{}) is True
    # Re-enrol the synthetic reviewer before the subsequent mail assignment fixtures.
    for entry in entries:
        if entry['committee_role'] == 'reviewer':
            ok('chief', 'POST', '/rest/v1/review_committee',
               {key:entry[key] for key in ['edition_year','track','committee_role','display_name','email','active']})
    assert len(ok('chief','GET',path)) == len(entries)
    record('super-manage-cancel-remove-field-and-account-memberships-preserve-editor-user-and-reviews')
    verify_group_permissions(chief, manager)
    verify_portal_loading(chief)


def flow(browser):
    for role in ACTORS:
        # The production CSP permits the hosted Supabase URL, while this disposable fixture uses localhost.
        context = browser.new_context(viewport={'width': 1440, 'height': 1000}, service_workers='block', bypass_csp=True)
        def local_only(route):
            url = route.request.url
            if url.startswith((BASE + '/', API + '/')) or (route.request.method == 'GET' and urlparse(url).hostname in ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com']):
                route.continue_()
            else:
                RESULT['blocked_requests'].append(urlparse(url).hostname)
                route.abort()
        context.route('**/*', local_only)
        page = context.new_page()
        page.on('pageerror', lambda error: RESULT['browser_errors'].append(str(error)))
        PAGES[role] = page
        fresh(page)
        page.locator('#auth-email').fill(ACTORS[role]['email'])
        page.locator('#auth-password').fill(PASSWORD)
        page.locator('#email-auth-form button[type=submit]').click()
        # A successful auth response still needs the user/role/profile requests to finish.
        expect(page.locator('#workspace')).to_be_visible(timeout=15000)
        TOKENS[role] = page.evaluate("JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.endsWith('-auth-token')))).access_token")
        page.locator('[data-tab=profile]').click()
        page.locator('#profile-name').fill('합성 ' + role)
        page.locator('#profile-affiliation').fill('합성 기관')
        page.locator('[name=expertise-track][value=master_eng]').check()
        page.locator('#profile-form button[type=submit]').click()
        expect(page.locator('#message')).to_contain_text('내 정보를 저장했습니다')
    record('real-email-password-login-seven-local-accounts')
    settings = ok('chief', 'PATCH', '/rest/v1/conference_settings?edition_year=eq.2026', {'submissions_open': True, 'reviews_open': True})
    assert settings
    # Build the same dual-role arrangement requested for production, using local emails only.
    for role, editor_track in [('reviewer1', 'master_eng'), ('reviewer2', 'industry_joint')]:
        for track in ['master_eng', 'industry_joint']:
            if (role, track) == ('reviewer2', 'industry_joint'):
                continue  # The roster entry was created before this account existed.
            ok('chief', 'POST', '/rest/v1/review_committee', {'edition_year': 2026, 'track': track, 'committee_role': 'reviewer', 'display_name': '테스트위원 ' + role, 'email': ACTORS[role]['email']})
        ok('chief', 'POST', '/rest/v1/review_committee', {'edition_year': 2026, 'track': editor_track, 'committee_role': 'associate_editor', 'display_name': '테스트AE ' + role, 'email': ACTORS[role]['email']})
    chief = PAGES['chief']
    fresh(chief, '/chair.html')
    expect(chief.locator('#chair-dashboard')).to_be_visible()
    expect(chief.locator('#chair-list-panel')).to_be_hidden()
    chief.locator('#chair-dashboard-tab').focus()
    chief.keyboard.press('ArrowRight')
    expect(chief.locator('#chair-list-tab')).to_be_focused()
    expect(chief.locator('#chair-list-panel')).to_be_visible()
    expect(chief.locator('#chair-dashboard')).to_be_hidden()
    chief.keyboard.press('End')
    expect(chief.locator('#chair-program-tab')).to_be_focused()
    program = chief.locator('#chair-program-stats')
    expect(program.get_by_role('progressbar', name='구두 채택 목표')).to_have_attribute('value', '0')
    expect(program.get_by_role('progressbar', name='포스터 채택 목표')).to_have_attribute('max', '30')
    expect(program.locator('table tbody tr')).to_have_count(4)
    chief.keyboard.press('ArrowLeft')
    expect(chief.locator('#chair-committee-tab')).to_be_focused()
    expect(program).to_be_hidden()

    # The two reviewer memberships and one editor membership belong to one account.
    account = chief.locator('#committee-list tr').filter(has_text=ACTORS['reviewer1']['email'])
    expect(account).to_have_count(1)
    expect(account).to_contain_text('산학공동기술개발과제')
    expect(account).to_contain_text('전문기술석사 (공학 분야)')
    manage = account.get_by_role('button', name='분야 관리')
    manage.click()
    fields = chief.get_by_role('dialog', name='분야 관리')
    expect(fields.get_by_role('listitem')).to_have_count(3)
    engineering = '전문기술석사 (공학 분야) 심사위원 '
    fields.get_by_role('button', name=engineering + '비활성화', exact=True).click()
    expect(fields.get_by_role('button', name=engineering + '활성화', exact=True)).to_be_focused()
    expect(account).to_contain_text('일부 활성')
    expect(fields.get_by_role('button', name='비활성화')).to_have_count(2)
    fields.get_by_role('button', name=engineering + '활성화', exact=True).click()
    expect(fields.get_by_role('button', name=engineering + '비활성화', exact=True)).to_be_focused()
    chief.keyboard.press('Escape')
    expect(manage).to_be_focused()
    record('roster-one-account-per-email-with-independent-field-and-role-toggles')

    add = chief.get_by_role('button', name='심사위원 추가')
    dialog = chief.get_by_role('dialog', name='심사위원 추가')
    add.click()
    expect(dialog).to_be_visible()
    expect(dialog.locator('#committee-name')).to_be_focused()
    chief.keyboard.press('Escape')
    expect(dialog).to_be_hidden()
    expect(add).to_be_focused()

    add.click()
    dialog.locator('#committee-name').fill('화면 등록 테스트')
    dialog.locator('#committee-email').fill(ACTORS['outsider']['email'])
    dialog.locator('#committee-track').select_option('master_sci')
    for width in [1440, 390]:
        chief.set_viewport_size({'width': width, 'height': 1000})
        assert dialog.evaluate('(el) => el.scrollWidth <= el.clientWidth'), 'Dialog overflow'
        dialog.screenshot(path=str(OUT / f'committee-dialog-{width}.png'))

    roster_write = lambda url: '/rest/v1/review_committee?on_conflict=' in url

    def fail_roster_write(route):
        if route.request.method != 'POST':
            route.fallback()
            return
        route.fulfill(status=503, json={'message': '합성 저장 오류'}, headers={'access-control-allow-origin': BASE})

    chief.route(roster_write, fail_roster_write)
    dialog.get_by_role('button', name='등록·갱신').click()
    expect(dialog.get_by_role('status')).to_contain_text('합성 저장 오류')
    expect(dialog.locator('#committee-name')).to_have_value('화면 등록 테스트')
    expect(dialog.locator('#committee-track')).to_have_value('master_sci')
    chief.unroute(roster_write, fail_roster_write)

    dialog.get_by_role('button', name='등록·갱신').click()
    expect(dialog).to_be_hidden()
    expect(add).to_be_focused()
    expect(chief.locator('#chair-message')).to_contain_text('위원 구성을 저장')
    row = chief.locator('#committee-table tbody tr').filter(has_text='화면 등록 테스트')
    expect(row).to_contain_text(ACTORS['outsider']['email'])
    expect(row).to_contain_text('계정 연결 완료')
    row.get_by_role('button', name='화면 등록 테스트 비활성화').click()
    expect(row.get_by_role('button', name='화면 등록 테스트 활성화', exact=True)).to_be_focused()
    row.get_by_role('button', name='화면 등록 테스트 활성화', exact=True).click()
    expect(row.get_by_role('button', name='화면 등록 테스트 비활성화')).to_be_focused()

    for width in [1440, 390]:
        chief.set_viewport_size({'width': width, 'height': 1000})
        chief.locator('#chair-committee-tab').click()
        assert chief.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Desk overflow'
        if width == 390:
            table_region = chief.get_by_role('region', name='분야별 심사위원·판정 담당 명부')
            assert table_region.evaluate('(el) => el.scrollWidth <= el.clientWidth')
        chief.locator('#committee-panel').screenshot(path=str(OUT / f'committee-{width}.png'))
        chief.locator('#chair-program-tab').click()
        chief.locator('#chair-program-panel').screenshot(path=str(OUT / f'program-{width}.png'))
    chief.set_viewport_size({'width': 1440, 'height': 1000})
    record('roster-table-modal-retry-focus-mobile-and-zero-program-counts')
    pid = submit()
    submitted = paper(pid)
    denied('author', 'POST', '/rest/v1/rpc/withdraw_draft', {'p_paper_id': pid, 'p_updated_at': submitted['updated_at']})
    original = submitted['paper_files'][0]
    original_path = '/storage/v1/object/authenticated/paper-pdfs/' + original['storage_path']
    original_bytes = (OUT / 'synthetic.pdf').read_bytes()
    assert ok('author', 'GET', original_path) == original_bytes
    assert ok('reviewer2', 'GET', f'/rest/v1/papers?id=eq.{pid}') == []
    assert ok('outsider', 'GET', f'/rest/v1/papers?id=eq.{pid}') == []
    denied('outsider', 'POST', '/rest/v1/rpc/chair_publish_decision', snapshot(pid))
    denied('reviewer1', 'PATCH', f'/rest/v1/papers?id=eq.{pid}', {'title': 'FORGED TITLE'})
    denied('reviewer1', 'PATCH', '/rest/v1/conference_settings?edition_year=eq.2026', {'reviews_open': False})
    denied('reviewer1', 'POST', '/rest/v1/rpc/chair_assign_reviewer', {'p_paper_id': pid, 'p_reviewer_id': ACTORS['outsider']['id']})
    # A registered reviewer for another field stays ineligible, including when this pool is empty.
    rows = ok('chief', 'GET', '/rest/v1/review_committee?track=eq.master_eng&committee_role=eq.reviewer')
    for row in rows:
        ok('cochair', 'PATCH', '/rest/v1/review_committee?id=eq.' + row['id'], {'active': False})
    fresh(PAGES['cochair'])
    expect(PAGES['cochair'].locator('#submission-chair-links')).to_be_visible()
    open_desk(PAGES['cochair'], pid, 'review')
    expect(PAGES['cochair'].locator('#chair-assignment-submit')).to_be_disabled()
    expect(PAGES['cochair'].locator('#chair-roster-link')).to_be_visible()
    PAGES['cochair'].locator('#chair-roster-link').click()
    expect(PAGES['cochair'].locator('#chair-committee-tab')).to_be_focused()
    PAGES['cochair'].get_by_role('button', name='심사위원 추가').click()
    expect(PAGES['cochair'].locator('#committee-role option[value=associate_editor]')).to_be_disabled()
    PAGES['cochair'].get_by_role('button', name='취소', exact=True).click()
    params = {'p_paper_id': pid, 'p_reviewer_id': ACTORS['reviewer1']['id']}
    denied('cochair', 'POST', '/rest/v1/rpc/chair_assign_reviewer', params)
    denied('programchair', 'POST', '/rest/v1/rpc/chair_assign_reviewer', {**params, 'p_reviewer_id': ACTORS['outsider']['id']})
    denied('cochair', 'POST', '/rest/v1/review_committee', {
        'edition_year': 2026, 'track': 'master_eng', 'committee_role': 'associate_editor',
        'display_name': 'Unauthorized decision grant', 'email': ACTORS['outsider']['email']})
    for row in rows:
        ok('programchair', 'PATCH', '/rest/v1/review_committee?id=eq.' + row['id'], {'active': True})
    assign(pid, 'cochair')
    current = paper(pid)
    rid = next(row['id'] for row in current['reviews'] if row['reviewer_id'] == ACTORS['reviewer1']['id'])
    link = '/submission.html#review=' + rid
    fresh(PAGES['outsider'], link)
    expect(PAGES['outsider'].locator('#message')).to_contain_text('이 심사 배정을 열 수 없습니다')
    expect(PAGES['outsider'].locator('#review-form')).to_be_hidden()
    guest = browser.new_context(viewport={'width': 1360, 'height': 1000}, service_workers='block')
    guest.route('**/*', local_only)
    entry = guest.new_page()
    fresh(entry, link)
    expect(entry.locator('#reviewer-guide ol')).to_be_visible()
    expect(entry.locator('#review-form')).to_be_hidden()
    entry.locator('#auth-panel').screenshot(path=str(OUT / 'reviewer-login.png'))
    entry.locator('#email-auth-form [data-auth-mode=signup]').click()
    expect(entry.locator('#signup-password-help')).to_contain_text('10자 이상')
    entry.locator('#auth-panel').screenshot(path=str(OUT / 'reviewer-signup.png'))
    entry.fill('#signup-password', PASSWORD[:9])
    assert entry.locator('#signup-password').evaluate('el => el.validity.tooShort')
    entry.fill('#signup-password', PASSWORD[:10])
    assert entry.locator('#signup-password').evaluate('el => el.validity.valid')
    entry.locator('#signup-form [data-auth-mode=login]').first.click()
    entry.fill('#auth-email', ACTORS['reviewer1']['email'])
    entry.fill('#auth-password', PASSWORD)
    entry.click('#email-auth-form button[type=submit]')
    expect(entry.locator('#review-id')).to_have_value(rid)
    expect(entry.locator('#review-due')).to_contain_text('1차 심사 마감')
    expect(entry.locator('#review-file-links')).to_be_visible()
    for width in [1360, 390]:
        entry.set_viewport_size({'width': width, 'height': 1400})
        entry.locator('#review-form').evaluate("el => el.scrollIntoView({behavior:'instant', block:'center'})")
        assert entry.evaluate('document.documentElement.scrollWidth <= innerWidth')
        entry.locator('#review-form').screenshot(path=str(OUT / f'reviewer-input-{width}.png'))
    guest.close()
    record('reviewer-signup-guide-deep-link-after-login-and-wrong-account-denial')
    denied('programchair', 'POST', '/rest/v1/rpc/chair_assign_reviewer', {
        **params, 'p_reviewer_id': ACTORS['outsider']['id'],
        'p_replace_review_id': current['reviews'][0]['id'], 'p_reason': '교체 후보는 다른 분야만 등록했습니다.'})
    assert paper(pid)['reviews'] == current['reviews']
    denied('cochair', 'PATCH', f'/rest/v1/papers?id=eq.{pid}', {'title': 'FORGED TITLE'})
    open_desk(PAGES['cochair'], pid, 'decision')
    expect(PAGES['cochair'].locator('#chair-decision-form')).to_be_hidden()
    PAGES['cochair'].locator('#chair-review-tab').click()
    for width in [1440, 390]:
        PAGES['cochair'].set_viewport_size({'width': width, 'height': 1000})
        assert PAGES['cochair'].evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Review assignment overflow'
    record('verified-committee-roles-empty-pool-field-gate-and-atomic-replacement-denial')
    # Reviewer access must not turn a different-field AE desk into an editorial desk.
    assert ok('reviewer2', 'GET', f'/rest/v1/papers?id=eq.{pid}')
    fresh(PAGES['reviewer2'], '/chair.html')
    expect(PAGES['reviewer2'].locator('#chair-committee-tab')).to_be_hidden()
    expect(PAGES['reviewer2'].locator(f'[data-open="{pid}"]')).to_have_count(0)
    expect(PAGES['reviewer2'].locator('#chair-track-filter option[value=master_eng]')).to_have_count(0)
    denied('reviewer1', 'POST', '/rest/v1/rpc/chair_publish_decision', snapshot(pid))
    denied('reviewer1', 'POST', '/rest/v1/rpc/chair_publish_decision', {**snapshot(pid), 'p_exception_reason': '위조 예외 판정 사유'})
    assert ok('author', 'POST', '/rest/v1/rpc/author_review_feedback', {'p_id': pid}) == []
    open_desk(PAGES['reviewer1'], pid, 'review')
    expect(PAGES['reviewer1'].locator('#chair-assignment-form')).to_be_hidden()
    PAGES['reviewer1'].locator('#chair-decision-tab').click()
    expect(PAGES['reviewer1'].locator('#chair-decision-submit')).to_be_disabled()
    record('field-scope-and-write-boundaries-and-incomplete-decision-denials')
    review('reviewer1', pid, 'revise')
    stale = snapshot(pid)
    review('reviewer2', pid, 'accept')
    denied('reviewer2', 'POST', '/rest/v1/rpc/chair_publish_decision', snapshot(pid))
    denied('reviewer1', 'POST', '/rest/v1/rpc/chair_publish_decision', stale)
    assert ok('author', 'POST', '/rest/v1/rpc/author_review_feedback', {'p_id': pid}) == []
    denied('cochair', 'POST', '/rest/v1/rpc/chair_publish_decision', snapshot(pid))
    publish('programchair', pid, 'revision')
    code, error = request('author', 'PATCH', '/rest/v1/papers?id=eq.' + pid, {'status': 'submitted'})
    assert code == 400 and 'A new revision manuscript is required' in error
    assert paper(pid)['status'] == 'revision'
    status, removed = request('author', 'DELETE', '/storage/v1/object/paper-pdfs', {'prefixes': [original['storage_path']]})
    assert status >= 400 or removed == []
    assert ok('author', 'GET', original_path) == original_bytes
    assert {r['kind'] for r in ok('cochair', 'POST', '/rest/v1/rpc/review_email_status', {'p_id': pid})} == {'reviewer_assignment'}
    feedback = ok('author', 'POST', '/rest/v1/rpc/author_review_feedback', {'p_id': pid})
    assert len(feedback) == 2 and all(set(r) == {'recommendation', 'comments'} for r in feedback)
    assert ok('outsider', 'POST', '/rest/v1/rpc/author_review_feedback', {'p_id': pid}) == []
    author = PAGES['author']
    fresh(author)
    expect(author.locator('#workspace-next-text')).to_contain_text('수정 요청 원고 1편')
    author.locator('[data-workspace-filter=revision]').click()
    expect(author.locator('#author-filter')).to_have_value('revision')
    expect(author.locator('#my-papers .paper-steps [aria-current=step]')).to_have_text('판정')
    author.locator(f'[data-action=author][data-id="{pid}"]').click()
    expect(author.locator('#author-followup-guide')).to_be_visible()
    expect(author.locator('#author-followup-guide')).to_contain_text('최초 제출 파일과 이전 버전')
    expect(author.locator('#author-review-feedback')).to_contain_text('합성 심사의견')
    expect(author.locator('#author-review-feedback')).to_contain_text('새 HWPX 또는 PDF')
    expect(author.locator('#author-review-feedback')).to_contain_text('최초 제출 파일과 이전 버전은 보존')
    expect(author.locator('#paper-file-links')).to_contain_text('투고·수정본 v1')
    expect(author.locator('[data-save=submitted]')).to_have_text('수정본 재제출')
    overwrite = author.request.put(API + '/storage/v1/object/paper-pdfs/' + original['storage_path'],
                                   headers={'apikey': KEY, 'Authorization': 'Bearer ' + TOKENS['author'],
                                            'Content-Type': 'application/pdf', 'x-upsert': 'true'},
                                   data=(OUT / 'revision.pdf').read_bytes())
    assert overwrite.status >= 400
    for width in [1440, 390]:
        author.set_viewport_size({'width': width, 'height': 1000})
        assert author.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Author revision overflow'
        author.locator('#author-review-feedback').screenshot(path=str(OUT / f'author-revision-{width}.png'))
    author.set_viewport_size({'width': 1440, 'height': 1000})
    author.locator('[data-save=submitted]').click()
    expect(author.locator('#message')).to_contain_text('수정한 HWPX 또는 PDF 파일을 선택')
    author.locator('#paper-file').set_input_files({'name': 'invalid.hwpx', 'mimeType': 'application/zip', 'buffer': b'bad'})
    author.locator('[data-save=submitted]').click()
    expect(author.locator('#message')).to_contain_text('재제출되지 않았습니다')
    assert paper(pid)['status'] == 'revision' and paper(pid)['paper_files'] == [original]
    assert ok('author', 'GET', original_path) == original_bytes
    author.locator('#paper-file').set_input_files(str(OUT / 'revision.pdf'))
    author.locator('[data-save=submitted]').click()
    expect(author.locator('#message')).to_contain_text('수정한 원고가 제출되었습니다')
    resubmitted = paper(pid)
    assert resubmitted['status'] == 'under_review'
    current = [r for r in resubmitted['reviews'] if r['manuscript_submitted_at'] == resubmitted['submitted_at']]
    assert {r['reviewer_id'] for r in current} == {ACTORS[role]['id'] for role in ['reviewer1', 'reviewer2']}
    assert all(r['review_state'] == 'assigned' for r in current)
    assert sum(r['review_state'] == 'submitted' for r in resubmitted['reviews']) == 2
    revised_files = sorted(resubmitted['paper_files'], key=lambda file: file['version'])
    assert revised_files[0] == original and revised_files[1]['version'] == 2
    revised_path = '/storage/v1/object/authenticated/paper-pdfs/' + revised_files[1]['storage_path']
    assert ok('author', 'GET', revised_path) == (OUT / 'revision.pdf').read_bytes()
    assert ok('reviewer1', 'GET', revised_path) == (OUT / 'revision.pdf').read_bytes()
    assert ok('author', 'GET', original_path) == original_bytes
    assert ok('author', 'POST', '/rest/v1/rpc/author_review_feedback', {'p_id': pid}) == []
    # Accelerate the deadline only in a rolled-back local transaction. Previous
    # submitted versions must never receive a reminder, nor may CCs be copied.
    sql = """
      begin;
      select pg_advisory_xact_lock(6182741301);
      update public.conference_settings set review_deadline=now()-interval '1 day',
        re_review_deadline=now()+interval '24 hours' where edition_year=2026;
      select app_private.enqueue_review_reminders();
      do $check$ begin
        assert (select count(*)=2 and bool_and(payload->>'reReview'='true'
            and payload->>'reminderDays'='1' and not (payload ? 'cc'))
          from app_private.review_email_outbox where kind='review_reminder');
        update public.conference_settings set re_review_deadline=null where edition_year=2026;
        assert not exists(select 1 from app_private.due_review_reminders);
      end $check$;
      rollback;
    """
    subprocess.run(['docker', 'exec', '-i', 'supabase_db_' + META['project'], 'psql', '-U', 'postgres',
                    '-v', 'ON_ERROR_STOP=1', '-q'], input=sql, text=True, check=True)
    fresh(PAGES['reviewer1'], link)
    expect(PAGES['reviewer1'].locator('#review-form')).to_be_hidden()
    latest = next(r['id'] for r in current if r['reviewer_id'] == ACTORS['reviewer1']['id'])
    fresh(PAGES['reviewer1'], '/submission.html#review=' + latest)
    expect(PAGES['reviewer1'].locator('#review-id')).to_have_value(latest)
    expect(PAGES['reviewer1'].locator('#review-due')).to_contain_text('수정본 재심 마감')
    PAGES['reviewer1'].set_viewport_size({'width': 1440, 'height': 1400})
    PAGES['reviewer1'].locator('#review-form').evaluate("el => el.scrollIntoView({behavior:'instant', block:'center'})")
    PAGES['reviewer1'].locator('#review-form').screenshot(path=str(OUT / 'reviewer-revised.png'))
    record('revision-notification-anonymous-feedback-resubmit-and-automatic-review-assignment')
    review('reviewer1', pid, 'accept', revised=True)
    review('reviewer2', pid, 'accept', revised=True)
    publish('reviewer1', pid, 'accepted')
    assert len(paper(pid)['reviews']) == 4
    assert len(ok('author', 'POST', '/rest/v1/rpc/author_review_feedback', {'p_id': pid})) == 2
    fresh(author)
    author.locator(f'[data-action=author][data-id="{pid}"]').click()
    expect(author.locator('#author-review-feedback')).to_contain_text('최종본 PDF')
    expect(author.locator('#final-status')).to_contain_text('현재 최종본 제출이 닫혀 있습니다')
    expect(author.locator('#final-file')).to_be_disabled()
    ok('chief', 'PATCH', '/rest/v1/conference_settings?edition_year=eq.2026', {'final_uploads_open': True, 'final_deadline': None})
    fresh(author)
    author.locator(f'[data-action=author][data-id="{pid}"]').click()
    expect(author.get_by_role('link', name='최종본 첨부로 이동')).to_be_visible()
    author.locator('#final-file').set_input_files(str(OUT / 'final.pdf'))
    author.locator('#final-submit').click()
    expect(author.locator('#message')).to_contain_text('최종 PDF를 업로드했습니다')
    for width in [390, 600]:
        author.set_viewport_size({'width': width, 'height': 1000})
        consent = author.locator('#consent-fieldset')
        assert author.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Publication consent overflow'
        for choice in consent.get_by_role('radio').all():
            label = choice.locator('..').locator('span')
            expect(label).to_be_visible()
            assert choice.bounding_box()['width'] <= 24 and label.bounding_box()['width'] >= 140
        consent.get_by_role('radio', name='자료집 수록·공개에 동의하지 않습니다').check()
        consent.screenshot(path=str(OUT / f'author-publication-consent-{width}.png'))
    author.set_viewport_size({'width': 1440, 'height': 1000})
    expect(author.locator('#paper-file-links')).to_contain_text('최종본 v3')
    expect(author.locator('#paper-file-links')).to_contain_text('투고·수정본 v1')
    final = next(file for file in paper(pid)['paper_files'] if file['file_stage'] == 'final')
    assert ok('author', 'GET', '/storage/v1/object/authenticated/paper-pdfs/' + final['storage_path']) == (OUT / 'final.pdf').read_bytes()
    assert ok('author', 'GET', revised_path) == (OUT / 'revision.pdf').read_bytes()
    assert ok('author', 'GET', original_path) == original_bytes
    record('author-final-instructions-mobile-publication-consent-and-all-three-file-versions-preserved')
    editor = PAGES['reviewer1']
    for width in [1440, 390]:
        editor.set_viewport_size({'width': width, 'height': 1000})
        assert editor.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Editor overflow'
        editor.screenshot(path=str(OUT / f'editor-accepted-{width}.png'), full_page=True)
    record('new-manuscript-two-new-reviews-AE-accept-and-history')
    late_entry = '/rest/v1/review_committee?email=eq.reviewer2@example.test&track=eq.industry_joint&committee_role=eq.reviewer'
    assert ok('chief', 'GET', late_entry)[0]['user_id'] is None
    rejected = submit('industry_joint')
    assign(rejected)
    assert ok('chief', 'GET', late_entry)[0]['user_id'] == ACTORS['reviewer2']['id']
    review('reviewer1', rejected, 'reject')
    review('reviewer2', rejected, 'reject')
    publish('reviewer2', rejected, 'rejected')
    record('second-field-AE-and-reject-path')
    # Smart summaries, real filters, preserved keyboard focus, and truthful progress.
    fresh(author)
    expect(author.locator('[data-workspace-filter=all] strong')).to_contain_text('2')
    author.locator('[data-tab=author]').focus()
    author.keyboard.press('ArrowRight')
    expect(author.locator('[data-tab=profile]')).to_be_focused()
    expect(author.locator('#tab-profile')).to_be_visible()
    author.keyboard.press('Home')
    expect(author.locator('[data-tab=author]')).to_be_focused()
    expect(author.locator('[data-tab=profile]')).to_have_attribute('tabindex', '-1')
    author.locator('#author-search').fill(pid[:8])
    expect(author.locator('#my-papers .paper-card')).to_have_count(1)
    author.locator('#author-filter').select_option('rejected')
    expect(author.locator('#my-papers')).to_contain_text('검색 조건에 맞는 원고가 없습니다')
    author.locator('[data-reset-list=author]').click()
    expect(author.locator('#my-papers .paper-card')).to_have_count(2)
    expect(author.locator('#author-search')).to_be_focused()
    for width in [1440, 390]:
        author.set_viewport_size({'width': width, 'height': 1000})
        assert author.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Author overflow'
        author.screenshot(path=str(OUT / f'author-workspace-{width}.png'), full_page=True)
    author.set_viewport_size({'width': 1440, 'height': 1000})
    fresh(chief, '/chair.html')
    chief.locator('#chair-program-tab').click()
    expect(program.get_by_role('progressbar', name='구두 채택 목표')).to_have_attribute('value', '1')
    expect(program.get_by_role('progressbar', name='구두 채택 목표')).to_have_attribute('max', '20')
    expect(program.locator('.chair-program-sessions > div').filter(has_text='구두 1').locator('dd')).to_have_text('1편')
    expect(program.get_by_role('row').filter(has_text='전문기술석사 (공학 분야)').locator('td')).to_have_text(['1', '1'])
    chief.locator('#chair-list-tab').click()
    chief.locator('#chair-track-filter').select_option('master_eng')
    chief.locator('#chair-dashboard-tab').click()
    expect(chief.locator('[data-filter=all] strong')).to_have_text('1')
    chief.locator('#chair-list-tab').click()
    chief.locator('#chair-search').fill('NO MATCH SYNTHETIC FILTER')
    expect(chief.locator('#chair-empty')).to_be_visible()
    chief.locator('#chair-reset-filters').click()
    expect(chief.locator('#chair-rows tr')).to_have_count(2)
    chief.locator('#chair-dashboard-tab').click()
    chief.locator('#chair-priority-action').click()
    expect(chief.locator('#chair-list-tab')).to_have_attribute('aria-selected', 'true')
    chief.locator('#chair-dashboard-tab').click()
    chief.locator('[data-filter=accepted]').click()
    expect(chief.locator('#chair-search')).to_be_focused()
    expect(chief.locator('#chair-status-filter')).to_have_value('accepted')
    expect(chief.locator('#chair-rows progress')).to_have_attribute('value','2')
    chief.locator(f'[data-open="{pid}"]').click()
    expect(chief.locator('#chair-next-step')).to_contain_text('채택 원고')
    for width in [1440, 390]:
        chief.set_viewport_size({'width': width, 'height': 1000})
        titles = set()
        for name in ['manuscript', 'review', 'decision', 'email']:
            tab = chief.locator(f'#chair-{name}-tab')
            tab.click()
            expect(tab).to_have_attribute('aria-selected', 'true')
            panel = chief.get_by_role('tabpanel')
            expect(panel).to_have_count(1)
            titles.add(panel.locator('.chair-view-heading h3').evaluate('(el) => [getComputedStyle(el).fontSize, getComputedStyle(el).fontWeight].join()'))
            assert chief.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Chair detail tab overflow'
        assert len(titles) == 1
        chief.locator('#chair-decision-tab').click()
        chief.locator('#chair-detail').screenshot(path=str(OUT / f'chair-detail-tabs-{width}.png'))
    chief.locator('#chair-back').click()
    expect(chief.locator(f'[data-open="{pid}"]')).to_be_focused()
    chief.locator('#chair-reset-filters').click()
    chief.locator('#chair-dashboard-tab').click()
    for width in [1440, 390]:
        chief.set_viewport_size({'width': width, 'height': 1000})
        assert chief.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Chair overview overflow'
        chief.screenshot(path=str(OUT / f'chair-overview-{width}.png'), full_page=True)
    record('smart-summary-search-empty-reset-field-counts-tab-keyboard-progress-focus-mobile')
    ok('chief', 'PATCH', f'/rest/v1/papers?id=eq.{pid}', {'owner_id': ACTORS['reviewer1']['id']})
    fresh(PAGES['reviewer1'], '/chair.html')
    expect(PAGES['reviewer1'].locator(f'[data-open="{pid}"]')).to_have_count(0)
    ok('chief', 'PATCH', f'/rest/v1/papers?id=eq.{pid}', {'owner_id': ACTORS['author']['id']})
    # A field editor whose email is a coauthor has no editorial privilege.
    sql = "insert into public.paper_authors(paper_id,sort_order,full_name,affiliation,email) values ('" + rejected + "',2,'합성 AE 공동저자','합성 기관','" + ACTORS['reviewer2']['email'] + "');"
    subprocess.run(['docker', 'exec', '-i', 'supabase_db_' + META['project'], 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], input=sql, text=True, check=True)
    denied('reviewer2', 'POST', '/rest/v1/rpc/chair_publish_decision', snapshot(rejected, 'accepted'))
    fresh(PAGES['reviewer2'], '/chair.html')
    expect(PAGES['reviewer2'].locator(f'[data-open="{rejected}"]')).to_have_count(0)
    record('dual-role-editor-field-owner-coauthor-scope-with-reviewer-access-preserved')
    roster = ok('chief', 'GET', '/rest/v1/review_committee?committee_role=eq.associate_editor&track=eq.master_eng')[0]
    ok('chief', 'PATCH', '/rest/v1/review_committee?id=eq.' + roster['id'], {'active': False})
    denied('reviewer1', 'POST', '/rest/v1/rpc/chair_publish_decision', snapshot(pid))
    denied(None, 'GET', '/rest/v1/review_committee')
    verify_admin_roster(pid)
    verify_draft_withdrawal(author)
    assert not RESULT['browser_errors'], RESULT['browser_errors']
    assert not RESULT['blocked_requests'], RESULT['blocked_requests']
    record('coauthor-conflict-role-revocation-anonymous-denial-no-production-requests')


server = None
try:
    count = subprocess.run(['docker', 'exec', 'supabase_db_' + META['project'], 'psql', '-U', 'postgres', '-Atc', 'select count(*) from auth.users'], capture_output=True, text=True, check=True)
    assert count.stdout.strip() == '0', 'Use an empty disposable test environment'
    pending_roster = '''
        insert into public.review_committee (edition_year, track, committee_role, display_name, email)
        values (2026, 'industry_joint', 'reviewer', '가입 대기 심사위원', 'reviewer2@example.test');
    '''
    subprocess.run(['docker', 'exec', '-i', 'supabase_db_' + META['project'], 'psql', '-U', 'postgres',
                    '-v', 'ON_ERROR_STOP=1', '-q'], input=pending_roster, text=True, check=True)
    for role in ['chief', 'cochair', 'programchair', 'author', 'reviewer1', 'reviewer2', 'outsider']:
        email = role + '@example.test'
        code, user = request(None, 'POST', '/auth/v1/admin/users', {'email': email, 'password': PASSWORD, 'email_confirm': True}, admin=True)
        assert code in (200, 201), (role, code)
        ACTORS[role] = {'id': user['id'], 'email': email}
    chief_id = ACTORS['chief']['id']
    sql = f"insert into public.staff_roles(user_id, role) values ('{chief_id}', 'chair');"
    for role, appointment in [('cochair', 'co_chair'), ('programchair', 'program_chair')]:
        sql += ("insert into app_private.conference_staff (user_id, edition_year, staff_role, granted_by, expires_at) "
                f"values ('{ACTORS[role]['id']}', 2026, '{appointment}', '{chief_id}', now() + interval '1 day');")
    subprocess.run(['docker', 'exec', '-i', 'supabase_db_' + META['project'], 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], input=sql, text=True, check=True)
    for filename, stamp in [('synthetic.pdf', 'ORIGINAL'), ('revision.pdf', 'REVISION'), ('final.pdf', 'FINAL')]:
        with pymupdf.open() as doc:
            doc.new_page().insert_text((60, 70), f'SYNTHETIC EDITORIAL TEST ONLY. {stamp}.')
            doc.save(OUT / filename)
    env = {k: v for k, v in os.environ.items() if not k.startswith(('SUPABASE_', 'PG', 'S3_', 'OPENAI_'))}
    env.update(SUPABASE_URL=API, SUPABASE_PUBLISHABLE_KEY=KEY, NAVER_OAUTH_ENABLED='false')
    with (OUT / 'editorial-server.log').open('w') as log:
        server = subprocess.Popen(['node', 'node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '8786'], cwd=ROOT / 'site', env=env, stdout=log, stderr=log)
        for _ in range(60):
            try:
                with urllib.request.urlopen(BASE + '/api/config', timeout=1) as response:
                    assert json.load(response)['url'] == API
                break
            except (urllib.error.URLError, TimeoutError):
                time.sleep(.2)
        else:
            raise RuntimeError('Local app did not start')
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            try:
                flow(browser)
            except Exception as error:
                RESULT['original_failure'] = str(error)
                print('Failure: ' + str(error).split('\n')[0], flush=True)
                for role, page in PAGES.items():
                    try:
                        page.screenshot(path=str(OUT / ('failure-' + role + '.png')), full_page=True, timeout=2000)
                    except Exception:
                        pass
                raise
            finally:
                browser.close()
    RESULT['status'] = 'PASS'
except Exception as error:
    RESULT.update(status='FAIL', failure=str(error))
    raise
finally:
    if server:
        server.terminate()
        server.wait(timeout=15)
    (OUT / 'editorial-results.json').write_text(json.dumps(RESULT, ensure_ascii=False, indent=2))
