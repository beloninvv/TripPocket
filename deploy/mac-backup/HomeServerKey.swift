// Local, interactive transfer only. No command-line secrets, network or key exports.
import AppKit

// Build separate apps so relaunching the restic helper never selects the master key.
enum Credential {
  case master, macRepository

  var file: String {
    self == .master ? "TripPocketKeys/TripPocket-HomeServer-v1.bin" : "TripPocketBackup/keys/mac"
  }
  var site: String { self == .master ? "trippocket-backup.invalid" : "trippocket-restic-mac.invalid" }
  var account: String { self == .master ? "HomeServer Master Key v1" : "TripPocket Restic Mac v1" }

  func encode(_ bytes: Data) -> String? {
    switch self {
    case .master:
      return bytes.count == 32 ? bytes.base64EncodedString() : nil
    case .macRepository:
      guard bytes.count == 65, bytes.last == 10,
            bytes.dropLast().allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
      else { return nil }
      return String(decoding: bytes.dropLast(), as: UTF8.self)
    }
  }
}

#if RESTIC_MAC
let credential = Credential.macRepository
#else
let credential = Credential.master
#endif

func readKey() -> String? {
  let keyURL = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/" + credential.file)
  let fd = open(keyURL.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  guard fd >= 0 else { return nil }
  defer { close(fd) }
  var info = stat()
  guard fstat(fd, &info) == 0, info.st_uid == getuid(),
        info.st_mode & S_IFMT == S_IFREG, info.st_mode & 0o077 == 0,
        info.st_nlink == 1, info.st_size == (credential == .master ? 32 : 65) else { return nil }
  var bytes = Data(count: 66)
  let count = bytes.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
  return count == info.st_size ? credential.encode(bytes.prefix(count)) : nil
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
  precondition(Credential.master.encode(raw) == raw.base64EncodedString())
  precondition(Credential.master.encode(line) == nil)
  precondition(Credential.macRepository.encode(raw) == nil)
  precondition(Credential.macRepository.encode(line) == password)
  precondition(Credential.macRepository.encode(line.dropLast()) == nil)
  precondition(Credential.macRepository.encode(Data((password + " ").utf8)) == nil)
  precondition(Credential.macRepository.encode(Data((password.dropLast() + "g\n").utf8)) == nil)
  let sample = credential.encode(credential == .master ? raw : line)!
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
    let title = NSTextField(labelWithString: credential == .master
      ? "Резервная копия ключа v1" : "Пароль архива на Mac · отдельная запись")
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
