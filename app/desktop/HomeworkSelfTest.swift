import WebKit

@MainActor
enum HomeworkSelfTest {
    private enum Failure: LocalizedError {
        case unexpected(String)

        var errorDescription: String? {
            switch self {
            case .unexpected(let message): return message
            }
        }
    }

    static func run(in browser: WKWebView) async throws -> String {
        let sample = """
        # NLP 综合练习
        请写出计算过程，并在课堂上核对。
        1. Bigram 加一平滑。固定前词「开始」，候选后词「学」「玩」「读」的计数依次为 2、0、1。写出加一后的分母和 P(玩|开始)。
        2. 用 TF-IDF 对词项排序。一个词在当前文档出现三次，但全语料只在这一个文档出现。解释 TF 和 IDF 各统计什么。
        3. 给定标签 B-ORG、I-ORG、O、B-PER。根据 BIO 标注写出每个实体的边界和类别。
        提交方式：课堂纸笔核对。
        """
        let dropScript = """
            const files = new DataTransfer();
            files.items.add(new File([sample], '综合练习.md', {type: 'text/markdown'}));
            document.getElementById('homework-drop').dispatchEvent(new DragEvent('drop', {
                bubbles: true, cancelable: true, dataTransfer: files
            }));
            """
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            browser.callAsyncJavaScript(dropScript, arguments: ["sample": sample], in: nil, in: .page) { result in
                continuation.resume(with: result.map { _ in () })
            }
        }

        let deadline = Date().addingTimeInterval(90)
        var snapshot: [String: Any] = [:]
        while Date() < deadline {
            let content = try await browser.evaluateJavaScript("""
                (() => {
                    const workspace = document.getElementById('homework-workspace');
                    return {
                      ready: !workspace.hidden && document.getElementById('homework-drop').dataset.working === 'false',
                      engine: workspace.dataset.engine || '',
                      modelCount: Number(workspace.dataset.modelQuestionCount || '0'),
                      questions: document.querySelectorAll('#homework-questions [data-question]').length,
                      warnings: document.getElementById('homework-warnings')?.textContent || '',
                      error: document.getElementById('homework-error')?.textContent || ''
                    };
                })()
                """)
            snapshot = content as? [String: Any] ?? [:]
            if snapshot["ready"] as? Bool == true { break }
            try await Task.sleep(nanoseconds: 250_000_000)
        }
        guard snapshot["ready"] as? Bool == true, snapshot["questions"] as? Int == 3 else {
            throw Failure.unexpected("Homework did not render three questions: \(snapshot)")
        }
        let engine = snapshot["engine"] as? String ?? ""
        let modelCount = snapshot["modelCount"] as? Int ?? 0
        if CommandLine.arguments.contains("--expect-model") && modelCount != 3 {
            throw Failure.unexpected("Expected three grounded questions from a real local model: \(snapshot)")
        }
        if CommandLine.arguments.contains("--expect-rules") && (modelCount != 0 || engine != "本地规则识别") {
            throw Failure.unexpected("Expected the local rules fallback: \(snapshot)")
        }
        let crossCheck = try await browser.evaluateJavaScript("""
            (() => {
                const items = Array.from(document.querySelectorAll('#homework-questions [data-question]'));
                const expected = [['Bigram 加一平滑', '加一平滑'], ['用 TF-IDF', 'TF-IDF'], ['给定标签', 'BIO']];
                const correct = items.every((item, index) => {
                    item.click();
                    return document.getElementById('homework-question-text').textContent.includes(expected[index][0])
                        && document.getElementById('homework-question-location').textContent.includes('行')
                        && document.getElementById('homework-matches').textContent.includes(expected[index][1])
                        && document.querySelector('#homework-matches a[href^="https:"]');
                });
                document.getElementById('homework-clear').click();
                return correct && document.getElementById('homework-open').hidden;
            })()
            """)
        guard crossCheck as? Bool == true else {
            throw Failure.unexpected("Homework original text, local cards or clear action did not match the fixture.")
        }
        return "NLPpro homework self-test passed: 3 original questions and sourced knowledge cards, \(engine), \(modelCount) model-grounded."
    }
}
