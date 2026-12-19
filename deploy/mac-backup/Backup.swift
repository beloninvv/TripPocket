// Give macOS an identifiable application for Local Network permission.
import Foundation
let job = Process()
let base = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/TripPocketBackup")
job.executableURL = URL(fileURLWithPath: "/opt/homebrew/bin/python3")
job.arguments = ["-I", base.appendingPathComponent("pull.py").path]
job.environment = ["PATH": "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                   "HOME": FileManager.default.homeDirectoryForCurrentUser.path]
try job.run()
job.waitUntilExit()
exit(job.terminationStatus)
