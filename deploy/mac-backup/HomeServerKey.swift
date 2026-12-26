// Local, interactive transfer only. No command-line secrets, network or key exports.
import AppKit

// Build separate apps so relaunching the restic helper never selects the master key.
enum Credential: CaseIterable {
  case master, macRepository, pilotMaster, pilotRepository

  var file: String {
    switch self {
    case .master: return "TripPocketKeys/TripPocket-HomeServer-v1.bin"
    case .macRepository: return "TripPocketBackup/keys/mac"
    case .pilotMaster: return "TripPocketKeys/TripPocket-Pilot-v1.bin"
    case .pilotRepository: return "TripPocketPilotRecovery/restic-v1"
    }
  }
  var site: String {
    switch self {
    case .master: return "trippocket-backup.invalid"
    case .macRepository: return "trippocket-restic-mac.invalid"
    case .pilotMaster: return "trippocket-pilot-key.invalid"
    case .pilotRepository: return "trippocket-pilot-restic.invalid"
    }
  }
  var account: String {
    switch self {
    case .master: return "HomeServer Master Key v1"
    case .macRepository: return "TripPocket Restic Mac v1"
    case .pilotMaster: return "TripPocket Pilot Master Key v1"
    case .pilotRepository: return "TripPocket Pilot Restic v1"
    }
  }
  var title: String {
    switch self {
    case .master: return "Резервная копия ключа v1"
    case .macRepository: return "Пароль архива на Mac · отдельная запись"
    case .pilotMaster: return "Пилот · ключ данных кошельков v1"
    case .pilotRepository: return "Пилот · пароль внешнего архива v1"
    }
  }
  var isMaster: Bool {
    switch self {
    case .master, .pilotMaster: return true
    case .macRepository, .pilotRepository: return false
    }
  }

  func encode(_ bytes: Data) -> String? {
    if isMaster { return bytes.count == 32 ? bytes.base64EncodedString() : nil }
    guard bytes.count == 65, bytes.last == 10,
          bytes.dropLast().allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
    else { return nil }
    return String(decoding: bytes.dropLast(), as: UTF8.self)
  }
}

#if (RESTIC_MAC && (PILOT_MASTER || PILOT_RESTIC)) || (PILOT_MASTER && PILOT_RESTIC)
#error("Choose only one TripPocket recovery credential")
#elseif PILOT_MASTER
let credential = Credential.pilotMaster
#elseif PILOT_RESTIC
let credential = Credential.pilotRepository
#elseif RESTIC_MAC
let credential = Credential.macRepository
#else
let credential = Credential.master
#endif

