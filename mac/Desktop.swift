import AppKit
import Carbon
import UniformTypeIdentifiers
import WebKit

func origin(_ url: URL) -> String? {
    guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(),
          !host.isEmpty, !host.contains(":"), !host.contains("%"), url.user == nil, url.password == nil,
          scheme == "https" || (scheme == "http" && host == "127.0.0.1" && url.port == desktopPort) else { return nil }
    let port = url.port ?? (scheme == "https" ? 443 : 80)
    guard (1...65535).contains(port) else { return nil }
    return "\(scheme)://\(host)" + ((scheme == "https" && port == 443) ? "" : ":\(port)")
}

func siteURL(_ text: String?) -> URL? {
    guard let text, let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
          let host = origin(url), ["", "/"].contains(url.path), url.query == nil, url.fragment == nil else { return nil }
    return URL(string: host + "/")
}

@MainActor
final class Desktop: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    private let local: LocalService
    private let startupCheck: Bool
    private let voice = Voice()
    private var site = siteURL(UserDefaults.standard.string(forKey: "parkingSite"))
        ?? siteURL(Bundle.main.object(forInfoDictionaryKey: "ParkingSiteURL") as? String) ?? localSite
    private var window: NSWindow!
    private var web: WKWebView!
    private var previous: NSRunningApplication?
    private var hotkeys: [EventHotKeyRef] = []
    private var handler: EventHandlerRef?
    private var holding = false
    private var navigationID = UUID()
    private var aiBusy = false
    private var saveBusy = false
    private var showingFallback = false
    private var voiceIntent = UUID()
    private var voiceOwner: String?

    init(checkStorage: URL? = nil) {
        local = LocalService(storage: checkStorage)
        startupCheck = checkStorage != nil
        super.init()
        if startupCheck { site = localSite }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        let config = WKWebViewConfiguration()
        if startupCheck { config.websiteDataStore = .nonPersistent() }
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "parking")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760),
                          styleMask: [.titled, .resizable, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.minSize = NSSize(width: 390, height: 460)
        window.title = "灵感停车场"
        window.contentView = web
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.center()
        makeMenu()
        let shortcutsReady = startupCheck || registerKeys()
        voice.status = { [weak self] text in self?.send("parkingVoiceStatus", ["text": text]) }
        voice.result = { [weak self] text in self?.deliverTranscript(text) }
        load()
        if !startupCheck { show() }
        if !shortcutsReady { alert("快捷键被其他应用占用", "仍可从「灵感」菜单打开快速记录，或直接在窗口中按语音按钮。") }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { show(); return true }
    func applicationWillTerminate(_ notification: Notification) {
        voice.cancel()
        for key in hotkeys { UnregisterEventHotKey(key) }
        if let handler { RemoveEventHandler(handler) }
        local.stop()
    }
    func windowWillClose(_ notification: Notification) { cancelVoice(); previous = nil }

    func alert(_ title: String, _ message: String) {
        if startupCheck { fputs(title + " " + message + "\n", stderr); local.stop(); exit(1) }
        let a = NSAlert(); a.messageText = title; a.informativeText = message; a.runModal()
    }
    private func show() { window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }
    private func beginVoice() {
        voiceIntent = UUID()
        let attempt = voiceIntent
        web.evaluateJavaScript("window.parkingOwnerToken?.()") { [weak self] value, _ in
            guard let self, attempt == self.voiceIntent, let owner = value as? String, !owner.isEmpty,
                  let url = self.web.url, origin(url) == origin(self.site) else { return }
            if let previous = self.voiceOwner, previous != owner { self.voice.cancel() }
            self.voiceOwner = owner
            self.voice.begin()
        }
    }
    private func endVoice() { voiceIntent = UUID(); voice.end() }
    private func cancelVoice() { voiceIntent = UUID(); voiceOwner = nil; holding = false; voice.cancel() }
    private func deliverTranscript(_ text: String) {
        guard let owner = voiceOwner, let url = web.url, origin(url) == origin(site) else { return }
        voiceOwner = nil
        // Check and insert within one JS turn so logout cannot interleave between them.
        let script = "return window.parkingOwnerToken?.() === owner && window.parkingCapture?.(text, owner) === true"
        web.callAsyncJavaScript(script, arguments: ["text":text,"owner":owner], in: nil, in: .page) { _ in }
    }

    private func makeMenu() {
        let menu = NSMenu()
        let app = NSMenu()
        app.addItem(withTitle: "设置同步站点…", action: #selector(settings), keyEquivalent: ",").target = self
        app.addItem(withTitle: "导入本机预览数据库…", action: #selector(importPreview), keyEquivalent: "").target = self
        app.addItem(withTitle: "认领本机旧版灵感…", action: #selector(claim), keyEquivalent: "").target = self
        app.addItem(.separator())
        app.addItem(withTitle: "退出灵感停车场", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        menu.addItem(withTitle: "灵感停车场", action: nil, keyEquivalent: "").submenu = app
        let edit = NSMenu(title: "编辑")
        for (title, action, key) in [("撤销","undo:","z"),("剪切","cut:","x"),("复制","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        menu.addItem(withTitle: "编辑", action: nil, keyEquivalent: "").submenu = edit
        let cards = NSMenu(title: "灵感")
        cards.addItem(withTitle: "快速记录文字（⌥⌘I）", action: #selector(quickMenu), keyEquivalent: "").target = self
        cards.addItem(withTitle: "按住 ⌥⌘U 录音，松开转写", action: nil, keyEquivalent: "")
        cards.addItem(withTitle: "重新连接", action: #selector(load), keyEquivalent: "r").target = self
        menu.addItem(withTitle: "灵感", action: nil, keyEquivalent: "").submenu = cards
        NSApp.mainMenu = menu
    }

    @objc private func settings() {
        show()
        let a = NSAlert(); a.messageText = "同步站点"
        a.informativeText = "这个站点的首页将接收你的账号和同步数据，也能调用本机模型、请求麦克风录音和弹出文件保存面板。只填写你信任的灵感停车场站点。"
        let field = NSTextField(string: site.absoluteString); field.frame.size = NSSize(width: 380, height: 24)
        a.accessoryView = field; a.window.initialFirstResponder = field
        a.addButton(withTitle: "使用此站点"); a.addButton(withTitle: "取消"); a.addButton(withTitle: "使用本机")
        let choice = a.runModal()
        guard choice != .alertSecondButtonReturn else { return }
        guard let next = choice == .alertThirdButtonReturn ? localSite : siteURL(field.stringValue) else {
            alert("站点地址无效", "请输入完整的 HTTPS 站点首页地址。"); return
        }
        guard next != site else { return }
        cancelVoice()
        site = next
        UserDefaults.standard.set(site.absoluteString, forKey: "parkingSite")
        load()
    }

    @objc private func claim() {
        guard site == localSite else { alert("请先切换到本机", "在「设置同步站点」中选择「使用本机」，登录本地账号后再认领旧版灵感。"); return }
        let a = NSAlert(); a.messageText = "将旧版灵感归入本地账号"
        a.informativeText = "输入已在本机注册的账号。此操作归入本机数据库；在网站上注册的账号有独立的数据。"
        let email = NSTextField(); email.placeholderString = "本地账号邮箱"
        let password = NSSecureTextField(); password.placeholderString = "本地账号密码"
        let stack = NSStackView(views: [email, password]); stack.orientation = .vertical; stack.alignment = .leading
        stack.frame.size = NSSize(width: 330, height: 54)
        for field in [email,password] { field.widthAnchor.constraint(equalToConstant: 330).isActive = true }
        a.accessoryView = stack; a.window.initialFirstResponder = email; email.nextKeyView = password
        a.addButton(withTitle: "认领到此账号"); a.addButton(withTitle: "取消")
        guard a.runModal() == .alertFirstButtonReturn else { return }
        do { let count = try local.claim(email.stringValue, password.stringValue); alert("已完成认领", "归入账号的旧版灵感共 \(count) 条。"); load() }
        catch { alert("未能认领", error.localizedDescription) }
    }
    @objc private func importPreview() {
        guard site == localSite else { alert("请先切换到本机", "此操作导入独立的本机数据库。"); return }
        let panel = NSOpenPanel()
        panel.title = "选择灵感停车场预览数据库 ideas.sqlite3"
        panel.message = "仅在桌面库为空时可导入。原预览文件保持原位，导入后使用预览版账号登录。可按 ⌘⇧. 显示隐藏目录。"
        panel.showsHiddenFiles = true; panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let file = panel.url else { return }
        cancelVoice(); web.stopLoading(); local.stop()
        do { try local.importPreview(file); alert("已导入本地预览", "现在可以使用已有的本地账号登录。未认领的旧版灵感可从应用菜单认领。") }
        catch { alert("未能导入", error.localizedDescription) }
        load()
    }

    private func registerKeys() -> Bool {
        var specs = [EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
                     EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased))]
        let callback: EventHandlerUPP = { _, event, data in
            guard let event, let data else { return OSStatus(eventNotHandledErr) }
            var id = EventHotKeyID()
            guard GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                                    nil, MemoryLayout<EventHotKeyID>.size, nil, &id) == noErr, id.signature == 0x5041524b else { return OSStatus(eventNotHandledErr) }
            let down = GetEventKind(event) == UInt32(kEventHotKeyPressed)
            let controller = Unmanaged<Desktop>.fromOpaque(data).takeUnretainedValue()
            DispatchQueue.main.async { controller.key(id.id, down: down) }
            return noErr
        }
        guard InstallEventHandler(GetApplicationEventTarget(), callback, specs.count, &specs,
                                  Unmanaged.passUnretained(self).toOpaque(), &handler) == noErr else { return false }
        for (id, code) in [(1, kVK_ANSI_I), (2, kVK_ANSI_U)] {
            var key: EventHotKeyRef?
            let result = RegisterEventHotKey(UInt32(code), UInt32(cmdKey | optionKey), EventHotKeyID(signature: 0x5041524b, id: UInt32(id)),
                                             GetApplicationEventTarget(), 0, &key)
            if result == noErr, let key { hotkeys.append(key) }
        }
        return hotkeys.count == 2
    }
    @objc private func quickMenu() { key(1, down: true) }
    private func key(_ id: UInt32, down: Bool) {
        if id == 2 && !down { holding = false; endVoice(); return }
        guard down, !(id == 2 && holding) else { return }
        if id == 2 { holding = true }
        let front = NSWorkspace.shared.frontmostApplication
        if front?.processIdentifier != ProcessInfo.processInfo.processIdentifier { previous = front }
        show()
        send("parkingQuickCapture") { [weak self] ready in
            guard let self, ready, id == 2, self.holding else { return }
            self.beginVoice()
        }
    }

    private func send(_ function: String, _ args: [String: Any] = [:], then: ((Bool) -> Void)? = nil) {
        guard let url = web.url, origin(url) == origin(site) else { then?(false); return }
        let js = args["text"] == nil ? "return window.\(function)?.()" : "return window.\(function)?.(text)"
        web.callAsyncJavaScript(js, arguments: args, in: nil, in: .page) { result in
            then?((try? result.get() as? Bool) == true)
        }
    }

    @objc private func load() {
        navigationID = UUID()
        let id = navigationID
        showingFallback = false
        if site != localSite { web.load(URLRequest(url: site)); return }
        Task {
            do {
                try await local.ensureRunning()
                guard id == navigationID else { return }
                web.load(URLRequest(url: site))
            } catch {
                guard id == navigationID else { return }
                alert("本机服务暂时无法连接", error.localizedDescription)
            }
        }
    }

    private func offline() {
        guard site != localSite, !showingFallback, let file = Bundle.main.url(forResource: "offline", withExtension: "html"),
              let page = try? String(contentsOf: file, encoding: .utf8) else { return }
        showingFallback = true
        web.loadSimulatedRequest(URLRequest(url: site), responseHTML: page)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame?.isMainFrame == true, let url = action.request.url, origin(url) == origin(site) else {
            decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard response.isForMainFrame, let url = response.response.url, origin(url) == origin(site) else { decisionHandler(.cancel); return }
        if let http = response.response as? HTTPURLResponse, http.statusCode >= 500 { decisionHandler(.cancel); offline(); return }
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { offline() }
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { cancelVoice() }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard startupCheck else { return }
        Task {
            let code = """
            const s = await fetch('/api/session').then(r => r.json());
            const signup = document.querySelector('#auth-form');
            const save = document.querySelector('#capture-submit');
            let authorizedBridge = false;
            try { await window.webkit.messageHandlers.parking.postMessage({action:'checkLocalPage'}); }
            catch(e) { authorizedBridge = String(e).includes('不支持此操作'); }
            if (!signup || !save || typeof window.parkingQuickCapture !== 'function' ||
                typeof window.ParkingFeatures?.exportIdeas !== 'function' || s.authorized || !authorizedBridge) return false;
            const el = id => document.getElementById(id);
            const waitFor = async check => {
                for(let i=0;i<100;i++){if(check()) return; await new Promise(r=>setTimeout(r,40));}
                throw Error('验收步骤超时');
            };
            el('auth-toggle').click();
            el('auth-email').value = 'release-check@example.invalid';
            el('auth-password').value = 'Synthetic-only-2026';
            signup.requestSubmit();
            await waitFor(()=>!el('app-screen').hidden);
            const features = window.ParkingFeatures;
            const owner = (await fetch('/api/session').then(r => r.json())).user;
            const info = await features.managedStatus(owner);
            if (!features.canDownloadModel() || !info.supported || info.state !== 'missing' ||
                (await features.models('builtin', owner)).length) throw Error('本机模型状态与账号查询未通过');
            let refused = false;
            try { await features.managedInstall({...owner, accountKey:'invalid-test-owner'}); }
            catch(e) { refused = String(e).includes('账号已切换'); }
            if (!refused) throw Error('本机模型安装未校验账号');
            try { await window.webkit.messageHandlers.parking.postMessage({action:'managed-install'}); return false; }
            catch(e) { if (!String(e).includes('不支持此操作')) throw e; }
            const original = '先问两个人，不要发问卷。';
            let copied = '';
            window.ParkingFeatures.models = async () => [];
            Object.defineProperty(navigator, 'clipboard', {value:{writeText: async text => {copied = text;}}});
            el('new-idea').value = original;
            el('organize-new').click();
            await waitFor(()=>!el('quick-ai-copy').hidden);
            el('quick-ai-install').click();
            await waitFor(()=>el('download-model-dialog').open && !el('download-model-start').hidden &&
                !el('download-model-start').disabled);
            if ((await features.managedStatus(owner)).state !== 'missing') throw Error('确认前已启动模型下载');
            el('download-model-dialog').close();
            el('quick-ai-copy').click();
            await waitFor(()=>copied.includes(original));
            return copied.includes('保留原意') && el('new-idea').value === original;
            """
            do {
                let result = try await web.callAsyncJavaScript(code, arguments: [:], in: nil, contentWorld: .page)
                guard (result as? Bool) == true else { throw ParkingError("登录页、导出接口或受信页面消息桥未通过。") }
                print("PASS 独立启动、WKWebView 注册、受信桥、本机模型权限、下载前确认、无模型时保留原稿并复制提示词。")
                local.stop(); exit(0)
            } catch { fputs(error.localizedDescription + "\n",stderr); local.stop(); exit(1) }
        }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { cancelVoice(); load() }

    private func trusted(_ message: WKScriptMessage) -> Bool {
        guard site != localSite || local.running, message.frameInfo.isMainFrame, message.webView === web, let url = web.url, origin(url) == origin(site),
              let frame = message.frameInfo.request.url, origin(frame) == origin(site) else { return false }
        let s = message.frameInfo.securityOrigin
        let port = s.port == 0 ? "" : ":\(s.port)"
        guard let frameURL = URL(string: "\(s.protocol)://\(s.host)\(port)") else { return false }
        return origin(frameURL) == origin(site)
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard trusted(message), let m = message.body as? [String: Any], let action = m["action"] as? String else {
            replyHandler(nil, "来源无效。"); return
        }
        switch action {
        case "voiceStart": beginVoice(); replyHandler(true, nil)
        case "voiceStop": endVoice(); replyHandler(true, nil)
        case "voiceCancel", "sessionChanged": cancelVoice(); previous = nil; replyHandler(true,nil)
        case "captureSaved":
            previous?.activate(options: []); previous = nil; replyHandler(true, nil)
        case "saveFile": save(m, reply: replyHandler)
        case "ai", "models":
            guard let provider = m["provider"] as? String else { replyHandler(nil,"请选择模型服务。"); return }
            let isGeneration = action == "ai"
            if isGeneration && aiBusy { replyHandler(nil, "正在处理上一条灵感。"); return }
            if isGeneration { aiBusy = true }
            Task {
                defer { if isGeneration { aiBusy = false } }
                do {
                    if !isGeneration { let (_, names) = try await LocalAI.inventory(provider); replyHandler(names,nil); return }
                    guard let model = m["model"] as? String, let mode = m["mode"] as? String, let card = m["card"] as? [String: Any] else { throw ParkingError("整理请求有误。") }
                    let result = try await LocalAI.generate(provider: provider, model: model, mode: mode, card: card)
                    guard trusted(message) else { throw ParkingError("已切换站点，请重新选择灵感。") }
                    replyHandler(result,nil)
                } catch { replyHandler(nil,error.localizedDescription) }
            }
        default: replyHandler(nil, "不支持此操作。")
        }
    }

    private func save(_ m: [String: Any], reply: @escaping (Any?,String?) -> Void) {
        guard !saveBusy, let name = m["name"] as? String, !name.isEmpty, name.count < 160,
              name == (name as NSString).lastPathComponent, !name.hasPrefix("."), !name.contains(":"),
              name.rangeOfCharacter(from: .controlCharacters) == nil,
              ["md","txt","docx"].contains((name as NSString).pathExtension.lowercased()),
              let encoded = m["base64"] as? String, encoded.utf8.count <= 22_369_624,
              let data = Data(base64Encoded: encoded), data.count <= 16 * 1024 * 1024 else {
            reply(nil,"文件无效、超过 16 MB 或已有保存窗口。"); return
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        if let type = UTType(filenameExtension: (name as NSString).pathExtension) { panel.allowedContentTypes = [type] }
        saveBusy = true
        panel.beginSheetModal(for: window) { [weak self] answer in
            self?.saveBusy = false
            guard answer == .OK, let url = panel.url else { reply(false,nil); return }
            do { try data.write(to: url, options: .atomic); reply(true,nil) } catch { reply(nil,error.localizedDescription) }
        }
    }
}
