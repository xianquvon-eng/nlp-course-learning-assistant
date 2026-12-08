const {createHash} = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const workspace = path.join(__dirname, "..");
const appFiles = [
  "index.html", "styles.css", "ui.js", "practice-bank.js", "practice.js",
  "homework-knowledge.js", "homework-core.js", "homework-ui.js",
  "manifest.webmanifest", "register-sw.js", "sw.js", "icons/nlppro-192.png",
  "icons/nlppro-512.png", "art/study-nook.png", "fonts/nlppro-pixel.woff2",
  "fonts/OFL.txt", "LICENSE",
];
const sharedFiles = ["answer-equivalence.js", "offline-feedback.js"];

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

function assertOutputTree(output, files, relative = "") {
  const directory = path.join(output, relative);
  if (!fs.existsSync(directory)) return;
  if (!fs.lstatSync(directory).isDirectory()) {
    throw new Error("Build destination must be a normal directory: " + directory);
  }
  for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
    const name = relative + entry.name;
    if (entry.isDirectory() && files.some(file => file.startsWith(name + "/"))) {
      assertOutputTree(output, files, name + "/");
    } else if (!entry.isFile() || !files.includes(name)) {
      throw new Error("Build destination contains an unrelated entry: " + name);
    }
  }
}

function build(output) {
  if (isInside(output, workspace) ||
      ["app", "nlp-course-learning-assistant", ".git", ".github"].some(name => isInside(path.join(workspace, name), output))) {
    throw new Error("Use a build directory outside tracked source, such as dist.");
  }
  const files = new Map(appFiles.map(name => [name, fs.readFileSync(path.join(__dirname, name))]));
  for (const name of sharedFiles) {
    files.set("vendor/" + name, fs.readFileSync(path.join(workspace, "nlp-course-learning-assistant", "assets", name)));
  }
  const topics = require(path.join(__dirname, "homework-knowledge.js"));
  const catalog = topics.map(({id, title, keywords, modelCue, source}) => ({id, title, keywords, modelCue, sourceURL: source.url}));
  files.set("homework-catalog.json", Buffer.from(JSON.stringify(catalog)));

  const digest = createHash("sha256");
  for (const [name, data] of files) {
    digest.update(name + "\0" + data.length + "\0");
    digest.update(data);
  }
  const release = digest.digest("hex").slice(0, 20);
  const worker = files.get("sw.js").toString("utf8");
  const precache = Array.from(files.keys()).filter(name => name !== "sw.js");
  if (!worker.includes('"__NLPPRO_RELEASE__"') || !worker.includes('["__NLPPRO_FILES__"]')) {
    throw new Error("Service worker is missing its build placeholders.");
  }
  files.set("sw.js", worker
    .replace('"__NLPPRO_RELEASE__"', JSON.stringify(release))
    .replace('["__NLPPRO_FILES__"]', JSON.stringify(precache)));

  assertOutputTree(output, Array.from(files.keys()));
  for (const [name, contents] of files) {
    const target = path.join(output, name);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, contents);
  }
  console.log("Built NLPpro " + release + " into " + output);
}

if (require.main === module) {
  try {
    if (process.argv.length > 3) throw new Error("Usage: node app/build.cjs [destination]");
    build(path.resolve(process.argv[2] || path.join(workspace, "dist")));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
