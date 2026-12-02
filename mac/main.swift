import AppKit

let args = CommandLine.arguments
if args.dropFirst() == ["--self-check"] {
    precondition(siteURL(localSite.absoluteString) == localSite)
    precondition(siteURL("https://example.org:443/")?.absoluteString == "https://example.org/")
    for bad in ["http://example.org", "https://a@evil.example", "file:///etc", "https://good.example/sub", "https://good.example/?x"] {
        precondition(siteURL(bad) == nil)
    }
    precondition(try! LocalAI.endpoints("ollama") == [11435,11434])
    precondition((try? LocalAI.endpoints("remote")) == nil)
    print("通过：站点来源、凭据与路径限制、本地模型端口白名单")
} else if args.dropFirst() == ["--test-local-ai"] {
    Task {
        do {
            let (_, models) = try await LocalAI.inventory("ollama")
            guard let model = models.first(where: { $0 == "qwen3:0.6b" }) ?? models.first else { throw ParkingError("没有本地模型") }
            let sample = "呃，周五先问两个人，不要发问卷。"
            let result = try await LocalAI.generate(provider: "ollama", model: model, mode: "clean", card: ["idea":sample])
            print("模型 \(model)，人工样例返回：\(result["idea"] ?? "")")
            exit(0)
        } catch { fputs(error.localizedDescription + "\n", stderr); exit(1) }
    }
    RunLoop.main.run()
} else if args.count == 3 && args[1] == "--test-audio-file" {
    Task { @MainActor in
        do {
            guard let whisper = Whisper() else { throw ParkingError("未检测到本机 Whisper 模型。") }
            print(try await whisper.transcribe(URL(fileURLWithPath: args[2])))
            exit(0)
        } catch { fputs(error.localizedDescription + "\n", stderr); exit(1) }
    }
    RunLoop.main.run()
} else {
    MainActor.assumeIsolated {
        let application = NSApplication.shared
        let check = args.dropFirst() == ["--check-startup"]
        let storage = check ? FileManager.default.temporaryDirectory.appendingPathComponent("parking-check-" + UUID().uuidString) : nil
        let delegate = Desktop(checkStorage: storage)
        application.delegate = delegate
        if check {
            DispatchQueue.main.asyncAfter(deadline: .now()+35) { fputs("启动验收超时。\n", stderr); exit(1) }
        }
        withExtendedLifetime(delegate) { application.run() }
    }
}
