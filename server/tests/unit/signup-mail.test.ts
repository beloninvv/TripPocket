import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { it } from 'node:test';
import { SmtpMailer } from '../../src/auth/mailer.js';

it('sends a separate, plain signup notice only to the owner over loopback SMTP', async () => {
  const deliveries: { targets: string[]; message: string }[] = [];
  const server = createServer(socket => {
    let buffer = '';
    let targets: string[] = [];
    let message: string[] | null = null;
    socket.setEncoding('utf8');
    socket.write('220 local fixture\r\n');
    socket.on('data', chunk => {
      buffer += chunk;
      while (buffer.includes('\r\n')) {
        const at = buffer.indexOf('\r\n');
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        if (message) {
          if (line !== '.') { message.push(line); continue; }
          deliveries.push({ targets, message: message.join('\n') });
          targets = [];
          message = null;
        } else if (line === 'DATA') {
          message = [];
          socket.write('354 go\r\n');
          continue;
        } else if (line.startsWith('RCPT TO:')) {
          targets.push(line.slice('RCPT TO:'.length).trim());
        } else if (line === 'QUIT') {
          socket.end('221 bye\r\n');
          return;
        }
        socket.write('250 OK\r\n');
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const mail = new SmtpMailer({
      host: '127.0.0.1', port: addr.port, requireTls: false, secure: false, rejectUnauthorized: true,
      from: 'TripPocket <login@example.org>', user: null, pass: null, replyTo: null,
      connectionTimeoutMs: 2000, greetingTimeoutMs: 2000, socketTimeoutMs: 2000,
    });
    const address = 'new+member@example.org';
    const owner = 'owner@example.net';
    const id = '86d1f6b3-d8df-41f2-8b30-5888d37c997b';
    await mail.sendOtp({ email: address, otp: '27419365', type: 'sign-in', expiresInSeconds: 300 });
    await mail.sendSignupNotice({ address, recipient: owner, noticeId: id });
    assert.equal(deliveries.length, 2);
    const [code, notice] = deliveries;
    assert.deepEqual(code!.targets, ['<' + address + '>']);
    assert.ok(!code!.message.includes(owner));
    assert.deepEqual(notice!.targets, ['<' + owner + '>']);
    assert.ok(notice!.message.includes('Message-ID: <signup-' + id + '@example.org>'));
    assert.doesNotMatch(notice!.message, /27419365|text\/html|attachment|^cc:|^bcc:/im);
    const [headers, body] = notice!.message.split('\n\n');
    assert.ok(!headers!.includes(address));
    const text = /encoding: base64/i.test(headers!) ? Buffer.from(body!, 'base64').toString() :
      notice!.message.slice(notice!.message.indexOf('\n\n')).replaceAll('=\n', '');
    assert.ok(text.includes(address));
  } finally {
    server.close();
  }
});
