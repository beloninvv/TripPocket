// Mac-only companion to the isolated --bonjour runner. No network or clipboard access.
import AppKit
import CoreImage
import Foundation

struct TestConnection: Decodable {
    let origin: String
    let email: String
    let database: String
    let pid: Int32
}

let directory = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
    .appendingPathComponent(".local/phone-test/bonjour")
let file = directory.appendingPathComponent("otp.txt")
let connection = try JSONDecoder().decode(TestConnection.self,
    from: Data(contentsOf: directory.appendingPathComponent("connection.json")))
guard connection.database == "trippocket_test_passkey",
      connection.email == "iphone@trippocket.test",
      connection.origin.range(of: #"^https://[a-z0-9-]+\.local:8443$"#, options: .regularExpression) != nil,
      connection.pid > 0, kill(connection.pid, 0) == 0 else {
    print("Start the local Bonjour phone test first.")
    exit(1)
}

@MainActor func runMailbox() {
    let opened = Date()
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 420, height: 525),
                          styleMask: [.titled, .closable, .miniaturizable],
                          backing: .buffered, defer: false)
    window.title = "TripPocket · Тест на iPhone"
    window.isReleasedWhenClosed = false
    let surface = window.contentView!

    @discardableResult
    @MainActor func label(_ text: String, _ y: CGFloat, _ size: CGFloat,
               _ weight: NSFont.Weight = .regular, _ color: NSColor = .labelColor) -> NSTextField {
        let view = NSTextField(labelWithString: text)
        view.frame = NSRect(x: 10, y: y, width: 400, height: size + 8)
        view.alignment = .center
        view.font = .systemFont(ofSize: size, weight: weight)
        view.textColor = color
        surface.addSubview(view)
        return view
    }

    label("Откройте камеру iPhone", 465, 22, .semibold)
    label("Наведите на QR-код и откройте ссылку в Safari", 440, 13, .regular, .secondaryLabelColor)
    let filter = CIFilter(name: "CIQRCodeGenerator")!
    filter.setValue(Data((connection.origin + "/").utf8), forKey: "inputMessage")
    filter.setValue("M", forKey: "inputCorrectionLevel")
    let qr = filter.outputImage!
    let scale = floor(198 / qr.extent.width)
    let pixels = qr.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
    let canvas = NSView(frame: NSRect(x: 86, y: 192, width: 248, height: 236))
    canvas.wantsLayer = true
    canvas.layer?.backgroundColor = NSColor.white.cgColor
    canvas.layer?.cornerRadius = 14
    surface.addSubview(canvas)
    let image = NSImageView(frame: NSRect(x: floor((248 - pixels.extent.width) / 2),
        y: floor((236 - pixels.extent.height) / 2), width: pixels.extent.width, height: pixels.extent.height))
    image.image = NSImage(cgImage: CIContext().createCGImage(pixels, from: pixels.extent)!, size: pixels.extent.size)
    canvas.addSubview(image)

    label(connection.origin, 167, 12, .regular, .secondaryLabelColor)
    label("Тестовая почта", 135, 13, .regular, .secondaryLabelColor)
    label(connection.email, 109, 19, .semibold)
    let code = label("Запросите код на iPhone", 53, 18, .medium, .systemBlue)
    code.frame = NSRect(x: 10, y: 43, width: 400, height: 46)
    let note = label("Код появится здесь. Не отправляйте его в чат.", 20, 12, .regular, .secondaryLabelColor)
    let refresh: @MainActor @Sendable () -> Void = {
        guard kill(connection.pid, 0) == 0 else { app.terminate(nil); return }
        guard let updated = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
              updated >= opened, Date().timeIntervalSince(updated) < 300,
              let text = try? String(contentsOf: file, encoding: .utf8),
              let digits = text.components(separatedBy: .newlines).first(where: {
                  $0.range(of: #"^[0-9]{8}$"#, options: .regularExpression) != nil
              }) else {
            code.font = .systemFont(ofSize: 18, weight: .medium)
            code.stringValue = "Запросите код на iPhone"
            note.stringValue = "Код появится здесь. Не отправляйте его в чат."
            return
        }
        code.font = .monospacedDigitSystemFont(ofSize: 33, weight: .semibold)
        code.stringValue = digits
        note.stringValue = "Введите код на iPhone в течение пяти минут."
    }
    let timer = Timer.scheduledTimer(withTimeInterval: 0.6, repeats: true) { _ in
        MainActor.assumeIsolated { refresh() }
    }
    let closing = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification,
        object: window, queue: .main) { _ in MainActor.assumeIsolated { app.terminate(nil) } }
    defer {
        timer.invalidate()
        NotificationCenter.default.removeObserver(closing)
    }
    window.center()
    window.makeKeyAndOrderFront(nil)
    app.activate(ignoringOtherApps: true)
    print("TripPocket test mailbox ready")
    fflush(stdout)
    app.run()
}

MainActor.assumeIsolated { runMailbox() }
