import AppKit
import Foundation
import ImageIO
import PDFKit
import Vision

struct HomeworkSection: Codable, Sendable {
    let location: String
    let text: String
}

struct HomeworkDocument: Codable, Sendable {
    let name: String
    let sections: [HomeworkSection]
    let warnings: [String]

    static let byteLimit = 12 * 1024 * 1024
    private static let characterLimit = 30_000
    private static let pdfPageLimit = 24
    private static let pdfOCRLimit = 12
    private static let imageExtensions = ["png", "jpg", "jpeg", "heic", "tif", "tiff"]

    static func read(data: Data, name: String) throws -> HomeworkDocument {
        guard data.count <= byteLimit else { throw ImportError.tooLarge }
        guard !data.isEmpty else { throw ImportError.noText }

        let filename = URL(fileURLWithPath: name).lastPathComponent
        let extensionName = (filename as NSString).pathExtension.lowercased()
        var rawSections: [HomeworkSection]
        var warnings: [String] = []
        var sourceWasCapped = false
        switch extensionName {
        case "pdf":
            (rawSections, warnings, sourceWasCapped) = try readPDF(data)
        case "txt", "md", "markdown":
            guard let text = String(data: data, encoding: .utf8), !text.contains("\0") else {
                throw ImportError.textEncoding
            }
            (rawSections, sourceWasCapped) = lineSections(text, prefix: "")
        case "docx":
            let word = try readWord(data)
            (rawSections, sourceWasCapped) = lineSections(word.text, prefix: "正文")
            if word.hasNonTextContent {
                warnings.append("Word 文档含有图片或复杂公式，请对照原文件核对。")
            }
            if word.hasAutomaticNumbering {
                warnings.append("Word 自动编号的题号请对照原文件核对。")
            }
        case let imageType where imageExtensions.contains(imageType):
            let (image, multipleFrames) = try readImage(data)
            let result = try recognize(image)
            rawSections = [HomeworkSection(location: "图片文字（OCR）", text: result.text)]
            warnings.append("图片文字由 OCR 识别，请核对公式、图表和题号。")
            if multipleFrames { warnings.append("此图片有多页，本次读取第一张。请分开导入其余页。") }
            if result.lowConfidence { warnings.append("图片文字识别置信度偏低，请对照原图。") }
        default:
            throw ImportError.unsupported
        }

        let limited = limitedSections(rawSections)
        if sourceWasCapped || limited.truncated {
            warnings.append("已读取前 \(characterLimit) 个字符，请将剩余内容分开导入。")
        }
        guard !limited.sections.isEmpty else { throw ImportError.noText }
        return HomeworkDocument(name: String(filename.prefix(180)), sections: limited.sections, warnings: warnings)
    }

    private static func normalizedText(_ text: String) -> String {
        var result = text.replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .replacingOccurrences(of: "\u{2028}", with: "\n")
            .replacingOccurrences(of: "\u{2029}", with: "\n")
            .replacingOccurrences(of: "\u{000C}", with: "\n")
        if result.first == "\u{FEFF}" { result.removeFirst() }
        return result
    }

    private static func lineSections(_ source: String, prefix: String) -> ([HomeworkSection], Bool) {
        let sample = normalizedText(source).prefix(characterLimit + 1)
        let text = String(sample.prefix(characterLimit))
        let lines = text.components(separatedBy: "\n")
        var sections: [HomeworkSection] = []
        var start = 0
        var count = 0
        for index in lines.indices {
            let lineCount = lines[index].count + (index == start ? 0 : 1)
            if index > start && count + lineCount > 6_000 {
                sections.append(lineSection(lines, range: start..<index, prefix: prefix))
                start = index
                count = lines[index].count
            } else {
                count += lineCount
            }
        }
        sections.append(lineSection(lines, range: start..<lines.count, prefix: prefix))
        return (sections, sample.count > characterLimit)
    }

    private static func lineSection(_ lines: [String], range: Range<Int>, prefix: String) -> HomeworkSection {
        let first = range.lowerBound + 1
        let last = range.upperBound
        let label = first == last ? "\(prefix)第 \(first) 行" : "\(prefix)第 \(first)–\(last) 行"
        return HomeworkSection(location: label, text: lines[range].joined(separator: "\n"))
    }

    private static func limitedSections(_ raw: [HomeworkSection]) -> (sections: [HomeworkSection], truncated: Bool) {
        var remaining = characterLimit
        var sections: [HomeworkSection] = []
        for section in raw {
            let text = section.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { continue }
            let clipped = String(text.prefix(remaining))
            if !clipped.isEmpty { sections.append(HomeworkSection(location: section.location, text: clipped)) }
            if clipped.count < text.count { return (sections, true) }
            remaining -= clipped.count
        }
        return (sections, false)
    }

