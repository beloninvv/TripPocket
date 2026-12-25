# Фильтр HomeServer

Используется на Ubuntu VM с одним eth0 за Hyper-V Default Switch. Windows
проверяет исходные IP и передаёт SSH и HTTPS от адреса шлюза. Адрес шлюза
не удостоверяет устройство. Доступ с самого Windows-хоста также возможен.

В /etc/home-server лежат home-server.nft и gateway.sh, оба принадлежат root.
Два одноимённых проекту systemd unit установлены в /etc/systemd/system.
home-server-filter.service до сети загружает отдельную таблицу inet homeserver.
Входящие подключения по умолчанию блокируются, сохраняются loopback,
ответы на соединения, DHCP и служебный ICMP. После network-online.target
home-server-gateway.service заполняет набор gateway адресом шлюза eth0.
Разрешён вход SSH по IPv4 от шлюза. Для входящих через eth0 пересылок
разрешён только опубликованный TCP 8443 от шлюза с DNAT на TCP 8443.
Новые проекты не получают автоматически внешний доступ. Трафик между
мостами по-прежнему проверяет Docker. Другую сетевую карту или второй
внешний интерфейс добавлять только после пересмотра фильтра.

## Удалённая разработка

Для [личной сети Tailscale](../../../docs/remote-development.md) добавлено
разрешение на TCP 22 с одного адреса в наборе remote_mac на tailscale0.
Остальной входящий трафик через этот интерфейс и пересылка в Docker
блокируются. Через него не открываются 8443, PostgreSQL и панели.
До появления разрешённого адреса набор пуст. На подключённой VM файл
`/etc/home-server/remote-mac.d/mac.nft` принадлежит root, режим 0600,
каталог 0700. В нём одна команда `add element inet homeserver remote_mac { IP }`,
где IP заменён на проверенный IPv4 узла tp-mac. Основная таблица включает
фрагмент при загрузке. Проверить его через `nft list set inet homeserver remote_mac`.
Управлять настройкой из домашней сети или консоли VM. Не выдавать доступ целой
подсети. При отзыве адреса сначала убрать файл, затем очистить набор командой
`nft flush set inet homeserver remote_mac`. При этом закрывается и активный
удалённый SSH, домашние правила остаются прежними.

## Проверка после загрузки

В консоли Ubuntu с правами root:

```sh
systemctl is-active home-server-filter home-server-gateway docker ssh.socket
ip -4 route show default dev eth0
nft list table inet homeserver
docker ps --format '{{.Names}} {{.Status}} {{.Ports}}'
```

С Mac открыть новое соединение SSH, проверить HTTPS с доверенным CA и рост
счётчиков обеих цепочек. После смены шлюза обновить набор через
`systemctl reload home-server-gateway`. Также проверить Caddy и адреса
назначений обоих пробросов Windows по инструкции домашнего стенда.

## Изменения и восстановление

Использовать отдельную консоль Hyper-V и таймер отката. Проверить синтаксис
через `nft --check -f /etc/home-server/home-server.nft`. Загрузка файла
обнуляет набор шлюза, следом требуется запуск gateway.sh. Не сбрасывать
весь ruleset, не включать параллельно UFW или системный nftables.service.
При ошибке загрузки проверить журнал обеих служб. Для восстановления
из консоли сначала проверить шлюз и перезапустить обе службы вместе.
Крайний откат к состоянию до установки только из консоли VM на изолированной сети:

```sh
systemctl disable --now home-server-gateway.service home-server-filter.service
nft delete table inet homeserver
```

При откате снимаются ограничения VM, остаются Windows firewall и правила
Docker. Остановка служб сама по себе оставляет установленные правила в ядре.
