import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

// 1.3: two faults of the libraries' Android side, put right when the native project is made (plugins/)
const root = join(__dirname, '..');
const require_ = createRequire(__filename);
const app = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8')) as { expo: { plugins: unknown[] } };
const applied = app.expo.plugins.map((p) => (Array.isArray(p) ? p[0] : p));

type Item = { $: Record<string, string>; _: string };
type Styles = { resources: { $?: Record<string, string>; style?: { $: Record<string, string>; item?: Item[] }[] } };

describe('a text is broken into lines by the width it was measured with (with-text-width.js)', () => {
  const { measureAsDrawn } = require_('../plugins/with-text-width.js') as { measureAsDrawn(xml: Styles): Styles };
  const styles = (): Styles => ({ resources: { style: [
    { $: { name: 'AppTheme', parent: 'Theme.AppCompat.DayNight.NoActionBar' }, item: [{ $: { name: 'colorPrimary' }, _: '@color/colorPrimary' }] },
    { $: { name: 'Theme.App.SplashScreen', parent: 'AppTheme' }, item: [] }
  ] } });

  it('is applied by the app\'s config', () => expect(applied).toContain('./plugins/with-text-width.js'));

  it('gives every text view of the app the letters\' advances back as its width', () => {
    const out = measureAsDrawn(styles());
    const [theme, splash, own] = out.resources.style!;
    expect(theme!.item).toEqual([{ $: { name: 'colorPrimary' }, _: '@color/colorPrimary' }, { $: { name: 'android:textViewStyle' }, _: '@style/QasaText' }]);
    expect(splash!.item).toEqual([]);
    // the style the theme would use otherwise, with the one change
    expect(own).toEqual({ $: { name: 'QasaText', parent: 'Widget.AppCompat.TextView' }, item: [{ $: { name: 'android:useBoundsForWidth', 'tools:targetApi': '35' }, _: 'false' }] });
    expect(out.resources.$!['xmlns:tools']).toBe('http://schemas.android.com/tools');
    expect(measureAsDrawn(structuredClone(out))).toEqual(out);
  });

  it('stops the build when it can\'t be put in', () => {
    expect(() => measureAsDrawn({ resources: {} })).toThrow(/no AppTheme/);
    const taken = styles();
    taken.resources.style![0]!.item!.push({ $: { name: 'android:textViewStyle' }, _: '@style/Other' });
    expect(() => measureAsDrawn(taken)).toThrow(/@style\/Other/);
  });
});

