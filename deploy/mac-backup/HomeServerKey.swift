// Local, interactive transfer only. No command-line secrets, network or key exports.
import AppKit

let keyURL = FileManager.default.homeDirectoryForCurrentUser
  .appendingPathComponent("Library/Application Support/TripPocketKeys/TripPocket-HomeServer-v1.bin")

func readKey() -> Data? {
  let fd = open(keyURL.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  guard fd >= 0 else { return nil }
  defer { close(fd) }
  var info = stat()
  guard fstat(fd, &info) == 0, info.st_uid == getuid(),
        info.st_mode & S_IFMT == S_IFREG, info.st_mode & 0o077 == 0,
        info.st_size == 32 else { return nil }
  var bytes = Data(count: 33)
  let count = bytes.withUnsafeMutableBytes { read(fd, $0.baseAddress, 33) }
  return count == 32 ? Data(bytes.prefix(32)) : nil
}

let sourceType = NSPasteboard.PasteboardType("local.trippocket.key-transfer")

final class Transfer {
  let board: NSPasteboard
  private var generation: Int?
  init(_ board: NSPasteboard) { self.board = board }

  func copyKey(_ key: Data) -> Bool {
    let item = NSPasteboardItem()
    guard item.setString(key.base64EncodedString(), forType: .string),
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
  func verify(_ key: Data) -> Result {
    let current = board.changeCount
    guard generation != current, board.types?.contains(sourceType) != true else { return .original }
    guard let value = board.string(forType: .string), value.utf8.count == 44,
          Data(base64Encoded: value) == key, value == key.base64EncodedString(),
          board.changeCount == current else { return .mismatch }
    board.clearContents()
    return .match
  }
}

if CommandLine.arguments.dropFirst().first == "--test" {
  let board = NSPasteboard.withUniqueName()
  defer { board.releaseGlobally() }
  let transfer = Transfer(board)
  let sample = Data(0..<32)
  precondition(transfer.copyKey(sample))
  precondition(transfer.verify(sample) == .original)
  board.clearContents()
  board.setString("other", forType: .string)
  transfer.clearOwnCopy()
  precondition(board.string(forType: .string) == "other")
  precondition(transfer.verify(sample) == .mismatch)
  board.clearContents()
  board.setString(Data(repeating: 1, count: 32).base64EncodedString(), forType: .string)
  precondition(transfer.verify(sample) == .mismatch)
  board.clearContents()
  board.setString(sample.base64EncodedString(), forType: .string)
  precondition(transfer.verify(sample) == .match)
  precondition(board.string(forType: .string) == nil)
  precondition(transfer.copyKey(sample))
  transfer.clearOwnCopy()
  precondition(board.string(forType: .string) == nil)
  print("Test clipboard OK")
} else if CommandLine.arguments.dropFirst().first == "--check-file" {
  guard let key = readKey(), Data(base64Encoded: key.base64EncodedString()) == key else { exit(1) }
  print("Local key format and Base64 round trip OK")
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
    window.title = "TripPocket · HomeServer"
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
    let title = NSTextField(labelWithString: "Резервная копия ключа v1")
    title.font = .systemFont(ofSize: 20, weight: .semibold)
    stack.addArrangedSubview(title)
    let details = NSTextField(labelWithString: """
    1. В «Паролях» нажмите + и заполните два поля.
    Сайт    trippocket-backup.invalid
    Имя пользователя    HomeServer Master Key v1
    """)
    stack.addArrangedSubview(details)
    let actions = NSStackView(views: [
      NSButton(title: "Открыть «Пароли»", target: self, action: #selector(openPasswords)),
      NSButton(title: "Скопировать ключ", target: self, action: #selector(copyKey))
    ])
    stack.addArrangedSubview(actions)
    stack.addArrangedSubview(NSTextField(labelWithString: """
    2. Вставьте ключ в поле «Пароль» и сохраните запись.
    3. Скопируйте пароль из сохранённой записи и вернитесь сюда.
    """))
    stack.addArrangedSubview(NSButton(title: "Проверить из буфера", target: self, action: #selector(verify)))
    stack.addArrangedSubview(status)
    status.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
    status.textColor = .secondaryLabelColor
    status.stringValue = "Ключ будет в буфере Mac до 90 секунд. Не отправляйте его в чат."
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
    status.stringValue = "Ключ скопирован. Вставьте его в поле «Пароль» в течение 90 секунд."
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
      status.stringValue = "В буфере исходный ключ. Скопируйте пароль из сохранённой записи."
    case .mismatch:
      status.stringValue = "Совпадение не подтверждено. Скопируйте пароль из «Паролей» ещё раз."
    case .match:
      timer?.invalidate()
      status.stringValue = "Ключ совпадает. Буфер очищен. Проверьте наличие записи на iPhone."
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  func applicationWillTerminate(_ notification: Notification) { transfer.clearOwnCopy() }
}