func readKey(from keyURL: URL, for entry: Credential) -> String? {
  let fd = open(keyURL.path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
  guard fd >= 0 else { return nil }
  defer { close(fd) }
  var info = stat()
  guard fstat(fd, &info) == 0, info.st_uid == getuid(),
        info.st_mode & S_IFMT == S_IFREG, info.st_mode & 0o077 == 0,
        info.st_nlink == 1, info.st_size == (entry.isMaster ? 32 : 65) else { return nil }
  var bytes = Data(count: 66)
  let count = bytes.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
  return count == info.st_size ? entry.encode(bytes.prefix(count)) : nil
}

func readKey() -> String? {
  let url = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/" + credential.file)
  return readKey(from: url, for: credential)
}

let sourceType = NSPasteboard.PasteboardType("local.trippocket.key-transfer")

final class Transfer {
  let board: NSPasteboard
  private var generation: Int?
  init(_ board: NSPasteboard) { self.board = board }

  func copyKey(_ key: String) -> Bool {
    let item = NSPasteboardItem()
    guard item.setString(key, forType: .string),
          item.setData(Data(), forType: sourceType),
          item.setData(Data(), forType: .init("org.nspasteboard.ConcealedType")),
          item.setData(Data(), forType: .init("org.nspasteboard.TransientType")) else { return false }
    board.prepareForNewContents(with: .currentHostOnly)
    guard board.writeObjects([item]) else { return false }
    generation = board.changeCount
    return true
  }

  func clearOwnCopy() {
    if board.changeCount == generation { board.clearContents() }
    generation = nil
  }

  enum Result { case original, mismatch, match }
  func verify(_ key: String) -> Result {
    let current = board.changeCount
    guard generation != current, board.types?.contains(sourceType) != true else { return .original }
    guard let value = board.string(forType: .string), value.utf8.elementsEqual(key.utf8),
          board.changeCount == current else { return .mismatch }
    board.clearContents()
    return .match
  }
}

if CommandLine.arguments.dropFirst().first == "--test" {
  let board = NSPasteboard.withUniqueName()
  defer { board.releaseGlobally() }
  let transfer = Transfer(board)
  let raw = Data(0..<32)
  let password = String(repeating: "fa09", count: 16)
  let line = Data((password + "\n").utf8)
  let all = Credential.allCases
  for field in [\Credential.file, \.site, \.account, \.title] {
    precondition(Set(all.map { $0[keyPath: field] }).count == all.count)
  }
  for entry in [Credential.master, .pilotMaster] {
    precondition(entry.encode(raw) == raw.base64EncodedString())
    precondition(entry.encode(line) == nil)
  }
  for entry in [Credential.macRepository, .pilotRepository] {
    precondition(entry.encode(raw) == nil)
    precondition(entry.encode(line) == password)
    precondition(entry.encode(line.dropLast()) == nil)
    precondition(entry.encode(Data((password + " ").utf8)) == nil)
    precondition(entry.encode(Data((password.dropLast() + "g\n").utf8)) == nil)
  }
  // Use only synthetic files, even when testing on a Mac with a real wallet.
  let files = FileManager.default
  // Foundation shortens /private/var to /var, a symlink rejected by O_NOFOLLOW_ANY.
  guard let temp = realpath(files.temporaryDirectory.path, nil) else { exit(1) }
  defer { free(temp) }
  let testDir = URL(fileURLWithPath: String(cString: temp), isDirectory: true)
    .appendingPathComponent("TripPocket-" + UUID().uuidString)
  try files.createDirectory(at: testDir, withIntermediateDirectories: false,
                            attributes: [.posixPermissions: 0o700])
  defer { try? files.removeItem(at: testDir) }
  let fixture = testDir.appendingPathComponent("credential")
  let alias = testDir.appendingPathComponent("alias")
  let sampleBytes = credential.isMaster ? raw : line
  precondition(readKey(from: fixture, for: credential) == nil)
  try sampleBytes.write(to: fixture, options: .withoutOverwriting)
  try files.setAttributes([.posixPermissions: 0o400], ofItemAtPath: fixture.path)
  precondition(readKey(from: fixture, for: credential) == credential.encode(sampleBytes))
  precondition(readKey(from: fixture, for: credential.isMaster ? .pilotRepository : .pilotMaster) == nil)
  try files.createSymbolicLink(at: alias, withDestinationURL: fixture)
  precondition(readKey(from: alias, for: credential) == nil)
  try files.removeItem(at: alias)
  try files.linkItem(at: fixture, to: alias)
  precondition(readKey(from: fixture, for: credential) == nil)
  try files.removeItem(at: alias)
  try files.setAttributes([.posixPermissions: 0o640], ofItemAtPath: fixture.path)
  precondition(readKey(from: fixture, for: credential) == nil)
  let sample = credential.encode(credential.isMaster ? raw : line)!
  precondition(transfer.copyKey(sample))
  precondition(transfer.verify(sample) == .original)
  board.clearContents()
  board.setString("other", forType: .string)
  transfer.clearOwnCopy()
  precondition(board.string(forType: .string) == "other")
  precondition(transfer.verify(sample) == .mismatch)
  board.clearContents()
  board.setString("Z" + sample.dropFirst(), forType: .string)
  precondition(transfer.verify(sample) == .mismatch)
  board.clearContents()
  board.setString(sample, forType: .string)
  precondition(transfer.verify(sample) == .match)
  precondition(board.string(forType: .string) == nil)
  precondition(transfer.copyKey(sample))
  transfer.clearOwnCopy()
  precondition(board.string(forType: .string) == nil)
  print("Test clipboard OK")
} else if CommandLine.arguments.dropFirst().first == "--check-file" {
  guard readKey() != nil else { exit(1) }
  print("Local credential format OK")
} else {
  MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let delegate = KeyWindow()
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
  }
}