describe('the app stays open when Android ends the page a PDF is drawn in (with-print-page-gone.js)', () => {
  const plugin = require_('../plugins/with-print-page-gone.js') as {
    addPageGone(kotlin: string): string; compileFromSource(json: string): string; addGuard(gradle: string): string; patchPackage(dir: string): void;
  };
  const TASK = 'android/src/main/java/expo/modules/print/PrintPDFRenderTask.kt';
  // the parts of expo-print 58 it changes
  const KOTLIN = `import android.webkit.WebView
import android.webkit.WebViewClient

internal class PrintPDFRenderTask(private val context: Context, private val options: PrintOptions) {
  fun render(outputFile: File?, fileDescriptor: ParcelFileDescriptor?, callbacks: Callbacks) {
    this.callbacks = callbacks
    this.fileDescriptor = fileDescriptor
  }

  private val webViewClient: WebViewClient = object : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean {
      return false
    }
  }
}
`;
  const CONFIG = JSON.stringify({ platforms: ['android'], android: { modules: ['expo.modules.print.PrintModule'], publication: { groupId: 'host.exp.exponent', artifactId: 'expo.modules.print', repository: 'local-maven-repo' } } });
  const temp = () => mkdtempSync(join(tmpdir(), 'qasa-print-'));

  it('is applied by the app\'s config', () => expect(applied).toContain('./plugins/with-print-page-gone.js'));

  it('answers for a page that ended: the PDF fails once, its file is deleted, the dead page is let go', () => {
    const out = plugin.addPageGone(KOTLIN);
    const gone = out.slice(out.indexOf('override fun onRenderProcessGone('), out.indexOf('override fun shouldOverrideUrlLoading('));
    expect(gone).toMatch(/outputFile\.delete\(\)[\s\S]*callbacks\.onRenderError\(PdfWriteException\(\)\)[\s\S]*view\.destroy\(\)\s+return true/);
    expect(out).toContain('import android.webkit.RenderProcessGoneDetail\n');
    // whatever comes second (a write that fails after its page is gone) is not answered again
    expect(out).toContain('this.callbacks = endOnce(callbacks)');
    expect(out).not.toContain('this.callbacks = callbacks\n');
    expect(plugin.addPageGone(out)).toBe(out);
  });

  it('stops the build when expo-print has changed, or handles it itself', () => {
    expect(() => plugin.addPageGone(KOTLIN.replace('this.callbacks = callbacks', 'callback = callbacks'))).toThrow(/has changed.*this\.callbacks = callbacks/);
    expect(() => plugin.addPageGone(KOTLIN + KOTLIN)).toThrow(/found 2 times/);
    expect(() => plugin.addPageGone(KOTLIN.replace('shouldOverrideUrlLoading', 'onRenderProcessGone'))).toThrow(/this plugin may go/);
  });

  it('has expo-print compiled with the app (its compiled copy would pass the change over), and the build checks that it was', () => {
    expect(JSON.parse(plugin.compileFromSource(CONFIG))).toEqual({ platforms: ['android'], android: { modules: ['expo.modules.print.PrintModule'] } });
    const once = plugin.compileFromSource(CONFIG);
    expect(plugin.compileFromSource(once)).toBe(once);
    expect(() => plugin.compileFromSource('{"platforms":["apple"]}')).toThrow(/no android part/);
    const gradle = plugin.addGuard('android {\n}\n');
    expect(gradle).toMatch(/^android \{\n\}\n/);
    expect(gradle).toContain("findProject(':expo-print')");
    expect(gradle).toContain(`'${TASK.slice('android/'.length)}'`);
    expect(gradle).toMatch(/throw new GradleException\(/);
    expect(plugin.addGuard(gradle)).toBe(gradle);
    // what it looks for is what is put in
    const mark = /\.contains\('([^']+)'\)/.exec(gradle)![1]!;
    expect(plugin.addPageGone(KOTLIN)).toContain(mark);
    expect(KOTLIN).not.toContain(mark);
  });

  it('writes nothing into the package unless both files can be changed', () => {
    const dir = temp();
    try {
      mkdirSync(dirname(join(dir, TASK)), { recursive: true });
      writeFileSync(join(dir, TASK), KOTLIN);
      expect(() => plugin.patchPackage(dir)).toThrow(/expo-module\.config\.json is not there/);
      writeFileSync(join(dir, 'expo-module.config.json'), '{}');
      expect(() => plugin.patchPackage(dir)).toThrow(/no android part/);
      expect(readFileSync(join(dir, TASK), 'utf8')).toBe(KOTLIN);
      writeFileSync(join(dir, 'expo-module.config.json'), CONFIG);
      plugin.patchPackage(dir);
      expect(readFileSync(join(dir, TASK), 'utf8')).toBe(plugin.addPageGone(KOTLIN));
      expect(readFileSync(join(dir, 'expo-module.config.json'), 'utf8')).toBe(plugin.compileFromSource(CONFIG));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // with the packages installed: a copy of the real one (an update of expo-print shows here, before the build)
  const installed = join(root, 'node_modules/expo-print');
  it.runIf(existsSync(join(installed, TASK)))('fits the expo-print that is installed', () => {
    const dir = temp();
    try {
      for (const file of [TASK, 'expo-module.config.json']) cpSync(join(installed, file), join(dir, file));
      plugin.patchPackage(dir);
      expect(readFileSync(join(dir, TASK), 'utf8')).toContain('override fun onRenderProcessGone(');
      expect(JSON.parse(readFileSync(join(dir, 'expo-module.config.json'), 'utf8')).android.publication).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
