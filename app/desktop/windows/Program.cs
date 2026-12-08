using System.Diagnostics;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        using var window = new StudyWindow(args.Contains("--self-test"));
        Application.Run(window);
        return window.ExitCode;
    }
}

sealed class StudyWindow : Form
{
    const string Origin = "https://nlppro.local";
    readonly WebView2 browser = new() { Dock = DockStyle.Fill };
    readonly bool testing;
    readonly string profile;
    CancellationTokenSource? active;
    Homework? current;
    string catalog = "";
    HashSet<string> sources = [];
    public int ExitCode { get; private set; } = 1;

    public StudyWindow(bool testing)
    {
        this.testing = testing;
        profile = testing ? Path.Combine(Path.GetTempPath(), "nlppro-test-" + Guid.NewGuid()) :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "NLPpro", "WebView2");
        Text = "NLPpro · 学习工作台";
        ClientSize = new Size(1152, 790);
        MinimumSize = new Size(640, 480);
        Controls.Add(browser);
        Shown += async (_, _) => await Start();
        FormClosing += (_, _) => active?.Cancel();
    }

    async Task Start()
    {
        try
        {
            string web = Path.Combine(AppContext.BaseDirectory, "web");
            var cards = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(web, "homework-catalog.json")));
            using (cards)
            {
                var list = cards.RootElement.EnumerateArray().ToList();
                sources = list.Select(t => new Uri(t.GetProperty("sourceURL").GetString()!).AbsoluteUri).ToHashSet();
                catalog = string.Join("\n", list.Select(t => t.GetProperty("id").GetString() + " | " + t.GetProperty("title").GetString()));
            }
            browser.CreationProperties = new CoreWebView2CreationProperties { UserDataFolder = profile };
            await browser.EnsureCoreWebView2Async();
            var core = browser.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.SetVirtualHostNameToFolderMapping("nlppro.local", web, CoreWebView2HostResourceAccessKind.Deny);
            core.NavigationStarting += (_, e) => {
                if (e.Uri == Origin + "/index.html") return;
                e.Cancel = true;
                if (e.IsUserInitiated) OpenSource(e.Uri);
            };
            core.NewWindowRequested += (_, e) => { e.Handled = true; if (e.IsUserInitiated) OpenSource(e.Uri); };
            core.WebMessageReceived += async (_, e) => {
                if (e.Source == Origin + "/index.html") await Handle(e.WebMessageAsJson);
            };
            var loaded = new TaskCompletionSource<bool>();
            core.NavigationCompleted += (_, e) => loaded.TrySetResult(e.IsSuccess);
            core.Navigate(Origin + "/index.html");
            if (!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(30))) throw new IOException("界面加载失败。");
            if (testing) await SmokeTest();
            ExitCode = 0;
            if (testing) Close();
        }
        catch (Exception ex)
        {
            if (testing) Console.Error.WriteLine(ex);
            else MessageBox.Show("无法启动 NLPpro。请完整解压 ZIP，并确认已安装 Microsoft Edge WebView2 Runtime。\n" + ex.Message, Text);
            Close();
        }
    }

    void OpenSource(string url)
    {
        if (sources.Contains(url)) Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    }

    void Send(object message) => browser.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(message));

    async Task Handle(string json)
    {
        CancellationToken token = default;
        try
        {
            using var payload = JsonDocument.Parse(json);
            var data = payload.RootElement;
            var action = data.GetProperty("action").GetString();
            if (action == "status")
            {
                Send(new { type = "status", message = "本地规则可离线使用；启用 Ollama 的 qwen3:4b 后可复核题目。" });
                return;
            }
            if (action is not ("clear" or "recheck" or "import")) return;
            active?.Cancel();
            if (action == "clear") { current = null; return; }
            using var request = new CancellationTokenSource();
            active = request;
            token = request.Token;
            try
            {
                if (action == "import")
                {
                    current = null;
                    var name = data.GetProperty("name").GetString()!;
                    var encoded = data.GetProperty("data").GetString()!;
                    if (encoded.Length > (Homework.ByteLimit + 2) / 3 * 4) throw new InvalidDataException("文件超过 12 MB。");
                    var doc = await Task.Run(() => Homework.Read(name, Convert.FromBase64String(encoded), token), token);
                    token.ThrowIfCancellationRequested();
                    current = doc;
                }
                if (current is not { } document) return;
                Send(new { type = "result", document, refining = true });
                var available = await LocalModel.Available(token);
                token.ThrowIfCancellationRequested();
                var warnings = new List<string>();
                JsonElement? questions = null;
                if (available)
                {
                    try
                    {
                        questions = await LocalModel.Review(document, catalog, token);
                        if (document.sections.Sum(s => s.text.Length) > 6000) warnings.Add("模型仅复核前 6,000 个字符。");
                    }
                    catch (Exception) when (!token.IsCancellationRequested) { warnings.Add("模型未完成复核，已保留规则识别结果。"); }
                }
                token.ThrowIfCancellationRequested();
                Send(new { type = "result", document, modelQuestions = questions, warnings, engine = "Ollama · qwen3:4b", refining = false });
            }
            finally { if (active == request) active = null; }
        }
        catch (Exception ex) when (!token.IsCancellationRequested)
        {
            Send(new { type = "error", message = ex is InvalidDataException ? ex.Message : "无法读取这份作业。请核对格式、文字编码和扫描件的 OCR 语言。" });
        }
        catch (Exception) when (token.IsCancellationRequested) { }
    }

    async Task SmokeTest()
    {
        var core = browser.CoreWebView2;
        if (await core.ExecuteScriptAsync("document.querySelectorAll('#pair-nav button').length > 0 && !document.querySelector('#exercise').hidden") != "true")
            throw new Exception("Practice screen did not load.");
        await core.ExecuteScriptAsync("""
            const transfer = new DataTransfer();
            transfer.items.add(new File(['1. 计算 Bigram 条件概率。'], '测试作业.txt', {type:'text/plain'}));
            const input = document.querySelector('#homework-file-input');
            input.files = transfer.files;
            input.dispatchEvent(new Event('change'));
            """);
        for (int n = 0; n < 100; n++)
        {
            if (await core.ExecuteScriptAsync("document.querySelector('#homework-engine').textContent === '本地规则识别' && document.querySelector('#homework-question-text').textContent.includes('Bigram') && document.querySelectorAll('.homework-knowledge-card').length > 0") == "true") return;
            await Task.Delay(150);
        }
        throw new Exception("Homework import failed: " + await core.ExecuteScriptAsync("document.querySelector('#homework-workspace').innerText"));
    }
}
