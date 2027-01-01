"""Exercise the author form with installed Windows Edge, or local Playwright --chromium."""
import argparse
from io import BytesIO
from pathlib import Path
import platform
import re
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

from playwright.sync_api import expect, sync_playwright

SITE = Path(__file__).resolve().parents[1] / 'site'
ORIGIN = 'https://submission.test'
# Keep the real portal and conference client. Replace only the third-party SDK.
SDK = """
export function createClient() {
  const user = {id: crypto.randomUUID(), email: 'author@example.test'};
  const edition = {year: 2026, status: 'current', title: 'Test'};
  const db = window.fixture = {
    publicReads: [],
    conference_editions: [edition],
    conference_settings: [
      {edition_year: edition.year - 1, submissions_open: false},
      {edition_year: edition.year, submissions_open: true}
    ],
    profiles: [{user_id: user.id, full_name: '테스트', affiliation: '시험기관', email: user.email}],
    review_committee: [], reviews: [], papers: [], paper_files: [], uploads: [], submissions: []
  };
  return {
    auth: {
      onAuthStateChange() {},
      getSession: () => ({data: {session: {user}}}),
      getUser: () => ({data: {user}})
    },
    rpc(name, args) {
      if (name === 'portal_access') return {data: {user_id: user.id, edition, role: 'member'}};
      if (name !== 'replace_paper_authors') throw Error(name);
      db.authors = args;
      return {data: null};
    },
    storage: {from: () => ({async upload(path, blob, options) {
      const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
      db.uploads.push({path, type: blob.type, contentType: options.contentType, bytes});
      return {data: {path}};
    }})},
    from(name) {
      let data = db[name], patch;
      return {
        get data() { return data; },
        select(columns) {
          if (name === 'conference_editions' || name === 'conference_settings') db.publicReads.push(name);
          if (name === 'conference_editions' && columns.includes('conference_settings(')) {
            data = data.map(row => ({
              ...row,
              conference_settings: window.missingSettings ? null : db.conference_settings.find(s => s.edition_year === row.year)
            }));
          }
          return this;
        },
        order() { return this; }, limit() { return this; },
        insert(row) {
          if (name === 'papers') row = {status: 'draft', ...row};
          db[name].push(row);
          data = [row];
          return this;
        },
        update(values) { patch = values; return this; },
        eq(key, value) { data = data.filter(row => row[key] === value); return this; },
        maybeSingle() {
          if (!db.lostConfirmation) {
            db.lostConfirmation = true;
            return {error: {message:'lost confirmation'}, data:null};
          }
          return {data: data[0] || null};
        },
        single() {
          if (name === 'paper_files' && data[0].storage_path.endsWith('.hwpx')) {
            return {error: {message:'lost insert response'}, status:0};
          }
          if (data.length !== 1) throw Error('Expected one row in ' + name);
          if (patch?.status === 'submitted') {
            db.submissions.push(data[0].id);
            patch.submitted_at = new Date().toISOString();
          }
          return {data: {...Object.assign(data[0], patch)}};
        }
      };
    }
  };
}
"""


def reordered_hwpx():
    output = BytesIO()
    template = SITE / 'public/downloads/co-rnbd-2026-paper-template.hwpx'
    with ZipFile(template) as src, ZipFile(output, 'w', ZIP_DEFLATED) as target:
        for name in sorted(src.namelist(), key=lambda key: key == 'mimetype'):
            target.writestr(name, src.read(name))
    return output.getvalue()


