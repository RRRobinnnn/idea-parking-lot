import Foundation

let desktopPort = 18765
let localSite = URL(string: "http://127.0.0.1:\(desktopPort)/")!

@MainActor
final class LocalService {
    private var child: Process?
    private var ready = false
    private let resources = Bundle.main.resourceURL!
    private let dataDirectory: URL
    var running: Bool { ready && child?.isRunning == true }

    init(storage: URL? = nil) {
        dataDirectory = storage ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Idea Parking Lot", isDirectory: true)
    }

    private func python(_ arguments: [String]) -> Process {
        let process = Process()
        process.executableURL = resources.appendingPathComponent("runtime/bin/python3.12")
        process.arguments = ["-I", "-B", resources.appendingPathComponent("run_local.py").path,
                             dataDirectory.path] + arguments
        process.currentDirectoryURL = resources
        return process
    }
    func ensureRunning() async throws {
        if running { return }
        if child?.isRunning != true {
            ready = false
            let process = python(["serve", String(desktopPort), String(ProcessInfo.processInfo.processIdentifier)])
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = FileHandle.nullDevice
            try process.run()
            child = process
            // The marker is written by our own process only after it has bound the port and opened its database.
            let output = await Task.detached { pipe.fileHandleForReading.availableData }.value
            ready = String(decoding: output, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) == "ready"
        } else {
            for _ in 0..<100 {
                if running { return }
                try await Task.sleep(nanoseconds: 100_000_000)
            }
        }
        if !running { throw ParkingError("本机独立服务未启动。请检查是否有程序占用 18765 端口，或确认应用能写入个人应用支持目录，再选择「灵感 → 重新连接」。") }
    }
    func stop() { if let child, child.isRunning { child.terminate(); child.waitUntilExit() }; ready = false }

    func importPreview(_ file: URL) throws {
        // Only an explicitly selected SQLite file is passed to a read-only SQLite backup operation.
        let process = python(["import", file.path])
        let output = Pipe()
        process.standardOutput = FileHandle.nullDevice; process.standardError = output
        try process.run(); process.waitUntilExit()
        if process.terminationStatus != 0 {
            let message = String(decoding: output.fileHandleForReading.readDataToEndOfFile().prefix(800), as: UTF8.self)
            throw ParkingError(message.isEmpty ? "数据库导入失败。" : message)
        }
    }

    func claim(_ email: String, _ password: String) throws -> Int {
        guard email.contains("@"), !email.contains("\n"), !password.isEmpty, !password.contains("\n"),
              password.utf8.count < 1024 else { throw ParkingError("请输入有效的邮箱和密码。") }
        let process = python(["claim", email])
        let input = Pipe(), output = Pipe(), error = Pipe()
        process.standardInput = input; process.standardOutput = output; process.standardError = error
        try process.run()
        try input.fileHandleForWriting.write(contentsOf: Data((password + "\n").utf8))
        try input.fileHandleForWriting.close()
        process.waitUntilExit()
        guard process.terminationStatus == 0,
              let result = (try? JSONSerialization.jsonObject(with: output.fileHandleForReading.readDataToEndOfFile())) as? [String:Any],
              let count = result["claimed"] as? Int else {
            let msg = String(decoding: error.fileHandleForReading.readDataToEndOfFile().prefix(1000), as: UTF8.self)
            throw ParkingError(msg.isEmpty ? "本地账号校验失败。" : msg)
        }
        return count
    }
}
