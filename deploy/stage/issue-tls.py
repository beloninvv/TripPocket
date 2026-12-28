#!/usr/bin/env python3
"""Issue one private, LAN-only TLS leaf. The CA signing key never goes to disk."""
import argparse
import datetime
import hashlib
import os
from pathlib import Path
import secrets
import subprocess

HOST = '192.168.1.245'


def issue(directory):
    directory.mkdir(mode=0o700, exist_ok=False)

    def openssl(*args, secret=None):
        return subprocess.run(['openssl', *args], input=secret, cwd=directory, check=True,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout

    # No long-lived signing credential. Only the server key is retained.
    ca_key = openssl('genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:3072')
    name = 'TripPocket Test ' + datetime.date.today().isoformat()
    openssl('req', '-new', '-x509', '-key', '/dev/stdin', '-days', '735', '-sha256',
            '-subj', '/CN=' + name, '-out', 'ca.pem',
            '-addext', 'subjectKeyIdentifier=hash',
            '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
            '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
            '-addext', 'extendedKeyUsage=serverAuth', secret=ca_key)
    openssl('req', '-new', '-newkey', 'rsa:3072', '-nodes', '-sha256',
            '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=' + HOST)
    (directory / 'server.ext').write_text(
        'subjectKeyIdentifier=hash\n'
        'authorityKeyIdentifier=keyid:always\n'
        'basicConstraints=critical,CA:FALSE\n'
        'keyUsage=critical,digitalSignature,keyEncipherment\n'
        'extendedKeyUsage=serverAuth\n'
        'subjectAltName=IP:' + HOST + '\n')
    openssl('x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', '/dev/stdin',
            '-set_serial', '0x' + secrets.token_hex(16), '-days', '730', '-sha256',
            '-extfile', 'server.ext', '-out', 'server.pem', secret=ca_key)
    del ca_key
    openssl('verify', '-x509_strict', '-purpose', 'sslserver', '-verify_ip', HOST,
            '-CAfile', 'ca.pem', 'server.pem')
    for f in ('server.ext', 'server.csr'):
        (directory / f).unlink()
    ca = openssl('x509', '-in', 'ca.pem', '-outform', 'DER')
    (directory / 'TripPocket-Test.cer').write_bytes(ca)
    leaf = openssl('x509', '-in', 'server.pem', '-outform', 'DER')
    print(name)
    print('CA SHA256', hashlib.sha256(ca).hexdigest())
    print('TLS SHA256', hashlib.sha256(leaf).hexdigest())
    print(openssl('x509', '-in', 'server.pem', '-noout', '-enddate').decode().strip())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('new_directory', type=Path)
    os.umask(0o077)
    issue(parser.parse_args().new_directory)
