import AppKit
import WebKit

@main
@MainActor
struct NLPpro {
    static func main() {
        let application = NSApplication.shared
        let delegate = PracticeWindow()
        application.delegate = delegate
        application.setActivationPolicy(delegate.selfTest ? .accessory : .regular)
        withExtendedLifetime(delegate) { application.run() }
    }
}

@MainActor
private final class PracticeWindow: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    let selfTest = CommandLine.arguments.contains("--self-test") || CommandLine.arguments.contains("--self-test-homework")
    private let homeworkTest = CommandLine.arguments.contains("--self-test-homework")
    private var window: NSWindow?
    private var webDirectory: URL?
    private var checkingResume = false
    private var homework: HomeworkBridge?

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let assets = Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true),
              FileManager.default.isReadableFile(atPath: assets.appendingPathComponent("index.html").path) else {
            fail("应用资源缺失。请从 GitHub 重新下载 NLPpro。")
            return
        }
        webDirectory = assets.resolvingSymlinksInPath()

        let configuration = WKWebViewConfiguration()
        if selfTest {
            configuration.websiteDataStore = .nonPersistent()
        }
        let mode: HomeworkModel.Mode
        if homeworkTest && CommandLine.arguments.contains("--expect-rules") {
            mode = .disabled
        } else if homeworkTest && CommandLine.arguments.contains("--cpu-only") {
            mode = .cpuOnly
        } else {
            mode = .automatic
        }
        let homework = HomeworkBridge(assets: assets, mode: mode)
        configuration.userContentController.add(homework, name: "homework")
        let browser = WKWebView(frame: .zero, configuration: configuration)
        homework.attach(to: browser)
        self.homework = homework
        let paper = NSColor(srgbRed: 232 / 255.0, green: 219 / 255.0, blue: 186 / 255.0, alpha: 1)
        browser.underPageBackgroundColor = paper
        browser.navigationDelegate = self
        let frame = NSRect(x: 0, y: 0, width: 1110, height: 820)
        let window = NSWindow(contentRect: frame,
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.title = "NLPpro"
        window.backgroundColor = paper
        window.isReleasedWhenClosed = false
        window.contentMinSize = NSSize(width: 390, height: 450)
        window.contentView = browser
        window.center()
        self.window = window

        if selfTest {
            DispatchQueue.main.asyncAfter(deadline: .now() + (homeworkTest ? 100 : 25)) {
                self.fail("NLPpro startup timed out.")
            }
        } else {
            installMenus()
            window.makeKeyAndOrderFront(nil)
            if #available(macOS 14.0, *) {
                NSApp.activate()
            } else {
                NSApp.activate(ignoringOtherApps: true)
            }
        }
        browser.loadFileURL(assets.appendingPathComponent("index.html"), allowingReadAccessTo: assets)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationWillTerminate(_ notification: Notification) {
        homework?.clear()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else {
            decisionHandler(.cancel)
            return
        }
        if let directory = webDirectory, url.isFileURL,
           url.resolvingSymlinksInPath().path.hasPrefix(directory.path + "/") {
            decisionHandler(.allow)
            return
        }
        if action.navigationType == .linkActivated, url.scheme == "https",
           url.host == "github.com" || homework?.allowsSource(url) == true {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as? URLError)?.code == .cancelled { return }
        fail(error.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard selfTest else { return }
        if homeworkTest {
            Task {
                do {
                    let message = try await HomeworkSelfTest.run(in: webView, bridge: homework)
                    print(message)
                    exit(EXIT_SUCCESS)
                } catch {
                    fail(error.localizedDescription)
                }
            }
            return
        }
        if checkingResume {
            webView.evaluateJavaScript("""
            document.querySelector('[data-stage="transfer"]').getAttribute('aria-current') === 'step'
                && document.getElementById('answer-input').value === ''
                && document.getElementById('solution').hidden
            """) { result, error in
                if (result as? Bool) == true, error == nil {
                    print("NLPpro native self-test passed: practice, retry, equivalence, transfer, and resume.")
                    exit(EXIT_SUCCESS)
                }
                self.fail(error?.localizedDescription ?? "NLPpro could not resume its current exercise.")
            }
            return
        }
        let checks = """
        (() => {
          const input = document.getElementById('answer-input');
          const form = document.getElementById('answer-form');
          const feedback = document.getElementById('feedback');
          const advance = document.getElementById('advance');
          const solution = document.getElementById('solution');
          const illustration = document.querySelector('.intro-art');
          if (!input || !form || !feedback || !advance || !solution || !solution.hidden || !advance.disabled) return false;
          if (!illustration || illustration.naturalWidth === 0) return false;
          function submit(value) {
            input.value = value;
            input.dispatchEvent(new Event('input', {bubbles:true}));
            form.requestSubmit();
            return feedback.dataset.status;
          }
          if (submit('11') !== 'retry' || !advance.disabled || !solution.hidden) return false;
          if (submit('十二') !== 'correct' || advance.disabled || !solution.hidden) return false;
          advance.click();
          return document.querySelector('[data-stage="transfer"]').getAttribute('aria-current') === 'step'
              && input.value === '' && solution.hidden;
        })()
        """
        webView.evaluateJavaScript(checks) { result, error in
            if let error {
                self.fail(error.localizedDescription)
            } else if let passed = result as? Bool, passed {
                self.checkingResume = true
                webView.reload()
            } else {
                self.fail("NLPpro bundled practice could not complete its first task.")
            }
        }
    }

    private func installMenus() {
        let menu = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            let submenu = NSMenu(title: title)
            item.submenu = submenu
            menu.addItem(item)
            return submenu
        }
        let app = submenu("NLPpro")
        app.addItem(withTitle: "关于 NLPpro", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "退出 NLPpro", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let file = submenu("文件")
        let importItem = file.addItem(withTitle: "导入作业…", action: #selector(openHomework(_:)), keyEquivalent: "o")
        importItem.target = self

        let edit = submenu("编辑")
        edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = edit.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        NSApp.mainMenu = menu
    }

    @objc private func openHomework(_ sender: Any?) {
        homework?.pickFile()
    }

    private func fail(_ message: String) {
        if selfTest {
            FileHandle.standardError.write(Data((message + "\n").utf8))
            exit(EXIT_FAILURE)
        }
        let alert = NSAlert()
        alert.messageText = "无法打开 NLPpro"
        alert.informativeText = message
        alert.runModal()
        NSApp.terminate(nil)
    }
}
