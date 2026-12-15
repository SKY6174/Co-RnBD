"""Use a disposable local project. No hosted credentials or external mail.
python3 scripts/prepare-lifecycle-env.py --output /tmp/co-rnbd-mail --email-confirmations
python3 scripts/verify-email-confirmation.py /tmp/co-rnbd-mail
"""
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

env = Path(sys.argv[1])
project = json.loads((env / 'environment.json').read_text())['project']
config = json.loads((env / '.env.local-status.json').read_text())
api = 'http://127.0.0.1:55461'
mail = 'http://127.0.0.1:55464/api/v1/'
if config['API_URL'] != api or not re.fullmatch(r'co-rnbd-e2e-[a-z0-9_-]+', project):
    raise SystemExit('Only disposable local projects are supported')


def auth(action, **data):
    key = config['SERVICE_ROLE_KEY' if action == 'invite' else 'ANON_KEY']
    headers = {'Authorization': 'Bearer ' + key, 'apikey': key, 'Content-Type': 'application/json'}
    request = Request(api + '/auth/v1/' + action, data=json.dumps(data).encode(), headers=headers)
    with urlopen(request, timeout=10) as response:
        return json.load(response)


def confirmation(email, kind, count=1):
    for _ in range(30):
        inbox = json.load(urlopen(mail + 'messages?limit=100', timeout=5))
        items = [x for x in inbox['messages'] if x['To'][0]['Address'] == email]
        if len(items) >= count:
            body = json.load(urlopen(mail + 'message/' + items[0]['ID'], timeout=5))['HTML']
            assert '48시간' in body and 'target="_blank"' in body
            assert '/submission.html#auth-' + kind + '=' in body
            return re.search(r'>([0-9]{8})</p>', body)[1]
        time.sleep(0.15)
    raise AssertionError('Missing local mail. Start with --email-confirmations.')


def expect_rejected(email, code):
    try:
        auth('verify', email=email, token=code, type='email')
    except HTTPError as error:
        assert error.code == 403 and json.load(error)['error_code'] == 'otp_expired'
        return
    raise AssertionError('Invalid or used code was accepted')


for minutes in (2879, 2881):
    address = secrets.token_hex(10) + '@example.test'
    auth('signup', email=address, password=secrets.token_urlsafe(24))
    token = confirmation(address, 'signup')
    # Shift only the synthetic signup's timestamp, leaving the system clock untouched.
    sql = (f"update auth.users set confirmation_sent_at=now()-interval '{minutes} minutes' "
           f"where email='{address}' and email_confirmed_at is null returning 1;")
    changed = subprocess.check_output(
        ['docker', 'exec', '-i', 'supabase_db_' + project, 'psql', '-XAtq', '-U', 'postgres',
         '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'], input=sql, text=True)
    assert changed.strip() == '1'
    if minutes < 2880:
        assert auth('verify', email=address, token=token, type='email')['user']['email_confirmed_at']
    expect_rejected(address, token)
print('PASS: 48-hour lifetime and single use')

address = secrets.token_hex(10) + '@example.test'
invited = auth('invite', email=address)
original = confirmation(address, 'invite')
time.sleep(1.1)
auth('resend', email=address, type='signup')
latest = confirmation(address, 'signup', 2)
expect_rejected(address, original)
user = auth('verify', email=address, token=latest, type='email')['user']
assert user['id'] == invited['id'] and user['invited_at'] and user['email_confirmed_at']
print('PASS: invitation resend replaces the code and retains the user')
