#!/bin/sh
# The tunnel credential directory is private on the host. Copy it once as root
# into a Linux volume owned by cloudflared; never make host files world-readable.
set -eu
umask 077
test -s /source/config.yml
mkdir -p /output/creds
cp /source/config.yml /output/config.yml.tmp
chmod 0600 /output/config.yml.tmp
mv /output/config.yml.tmp /output/config.yml
found=0
for file in /source/creds/*.json; do
  test -s "$file" || continue
  found=1
  name=${file##*/}
  cp "$file" "/output/creds/.$name.tmp"
  chmod 0600 "/output/creds/.$name.tmp"
  mv "/output/creds/.$name.tmp" "/output/creds/$name"
done
test "$found" -eq 1
for file in /output/creds/*.json; do
  test -f "$file" || continue
  name=${file##*/}
  if [ ! -f "/source/creds/$name" ]; then rm -f "$file"; fi
done
chown -R 65532:65532 /output
chmod 0700 /output /output/creds
