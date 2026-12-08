import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers

@main
struct HomeworkDocumentTests {
    static func main() throws {
        try textImports()
        try wordImports()
        try portableDocumentImports()
        try imageImports()
        try invalidImports()
        print("NLPpro native document tests passed: TXT, Markdown, DOCX, PDF, scanned PDF, PNG, limits, and invalid inputs.")
    }

    private static func textImports() throws {
        let raw = Data("\u{FEFF}1. 说明加一平滑。\r\n2. 对比不同窗口。".utf8)
        for name in ["assignment.txt", "assignment.md", "assignment.markdown"] {
            let result = try HomeworkDocument.read(data: raw, name: name)
            try check(result.name == name && result.sections.count == 1, "one text section per short file")
            try check(result.sections[0].location == "第 1–2 行", "text line anchors")
            try check(result.sections[0].text == "1. 说明加一平滑。\n2. 对比不同窗口。", "BOM and CRLF normalization")
        }
        let long = try HomeworkDocument.read(data: Data(("1. " + String(repeating: "测", count: 31_000)).utf8), name: "long.txt")
        try check(long.sections.map(\.text).joined().count == 30_000, "character cap")
        try check(long.warnings.contains { $0.contains("30000") }, "character cap warning")
    }

    private static func wordImports() throws {
        let body = """
        <?xml version="1.0" encoding="UTF-8"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                    xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
          <w:body>
            <w:p><w:r><w:t>1. 计算 Bigram 分母。</w:t></w:r></w:p>
            <w:tbl><w:tr><w:tc><w:p><w:r><w:t>固定前词：开始</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
            <w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>A &amp; B</w:t><w:tab/><w:t>保留正文</w:t></w:r></w:p>
            <w:p><m:oMath><m:r><m:t>x+y</m:t></m:r></m:oMath></w:p>
          </w:body>
        </w:document>
        """
        let result = try HomeworkDocument.read(data: wordArchive(body), name: "exercise.docx")
        let text = result.sections.map(\.text).joined(separator: "\n")
        try check(text.contains("1. 计算 Bigram 分母。\n固定前词：开始"), "Word paragraph and table order")
        try check(text.contains("A & B\t保留正文\nx+y"), "Word escaping and formula literal")
        try check(result.sections[0].location.hasPrefix("正文第"), "Word body anchors")
        try check(result.warnings.contains { $0.contains("自动编号") }, "Word numbering warning")
        try check(result.warnings.contains { $0.contains("公式") }, "Word formula warning")
        let detached = """
        <?xml version="1.0"?>
        <!DOCTYPE document SYSTEM "file:///does-not-exist">
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body><w:p><w:r><w:t>0123456789012</w:t></w:r></w:p></w:body></w:document>
        """
        try expectError("无法读取这个 Word 文件", data: wordArchive(detached), name: "external.docx")
    }

    private static func portableDocumentImports() throws {
        let raster = makeImage(text: "Compute Bigram probabilities using add-one smoothing.")
        let pdf = makePDF([
            .text("Explain a causal attention mask for next-token prediction."),
            .image(raster),
            .text("Compare NER exact entity matching with token accuracy."),
        ])
        let result = try HomeworkDocument.read(data: pdf, name: "mixed.pdf")
        try check(result.sections.map(\.location) == ["第 1 页", "第 2 页（OCR）", "第 3 页"], "PDF anchors and OCR fallback")
        try check(result.sections[0].text.contains("causal attention mask"), "original PDF text")
        try check(result.sections[1].text.lowercased().contains("bigram probabilities"), "raster PDF OCR")
        try check(result.sections[2].text.contains("exact entity matching"), "later PDF text")
        try check(result.warnings.contains { $0.contains("扫描页") }, "OCR notice")

        let many = makePDF((1...25).map { .text("Homework exercise, page \($0). Show your reasoning.") })
        let capped = try HomeworkDocument.read(data: many, name: "many.pdf")
        try check(capped.sections.count == 24 && capped.sections.last?.location == "第 24 页", "PDF page cap")
        try check(capped.warnings.contains { $0.contains("前 24 页") }, "PDF page cap warning")

        let locked = makePDF([.text("This paragraph is inside a password-protected PDF.")], encrypted: true)
        try expectError("打开密码", data: locked, name: "locked.pdf")
    }

