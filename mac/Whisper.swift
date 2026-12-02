import AVFoundation

@MainActor
final class Whisper {
    private let python: URL
    private let model: URL
    private var folder: URL?
    private var recorder: AVAudioRecorder?
    private var worker: Process?

    init?() {
        let fm = FileManager.default, home = fm.homeDirectoryForCurrentUser
        // pip console launchers name the interpreter that owns the installed CTranslate2 library.
        let launcher = home.appendingPathComponent(".local/bin/ct2-transformers-converter")
        guard let line = (try? String(contentsOf: launcher, encoding: .utf8))?.components(separatedBy: "\n").first,
              line.hasPrefix("#!/"), !line.contains(" "), line.lowercased().contains("python") else { return nil }
        python = URL(fileURLWithPath: String(line.dropFirst(2)))
        guard fm.isExecutableFile(atPath: python.path) else { return nil }
        let hub = home.appendingPathComponent(".cache/huggingface/hub", isDirectory: true)
        for size in ["base", "tiny"] {
            let repo = hub.appendingPathComponent("models--Systran--faster-whisper-" + size)
            guard let revision = try? String(contentsOf: repo.appendingPathComponent("refs/main"), encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines),
                  revision.range(of: "^[0-9a-f]{40}$", options: .regularExpression) != nil else { continue }
            let dir = repo.appendingPathComponent("snapshots/" + revision, isDirectory: true)
            if ["model.bin", "tokenizer.json","config.json"].allSatisfy({ fm.isReadableFile(atPath: dir.appendingPathComponent($0).path) }) {
                model = dir; return
            }
        }
        return nil
    }

    func begin() throws {
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent("parking-audio-" + UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        folder = dir
        let wav = dir.appendingPathComponent("speech.wav")
        recorder = try AVAudioRecorder(url: wav, settings: [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsFloatKey: false
        ])
        guard recorder?.record() == true else { throw ParkingError("无法开启本机麦克风录音。") }
    }

    func transcribe(_ recording: URL) async throws -> String {
        guard let script = Bundle.main.url(forResource: "transcribe", withExtension: "py") else { throw ParkingError("本地转写组件缺失。") }
        let p = Process(), result = Pipe()
        p.executableURL = python; p.arguments = ["-B", script.path, model.path, recording.path]
        p.standardOutput = result; p.standardError = FileHandle.nullDevice
        worker = p
        return try await withCheckedThrowingContinuation { continuation in
            p.terminationHandler = { task in
                let bytes = result.fileHandleForReading.readDataToEndOfFile()
                let words = String(decoding: bytes, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
                if task.terminationStatus == 0 && !words.isEmpty { continuation.resume(returning: words) }
                else { continuation.resume(throwing: ParkingError("本地 Whisper 未能转写，请检查麦克风输入和本地模型。")) }
            }
            do { try p.run() } catch { continuation.resume(throwing: error) }
        }
    }

    func finish() async throws -> String {
        guard let wav = recorder?.url else { throw ParkingError("没有可转写的录音。") }
        recorder?.stop(); recorder = nil
        return try await transcribe(wav)
    }

    func cancel() {
        recorder?.stop(); recorder = nil
        if let worker, worker.isRunning { worker.terminate() }
        worker = nil
        if let folder { try? FileManager.default.removeItem(at: folder) }
        folder = nil
    }
}
