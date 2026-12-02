import AVFoundation
import Speech

@MainActor
final class Voice {
    private let engine = AVAudioEngine()
    private var recognition: SFSpeechRecognitionTask?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var generation = UUID()
    private var held = false
    private var latest = ""
    private var deadline: Task<Void, Never>?
    private let whisper = Whisper()
    private var whisperActive = false
    var status: (String) -> Void = { _ in }
    var result: (String) -> Void = { _ in }

    func begin() {
        guard !held && recognition == nil && !whisperActive else { return }
        held = true
        generation = UUID()
        let attempt = generation
        Task { [self] in
            let mic = await AVCaptureDevice.requestAccess(for: .audio)
            guard held, generation == attempt else { return }
            guard mic else { fail("请在系统设置的隐私与安全性中允许使用麦克风。"); return }
            if let whisper {
                do { try whisper.begin() } catch { fail(error.localizedDescription); return }
                whisperActive = true
                status("正在本机听写，松开结束。")
                limit(attempt)
                return
            }
            let authorization = await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
            }
            guard held, generation == attempt else { return }
            guard authorization == .authorized else { fail("请在系统设置中允许此应用使用语音识别。"); return }
            let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN"))
            guard let recognizer, recognizer.supportsOnDeviceRecognition else {
                fail("此 Mac 的中文本地语音识别尚未就绪，请在系统键盘设置中启用并下载中文听写。"); return
            }
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { fail("没有可用的麦克风输入。"); return }
            let audio = SFSpeechAudioBufferRecognitionRequest()
            audio.requiresOnDeviceRecognition = true
            audio.shouldReportPartialResults = true
            audio.taskHint = .dictation
            if #available(macOS 13, *) { audio.addsPunctuation = true }
            latest = ""
            request = audio
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in audio.append(buffer) }
            engine.prepare()
            do { try engine.start() } catch { fail("麦克风启动失败，请检查当前输入设备。"); return }
            recognition = recognizer.recognitionTask(with: audio) { [weak self] output, failure in
                let text = output?.bestTranscription.formattedString
                let done = output?.isFinal == true
                Task { @MainActor in
                    guard let self, self.generation == attempt else { return }
                    if let text, !text.isEmpty { self.latest = text }
                    if done || failure != nil { self.finish() }
                }
            }
            status("正在本机听写，松开结束。")
            limit(attempt)
        }
    }

    private func limit(_ attempt: UUID) {
        deadline = Task {
            try? await Task.sleep(nanoseconds: 60_000_000_000)
            if !Task.isCancelled && generation == attempt { end() }
        }
    }

    func end() {
        guard held else { return }
        held = false
        if whisperActive, let whisper {
            let attempt = generation
            deadline?.cancel()
            status("正在用本机 Whisper 转写…")
            deadline = Task {
                try? await Task.sleep(nanoseconds: 90_000_000_000)
                if !Task.isCancelled && generation == attempt { fail("本机转写超时，请重试。") }
            }
            Task {
                do {
                    let words = try await whisper.finish()
                    guard generation == attempt else { return }
                    latest = words; finish()
                } catch { if generation == attempt { fail(error.localizedDescription) } }
            }
            return
        }
        if request == nil {
            generation = UUID()
            status("准备好后，按住语音快捷键再说一次。")
            return
        }
        stopInput()
        status("正在整理转写…")
        let attempt = generation
        deadline?.cancel()
        deadline = Task {
            try? await Task.sleep(nanoseconds: 8_000_000_000)
            if !Task.isCancelled && generation == attempt { finish() }
        }
    }

    func cancel() {
        generation = UUID()
        held = false
        deadline?.cancel()
        deadline = nil
        whisper?.cancel()
        whisperActive = false
        stopInput()
        recognition?.cancel()
        recognition = nil
        latest = ""
    }

    private func stopInput() {
        guard let audio = request else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        audio.endAudio()
        request = nil
    }

    private func finish() {
        let transcript = latest.trimmingCharacters(in: .whitespacesAndNewlines)
        cancel()
        if transcript.isEmpty { status("没有识别到语音，请按住后再说一次。") }
        else { result(transcript); status("转写已填入，可直接保存或整理。") }
    }

    private func fail(_ message: String) { cancel(); status(message) }
}