    private static func imageImports() throws {
        let image = makeImage(text: "Describe the difference between CBOW and Skip-gram.")
        let result = try HomeworkDocument.read(data: pngData(image), name: "exercise.png")
        try check(result.sections[0].location == "图片文字（OCR）", "image OCR anchor")
        try check(result.sections[0].text.lowercased().contains("cbow"), "image OCR text")

        let chinese = makeImage(text: "计算二元语法模型的条件概率。", fontName: "PingFangSC-Regular")
        let chineseResult = try HomeworkDocument.read(data: pngData(chinese), name: "exercise-zh.png")
        try check(chineseResult.sections[0].text.contains("条件概率"), "Simplified Chinese image OCR")
    }

    private static func pngData(_ image: CGImage) throws -> Data {
        let data = NSMutableData()
        let encoder = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(encoder, image, nil)
        try check(CGImageDestinationFinalize(encoder), "PNG fixture encoding")
        return data as Data
    }

    private static func invalidImports() throws {
        try expectError("请导入", data: Data("hello".utf8), name: "exercise.pages")
        try expectError("UTF-8", data: Data([0xFF, 0xFF]), name: "bad.txt")
        try expectError("没有读到", data: Data(" \n\n ".utf8), name: "blank.txt")
        try expectError("无法读取这份 PDF", data: Data("bad!".utf8), name: "bad.pdf")
        try expectError("无法读取这张图片", data: Data("bad!".utf8), name: "bad.jpg")
        try expectError("12 MiB", data: Data(count: HomeworkDocument.byteLimit + 1), name: "too-big.txt")
    }

    private static func expectError(_ message: String, data: Data, name: String) throws {
        do {
            _ = try HomeworkDocument.read(data: data, name: name)
            throw TestFailure(message: "expected failure for \(name)")
        } catch let error as TestFailure {
            throw error
        } catch {
            try check(error.localizedDescription.contains(message), "error for \(name): \(error.localizedDescription)")
        }
    }

    private static func check(_ condition: @autoclosure () -> Bool, _ label: String) throws {
        if !condition() { throw TestFailure(message: label) }
    }

    private enum PDFContent { case text(String), image(CGImage) }

    private static func makePDF(_ pages: [PDFContent], encrypted: Bool = false) -> Data {
        let data = NSMutableData()
        var bounds = CGRect(x: 0, y: 0, width: 612, height: 792)
        let consumer = CGDataConsumer(data: data)!
        let passwords: [CFString: String] = [kCGPDFContextUserPassword: "fixture-pw", kCGPDFContextOwnerPassword: "fixture-owner"]
        let context = CGContext(consumer: consumer, mediaBox: &bounds, encrypted ? passwords as CFDictionary : nil)!
        for content in pages {
            context.beginPDFPage(nil)
            switch content {
            case .text(let text):
                draw(text, in: context, x: 45, y: 700, fontSize: 16)
            case .image(let image):
                context.draw(image, in: CGRect(x: 25, y: 600, width: 560, height: 140))
            }
            context.endPDFPage()
        }
        context.closePDF()
        return data as Data
    }

    private static func makeImage(text: String, fontName: String = "Helvetica") -> CGImage {
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let context = CGContext(data: nil, width: 1_400, height: 350, bitsPerComponent: 8,
                                bytesPerRow: 0, space: colorSpace,
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: 1_400, height: 350))
        draw(text, in: context, x: 45, y: 170, fontSize: 44, fontName: fontName)
        return context.makeImage()!
    }

    private static func draw(_ text: String, in context: CGContext, x: CGFloat, y: CGFloat, fontSize: CGFloat,
                             fontName: String = "Helvetica") {
        let attributes: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName(fontName as CFString, fontSize, nil),
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1),
        ]
        context.textMatrix = .identity
        context.textPosition = CGPoint(x: x, y: y)
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
        CTLineDraw(line, context)
    }

    private static func wordArchive(_ document: String) throws -> Data {
        let fileManager = FileManager.default
        let directory = fileManager.temporaryDirectory.appendingPathComponent("nlppro-docx-test-\(UUID().uuidString)", isDirectory: true)
        let word = directory.appendingPathComponent("word", isDirectory: true)
        try fileManager.createDirectory(at: word, withIntermediateDirectories: true)
        defer { try? fileManager.removeItem(at: directory) }
        try Data(document.utf8).write(to: word.appendingPathComponent("document.xml"))
        let file = directory.appendingPathComponent("exercise.docx")
        let zip = Process()
        zip.executableURL = URL(fileURLWithPath: "/usr/bin/zip")
        zip.currentDirectoryURL = directory
        zip.arguments = ["-q", file.path, "word/document.xml"]
        try zip.run()
        zip.waitUntilExit()
        try check(zip.terminationStatus == 0, "DOCX fixture archive")
        return try Data(contentsOf: file)
    }

    private struct TestFailure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }
}
