# Удалённая разработка с Mac

25 декабря 2026 года подключены два устройства личной сети Tailscale.
На Ubuntu работает tp-home, на Mac работает tp-mac. Tailscale не установлен
на Windows. Доступ рассчитан на разработку с этого Mac. iPhone, публикация
TripPocket, Tailscale Serve и Funnel в настройку не входят.

Проверено 25 декабря с Mac через мобильный интернет iPhone. Автоматический
выбор Tailscale, SSH с прежним ключом, администрирование Docker, Grafana,
Kuma и загрузка архива с проверкой 17 снимков прошли успешно. В этой сети
установилось прямое соединение. На других сетях возможен ретранслятор.
Отдельно проверена блокировка TCP 8443 и 5432 со стороны Tailscale.

## Как работать

Из корня проекта открыть SSH командой `ssh -F .local/ssh/config home-server`.
Отдельное окно VPN не требуется. Для явного выбора маршрута есть имена
`home-server-lan` и `home-server-remote`. На сервере используются прежние
права serveradmin и вход по ключу OpenSSH. При обслуживании API обязательно
использовать [инструкцию для защищённого тома](financial-encryption.md#docker-на-linux).

Установленные на Mac конфигурации для панелей и резервных копий тоже выбирают
маршрут автоматически. [Туннель панелей](home-server-monitor.md#панели-на-mac)
поддерживает LaunchAgent local.homeserver.panels. Если туннель перестал
отвечать после смены Wi-Fi, дождаться закрытия старого SSH по таймауту
и автоматического запуска нового соединения. Локальный наблюдатель Mac по-прежнему
проверяет LAN-адрес TripPocket только дома. Мониторинг на Ubuntu работает постоянно.

Для проверки с дачи подключить Mac к другой сети, оставить HomeServer дома.
Выполнить из корня проекта следующие команды.

```sh
ssh -F .local/ssh/config home-server 'hostname; echo "$SSH_CONNECTION"'
"$HOME/Library/Application Support/HomeServer/open.command" --connect
curl --noproxy '*' -fsS http://127.0.0.1:13000/api/health
curl --noproxy '*' -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:13001/dashboard
curl --noproxy '*' -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:13002/
curl --noproxy '*' -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:13002/api/report
/opt/homebrew/bin/python3 -I "$HOME/Library/Application Support/TripPocketBackup/pull.py"
```

Удалённый SSH должен показать home-server и два адреса Tailscale с портом 22
на сервере. Ожидается ответ Grafana со статусом БД ok и HTTP 200 от Kuma.
Для [панели аналитики](../deploy/analytics/README.md) ожидается 200 от
страницы подключения и 401 при запросе данных без авторизации.
Для проверки загрузки [зашифрованной копии](backup-options.md) сверить дату
снимка, количество и успешность чтения репозитория. Доступ с Mac требует
работающей Ubuntu, подключения обоих устройств к интернету и авторизации
Tailscale. Отключённую VM через этот канал запустить нельзя.

## Устройство соединения

- На Mac установлен клиент из Homebrew. Пользовательский LaunchAgent
  `local.homeserver.tailscale` запускает tailscaled после входа в macOS
  в [режиме userspace](https://tailscale.com/docs/concepts/userspace-networking).
  Доступ идёт через ProxyCommand и `tailscale nc` в SSH. Отдельная сетевая
  карта, смена DNS и маршрутизация всего интернета через Ubuntu не нужны.
  Входящие соединения к Mac через Tailscale заблокированы.
- В закрытом каталоге `~/.local/share/homeserver-ts/` лежат состояние клиента,
  сокет ts.sock, проверка домашней сети home-lan и исходные версии трёх
  SSH-конфигураций с расширением .before. Не копировать состояние в Git или
  на другие устройства. Скрипт home-lan сверяет адрес Wi-Fi, шлюз и его
  MAC-адрес. Это подсказка для выбора маршрута. При любом выборе проверяется
  закреплённый ED25519-ключ Ubuntu. У каждой задачи свой SSH-ключ.
- Для получения статуса использовать
  `/opt/homebrew/bin/tailscale --socket="$HOME/.local/share/homeserver-ts/ts.sock" status`.
  Не запускать одновременно второй клиент или службу через brew services.
- На Ubuntu установлен пакет из [официального репозитория](https://pkgs.tailscale.com/stable/).
  Служба tailscaled зависит от home-server-filter.service. Доступ к SSH
  разрешён только с IPv4 этого Mac через [фильтр](../deploy/linux/firewall/README.md).
  Режим netfilter=off оставляет управление правилами фильтру HomeServer.
  Tailscale SSH, маршруты в локальную сеть, выход в интернет через VM,
  изменение DNS и автоматический приём чужих маршрутов отключены.
- Проверить сроки авторизации в консоли Tailscale перед дальней поездкой.
  На момент подключения оба устройства показывали истечение ключей 23 июня
  2027 года. Если Mac потерян, отозвать его в консоли Tailscale и заменить
  ключи OpenSSH. Не отключать проверку ключа сервера при смене адреса.
  Для замены устройства сверить личность узла и его адрес через уже доверенный
  доступ, обновить разрешённый адрес в nftables и проверить вход с новой машины.
