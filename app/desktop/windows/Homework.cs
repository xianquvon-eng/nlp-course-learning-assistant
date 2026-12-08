using System.IO.Compression;
using System.Text;
using System.Xml;
using System.Xml.Linq;
using UglyToad.PdfPig.DocumentLayoutAnalysis.TextExtractor;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;
using WinPdf = Windows.Data.Pdf.PdfDocument;

record Section(string location, string text);
record Homework(string name, List<Section> sections, List<string> warnings)
{
    public const int ByteLimit = 12 * 1024 * 1024;
    const int CharLimit = 30_000;

    public static async Task<Homework> Read(string name, byte[] data, CancellationToken ct)
    {
        if (data.Length is 0 or > ByteLimit) throw new InvalidDataException("请选择 12 MB 以内的非空文件。");
        var doc = new Homework(Path.GetFileName(name), [], []);
        using var stream = new MemoryStream(data, writable: false);
        switch (Path.GetExtension(name).ToLowerInvariant())
        {
            case ".pdf":
                await doc.ReadPdf(stream, ct);
                break;
            case ".docx":
                using (var zip = new ZipArchive(stream))
                {
                    var entry = zip.GetEntry("word/document.xml");
                    if (entry == null || entry.Length > ByteLimit * 2) throw new InvalidDataException("Word 正文缺失或过大。");
                    using var body = entry.Open();
                    using var reader = XmlReader.Create(body, new XmlReaderSettings { MaxCharactersInDocument = ByteLimit * 2 });
                    var xml = XDocument.Load(reader);
                    XNamespace w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
                    doc.AddLines(string.Join("\n", xml.Descendants(w + "p").Select(p =>
                        string.Concat(p.Descendants().Select(e => e.Name == w + "t" ? e.Value :
                            e.Name == w + "tab" ? "\t" : e.Name == w + "br" ? "\n" : "")))));
                    if (xml.Descendants().Any(e => e.Name.LocalName is "drawing" or "numPr" or "oMath"))
                        doc.warnings.Add("请对照 Word 原件核对图片、公式和自动编号。");
                }
                break;
            case ".md": case ".markdown": case ".txt":
                using (var reader = new StreamReader(stream, new UTF8Encoding(false, true), true))
                    doc.AddLines(reader.ReadToEnd());
                break;
            case ".png": case ".jpg": case ".jpeg": case ".tif": case ".tiff": case ".heic":
                using (var source = stream.AsRandomAccessStream())
                    doc.Add("图片文字（OCR）", await Recognize(source));
                doc.warnings.Add("请核对 OCR 识别的题号和公式。多页图片仅处理首帧。");
                break;
            default:
                throw new InvalidDataException("请选择 PDF、DOCX、文本或图片。");
        }
        ct.ThrowIfCancellationRequested();
        if (doc.sections.Count == 0) throw new InvalidDataException("没有读到题面。请核对原文件和已安装的 OCR 语言。");
        return doc;
    }

    void AddLines(string source)
    {
        source = source.ReplaceLineEndings("\n");
        if (source.Contains('\0')) throw new InvalidDataException("请将文本另存为 UTF-8。");
        if (source.Length > CharLimit) warnings.Add("已读取前 30,000 个字符，请拆分其余题面。");
        string text = source[..Math.Min(source.Length, CharLimit)];
        Add($"第 1–{text.Count(c => c == '\n') + 1} 行", text);
    }

    void Add(string location, string text)
    {
        text = text.Trim();
        int remaining = CharLimit - sections.Sum(s => s.text.Length);
        if (text.Length > remaining)
        {
            if (!warnings.Contains("已达到正文长度上限，请拆分其余题面。")) warnings.Add("已达到正文长度上限，请拆分其余题面。");
            text = text[..remaining];
        }
        if (text.Length > 0) sections.Add(new Section(location, text));
    }

    async Task ReadPdf(MemoryStream stream, CancellationToken ct)
    {
        using var pdf = UglyToad.PdfPig.PdfDocument.Open(stream.ToArray());
        using var source = stream.AsRandomAccessStream();
        WinPdf? scan = null;
        if (pdf.NumberOfPages > 24) warnings.Add("本次处理前 24 页，请拆分其余题面。");
        for (int i = 1; i <= Math.Min(24, pdf.NumberOfPages); i++)
        {
            ct.ThrowIfCancellationRequested();
            string location = $"第 {i} 页";
            string text = ContentOrderTextExtractor.GetText(pdf.GetPage(i));
            if (string.IsNullOrWhiteSpace(text))
            {
                try
                {
                    scan ??= await WinPdf.LoadFromStreamAsync(source);
                    using var page = scan.GetPage((uint)i - 1);
                    using var rendered = new InMemoryRandomAccessStream();
                    double scale = 1800 / Math.Max(page.Size.Width, page.Size.Height);
                    await page.RenderToStreamAsync(rendered, new Windows.Data.Pdf.PdfPageRenderOptions {
                        DestinationWidth = (uint)Math.Max(1, page.Size.Width * scale),
                        DestinationHeight = (uint)Math.Max(1, page.Size.Height * scale) });
                    rendered.Seek(0);
                    text = await Recognize(rendered);
                    location += "（OCR）";
                }
                catch (Exception) { warnings.Add($"{location}无法识别，请核对扫描页和 OCR 语言。"); }
            }
            Add(location, text);
            if (sections.Sum(s => s.text.Length) >= CharLimit && i < pdf.NumberOfPages)
            {
                warnings.Add("其余页超出正文长度上限，请拆分后导入。");
                break;
            }
        }
    }

    static async Task<string> Recognize(IRandomAccessStream stream)
    {
        var engine = OcrEngine.TryCreateFromUserProfileLanguages()
            ?? throw new InvalidDataException("请先在 Windows 语言设置中安装对应的文字识别功能。");
        var decoder = await BitmapDecoder.CreateAsync(stream);
        var scale = Math.Min(1d, Math.Min(2600, OcrEngine.MaxImageDimension) /
            (double)Math.Max(decoder.PixelWidth, decoder.PixelHeight));
        var transform = new BitmapTransform {
            ScaledWidth = (uint)Math.Max(1, decoder.PixelWidth * scale),
            ScaledHeight = (uint)Math.Max(1, decoder.PixelHeight * scale) };
        using var bitmap = await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Ignore,
            transform, ExifOrientationMode.RespectExifOrientation, ColorManagementMode.DoNotColorManage);
        var result = await engine.RecognizeAsync(bitmap);
        return string.Join("\n", result.Lines.Select(l => l.Text));
    }
}