def open_portal(browser, *, missing_settings=False):
    page = browser.new_page(locale='ko-KR', service_workers='block', viewport={'width': 1366, 'height': 730})
    errors, diagnostics = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def serve(route):
        request = route.request
        path = urlsplit(request.url).path
        if not request.url.startswith(ORIGIN + '/'):
            errors.append('Unexpected external request')
            return route.abort()
        if path == '/submission.html':
            html = (SITE / 'content/submission.html').read_text(encoding='utf-8')
            head = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/submission.css">'
            return route.fulfill(content_type='text/html', body=head + html + '<script type="module" src="/legacy/submission.js"></script>')
        if path in ('/styles.css', '/submission.css'):
            return route.fulfill(path=SITE / path[1:], content_type='text/css')
        if path in ('/legacy/submission.js', '/legacy/hwpx.js', '/legacy/conference-client.js'):
            return route.fulfill(path=SITE / 'public' / path[1:], content_type='text/javascript')
        if path == '/vendor/supabase-2.57.0.js':
            return route.fulfill(body=SDK, content_type='text/javascript')
        if path == '/api/config':
            return route.fulfill(json={'url': ORIGIN, 'publishableKey': 'fixture'})
        if path == '/auth/v1/settings':
            return route.fulfill(json={})
        if path == '/api/submission-diagnostics' and request.method == 'POST':
            diagnostics.append(request.post_data_json)
            return route.fulfill(status=204)
        if path != '/favicon.ico':
            errors.append('Unexpected route ' + path)
        return route.abort()

    page.route('**/*', serve)
    if missing_settings:
        page.add_init_script('window.missingSettings = true')
    page.goto(ORIGIN + '/submission.html')
    expect(page.locator('#workspace')).to_be_visible()
    expect(page.locator('#new-paper')).to_be_enabled()
    expected = ['conference_editions'] + (['conference_settings'] if missing_settings else [])
    assert page.evaluate('fixture.publicReads') == expected
    return page, errors, diagnostics


