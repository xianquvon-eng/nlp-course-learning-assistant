using System.Globalization;
using System.IO.Compression;
using System.Text;

static class HomeworkSmoke
{
    public static async Task Check()
    {
        await CheckText("文本练习.txt", Encoding.UTF8.GetBytes("1. 请计算 Bigram 条件概率。"), "条件概率", "行");
        await CheckText("Word 练习.docx", Word(), "写出 BIO 标签", "行");
        await CheckText("PDF 练习.pdf", Pdf(), "Explain TF-IDF", "第 1 页");
        Console.WriteLine("Windows text, DOCX and PDF extraction passed.");
    }

    static async Task CheckText(string name, byte[] data, string expected, string location)
    {
        var homework = await Homework.Read(name, data, CancellationToken.None);
        if (!homework.sections.Any(section => section.text.Contains(expected, StringComparison.Ordinal) &&
                                              section.location.Contains(location, StringComparison.Ordinal)))
        {
            throw new InvalidDataException($"Incorrect document extraction or source location in {name}.");
        }
    }

    static byte[] Word()
    {
        using var output = new MemoryStream();
        using (var zip = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
        using (var writer = new StreamWriter(zip.CreateEntry("word/document.xml").Open()))
        {
            writer.Write("""
                <?xml version="1.0" encoding="utf-8"?>
                <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                    <w:body><w:p><w:r><w:t>1. 写出 BIO 标签。</w:t></w:r></w:p></w:body>
                </w:document>
                """);
        }
        return output.ToArray();
    }

    static byte[] Pdf()
    {
        const string text = "BT /F1 14 Tf 72 720 Td (1. Explain TF-IDF.) Tj ET\n";
        string[] objects =
        [
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
            $"<< /Length {text.Length} >>\nstream\n{text}endstream",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        ];
        var pdf = new StringBuilder("%PDF-1.4\n");
        var offsets = new List<int>();
        for (var index = 0; index < objects.Length; index++)
        {
            offsets.Add(pdf.Length);
            pdf.Append($"{index + 1} 0 obj\n{objects[index]}\nendobj\n");
        }
        var xref = pdf.Length;
        pdf.Append($"xref\n0 {objects.Length + 1}\n0000000000 65535 f \n");
        foreach (int offset in offsets)
            pdf.Append(offset.ToString("D10", CultureInfo.InvariantCulture)).Append(" 00000 n \n");
        pdf.Append($"trailer\n<< /Size {objects.Length + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n");
        return Encoding.ASCII.GetBytes(pdf.ToString());
    }
}
