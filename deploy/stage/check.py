"""Run on HomeServer from the stage deploy directory. No OTPs or cookies in output."""
import argparse, json, subprocess, tempfile, uuid
from pathlib import Path

if not __debug__:
    raise SystemExit('Run without -O so the checks cannot be skipped')
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--write-smoke', action='store_true', help='also change the synthetic account language')
args = parser.parse_args()
assert Path.cwd() == Path('/opt/trippocket-stage/deploy')
origin = 'https://192.168.1.245:8443'
email = 'smoke@trippocket.test'
with tempfile.TemporaryDirectory() as work:
    jar = work + '/cookies'
    def call(path, expected, data=None, owner=None):
        args = ['curl', '-sS', '--max-time', '12', '--cacert', 'stage-ca.pem',
                '--connect-to', '192.168.1.245:8443:127.0.0.1:8443', '-H', 'Origin: '+origin,
                '-b', jar, '-c', jar, '-w', '%{http_code}', origin + path]
        if owner:
            args += ['-H', 'X-TripPocket-Owner: '+owner]
        if data is not None:
            args += ['-H', 'Content-Type: application/json', '--data-binary', '@-']
        result = subprocess.check_output(args, input=json.dumps(data).encode())
        code = int(result[-3:])
        print(path, code, flush=True)
        assert code == expected, (path, code)
        return result[:-3]
    assert b'<html' in call('/', 200)
    assert b'/login/login.js' in call('/login/', 200)
    assert b'/api/otp/request' in call('/login/login.js', 200)
    call('/service-worker.js', 200)
    auth = json.loads(call('/api/auth-config', 200))
    assert auth['testEnvironment'] is True and auth['registrationOpen'] is False
    assert auth['challengeRequired'] is False and auth['siteKey'] is None
    call('/readyz', 404)
    call('/api/me', 401)
    call('/api/otp/request', 202, {'email':email})
    otp = subprocess.check_output(['bash', 'stage/protected.sh', 'exec', '-T', 'api',
                                   'cat', '/tmp/smoke.otp']).decode().strip()
    call('/api/otp/verify', 200, {'email':email,'otp':otp})
    owner = json.loads(call('/api/me', 200))['user']['id']
    def pull():
        return json.loads(call('/api/sync/pull?cursor=0', 200, owner=owner))['changes']
    try:
        rows = pull()
        assert isinstance(rows, list)
        consent = json.loads(call('/api/metrics/consent', 200, owner=owner))
        assert consent == {'consentId': None, 'since': None}
        enrollment = json.loads(call('/api/metrics/start', 200, {}, owner=owner))
        assert enrollment == {'generation': None, 'since': None, 'registeredAt': None}
        if args.write_smoke:
            call('/api/sync/pull', 409, owner='wrong-owner')
            previous = next((r for r in reversed(rows)
                             if r['entity'] == 'settings' and r['key'] == 'language'), None)
            version = previous['version'] if previous else '0'
            value = 'en' if previous and previous['data'] == {'value': 'ru'} else 'ru'
            op = dict(entity='settings',key='language',kind='put',baseVersion=version,
                      operationId=str(uuid.uuid4()),data={'value':value})
            for _ in range(2):
                call('/api/sync/push', 200, {'operations':[op]}, owner)
            after = pull()
            assert len(after)==len(rows)+1 and after[-1]['data']==op['data']
    finally:
        call('/api/sign-out', 204, {}, owner)
    call('/api/me', 401)
    print('HomeServer HTTPS, OTP, sync read, consent and logout OK')