    private static func readPDF(_ data: Data) throws -> ([HomeworkSection], [String], Bool) {
        guard let pdf = PDFDocument(data: data) else { throw ImportError.invalidPDF }
        if pdf.isLocked { throw ImportError.lockedPDF }
        guard pdf.pageCount > 0 else { throw ImportError.invalidPDF }
        let pages = min(pdf.pageCount, pdfPageLimit)
        var warnings: [String] = []
        if pdf.pageCount > pages { warnings.append("本次读取前 \(pages) 页，其余页请另存后导入。") }

        var sections: [HomeworkSection] = []
        var ocrAttempts = 0
        var usedOCR = false
        var skippedOCR = false
        var readingCharacters = 0
        var truncated = false
        for index in 0..<pages {
            try Task.checkCancellation()
            let remaining = characterLimit - readingCharacters
            if remaining == 0 {
                truncated = true
                break
            }
            let location = "第 \(index + 1) 页"
            guard let page = pdf.page(at: index) else {
                warnings.append("\(location)无法读取。")
                continue
            }
            var text = normalizedText(page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            var pageLocation = location
            if meaningfulCharacters(text, limit: 12) < 12 {
                if ocrAttempts < pdfOCRLimit {
                    ocrAttempts += 1
                    do {
                        let result = try recognize(pageImage(page))
                        if meaningfulCharacters(result.text, limit: 200) > meaningfulCharacters(text, limit: 200) {
                            text = result.text
                            pageLocation += "（OCR）"
                            usedOCR = true
                            if result.lowConfidence { warnings.append("\(location)部分 OCR 文字请对照原页核对。") }
                        }
                    } catch {
                        warnings.append("\(location) OCR 未完成。")
                    }
                } else {
                    skippedOCR = true
                }
            }
            if text.isEmpty {
                warnings.append("\(location)未提取到文字。")
            } else {
                let sample = text.prefix(remaining + 1)
                let bounded = String(sample.prefix(remaining))
                sections.append(HomeworkSection(location: pageLocation, text: bounded))
                readingCharacters += bounded.count
                if sample.count > remaining {
                    truncated = true
                    break
                }
            }
        }
        if usedOCR { warnings.append("扫描页由 OCR 识别，请核对公式、图表、题号和阅读顺序。") }
        if skippedOCR { warnings.append("本次最多识别 \(pdfOCRLimit) 张扫描页，请将剩余扫描页分开导入。") }
        return (sections, warnings, truncated)
    }

    private static func meaningfulCharacters(_ text: String, limit: Int) -> Int {
        var count = 0
        for scalar in text.unicodeScalars where CharacterSet.alphanumerics.contains(scalar) {
            count += 1
            if count == limit { break }
        }
        return count
    }

    private static func pageImage(_ page: PDFPage) throws -> CGImage {
        let bounds = page.bounds(for: .cropBox)
        guard bounds.width.isFinite, bounds.height.isFinite, bounds.width > 0, bounds.height > 0 else {
            throw ImportError.invalidPDF
        }
        let longest = max(bounds.width, bounds.height)
        let size = CGSize(width: max(1, 2_200 * (bounds.width / longest)),
                          height: max(1, 2_200 * (bounds.height / longest)))
        let thumbnail = page.thumbnail(of: size,
                                       for: .cropBox)
        guard let image = thumbnail.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            throw ImportError.invalidPDF
        }
        return image
    }

