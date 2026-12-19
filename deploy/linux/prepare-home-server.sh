#!/usr/bin/env bash
# Ubuntu 24.04 HomeServer preparation. Run individual phases, verify SSH from
# another connection after `ssh`, and retain the Hyper-V console for recovery.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

[[ $EUID -eq 0 ]] || { echo 'Run with sudo.' >&2; exit 1; }
source /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 && $(hostname) == home-server ]] || {
  echo 'Expected the Ubuntu 24.04 home-server VM.' >&2; exit 1;
}

case "${1:-}" in
  storage)
    [[ $(findmnt -no SOURCE /) == /dev/mapper/ubuntu--vg-ubuntu--lv ]]
    [[ $(findmnt -no FSTYPE /) == ext4 ]]
    [[ $(lvs --noheadings -o lv_name ubuntu-vg | xargs) == ubuntu-lv ]]
    [[ $(vgs --noheadings -o pv_count ubuntu-vg | xargs) == 1 ]]
    # Grow only this existing filesystem into already-free VG extents. No
    # repartitioning, formatting, shrinking or physical Windows disk access.
    free_extents=$(vgs --noheadings -o vg_free_count ubuntu-vg | xargs)
    if (( free_extents > 0 )); then
      vgcfgbackup ubuntu-vg
      lvextend --resizefs --extents +100%FREE /dev/ubuntu-vg/ubuntu-lv
    else
      # Recover a previous interrupted LV grow with a still-small filesystem.
      resize2fs /dev/ubuntu-vg/ubuntu-lv
    fi
    df -h /
    ;;
  ssh)
    ssh_config=/etc/ssh/sshd_config.d/00-home-server.conf
    installed_new=0
    /usr/sbin/sshd -t
    temporary=$(mktemp)
    trap 'rm -f "$temporary"' EXIT
    cat > "$temporary" <<'CONFIG'
# Managed by deploy/linux/prepare-home-server.sh
PermitRootLogin no
PubkeyAuthentication yes
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
AllowAgentForwarding no
AllowTcpForwarding no
X11Forwarding no
MaxAuthTries 3
LoginGraceTime 30
CONFIG
    if [[ -e $ssh_config ]]; then
      cmp -s "$temporary" "$ssh_config" || {
        echo 'Existing HomeServer SSH config differs; keep it and review manually.' >&2; exit 1;
      }
    else
      install -o root -g root -m 0644 "$temporary" "$ssh_config"
      installed_new=1
    fi
    validate_ssh() {
      /usr/sbin/sshd -t || return 1
      effective=$(/usr/sbin/sshd -T -C user=serveradmin,host=home-server,addr=127.0.0.1) || return 1
      for setting in 'permitrootlogin no' 'pubkeyauthentication yes' \
        'passwordauthentication no' 'kbdinteractiveauthentication no' \
        'authenticationmethods publickey'; do
        grep -Fxq "$setting" <<< "$effective" || return 1
      done
    }
    if ! validate_ssh; then
      if (( installed_new )); then rm -f "$ssh_config"; fi
      echo 'SSH validation failed; this run did not reload the service.' >&2
      exit 1
    fi
    if ! systemctl reload ssh.service; then
      if (( installed_new )); then
        rm -f "$ssh_config"
        /usr/sbin/sshd -t && systemctl reload ssh.service
      fi
      exit 1
    fi
    echo 'SSH key-only policy loaded. Verify a new connection before proceeding.'
    ;;
  docker)
    # Refuse to remove packages/data belonging to another container runtime.
    for package in docker.io docker-compose docker-compose-v2 docker-doc \
      docker-buildx podman-docker containerd runc; do
      if [[ $(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null || true) == installed ]]; then
        echo "Conflicting package $package exists; no automatic removal." >&2
        exit 1
      fi
    done
    export DEBIAN_FRONTEND=noninteractive
    apt-get -o APT::Update::Error-Mode=any update
    apt-get install -y --no-install-recommends ca-certificates curl gnupg
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    install -d -m 0755 /etc/apt/keyrings
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
      --connect-timeout 30 --max-time 180 --retry 3 \
      https://download.docker.com/linux/ubuntu/gpg -o "$work/docker.asc"
    install -d -m 0700 "$work/gnupg"
    fingerprint=$(gpg --homedir "$work/gnupg" --batch --show-keys --with-colons "$work/docker.asc" \
      | awk -F: '$1 == "fpr" { print $10; exit }')
    [[ $fingerprint == 9DC858229FC7DD38854AE2D88D81803C0EBFCD88 ]] || {
      echo 'Unexpected Docker repository key; nothing trusted.' >&2; exit 1;
    }
    cat > "$work/docker.sources" <<SOURCES
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: noble
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
SOURCES
    if [[ -e /etc/apt/sources.list.d/docker.list ]]; then
      echo 'Existing legacy Docker repository needs manual review.' >&2; exit 1
    fi
    if [[ -e /etc/apt/sources.list.d/docker.sources ]]; then
      cmp -s "$work/docker.sources" /etc/apt/sources.list.d/docker.sources || {
        echo 'Existing Docker source differs; not overwritten.' >&2; exit 1;
      }
    fi
    install -o root -g root -m 0644 "$work/docker.asc" /etc/apt/keyrings/docker.asc
    install -o root -g root -m 0644 "$work/docker.sources" /etc/apt/sources.list.d/docker.sources
    apt-get -o APT::Update::Error-Mode=any update
    apt-get install -y --no-install-recommends docker-ce docker-ce-cli containerd.io \
      docker-buildx-plugin docker-compose-plugin
    cat > "$work/daemon.json" <<'CONFIG'
{
  "log-driver": "local",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "live-restore": true
}
CONFIG
    if [[ -e /etc/docker/daemon.json ]]; then
      cmp -s "$work/daemon.json" /etc/docker/daemon.json || {
        echo 'Existing Docker daemon config differs; not overwritten.' >&2; exit 1;
      }
    fi
    dockerd --validate --config-file "$work/daemon.json"
    install -d -m 0755 /etc/docker
    install -o root -g root -m 0644 "$work/daemon.json" /etc/docker/daemon.json
    systemctl enable --now docker.service containerd.service
    systemctl restart docker.service
    docker version --format '{{.Server.Version}}'
    compose_version=$(docker compose version --short)
    dpkg --compare-versions "${compose_version#v}" ge 2.30.0
    docker compose version
    # Do not add operators to the root-equivalent docker group; use sudo.
    ;;
  *) echo "Usage: $0 {storage|ssh|docker}" >&2; exit 2 ;;
esac