@MainActor final class KeyWindow: NSObject, NSApplicationDelegate {
  let transfer = Transfer(.general)
  let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 524, height: 330),
                        styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
  let status = NSTextField(wrappingLabelWithString: "")
  var timer: Timer?

  func applicationDidFinishLaunching(_ notification: Notification) {
    window.title = credential.account
    window.isReleasedWhenClosed = false
    let stack = NSStackView()
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 14
    stack.translatesAutoresizingMaskIntoConstraints = false
    let view = window.contentView!
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
      stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
      stack.topAnchor.constraint(equalTo: view.topAnchor, constant: 24)
    ])
    let title = NSTextField(labelWithString: credential.title)
    title.font = .systemFont(ofSize: 20, weight: .semibold)
    stack.addArrangedSubview(title)
    let details = NSTextField(labelWithString: """
    1. В «Паролях» нажмите + и заполните два поля.
    Сайт    \(credential.site)
    Имя пользователя    \(credential.account)
    """)
    stack.addArrangedSubview(details)
    let actions = NSStackView(views: [
      NSButton(title: "Открыть «Пароли»", target: self, action: #selector(openPasswords)),
      NSButton(title: "Скопировать", target: self, action: #selector(copyKey))
    ])
    stack.addArrangedSubview(actions)
    stack.addArrangedSubview(NSTextField(labelWithString: """
    2. Вставьте значение в поле «Пароль» и сохраните запись.
    3. Скопируйте пароль из сохранённой записи и вернитесь сюда.
    """))
    stack.addArrangedSubview(NSButton(title: "Проверить из буфера", target: self, action: #selector(verify)))
    stack.addArrangedSubview(status)
    status.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
    status.textColor = .secondaryLabelColor
    status.stringValue = "Буфер Mac очистится через 90 секунд. Не отправляйте пароль в чат."
    window.center()
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  @objc func openPasswords() {
    NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/Passwords.app"))
  }

  @objc func copyKey() {
    guard let key = readKey(), transfer.copyKey(key) else {
      status.stringValue = "Ошибка копирования. Проверьте файл ключа и права доступа."
      return
    }
    status.stringValue = "Скопировано. Вставьте в поле «Пароль» в течение 90 секунд."
    timer?.invalidate()
    timer = Timer.scheduledTimer(timeInterval: 90, target: self, selector: #selector(expire), userInfo: nil, repeats: false)
  }

  @objc func expire() {
    transfer.clearOwnCopy()
    status.stringValue = "Время копирования истекло. Если запись сохранена, переходите к проверке."
  }

  @objc func verify() {
    guard let key = readKey() else { status.stringValue = "Файл ключа недоступен."; return }
    switch transfer.verify(key) {
    case .original:
      status.stringValue = "Скопируйте пароль заново из сохранённой записи."
    case .mismatch:
      status.stringValue = "Совпадение не подтверждено. Скопируйте пароль из «Паролей» ещё раз."
    case .match:
      timer?.invalidate()
      status.stringValue = "Пароль совпадает. Буфер очищен. Проверьте наличие записи на iPhone."
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  func applicationWillTerminate(_ notification: Notification) { transfer.clearOwnCopy() }
}