def check_submission(browser, extension, directory):
    page, errors, diagnostics = open_portal(browser)
    page.locator('#new-paper').click(timeout=10000)
    title = page.locator('#paper-title')
    file = page.locator('#paper-file')
    submit = page.locator('[data-save="submitted"]')
    message = page.locator('#message')
    expect(page.locator('#withdraw-draft')).to_be_hidden()
    types = page.locator('#paper-type option').all_text_contents()
    assert len(types) == 4 and all('2~4쪽' in value for value in types)
    for name, minimum, maximum in [('title', 5, 250), ('abstract', 20, 5000)]:
        field = page.locator('#paper-' + name)
        counter = page.locator('#paper-' + name + '-count')
        for count in (0, minimum - 1, minimum, maximum, maximum + 1):
            field.fill('  ' + '가' * count + '  ')
            expect(counter).to_contain_text(f'{count:,} / {maximum:,}자')
            expect(counter).to_have_attribute('data-state', 'valid' if minimum <= count <= maximum else 'invalid')
    title.fill('')
    page.locator('#paper-abstract').fill('일반 저자의 투고 화면을 확인하는 합성 초록입니다.')
    if extension == 'hwpx':
        with page.expect_response('**/api/submission-diagnostics', timeout=5000):
            submit.click()
        expect(title).to_have_attribute('aria-invalid', 'true')
        expect(title).to_be_focused()
        expect(page.locator('#paper-errors')).to_be_visible()
        assert not page.evaluate('fixture.papers.length')
    title.fill('화면 자동 검사 원고')
    if extension == 'hwpx':
        keywords = page.locator('#paper-keywords')
        counter = page.locator('#paper-keywords-count')
        keywords.fill('가, 나, 다, 라, 마, 바')
        expect(counter).to_contain_text('6 / 8개 · 요건 충족')
        keywords.fill('가, 나, 다, 라, 마, 바, 사, 아, 자')
        expect(counter).to_contain_text('1개 줄여 주세요')
        with page.expect_response('**/api/submission-diagnostics', timeout=5000):
            page.locator('[data-save=draft]').click()
        expect(keywords).to_be_focused()
        assert not page.evaluate('fixture.papers.length')
        keywords.fill(', '.join(letter * 50 for letter in '가나다라마바사아'))
        expect(counter).to_contain_text('8 / 8개 · 요건 충족')
        keywords.fill('가' * 51)
        expect(counter).to_contain_text('50자 이하')
        keywords.fill('Test, test')
        expect(counter).to_contain_text('중복')
        keywords.fill('')
        expect(counter).to_contain_text('입력 생략 가능')
        keywords.fill('가, 나, 다, 라, 마, 바, 사, 아')
    draft_id = None
    if extension == 'hwpx':
        file.set_input_files({'name': 'invalid.hwpx', 'mimeType': 'application/octet-stream', 'buffer': b'invalid' * 5})
        with page.expect_response('**/api/submission-diagnostics', timeout=5000):
            submit.click()
        expect(page.locator('#paper-form #message')).to_contain_text('저장')
        expect(page.locator('#withdraw-draft')).to_be_visible()
        expect(message).to_contain_text('제출')
        expect(message).to_be_visible()
        expect(submit).to_be_enabled()
        assert file.evaluate('input => input.files[0].name') == 'invalid.hwpx'
        db = page.evaluate('fixture')
        draft, = db['papers']
        draft_id = draft['id']
        assert draft['status'] == 'draft' and db['authors']['p_paper_id'] == draft_id
        assert not db['uploads'] and not db['paper_files'] and not db['submissions']
        # Simulate a local read failure only on this File, leaving future selections untouched.
        file.evaluate("""input => {
            input.files[0].arrayBuffer = async () => { throw new DOMException('fixture', 'NotReadableError'); };
        }""")
        with page.expect_response('**/api/submission-diagnostics', timeout=5000):
            submit.click()
        expect(message).to_contain_text('읽을 수 없습니다')
        db = page.evaluate('fixture')
        assert db['papers'] == [draft] and not db['submissions'] and not db['paper_files'] and not db['uploads']
        assert diagnostics == [{'stage': 'validation', 'reason': 'title'},
                               {'stage': 'validation', 'reason': 'keywords'},
                               {'stage': 'attachment', 'reason': 'hwpx'}, {'stage': 'attachment', 'reason': 'read'}]
        payload, mime = reordered_hwpx(), 'application/hwp+zip'
    else:
        payload, mime = b'%PDF-1.4\n%%EOF', 'application/pdf'
    path = Path(directory) / ('학술대회 투고 원고.' + extension.upper())
    path.write_bytes(payload)
    file.set_input_files(path)
    print('Browser file type', file.evaluate('input => input.files[0].type') or '(unknown)')
    submit.click()
    if extension == 'hwpx':
        # The file was committed but both the insert response and immediate read-back were lost.
        expect(message).to_contain_text('첨부 저장을 확인하지 못했습니다')
        assert page.evaluate('fixture.lostConfirmation && !fixture.submissions.length')
        submit.click()
    expect(message).to_contain_text('접수번호')
    expect(message).to_be_in_viewport()
    db = page.evaluate('fixture')
    paper, = db['papers']
    uploaded, = db['uploads']
    linked, = db['paper_files']
    assert paper['status'] == 'submitted' and db['submissions'] == [paper['id']]
    assert len(paper['keywords']) == (8 if extension == 'hwpx' else 0)
    assert draft_id is None or draft_id == paper['id']
    assert linked['paper_id'] == paper['id'] and linked['storage_path'] == uploaded['path']
    assert linked['original_name'] == path.name and uploaded['path'].endswith('.' + extension)
    assert uploaded['type'] == uploaded['contentType'] == mime and bytes(uploaded['bytes']) == payload
    expect(message).to_contain_text(paper['id'][:8].upper())
    assert not errors, errors
    page.close()
    print('PASS', extension, 'one paper, one file, one submission and receipt')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--chromium', action='store_true', help='Local check with bundled Chromium')
    local = parser.parse_args().chromium
    with TemporaryDirectory() as directory, sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=None if local else 'msedge')
        probe = browser.new_page()
        probe.route('**/*', lambda route: route.fulfill(body='<!doctype html>', content_type='text/html'))
        probe.goto(ORIGIN)
        ua, system, brands = probe.evaluate('''() => [navigator.userAgent, navigator.platform,
            navigator.userAgentData?.brands.map(entry => entry.brand) || []]''')
        print(platform.system(), browser.version, ua, system, brands)
        assert re.match(r'\d+\.', browser.version)
        if not local:
            assert platform.system() == 'Windows' and system.startswith('Win') and 'Windows NT' in ua
            assert re.search(r'\bEdg/\d+', ua) or 'Microsoft Edge' in brands
        probe.close()
        fallback, errors, _ = open_portal(browser, missing_settings=True)
        assert not errors, errors
        fallback.close()
        print('PASS missing settings recovered with one edition-specific request')
        check_submission(browser, 'hwpx', directory)
        check_submission(browser, 'pdf', directory)
        browser.close()