    private static func readImage(_ data: Data) throws -> (CGImage, Bool) {
        let options: [CFString: Any] = [
            kCGImageSourceShouldCache: false,
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 2_200,
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, options as CFDictionary),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            throw ImportError.invalidImage
        }
        return (image, CGImageSourceGetCount(source) > 1)
    }

    private static func recognize(_ image: CGImage) throws -> (text: String, lowConfidence: Bool) {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        let preferred = ["zh-Hans", "en-US"]
        let supported = try request.supportedRecognitionLanguages()
        let languages = preferred.filter(supported.contains)
        if !languages.isEmpty { request.recognitionLanguages = languages }
        try VNImageRequestHandler(cgImage: image).perform([request])
        let candidates = request.results?.compactMap { $0.topCandidates(1).first } ?? []
        let average = candidates.isEmpty ? 0 : candidates.reduce(0) { $0 + $1.confidence } / Float(candidates.count)
        return (candidates.map(\.string).joined(separator: "\n"), average < 0.6)
    }

    private static func readWord(_ data: Data) throws -> WordBody {
        let fileManager = FileManager.default
        let directory = fileManager.temporaryDirectory.appendingPathComponent("nlppro-docx-\(UUID().uuidString)", isDirectory: true)
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: false,
                                        attributes: [.posixPermissions: 0o700])
        defer { try? fileManager.removeItem(at: directory) }
        let archive = directory.appendingPathComponent("document.docx")
        try data.write(to: archive, options: .atomic)

        // Read only the Word body from the archive. Embedded files and external links are never resolved.
        let unzip = Process()
        let pipe = Pipe()
        unzip.executableURL = URL(fileURLWithPath: "/usr/bin/unzip")
        unzip.arguments = ["-p", "-P", "", archive.path, "word/document.xml"]
        unzip.standardInput = FileHandle.nullDevice
        unzip.standardOutput = pipe
        unzip.standardError = FileHandle.nullDevice
        try unzip.run()
        defer {
            if unzip.isRunning { unzip.terminate() }
            unzip.waitUntilExit()
        }

        let xmlLimit = 6 * 1024 * 1024
        var data = Data()
        while let chunk = try pipe.fileHandleForReading.read(upToCount: 65_536), !chunk.isEmpty {
            try Task.checkCancellation()
            if data.count + chunk.count > xmlLimit { throw ImportError.wordBodyTooLarge }
            data.append(chunk)
        }
        unzip.waitUntilExit()
        guard unzip.terminationStatus == 0, let xml = String(data: data, encoding: .utf8),
              !xml.contains("<!DOCTYPE"), !xml.contains("<!ENTITY") else { throw ImportError.invalidWord }

        let body = WordBody()
        let parser = XMLParser(data: data)
        parser.delegate = body
        parser.shouldProcessNamespaces = true
        parser.shouldResolveExternalEntities = false
        guard parser.parse(), body.hasBody else { throw ImportError.invalidWord }
        return body
    }
}

private final class WordBody: NSObject, XMLParserDelegate {
    private let wordNamespaces = ["http://schemas.openxmlformats.org/wordprocessingml/2006/main",
                                  "http://purl.oclc.org/ooxml/wordprocessingml/main"]
    private let mathNamespaces = ["http://schemas.openxmlformats.org/officeDocument/2006/math",
                                  "http://purl.oclc.org/ooxml/officeDocument/math"]
    private var insideBody = false
    private var insideText = false
    private(set) var hasBody = false
    private(set) var hasAutomaticNumbering = false
    private(set) var hasNonTextContent = false
    private(set) var text = ""

    func parser(_ parser: XMLParser, didStartElement element: String, namespaceURI uri: String?,
                qualifiedName: String?, attributes: [String: String]) {
        let namespace = uri ?? ""
        if wordNamespaces.contains(namespace) {
            if element == "body" {
                insideBody = true
                hasBody = true
                return
            }
            guard insideBody else { return }
            switch element {
            case "t": insideText = true
            case "tab": text.append("\t")
            case "br", "cr": text.append("\n")
            case "drawing", "pict", "object": hasNonTextContent = true
            case "numPr": hasAutomaticNumbering = true
            default: break
            }
        } else if insideBody && mathNamespaces.contains(namespace) {
            hasNonTextContent = true
            if element == "t" { insideText = true }
        }
    }

    func parser(_ parser: XMLParser, didEndElement element: String, namespaceURI uri: String?, qualifiedName: String?) {
        let namespace = uri ?? ""
        if wordNamespaces.contains(namespace) {
            if element == "body" { insideBody = false }
            if element == "p" && insideBody { text.append("\n") }
        }
        if element == "t" && (wordNamespaces.contains(namespace) || mathNamespaces.contains(namespace)) {
            insideText = false
        }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        if insideText { text.append(string) }
    }

    func parser(_ parser: XMLParser, foundCDATA data: Data) {
        if insideText, let value = String(data: data, encoding: .utf8) { text.append(value) }
    }
}

private enum ImportError: LocalizedError {
    case tooLarge, noText, textEncoding, unsupported, invalidPDF, lockedPDF, invalidWord, invalidImage, wordBodyTooLarge

    var errorDescription: String? {
        switch self {
        case .tooLarge: return "文件超过 12 MiB。请拆成较小的文件后导入。"
        case .noText: return "没有读到可用的题目文字。请检查文件，或尝试清晰的扫描件。"
        case .textEncoding: return "无法读取文本编码。请另存为 UTF-8 再导入。"
        case .unsupported: return "请导入 PDF、DOCX、TXT、Markdown，或 PNG、JPEG、HEIC、TIFF 图片。"
        case .invalidPDF: return "无法读取这份 PDF。请确认文件完整，或重新导出。"
        case .lockedPDF: return "这份 PDF 有打开密码。请导入已经解锁的副本。"
        case .invalidWord: return "无法读取这个 Word 文件。请另存为未加密的 DOCX 或 PDF。"
        case .invalidImage: return "无法读取这张图片。请重新导出为 PNG 或 JPEG。"
        case .wordBodyTooLarge: return "Word 正文超出读取上限。请按章节拆分后导入。"
        }
    }
}
