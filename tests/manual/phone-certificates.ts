import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function prepareCertificates(directory: string, host: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const file = (name: string) => path.join(directory, name);
  const openssl = (args: string[]) => execFileSync('openssl', args, { stdio: 'pipe' });
  const ca = file('ca.pem');
  const caKey = file('ca.key');
  if (existsSync(ca) !== existsSync(caKey)) {
    throw new Error('Incomplete phone-test CA; recover it or remove the private test directory explicitly');
  }
  if (!existsSync(ca)) {
    writeFileSync(file('ca.cnf'), `[req]
distinguished_name=dn
x509_extensions=ca
prompt=no
[dn]
CN=TripPocket iPhone Test
[ca]
basicConstraints=critical,CA:true,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
`, { mode: 0o600 });
    openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '30',
      '-config', file('ca.cnf'), '-keyout', caKey, '-out', ca]);
    chmodSync(caKey, 0o600);
  }
  const key = file('server.key');
  const cert = file('server.pem');
  let valid = false;
  if (existsSync(key) && existsSync(cert)) {
    try {
      openssl(['verify', '-CAfile', ca, '-verify_ip', host, '-purpose', 'sslserver', cert]);
      openssl(['x509', '-in', cert, '-checkend', '3600', '-noout']);
      valid = true;
    } catch { /* Reissue a leaf when the LAN address changes or it expires. */ }
  }
  if (!valid) {
    writeFileSync(file('server.cnf'), `[req]
distinguished_name=dn
prompt=no
[dn]
CN=${host}
[server]
basicConstraints=critical,CA:false
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:${host}
`, { mode: 0o600 });
    openssl(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256',
      '-config', file('server.cnf'), '-keyout', key, '-out', file('server.csr')]);
    chmodSync(key, 0o600);
    openssl(['x509', '-req', '-in', file('server.csr'), '-CA', ca, '-CAkey', caKey,
      '-CAcreateserial', '-sha256', '-days', '7', '-extfile', file('server.cnf'),
      '-extensions', 'server', '-out', cert]);
  }
  // Export only the PUBLIC root certificate for installation on the phone.
  const download = file('TripPocket-iPhone-Test.cer');
  openssl(['x509', '-in', ca, '-outform', 'DER', '-out', download]);
  chmodSync(download, 0o644);
  return { key: readFileSync(key), cert: readFileSync(cert), download };
}
