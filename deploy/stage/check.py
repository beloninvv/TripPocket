"""Run on HomeServer from the stage deploy directory. No OTPs or cookies in output."""
import json, subprocess, tempfile, uuid
from pathlib import Path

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
    assert b'/api/otp/request' in call('/login/', 200)
    call('/service-worker.js', 200)
    call('/readyz', 404)
    call('/api/me', 401)
    call('/api/otp/request', 202, {'email':email})
    otp = subprocess.check_output(['docker','compose','--env-file','compose.env','-f','compose.yaml','-f',
        'stage/compose.yaml','exec','-T','api','cat','/tmp/smoke.otp']).decode().strip()
    call('/api/otp/verify', 200, {'email':email,'otp':otp})
    owner = json.loads(call('/api/me', 200))['user']['id']
    call('/api/sync/pull', 409, owner='wrong-owner')
    def pull():
        return json.loads(call('/api/sync/pull?cursor=0', 200, owner=owner))['changes']
    rows = pull()
    version = rows[-1]['version'] if rows else '0'
    value = 'en' if rows and rows[-1]['data']['value']=='ru' else 'ru'
    op = dict(entity='settings',key='language',kind='put',baseVersion=version,
              operationId=str(uuid.uuid4()),data={'value':value})
    for _ in range(2):
        call('/api/sync/push', 200, {'operations':[op]}, owner)
    after = pull()
    assert len(after)==len(rows)+1 and after[-1]['data']==op['data']
    call('/api/sign-out', 204, {}, owner)
    call('/api/me', 401)
    print('Stage HTTPS, OTP, isolation, replay and logout OK')
