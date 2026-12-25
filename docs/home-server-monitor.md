# Мониторинг HomeServer и TripPocket

19 декабря 2026 года на Ubuntu включён home-server-monitor.timer. Первый
запуск через две минуты после старта, затем каждые пять минут. Таймер не зависит
от работающего Docker. Служба проверяет Docker, состояние трёх контейнеров,
внутренний /readyz через API и HTTPS /healthz через Caddy с проверкой CA.
Запрос выполняется внутри VM. Путь от телефона через Wi-Fi и Windows он не проверяет.

## Панели на Mac

С 25 декабря панели также доступны с Mac через [удалённый SSH](remote-development.md).
На Mac после подключения туннеля открыть [Grafana](http://127.0.0.1:13000/d/home-server/)
и [Uptime Kuma](http://127.0.0.1:13001/dashboard). Логин admin. Пароли разные,
лежат вне проекта в файле `~/Library/Application Support/HomeServer/Доступ.txt`
с правами 0600. Перенести в менеджер паролей, не передавать в чат или Git.
[open.command](../deploy/observability/open.command) подключает туннель и открывает
обе панели. Для подключения без браузера использовать ключ `--connect`.

С 25 декабря туннель на этом Mac поддерживает пользовательская служба
`~/Library/LaunchAgents/local.homeserver.panels.plist`. Она запускает
`ssh -NT` с установленным ssh_config, псевдонимом home-panels и сокетом
control при входе в macOS. При разрыве соединения launchd повторяет запуск
с ограничением частоты до одного старта в минуту. Пока служба активна,
открывать ссылки выше напрямую. При смене сети дождаться таймаута SSH и
перезапуска. Проверка доступности панелей не требует запуска Docker на Mac.
Проверить службу можно через `launchctl print gui/$(id -u)/local.homeserver.panels`.
Уведомления и проверку локального HTTPS выполняет отдельная служба watch.

На Ubuntu стек живёт в /opt/home-observability. Для проверки выполнить там
`sudo docker compose ps`, `systemctl list-timers home-observability.timer`
и `sudo systemctl status home-observability.service`. Compose отдельно от
приложения. Порты контейнеров не опубликованы. Сеть 172.31.58.0/28 внутренняя.
Grafana (.2) читает Prometheus (.5), Kuma (.3) и Prometheus читают агрегированные
показатели (.4). У контейнеров нет Docker socket, приватных ключей приложения,
каталога БД или SQL-доступа. Именованные тома сохранять при обновлении.

Служба collect.py каждые 30 секунд готовит /var/lib/home-observability/sample.json.
Она читает /proc, свободное место корневого раздела, метку времени копии на VM,
фиксированный список результатов home-server-monitor и делает запрос /healthz
с проверкой CA. Для нового адреса или CA проверить collect.py и Mac watch.py,
обновить stage-ca.pem на Mac. Повторно проверить HTTPS при ротации сертификата.
Prometheus опрашивает /metrics каждые 30 секунд. Хранение ограничено 15 днями
и 512 МиБ блоков, рабочие файлы могут занимать больше. [Панель](../deploy/observability/dashboards/home.json)
обновляется через provisioning. Показатель HTTPS измеряет ответ внутри VM.
Статистика 2xx/5xx по всем запросам из раннего макета не собирается.

Kuma проверяет /api, /postgres, /https, /ubuntu и /backup каждую минуту.
Это результаты локальных проверок. Время в Kuma отражает запрос к сборщику.
Снимок старше 105 секунд даёт 503, данные старого таймера старше 15 минут
также считаются недоступными. TLS с оставшимся сроком менее 14 дней виден в Grafana.
Состояние резервного копирования на Mac проверяется самим Mac.

## Доступ и сопровождение

- Для отдельной системной учётной записи homepanels без оболочки к концу
  /etc/ssh/sshd_config добавлен Include /etc/ssh/home-observability.conf.
  [Условия доступа](../deploy/observability/sshd-panels.conf) разрешают только
  два конечных адреса. Ограничения продублированы у открытого ключа
  /etc/home-observability-panels.pub через restrict,port-forwarding и permitopen.
  MaxSessions 0 запрещает shell, exec и SFTP. Проверять изменения через sshd -t
  и sshd -T -C перед reload. Политика serveradmin осталась прежней.
- В /etc/home-observability на VM лежат исходные пароли и копия конфигурации
  SSH до установки. Файл grafana доступен uid 472, файл kuma только root.
  После смены пароля в интерфейсе обновить соответствующие сохранённые значения.
  Установку Kuma на пустой БД выполняет команда из каталога стека
  `docker compose exec -T kuma node -e "$(cat kuma.cjs)" -- --setup < /etc/home-observability/kuma`
  в оболочке root. При повторном запуске убрать `--setup`. Новые мониторы добавятся
  по отсутствующим адресам. После обновления Kuma перепроверить совместимость Socket.IO.
- В macOS LaunchAgent local.homeserver.watch раз в пять минут запускает
  ~/Applications/HomeServer Watch.app. [AppleScript](../deploy/observability/watch.applescript)
  вызывает [watch.py](../deploy/observability/watch.py) из каталога HomeServer
  в Application Support. Там же лежат open.command, ssh_config, ключ panels,
  known_hosts, stage-ca.pem и результат watch.json. В домашней сети проверяется
  конкретный адрес en0 192.168.1.158. При изменении адреса обновить также разрешения
  на Windows. Для переподключения используется контрольный сокет control.
- После двух последовательных неудач предусмотрен баннер macOS и один при
  восстановлении. Проверяются HTTPS приложения через Windows, доступность двух
  панелей и возраст копии Mac до 72 часов. Это не рассылка всех событий Kuma.
  При выключенном Mac или вне домашней сети локальных предупреждений нет.
  При необходимости разрешить локальную сеть и уведомления HomeServer Watch.
  Для проверки выполнить `launchctl kickstart gui/$(id -u)/local.homeserver.watch`
  и проверить поле checked в watch.json. Для остановки до следующего входа
  в macOS выгрузить сначала наблюдатель, затем туннель через
  `launchctl bootout gui/$(id -u)/local.homeserver.watch` и
  `launchctl bootout gui/$(id -u)/local.homeserver.panels`. Закрытие только
  SSH при активной службе приведёт к автоматическому переподключению.
- Тесты без сети запускаются через `python3 -B deploy/observability/test_panels.py`.

### Проверка уведомлений без остановки стенда

После установки актуальной версии watch.py на Mac можно проверить доставку через
тот же HomeServer Watch. Для этого в Терминале выполнить две команды.

```sh
touch "$HOME/Library/Application Support/HomeServer/test-notification.once"
open -gjW "$HOME/Applications/HomeServer Watch.app"
```

Одноразовый маркер удаляется перед проверкой. Две неудачи HTTPS моделируются
отдельно, результат не попадает в watch.json. В первый раз macOS может
запросить разрешение показывать уведомления. После разрешения повторить проверку.
Проверить также обычный запуск через LaunchAgent.

## Как посмотреть результат

Из корня проекта на Mac, без пароля и прав root:

```sh
ssh -F .local/ssh/config home-server 'systemctl list-timers home-server-monitor.timer --no-pager; journalctl -u home-server-monitor.service -n 19 -o cat --no-pager'
```

В Ubuntu оператор с sudo может вызвать
`sudo python3 -I /usr/local/lib/home-server/monitor.py --status`.
Код выхода 1 при подтверждённой аварии, ошибке доставки или возрасте статуса
от 15 минут. Состояние хранится в /var/lib/home-server-monitor/status.json.
Отдельно проверять время последней записи, если таймер остановлен.

## Что вызывает тревогу

- На корневом разделе VM свободно меньше 5 ГиБ или доступно меньше 256 МиБ RAM.
- Время не синхронизировано, набор адресов шлюза не соответствует маршруту
  либо не обнаружена ожидаемая таблица сетевого фильтра.
- Приложение или одна из его служб недоступны. Ошибка проверки TLS на живом
  HTTPS также считается отказом.
- Таймер копий неактивен, последняя задача завершилась ошибкой или не прошла
  проверка базы, места и последнего снимка restic (возраст 36 часов, заполнение
  диска более 85%). Проверка репозитория выполняется раз в час, после ошибки
  при каждом запуске. Чтение списка снимков не заменяет тест восстановления.

Два последовательных сбоя переводят проверку в тревогу. Первый успех её
снимает. Остаток срока HTTPS/CA до 14 дней или TLS БД до 30 дней даёт
предупреждение в журнале без остановки внешнего сигнала. Полный контроль
работы ноутбука при отключении питания требует независимого сервиса.

## Установка или обновление

Сравнить корневые пути, адрес HTTPS, названия контейнеров и настройки стенда
с deploy/monitor/monitor.py. Этот экземпляр привязан к LAN, для production
нужна отдельная конфигурация. Из каталога deploy/monitor от root на VM:

```sh
install -d -m 755 /usr/local/lib/home-server
install -m 644 monitor.py /usr/local/lib/home-server/
install -m 644 home-server-monitor.service home-server-monitor.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now home-server-monitor.timer
systemctl start home-server-monitor.service
```

Программа запускается под root, потому что читает состояние nftables,
закрытую конфигурацию Compose и Docker. Устанавливать только проверенный
код, недоступный для записи обычным пользователям. Входящих портов нет.
Для отключения остановить таймер и службу через systemctl disable --now
home-server-monitor.timer и systemctl stop home-server-monitor.service.

## Необязательные каналы

Без файлов конфигурации остаётся только локальный журнал. Конфигурация
хранится вне Git в /etc/home-server, файлы root:root 0600. Не отправлять
в чат содержимое файлов, включая URL.

- [Tracker.ru](https://tracker.ru/docs/features/heartbeat-monitoring).
  В файле heartbeat должна быть одна строка с 32-символьным токеном
  или ссылкой вида https://hb.tracker.ru/ping/{token}. Режим авторизации
  только по токену. Период 300 секунд, запас 420 секунд, один пропуск.
  Каналы и получатели задаются на сайте. При отсутствии аварии Ubuntu
  отправляет GET без сообщения. При аварии сигнал прекращается. Сервис
  видит IP и время, но не причину. После подключения проверить первый
  успешный ping, оповещение при пропуске и восстановление.
- Прямой Telegram при доступности api.telegram.org. Файл telegram.json
  содержит поля token и chat_id для личного чата. Отправляются только
  фиксированные описания изменений. Повтор при ошибке доставки. На
  19 декабря прямой HTTPS из этой VM не устанавливался.

Внешнее подключение согласовать с владельцем инфраструктуры. Не открывать
домашнюю сеть для внешнего опроса и не пересылать журналы.
