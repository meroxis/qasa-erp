// The app stays open when Android ends the page a PDF is drawn in (1.3).
//
// expo-print draws a PDF in a web page of its own. The page runs in a process of WebView's, which Android may end (short
// of memory, or WebView being updated). A page whose WebViewClient has no onRenderProcessGone takes the whole app down
// with it, and expo-print's has none (PrintPDFRenderTask.kt): the sale being made was lost. When the native project is
// made (npx expo prebuild, eas build), this puts the handler into the installed expo-print: the PDF ends with the error
// expo-print already has for one that can't be written (the app says it couldn't be made), the unfinished file is
// deleted, and the dead page is let go. The page is kept by expo-print after the PDF too (while the share sheet is open):
// the same handler then only lets it go.
//
// expo-print comes compiled (its local-maven-repo), so its source would be passed over: `android.publication` is taken out
// of its expo-module.config.json, and Expo's autolinking then compiles it with the app, as it does expo-constants. The
// app's build.gradle checks that the handler is in what is compiled: packages installed again after the native project
// was made would lose it in silence.
//
// The exact lines of expo-print are looked for. When an update of it changes them, this stops the build: look whether
// expo-print handles it itself now, else write the change anew.
//
// A local config plugin (no extra package), like the others in this folder.
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const MARK = '// qasa: the page of a PDF may end before the PDF is made';
const TASK = ['android', 'src', 'main', 'java', 'expo', 'modules', 'print', 'PrintPDFRenderTask.kt'];
const CONFIG = 'expo-module.config.json';
const GUARD = '// qasa: expo-print is compiled with the handler for a page that ended';

/** [what expo-print has, what takes its place]: each is there exactly once. */
const CHANGES = [
  ['import android.webkit.WebView\n', 'import android.webkit.RenderProcessGoneDetail\nimport android.webkit.WebView\n'],
  // it answers once: a second answer (a write that fails after its page is gone) would end the app as well
  ['    this.callbacks = callbacks\n', '    this.callbacks = endOnce(callbacks)\n'],
  ['  private val webViewClient: WebViewClient = object : WebViewClient() {\n', `  ${MARK} (plugins/with-print-page-gone.js)
  private var ended = false

  private fun endOnce(callbacks: Callbacks): Callbacks = object : Callbacks() {
    override fun onRenderFinished(document: PrintDocumentAdapter, outputFile: File?, numberOfPages: Int) {
      if (ended) return
      ended = true
      callbacks.onRenderFinished(document, outputFile, numberOfPages)
    }

    override fun onRenderError(exception: CodedException) {
      if (ended) return
      ended = true
      callbacks.onRenderError(exception)
    }
  }

  private val webViewClient: WebViewClient = object : WebViewClient() {
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      if (!ended) {
        if (this@PrintPDFRenderTask::outputFile.isInitialized) outputFile.delete()
        callbacks.onRenderError(PdfWriteException())
      }
      view.destroy()
      return true
    }

`]
];

/** PrintPDFRenderTask.kt with the handler. */
function addPageGone(kotlin) {
  if (kotlin.includes(MARK)) return kotlin;
  if (kotlin.includes('onRenderProcessGone')) throw new Error('with-print-page-gone: expo-print handles a page that ended itself now: this plugin may go');
  let out = kotlin;
  for (const [from, to] of CHANGES) {
    const found = out.split(from).length - 1;
    if (found !== 1) throw new Error(`with-print-page-gone: expo-print's PrintPDFRenderTask.kt has changed (found ${found} times, not once: ${from.trim()})`);
    // (a function: a "$" in the new text is a "$")
    out = out.replace(from, () => to);
  }
  return out;
}

/** expo-print's expo-module.config.json without its compiled copy, so that its source is compiled. */
function compileFromSource(json) {
  const config = JSON.parse(json);
  if (!config.android) throw new Error(`with-print-page-gone: expo-print's ${CONFIG} has no android part`);
  if (!config.android.publication) return json;
  delete config.android.publication;
  return `${JSON.stringify(config, null, 2)}\n`;
}

/** The app's build.gradle, which stops when expo-print would come into the app without the handler. */
function addGuard(gradle) {
  if (gradle.includes(GUARD)) return gradle;
  return `${gradle.replace(/\s*$/, '')}

${GUARD} (plugins/with-print-page-gone.js)
def qasaPrint = findProject(':expo-print')
def qasaPrintTask = qasaPrint == null ? null : new File(qasaPrint.projectDir, '${TASK.slice(1).join('/')}')
if (qasaPrintTask == null || !qasaPrintTask.exists() || !qasaPrintTask.getText('UTF-8').contains('${MARK}')) {
    throw new GradleException('expo-print would be built without the handler for a page that ended: run "npx expo prebuild" again after installing packages')
}
`;
}

/** Puts both into the installed package. */
function patchPackage(dir) {
  const task = join(dir, ...TASK);
  const config = join(dir, CONFIG);
  for (const file of [task, config]) if (!existsSync(file)) throw new Error(`with-print-page-gone: ${file} is not there`);
  // both read and changed before either is written
  const changes = [[task, addPageGone], [config, compileFromSource]].map(([file, change]) => {
    const before = readFileSync(file, 'utf8');
    return { file, before, after: change(before) };
  });
  for (const { file, before, after } of changes) if (after !== before) writeFileSync(file, after);
}

function withPrintPageGone(config) {
  // (required here, not at the top: the app's tests load this file without Expo installed)
  const { withAppBuildGradle, withDangerousMod } = require('expo/config-plugins');
  const { dirname } = require('node:path');
  config = withAppBuildGradle(config, (c) => {
    if (c.modResults.language !== 'groovy') throw new Error('with-print-page-gone: expected a Groovy build.gradle');
    c.modResults.contents = addGuard(c.modResults.contents);
    return c;
  });
  return withDangerousMod(config, ['android', (c) => {
    patchPackage(dirname(require.resolve('expo-print/package.json', { paths: [c.modRequest.projectRoot] })));
    return c;
  }]);
}

module.exports = withPrintPageGone;
module.exports.addPageGone = addPageGone;
module.exports.compileFromSource = compileFromSource;
module.exports.addGuard = addGuard;
module.exports.patchPackage = patchPackage;
