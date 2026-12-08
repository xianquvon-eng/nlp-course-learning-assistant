import AppKit
import UniformTypeIdentifiers
import WebKit

@MainActor
final class HomeworkBridge: NSObject, WKScriptMessageHandler {
    private struct Event: Encodable {
        let type: String
        var message: String? = nil
        var stage: String? = nil
        var name: String? = nil
        var available: Bool? = nil
        var engine: String? = nil
        var document: HomeworkDocument? = nil
        var modelQuestions: [HomeworkModelQuestion]? = nil
        var warnings: [String]? = nil
        var refining: Bool? = nil
    }

    private enum Input: Sendable {
        case file(URL)
        case dropped(Data, String)

        var name: String {
            switch self {
            case .file(let url): return url.lastPathComponent
            case .dropped(_, let name): return name
            }
        }

        func read() throws -> HomeworkDocument {
            switch self {
            case .file(let url):
                let info = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
                guard info.isRegularFile == true, let size = info.fileSize else {
                    throw Failure.file
                }
                guard size <= HomeworkDocument.byteLimit else { throw Failure.size }
                return try HomeworkDocument.read(data: Data(contentsOf: url, options: .mappedIfSafe), name: name)
            case .dropped(let data, _):
                return try HomeworkDocument.read(data: data, name: name)
            }
        }
    }

    private enum Failure: LocalizedError {
        case file, size

        var errorDescription: String? {
            switch self {
            case .file: return "请选择一个可读取的作业文件。"
            case .size: return "文件超过 12 MB，请先拆成较小的文件。"
            }
        }
    }

    private let topics: [HomeworkTopic]
    private let sourceHosts: Set<String>
    private let mode: HomeworkModel.Mode
    private weak var browser: WKWebView?
    private var document: HomeworkDocument?
    private var active: Task<Void, Never>?
    private var revision = UUID()
    private var picker: NSOpenPanel?

    init(assets: URL, mode: HomeworkModel.Mode = .automatic) {
        let catalog = assets.appendingPathComponent("homework-catalog.json")
        let topics = (try? JSONDecoder().decode([HomeworkTopic].self, from: Data(contentsOf: catalog))) ?? []
        self.topics = topics
        self.mode = mode
        sourceHosts = Set(topics.compactMap { URL(string: $0.sourceURL)?.host })
        super.init()
    }

    func attach(to browser: WKWebView) {
        self.browser = browser
    }

    func allowsSource(_ url: URL) -> Bool {
        url.scheme == "https" && url.host.map { sourceHosts.contains($0) } == true
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }
        switch action {
        case "pick": pickFile()
        case "import": importDropped(body)
        case "status":
            reportStatus(HomeworkModel.detect(mode: mode)?.backend)
        case "recheck":
            if let document { startReading(nil, existing: document) }
        case "clear": clear()
        default: break
        }
    }

    func pickFile() {
        guard picker == nil, let window = browser?.window else { return }
        let panel = NSOpenPanel()
        panel.title = "导入作业"
        panel.prompt = "导入"
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowsMultipleSelection = false
        panel.allowedContentTypes = ["pdf", "docx", "txt", "md", "markdown", "png", "jpg", "jpeg", "heic", "tif", "tiff"]
            .compactMap { UTType(filenameExtension: $0) }
        picker = panel
        panel.beginSheetModal(for: window) { [weak self] response in
            self?.picker = nil
            if response == .OK, let url = panel.url {
                self?.importFile(url)
            }
        }
    }

    func importFile(_ url: URL) {
        startReading(.file(url))
    }

    func clear() {
        active?.cancel()
        active = nil
        revision = UUID()
        document = nil
    }

    private func importDropped(_ body: [String: Any]) {
        guard let name = body["name"] as? String, name.count <= 255,
              let base64 = body["data"] as? String else { return }
        guard base64.utf8.count <= (HomeworkDocument.byteLimit + 2) / 3 * 4,
              let data = Data(base64Encoded: base64), data.count <= HomeworkDocument.byteLimit else {
            emit(Event(type: "error", message: "文件过大或读取不完整，请重新导入。"))
            return
        }
        let safeName = (name as NSString).lastPathComponent
        startReading(.dropped(data, safeName))
    }

    private func startReading(_ input: Input?, existing: HomeworkDocument? = nil) {
        active?.cancel()
        let request = UUID()
        revision = request
        document = existing
        let name = input?.name ?? existing?.name
        emit(Event(type: "progress", message: "正在读取题面…", stage: "reading", name: name))
        active = Task { [weak self] in
            guard let self else { return }
            do {
                let found: HomeworkDocument
                if let input {
                    let reader = Task.detached(priority: .userInitiated) { try input.read() }
                    found = try await withTaskCancellationHandler {
                        try await reader.value
                    } onCancel: {
                        reader.cancel()
                    }
                } else if let existing {
                    found = existing
                } else {
                    return
                }
                guard !Task.isCancelled, self.revision == request else { return }
                self.document = found
                await self.analyze(found, revision: request)
            } catch {
                guard !Task.isCancelled, self.revision == request else { return }
                self.emit(Event(type: "error", message: error.localizedDescription))
            }
        }
    }

    private func analyze(_ document: HomeworkDocument, revision: UUID) async {
        emit(Event(type: "result", engine: "本地规则", document: document, refining: true))
        let provider = HomeworkModel.detect(mode: mode)
        reportStatus(provider?.backend)
        guard let provider, !topics.isEmpty else {
            emit(Event(type: "result", engine: "本地规则", document: document, refining: false))
            return
        }
        emit(Event(type: "progress", message: "正在用内置模型核对题目和知识点…", stage: "matching", name: document.name))
        do {
            let report = try await HomeworkModel.analyze(document, topics: topics, provider: provider)
            guard !Task.isCancelled, self.revision == revision else { return }
            reportStatus(report.backend)
            emit(Event(type: "result", engine: report.questions.isEmpty ? "本地规则" : report.backend.label,
                       document: document, modelQuestions: report.questions, warnings: report.warnings, refining: false))
        } catch {
            guard !Task.isCancelled, self.revision == revision else { return }
            emit(Event(type: "result", engine: "本地规则", document: document,
                       warnings: ["内置模型暂时没有返回结果，已保留规则识别。"], refining: false))
        }
    }

    private func reportStatus(_ backend: HomeworkModel.Backend?) {
        if let backend {
            emit(Event(type: "status", message: backend.label, available: true, engine: backend.label))
        } else {
            emit(Event(type: "status", message: "内置模型暂不可用。当前使用本地规则，可重新安装完整版本恢复模型。",
                       available: false, engine: "本地规则"))
        }
    }

    private func emit(_ event: Event) {
        guard let data = try? JSONEncoder().encode(event),
              let object = try? JSONSerialization.jsonObject(with: data) else { return }
        browser?.callAsyncJavaScript("window.NLPproHomeworkUI?.receive(event)",
                                     arguments: ["event": object], in: nil, in: .page, completionHandler: nil)
    }
}
