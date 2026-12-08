using System.Diagnostics;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        if (args.Contains("--self-test")) Console.OutputEncoding = System.Text.Encoding.UTF8;
        ApplicationConfiguration.Initialize();
        using var window = new StudyWindow(args.Contains("--self-test"), args.Contains("--expect-model"));
        Application.Run(window);
        return window.ExitCode;
    }
}

sealed class StudyWindow : Form
{
    const string Origin = "https://nlppro.local";
    const string Project = "https://github.com/xianquvon-eng/nlp-course-learning-assistant/tree/main/app";
    readonly WebView2 browser = new() { Dock = DockStyle.Fill };
    readonly bool testing;
    readonly bool expectModel;
    readonly string profile;
    CancellationTokenSource? active;
    Homework? current;
    List<ModelTopic> catalog = [];
    HashSet<string> sources = [];
    public int ExitCode { get; private set; } = 1;

    bool ModelAvailable => (!testing || expectModel) && catalog.Count > 0 && LocalModel.Available;

    public StudyWindow(bool testing, bool expectModel)
    {
        this.testing = testing;
        this.expectModel = expectModel;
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
            catalog = JsonSerializer.Deserialize<List<ModelTopic>>(File.ReadAllBytes(Path.Combine(web, "homework-catalog.json"))) ?? [];
            sources = catalog.Select(card => new Uri(card.sourceURL).AbsoluteUri).Append(Project).ToHashSet(StringComparer.Ordinal);
            if (testing && !expectModel) await HomeworkSmoke.Check();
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
                if (e.Source == Origin + "/index.html") await HandleMessage(e.WebMessageAsJson);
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

    void ReportStatus()
    {
        bool available = ModelAvailable;
        Send(new { type = "status", available, message = available ? LocalModel.Label :
            "内置模型暂不可用。当前使用本地规则，请确认已完整解压应用。" });
    }

    async Task HandleMessage(string json)
    {
        CancellationToken token = default;
        try
        {
            using var payload = JsonDocument.Parse(json);
            var data = payload.RootElement;
            var action = data.GetProperty("action").GetString();
            if (action == "status")
            {
                ReportStatus();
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
                    var name = Path.GetFileName(data.GetProperty("name").GetString());
                    var encoded = data.GetProperty("data").GetString();
                    if (string.IsNullOrWhiteSpace(name) || name.Length > 255 || string.IsNullOrEmpty(encoded))
                        throw new InvalidDataException("请选择一份有效的作业文件。");
                    if (encoded.Length > (Homework.ByteLimit + 2) / 3 * 4) throw new InvalidDataException("文件超过 12 MB。");
                    Send(new { type = "progress", name, stage = "reading", message = "正在读取题面…" });
                    var doc = await Task.Run(() => Homework.Read(name, Convert.FromBase64String(encoded), token), token);
                    token.ThrowIfCancellationRequested();
                    current = doc;
                }
                if (current is not { } document) return;
                ReportStatus();
                bool available = ModelAvailable;
                Send(new { type = "result", document, refining = available });
                if (!available) return;
                Send(new { type = "progress", name = document.name, stage = "matching",
                    message = "正在用内置模型核对题目和知识点…" });
                var report = await LocalModel.Review(document, catalog, token, testing);
                token.ThrowIfCancellationRequested();
                Send(new { type = "result", document, modelQuestions = report.Questions, warnings = report.Warnings,
                    engine = LocalModel.Label, refining = false });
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
        const string practice = """
            (() => {
              const input = document.querySelector('#answer-input');
              const form = document.querySelector('#answer-form');
              const feedback = document.querySelector('#feedback');
              const advance = document.querySelector('#advance');
              const exercise = document.querySelector('#exercise');
              if (!input || !form || !feedback || !advance || !exercise || exercise.hidden) return false;
              function submit(value) {
                input.value = value;
                input.dispatchEvent(new Event('input', {bubbles:true}));
                form.requestSubmit();
                return feedback.dataset.status;
              }
              if (submit('11') !== 'retry' || !advance.disabled ||
                  submit('十二') !== 'correct' || advance.disabled) return false;
              advance.click();
              return document.querySelector('[data-stage="transfer"]').getAttribute('aria-current') === 'step';
            })()
            """;
        if (await core.ExecuteScriptAsync(practice) != "true")
            throw new Exception("Practice answers did not reach the transfer exercise.");
        const string fixture = """
            # NLP 综合练习
            请写出计算过程，并在课堂上核对。
            1. Bigram 加一平滑。固定前词「开始」，候选后词「学」「玩」「读」的计数依次为 2、0、1。写出加一后的分母和 P(玩|开始)。
            2. 用 TF-IDF 对词项排序。一个词在当前文档出现三次，但全语料只在这一个文档出现。解释 TF 和 IDF 各统计什么。
            3. 给定标签 B-ORG、I-ORG、O、B-PER。根据 BIO 标注写出每个实体的边界和类别。
            提交方式：课堂纸笔核对。
            """;
        await core.ExecuteScriptAsync($$"""
            const transfer = new DataTransfer();
            transfer.items.add(new File([{{JsonSerializer.Serialize(fixture)}}], '测试作业.txt', {type:'text/plain'}));
            const input = document.querySelector('#homework-file-input');
            input.files = transfer.files;
            input.dispatchEvent(new Event('change'));
            """);
        string engine = expectModel ? LocalModel.Label : "本地规则识别";
        const string ready = """
            !document.querySelector('#homework-workspace').hidden
            && document.querySelector('#homework-drop').dataset.working === 'false'
            """;
        for (int n = 0; n < 440; n++)
        {
            if (await core.ExecuteScriptAsync(ready) == "true")
            {
                string renderedEngine = await core.ExecuteScriptAsync("document.querySelector('#homework-engine').textContent");
                if (JsonSerializer.Deserialize<string>(renderedEngine) != engine) break;
                const string checks = """
                    (() => {
                      const expected = [['Bigram 加一平滑', '加一平滑'], ['用 TF-IDF', 'TF-IDF'], ['给定标签', 'BIO']];
                      if (document.querySelectorAll('#homework-questions [data-question]').length !== expected.length) return -1;
                      for (const [index, [cue, topic]] of expected.entries()) {
                        document.querySelectorAll('#homework-questions [data-question]')[index].click();
                        if (!document.querySelector('#homework-question-text').textContent.includes(cue)
                            || !document.querySelector('#homework-question-location').textContent.includes('行')
                            || !document.querySelector('#homework-matches').textContent.includes(topic)
                            || !document.querySelector('#homework-matches a[href^="https:"]')) return -1;
                      }
                      return Number(document.querySelector('#homework-workspace').dataset.modelQuestionCount);
                    })()
                    """;
                string matched = await core.ExecuteScriptAsync(checks);
                if (int.TryParse(matched, out int count) && (expectModel ? count > 0 : count == 0))
                {
                    Console.WriteLine($"NLPpro Windows self-test passed: 3 original questions and sourced cards, {engine}, {count} model-grounded.");
                    return;
                }
                break;
            }
            await Task.Delay(250);
        }
        throw new Exception("Homework import failed: " + await core.ExecuteScriptAsync("document.querySelector('#homework-workspace').innerText"));
    }
}
