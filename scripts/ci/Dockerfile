# Build from stdin. Project files and Git history never enter an image layer.
FROM node:bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node
FROM python:3.13-slim-bookworm@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7 AS python
FROM mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5

# Prefer the pinned runtimes over Playwright's system Node and Python.
COPY --from=node /usr/local/ /usr/local/
COPY --from=python /usr/local/ /usr/local/
ENV PATH="/usr/local/bin:${PATH}" \
    ENV_FILE=/dev/null EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 CI=true
ARG NODE_VERSION
RUN set -eu; \
    ldconfig; \
    test "$(node --version)" = "v${NODE_VERSION}"; \
    npm --version; \
    test "$(python3 --version)" = "Python 3.13.18"; \
    printf '%s\n' \
      'openpyxl==3.1.5 --hash=sha256:5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2' \
      'et-xmlfile==2.0.0 --hash=sha256:7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa' \
      > /tmp/ci-requirements.txt; \
    python3 -m pip install --no-cache-dir --disable-pip-version-check \
      --require-hashes --only-binary=:all: -r /tmp/ci-requirements.txt; \
    rm /tmp/ci-requirements.txt; \
    python3 -c 'import openpyxl; print(openpyxl.__version__)'

RUN set -eu; \
    version=8.30.1; \
    case "$(dpkg --print-architecture)" in \
      amd64) arch=x64; sha=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;; \
      arm64) arch=arm64; sha=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;; \
      *) echo 'Unsupported gitleaks architecture' >&2; exit 1 ;; \
    esac; \
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
      "https://github.com/gitleaks/gitleaks/releases/download/v${version}/gitleaks_${version}_linux_${arch}.tar.gz" \
      -o /tmp/gitleaks.tar.gz; \
    echo "$sha  /tmp/gitleaks.tar.gz" | sha256sum --check; \
    tar -xzf /tmp/gitleaks.tar.gz -C /usr/local/bin gitleaks; \
    rm /tmp/gitleaks.tar.gz; \
    gitleaks version

WORKDIR /work
