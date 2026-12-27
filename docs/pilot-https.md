# Закрытый HTTPS-пилот для 3–4 друзей

Это инструкция по запуску. Домен, внешняя почта, резервирование и доступ с телефонов требуют отдельной настройки и проверки. Вход доступен только приглашённым. Страница входа и статические файлы публичны.

## Выбор хоста и адреса

Пилот запускается в отдельном окружении. Для HomeServer и VPS предусмотрены разные способы подключения.
[Технические предпосылки и оценка ресурсов](home-pilot-budget.md) и
[проверки перед приглашениями](security-review-2026-12-26.md).

Используйте постоянный адрес вида `https://wallet.<ваш-домен>`. Новый адрес создаёт новое хранилище PWA. На Linux нужны Python 3.10+, OpenSSL 3, curl, Docker Engine с Compose ≥ 2.30, systemd, синхронизация часов и SSH по ключу. Проверьте обновления ОС, свободную память и диск, доступ к реестрам образов и отсутствие пересечений подсетей из `deploy/.env.example` с маршрутами хоста и Docker.

| Вариант | Что подготовить |
| --- | --- |
| Ubuntu на HomeServer, `PILOT_EDGE=tunnel` | Отдельный проект `trippocket-pilot`, свои тома, ключи, сети и резервные копии. [Именованный туннель](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/) на собственном домене, исходящий доступ к Cloudflare. Пробросы портов на Windows и роутере не нужны. Проверить запас ресурсов при одновременной работе стенда, автозапуск VM и восстановление после отключения питания. |
| VPS с публичным IP, `PILOT_EDGE=direct` | A-запись прямо на VPS, AAAA только с работающим IPv6, без CDN и других прокси. Разрешить входящие TCP 80/443 в сетевом экране провайдера и на хосте с учётом правил Docker. SSH ограничить адресами оператора. [Caddy получает сертификаты автоматически](https://caddyserver.com/docs/automatic-https) и хранит их в томе `direct_tls`. Адрес клиента берётся из соединения. |

В обоих случаях основной Caddy слушает на сервере `127.0.0.1:8080`. У API и БД нет открытых портов. **Никогда не публиковать LAN-стенд** из `/opt/trippocket-stage`, его порт 8443, тестовые OTP, панели, снимки или ключи. Для пилота используется только `/opt/trippocket`. Команды ниже выполняются в чистом сеансе без настроек Compose от других проектов.

## Пакет с Mac

Из корня проверенного исходного кода на Node 24 выполните команды ниже. Архив содержит экспорт PWA и необходимые для Linux файлы сервера. Сохраните предыдущий архив отдельно. Передайте новый архив на нужный хост по SSH и сверяйте SHA-256 на обеих сторонах.

```sh
npm ci
npm run build:web:pilot
bundle=$(python3 deploy/scripts/package-pilot.py)
shasum -a 256 "$bundle"
scp "$bundle" PILOT_SSH:pilot.tar.gz
```

### Локальная проверка прямого HTTPS

После `npm run build:web:pilot` можно проверить вариант `PILOT_EDGE=direct` до отправки архива. Из корня репозитория запустите `python3 -B deploy/tests/scripts/test-direct-release.py`. Понадобятся локальный Docker с Compose, Python 3 и OpenSSL.

Тест поднимает временный PostgreSQL, API и оба прокси Caddy во внутренних сетях Docker. Порты компьютера остаются закрытыми. Тестовый сертификат действует для `trippocket.test`, доверие к нему задаётся только для клиента внутри контейнера. Тест сверяет файлы офлайн-кеша со сборкой и повторяет проверку после пересоздания внешнего прокси.

После размещения отдельно проверьте публичный DNS, выдачу сертификата, Turnstile, доставку письма и запуск с телефона. Локальная проверка не обращается к почте и Turnstile.

### Отдельные ключи пилота на Mac

При первой установке можно заранее подготовить ключ данных и пароль restic на Mac.
Для существующего пилота используйте исходные файлы. Потеря или замена ключа
данных лишит вас доступа к истории, а без пароля restic нельзя прочитать архив.
Ни один из этих секретов не входит в пакет выпуска.

```sh
(
  set -euC
  umask 077
  base="$HOME/Library/Application Support"
  key="$base/TripPocketKeys/TripPocket-Pilot-v1.bin"
  password="$base/TripPocketPilotRecovery/restic-v1"
  mkdir -p "$base/TripPocketKeys" "$base/TripPocketPilotRecovery"
  test ! -e "$key" && test ! -e "$password" || exit 1
  openssl rand 32 > "$key"
  openssl rand -hex 32 > "$password"
  chmod 400 "$key" "$password"
)
```

Для проверки и сохранения в «Паролях» Apple запускайте из корня проекта
по одной команде. Сверяйте заголовок окна и создавайте отдельную запись
для каждого секрета. У записей домашнего стенда и его архива другие имена.

```sh
swift -D PILOT_MASTER deploy/mac-backup/HomeServerKey.swift
swift -D PILOT_RESTIC deploy/mac-backup/HomeServerKey.swift
```

Проверяйте каждую запись повторным копированием из менеджера и убедитесь,
что она видна на втором устройстве. Суффикс команды `--check-file` проверяет
только локальный файл, а `--test` использует синтетические данные.
При восстановлении ключ данных из «Паролей» декодируется из Base64 в 32 байта.
Пароль restic сохраняется как 64 шестнадцатеричных символа и один перевод строки.

### Установка пакета на Ubuntu

Замените `PILOT_SSH` на проверенное имя сервера. В каталоге загрузки на Ubuntu проверьте `sha256sum pilot.tar.gz`. Следующие команды выполнять под root. Первая установка предполагает, что `/opt/trippocket` ещё не существует.

```sh
mkdir -m 700 /opt/trippocket
tar -xzf pilot.tar.gz -C /opt/trippocket
cd /opt/trippocket/deploy
umask 077
sed -e 's/^COMPOSE_PROJECT_NAME=.*/COMPOSE_PROJECT_NAME=trippocket-pilot/' \
    -e 's/^RESTIC_BACKUP_HOST=.*/RESTIC_BACKUP_HOST=trippocket-pilot/' \
    -e 's/^# PILOT_EDGE=tunnel/PILOT_EDGE=tunnel/' .env.example > .env
```

Если пароль restic подготовлен заранее, передайте оба файла по SSH в закрытый
временный каталог. До генерации остальных секретов установите копию `restic-v1`
в `/opt/trippocket/deploy/secrets/restic_password` с правами 0600, каталог 0700.
Запустите `./scripts/generate-secrets.sh` без флага `--force`. Непустой файл
пароля сохранится. Если пароль создал сам скрипт, сохраните его независимую
копию до первого резервирования.

## До запуска

- В `.env` задайте `PILOT_EDGE`, имя `PUBLIC_HOSTNAME` и совпадающий `PUBLIC_ORIGIN` с HTTPS без пути и конечного слеша. Оставьте служебные пути, подсети и имена образов из шаблона. Значения пишутся буквально, без внешних кавычек. Файл не выполнять через shell. После обновления шаблона сверить изменившиеся поля.
- SMTP требует `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` и подтверждённый `SMTP_FROM` в формате адреса. Для 587 оставить STARTTLS, для 465 указать `SMTP_SECURE=true`. Проверить SPF, DKIM и DMARC по инструкции почтового провайдера. Убедиться, что хост разрешает исходящую почту через выбранный порт.
- Создать Turnstile для точного имени сайта, внести `TURNSTILE_SITE_KEY` и `TURNSTILE_SECRET_KEY`. Действие приложения — `trippocket-otp`. [Тестовые ключи](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) запрещены. Даже прямой HTTPS требует доступности виджета `challenges.cloudflare.com` у участников и серверной проверки Turnstile.
- Для туннеля на доверенном компьютере выполнить `cloudflared tunnel login`, затем `cloudflared tunnel create trippocket-pilot`. Передать только файл `<UUID>.json` в `deploy/secrets/cloudflared/`, права 0600. Оставить сертификат аккаунта на компьютере оператора. Конфигурация создаётся из шаблона с единственным маршрутом на `http://caddy:8080`. Настроить [редирект HTTP → HTTPS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/) для хоста. Не включать принудительное кэширование API, входа, HTML или service worker.
- Для отдельного внешнего restic задать `RESTIC_REPOSITORY=s3:https://хост/бакет` с `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, при необходимости регионом, либо `rest:https://хост/путь` с `RESTIC_REST_USERNAME`, `RESTIC_REST_PASSWORD`. Хранить пароль `secrets/restic_password` и доступ к хранилищу также вне сервера. Не передавать реквизиты в URL.
- Установить подготовленный на Mac `TripPocket-Pilot-v1.bin` как [ключ v1](financial-encryption.md). Если его ещё нет и это первая установка, создать на доверенной машине 32 случайных байта командой `(umask 077; set -C; openssl rand 32 > v1.bin)`. Сохранить проверенную резервную копию отдельно от restic. Перенести по защищённому каналу в закрытый каталог на сервере и подставить путь к файлу в команду ниже. Удалить промежуточные файлы после сверки.

```sh
install -d -m 700 /etc/trippocket-pilot/keys
test ! -e /etc/trippocket-pilot/keys/v1.bin && \
  install -m 400 -o 10001 -g 10001 /защищённый/путь/v1.bin /etc/trippocket-pilot/keys/v1.bin
```

## Первый запуск и восстановление для проверки

Из `/opt/trippocket/deploy`. Команда `check` локально проверяет параметры и экспорт, генерирует служебные файлы. Реальную доставку и доступность провайдеров она не подтверждает. `init` поднимает PostgreSQL, применяет миграции, включает v1 в пустой БД с пробным проходом и лишь затем запускает API и PWA. Публичный вход пока закрыт.

```sh
./scripts/pilot.py check
./scripts/pilot.py init
./scripts/backup-once.sh
./scripts/ops-check.sh
target=trippocket_restore_$(date -u +%Y%m%d%H%M%S)
COMPOSE_PROJECT_NAME=trippocket-pilot TRIPPOCKET_KEY_PATH=/etc/trippocket-pilot/keys/v1.bin \
  ./scripts/restore-from-backup.sh --target "$target" --confirm "RESTORE_$target" --start-api
```

По умолчанию выбирается последний снимок данного хоста с заданным тегом
и путём `/trippocket.dump`. Для проверки конкретной копии добавьте к команде
восстановления `--snapshot ID`, указав полный идентификатор restic или уникальные
первые 8–64 символа. При ошибке после миграций повторяйте проверку в новой базе.
Требуется успешная проверка истории и готовности восстановленного API. Сверить время и идентификатор снимка. Повторить с тестовыми записями владельца и резервным экземпляром ключа до приглашения друзей. Учитывать оставшиеся проверочные БД и срок их хранения.

### Регулярные копии до публикации

После первой проверенной копии можно запустить обслуживание закрытого пилота
из `/opt/trippocket/deploy` в Ubuntu. Для этого достаточно уже работающих
контейнеров с `restart: unless-stopped`. Эти команды не запускают туннель.
Перед установкой убедиться, что одноимённые службы не принадлежат другому
проекту, а `compose.env` задаёт именно `COMPOSE_PROJECT_NAME=trippocket-pilot`.

```bash
systemd-analyze verify systemd/trippocket-{backup,prune-backups,ops-check}.{service,timer}
install -m 644 systemd/trippocket-{backup,prune-backups,ops-check}.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now trippocket-{backup,prune-backups,ops-check}.timer
systemctl start trippocket-ops-check.service
systemctl list-timers 'trippocket-*'
```

Копирование начинается ежедневно в 02:30–02:35 по Москве. Каждый час служба
проверяет доступность БД, API, сертификат БД и свежесть снимка в хранилище
restic. По понедельникам с 07:30 по Москве применяются правила хранения
(по умолчанию 7 дневных и 4 недельных снимка, они могут совпадать) и проверяются
2% данных. При пропуске запуска после включения VM срабатывает `Persistent=true`.
Очередность при одновременном запуске — копия, очистка и проверка.
Подключить [закрытый мониторинг пилота](home-server-monitor.md).

Перед открытием входа отдельно включить очистку просроченных кодов и сессий.

```bash
install -m 644 systemd/trippocket-prune-auth.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now trippocket-prune-auth.timer
```

После публикации дополнительно проверить внешний HTTPS из другой сети.

## Публикация и приёмка

Для туннеля привязать DNS с доверенного компьютера командой `cloudflared tunnel route dns trippocket-pilot <имя-сайта>`. В режиме direct заранее проверить DNS и доступность портов. **Только команда publish запускает внешний вход**. Она требует доступной v1-БД, совпадения сборки, активного Turnstile в конфигурации и успешного ops-check, включая снимок не старше 36 часов. После выпуска сертификата и обновления DNS проверить HTTPS.

```sh
./scripts/pilot.py publish
./scripts/pilot.py verify
./scripts/invite.sh add "$OWNER_EMAIL"
```

- Задать `OWNER_EMAIL` заранее. Получить код по почте и войти с мобильного интернета. Проверить Turnstile, HTTPS, защищённую HttpOnly cookie и отказ в доступе неприглашённому аккаунту. Без согласования не отправлять коды на чужие адреса.
- Установить PWA с Safari и Chrome, дождаться готовности офлайн-кэша. Проверить запись в авиарежиме, синхронизацию после возврата сети и на втором устройстве, разделение двух аккаунтов, экспорт и повторный вход. Проверить доступ после перезапуска хоста и первую плановую копию.
- Объяснить участникам, что сервер обрабатывает данные и защита v1 не является сквозной. Начать с тестовых сумм. По одному добавлять адреса через `./scripts/invite.sh add "$EMAIL"`. Команда `remove` вместо `add` отзывает сессии и коды, сохраняя записи на сервере и локальные копии на устройствах.

## Обновление, откат и перенос

1. Для немедленного отключения выполнить `./scripts/pilot.py close`. Контейнеры БД и API остаются доступны изнутри. Сделать и проверить свежий снимок, сохранить текущий релиз и закрытые настройки. Не применять `down -v`.
2. Распаковать следующий архив в **новый каталог** под `/opt`. Перенести туда `deploy/.env` и `deploy/secrets/` через `cp -a`. Переименовать предыдущий каталог в резервный и новый в `/opt/trippocket`. В новом `deploy/` выполнить `./scripts/pilot.py start`, затем `publish` и `verify`. На время замены исключить пересечение с таймерами. Имя проекта и тома остаются прежними.
3. Для отката одной PWA восстановить каталог `dist-web-pilot` из предыдущего совместимого пакета целиком, повторить `start`, `publish`, `verify`, закрыть и заново открыть все окна PWA. Не очищать данные сайта с неотправленными записями. После миграции БД оставлять совместимый API и исправлять с сохранением новых записей.
4. Для переезда остановить внешний вход на старом хосте, снять финальную копию и проверить [восстановление](self-hosting.md#8-restore-runbook). На новом хосте установить совместимый релиз, сгенерировать служебные секреты и вернуть настройки, прежний `secrets/restic_password` и соответствующий ключ v1. В режиме туннеля перенести и его JSON. Выполнить `check`, пропустить `init`. Выполнить команды ниже **только на новой пустой машине**. Подставить проверенный идентификатор снимка в `SNAPSHOT_ID`. Сверить результаты, выполнить `start`, сменить маршрут и повторить приёмку. Не держать два пишущих сервера одновременно.

```sh
docker compose --env-file compose.env --profile maintenance build migrate backup
docker compose --env-file compose.env up -d --wait postgres
docker compose --env-file compose.env run --rm --no-deps db-setup
COMPOSE_PROJECT_NAME=trippocket-pilot TRIPPOCKET_KEY_PATH=/etc/trippocket-pilot/keys/v1.bin \
  RESTORE_ALLOW_PRODUCTION=YES_I_HAVE_A_VERIFIED_BACKUP \
  ./scripts/restore-from-backup.sh --target trippocket --confirm RESTORE_trippocket \
    --snapshot "${SNAPSHOT_ID:?}" --start-api
```
