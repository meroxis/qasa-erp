// What the release ships and says: the build and workflow settings, the Store listing and the notices.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareVersions } from '@qasa/core';
// @ts-expect-error a plain .mjs module the release run starts
import { minimumOf, withRule } from '../update-rule.mjs';
import { requiredUpdate } from './updates-logic.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');

describe('the installer build (electron-builder.yml)', () => {
  const config = read('apps/desktop/electron-builder.yml');

  it('has no generateUpdatesFilesForAllChannels, which does nothing with GitHub releases (app-release-15)', () => {
    expect(config).not.toMatch(/^generateUpdatesFilesForAllChannels/m);
  });

  it('says how a beta becomes a prerelease the way the workflow really does it: gh in the publish job, not a -c flag', () => {
    expect(config).not.toContain('-c.publish.releaseType');
    expect(read('.github/workflows/release.yml')).not.toContain('releaseType');
    expect(config).toContain('gh release create --prerelease');
    expect(read('.github/workflows/release.yml')).toMatch(/extra=\(--prerelease\)/);
    expect(read('apps/desktop/package.json')).toContain('electron-builder --win --publish never');
  });

  it('a beta\'s update file goes on its release as beta.yml, made from the latest.yml the build writes (2.0.0-beta.1 stopped here)', () => {
    const workflow = read('.github/workflows/release.yml');
    // electron-builder names the file latest.yml for GitHub whatever the version: a step that waits for beta.yml never passes
    expect(workflow).not.toContain('cp apps/desktop/release/beta.yml');
    expect(workflow).toContain('if [ "$BETA" = "true" ]; then cp apps/desktop/release/latest.yml release-files/beta.yml; else cp apps/desktop/release/latest.yml release-files/; fi');
    // and the file is this version's, naming this version's installer
    expect(workflow).toContain('grep -Eq "^version: ${VERSION}[[:space:]]*$" "$update"');
    expect(workflow).toContain('grep -q "Qasa-ERP-Setup-$VERSION.exe" "$update"');
    expect(workflow).toContain('if [ "$BETA" = "true" ]; then update=beta.yml; fi');
    expect(read('apps/desktop/electron-builder.yml')).toContain('electron-builder itself always names the file latest.yml for GitHub');
  });

  it('takes over a release made by hand for the tag only when it has no file on it, and never replaces one that has', () => {
    const workflow = read('.github/workflows/release.yml');
    const step = workflow.slice(workflow.indexOf('- name: Create the release draft'), workflow.indexOf('- name: Installer, update file and block map'));
    expect(step).toContain(`if files=$(gh release view "$GITHUB_REF_NAME" --json assets --jq '.assets | length' 2>/dev/null); then`);
    expect(step).toContain('if [ "$files" != "0" ]; then echo "A release for $GITHUB_REF_NAME with $files file(s) is already there: not replaced"; exit 1; fi');
    expect(step).toContain('gh release edit "$GITHUB_REF_NAME" --draft "${extra[@]}" --title "$title" --notes-file release-notes.md');
    // no release there: made as before, as a draft, for a tag that exists
    expect(step).toContain('gh release create "$GITHUB_REF_NAME" --draft --verify-tag "${extra[@]}" --title "$title" --notes-file release-notes.md');
    expect(step.indexOf('exit 1; fi')).toBeLessThan(step.indexOf('gh release edit'));
    expect(read('docs/releasing.md')).toContain('The app\'s run takes that hand-made release over (title, notes, files) as long as it has no file');
  });

  it('installs the third-party notices with the app (promises-15)', () => {
    expect(config).toMatch(/- from: \.\.\/\.\.\/THIRD_PARTY_NOTICES\.md\n\s+to: THIRD_PARTY_NOTICES\.md/);
  });
});

describe('the app build script (apps/desktop/build.mjs)', () => {
  const script = read('apps/desktop/build.mjs');
  const spawns = [...script.matchAll(/spawnSync\(([^;]*)\);/g)].map((m) => m[1]!);

  it('runs npm through this Node and npm-cli.js with no shell, so no argument list reaches a shell (DEP0190)', () => {
    expect(spawns.length).toBeGreaterThanOrEqual(1);
    for (const call of spawns) {
      expect(call).toMatch(/^process\.execPath, \[npmCli\(\), /);
      expect(call).toContain('shell: false');
    }
    expect(script).not.toMatch(/shell: (true|process\.platform)/);
    expect(script).not.toMatch(/['"`]npm\.cmd['"`]/);
  });
});

describe('the release workflow', () => {
  const workflow = read('.github/workflows/release.yml');
  const steps = workflow.split(/\n(?=      - )/);

  it('never leaves a token in .git/config: every checkout has persist-credentials: false', () => {
    const checkouts = steps.filter((s) => s.includes('uses: actions/checkout@'));
    expect(checkouts.length).toBeGreaterThanOrEqual(2);
    for (const step of checkouts) expect(step).toMatch(/persist-credentials: false/);
  });

  it('installs every package with no install scripts, then runs the needed ones by name', () => {
    const installs = [...workflow.matchAll(/npm ci[^\n]*/g)].map((m) => m[0]);
    expect(installs.length).toBeGreaterThanOrEqual(2);
    for (const line of installs) expect(line).toContain('--ignore-scripts');
    expect(workflow).toContain('node node_modules/esbuild/install.js');
    expect(workflow).toContain('node node_modules/electron/install.js');
    // inside its package: the script copies vendor/7z-<arch>.exe relative to the working folder
    expect(workflow).toContain('(cd node_modules/electron-winstaller && node script/select-7z-arch.js)');
  });

  it('writes the third-party notices again after the Rust module and before the installer', () => {
    const at = (text: string) => workflow.indexOf(text);
    expect(at('node scripts/third-party-notices.mjs')).toBeGreaterThan(at('node native/licence/build.mjs'));
    expect(at('node scripts/third-party-notices.mjs')).toBeLessThan(at('npm run dist -w @qasa/desktop'));
  });

  it('builds with no token that writes releases; a second job that runs no project code checks the files and publishes them', () => {
    const jobs = workflow.split('\n  publish:\n');
    expect(jobs).toHaveLength(2);
    const [build, publish] = jobs as [string, string];
    expect(build).toMatch(/^permissions:\n  contents: read/m);
    expect(build).not.toContain('contents: write');
    expect(build).not.toContain('GITHUB_TOKEN');
    expect(build).not.toContain('--publish always');
    expect(build).toContain('npm run dist -w @qasa/desktop');
    expect(build).toContain('sha256sum * > SHA256SUMS');
    expect(publish).toContain('contents: write');
    expect(publish).toContain('environment: release');
    expect(publish).toContain('sha256sum --check --strict SHA256SUMS');
    // nothing of the repository runs where the token is: no checkout, no npm, no node
    expect(publish).not.toMatch(/actions\/checkout|npm |node /);
    expect(read('native/licence/build.mjs')).toContain("'--locked'");
  });

  it('type-checks the Pro module and audits the packages the app ships, as it audits Pro\'s', () => {
    const at = (text: string) => workflow.indexOf(text);
    expect(workflow).toMatch(/^ {10}npm audit --omit=dev --audit-level=high$/m);
    expect(workflow).toContain('npm audit --prefix pro --omit=dev --audit-level=high');
    expect(at('npx tsc -p pro --noEmit')).toBeGreaterThan(at('npm ci --prefix pro --ignore-scripts'));
    expect(at('npx tsc -p pro --noEmit')).toBeLessThan(at('npm run dist -w @qasa/desktop'));
    // the Pro type check leaves out the one Pro test that imports the phone app's code (Pro's own tsconfig, as its CI
    // runs it), so it needs no phone packages; that test runs with the tests below, after they are installed. (pro/ is
    // the private Pro module, present only in Meroxis' checkout and the release build.)
    const proConfig = 'pro/tsconfig.json';
    if (existsSync(join(root, proConfig))) expect((JSON.parse(read(proConfig)) as { exclude?: string[] }).exclude).toContain('src/phone/phone-relay.test.ts');
    expect(workflow).not.toMatch(/type check follows/);
    expect(workflow).toContain('The Pro type check below leaves that one test out');
  });

  it('runs the tests that need PHP or the phone app\'s packages instead of skipping them', () => {
    const at = (text: string) => workflow.indexOf(text);
    const test = at('- run: npm test');
    // the phone through the relay to the office (pro/src/phone/phone-relay.test.ts) needs the phone app's packages
    expect(at('npm ci --prefix apps/mobile --ignore-scripts')).toBeLessThan(test);
    // the PHP client and WooCommerce plugin (pro/src/webapi/php-relay.test.ts): PHP with openssl and sodium, checked
    const php = steps.find((s) => s.includes('uses: shivammathur/setup-php@'))!;
    expect(php).toMatch(/extensions: openssl, sodium/);
    expect(php).toMatch(/fail-fast: true/);
    expect(at('uses: shivammathur/setup-php@')).toBeLessThan(test);
    expect(workflow).toContain('extension_loaded("openssl") && extension_loaded("sodium")');
  });

  it('pins every action from outside GitHub to a commit, in both workflows', () => {
    for (const file of ['.github/workflows/release.yml', '.github/workflows/tests.yml']) {
      const uses = [...read(file).matchAll(/uses: ([^@\s]+)@(\S+)/g)];
      expect(uses.length, file).toBeGreaterThan(0);
      for (const [, action, ref] of uses) if (!action!.startsWith('actions/')) expect(ref, `${file}: ${action}`).toMatch(/^[0-9a-f]{40}$/);
    }
  });
});

describe('the rule that asks older copies to update (update-rule.json)', () => {
  const { version } = JSON.parse(read('apps/desktop/package.json')) as { version: string };
  const rule = JSON.parse(read('apps/desktop/update-rule.json')) as Record<string, unknown>;
  // as electron-builder writes it
  const file = (v: string) => `version: ${v}\nfiles:\n  - url: Qasa-ERP-Setup-${v}.exe\n    sha512: AA==\n    size: 1\npath: Qasa-ERP-Setup-${v}.exe\nsha512: AA==\nreleaseDate: '2026-12-26T12:47:18.086Z'\n`;

  it('is null or a version, never one newer than this release', () => {
    expect(Object.keys(rule)).toEqual(['minimumVersion']);
    if (rule.minimumVersion !== null) {
      expect(rule.minimumVersion).toMatch(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/);
      expect(compareVersions(rule.minimumVersion as string, version)).toBeLessThanOrEqual(0);
    }
  });

  it('adds one line at the end of latest.yml, which the app reads back as the rule; null leaves the file alone', () => {
    expect(withRule(file('2.0.5'), { minimumVersion: null }, '2.0.5')).toBe(file('2.0.5'));
    const ruled = withRule(file('2.0.5'), { minimumVersion: '2.0.4' }, '2.0.5') as string;
    expect(ruled).toBe(`${file('2.0.5')}minimumVersion: 2.0.4\n`);
    expect(withRule(file('2.0.5').trimEnd(), { minimumVersion: '2.0.5' }, '2.0.5')).toMatch(/Z'\nminimumVersion: 2\.0\.5\n$/);
    const line = /^minimumVersion: (.+)$/m.exec(ruled)![1];
    expect(requiredUpdate({ version: '2.0.5', minimumVersion: line }, '2.0.3')).toBe(true);
    expect(requiredUpdate({ version: '2.0.5', minimumVersion: line }, '2.0.4')).toBe(false);
  });

  it('stops the release for a wrong value, a version it doesn\'t bring, or a file that is not this release\'s', () => {
    for (const minimumVersion of ['', '2.0', 'v2.0.4', '2.0.4-beta.1', '2.0.4\nfiles: []', '$(rm -rf .)', '2.0.4"; exit', 2, true, ['2.0.4'], { a: 1 }, undefined]) {
      expect(() => minimumOf({ minimumVersion }, '2.0.5'), JSON.stringify(minimumVersion)).toThrow(/update rule/);
    }
    expect(() => minimumOf({ minimumVersion: '2.0.6' }, '2.0.5')).toThrow(/newer than this release/);
    expect(() => minimumOf({ minimumVersion: '2.0.10' }, '2.0.9')).toThrow(/newer than this release/);
    expect(minimumOf({ minimumVersion: '2.0.9' }, '2.0.10')).toBe('2.0.9');
    for (const bad of [null, [], {}, { minimumVersion: null, force: true }]) expect(() => minimumOf(bad, '2.0.5'), JSON.stringify(bad)).toThrow(/update rule/);
    // a beta carries no rule
    expect(() => minimumOf({ minimumVersion: null }, '2.1.0-beta.1')).toThrow(/not a stable version/);
    expect(() => withRule(file('2.0.4'), { minimumVersion: '2.0.4' }, '2.0.5')).toThrow(/not for 2\.0\.5/);
    expect(() => withRule(`${file('2.0.5')}minimumVersion: 2.0.1\n`, { minimumVersion: '2.0.4' }, '2.0.5')).toThrow(/already has/);
  });

  it('runs as the release runs it, with its own files beside it, and fails the step when the rule is wrong', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qasa-rule-'));
    try {
      cpSync(join(root, 'apps/desktop/update-rule.mjs'), join(dir, 'update-rule.mjs'));
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '2.0.5' }));
      const latest = join(dir, 'latest.yml');
      const run = (minimumVersion: unknown) => {
        writeFileSync(join(dir, 'update-rule.json'), JSON.stringify({ minimumVersion }));
        writeFileSync(latest, file('2.0.5'));
        const { status } = spawnSync(process.execPath, [join(dir, 'update-rule.mjs'), latest], { stdio: 'ignore' });
        return { status, text: readFileSync(latest, 'utf8') };
      };
      expect(run('2.0.4')).toEqual({ status: 0, text: `${file('2.0.5')}minimumVersion: 2.0.4\n` });
      expect(run(null)).toEqual({ status: 0, text: file('2.0.5') });
      expect(run('9.9.9')).toEqual({ status: 1, text: file('2.0.5') });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('goes into a stable release\'s update file only, in the build job, before the checksums are made', () => {
    const workflow = read('.github/workflows/release.yml');
    const [build, publish] = workflow.split('\n  publish:\n') as [string, string];
    const step = build.slice(build.indexOf('- name: Release files'), build.indexOf('name: release-files'));
    const line = 'if [ "$BETA" != "true" ]; then node apps/desktop/update-rule.mjs "$update"; fi';
    expect(step).toContain(line);
    expect(step.indexOf('grep -q "Qasa-ERP-Setup-$VERSION.exe" "$update"')).toBeLessThan(step.indexOf(line));
    expect(step.indexOf(line)).toBeLessThan(step.indexOf('sha256sum * > SHA256SUMS'));
    expect(publish).not.toContain('update-rule');
    // the value stays out of the workflow's shell
    expect(workflow).not.toContain('minimumVersion');
    expect(read('docs/releasing.md')).toContain('## Requiring an update');
  });
});

describe('the test workflow (tests.yml)', () => {
  const workflow = read('.github/workflows/tests.yml');

  it('only reads the repository', () => {
    expect(workflow).toMatch(/^permissions:\n  contents: read$/m);
    expect(workflow).not.toMatch(/:\s*write\b/);
  });

  it('type-checks and tests the phone app, which is not in the workspace, with its packages installed as locked and no scripts', () => {
    const phone = workflow.split('\n  phone:\n')[1] ?? '';
    expect(phone).toMatch(/working-directory: apps\/mobile/);
    expect(phone).toMatch(/cache-dependency-path: apps\/mobile\/package-lock\.json/);
    expect(phone).toContain('- run: npm ci --ignore-scripts');
    expect(phone).toContain('- run: npm run typecheck');
    expect(phone).toContain('- run: npm test');
    expect(read('apps/mobile/package.json')).toMatch(/"typecheck": "tsc --noEmit"/);
  });
});

describe('the third-party notices', () => {
  const notices = read('THIRD_PARTY_NOTICES.md');

  it('mark electron-updater and its runtime as shipped (bundled into the desktop shell) and carry the licence texts', () => {
    expect(notices).toMatch(/^\| electron-updater \| [^|]+ \| MIT \| shipped \|$/m);
    expect(notices).toMatch(/^\| builder-util-runtime \| [^|]+ \| MIT \| shipped \|$/m);
    expect(notices).toMatch(/^\| electron \| [^|]+ \| MIT \| shipped \|$/m);
    expect(notices).toContain('\n## Licence texts\n');
  });
});

describe('the Microsoft Store listing', () => {
  const listing = JSON.parse(read('apps/desktop/store-listing.json')) as {
    listings: Record<'en-us' | 'ar' | 'ku-arab', { description: string; features: string[]; shortDescription: string; releaseNotes: string }>;
  };
  const { 'en-us': en, ar, 'ku-arab': ku } = listing.listings;

  it('uses the app\'s Kurdish names for the preparer and the checker', () => {
    const all = JSON.stringify(ku);
    expect(all).not.toContain('ئامادەکەر');
    expect(all).not.toContain('پشکنەر');
    expect(all).toContain('ئامادەکار');
    expect(all).toContain('وردبین');
  });

  it('describes the trial as the app runs it: the first month free, once per PC, starting by itself', () => {
    expect(en.description).toContain('The first month on each PC is free');
    expect(en.description).toContain('once per PC');
    expect(en.description).not.toMatch(/never starts on its own|up to 5 users|You start it yourself/);
    expect(ar.description).toContain('الشهر الأول على كل حاسوب مجاني');
    expect(ar.description).toContain('مرة واحدة لكل حاسوب');
    expect(ar.description).not.toContain('مرة واحدة لكل شركة');
    expect(ku.description).toContain('مانگی یەکەم لەسەر هەر کۆمپیوتەرێک بەخۆڕاییە');
    expect(ku.description).toContain('یەک جار بۆ هەر کۆمپیوتەرێک');
    for (const text of [en.description, ar.description, ku.description]) expect(text).toContain('Qasa Relay');
  });

  it('says only the core is open source', () => {
    for (const text of [en.description, ar.description, ku.description]) expect(text).toContain('AGPL');
    expect(en.description).toContain('The core of Qasa ERP is open source');
    expect(en.description).toContain('The Starter, Pro and Business features are a separate proprietary module.');
    expect(read('apps/desktop/store-listing.json')).toContain('the Starter, Pro and Business features are a separate proprietary module under the Qasa ERP license terms');
  });

  it('states every limit of the free month as the app sets it: up to 3 companies on the PC and 3 phones for each company', () => {
    // why: Store policy 10.8.4 wants every limit of a trial in the description (a submission was refused for it once)
    const plans = read('packages/core/src/plans.ts');
    expect(plans).toContain("pro: { id: 'pro', limits: { companies: 3,");
    expect(plans).toContain('limits = { ...PLANS.business.limits, companies: PLANS.pro.limits.companies };');
    // the phones' limit lives in the private Pro module (present in Meroxis' checkout and the release build)
    const phone = 'pro/src/phone/phone.ts';
    if (existsSync(join(root, phone))) expect(read(phone)).toContain("return plan === 'business' && source !== 'trial' ? null : 3;");
    expect(en.description).toContain('During that month you can keep up to 3 companies on the PC and pair up to 3 phones with each company (on the office Wi-Fi, as Qasa Relay is not part of the free month), and use everything else: unlimited users and warehouses');
    expect(ar.description).toContain('خلال هذا الشهر يمكن أن يكون على الحاسوب حتى 3 شركات، وأن تربط بكل شركة حتى 3 هواتف (على Wi-Fi المكتب، لأن Qasa Relay ليس من الشهر المجاني)، وتستخدم كل ما سوى ذلك: مستخدمون ومخازن بلا حد');
    expect(ku.description).toContain('لەم مانگەدا دەتوانیت تا 3 کۆمپانیات لەسەر کۆمپیوتەرەکە هەبێت و تا 3 مۆبایل بە هەر کۆمپانیایەکەوە ببەستیتەوە (لەسەر Wi-Fi ی نووسینگە، چونکە Qasa Relay لە مانگی بەخۆڕاییدا نییە)، و هەموو شتێکی تریش بەکاردەهێنیت: بەکارهێنەر و کۆگای بێسنوور');
  });

  it('names the phones\' place in Settings as the app has it, and how many phones each plan pairs', () => {
    // the phones card sits in the Office network section: there is no Phones section
    const settings = read('apps/web/src/pages/Settings.tsx');
    expect(settings).toContain("{ id: 'network', icon: 'branch', name: 'netTitle'");
    expect(settings).toContain('<OfficeNetworkCard /><PhonesCard /><DatabaseCard />');
    expect(settings).not.toMatch(/\{ id: 'phones'/);
    expect(read('apps/web/src/i18n.ts')).toContain("netTitle: ['شبكة المكتب', 'Office network', 'تۆڕی نووسینگە']");
    expect(read('apps/web/src/i18n/phone.ts')).toContain("ph_title: ['الهواتف (تطبيق قاصة)', 'Phones (Qasa app)', 'مۆبایلەکان (ئەپی قاسە)']");
    expect(en.description).toContain('pair phones in Settings → Office network → Phones (Qasa app). Up to 3 phones per company on Starter and Pro, without a limit on Business; on Starter the phones work on the office Wi-Fi only.');
    expect(ar.description).toContain('واربط الهواتف من الإعدادات ← شبكة المكتب ← الهواتف (تطبيق قاصة). حتى 3 هواتف لكل شركة في Starter وPro، وبلا حد في Business؛ وفي Starter تعمل الهواتف على Wi-Fi المكتب فقط.');
    expect(ku.description).toContain('مۆبایلەکان لە ڕێکخستنەکان ← تۆڕی نووسینگە ← مۆبایلەکان (ئەپی قاسە) ببەستەوە. تا 3 مۆبایل بۆ هەر کۆمپانیایەک لە Starter و Pro، و بێ سنوور لە Business؛ لە Starter مۆبایلەکان تەنها لەسەر Wi-Fi ی نووسینگە کار دەکەن.');
    for (const l of [en, ar, ku]) {
      expect([l.description, l.releaseNotes, ...l.features].join('\n')).not.toMatch(/Settings → Phones|الإعدادات ← الهواتف|ڕێکخستنەکان ← مۆبایلەکان/);
    }
  });

  it('never promises OneDrive: the app still shows it as coming soon, as no build signs in to it yet', () => {
    // a service shows as coming soon in a build without its client ID; the release build has none for OneDrive yet (no
    // QASA_MS_CLIENT_ID secret): name OneDrive here only once a release signs in to it
    expect(read('apps/web/src/pages/cloud-providers.ts')).toContain("state: configured[provider] === true ? 'connect' : 'soon'");
    expect(read('apps/web/src/i18n/cloud.ts')).toContain("cl_soon: ['{p}: قريباً', '{p}: coming soon', '{p}: بەم زووانە'],");
    for (const l of [en, ar, ku]) expect([l.shortDescription, l.description, l.releaseNotes, ...l.features].join('\n')).not.toContain('OneDrive');
  });

  it('ships no {{…}} placeholder: once the app is on the version its "What\'s new" names, that version\'s items are written', () => {
    const version = (JSON.parse(read('apps/desktop/package.json')) as { version: string }).version;
    const numbers = (v: string) => v.split('-')[0]!.split('.').map(Number);
    const older = (a: string, b: string) => {
      const [x, y] = [numbers(a), numbers(b)];
      const at = x.findIndex((n, i) => n !== y[i]);
      return at >= 0 && x[at]! < y[at]!;
    };
    for (const [lang, l] of Object.entries(listing.listings)) {
      const named = /^\S+ ERP (\d+\.\d+\.\d+(?:-[\w.]+)?)\./.exec(l.releaseNotes)?.[1] ?? '';
      expect(named, lang).toMatch(/^\d+\.\d+\.\d+/);
      if (named === version) expect(l.releaseNotes, lang).not.toMatch(/\{\{|\}\}/);
      // a stable release (a beta never goes to the Store) is never sent with the text of an older one, nor with a draft
      // left for a version number it did not take (1.5.0 instead of 1.4.3). The one exception is a release that goes to
      // GitHub and the website only (1.5.1 at first): the Store keeps the version it has, and docs/releasing.md says so in that
      // version's release-day steps, naming the version the Store stays on
      // A stable release never goes out with a Store text naming a newer version than its own (a draft for a coming
      // version is written while that version is in beta, when the app's number is the same without the -beta part)
      if (!version.includes('-')) expect(older(version, named), `${lang}: the Store "What's new" names ${named}, newer than the app's ${version}`).toBe(false);
      if (!version.includes('-') && older(named, version)) {
        const days = read('docs/releasing.md').split(/^(?=## )/m);
        const day = days.find((d) => d.startsWith(`## Release day for ${version} `) || d.startsWith(`## Release day for ${version}\n`)) ?? '';
        expect(day, `${lang}: the Store "What's new" names ${named}, the app is ${version}, and docs/releasing.md has no GitHub-only release day for ${version}`).toContain(`the Store stays on ${named}`);
      }
    }
  });
});

describe('the release notes of 1.0.0 (kept as shipped)', () => {
  const notes = read('apps/desktop/release-notes/1.0.0.md');
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';

  it('tells the holders of 0.1.8 licences to connect once in the first month, before the list of what is new', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) {
      expect(section(lang).trim().length).toBeGreaterThan(500);
      expect(section(lang).indexOf('0.1.8')).toBeLessThan(section(lang).indexOf('Qasa Relay'));
    }
  });

  it('names the big 1.0 features, the language choice and the user guide', () => {
    const en = section('en');
    for (const feature of ['Payroll', 'Point of sale', 'quotations', 'sales pipeline', 'Banks & cheques', 'Fixed assets', 'Print design', 'letterhead',
      'barcode labels', 'Branches', 'several companies on one PC', 'Cloud backup', 'Qasa Relay', 'WooCommerce', 'Activation', 'language on the first screen',
      'user guide', 'Security']) expect(en, feature).toContain(feature);
    for (const word of ['الرواتب', 'نقطة البيع', 'تصميم الطباعة', 'Qasa Relay', 'دليل الاستخدام']) expect(section('ar')).toContain(word);
    for (const word of ['مووچە', 'خاڵی فرۆشتن', 'دیزاینی چاپ', 'Qasa Relay', 'ڕێنمایی بەکارهێنان']) expect(section('ku')).toContain(word);
  });

  it('names the plan of the sales pipeline (Pro) and of branches (Business), and who connects in an office', () => {
    expect(section('en')).toContain('the **sales pipeline** (Pro)');
    expect(section('en')).toContain('**Branches** (Business)');
    expect(section('ar')).toContain('**متابعة المبيعات** (Pro)');
    expect(section('ar')).toContain('**الفروع** (Business)');
    expect(section('ku')).toContain('**بەدواداچوونی فرۆشتن** (Pro)');
    expect(section('ku')).toContain('**لقەکان** (Business)');
    expect(section('en')).toMatch(/office network,\*\* the PC that keeps the company file is the one to connect/);
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang)).toContain('my.qasaerp.com');
    expect(section('ku')).not.toContain('مۆڵەتی چالاکی');
  });
});

describe('the release notes of 1.0.1 (kept as shipped)', () => {
  const notes = read('apps/desktop/release-notes/1.0.1.md');
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';

  it('has notes in Arabic, English and Kurdish', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang).trim().length).toBeGreaterThan(300);
  });

  it('says Google Drive backup works now, where to find it, and that only encrypted copies go up to files the app made itself', () => {
    expect(section('en')).toContain('Settings → Backups → Cloud backup → **Connect Google Drive**');
    expect(section('en')).toMatch(/Only \*\*encrypted\*\* copies go up/);
    expect(section('en')).toMatch(/only sees the files it makes itself/);
    expect(section('ar')).toContain('الإعدادات ← النسخ الاحتياطية ← النسخ إلى السحابة ← **ربط Google Drive**');
    expect(section('ar')).toContain('**مشفّرة**');
    expect(section('ku')).toContain('ڕێکخستنەکان ← باکئەپەکان ← باکئەپ بۆ هەور ← **پەیوەستکردنی Google Drive**');
    expect(section('ku')).toContain('**شفرەکراو**');
  });

  it('says OneDrive comes later, and never that it works now', () => {
    expect(section('en')).toContain('**OneDrive comes in a later update.**');
    expect(section('ar')).toContain('**OneDrive يأتي في تحديث لاحق.**');
    expect(section('ku')).toContain('**OneDrive لە نوێکردنەوەیەکی داهاتوودا دێت.**');
    expect(notes).not.toMatch(/Google Drive and OneDrive|Google Drive وOneDrive|Google Drive و OneDrive/);
  });

  it('still tells the holders of 0.1.8 licences to connect once in the first month, in each language', () => {
    expect(section('en')).toMatch(/0\.1\.8[\s\S]*connect this PC to the internet at least once during your first month/);
    expect(section('ar')).toMatch(/0\.1\.8[\s\S]*فاربط هذا الحاسوب بالإنترنت مرة واحدة على الأقل خلال شهرك الأول/);
    expect(notes).not.toMatch(/فصِل|فصل هذا الحاسوب/);
    expect(section('ku')).toMatch(/0\.1\.8[\s\S]*لە مانگی یەکەمت[\s\S]*یەک جار ئەم کۆمپیوتەرە بە ئینتەرنێتەوە ببەستە/);
  });
});

describe('the release notes of 1.0.2 (kept as shipped)', () => {
  const notes = read('apps/desktop/release-notes/1.0.2.md');
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';

  it('says Google Drive backup connects again and that the 1.0.1 sign-in error invalid_client is fixed', () => {
    expect(section('en')).toContain('**Google Drive backup connects again.**');
    expect(section('ar')).toContain('**ربط Google Drive يعمل من جديد.**');
    expect(section('ku')).toContain('**پەیوەستکردنی Google Drive دیسان کار دەکات.**');
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang)).toMatch(/1\.0\.1[\s\S]*Error 401: invalid_client/);
  });

  it('says OneDrive comes later, and never that it works now', () => {
    expect(section('en')).toContain('**OneDrive comes in a later update.**');
    expect(section('ar')).toContain('**OneDrive يأتي في تحديث لاحق.**');
    expect(section('ku')).toContain('**OneDrive لە نوێکردنەوەیەکی داهاتوودا دێت.**');
    expect(notes).not.toMatch(/Google Drive and OneDrive|Google Drive وOneDrive|Google Drive و OneDrive/);
  });
});

describe('the release notes of 1.3.0 (kept as shipped)', () => {
  const notes = read('apps/desktop/release-notes/1.3.0.md');
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';

  it('has notes in Arabic, English and Kurdish', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang).trim().length).toBeGreaterThan(300);
  });

  it('tells of the bigger menu, Settings as rectangles and the Employees group, in the words the app uses', () => {
    const words = read('apps/web/src/i18n.ts');
    expect(words).toContain("gPeople: ['الموظفون', 'Employees', 'کارمەندان']");
    expect(words).toContain("displayTitle: ['اللغة والعرض', 'Language and display', 'زمان و پیشاندان']");
    expect(words).toContain("densityCompact: ['مضغوط', 'Compact', 'چڕ']");
    expect(section('en')).toContain('the menu at the side has bigger text and taller rows, and each group heading is a row of its own with an icon');
    expect(section('en')).toContain('The **Compact** density (Settings → **Language and display**) keeps the menu near its old size.');
    expect(section('ar')).toContain('كثافة العرض **مضغوط** (الإعدادات ← **اللغة والعرض**) تُبقي القائمة قريبة من حجمها السابق.');
    expect(section('ku')).toContain('چڕیی پیشاندانی **چڕ** (ڕێکخستنەکان ← **زمان و پیشاندان**) لیستەکە نزیک لە قەبارەی پێشووی دەهێڵێتەوە.');
    expect(section('en')).toContain('Settings opens as a grid of rectangles, one for each section. Each section opens on its own page, with a **Back** link at the top.');
    expect(section('ar')).toContain('تفتح الإعدادات كشبكة من المستطيلات، مستطيل لكل قسم.');
    expect(section('ku')).toContain('ڕێکخستنەکان وەک تۆڕێک لە لاکێشە دەکرێنەوە، بۆ هەر بەشێک لاکێشەیەک.');
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang), lang).toMatch(/[*]{2}People[*]{2}.*[*]{2}Employees[*]{2}/);
  });

  it('tells of adding a customer or supplier in the box and of the one save button (F9), with the names the buttons carry', () => {
    const words = read('apps/web/src/i18n/invoice-speed.ts');
    expect(words).toContain("sv_print_next: ['حفظ وطباعة والتالية', 'Save, print and next', 'پاشەکەوت، چاپ و داهاتوو']");
    expect(words).toContain("sv_whatsapp: ['حفظ وإرسال على واتساب', 'Save and send on WhatsApp', 'پاشەکەوت و ناردن بە واتسئاپ']");
    expect(read('apps/web/src/pages/Invoices.tsx')).toContain('shortcut="F9"');
    expect(section('en')).toContain('a **+** inside the customer or supplier box adds a new one on the spot: name, phone, city or address, and the price list for a customer.');
    expect(section('en')).toContain('one **Save, print and next** button (**F9**). Its menu holds the other ways: **Save and print**, **Save and next**, **Save and send on WhatsApp**, **Post invoice** and **Save as draft**. The button remembers the way you chose last.');
    expect(section('ar')).toContain('زر واحد **حفظ وطباعة والتالية** (**F9**). وفي قائمته الطرق الأخرى: **حفظ وطباعة**، **حفظ والتالية**، **حفظ وإرسال على واتساب**، **ترحيل الفاتورة** و**حفظ كمسودة**.');
    expect(section('ku')).toContain('یەک دوگمەی **پاشەکەوت، چاپ و داهاتوو**یان هەیە (**F9**). لە لیستەکەیدا ڕێگەکانی تر هەن: **پاشەکەوت و چاپ**، **پاشەکەوت و داهاتوو**، **پاشەکەوت و ناردن بە واتسئاپ**، **تۆمارکردنی پسوولە** و **پاشەکەوت وەک ڕەشنووس**.');
    expect(section('ar')).toContain('وتنبهك قاصة إذا وُجد من له الهاتف نفسه أو الاسم نفسه.');
    expect(section('ku')).toContain('قاسە ئاگادارت دەکاتەوە ئەگەر کەسێک بە هەمان تەلەفۆن یان هەمان ناو پێشتر هەبێت.');
  });

  it('names the Starter plan as the app has it: 165,000 IQD a year, 2 users, 1 company, every Pro feature except Qasa Relay and the cloud backup', () => {
    // the app's own plan table (packages/core/src/plans.ts): the texts say what it says
    const plans = read('packages/core/src/plans.ts');
    expect(plans).toContain('PLAN_PRICE_IQD: Readonly<Record<PaidPlanId, number>> = { starter: 165_000, pro: 350_000, business: 1_000_000 }');
    expect(plans).toContain("starter: { id: 'starter', limits: { companies: 1, users: 2, warehouses: null }, features: STARTER_FEATURES }");
    expect(plans).toContain("STARTER_LEAVES_OUT: readonly Feature[] = ['relay', 'cloudBackup']");
    expect(section('en')).toContain('**Starter plan:** a new plan between Free and Pro, at 165,000 IQD a year: **2 users** and **1 company**, warehouses without a limit, and every Pro feature except **Qasa Relay** and the **cloud backup**.');
    expect(section('ar')).toContain('**خطة Starter:** خطة جديدة بين المجانية وPro، بسعر 165,000 دينار عراقي في السنة: **مستخدمان** و**شركة واحدة**، ومخازن بلا حد، وكل ميزات Pro عدا **Qasa Relay** و**النسخ إلى السحابة**.');
    expect(section('ku')).toContain('**پلانی Starter:** پلانێکی نوێ لە نێوان بەخۆڕایی و Pro، بە 165,000 دیناری عێراقی بۆ ساڵێک: **2 بەکارهێنەر** و **یەک کۆمپانیا**، کۆگای بێ سنوور، و هەموو تایبەتمەندییەکانی Pro جگە لە **Qasa Relay** و **باکئەپ بۆ هەور**.');
    // the office network on Starter: the office's own network, not the internet
    expect(section('en')).toContain("The office network works inside the office, on the office's own network, and not over the internet");
    expect(section('ar')).toContain('تعمل شبكة المكتب داخل المكتب على شبكته نفسها، لا عبر الإنترنت');
    expect(section('ku')).toContain('تۆڕی نووسینگە لەناو نووسینگە لەسەر تۆڕی خودی نووسینگە کار دەکات، نەک لە ڕێی ئینتەرنێتەوە');
  });

  it('says a Starter licence needs 1.3.0 or later, and to update every PC before entering the key', () => {
    expect(section('en')).toContain("**A Starter licence needs Qasa ERP 1.3.0 or later.** Earlier versions don't accept its key: update every PC first, then enter the key in **Plan & license**.");
    expect(section('ar')).toContain('**ترخيص Starter يحتاج قاصة ERP 1.3.0 أو أحدث.** الإصدارات الأقدم لا تقبل مفتاحه: حدّث كل الحواسيب أولاً، ثم أدخل المفتاح في **الخطة والترخيص**.');
    expect(section('ku')).toContain('**مۆڵەتی Starter پێویستی بە قاسە ERP 1.3.0 یان نوێتر هەیە.** وەشانە کۆنترەکان کلیلەکەی وەرناگرن: سەرەتا هەموو کۆمپیوتەرەکان نوێ بکەرەوە، پاشان کلیلەکە لە **پلان و مۆڵەت** داخڵ بکە.');
    // why: a licence key and an activation token may name only the plans the app knows (1.2.1 knew pro and business)
    expect(read('packages/server/src/license.ts')).toContain('plan: z.enum(PAID_PLAN_IDS)');
    expect(read('packages/server/src/activation.ts')).toContain('plan: z.enum(PAID_PLAN_IDS)');
    expect(read('packages/core/src/plans.ts')).toContain("PAID_PLAN_IDS = ['starter', 'pro', 'business'] as const");
  });

  it('says the number of users in a plan now counts at sign-in on every plan: admins first, then the earliest made, and nothing is deleted', () => {
    expect(section('en')).toContain('**The number of users in your plan now counts at sign-in too, on every plan** (Free 1, Starter 2, Pro 5, Business without a limit, or the number written in your licence).');
    expect(section('ar')).toContain('**عدد المستخدمين في خطتك صار يُحسب عند تسجيل الدخول أيضاً، في كل الخطط** (المجانية 1، Starter 2، Pro 5، Business بلا حد، أو العدد المكتوب في ترخيصك).');
    expect(section('ku')).toContain('**ژمارەی بەکارهێنەرانی پلانەکەت ئێستا لە کاتی چوونەژوورەوەشدا دەژمێردرێت، لە هەموو پلانەکاندا** (بەخۆڕایی 1، Starter 2، Pro 5، Business بێ سنوور، یان ئەو ژمارەیەی لە مۆڵەتەکەتدا نووسراوە).');
    expect(section('en')).toContain('only as many as the plan allows can sign in: admins first, then the users made earliest');
    expect(section('ar')).toContain('فلا يستطيع الدخول إلا العدد الذي تسمح به الخطة: المدراء أولاً، ثم الأقدم إنشاءً');
    expect(section('ku')).toContain('تەنها ئەو ژمارەیەی پلانەکە ڕێگەی پێدەدات دەتوانن بچنە ژوورەوە: سەرەتا بەڕێوەبەران، پاشان ئەوانەی زووتر دروستکراون');
    // the Users page's own words for the mark, and where the page is
    expect(section('en')).toContain('Settings → **Users** marks them **Over the plan**');
    expect(section('ar')).toContain('الإعدادات ← **المستخدمون** علامة **فوق حد الخطة**');
    expect(section('ku')).toContain('ڕێکخستنەکان ← **بەکارهێنەران** نیشانەی **سەروو سنووری پلان**');
    expect(read('apps/web/src/i18n.ts')).toContain("userOverLimit: ['فوق حد الخطة', 'Over the plan', 'سەروو سنووری پلان']");
    expect(section('en')).toContain('**Nothing is deleted and no user is switched off**, and an admin always keeps a place');
    expect(section('ar')).toContain('**لا يُحذف شيء ولا يُوقَف أي مستخدم**، ويبقى للمدير مكان دائماً');
    expect(section('ku')).toContain('**هیچ شتێک ناسڕدرێتەوە و هیچ بەکارهێنەرێک ناچالاک ناکرێت**، و بەڕێوەبەر هەمیشە شوێنی دەمێنێت');
  });

  it('upgrades no company file in 1.3.0, so it has no "Before you update" warning', () => {
    expect(notes).not.toMatch(/Before you update|قبل التحديث|پێش نوێکردنەوە/);
    expect(notes).not.toMatch(/company file is upgraded|يُرقّى ملف الشركة|فایلی کۆمپانیا بەرز دەکرێتەوە/);
  });
});

describe('the release notes of 1.4.0 (kept as shipped)', () => {
  const notes = read('apps/desktop/release-notes/1.4.0.md');
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';
  const listing = JSON.parse(read('apps/desktop/store-listing.json')) as {
    listings: Record<'en-us' | 'ar' | 'ku-arab', { releaseNotes: string; features: string[]; description: string }>;
  };

  const store = listing.listings;

  it('has the notes of 1.4.0 in Arabic, English and Kurdish', () => {
    expect(notes).toMatch(/^\*\*Qasa ERP 1\.4\.0 for Windows\*\*: /);
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang).trim().length, lang).toBeGreaterThan(3000);
    // the three languages tell of the same things: the same headings and the same number of points under them
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
  });

  it('says plainly that 1.3 cannot open a company file 1.4 has upgraded, so every PC and the Store version are updated', () => {
    // why: 1.4 adds migration 13 (the item's purchase price, the vouchers that wait for approval), and an app refuses a newer file
    const db = read('packages/server/src/db.ts');
    expect(db).toContain('{ sql: V13, mysql: { tables: true, steps: () => V13_MYSQL_STEPS } }');
    expect(db).toContain("if (version > app) throw new AppError(409, 'database_newer', { version, app });");
    expect(section('en')).toContain('### Before you update\n- **The company file is upgraded to a new version.** A copy of it is kept beside it before the update. Qasa ERP 1.3 cannot open a file that 1.4 has upgraded, so update every PC that opens the same company, and the Microsoft Store version too.');
    expect(section('ar')).toContain('### قبل التحديث\n- **يُرقّى ملف الشركة إلى إصدار جديد.** تُحفظ نسخة منه بجانبه قبل التحديث. لا يفتح قاصة ERP 1.3 ملفاً رقّاه الإصدار 1.4، فحدّث كل حاسوب يفتح الشركة نفسها، ونسخة متجر Microsoft أيضاً.');
    expect(section('ku')).toContain('### پێش نوێکردنەوە\n- **فایلی کۆمپانیا بەرز دەکرێتەوە بۆ وەشانێکی نوێ.** پێش نوێکردنەوە کۆپییەکی لە تەنیشتی دەپارێزرێت. قاسە ERP 1.3 فایلێک ناکاتەوە کە 1.4 بەرزی کردبێتەوە');
    // before the list of what is new, in each language
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang).indexOf('1.3'), lang).toBeLessThan(section(lang).indexOf('0.1.8'));
  });

  it('tells of Cash or Credit on the sales invoice and at the till, one way for a sale, with the words the buttons carry', () => {
    const words = read('apps/web/src/i18n.ts');
    expect(words).toContain("payCash: ['نقداً', 'Cash', 'نەقد']");
    expect(words).toContain("payCredit: ['آجل', 'On credit', 'قەرز']");
    expect(read('apps/web/src/i18n/sales14.ts')).toContain("'A sale is either paid now or on credit as a whole, never part one and part the other.'");
    expect(read('apps/web/src/pos/PaymentPanel.tsx')).toContain("t('s14_creditNeedsCustomer')");
    expect(section('en')).toContain('a sales invoice and a sale at the till are paid one of two ways: **Cash** (paid now) or **On credit** (the whole sale goes on the customer’s account as a debt). A credit sale needs a customer, and a sale is never part cash and part credit.');
    expect(section('ar')).toContain('**نقداً** (يُدفع الآن) أو **آجل** (يُسجَّل البيع كله ديناً على حساب الزبون). البيع الآجل يحتاج زبوناً، ولا يُقسم البيع بين النقد والآجل.');
    expect(section('ku')).toContain('**نەقد** (ئێستا دەدرێت) یان **قەرز** (هەموو فرۆشتنەکە وەک قەرز لەسەر کڕیار تۆمار دەکرێت). فرۆشتن بە قەرز پێویستی بە کڕیار هەیە');
    // the card and wallet row is gone from the till: said as a change, and no longer offered in the Store listing
    expect(section('en')).toContain('**The till offers Cash and Credit only.** The card and wallet row is gone from the point of sale. Sales paid by card or wallet before 1.4 still show, print, return and count in shift reports and the end-of-day close.');
    expect(section('ar')).toContain('**نقطة البيع تعرض نقداً وآجل فقط.** أُزيل صف البطاقة والمحافظ من نقطة البيع.');
    expect(section('ku')).toContain('**خاڵی فرۆشتن تەنها نەقد و قەرز پیشان دەدات.** ڕیزی کارت و جزدان لە خاڵی فرۆشتن لابرا.');
    for (const lang of ['en-us', 'ar', 'ku-arab'] as const) {
      const lines = [store[lang].description, ...store[lang].features].join('\n');
      expect(lines, lang).not.toMatch(/FIB|ZainCash|Qi Card|زين كاش|كي كارد|زەین کاش|کی کارد/);
    }
    expect(store['en-us'].description).toContain('• At the point of sale each sale is paid in cash or goes on credit, on the customer’s account; a credit sale needs a customer.');
    expect(store['en-us'].features).toContain('Sales and purchase invoices paid by Cash or Credit, returns, and the amount in words');
  });

  it('tells of Receive payment and Pay supplier with the balance before and after, and of the balance printed on the receipt voucher', () => {
    const words = read('apps/web/src/i18n/sales14.ts');
    expect(words).toContain("s14_receive: ['قبض دفعة', 'Receive payment', 'وەرگرتنی پارە']");
    expect(words).toContain("s14_paySupplier: ['دفع للمجهز', 'Pay supplier', 'پارەدان بە دابینکەر']");
    expect(words).toContain("s14_balanceBefore: ['الرصيد قبل', 'Balance before', 'ڕەسیدی پێشوو']");
    expect(words).toContain("s14_balanceAfter: ['المتبقي بعد', 'Remaining after', 'ڕەسیدی ماوە']");
    // where the form opens from: the customer or supplier, a credit invoice, the vouchers list
    for (const page of ['Parties', 'Invoices', 'Entries']) expect(read(`apps/web/src/pages/${page}.tsx`), page).toContain('<QuickVoucherButton ');
    const print = read('apps/web/src/i18n/print14.ts');
    expect(print).toContain("pd_h_previousBalance: ['الرصيد السابق', 'Previous balance', 'ڕەسیدی پێشوو']");
    expect(print).toContain("pd_h_remainingBalance: ['الرصيد المتبقي', 'Remaining balance', 'ڕەسیدی ماوە']");
    expect(section('en')).toContain('**Receive payment and Pay supplier:** a short form takes money from a customer or pays a supplier, and shows the balance before and what remains after. Open it from the customer or supplier, from a credit invoice, or from the vouchers list.');
    expect(section('ar')).toContain('**قبض دفعة ودفع للمجهز:** نموذج قصير تقبض به من الزبون أو تدفع به للمجهز، ويعرض الرصيد قبل الدفعة والمتبقي بعدها.');
    expect(section('ku')).toContain('**وەرگرتنی پارە و پارەدان بە دابینکەر:** فۆرمێکی کورت کە پارە لە کڕیار وەردەگریت یان بە دابینکەر دەدەیت، و ڕەسیدی پێشوو و ڕەسیدی ماوە پیشان دەدات.');
    expect(section('en')).toContain('it prints the customer’s **Previous balance**, the amount received and the **Remaining balance**.');
    expect(section('ar')).toContain('يُطبع عليه **الرصيد السابق** للزبون والمبلغ المقبوض و**الرصيد المتبقي**.');
    expect(section('ku')).toContain('**ڕەسیدی پێشوو**ی کڕیار، بڕی پارەی وەرگیراو و **ڕەسیدی ماوە**ی لەسەر چاپ دەکرێت.');
  });

  it('tells of the customers and suppliers lists that say who owes what, in the words the lists carry', () => {
    const words = read('apps/web/src/i18n/shell14.ts');
    expect(words).toContain("s14_owesUs: ['عليه لنا', 'Owes us', 'قەرزارمانە']");
    expect(words).toContain("s14_weOwe: ['له علينا', 'We owe them', 'قەرزاری ئەوین']");
    expect(words).toContain("s14_settled: ['لا رصيد', 'Nothing owed', 'بێ قەرز']");
    expect(words).toContain("s14_oweCustomer: ['لنا على الزبائن', 'Customers owe us', 'کڕیاران قەرزارمانن']");
    expect(words).toContain("s14_oweSupplier: ['للمجهزين علينا', 'We owe suppliers', 'قەرزاری دابینکەرانین']");
    expect(words).toContain("s14_onlyOwingCustomers: ['المدينون فقط', 'Only those who owe', 'تەنها قەرزارەکان']");
    expect(words).toContain("s14_sortDebt: ['الأكبر ديناً أولاً', 'Biggest debt first', 'زۆرترین قەرز لە پێشەوە']");
    expect(section('en')).toContain('the Customers and Suppliers lists say **Owes us**, **We owe them** or **Nothing owed** beside each name, with the totals above the list (**Customers owe us**, **We owe suppliers**). Show **Only those who owe**, and sort by **Biggest debt first**.');
    expect(section('ar')).toContain('**عليه لنا** أو **له علينا** أو **لا رصيد**، والمجاميع أعلى القائمة (**لنا على الزبائن**، **للمجهزين علينا**). فعّل خيار **المدينون فقط**، ورتّب بحسب **الأكبر ديناً أولاً**.');
    expect(section('ku')).toContain('**قەرزارمانە**، **قەرزاری ئەوین** یان **بێ قەرز**، و کۆکان لە سەرەوەی لیستەکەن (**کڕیاران قەرزارمانن**، **قەرزاری دابینکەرانین**). **تەنها قەرزارەکان** پیشان بدە، و بە **زۆرترین قەرز لە پێشەوە** ڕیزیان بکە.');
  });

  it('names the print designs as the gallery does, and the company logo as part of the paid plans, a saved one still printing', () => {
    const words = read('apps/web/src/i18n/print14.ts');
    expect(words).toContain("pd_g_classic: ['الافتراضي', 'Standard', 'بنەڕەتی']");
    expect(words).toContain("pd_g_modernLines: ['حديث بخطوط', 'Modern with lines', 'مۆدێرن بە هێڵ']");
    expect(words).toContain("pd_g_ledger: ['دفتري كلاسيكي', 'Classic ledger', 'دەفتەری کلاسیکی']");
    expect(words).toContain("pd_g_halfPage: ['نصف صفحة (A5)', 'Half page (A5)', 'نیو پەڕە (A5)']");
    expect(words).toContain("pd_g_receipt80: ['إيصال حراري 80 مم', '80 mm thermal receipt', 'وەسڵی گەرمی 80 ملم']");
    expect(section('en')).toContain('**Print design** opens with a gallery of ready-made designs beside a live preview: **Standard**, **Modern with lines**, **Classic ledger** (black and white, a fully ruled table, saves ink), **Modern**, **Half page (A5)** and **80 mm thermal receipt**.');
    expect(section('ar')).toContain('**الافتراضي**، **حديث بخطوط**، **دفتري كلاسيكي** (أبيض وأسود، جدول مسطّر كاملاً، يوفّر الحبر)، **حديث**، **نصف صفحة (A5)** و**إيصال حراري 80 مم**.');
    expect(section('ku')).toContain('**بنەڕەتی**، **مۆدێرن بە هێڵ**، **دەفتەری کلاسیکی** (ڕەش و سپی، خشتەی تەواو هێڵکراو، مەرەکەب کەم بەکاردەهێنێت)، **مۆدێرن**، **نیو پەڕە (A5)** و **وەسڵی گەرمی 80 ملم**.');
    // the logo: Starter has it too, so it is for the paid plans, never "(Pro)"; a logo saved before stays
    const plans = read('packages/core/src/plans.ts');
    expect(/STARTER_FEATURES: readonly Feature\[\] = \[([^\]]*)\]/.exec(plans)?.[1]).toContain("'companyLogo'");
    expect(plans).toContain("free: { id: 'free', limits: { companies: 1, users: 1, warehouses: 1 }, features: [] }");
    expect(words).toContain("'Your logo, saved earlier, keeps printing. Changing it needs a paid plan.'");
    expect(section('en')).toContain('**Company logo on printed papers (paid plans):** adding or changing the logo is part of Starter, Pro and Business. A logo saved before 1.4 keeps printing on every plan.');
    expect(section('ar')).toContain('**شعار الشركة على المطبوعات (الخطط المدفوعة):** إضافة الشعار أو تغييره من مزايا Starter وPro وBusiness. والشعار المحفوظ قبل 1.4 يبقى يُطبع في كل الخطط.');
    expect(section('ku')).toContain('**لۆگۆی کۆمپانیا لەسەر چاپکراوەکان (پلانەکانی بە پارە):** زیادکردن یان گۆڕینی لۆگۆ بەشێکە لە Starter، Pro و Business. ئەو لۆگۆیەی پێش 1.4 پاشەکەوت کراوە لە هەموو پلانەکاندا هەر چاپ دەکرێت.');
    expect(store['en-us'].description).toContain('and your logo (paid plans). Choose a design for each document from a gallery with a live preview (standard, modern with lines, classic ledger, modern, half page A5, an 80 mm thermal receipt or a shop receipt with a table), or arrange the paper yourself');
    expect(store.ar.description).toContain('وشعارك (الخطط المدفوعة). اختر تصميماً لكل مستند من معرض بمعاينة مباشرة');
    expect(store['ku-arab'].description).toContain('و لۆگۆکەت (پلانەکانی بە پارە). بۆ هەر بەڵگەیەک دیزاینێک لە پێشانگایەک بە پێشبینینی ڕاستەوخۆ هەڵبژێرە');
    // 2.1: the shop receipt, and the paper arranged by hand
    expect(words).toContain("pd_g_shopReceipt: ['إيصال محل بجدول', 'Shop receipt with a table', 'وەسڵی دوکان بە خشتە']");
    expect(store.ar.description).toContain('إيصال محل بجدول)، أو رتّب الورقة بنفسك');
    expect(store['ku-arab'].description).toContain('وەسڵی دوکان بە خشتە)، یان خۆت پەڕەکە ڕیز بکە');
    const notes21 = read('apps/desktop/release-notes/2.1.0.md');
    for (const name of ['Edit on the paper', 'تعديل على الورقة', 'دەستکاری لەسەر پەڕە']) {
      expect(notes21).toContain(`**${name}**`);
      expect(read('apps/web/src/i18n/print-editor.ts')).toContain(`'${name}'`);
    }
    for (const L of Object.values(store)) expect(L.releaseNotes.length).toBeLessThanOrEqual(1500);
    for (const lang of ['en-us', 'ar', 'ku-arab'] as const) {
      expect(store[lang].features.filter((f) => /logo|شعار|لۆگۆ/.test(f)).every((f) => /\((paid plans|الخطط المدفوعة|پلانەکانی بە پارە)\)$/.test(f)), lang).toBe(true);
    }
    expect(read('README.md')).toContain('| Your company logo on printed papers | | ✓ | ✓ | ✓ |');
  });

  it('tells of the item form, the Market / Supermarket business type and the scale labels read at the till', () => {
    const words = read('apps/web/src/i18n/items14.ts');
    expect(words).toContain("it_name: ['اسم المادة', 'Item name', 'ناوی کاڵا']");
    expect(words).toContain("it_purchasePrice: ['سعر الشراء', 'Purchase price', 'نرخی کڕین']");
    expect(words).toContain("un_showAll: ['عرض كل الوحدات', 'Show all units', 'هەموو یەکەکان پیشان بدە']");
    expect(words).toContain("bt_market: ['ماركت / سوبرماركت', 'Market / Supermarket', 'مارکێت / سوپەرمارکێت']");
    expect(words).toContain('give the item a 7-digit barcode starting with 2');
    expect(section('en')).toContain('one **Item name** for all three languages (an item can still have a different name in each), a picture when you add the item, the **Purchase price** beside the sale price with the profit');
    expect(section('en')).toContain('with **Show all units** for the rest.');
    expect(section('ar')).toContain('**اسم المادة** واحد للغات الثلاث (ويمكن أن يبقى للمادة اسم مختلف في كل لغة)، وصورة عند إضافة المادة، و**سعر الشراء** بجانب سعر البيع مع الربح');
    expect(section('ku')).toContain('یەک **ناوی کاڵا** بۆ هەر سێ زمانەکە (کاڵا هێشتا دەتوانێت لە هەر زمانێکدا ناوێکی جیاوازی هەبێت)، وێنە لە کاتی زیادکردنی کاڵادا، **نرخی کڕین** لە تەنیشت نرخی فرۆشتن لەگەڵ قازانج');
    expect(section('en')).toContain('**Market / Supermarket:** a new business type, with expiry dates switched on and the grocery starter list. For items sold by weight, give the item a 7-digit barcode starting with 2: the till then reads the weight from the label the scale prints.');
    expect(section('ar')).toContain('**ماركت / سوبرماركت:** نوع نشاط جديد');
    expect(section('ar')).toContain('اجعل باركود المادة 7 أرقام تبدأ بـ 2، فتقرأ نقطة البيع الوزن من الملصق الذي يطبعه الميزان.');
    expect(section('ku')).toContain('**مارکێت / سوپەرمارکێت:** جۆرێکی نوێی کار');
    expect(section('ku')).toContain('بارکۆدی کاڵاکە بکە بە 7 ژمارە کە بە 2 دەست پێدەکات، ئینجا خاڵی فرۆشتن کێشەکە لەو لێبڵە دەخوێنێتەوە کە تەرازووەکە چاپی دەکات.');
  });

  it('says vouchers wait for approval only when the company switches it on, and who approves them', () => {
    // off unless switched on: the setting is on only when it was written as '1'
    expect(read('packages/server/src/journal.ts')).toContain("return readSetting(db, NEED_APPROVAL) === '1';");
    expect(read('apps/web/src/pages/Users.tsx')).toContain('<VoucherApprovalSetting />');
    expect(read('apps/web/src/i18n/sales14.ts')).toContain("s14_needTitle: ['السندات تحتاج موافقة', 'Vouchers need approval', 'سەنەدەکان پێویستیان بە پەسەندکردنە']");
    expect(read('apps/web/src/i18n.ts')).toContain("role_approver: ['المصادق', 'Approver', 'پەسەندکەر']");
    expect(section('en')).toContain('**Vouchers need approval** (Settings → **Users**; off unless you switch it on): vouchers made by users who may not approve wait, outside every balance, until a user with the **Approver** role or an admin approves them, or rejects them with a reason.');
    expect(section('ar')).toContain('**السندات تحتاج موافقة** (الإعدادات ← **المستخدمون**؛ متوقفة إلى أن تفعّلها): سندات من ليست له صلاحية المصادقة تنتظر، خارج كل الأرصدة، حتى يوافق عليها مستخدم له دور **المصادق** أو مدير، أو يرفضها مع السبب.');
    expect(section('ku')).toContain('**سەنەدەکان پێویستیان بە پەسەندکردنە** (ڕێکخستنەکان ← **بەکارهێنەران**؛ ناچالاکە تا خۆت چالاکی نەکەیت)');
    expect(section('ku')).toContain('تا بەکارهێنەرێک بە ڕۆڵی **پەسەندکەر** یان بەڕێوەبەرێک پەسەندی بکات، یان بە هۆکارەوە ڕەتی بکاتەوە.');
  });

  it('says who sees cost in one rule (whoever keeps or reads the books; a sales-only user none of it), that each person sees only the buttons they may use, and that the dollar rate is at the top', () => {
    // the rule as the server has it: seesCost follows seesBooks (auth.ts), and the suppliers' ageing is refused without the books (brief.ts)
    expect(read('packages/server/src/auth.ts')).toContain("export const seesCost = (actor: Pick<Actor, 'permissions' | 'roles'>): boolean => seesBooks(actor);");
    expect(read('packages/server/src/brief.ts')).toContain("if (q.type === 'supplier' && !seesBooks(actorOf(req))) throw new AppError(403, 'forbidden');");
    expect(read('apps/web/src/nav.ts')).toContain("ownWith: 'sales', ownKey: 's14_myVouchers'");
    expect(read('apps/web/src/i18n/sales14.ts')).toContain("s14_myVouchers: ['سنداتي', 'My vouchers', 'سەنەدەکانم']");
    expect(read('apps/web/src/may.ts')).toContain('is offered only when its action is one the server would accept from this person');
    expect(read('apps/web/src/industry/HeaderRate.tsx')).toContain("today's dollar rate at the top of the window, beside the person's name");
    expect(section('en')).toContain('**Who sees cost and the books, one rule:** whoever keeps or reads the books also sees cost. Admins, Purchasing, Storekeepers, the accounting roles (Preparer, Checker, Approver) and Viewers see purchase prices, average cost, stock value, profit and the books.');
    expect(section('en')).toContain('A user with none of these roles (the Sales role alone, a cashier) sees no cost, profit, stock value or books: no journal, no company books, no expenses, nothing of what the safes and banks hold, and no ageing of what suppliers are owed;');
    // the notes of 1.4.0 no longer say that an accountant or a viewer sees no cost
    expect(notes).not.toMatch(/without the stock, purchases or admin permission|ليست له صلاحية المخزن أو المشتريات أو المدير|دەسەڵاتی کۆگا، کڕین یان بەڕێوەبەری نییە/);
    expect(section('en')).toContain('their vouchers page is **My vouchers**, with only the vouchers they prepared.');
    expect(section('ar')).toContain('**من يرى الكلفة والدفاتر، قاعدة واحدة:** من يمسك الدفاتر أو يطّلع عليها يرى الكلفة أيضاً. مدير النظام والمشتريات وأمين المخزن والأدوار المحاسبية (المنظم والمدقق والمصادق) ودور «اطلاع فقط» يرون سعر الشراء ومتوسط الكلفة وقيمة المخزون والربح والدفاتر.');
    expect(section('ar')).toContain('ومن ليس له أي من هذه الأدوار (دور المبيعات وحده، أي الكاشير) لا يرى الكلفة ولا الربح ولا قيمة المخزون ولا الدفاتر: لا القيود ولا دفاتر الشركة ولا المصاريف ولا ما في القاصات والمصارف ولا أعمار ديون المجهزين؛');
    expect(section('ar')).toContain('وصفحة السندات عنده **سنداتي**');
    expect(section('ku')).toContain('**کێ تێچوو و دەفتەرەکان دەبینێت، یەک ڕێسا:** ئەوەی دەفتەرەکان ڕادەگرێت یان دەیانخوێنێتەوە تێچوویش دەبینێت. بەڕێوەبەری سیستەم، کڕین، کۆگادار، ڕۆڵەکانی ژمێریاری (ئامادەکار، وردبین، پەسەندکەر) و «تەنها بینین» نرخی کڕین، تێکڕای تێچوو، بەهای کۆگا، قازانج و دەفتەرەکان دەبینن.');
    expect(section('ku')).toContain('ئەوەی هیچ کام لەم ڕۆڵانەی نییە (تەنها ڕۆڵی فرۆشتن، واتە کاشێر) نە تێچوو دەبینێت، نە قازانج، نە بەهای کۆگا و نە دەفتەرەکان: نە قەیدەکان، نە دەفتەرەکانی کۆمپانیا، نە خەرجییەکان، نە ئەوەی لە قاسە و بانکەکاندایە و نە تەمەنی قەرزی دابینکەران؛');
    expect(section('ku')).toContain('لای ئەو پەڕەی سەنەدەکان ناوی **سەنەدەکانم**ە، و تەنها ئەو سەنەدانەی تێدایە کە خۆی ئامادەی کردوون.');
    // (the earlier wording stacked the same word twice)
    expect(section('ku')).not.toContain('پەڕەی سەنەدەکانی **سەنەدەکانم**ە');
    // the role names are the app's own, in the three languages
    const roles = read('apps/web/src/i18n.ts');
    for (const line of ["role_admin: ['مدير النظام', 'Admin', 'بەڕێوەبەری سیستەم']", "role_preparer: ['المنظم', 'Preparer', 'ئامادەکار']", "role_checker: ['المدقق', 'Checker', 'وردبین']",
      "role_approver: ['المصادق', 'Approver', 'پەسەندکەر']", "role_storekeeper: ['أمين المخزن', 'Storekeeper', 'کۆگادار']", "role_viewer: ['اطلاع فقط', 'Viewer', 'تەنها بینین']"]) expect(roles).toContain(line);
    expect(section('en')).toContain('**Only the buttons you may use:** a menu row, tile or button shows only when the person signed in may do what it does.');
    expect(section('en')).toContain('**The dollar rate at the top of the window,** beside your name.');
    expect(section('ar')).toContain('**سعر الدولار أعلى النافذة،** بجانب اسمك.');
    expect(section('ku')).toContain('**نرخی دۆلار لە سەرەوەی پەنجەرەکە،** لە تەنیشت ناوەکەت.');
  });

  it('tells of the Windows app: the question at closing, the printers page and where the data is, in the words the app shows', () => {
    const desktop = read('apps/desktop/src/texts.ts');
    expect(desktop).toContain("closeAsk: ['هل تحفظ نسخة احتياطية قبل الإغلاق؟', 'Back up before closing?', 'پێش داخستن باکئەپ بکرێت؟']");
    expect(desktop).toContain("closeAskBackup: ['احفظ نسخة وأغلق', 'Back up and close', 'باکئەپ بکە و دایبخە']");
    expect(desktop).toContain("closeAskClose: ['أغلق دون نسخة', 'Close without backup', 'بەبێ باکئەپ دایبخە']");
    expect(desktop).toContain("closeAskNever: ['لا تسألني مرة أخرى', 'Don’t ask again', 'جارێکی تر مەپرسە']");
    const words = read('apps/web/src/i18n/shell14.ts');
    expect(words).toContain("s14_prnDefault: ['الافتراضية في ويندوز', 'Windows default', 'بنەڕەتیی ویندۆز']");
    expect(words).toContain("s14_dataOfficeNoName: ['البيانات على حاسوب المكتب', 'Data is on the office PC', 'داتا لەسەر کۆمپیوتەری نووسینگەیە']");
    expect(section('en')).toContain('closing asks **Back up before closing?** with **Back up and close**, **Close without backup** or Cancel, and **Don’t ask again**. Switch it in Settings → **Backups**.');
    expect(section('ar')).toContain('**هل تحفظ نسخة احتياطية قبل الإغلاق؟** مع **احفظ نسخة وأغلق** أو **أغلق دون نسخة** أو إلغاء، ومع **لا تسألني مرة أخرى**. تغيّره من الإعدادات ← **النسخ الاحتياطية**.');
    expect(section('ku')).toContain('**پێش داخستن باکئەپ بکرێت؟** لەگەڵ **باکئەپ بکە و دایبخە**، **بەبێ باکئەپ دایبخە** یان پاشگەزبوونەوە، و لەگەڵ **جارێکی تر مەپرسە**. لە ڕێکخستنەکان ← **باکئەپەکان** دەیگۆڕیت.');
    expect(section('en')).toContain('Settings → **Printers** lists the printers on this computer, marks the **Windows default** and which are ready or offline, and suggests a printer for each kind of paper. They are suggestions: check them and print a test page.');
    expect(section('ar')).toContain('الإعدادات ← **الطابعات** تعرض طابعات هذا الحاسوب، وتعلّم **الافتراضية في ويندوز**');
    expect(section('ku')).toContain('ڕێکخستنەکان ← **چاپکەرەکان** چاپکەرەکانی ئەم کۆمپیوتەرە پیشان دەدات، **بنەڕەتیی ویندۆز**');
    expect(section('en')).toContain('a PC connected to the office PC now says **Data is on the office PC** with its name');
    expect(section('ar')).toContain('الحاسوب المتصل بحاسوب المكتب يقول الآن **البيانات على حاسوب المكتب** مع اسمه');
    expect(section('ku')).toContain('ئێستا دەڵێت **داتا لەسەر کۆمپیوتەری نووسینگەیە** لەگەڵ ناوەکەی');
  });

  it('writes the Kurdish texts with the app\'s accounting words, and says the wording was revised', () => {
    const ku = section('ku');
    for (const word of ['ڕەسید', 'قەرز', 'نەقد', 'قاسە', 'سەنەد', 'پسوولە', 'وەسڵ', 'باکئەپ', 'کۆگا']) expect(ku, word).toContain(word);
    for (const word of ['قەید', 'ڕەسید', 'تەرحیل', 'جەرد', 'نەقد', 'قەرز', 'قاسە', 'وەسڵ']) {
      for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang), `${lang} ${word}`).toContain(word);
    }
  });

  it('lists four plans in the Store description, each paid one with its price for a year, and one feature line for them', () => {
    const d = { en: store['en-us'].description, ar: store.ar.description, ku: store['ku-arab'].description };
    expect(d.en).toContain('• Starter (165,000 IQD a year): 2 users and 1 company, warehouses without a limit, and every Pro feature except Qasa Relay and the cloud backup.');
    expect(d.en).toContain('• Pro (350,000 IQD a year): 5 users and 3 companies, with Qasa Relay');
    expect(d.en).toContain('• Business (1,000,000 IQD a year): users and companies without a limit');
    expect(d.ar).toContain('• Starter (165,000 دينار عراقي في السنة): مستخدمان وشركة واحدة، ومخازن بلا حد، وكل ميزات Pro عدا Qasa Relay والنسخ إلى السحابة.');
    expect(d.ar).toContain('• Pro (350,000 دينار عراقي في السنة): حتى 5 مستخدمين و3 شركات، مع Qasa Relay');
    expect(d.ar).toContain('• Business (1,000,000 دينار عراقي في السنة): مستخدمون وشركات بلا حد');
    expect(d.ku).toContain('• Starter (165,000 دیناری عێراقی بۆ ساڵێک): 2 بەکارهێنەر و یەک کۆمپانیا، کۆگای بێ سنوور، و هەموو تایبەتمەندییەکانی Pro جگە لە Qasa Relay و باکئەپ بۆ هەور.');
    expect(d.ku).toContain('• Pro (350,000 دیناری عێراقی بۆ ساڵێک): تا 5 بەکارهێنەر و 3 کۆمپانیا، لەگەڵ Qasa Relay');
    expect(d.ku).toContain('• Business (1,000,000 دیناری عێراقی بۆ ساڵێک): بەکارهێنەر و کۆمپانیای بێ سنوور');
    // the plans in their order (Free, Starter, Pro, Business) before the free first month
    for (const text of Object.values(d)) {
      const at = ['\n• Starter (165,000', '\n• Pro (350,000', '\n• Business (1,000,000'].map((w) => text.indexOf(w));
      expect(at[0]).toBeGreaterThan(0);
      expect(at[1]).toBeGreaterThan(at[0]!);
      expect(at[2]).toBeGreaterThan(at[1]!);
      // Partner Center takes 10,000 characters for a description
      expect(text.length).toBeLessThanOrEqual(10_000);
    }
    expect(d.en).toContain('only that many can sign in (admins first, then the earliest made); no user is deleted');
    expect(d.en).toContain('buy a Starter, Pro or Business license at my.qasaerp.com (sold outside the Store)');
    expect(d.ar).toContain('تشتري ترخيص Starter أو Pro أو Business من my.qasaerp.com (يُباع خارج المتجر)');
    expect(d.ku).toContain('مۆڵەتی Starter، Pro یان Business لە my.qasaerp.com دەکڕیت (لە دەرەوەی Store دەفرۆشرێت)');
    expect(store['en-us'].features).toContain('Four plans: Free, Starter (2 users, 1 company, every Pro feature except Qasa Relay and the cloud backup), Pro and Business; licences are sold at my.qasaerp.com');
    expect(store.ar.features.some((f) => f.startsWith('أربع خطط: المجانية، وStarter (مستخدمان وشركة واحدة وكل ميزات Pro عدا Qasa Relay والنسخ إلى السحابة)، وPro وBusiness'))).toBe(true);
    expect(store['ku-arab'].features.some((f) => f.startsWith('چوار پلان: بەخۆڕایی، Starter (2 بەکارهێنەر، یەک کۆمپانیا و هەموو تایبەتمەندییەکانی Pro جگە لە Qasa Relay و باکئەپ بۆ هەور)، Pro و Business'))).toBe(true);
  });

  it('marks as (Pro) only what Starter leaves out (Qasa Relay, the cloud backup); what Starter has too is for the paid plans', () => {
    // why: Starter has these too, so "(Pro)" beside them would tell a Starter buyer they are missing
    const starter = /STARTER_FEATURES: readonly Feature\[\] = \[([^\]]*)\]/.exec(read('packages/core/src/plans.ts'))?.[1] ?? '';
    for (const feature of ['officeNetwork', 'installments', 'finalAccountsExport', 'autoBackup', 'pharmacy', 'loyalty', 'noBranding']) expect(starter, feature).toContain(`'${feature}'`);
    for (const lang of ['en-us', 'ar', 'ku-arab'] as const) {
      const lines = [...store[lang].description.split('\n'), ...store[lang].features];
      const pro = lines.filter((line) => line.includes('(Pro)'));
      expect(pro.length, lang).toBe(4);
      for (const line of pro) expect(line, lang).toMatch(/Qasa Relay|Google Drive/);
      for (const feature of store[lang].features) expect(feature.length, lang).toBeLessThanOrEqual(200);
      expect(store[lang].description.length, lang).toBeLessThanOrEqual(10000);
    }
    expect(store['en-us'].description).toContain("a printed contract with the guarantor's pledge (paid plans).");
    expect(store['en-us'].description).toContain('• Pharmacy (paid plans):');
    expect(store['en-us'].description).toContain('the office network for several PCs, daily encrypted backups and year-end closing (paid plans);');
    expect(store['en-us'].features.some((f) => f.endsWith('and loyalty points (paid plans)'))).toBe(true);
    expect(store.ar.description).toContain('وإقفال السنة (الخطط المدفوعة)،');
    expect(store.ar.description).toContain('• الصيدلية (الخطط المدفوعة):');
    expect(store['ku-arab'].description).toContain('داخستنی ساڵ (پلانەکانی بە پارە)،');
    expect(store['ku-arab'].description).toContain('• دەرمانخانە (پلانەکانی بە پارە):');
    expect(read('apps/desktop/store-listing.json')).toContain('the optional office network (paid plans) listens on the local network');
  });

  it('names Starter with Pro and Business where the README and NOTICE say who may remove the credit on invoices', () => {
    // why: Starter has noBranding too, so the licence texts name all three paid plans
    const readme = read('README.md');
    const notice = read('NOTICE');
    expect(readme).toContain('unless you have a Starter, Pro or Business license from');
    expect(readme).toContain('the Starter, Pro and Business features are a');
    expect(notice).toContain('only under a valid Qasa ERP Starter,\n   Pro or Business license obtained from https://qasaerp.com.');
    expect(notice).toContain('A commercial Starter, Pro or Business license that removes the');
    expect(readme + notice).not.toMatch(/(?<!Starter,\s+)Pro (or|and) Business (license|features)/);
  });

  it('never says Starter comes with Qasa Relay or the cloud backup', () => {
    const all = [notes, ...Object.values(store).flatMap((l) => [l.releaseNotes, l.description, ...l.features])].join('\n');
    expect(all).not.toMatch(/Starter[^.\n]*\b(with|includes|including) (Qasa Relay|the cloud backup)/i);
    expect(all).not.toMatch(/Starter[^.\n]*(مع|يشمل|تشمل) (Qasa Relay|النسخ إلى السحابة)/);
    expect(all).not.toMatch(/Starter[^.\n]*لەگەڵ (Qasa Relay|باکئەپ بۆ هەور)/);
  });

  it('keeps the README plan table in step: a Starter column between Free and Pro', () => {
    const readme = read('README.md');
    expect(readme).toContain('| | Free | Starter | Pro | Business |');
    expect(readme).toContain('| A year, in Iraqi dinars | free | 165,000 | 350,000 | 1,000,000 |');
    expect(readme).toContain('| Users, with sign-in | 1 | 2, with roles and separate duties | up to 5, with roles and separate duties | unlimited |');
    expect(readme).toContain('| Qasa Relay (the office network from anywhere over the internet) | | | ✓ | ✓ |');
    expect(readme).toContain('| Encrypted cloud backup to Google Drive | | | ✓ | ✓ |');
    expect(readme).toContain('| Companies | 1 | 1 | 3 | unlimited |');
    // every row of the table has the five columns
    const rows = readme.slice(readme.indexOf('| | Free | Starter | Pro | Business |'), readme.indexOf('\n\nSome features are still being built')).split('\n');
    expect(rows.length).toBeGreaterThan(15);
    for (const row of rows) expect(row.split('|').length, row).toBe(7);
  });

  it('never says the automatic daily backups came to Free: they stay with Pro and Business', () => {
    const all = [notes, ...Object.values(store).flatMap((l) => [l.releaseNotes, ...l.features])].join('\n');
    expect(all).not.toMatch(/automatic (daily )?backups? on every plan|daily backups? on (every plan|Free)/i);
    expect(all).not.toMatch(/النسخ (الاحتياطي )?(اليومي|التلقائي) في كل الخطط|باکئەپی (ڕۆژانە|خۆکار)[^.\n]*هەموو پلانەکان/);
  });

  it('writes the English notes with one apostrophe, names the Arabic filter as the button it is, and the lists say "Nothing owed" as the notes promise', () => {
    // the typographic apostrophe of the app's own texts and buttons ("Don’t ask again"), never a straight one beside it
    expect(section('en')).not.toMatch(/\w'[\w\s]/);
    expect(section('en')).toContain('**Don’t ask again**');
    // «اعرض المدينون فقط» read as a sentence is wrong grammar: the words are a label, and are named as one
    expect(section('ar')).toContain('فعّل خيار **المدينون فقط**، ورتّب بحسب **الأكبر ديناً أولاً**.');
    expect(section('ar')).not.toContain('اعرض **المدينون فقط**');
    // "We owe them", not "him", in the notes and in the app
    expect(notes).not.toMatch(/We owe him/);
    expect(read('apps/web/src/i18n/shell14.ts')).not.toMatch(/\b(him|his)\b/);
    // the lists write the words beside a name that owes nothing (a dash said nothing)
    expect(read('apps/web/src/pages/Parties.tsx')).toContain("<OweAmount party={p} empty={t('s14_settled')} />");
  });

  it('writes Kurdish with no tatweel', () => {
    expect(section('ku')).not.toContain('ـ');
  });

  it('still tells the holders of 0.1.8 licences to connect once in the first month, in each language', () => {
    expect(section('en')).toMatch(/0\.1\.8[\s\S]*connect this PC to the internet at least once during your first month/);
    expect(section('ar')).toMatch(/0\.1\.8[\s\S]*فاربط هذا الحاسوب بالإنترنت مرة واحدة على الأقل خلال شهرك الأول/);
    // «فصِل» read without its kasra means 'disconnect': never use it for this step
    expect(notes + listing.listings.ar.releaseNotes).not.toMatch(/فصِل|فصل هذا الحاسوب/);
    expect(section('ku')).toMatch(/0\.1\.8[\s\S]*لە مانگی یەکەمت[\s\S]*یەک جار ئەم کۆمپیوتەرە بە ئینتەرنێتەوە ببەستە/);
    // 'it keeps working meanwhile', never 'it works until then'
  });

  it('the Store text says a paid licence (Starter, Pro or Business) is activated online, next to "works without internet" and the Free plan\'s registration', () => {
    const l = listing.listings as unknown as Record<string, { description: string; features: string[] }>;
    expect(l['en-us']!.description).toMatch(/works without internet\. For the Free plan the PC is registered online once, after the first month; a Starter, Pro or Business licence is activated online once and checked online now and then\./);
    expect(l.ar!.description).toMatch(/يعمل دون إنترنت\. الخطة المجانية يُسجَّل لها الحاسوب عبر الإنترنت مرة واحدة بعد الشهر الأول؛ أما ترخيص Starter أو Pro أو Business فيُفعَّل عبر الإنترنت/);
    expect(l['ku-arab']!.description).toMatch(/بەبێ ئینتەرنێت کار دەکات\. بۆ پلانی بەخۆڕایی کۆمپیوتەرەکە یەک جار بە ئینتەرنێت تۆمار دەکرێت، دوای مانگی یەکەم؛ مۆڵەتی Starter، Pro یان Business یەک جار بە ئینتەرنێت چالاک دەکرێت/);
    for (const lang of ['en-us', 'ar', 'ku-arab']) {
      const offline = l[lang]!.features.at(-1)!;
      expect(offline.length).toBeLessThanOrEqual(200);
      expect(offline).toMatch(/activated online once|عبر الإنترنت.*والترخيص المدفوع يُفعَّل مرة|بە ئینتەرنێت، و مۆڵەتی بە پارە یەک جار چالاک/);
    }
  });

  it('never offers the phone app or the online edition (not in 1.0)', () => {
    // the notes of 1.4.0 only: the Store "What's new" is now 1.4.2's, which ships the phone app for Android
    const all = notes;
    expect(all).not.toMatch(/phone app|mobile app|online edition|Google Play|App Store|iPhone|Android/i);
    expect(all).not.toMatch(/تطبيق (الموبايل|الهاتف)|النسخة (السحابية|على الإنترنت)|ئەپی مۆبایل|وەشانی ئۆنلاین/);
  });
});
describe('the release notes of 1.4.1 (kept as shipped)', () => {
  const notes = read('apps/desktop/release-notes/1.4.1.md');
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';

  it('has short notes of 1.4.1 in Arabic, English and Kurdish', () => {
    expect(notes).toMatch(/^\*\*Qasa ERP 1\.4\.1 for Windows\*\*: /);
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang).trim().length, lang).toBeGreaterThan(1000);
    // the three languages tell of the same things: the same headings and the same number of points under them
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
  });

  it('upgrades no company file in 1.4.1, so it has no "Before you update" warning', () => {
    // why: 1.4.1 adds no migration; 1.4.0 and 1.4.1 open the same company file (schema 13). Migration 14 (the audit
    // log's sign-in index) came with 1.4.2, whose notes carry the "Before you update" warning
    expect(read('packages/server/src/db.ts')).toContain('{ sql: V13, mysql: { tables: true, steps: () => V13_MYSQL_STEPS } },\n  { sql: V14, ');
    expect(notes).not.toMatch(/Before you update|قبل التحديث|پێش نوێکردنەوە/);
  });

  it('says cheques are for those who keep the books, and that a cashier\'s end of day is their own registers, in the words the app uses', () => {
    const words = read('apps/web/src/i18n/banking.ts') + read('apps/web/src/i18n/day-close.ts') + read('apps/web/src/i18n/brief.ts');
    expect(words).toContain("bk_title: ['البنوك والصكوك', 'Banks & cheques', 'بانک و چەکەکان']");
    expect(words).toContain("dc_title: ['إغلاق اليوم', 'End of day', 'داخستنی ڕۆژ']");
    expect(words).toContain("br_title: ['الموجز اليومي', 'Daily Brief', 'پوختەی ڕۆژانە']");
    expect(section('en')).toContain('no longer sees cheques: not in **Banks & cheques**, not in the **Daily Brief** and not on the home page.');
    expect(section('ar')).toContain('لم يعد يرى الصكوك: لا في **البنوك والصكوك**، ولا في **الموجز اليومي**، ولا في الصفحة الرئيسية.');
    expect(section('ku')).toContain('ئیتر چەکەکان نابینێت: نە لە **بانک و چەکەکان**، نە لە **پوختەی ڕۆژانە** و نە لە پەڕەی سەرەکی.');
    expect(section('en')).toContain('in **End of day**, a user who does not keep the books sees only the registers they opened themselves');
    expect(section('ar')).toContain('في **إغلاق اليوم** يرى المستخدم الذي لا يمسك الدفاتر الصناديق التي فتحها هو فقط');
    expect(section('ku')).toContain('لە **داخستنی ڕۆژ**، بەکارهێنەرێک کە دەفتەرەکان ڕاناگرێت تەنها ئەو کاشێرانە دەبینێت کە خۆی کردوونیەتەوە');
    // the rule the notes tell is the server's (cost-view.ts, day-close.ts)
    expect(read('packages/server/src/cost-view.ts')).toContain("'/api/banking/statements', '/api/banking/cheques'];");
    // (phone app 1.1: mine=1 asks for the same own part, whoever asks)
    expect(read('packages/server/src/day-close.ts')).toContain('if (viewer && (mine || !seesBooks(viewer))) {');
  });

  it('says receipts from the five documents wait for approval like a quick voucher, with the setting\'s and the chip\'s own words', () => {
    const words = read('apps/web/src/i18n/sales14.ts') + read('apps/web/src/i18n/doc-approval.ts');
    expect(words).toContain("s14_needTitle: ['السندات تحتاج موافقة', 'Vouchers need approval', 'سەنەدەکان پێویستیان بە پەسەندکردنە']");
    expect(words).toContain("da_waiting: ['استُلم، بانتظار الموافقة', 'Collected, waiting for approval', 'وەرگیرا، چاوەڕێی پەسەندکردن']");
    expect(section('en')).toContain('when **Vouchers need approval** is on, a receipt made by a user who may not approve vouchers now also waits when it comes from an installment collected, a job’s deposit, a solar system paid in cash, a unit’s reservation deposit or a generator collection.');
    expect(section('en')).toContain('The page shows it as **Collected, waiting for approval**');
    expect(section('ar')).toContain('حين يكون خيار **السندات تحتاج موافقة** مفعّلاً');
    expect(section('ar')).toContain('تعرضه الصفحة **استُلم، بانتظار الموافقة**');
    expect(section('ku')).toContain('کاتێک **سەنەدەکان پێویستیان بە پەسەندکردنە** چالاکە');
    expect(section('ku')).toContain('پەڕەکە وەک **وەرگیرا، چاوەڕێی پەسەندکردن** پیشانی دەدات');
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang), lang).toMatch(/Approver|المصادق|پەسەندکەر/);
    expect(section('en')).toContain('Users who may approve vouchers, and companies with the setting off, work as before.');
    // the app's own rule (journal.ts)
    expect(read('packages/server/src/journal.ts')).toContain("return vouchersNeedApproval(db) && !approvesOwn(db, { id: null, name: '', mayApprove: actor.permissions.includes('entries.approve') });");
    // under "Separate duties" an approver's own receipt waits too, and the notes say so with the setting's own name
    expect(read('apps/web/src/i18n.ts')).toContain("separateDutiesTitle: ['فصل المهام', 'Separate duties', 'جیاکردنەوەی ئەرکەکان']");
    expect(section('en')).toContain('Under **Separate duties**, an approver’s own receipt waits too, for someone else to approve.');
    expect(section('ar')).toContain('ومع **فصل المهام** ينتظر سند القبض الذي ينظّمه المصادق نفسه أيضاً');
    expect(section('ku')).toContain('لەگەڵ **جیاکردنەوەی ئەرکەکان**، سەنەدی وەرگرتنی خودی پەسەندکەریش چاوەڕێ دەکات');
    expect(section('ku')).toContain('پێشەکیی کار');
    expect(section('ku')).toContain('عەرەبوونی گرتنی یەکە');
  });

  it('names the fixes: counts for one (and two in Arabic), the print design sample, and a page in a browser', () => {
    expect(section('en')).toContain('Counts read right for one in every language ("1 item at or below its minimum", not "1 items"), and Arabic uses the dual for two.');
    expect(section('ar')).toContain('«مادة واحدة عند حدها الأدنى أو تحته»');
    expect(section('ku')).toContain('«1 کاڵا گەیشتووەتە کەمترین بڕی خۆی یان لەوە کەمترە»');
    // the notes quote the app's own words for one item
    expect(read('apps/web/src/i18n/counts.ts')).toContain("ro_count__one: ['مادة واحدة عند حدها الأدنى أو تحته', '{n} item at or below its minimum', '{n} کاڵا گەیشتووەتە کەمترین بڕی خۆی یان لەوە کەمترە']");
    expect(read('apps/web/src/i18n/labels.ts')).toContain("pd_title: ['تصميم الطباعة', 'Print design', 'دیزاینی چاپ']");
    for (const [lang, name] of [['en', '**Print design**'], ['ar', '**تصميم الطباعة**'], ['ku', '**دیزاینی چاپ**']] as const) expect(section(lang), lang).toContain(name);
    expect(notes).not.toMatch(/Toyota|تويوتا|تۆیۆتا/);
  });

  it('names what the hands-on test of 1.4.0 found in printing, in the words of Settings → Printers', () => {
    const words = read('apps/web/src/i18n/printers.ts');
    expect(words).toContain("prn_title: ['الطابعات', 'Printers', 'چاپکەرەکان']");
    expect(words).toContain("prn_silent: ['الطباعة دون سؤال', 'Print without asking', 'چاپ بێ پرسیار']");
    expect(words).toContain("prn_testTitle: ['صفحة تجربة الطابعة', 'Printer test page', 'پەڕەی تاقیکردنەوەی چاپکەر']");
    expect(section('en')).toContain('no longer puts a dark or grey frame in the page margins');
    expect(section('en')).toContain('no longer start with a blank page');
    expect(section('en')).toContain('**Print without asking** is not offered for such a printer');
    expect(section('ar')).toContain('**الطباعة دون سؤال**');
    expect(section('ar')).toContain('**صفحة تجربة الطابعة**');
    expect(section('ku')).toContain('**چاپ بێ پرسیار**');
    expect(section('ku')).toContain('**پەڕەی تاقیکردنەوەی چاپکەر**');
    // the fixes the notes tell are in the app (printing.ts, main.ts, pos.css, styles.css)
    expect(read('apps/desktop/src/main.ts')).toContain("const PRINT_BACKGROUND = '#FFFFFF';");
    expect(read('apps/web/src/pos.css')).toContain('body.pos-printing > #root { display: none !important; }');
  });

  it('writes Kurdish with the app\'s words and no tatweel, and English with one apostrophe', () => {
    const ku = section('ku');
    expect(ku).not.toContain('ـ');
    expect(ku).not.toMatch(/[ىيك]/);
    for (const word of ['قیست', 'سەنەد', 'پەسەندکردن']) expect(ku, word).toContain(word);
    // the typographic apostrophe of the app's own texts ("Don’t ask again"), never a straight one beside it
    expect(section('en')).not.toMatch(/\w'[\w\s]/);
  });

  it('still tells the holders of 0.1.8 licences to connect once in the first month, in each language', () => {
    expect(section('en')).toMatch(/0\.1\.8[\s\S]*connect this PC to the internet at least once during your first month/);
    expect(section('ar')).toMatch(/0\.1\.8[\s\S]*فاربط هذا الحاسوب بالإنترنت مرة واحدة على الأقل خلال شهرك الأول/);
    expect(section('ku')).toMatch(/0\.1\.8[\s\S]*لە مانگی یەکەمت[\s\S]*یەک جار ئەم کۆمپیوتەرە بە ئینتەرنێتەوە ببەستە/);
    expect(notes).not.toMatch(/فصِل|فصل هذا الحاسوب/);
  });

  it('never says Starter comes with Qasa Relay or the cloud backup, nor offers the phone app or the online edition', () => {
    expect(notes).not.toMatch(/Starter[^.\n]*(Relay|cloud backup)/);
    expect(notes).not.toMatch(/phone app|mobile app|online edition|Google Play|App Store|iPhone|Android/i);
    expect(notes).not.toMatch(/تطبيق (الموبايل|الهاتف)|النسخة (السحابية|على الإنترنت)|ئەپی مۆبایل|وەشانی ئۆنلاین/);
  });
});

describe('the release notes of 1.4.2 (kept as shipped, with the stock-correction sentence corrected)', () => {
  const notes = read('apps/desktop/release-notes/1.4.2.md');
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';
  const listing = JSON.parse(read('apps/desktop/store-listing.json')) as {
    listings: Record<'en-us' | 'ar' | 'ku-arab', { releaseNotes: string; features: string[]; description: string }>;
  };
  const store = listing.listings;

  it('has notes of 1.4.2 in Arabic, English and Kurdish', () => {
    expect(notes).toMatch(/^\*\*Qasa ERP 1\.4\.2 for Windows\*\*: /);
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang).trim().length, lang).toBeGreaterThan(3000);
    // the three languages tell of the same things: the same headings and the same number of points under them
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
  });

  it('says what waits for an approver when stock is corrected, as the server does it (What\'s new shows these notes after 1.4.2 too)', () => {
    // with "Separate duties" on, an adjustment or opening stock is a draft for an approver; a purchase not entered is the
    // purchase invoice, posted as the Purchase invoices page posts it (stock-correction.ts)
    const correction = read('packages/server/src/stock-correction.ts');
    expect(correction).toContain("const postsAtOnce = (db: Db): boolean => readSetting(db, 'separate_duties') !== '1';");
    expect(correction).toContain('id = postInvoice(db, draft.id, actor.name).id;');
    expect(correction).toContain('id = postsAtOnce(db) ? postStockDoc(db, draft.id, actor.name, actor).id : draft.id;');
    expect(correction).toContain('id = postsAtOnce(db) ? postAdjustment(db, draft.id, actor, lang).id : draft.id;');
    const words = read('apps/web/src/i18n.ts');
    expect(words).toContain("separateDutiesTitle: ['فصل المهام', 'Separate duties', 'جیاکردنەوەی ئەرکەکان']");
    expect(words).toContain("purchaseInvoices: ['فواتير الشراء', 'Purchase invoices', 'پسوولەکانی کڕین']");
    expect(section('en')).toContain('With **Separate duties** on, an adjustment or opening stock waits for an approver; a purchase that was not entered is posted as on the **Purchase invoices** page.');
    expect(section('ar')).toContain('ومع **فصل المهام** تنتظر التسوية أو بضاعة أول المدة من يصادق عليها؛ أما الشراء الذي لم يُدخَل فيُرحَّل كما في صفحة **فواتير الشراء**.');
    expect(section('ku')).toContain('لەگەڵ **جیاکردنەوەی ئەرکەکان**، ڕاستکردنەوەی کۆگا یان کاڵای سەرەتا چاوەڕێی پەسەندکەرێک دەکات؛ کڕینێک کە نەنووسراوە وەک لە پەڕەی **پسوولەکانی کڕین** تەرحیل دەکرێت.');
    // a purchase never waits: the old sentence said everything did "where another person approves"
    expect(notes).not.toMatch(/Where another person approves|وحيث يصادق شخص آخر|لە شوێنێک کە کەسێکی تر پەسەندی دەکات/);
    // the Correct stock form's help says it the same way (1.4.3), in the words of the notes
    const help = read('apps/web/src/i18n/item-quick.ts');
    expect(help).toContain('(with Separate duties on, an adjustment or opening stock waits for an approver)');
    expect(help).toContain('(ومع «فصل المهام» تنتظر التسوية أو بضاعة أول المدة من يصادق عليها)');
    expect(help).toContain('(لەگەڵ «جیاکردنەوەی ئەرکەکان»، ڕاستکردنەوەی کۆگا یان کاڵای سەرەتا چاوەڕێی پەسەندکەرێک دەکات)');
    expect(help).not.toMatch(/where another person approves|وحيث يصادق شخص آخر|لە شوێنێک کە کەسێکی تر پەسەندی دەکات/);
  });

  it('says first that 1.4.1 cannot open a company file 1.4.2 has upgraded: every PC is updated, and an older Store copy waits for 1.4.2', () => {
    // why: 1.4.2 adds migration 14 (the audit log's index for the sign-in check), and an app refuses a newer file
    // (the next release adds 15 after it: the receipt photos, entry_images; its own notes say so)
    const db = read('packages/server/src/db.ts');
    expect(db).toContain('{ sql: V14, mysql: { tables: true, steps: () => V14_MYSQL_STEPS } }');
    expect(db).toContain("if (version > app) throw new AppError(409, 'database_newer', { version, app });");
    expect(section('en')).toContain('### Before you update\n- **The company file is upgraded to a new version.** A copy of it is kept beside it before the update. Qasa ERP 1.4.1 and earlier cannot open a file that 1.4.2 has upgraded, so update every PC that opens the same company. A Microsoft Store copy that is still on an older version cannot open it until the Store has 1.4.2.');
    expect(section('ar')).toContain('### قبل التحديث\n- **يُرقّى ملف الشركة إلى إصدار جديد.** تُحفظ نسخة منه بجانبه قبل التحديث. لا يفتح قاصة ERP 1.4.1 وما قبله ملفاً رقّاه الإصدار 1.4.2، فحدّث كل حاسوب يفتح الشركة نفسها. ونسخة متجر Microsoft التي ما زالت على إصدار أقدم لا تفتحه حتى يصل الإصدار 1.4.2 إلى المتجر.');
    expect(section('ku')).toContain('### پێش نوێکردنەوە\n- **فایلی کۆمپانیا بەرز دەکرێتەوە بۆ وەشانێکی نوێ.** پێش نوێکردنەوە کۆپییەکی لە تەنیشتی دەپارێزرێت. قاسە ERP 1.4.1 و وەشانەکانی پێشتر فایلێک ناکەنەوە کە 1.4.2 بەرزی کردبێتەوە');
    // before everything else, in each language
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang).indexOf('1.4.1'), lang).toBeLessThan(section(lang).indexOf('0.1.8'));
  });

  it('tells of amounts in dinar and dollar where the app has the choice, for admins, in the words of Settings', () => {
    const words = read('apps/web/src/i18n/amounts.ts') + read('apps/web/src/i18n.ts');
    expect(words).toContain("displayTitle: ['اللغة والعرض', 'Language and display', 'زمان و پیشاندان']");
    expect(words).toContain("am_show: ['عرض المبالغ', 'Show amounts in', 'پیشاندانی بڕی پارە']");
    expect(words).toContain("am_iqd: ['الدينار فقط', 'Dinar only', 'تەنها دینار']");
    expect(words).toContain("am_iqdUsd: ['الدينار والدولار', 'Dinar and dollar', 'دینار و دۆلار']");
    expect(words).toContain("am_usdIqd: ['الدولار والدينار', 'Dollar and dinar', 'دۆلار و دینار']");
    expect(section('en')).toContain('in **Settings → Language and display → Show amounts in**, an admin chooses **Dinar only** (as before), **Dinar and dollar** or **Dollar and dinar**');
    expect(section('ar')).toContain('في **الإعدادات ← اللغة والعرض ← عرض المبالغ** يختار المدير **الدينار فقط** (كما كان) أو **الدينار والدولار** أو **الدولار والدينار**');
    expect(section('ku')).toContain('لە **ڕێکخستنەکان ← زمان و پیشاندان ← پیشاندانی بڕی پارە**، بەڕێوەبەر **تەنها دینار** (وەک پێشوو)، **دینار و دۆلار** یان **دۆلار و دینار** هەڵدەبژێرێت');
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang), lang).toContain('≈');
    // the choice is the company's, kept and checked by the server, and offered to admins only
    expect(read('packages/server/src/settings.ts')).toContain("writeSetting(db, 'amounts_show', patch.amountsShow)");
    expect(read('apps/web/src/pages/Settings.tsx')).toContain('{admin && <AmountsShowSetting />}');
    expect(store['en-us'].features).toContain('Iraqi dinars and US dollars, with the day\'s rate; totals can also show their value in the other currency');
  });

  it('tells of adding a missing item on the spot and correcting an item\'s stock, with the words the buttons carry', () => {
    const words = read('apps/web/src/i18n/item-quick.ts') + read('apps/web/src/i18n.ts');
    expect(words).toContain("iq_addNamed: ['إضافة «{name}» مادةً جديدة', 'Add “{name}” as a new item', '«{name}» وەک کاڵای نوێ زیاد بکە']");
    expect(words).toContain("iq_stockNow: ['الموجود الآن (اختياري)', 'In stock now (optional)', 'ئێستا لە کۆگادا (ئارەزوومەندانە)']");
    expect(words).toContain("sc_title: ['تصحيح المخزون', 'Correct stock', 'ڕاستکردنەوەی کۆگا']");
    expect(words).toContain("items: ['المواد والمخزون', 'Items & stock', 'کاڵا و کۆگا']");
    expect(section('en')).toContain('**Add “…” as a new item** opens a short form');
    expect(section('ar')).toContain('**إضافة «…» مادةً جديدة**');
    expect(section('ku')).toContain('**«…» وەک کاڵای نوێ زیاد بکە**');
    expect(section('en')).toContain('in **Items & stock**, the **Correct stock** button');
    expect(section('ar')).toContain('في **المواد والمخزون** زر **تصحيح المخزون**');
    expect(section('ku')).toContain('لە **کاڵا و کۆگا**، دوگمەی **ڕاستکردنەوەی کۆگا**');
    // each reason the notes name is one the form offers, in its own words
    const reasons: readonly (readonly [string, string, string, string])[] = [
      ['purchase_missing', 'Purchase not entered', 'شراء لم يُدخَل', 'کڕینێک کە نەنووسراوە'],
      ['found', 'Found in a count', 'وُجد في الجرد', 'لە جەرددا دۆزرایەوە'],
      ['damaged', 'Damaged', 'تالف', 'تەلەف'],
      ['lost', 'Lost', 'مفقود', 'ونبوو'],
      ['opening', 'Opening stock', 'رصيد أول المدة', 'کاڵای سەرەتا'],
      ['other', 'Other', 'أخرى', 'هی تر']
    ];
    expect(read('packages/server/src/stock-correction.ts')).toContain(`CORRECTION_REASONS = [${reasons.map(([r]) => `'${r}'`).join(', ')}] as const;`);
    for (const [reason, en, ar, ku] of reasons) {
      expect(words, reason).toContain(`sc_r_${reason}: ['${ar}', '${en}', '${ku}']`);
      expect(section('en'), reason).toContain(`**${en}**`);
      expect(section('ar'), reason).toContain(`**${ar}**`);
      expect(section('ku'), reason).toContain(`**${ku}**`);
    }
    // where the notes say: the item box of invoices, quotations, purchase orders and the till; the row and the item's page
    for (const page of ['Invoices', 'Quotes', 'PurchaseOrders']) expect(read(`apps/web/src/pages/${page}.tsx`), page).toContain('<ItemPicker ');
    expect(read('apps/web/src/pos/Register.tsx')).toContain('<QuickItemForm ');
    expect(read('apps/web/src/pages/Items.tsx').match(/can\('adjustment'\) && it\.trackStock && it\.active/g)).toHaveLength(2);
  });

  it('offers the phone app for Android in the words given for it, on Starter, Pro and Business, and Starter on the office Wi-Fi only', () => {
    expect(section('en')).toContain('- **The Qasa phone app for Android:** Settings → Office network → Phones (Qasa app) now offers the app (download it from qasaerp.com/phone, with its SHA-256 and signing fingerprint to check) and pairs phones. Starter, Pro and Business; Starter on the office Wi-Fi only.');
    expect(section('ar')).toContain('- **تطبيق قاصة للهاتف على أندرويد:** صار في الإعدادات ← شبكة المكتب ← الهواتف (تطبيق قاصة) رابط تنزيل التطبيق من qasaerp.com/phone مع بصمتيه للتحقق، وربط الهواتف. في Starter وPro وBusiness، وStarter على Wi-Fi المكتب فقط.');
    expect(section('ku')).toContain('- **ئەپی قاسە بۆ مۆبایلی ئەندرۆید:** لە ڕێکخستنەکان ← تۆڕی نووسینگە ← مۆبایلەکان (ئەپی قاسە) ئێستا ئەپەکە لە qasaerp.com/phone دادەگیرێت، لەگەڵ پەنجەمۆرەکانی بۆ پشکنین، و مۆبایل دەبەسترێتەوە. Starter، Pro و Business؛ Starter تەنها لەسەر Wi-Fi ی نووسینگە.');
    // the phones card is in the Office network section (there is no Phones section), named as the app names them; the
    // What's new of a PC that skips 1.4.2 shows these notes too
    expect(notes).not.toMatch(/Settings → Phones|الإعدادات ← الهواتف|ڕێکخستنەکان ← مۆبایلەکان/);
    // the app offers it: the download page, its checks, and the plans (Starter has the phone app but not Qasa Relay)
    const settings = read('apps/web/src/pages/Settings.tsx');
    expect(settings).toContain('export const PHONE_APP_READY = true;');
    expect(settings).toContain("url: 'https://qasaerp.com/phone/',");
    expect(settings).toMatch(/apkSha256: '[0-9a-f]{64}'/);
    expect(settings).toMatch(/certSha256: '[0-9a-f]{64}'/);
    const starter = /STARTER_FEATURES: readonly Feature\[\] = \[([^\]]*)\]/.exec(read('packages/core/src/plans.ts'))?.[1] ?? '';
    expect(starter).toContain("'phoneApp'");
    expect(starter).not.toContain("'relay'");
    expect(store['en-us'].description).toContain('• The Qasa phone app for Android (Starter, Pro and Business): download it from qasaerp.com/phone');
    // Android by direct download: no Google Play, App Store or iPhone yet
    expect([notes, ...Object.values(store).flatMap((l) => [l.releaseNotes, l.description, ...l.features])].join('\n')).not.toMatch(/Google Play|App Store|iPhone|iOS/);
  });

  it('tells of the safer Qasa Relay in plain words, as the sign-in check and Settings → Office network do it', () => {
    // relay sign-ins count apart from the office's own, and places known before apart from new ones (auth.ts)
    const auth = read('packages/server/src/auth.ts');
    expect(auth).toContain("const accountKey = relay ? `${account}|relay-${known ? 'known' : 'new'}` : account;");
    expect(auth).toContain("audit(db, row.name, 'login', 'user', row.id, { source: place });");
    expect(read('apps/web/src/i18n/relay.ts')).toContain("netNewCert: ['شهادة مكتب جديدة', 'New office certificate', 'بڕوانامەی نوێی نووسینگە']");
    expect(read('apps/web/src/i18n.ts')).toContain("netTitle: ['شبكة المكتب', 'Office network', 'تۆڕی نووسینگە']");
    // the places known come from sign-ins audited with their source, which only 1.4.2 writes: "since this update"
    expect(section('en')).toContain('no longer makes that user wait on the office’s own PCs, nor at the places where they have signed in through the relay since this update (a home or a branch): only new places wait.');
    expect(section('ar')).toContain('ولا في الأماكن التي دخل منها عبر Qasa Relay منذ هذا التحديث (البيت أو الفرع)');
    expect(section('ku')).toContain('نە لەو شوێنانەی لەم نوێکردنەوەیەوە لە ڕێی Relay ەوە لێیانەوە چووەتە ژوورەوە');
    for (const text of [notes, ...Object.values(store).map((l) => l.releaseNotes)]) expect(text).not.toMatch(/signed in (through the relay )?before|دخل منها عبر Qasa Relay من قبل|حيث دخل من قبل/);
    // staff keep their place only with the 1.4.2 relay: it is deployed before the release
    const releasing = read('docs/releasing.md');
    expect(releasing).toContain('## Release day for 1.4.2');
    expect(releasing).toContain('1. **Deploy the 1.4.2 Qasa Relay first**');
    // a website on the office network pins the certificate: a new one needs its new code there
    expect(section('en')).toContain('A website that connects on the office network needs the new certificate code from **Settings → Website API** (through Qasa Relay nothing changes).');
    expect(section('ar')).toContain('يحتاج رمز الشهادة الجديد من **الإعدادات ← ربط المواقع الإلكترونية**');
    expect(section('ku')).toContain('پێویستی بە کۆدە نوێیەکەی بڕوانامە هەیە لە **ڕێکخستنەکان ← بەستنەوەی ماڵپەڕ**');
    expect(read('apps/web/src/i18n/webapi.ts')).toContain("wa_nav: ['ربط المواقع الإلكترونية', 'Website API', 'بەستنەوەی ماڵپەڕ']");
    // the WooCommerce plugin that takes only the 32-character code or the full fingerprint is 1.1.2, as the notes say
    // (pro/ is the private Pro module, present only in Meroxis' checkout and the release build; the public CI has no plugin)
    const plugin = 'pro/integrations/woocommerce/qasa-erp/qasa-erp.php';
    if (existsSync(join(root, plugin))) expect(read(plugin)).toContain("define('QASA_ERP_VERSION', '1.1.2');");
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang), lang).toMatch(/WooCommerce[^\n]{0,10}1\.1\.2:\*\*/);
    expect(section('en')).toContain('**Settings → Office network → New office certificate**');
    expect(section('ar')).toContain('**الإعدادات ← شبكة المكتب ← شهادة مكتب جديدة**');
    expect(section('ku')).toContain('**ڕێکخستنەکان ← تۆڕی نووسینگە ← بڕوانامەی نوێی نووسینگە**');
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang), lang).toContain('PIN');
    // the phone's PIN that can't be turned off is the phone app's own rule (roles.ts), in every build Settings offers
    // since 1.4.2 (the notes name 1.0.1, the first; after 1.4.2 Settings offers a build app.json has reached, 1.0.2 on:
    // a newer phone app, such as 1.1.0, is offered only from the office release that comes with it)
    expect(read('apps/mobile/src/roles.ts')).toContain('export function lockRequired(me: Me | null): boolean {');
    const mobile = JSON.parse(read('apps/mobile/app.json')) as { expo: { version: string; android: { versionCode: number } } };
    expect(mobile.expo.android.versionCode).toBeGreaterThanOrEqual(2);
    const offered = /export const PHONE_APP = \{[\s\S]*?\n {2}version: '(\d+\.\d+\.\d+)',/.exec(read('apps/web/src/pages/Settings.tsx'))?.[1];
    expect(offered).toMatch(/^1\.0\.[2-9]$|^1\.[1-9]\d*\.\d+$/);
    const parts = (v: string) => v.split('.').map(Number);
    const notAhead = (a: number[], b: number[]) => a[0]! < b[0]! || (a[0] === b[0] && (a[1]! < b[1]! || (a[1] === b[1] && a[2]! <= b[2]!)));
    expect(notAhead(parts(offered!), parts(mobile.expo.version)), `${offered} offered, ${mobile.expo.version} in app.json`).toBe(true);
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang), lang).toContain('1.0.1');
    // plain words: no frames, sockets, tokens or rate limits in the notes
    expect(notes).not.toMatch(/WebSocket|socket|token|frame|rate limit|IPv6|\/48/i);
  });

  it('writes Kurdish with the app\'s words and no tatweel, and English with one apostrophe', () => {
    const ku = section('ku');
    expect(ku).not.toContain('ـ');
    expect(ku).not.toMatch(/[ىيك]/);
    for (const word of ['کاڵا', 'کۆگا', 'تەرحیل', 'دابینکەر']) expect(ku, word).toContain(word);
    expect(section('en')).not.toMatch(/\w'[\w\s]/);
  });

  it('still tells the holders of 0.1.8 licences to connect once in the first month, in each language', () => {
    expect(section('en')).toMatch(/0\.1\.8[\s\S]*connect this PC to the internet at least once during your first month/);
    expect(section('ar')).toMatch(/0\.1\.8[\s\S]*فاربط هذا الحاسوب بالإنترنت مرة واحدة على الأقل خلال شهرك الأول/);
    expect(section('ku')).toMatch(/0\.1\.8[\s\S]*لە مانگی یەکەمت[\s\S]*یەک جار ئەم کۆمپیوتەرە بە ئینتەرنێتەوە ببەستە/);
    expect(notes + store.ar.releaseNotes).not.toMatch(/فصِل|فصل هذا الحاسوب/);
  });

  it('never says Starter comes with Qasa Relay or the cloud backup, nor offers the online edition', () => {
    const all = [notes, ...Object.values(store).map((l) => l.releaseNotes)].join('\n');
    expect(all).not.toMatch(/Starter[^.\n]*(Relay|cloud backup)/);
    expect(all).not.toMatch(/Starter[^.\n]*(Qasa Relay|النسخ إلى السحابة|باکئەپ بۆ هەور)/);
    expect(all).not.toMatch(/online edition|النسخة (السحابية|على الإنترنت)|وەشانی ئۆنلاین/i);
  });
});

describe('the release notes of 1.4.3 (never released on its own: What\'s new shows them after 1.4.2, with 1.5.0\'s)', () => {
  const notes = read('apps/desktop/release-notes/1.4.3.md');
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';

  it('has a notes file with Arabic, English and Kurdish', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) expect(notes, lang).toMatch(new RegExp(`^::: ${lang}\\n[\\s\\S]+?^:::$`, 'm'));
  });

  it('has short notes of 1.4.3 that tell of the same things in Arabic, English and Kurdish', () => {
    expect(notes).toMatch(/^\*\*Qasa ERP 1\.4\.3 for Windows\*\*: /);
    for (const lang of ['ar', 'en', 'ku'] as const) {
      expect(section(lang).trim().length, lang).toBeGreaterThan(1500);
      expect(section(lang).trim().length, lang).toBeLessThan(5000);
    }
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
  });

  it('upgrades no company file in 1.4.3, so it has no "Before you update" warning', () => {
    // why: 1.4.3 adds no migration; 1.4.2 and 1.4.3 open the same company file (schema 14; 15, the receipt photos,
    // comes with the next release, whose notes say so; 16, the petrol station, with a later one)
    expect(read('packages/server/src/db.ts')).toMatch(/\{ sql: V14, mysql: \{ tables: true, steps: \(\) => V14_MYSQL_STEPS \} \},?\n( {2}\{ sql: V15, mysql: \{ tables: true, steps: \(\) => V15_MYSQL_STEPS \} \},?\n)?( {2}\{ sql: V16, mysql: \{ tables: true, steps: \(\) => V16_MYSQL_STEPS \} \},?\n( {2}\{ sql: V17, mysql: \{ tables: true, steps: \(\) => V17_MYSQL_STEPS \} \},?\n( {2}\{ sql: V18, mysql: \{ tables: true, steps: \(\) => V18_MYSQL_STEPS \} \},?\n( {2}\{ sql: V19, mysql: \{ tables: true, steps: \(\) => V19_MYSQL_STEPS \}, data: keepFeatureAccounts \},?\n( {2}\{ sql: V20, mysql: 'tables' \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V21, mysql: \{ tables: true, steps: \(\) => V21_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V22, mysql: \{ tables: true, steps: \(\) => V22_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V23, mysql: \{ tables: true, steps: \(\) => V23_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V24, mysql: \{ tables: true, steps: \(\) => V24_MYSQL_STEPS \} \}\n)?)?)?)?)?)?)?)?)?\];/);
    expect(notes).not.toMatch(/Before you update|قبل التحديث|پێش نوێکردنەوە/);
  });

  it('tells of dinar and dollar on more screens, in the words of Settings and of the screens', () => {
    const words = read('apps/web/src/i18n/amounts.ts') + read('apps/web/src/i18n.ts') + read('apps/web/src/i18n/sales14.ts') + read('apps/web/src/i18n/quotes.ts')
      + read('apps/web/src/i18n/purchasing.ts') + read('apps/web/src/i18n/banking.ts');
    for (const line of ["am_iqdUsd: ['الدينار والدولار', 'Dinar and dollar', 'دینار و دۆلار']", "am_usdIqd: ['الدولار والدينار', 'Dollar and dinar', 'دۆلار و دینار']",
      "invoices: ['فواتير المبيعات', 'Sales invoices', 'پسوولەکانی فرۆشتن']", "purchaseInvoices: ['فواتير الشراء', 'Purchase invoices', 'پسوولەکانی کڕین']",
      "vouchers: ['السندات والقيود', 'Vouchers & entries', 'سەنەد و قەیدەکان']", "qt_title: ['عروض الأسعار', 'Quotations', 'عەرزەکانی نرخ']",
      "po_title: ['أوامر الشراء', 'Purchase orders', 'داواکارییەکانی کڕین']", "bk_title: ['البنوك والصكوك', 'Banks & cheques', 'بانک و چەکەکان']",
      "s14_balanceBefore: ['الرصيد قبل', 'Balance before', 'ڕەسیدی پێشوو']", "s14_balanceAfter: ['المتبقي بعد', 'Remaining after', 'ڕەسیدی ماوە']"]) expect(words).toContain(line);
    expect(section('en')).toContain('dinar amounts now also show their ≈ value in the other currency in **Sales invoices**, **Purchase invoices** and **Vouchers & entries**, in **Quotations** and **Purchase orders** (the lists and the totals), in the **Total** of the safes and banks in **Banks & cheques**, and in **Balance before** and **Remaining after** in **Receive payment** and **Pay supplier**. Dollar documents show as before, and a printed purchase order is unchanged.');
    expect(section('ar')).toContain('في **فواتير المبيعات** و**فواتير الشراء** و**السندات والقيود**، وفي **عروض الأسعار** و**أوامر الشراء** (القوائم والمجاميع)');
    expect(section('ku')).toContain('لە **پسوولەکانی فرۆشتن**، **پسوولەکانی کڕین** و **سەنەد و قەیدەکان**، لە **عەرزەکانی نرخ** و **داواکارییەکانی کڕین** (لیستەکان و کۆکان)');
    // the screens the notes name: each document's own amount at its date (DocAmount), the form's balance, the banks' total
    for (const page of ['Parties', 'Entries', 'Quotes', 'PurchaseOrders']) expect(read(`apps/web/src/pages/${page}.tsx`), page).toContain('<DocAmount value=');
    expect(read('apps/web/src/pages/Invoices.tsx')).toContain('<InvoicesTable invoices={data} />');
    expect(read('apps/web/src/industry/QuickVoucher.tsx')).toContain('formBalanceDual(party, before)');
    expect(read('apps/web/src/pages/Banking.tsx')).toContain('<Amount value={totals.m} book={totals.base} />');
    // a printed purchase order keeps the one amount: the ≈ line is for the screen only
    expect(read('apps/web/src/pages/PurchaseOrders.tsx')).toContain('<span className="no-print"><DocAmount value={x.total}');
  });

  it('tells that the screens read the dollar rates once, with the same figures (the rate board read whole, never a day at a time)', () => {
    const amount = read('apps/web/src/Amount.tsx');
    expect(amount).toContain('boardReader(() => fxApi.rates({ to: BOARD_TO })');
    expect(amount).not.toContain('fxApi.rateOn(d), (d, r)');
    expect(amount).not.toContain('export function rateReader(');
    // what 1.4.2 did: the screens (Home's chart of twelve months-ends, for one) asked for each date they showed; the
    // lists only show ≈ figures from 1.4.3 on, so the notes don't say a list "no longer" asks
    expect(read('apps/web/src/pages/Home.tsx')).toContain('amountText(m.sales, { date: monthEnd(m.month) })');
    expect(section('en')).toContain('the screens no longer ask for the dollar rate of each date they show one by one: all the dollar rates are read once, so the ≈ figures show sooner, also on long lists and through Qasa Relay. The figures are the same as before.');
    expect(section('ar')).toContain('لم تعد الشاشات تطلب سعر الدولار لكل تاريخ تعرضه على حدة: تُقرأ أسعار الدولار كلها مرة واحدة');
    expect(section('ku')).toContain('شاشەکان ئیتر نرخی دۆلاری هەر بەروارێک کە پیشانی دەدەن جیا جیا داوا ناکەن: هەموو نرخەکانی دۆلار یەک جار دەخوێنرێنەوە');
    expect(notes).not.toMatch(/a long list no longer|لم تعد القائمة الطويلة|لیستێکی درێژ ئیتر/);
  });

  it('tells of What\'s new after skipped versions, as the dialog does it', () => {
    expect(read('apps/web/src/i18n/updates.ts')).toContain("up_whatsNew: ['ما الجديد', 'What’s new', 'چی نوێیە']");
    expect(read('apps/web/src/industry/WhatsNew.tsx')).toContain('export function versionsSince(previous: string, current: string');
    expect(section('en')).toContain('after an update that skipped one version or more, **What’s new** shows the notes of every version since the one you had, newest first; a part that is the same in several versions shows once.');
    expect(section('ar')).toContain('تعرض **ما الجديد** ملاحظات كل إصدار منذ الإصدار الذي كان عندك، الأحدث أولاً');
    expect(section('ku')).toContain('**چی نوێیە** تێبینییەکانی هەموو ئەو وەشانانە پیشان دەدات');
  });

  it('offers phone app 1.0.2, and says plainly what goes to Google: never the codes scanned, maybe the scanner\'s statistics', () => {
    // (Settings offers 1.1.0 from 1.5.0 and 1.3.0 from 2.1, each with the office's phone link that has its features; 1.0.2
    // was 1.4.3's; 1.2.0 was never built)
    const mobile = JSON.parse(read('apps/mobile/app.json')) as { expo: { version: string } };
    expect(['1.0.2', '1.1.0', '1.2.0', '1.3.0']).toContain(mobile.expo.version);
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang), lang).toMatch(/1\.0\.2[\s\S]*SHA-256/);
    expect(section('en')).toContain('The barcodes you scan never go to Google, and Google ML Kit’s own usage reports are taken out; Google Play services may still receive brief usage statistics about the scanning.');
    expect(section('ar')).toContain('ما تمسحه من باركود لا يذهب إلى Google أبداً');
    expect(section('ar')).toContain('خدمات Google Play قد تتلقى إحصاءات استخدام موجزة');
    expect(section('ku')).toContain('ئەو بارکۆدانەی دەیانخوێنیتەوە هەرگیز ناچن بۆ Google');
    expect(section('ku')).toContain('خزمەتگوزارییەکانی Google Play هێشتا ئامارێکی کورتی بەکارهێنانی خوێندنەوەی بارکۆد وەربگرن');
    // the pairing steps of the phone app name the PC's place in the PC's own words
    for (const line of ["ph_title: ['الهواتف (تطبيق قاصة)', 'Phones (Qasa app)', 'مۆبایلەکان (ئەپی قاسە)']", "ph_add: ['إضافة هاتف', 'Add a phone', 'زیادکردنی مۆبایل']"]) {
      expect(read('apps/web/src/i18n/phone.ts')).toContain(line);
    }
    expect(section('en')).toContain('**Settings → Office network → Phones (Qasa app) → Add a phone**');
    // nothing anywhere says that nothing at all goes to Google, or that there are no analytics at all (ML Kit's scanner
    // statistics through Google Play services stay: apps/mobile/README.md, "Scanning and Google")
    const store = (JSON.parse(read('apps/desktop/store-listing.json')) as { listings: Record<string, { releaseNotes: string }> }).listings;
    const said = [notes, ...Object.values(store).map((l) => l.releaseNotes), read('apps/mobile/README.md'), read('docs/store-compliance.md')].join('\n');
    expect(said).not.toMatch(/sends Google nothing|nothing (goes )?to Google|no analytics(?! of (our|its) own)|Analytics \/ crash SDKs \| None|Nothing leaves the phone/i);
    expect(read('docs/store-compliance.md')).toMatch(/\| `USE_BIOMETRIC` \|[^\n]*\n\| `USE_FINGERPRINT` \|[^\n]*\n\| `ACCESS_NETWORK_STATE` \|/);
  });

  it('tells of each phone\'s app version and of cost on phones, as the office does it', () => {
    expect(read('apps/web/src/i18n/phone.ts')).toContain("ph_appVersion: ['إصدار التطبيق', 'App version', 'وەشانی ئەپ']");
    expect(read('apps/web/src/i18n/phone.ts')).toContain("ph_versionOld: ['1.0.1 أو أقدم', '1.0.1 or older', '1.0.1 یان کۆنتر']");
    expect(section('en')).toContain('the list of phones now shows each phone’s **App version** (**1.0.1 or older** for a phone that does not say it)');
    // cost goes only to a phone that must keep a PIN (pro/ is the private Pro module, in Meroxis' checkout only)
    const phone = 'pro/src/phone/phone.ts';
    if (existsSync(join(root, phone))) {
      // (from phone app 1.1 the list is in rules.ts, which phone.ts shares with its parts of routes)
      const rules = 'pro/src/phone/rules.ts';
      const list = existsSync(join(root, rules)) ? read(rules) : read(phone);
      expect(list).toContain("export const FIGURES_ROLES: readonly string[] = ['admin', 'preparer', 'checker', 'approver', 'viewer'];");
      if (list !== read(phone)) expect(list).toContain('export const isFigures = (roles: readonly string[] | null): boolean => roles === null || roles.some((r) => FIGURES_ROLES.includes(r));');
      expect(read(phone)).toMatch(/if \(roles === null \|\| roles\.some\(\(r\) => FIGURES_ROLES\.includes\(r\)\)\) return body;|if \(isFigures\(roles\)\) return trimmed;/);
    }
    const roles = read('apps/web/src/i18n.ts');
    expect(roles).toContain("role_storekeeper: ['أمين المخزن', 'Storekeeper', 'کۆگادار']");
    expect(roles).toContain("role_purchasing: ['المشتريات', 'Purchasing', 'کڕین']");
    expect(section('en')).toContain('a phone gets purchase prices, cost, stock value and profit only when it must keep a PIN: when it works as an admin, as the owner, or as a user who sees the company’s figures.');
    for (const lang of ['ar', 'en', 'ku'] as const) expect((section(lang).match(/1\.4\.3/g) ?? []).length, lang).toBe(2);
  });

  it('tells that switching the office network off asks first, in the words of its button', () => {
    expect(read('apps/web/src/i18n.ts')).toContain("netTurnOff: ['إيقاف شبكة المكتب', 'Switch off the office network', 'کوژاندنەوەی تۆڕی نووسینگە']");
    expect(read('apps/web/src/pages/Settings.tsx')).toContain("if (!on || window.confirm(t('netTurnOffConfirm'))) onSwitch(!on);");
    expect(section('en')).toContain('**Switch off the office network** now asks before it does, because until it is switched on again the other PCs lose their connection to this PC, and so do Qasa Relay and the phones and PCs that connect through it. Switching it on asks nothing.');
    expect(section('ar')).toContain('صار **إيقاف شبكة المكتب** يسأل قبل أن يوقفها');
    expect(section('ku')).toContain('**کوژاندنەوەی تۆڕی نووسینگە** ئێستا پێش ئەوەی بیکوژێنێتەوە دەپرسێت');
  });

  it('writes Kurdish with the app\'s words and no tatweel, and English with one apostrophe', () => {
    const ku = section('ku');
    expect(ku).not.toContain('ـ');
    expect(ku).not.toMatch(/[ىيك]/);
    for (const word of ['دینار', 'دۆلار', 'پسوولە', 'سەنەد', 'قاسە', 'دابینکەر', 'ڕەسید']) expect(ku, word).toContain(word);
    expect(section('en')).not.toMatch(/\w'[\w\s]/);
  });

  it('still tells the holders of 0.1.8 licences to connect once in the first month, in the same words (What\'s new shows it once)', () => {
    const before = read('apps/desktop/release-notes/1.4.2.md');
    const part = (text: string, lang: string, heading: string) => new RegExp(`^::: ${lang}\\n[\\s\\S]*?(### ${heading}\\n[^\\n]+\\n)`, 'm').exec(text)?.[1];
    for (const [lang, heading] of [['en', 'Licences from 0.1.8'], ['ar', 'تراخيص الإصدار 0.1.8'], ['ku', 'مۆڵەتەکانی وەشانی 0.1.8']] as const) {
      expect(part(notes, lang, heading), lang).toBeTruthy();
      expect(part(notes, lang, heading), lang).toBe(part(before, lang, heading));
    }
    expect(notes).not.toMatch(/فصِل|فصل هذا الحاسوب/);
  });

  it('never says Starter comes with Qasa Relay or the cloud backup, nor offers the online edition, Google Play or the iPhone', () => {
    expect(notes).not.toMatch(/Starter[^.\n]*(Relay|cloud backup)/);
    expect(notes).not.toMatch(/Starter[^.\n]*(Qasa Relay|النسخ إلى السحابة|باکئەپ بۆ هەور)/);
    expect(notes).not.toMatch(/online edition|النسخة (السحابية|على الإنترنت)|وەشانی ئۆنلاین/i);
    expect(notes).not.toMatch(/Google Play Store|App Store|iPhone|iOS|OneDrive/);
  });
});

describe('the release notes of 1.5.0 (kept as shipped; the Store "What\'s new" of 1.5.2 carries 1.5.1\'s line after its own)', () => {
  const version = '1.5.0';
  const notes = read(`apps/desktop/release-notes/${version}.md`);
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';
  const listing = JSON.parse(read('apps/desktop/store-listing.json')) as {
    listings: Record<'en-us' | 'ar' | 'ku-arab', { releaseNotes: string; features: string[]; description: string }>;
  };
  const store = listing.listings;
  const LANGS = ['en-us', 'ar', 'ku-arab'] as const;
  const mobileText = read('apps/mobile/src/owner/i18n.ts') + read('apps/mobile/src/staff/i18n.ts');

  it('keeps the notes file of 1.5.0, with Arabic, English and Kurdish', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) expect(notes, lang).toMatch(new RegExp(`^::: ${lang}\\n[\\s\\S]+?^:::$`, 'm'));
  });

  it('keeps the notes of 1.4.3, which was never released on its own, so What\'s new shows them after 1.4.2', () => {
    expect(existsSync(join(root, 'apps/desktop/release-notes/1.4.3.md'))).toBe(true);
    expect(notes).toMatch(/^\*\*Qasa ERP 1\.5\.0 for Windows\*\*: [^\n]*It also brings everything in 1\.4\.3, which was not released on its own\./);
    expect(read('apps/web/src/industry/WhatsNew.tsx')).toContain('export function versionsSince(previous: string, current: string');
  });

  it('has notes of 1.5.0 that tell of the same things in Arabic, English and Kurdish', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) {
      expect(section(lang).trim().length, lang).toBeGreaterThan(2000);
      expect(section(lang).trim().length, lang).toBeLessThan(6000);
    }
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
  });

  it('says first that the company file is upgraded to 15, which 1.4.3 and earlier (a Store copy on 1.4.2 too) cannot open', () => {
    // why: 1.5.0 adds migration 15 (entry_images, the receipt photos, and entries' revision), and an app refuses a newer file
    const db = read('packages/server/src/db.ts');
    expect(db).toMatch(/\{ sql: V15, mysql: \{ tables: true, steps: \(\) => V15_MYSQL_STEPS \} \},?\n( {2}\{ sql: V16, mysql: \{ tables: true, steps: \(\) => V16_MYSQL_STEPS \} \},?\n( {2}\{ sql: V17, mysql: \{ tables: true, steps: \(\) => V17_MYSQL_STEPS \} \},?\n( {2}\{ sql: V18, mysql: \{ tables: true, steps: \(\) => V18_MYSQL_STEPS \} \},?\n( {2}\{ sql: V19, mysql: \{ tables: true, steps: \(\) => V19_MYSQL_STEPS \}, data: keepFeatureAccounts \},?\n( {2}\{ sql: V20, mysql: 'tables' \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V21, mysql: \{ tables: true, steps: \(\) => V21_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V22, mysql: \{ tables: true, steps: \(\) => V22_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V23, mysql: \{ tables: true, steps: \(\) => V23_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V24, mysql: \{ tables: true, steps: \(\) => V24_MYSQL_STEPS \} \}\n)?)?)?)?)?)?)?)?)?\];/);
    expect(db).toContain('ALTER TABLE entries ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;');
    expect(db).toContain('export const SCHEMA_VERSION = MIGRATIONS.length;');
    expect(db).toContain('CREATE TABLE entry_images (');
    expect(section('en')).toMatch(/^### Before you update\n- \*\*The company file is upgraded to a new version \(15\) the first time 1\.5\.0 opens it\.\*\* A copy of it is kept beside it before the update\. Qasa ERP 1\.4\.3 and earlier cannot open a file that 1\.5\.0 has upgraded, so update every PC that opens the same company/);
    expect(section('en')).toContain('A Microsoft Store copy that is still on an older version, such as 1.4.2, cannot open it until the Store has 1.5.0.');
    expect(section('ar')).toMatch(/^### قبل التحديث\n- \*\*يُرقّى ملف الشركة إلى إصدار جديد \(15\)/);
    expect(section('ar')).toContain('لا يفتح قاصة ERP 1.4.3 وما قبله ملفاً رقّاه الإصدار 1.5.0');
    expect(section('ku')).toMatch(/^### پێش نوێکردنەوە\n- \*\*فایلی کۆمپانیا بەرز دەکرێتەوە بۆ وەشانێکی نوێ \(15\)/);
    expect(section('ku')).toContain('قاسە ERP 1.4.3 و وەشانەکانی پێشتر فایلێک ناکەنەوە کە 1.5.0 بەرزی کردبێتەوە');
  });

  it('offered phone app 1.1.0 (from 2.1 Settings offers 1.3.0, as app.json has it), and says truly that a phone on 1.0.x keeps working without the new features', () => {
    const mobile = JSON.parse(read('apps/mobile/app.json')) as { expo: { version: string; android: { versionCode: number } } };
    // Settings offers a newer phone app only from the office release that comes with it, and what it offers is app.json's
    expect(mobile.expo.version).toMatch(/^1\.[1-9]\d*\.\d+$/);
    expect(mobile.expo.android.versionCode).toBeGreaterThanOrEqual(5);
    expect(read('apps/web/src/pages/Settings.tsx')).toContain(`version: '${mobile.expo.version}',`);
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang), lang).toMatch(/1\.1\.0[\s\S]*SHA-256/);
    expect(section('en')).toContain('A phone still on 1.0.x keeps working with 1.5.0 as before, without the new features.');
    expect(section('en')).toContain('1.1 installs over 1.0.x and the phone stays paired');
    // the same signing key as every build before (PHONE_APP.certSha256, held by apps/mobile/test/signing.test.ts)
    expect(read('apps/web/src/pages/Settings.tsx')).toContain("certSha256: '6d8fb6a65d85d9f82b026b5ef6aa00acfd956cef63d555cf6fffd3596a4b3129'");
    // phone 1.0.x keeps its routes and answers (apps/mobile/README.md says so)
    expect(read('apps/mobile/README.md')).toContain('Phone 1.0.x keeps working with the newer office');
  });

  it('names the phone features in the words of the phone app and the desktop', () => {
    for (const line of ["aprTitle: ['الموافقات', 'Approvals', 'پەسەندکردنەکان']", "aprWaitingTab: ['بانتظار الموافقة', 'Waiting for approval', 'چاوەڕێی پەسەندکردن']",
      "aprCheckTab: ['بانتظار التدقيق', 'To check', 'چاوەڕێی وردبینی']", "rateTitle: ['سعر الدولار', 'Dollar rate', 'نرخی دۆلار']",
      "dayTitle: ['إغلاق اليوم', 'End of day', 'داخستنی ڕۆژ']", "mvTitle: ['مناقلة مخزنية', 'Stock transfer', 'گواستنەوەی نێوان کۆگاکان']"]) expect(mobileText, line).toContain(line);
    expect(section('en')).toContain('**Waiting for approval** or **To check**');
    expect(section('ar')).toContain('**بانتظار الموافقة** أو **بانتظار التدقيق**');
    expect(section('ku')).toContain('**چاوەڕێی پەسەندکردن** یان **چاوەڕێی وردبینی**');
    for (const [lang, words] of [['en', ['**Dollar rate**', '**End of day**', '**Stock transfer**']], ['ar', ['**سعر الدولار**', '**إغلاق اليوم**', '**المناقلة المخزنية**']],
      ['ku', ['**نرخی دۆلار**', '**داخستنی ڕۆژ**', '**گواستنەوەی نێوان کۆگاکان**']]] as const) {
      for (const word of words) expect(section(lang), `${lang} ${word}`).toContain(word);
    }
    // the rate is set by the owner or an admin only, asked first over 5 %
    expect(section('en')).toContain('the owner or an admin sets today’s rate, and the phone asks first when it is more than 5% from the last');
    expect(read('apps/mobile/README.md')).toContain('set: the owner and admin only');
  });

  it('tells of the receipt photo and of goods received against a purchase order, as the office does them', () => {
    expect(read('apps/web/src/i18n/receipt-photo.ts')).toContain("rp_title: ['صورة الوصل', 'Photo of the receipt', 'وێنەی وەسڵەکە']");
    expect(read('apps/web/src/pages/EntryDetail.tsx')).toContain('{e.image && <ReceiptPhoto id={e.id} image={e.image} />}');
    expect(section('en')).toContain('shows the **Photo of the receipt** on its page, full size on a click, with who added it. Once the voucher is posted, its photo can’t be changed or deleted.');
    expect(section('ar')).toContain('يعرض **صورة الوصل** في صفحته');
    expect(section('ku')).toContain('**وێنەی وەسڵەکە** لە لاپەڕەکەیدا پیشان دەدات');
    expect(read('packages/server/src/purchasing.ts')).toContain('arrivals');
    expect(section('en')).toContain('becomes a draft purchase invoice at the order’s prices, for the items on the order and no more than is still to come. It is checked and posted on the PC.');
    expect(section('en')).toContain('The photo goes only to the office PC, without the location or other details of the phone.');
  });

  it('tells of changes from a phone in the Audit log, in the words of the log', () => {
    expect(read('apps/web/src/i18n.ts')).toContain("auditLog: ['سجل التدقيق', 'Audit log', 'تۆماری وردبینی']");
    expect(read('apps/web/src/i18n/phone.ts')).toContain("a_phone_change: ['تغيير من هاتف', 'Change from a phone', 'گۆڕانکاری لە مۆبایلەوە']");
    expect(section('en')).toContain('each change a phone makes has its own line in the **Audit log**');
    expect(section('ar')).toContain('**سجل التدقيق**');
    expect(section('ku')).toContain('**تۆماری وردبینی**');
  });

  it('tells of work from phones at the office in the words of the header and Settings', () => {
    const phone = read('apps/web/src/i18n/phone.ts');
    expect(phone).toContain("pn_title: ['من الهواتف', 'From phones', 'لە مۆبایلەکانەوە']");
    expect(phone).toContain("pn_setting: ['أعلمني بعمل الهواتف', 'Notify me of work from phones', 'ئاگادارم بکەرەوە لە کاری مۆبایلەکان']");
    expect(read('apps/web/src/i18n.ts')).toContain("displayTitle: ['اللغة والعرض', 'Language and display', 'زمان و پیشاندان']");
    expect(read('apps/web/src/pages/Settings.tsx')).toContain('{phoneWork && <PhoneNotifySetting />}');
    expect(section('en')).toContain('the **From phones** button in the header shows how many');
    expect(section('en')).toContain('**Settings → Language and display → Notify me of work from phones**');
    expect(section('en')).toContain('Everyone sees only what they may open, and the amounts only if they see the figures (or for their own work).');
    expect(section('ar')).toContain('**الإعدادات ← اللغة والعرض ← أعلمني بعمل الهواتف**');
    expect(section('ar')).toContain('بانتظار مصادقتك');
    expect(section('ku')).toContain('**ڕێکخستنەکان ← زمان و پیشاندان ← ئاگادارم بکەرەوە لە کاری مۆبایلەکان**');
    expect(section('ku')).toContain('چاوەڕێی پەسەندکردنی تۆن');
    for (const lang of ['en', 'ar', 'ku'] as const) expect(section(lang), lang).toContain('Qasa Relay');
  });

  it('tells of the fix on a database server, in the words of Settings', () => {
    expect(read('apps/web/src/i18n.ts')).toContain("dbOnServer: ['على خادم قاعدة بيانات', 'On a database server', 'لەسەر سێرڤەری بنکەدراوە']");
    expect(section('en')).toContain('**On a database server** (Business): a connection to the server lost while saving no longer leaves the company unavailable until Qasa ERP is restarted');
    expect(section('ar')).toContain('**على خادم قاعدة بيانات** (Business)');
    expect(section('ku')).toContain('**لەسەر سێرڤەری بنکەدراوە** (Business)');
  });

  it('writes Kurdish with the app\'s words and no tatweel, and English with one apostrophe', () => {
    const ku = section('ku') + store['ku-arab'].releaseNotes;
    expect(ku).not.toContain('ـ');
    expect(ku).not.toMatch(/[ىيك]/);
    for (const word of ['دۆلار', 'پسوولە', 'سەنەد', 'کاڵا', 'کۆگا', 'تەرحیل', 'ڕەشنووس', 'وەسڵ', 'پەسەندکردن']) expect(ku, word).toContain(word);
    expect(section('en') + store['en-us'].releaseNotes).not.toMatch(/\w'[\w\s]/);
  });

  it('still tells the holders of 0.1.8 licences to connect once in the first month, in the same words (What\'s new shows it once)', () => {
    const before = read('apps/desktop/release-notes/1.4.3.md');
    const part = (text: string, lang: string, heading: string) => new RegExp(`^::: ${lang}\\n[\\s\\S]*?(### ${heading}\\n[^\\n]+\\n)`, 'm').exec(text)?.[1];
    for (const [lang, heading] of [['en', 'Licences from 0.1.8'], ['ar', 'تراخيص الإصدار 0.1.8'], ['ku', 'مۆڵەتەکانی وەشانی 0.1.8']] as const) {
      expect(part(notes, lang, heading), lang).toBeTruthy();
      expect(part(notes, lang, heading), lang).toBe(part(before, lang, heading));
    }
    expect(notes).not.toMatch(/فصِل|فصل هذا الحاسوب/);
  });

  it('never says Starter comes with Qasa Relay or the cloud backup, nor offers the online edition, Google Play or the iPhone', () => {
    const all = [notes, ...Object.values(store).map((l) => l.releaseNotes)].join('\n');
    expect(all).not.toMatch(/Starter[^.\n]*(Relay|cloud backup)/);
    expect(all).not.toMatch(/Starter[^.\n]*(Qasa Relay|النسخ إلى السحابة|باکئەپ بۆ هەور)/);
    expect(all).not.toMatch(/online edition|النسخة (السحابية|على الإنترنت)|وەشانی ئۆنلاین/i);
    expect(all).not.toMatch(/Google Play Store|App Store|iPhone|iOS|OneDrive/);
  });

  it('keeps each Store "What\'s new" within the 1500 characters Partner Center takes, and each feature within 200', () => {
    for (const lang of LANGS) {
      expect(store[lang].releaseNotes.length).toBeLessThanOrEqual(1500);
      expect(store[lang].features.length).toBeLessThanOrEqual(20);
      for (const feature of store[lang].features) expect(feature.length).toBeLessThanOrEqual(200);
      expect(store[lang].description.length).toBeLessThanOrEqual(10_000);
    }
  });

  it('leaves out the line for the holders of 0.1.8 licences, which was for the first month on 1.0', () => {
    for (const lang of LANGS) expect(store[lang].releaseNotes, lang).not.toContain('0.1.8');
  });

  it('keeps the 1.5.0 release-day steps in docs/releasing.md, in place of 1.4.3\'s', () => {
    const releasing = read('docs/releasing.md');
    expect(releasing).toContain('## Release day for 1.5.0');
    expect(releasing).not.toContain('## Release day for 1.4.3');
  });
});

describe('the release notes of 1.5.1 (kept as shipped: the menu, first on GitHub and the website, then in the Store)', () => {
  const version = '1.5.1';
  const notes = read(`apps/desktop/release-notes/${version}.md`);
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';

  it('keeps the notes file of 1.5.1, with Arabic, English and Kurdish', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) expect(notes, lang).toMatch(new RegExp(`^::: ${lang}\\n[\\s\\S]+?^:::$`, 'm'));
  });

  it('has the same short Changed section in each language, and no Before you update: the company file stays on schema 15', () => {
    expect(read('packages/server/src/db.ts')).toMatch(/\{ sql: V15, mysql: \{ tables: true, steps: \(\) => V15_MYSQL_STEPS \} \},?\n( {2}\{ sql: V16, mysql: \{ tables: true, steps: \(\) => V16_MYSQL_STEPS \} \},?\n( {2}\{ sql: V17, mysql: \{ tables: true, steps: \(\) => V17_MYSQL_STEPS \} \},?\n( {2}\{ sql: V18, mysql: \{ tables: true, steps: \(\) => V18_MYSQL_STEPS \} \},?\n( {2}\{ sql: V19, mysql: \{ tables: true, steps: \(\) => V19_MYSQL_STEPS \}, data: keepFeatureAccounts \},?\n( {2}\{ sql: V20, mysql: 'tables' \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V21, mysql: \{ tables: true, steps: \(\) => V21_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V22, mysql: \{ tables: true, steps: \(\) => V22_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V23, mysql: \{ tables: true, steps: \(\) => V23_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V24, mysql: \{ tables: true, steps: \(\) => V24_MYSQL_STEPS \} \}\n)?)?)?)?)?)?)?)?)?\];/);
    expect(section('en')).toMatch(/\n### Changed\n- \*\*One menu group open at a time:\*\*[^\n]+\n$/);
    expect(section('ar')).toMatch(/\n### ما تغيّر\n- \*\*مجموعة واحدة مفتوحة في القائمة:\*\*[^\n]+\n$/);
    expect(section('ku')).toMatch(/\n### گۆڕاوەکان\n- \*\*یەک گرووپی کراوە لە لیستدا:\*\*[^\n]+\n$/);
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
    expect(notes).not.toMatch(/Before you update|قبل التحديث|پێش نوێکردنەوە/);
  });

  it('still tells the holders of 0.1.8 licences to connect once in the first month, in the words of 1.5.0 (What\'s new shows it once)', () => {
    const before = read('apps/desktop/release-notes/1.5.0.md');
    const part = (text: string, lang: string, heading: string) => new RegExp(`^::: ${lang}\\n[\\s\\S]*?(### ${heading}\\n[^\\n]+\\n)`, 'm').exec(text)?.[1];
    for (const [lang, heading] of [['en', 'Licences from 0.1.8'], ['ar', 'تراخيص الإصدار 0.1.8'], ['ku', 'مۆڵەتەکانی وەشانی 0.1.8']] as const) {
      expect(part(notes, lang, heading), lang).toBeTruthy();
      expect(part(notes, lang, heading), lang).toBe(part(before, lang, heading));
    }
  });

  it('tells of the menu in the words the app and the 1.3.0 notes use for its groups, Home and search', () => {
    expect(read('apps/web/src/i18n.ts')).toContain("home: ['الرئيسية', 'Home', 'سەرەکی']");
    expect(read('apps/desktop/release-notes/1.3.0.md')).toContain('عنوان كل مجموعة');
    expect(read('apps/desktop/release-notes/1.3.0.md')).toContain('ناونیشانی هەر گرووپێک');
    expect(section('en')).toContain('The group you open slides into view with all its pages and is highlighted for a moment. A page you open from search or from **Home** opens its own group in the menu.');
    expect(section('ar')).toContain('**الرئيسية**');
    expect(section('ku')).toContain('**سەرەکی**');
    expect(section('ku')).not.toContain('ـ');
    expect(section('ku')).not.toMatch(/[ىيك]/);
    expect(section('en')).not.toMatch(/\w'[\w\s]/);
  });

  it('said on GitHub that the Store copy gets it later (kept as shipped), and the Store got 1.5.1 on 2026-11-16', () => {
    expect(notes).toMatch(/^\*\*Qasa ERP 1\.5\.1 for Windows\*\*: [^\n]*the Microsoft Store version gets this change later, with the next Store update\./);
    expect(notes).toContain('copy stays on 1.5.0 for now.');
    const releasing = read('docs/releasing.md');
    expect(releasing).toContain('## Release day for 1.5.1');
    expect(releasing).toContain('**The Store got 1.5.1 on 2026-11-16**');
  });
});

describe('the release notes of 1.5.2 (kept as shipped: on GitHub only; the Store "What\'s new" of 1.6.0 carries its items after its own)', () => {
  const version = '1.5.2';
  const notes = read(`apps/desktop/release-notes/${version}.md`);
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';
  const before = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n### ')[0]!;

  it('keeps the notes file of 1.5.2, with Arabic, English and Kurdish', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) expect(notes, lang).toMatch(new RegExp(`^::: ${lang}\\n[\\s\\S]+?^:::$`, 'm'));
  });

  it('has the same sections in each language, Before you update first, and upgrades no company file (schema 15)', () => {
    expect(read('packages/server/src/db.ts')).toMatch(/\{ sql: V15, mysql: \{ tables: true, steps: \(\) => V15_MYSQL_STEPS \} \},?\n( {2}\{ sql: V16, mysql: \{ tables: true, steps: \(\) => V16_MYSQL_STEPS \} \},?\n( {2}\{ sql: V17, mysql: \{ tables: true, steps: \(\) => V17_MYSQL_STEPS \} \},?\n( {2}\{ sql: V18, mysql: \{ tables: true, steps: \(\) => V18_MYSQL_STEPS \} \},?\n( {2}\{ sql: V19, mysql: \{ tables: true, steps: \(\) => V19_MYSQL_STEPS \}, data: keepFeatureAccounts \},?\n( {2}\{ sql: V20, mysql: 'tables' \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V21, mysql: \{ tables: true, steps: \(\) => V21_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V22, mysql: \{ tables: true, steps: \(\) => V22_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V23, mysql: \{ tables: true, steps: \(\) => V23_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V24, mysql: \{ tables: true, steps: \(\) => V24_MYSQL_STEPS \} \}\n)?)?)?)?)?)?)?)?)?\];/);
    const heads = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => l.startsWith('### '));
    expect(heads('en')).toEqual(['### Before you update', '### Licences from 0.1.8', '### New', '### Changed', '### Fixed']);
    expect(heads('ar')).toEqual(['### قبل التحديث', '### تراخيص الإصدار 0.1.8', '### الجديد', '### ما تغيّر', '### الإصلاحات']);
    expect(heads('ku')).toEqual(['### پێش نوێکردنەوە', '### مۆڵەتەکانی وەشانی 0.1.8', '### نوێ', '### گۆڕاوەکان', '### چاککراوەکان']);
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
    expect(notes).not.toMatch(/company file is upgraded|يُرقّى ملف الشركة|فایلی کۆمپانیا[^\n]*بەرز دەکرێتەوە/);
  });

  it('says first that nobody gets the Point of sale role with the update, as the server has it, in the words of Users', () => {
    const auth = read('packages/server/src/auth.ts');
    expect(auth).toMatch(/^export const ROLES: readonly Role\[\] = \[[^\]]*'sales', 'pos'/m);
    expect(auth).toMatch(/^ {2}pos: \['pos'\],$/m);
    expect(auth).not.toMatch(/^ {2}sales: \[[^\]]*'pos'/m);
    expect(read('apps/web/src/i18n.ts')).toContain("role_pos: ['نقطة البيع (الكاشير)', 'Point of sale', 'خاڵی فرۆشتن (کاشێر)']");
    expect(read('apps/web/src/i18n.ts')).toContain("users: ['المستخدمون', 'Users', 'بەکارهێنەران']");
    expect(before('en')).toContain('**After the update, only admins can use the point of sale until an admin gives it to each cashier.** Nobody gets the new **Point of sale** role with the update, not even someone who sold at the till before.');
    expect(before('en')).toContain('opens **Users**, edits each person who sells at the till and ticks **Point of sale**. Admins can always use it.');
    expect(before('ar')).toContain('**نقطة البيع (الكاشير)**');
    expect(before('ar')).toContain('**المستخدمون**');
    expect(before('ku')).toContain('**خاڵی فرۆشتن (کاشێر)**');
    expect(before('ku')).toContain('**بەکارهێنەران**');
  });

  it('says first that a company that does not sell at a counter has the till off, with the business types and the setting as the app names them', () => {
    // (business types added later that also sell at a counter come after these: clothing and shoes, 2.0)
    expect(read('packages/core/src/pos-use.ts')).toMatch(/COUNTER_BUSINESS_TYPES: readonly BusinessType\[\] = \['trade', 'market', 'pharmacy', 'mobileShop', 'autoParts', 'electricalSolar'(, '\w+')*\];/);
    const i18n = read('apps/web/src/i18n.ts');
    expect(i18n).toContain("bt_realEstate: ['عقارات', 'Real estate', 'خانووبەرە']");
    expect(i18n).toContain("bt_engineeringWorks: ['أعمال هندسية', 'Engineering works', 'کاری ئەندازیاری']");
    expect(i18n).toContain("bt_generators: ['مولدات أهلية', 'Generator owners', 'مۆلیدەی ئەهلی']");
    expect(read('apps/web/src/i18n/pos-use.ts')).toContain("pu_title: ['استعمال نقطة البيع (الكاشير)', 'Use the point of sale', 'بەکارهێنانی خاڵی فرۆشتن (کاشێر)']");
    expect(read('apps/web/src/i18n/settings-sections.ts')).toContain("ss_sales: ['المبيعات ونقطة البيع', 'Sales and point of sale', 'فرۆشتن و خاڵی فرۆشتن']");
    expect(before('en')).toContain('**A company whose business type is only Real estate, Engineering works or Generator owners has the point of sale off.**');
    expect(before('en')).toContain('an admin turns on **Use the point of sale** in **Settings → Sales and point of sale**.');
    expect(before('ar')).toContain('**استعمال نقطة البيع (الكاشير)** في **الإعدادات ← المبيعات ونقطة البيع**');
    expect(before('ku')).toContain('**بەکارهێنانی خاڵی فرۆشتن (کاشێر)** لە **ڕێکخستنەکان ← فرۆشتن و خاڵی فرۆشتن**');
    for (const word of ['عقارات', 'أعمال هندسية', 'مولدات أهلية']) expect(before('ar'), word).toContain(word);
    for (const word of ['خانووبەرە', 'کاری ئەندازیاری', 'مۆلیدەی ئەهلی']) expect(before('ku'), word).toContain(word);
  });

  it('tells of remembered offices, the till without Amount paid and the text fixes in the words of the windows', () => {
    expect(read('apps/desktop/src/connect.html')).toContain("remember: ['تذكّر هذا المكتب على هذا الحاسوب', 'Remember this office on this PC', 'ئەم نووسینگەیە لەسەر ئەم کۆمپیوتەرە لەبیر بمێنێت']");
    expect(section('en')).toContain('**File → Connect to an office server…** has **Remember this office on this PC**');
    expect(section('ar')).toContain('**تذكّر هذا المكتب على هذا الحاسوب**');
    expect(section('ku')).toContain('**ئەم نووسینگەیە لەسەر ئەم کۆمپیوتەرە لەبیر بمێنێت**');
    expect(read('apps/web/src/i18n/pos.ts')).toContain("pos_paid: ['المبلغ المدفوع', 'Amount paid', 'پارەی دراو']");
    expect(section('en')).toContain('the point of sale no longer has the **Amount paid** field');
    expect(section('ar')).toContain('**المبلغ المدفوع**');
    expect(section('ku')).toContain('**پارەی دراو**');
    expect(section('en')).toContain('**Text inside its box:**');
  });

  it('still tells the holders of 0.1.8 licences to connect once in the first month, in the words of 1.5.1 (What\'s new shows it once)', () => {
    const earlier = read('apps/desktop/release-notes/1.5.1.md');
    const part = (text: string, lang: string, heading: string) => new RegExp(`^::: ${lang}\\n[\\s\\S]*?(### ${heading}\\n[^\\n]+\\n)`, 'm').exec(text)?.[1];
    for (const [lang, heading] of [['en', 'Licences from 0.1.8'], ['ar', 'تراخيص الإصدار 0.1.8'], ['ku', 'مۆڵەتەکانی وەشانی 0.1.8']] as const) {
      expect(part(notes, lang, heading), lang).toBeTruthy();
      expect(part(notes, lang, heading), lang).toBe(part(earlier, lang, heading));
    }
  });

  it('writes Kurdish with no tatweel and no Arabic letters, and English with one apostrophe', () => {
    expect(section('ku')).not.toContain('ـ');
    expect(section('ku')).not.toMatch(/[ىيك]/);
    expect(section('en')).not.toMatch(/\w'[\w\s]/);
  });

  it('said on GitHub that the Store copy gets it after 1.5.1 (kept as shipped); the Store goes from 1.5.1 straight to 1.6.0', () => {
    expect(notes).toMatch(/^\*\*Qasa ERP 1\.5\.2 for Windows\*\*: [^\n]*the Microsoft Store version gets these changes later, with the next Store update\./);
    expect(notes).toContain('copy gets 1.5.2 after 1.5.1.');
    const releasing = read('docs/releasing.md');
    expect(releasing).toContain('## Release day for 1.5.2 ');
    expect(releasing).toContain('**GitHub and the website now; the Store after 1.5.1 passes.**');
    expect(releasing).toContain('**The Store goes from 1.5.1 straight to 1.6.0.** Never submit 1.5.2 now.');
  });
});

describe('the release notes of 1.6.0 (kept as shipped: the petrol station, the till\'s quick buttons and big pictures, the Kurdish words; schema 16)', () => {
  const version = '1.6.0';
  const notes = read(`apps/desktop/release-notes/${version}.md`);
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';
  const before = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n### ')[0]!;
  const listing = JSON.parse(read('apps/desktop/store-listing.json')) as {
    listings: Record<'en-us' | 'ar' | 'ku-arab', { releaseNotes: string; features: string[]; description: string }>;
  };
  const store = listing.listings;
  const LANGS = ['en-us', 'ar', 'ku-arab'] as const;
  const lines = (lang: (typeof LANGS)[number]) => store[lang].releaseNotes.split('\n');

  it('has the same sections in each language, Before you update first', () => {
    const heads = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => l.startsWith('### '));
    expect(heads('en')).toEqual(['### Before you update', '### Licences from 0.1.8', '### New', '### Changed']);
    expect(heads('ar')).toEqual(['### قبل التحديث', '### تراخيص الإصدار 0.1.8', '### الجديد', '### ما تغيّر']);
    expect(heads('ku')).toEqual(['### پێش نوێکردنەوە', '### مۆڵەتەکانی وەشانی 0.1.8', '### نوێ', '### گۆڕاوەکان']);
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
  });

  it('says first that the company file goes to schema 16, to back up and to update the office server PC with every PC', () => {
    // schema 16 (the petrol station's tables) is the last migration, and a copy of the file is kept before it runs
    const db = read('packages/server/src/db.ts');
    expect(db).toMatch(/\{ sql: V16, mysql: \{ tables: true, steps: \(\) => V16_MYSQL_STEPS \} \},?\n( {2}\{ sql: V17, mysql: \{ tables: true, steps: \(\) => V17_MYSQL_STEPS \} \},?\n( {2}\{ sql: V18, mysql: \{ tables: true, steps: \(\) => V18_MYSQL_STEPS \} \},?\n( {2}\{ sql: V19, mysql: \{ tables: true, steps: \(\) => V19_MYSQL_STEPS \}, data: keepFeatureAccounts \},?\n( {2}\{ sql: V20, mysql: 'tables' \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V21, mysql: \{ tables: true, steps: \(\) => V21_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V22, mysql: \{ tables: true, steps: \(\) => V22_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V23, mysql: \{ tables: true, steps: \(\) => V23_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V24, mysql: \{ tables: true, steps: \(\) => V24_MYSQL_STEPS \} \}\n)?)?)?)?)?)?)?)?\];/);
    expect(db).toContain('-before-update-v');
    // the number the notes name is the number of migrations (19: migration-v19.test.ts)
    expect(db).toContain('export const SCHEMA_VERSION = MIGRATIONS.length;');
    expect(read('apps/web/src/i18n.ts')).toContain("bkTitle: ['النسخ الاحتياطية', 'Backups', 'باکئەپەکان']");
    expect(before('en')).toContain('**The company file is upgraded to a new version (16) the first time 1.6.0 opens it.** Take a backup first (**Settings → Backups**)');
    expect(before('en')).toContain('Qasa ERP 1.5.2 and earlier cannot open a file that 1.6.0 has upgraded');
    expect(before('en')).toContain('On the office network, update the office server PC and every PC that connects to it together.');
    expect(before('en')).toContain('A Microsoft Store copy opens these books only once the Store has 1.6.0.');
    expect(before('ar')).toContain('**يُرقّى ملف الشركة إلى إصدار جديد (16) أول مرة يفتحه فيها الإصدار 1.6.0.**');
    expect(before('ar')).toContain('**الإعدادات ← النسخ الاحتياطية**');
    expect(before('ar')).toContain('حاسوب خادم المكتب');
    expect(before('ku')).toContain('**فایلی کۆمپانیا یەکەم جار کە 1.6.0 دەیکاتەوە بۆ وەشانێکی نوێ (16) بەرز دەکرێتەوە.**');
    expect(before('ku')).toContain('**ڕێکخستنەکان ← باکئەپەکان**');
    expect(before('ku')).toContain('کۆمپیوتەری سێرڤەری نووسینگە');
  });

  it('tells of the Kurdish words in the words the app now has, and writes no old Kurdish word anywhere new', () => {
    const i18n = read('apps/web/src/i18n.ts');
    expect(i18n).toContain("debit: ['مدين', 'Debit', 'قەرزدار']");
    expect(i18n).toContain("credit: ['دائن', 'Credit', 'قەرزدەر']");
    expect(i18n).toContain("posted: ['مُرحّلة', 'Posted', 'پۆستکراو']");
    for (const lang of ['ar', 'en', 'ku'] as const) {
      for (const word of ['**قەرزدار**', '**قەرزدەر**', '**پۆست**', '**پۆستکراو**']) expect(before(lang), `${lang} ${word}`).toContain(word);
    }
    // the owner's wording: the old Kurdish words are in no new text (Arabic ترحيل/مدين/دائن stay)
    const kurdish = [notes, store['ku-arab'].description, ...store['ku-arab'].features].join('\n');
    expect(kurdish).not.toMatch(/تەرحیل|مەدین|دائین/);
    for (const word of ['قەید', 'نەقد', 'قەرز', 'قاسە', 'کۆگا', 'کاڵا', 'کڕیار', 'دابینکەر']) expect(section('ku'), word).toContain(word);
  });

  it('tells of the petrol station in the words of its page, on the plans that have it, with who may do what', () => {
    const petrol = read('apps/web/src/i18n/petrol.ts');
    expect(petrol).toContain("bt_petrolStation: ['محطة وقود', 'Petrol station', 'بەنزینخانە']");
    expect(petrol).toContain("ps_tabSetup: ['الإعداد والأسعار', 'Setup & prices', 'ڕێکخستن و نرخەکان']");
    expect(petrol).toContain("ps_rollover: ['دار العداد إلى الصفر', 'Meter rolled over', 'عەداد گەڕایەوە بۆ سفر']");
    expect(read('apps/web/src/i18n.ts')).toContain("bizType: ['نشاط الشركة', 'Business type', 'جۆری چالاکی']");
    const plans = read('packages/core/src/plans.ts');
    for (const list of ['STARTER_FEATURES', 'PRO_FEATURES']) expect(new RegExp(`${list}: readonly Feature\\[\\] = \\[[^\\]]*'petrolStation'`).test(plans), list).toBe(true);
    const fuel = read('packages/server/src/fuel.ts');
    expect(fuel).toContain("'POST /api/fuel/shifts/:id/close': POS,");
    expect(fuel).toContain("'POST /api/fuel/deliveries': PURCHASES,");
    expect(fuel).toContain("'POST /api/fuel/dips': STOCK,");
    expect(fuel).toContain("'POST /api/fuel/shifts/:id/reverse': ADMIN,");
    expect(fuel).toContain("shortAccount: '1661', overAccount: '49'");
    expect(read('packages/server/src/cost-view.ts')).toContain("const FUEL_BOOKS_ONLY: readonly string[] = ['/api/fuel/attendants', '/api/fuel/deliveries', '/api/fuel/dips', '/api/fuel/reports'];");
    expect(section('en')).toContain('**Petrol station:** a new business type on Starter, Pro and Business, chosen in **Business type**. Under **Setup & prices**');
    expect(section('en')).toContain('the shift sheet needs the **Point of sale** role, deliveries **Purchasing** and dips **Storekeeper**.');
    expect(section('en')).toContain('A cashier sees only the shifts they opened, and never cost or profit');
    expect(section('ar')).toContain('**محطة الوقود:**');
    expect(section('ar')).toContain('**نقطة البيع (الكاشير)**');
    expect(section('ar')).toContain('**دار العداد إلى الصفر**');
    expect(section('ku')).toContain('**بەنزینخانە:**');
    expect(section('ku')).toContain('**خاڵی فرۆشتن (کاشێر)**');
    expect(section('ku')).toContain('**عەداد گەڕایەوە بۆ سفر**');
  });

  it('tells of the quick buttons and of big pictures off for every company, in the words of the till and Settings', () => {
    const till = read('apps/web/src/i18n/till-quick.ts');
    expect(till).toContain("tq_edit: ['تعديل الأزرار', 'Edit buttons', 'دەستکاریی دوگمەکان']");
    expect(till).toContain("tq_bigTitle: ['صور كبيرة في نقطة البيع', 'Big pictures on the till', 'وێنەی گەورە لە خاڵی فرۆشتن']");
    // big pictures only when the company's admin turned them on ('auto', every company's default, is off)
    expect(read('packages/core/src/pos-look.ts')).toContain("return s.posBigPictures === 'on';");
    expect(section('en')).toContain('An admin chooses them on the till with **Edit buttons** (up to 24)');
    expect(section('en')).toContain('Off for every company until an admin turns on **Big pictures on the till** in **Settings → Sales and point of sale**.');
    expect(section('ar')).toContain('**صور كبيرة في نقطة البيع** في **الإعدادات ← المبيعات ونقطة البيع**');
    expect(section('ku')).toContain('**وێنەی گەورە لە خاڵی فرۆشتن** لە **ڕێکخستنەکان ← فرۆشتن و خاڵی فرۆشتن**');
  });

  it('still tells the holders of 0.1.8 licences to connect once in the first month, in the words of 1.5.2 (What\'s new shows it once)', () => {
    const earlier = read('apps/desktop/release-notes/1.5.2.md');
    const part = (text: string, lang: string, heading: string) => new RegExp(`^::: ${lang}\\n[\\s\\S]*?(### ${heading}\\n[^\\n]+\\n)`, 'm').exec(text)?.[1];
    for (const [lang, heading] of [['en', 'Licences from 0.1.8'], ['ar', 'تراخيص الإصدار 0.1.8'], ['ku', 'مۆڵەتەکانی وەشانی 0.1.8']] as const) {
      expect(part(notes, lang, heading), lang).toBeTruthy();
      expect(part(notes, lang, heading), lang).toBe(part(earlier, lang, heading));
    }
  });

  it('writes Kurdish with no tatweel and no Arabic letters, and English with one apostrophe', () => {
    const ku = section('ku') + store['ku-arab'].description + store['ku-arab'].features.join('\n');
    expect(ku).not.toContain('ـ');
    expect(ku).not.toMatch(/[ىيك]/);
    expect(notes).not.toMatch(/\w'[\w\s]/);
  });

  it('says on GitHub that the Store copy goes from 1.5.1 straight to 1.6.0, as the release day says', () => {
    expect(notes).toMatch(/^\*\*Qasa ERP 1\.6\.0 for Windows\*\*: [^\n]*the Microsoft Store version updates through the Store\./);
    expect(notes).toContain('copy goes from 1.5.1 straight to 1.6.0, with 1.5.2’s changes.');
    const releasing = read('docs/releasing.md');
    expect(releasing).toContain('## Release day for 1.6.0 ');
    expect(releasing).toContain('**The Store goes from 1.5.1 straight to 1.6.0.**');
    expect(releasing).toContain('**The phone app is unchanged:**');
  });

  it('names the petrol station in the Store description and the feature line with the pharmacy, for the paid plans, within Partner Center\'s limits', () => {
    expect(store['en-us'].description).toContain('\n• Petrol station (paid plans): pumps and nozzles with fuel prices, shift sheets with meter readings');
    expect(store.ar.description).toContain('\n• محطة الوقود (الخطط المدفوعة): ');
    expect(store['ku-arab'].description).toContain('\n• بەنزینخانە (پلانەکانی بە پارە): ');
    expect(store['en-us'].features).toContain('Units with conversions (carton, box, strip), batches and expiry dates with earliest-expiry-first selling, a pharmacy pack and a petrol station (paid plans)');
    expect(store.ar.features.some((f) => f.endsWith('وحزمة الصيدلية ومحطة الوقود (الخطط المدفوعة)'))).toBe(true);
    expect(store['ku-arab'].features.some((f) => f.endsWith('دەرمانخانە و بەنزینخانە (پلانەکانی بە پارە)'))).toBe(true);
    for (const lang of LANGS) {
      expect(store[lang].features.length, lang).toBeLessThanOrEqual(20);
      for (const feature of store[lang].features) expect(feature.length, lang).toBeLessThanOrEqual(200);
      expect(store[lang].description.length, lang).toBeLessThanOrEqual(10_000);
    }
  });
});

describe('the release notes of 2.0.0 (kept as shipped: the new till, gold, wholesale, clothing and the market extras; schema 22)', () => {
  const version = '2.0.0';
  const notes = read(`apps/desktop/release-notes/${version}.md`);
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';
  const before = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n### ')[0]!;
  const store = (JSON.parse(read('apps/desktop/release-notes/store-2.0.0.json')) as { // the Store's "What's new" of 2.0.0, as submitted
    listings: Record<'en-us' | 'ar' | 'ku-arab', { releaseNotes: string }>;
  }).listings;
  const LANGS = ['en-us', 'ar', 'ku-arab'] as const;
  const lines = (lang: (typeof LANGS)[number]) => store[lang].releaseNotes.split('\n');

  it('keeps the notes file of 2.0.0, with Arabic, English and Kurdish', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) expect(notes, lang).toMatch(new RegExp(`^::: ${lang}\\n[\\s\\S]+?^:::$`, 'm'));
  });

  it('has the same sections in each language, Before you update first', () => {
    const heads = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => l.startsWith('### '));
    expect(heads('en')).toEqual(['### Before you update', '### Licences from 0.1.8', '### New', '### Changed']);
    expect(heads('ar')).toEqual(['### قبل التحديث', '### تراخيص الإصدار 0.1.8', '### الجديد', '### ما تغيّر']);
    expect(heads('ku')).toEqual(['### پێش نوێکردنەوە', '### مۆڵەتەکانی وەشانی 0.1.8', '### نوێ', '### گۆڕاوەکان']);
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
  });

  it('says first that the company file goes to schema 22, to back up and to update the office server PC with every PC', () => {
    const db = read('packages/server/src/db.ts');
    expect(db).toMatch(/\{ sql: V18, mysql: \{ tables: true, steps: \(\) => V18_MYSQL_STEPS \} \},\n {2}\{ sql: V19, mysql: \{ tables: true, steps: \(\) => V19_MYSQL_STEPS \}, data: keepFeatureAccounts \},?\n( {2}\{ sql: V20, mysql: 'tables' \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V21, mysql: \{ tables: true, steps: \(\) => V21_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V22, mysql: \{ tables: true, steps: \(\) => V22_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V23, mysql: \{ tables: true, steps: \(\) => V23_MYSQL_STEPS \} \},?\n( {2}\/\/ .*\n)?( {2}\{ sql: V24, mysql: \{ tables: true, steps: \(\) => V24_MYSQL_STEPS \} \}\n)?)?)?)?)?\];/);
    expect(db).toContain('-before-update-v');
    expect(before('en')).toContain('**The company file is upgraded to a new version (22) the first time 2.0.0 opens it.** Take a backup first (**Settings → Backups**)');
    expect(before('en')).toContain('Qasa ERP 1.6.0 and earlier cannot open a file that 2.0.0 has upgraded');
    expect(before('en')).toContain('On the office network, update the office server PC and every PC that connects to it together.');
    expect(before('en')).toContain('A Microsoft Store copy opens these books only once the Store has 2.0.0.');
    expect(before('ar')).toContain('**يُرقّى ملف الشركة إلى إصدار جديد (22) أول مرة يفتحه فيها الإصدار 2.0.0.**');
    expect(before('ar')).toContain('حاسوب خادم المكتب');
    expect(before('ku')).toContain('**فایلی کۆمپانیا یەکەم جار کە 2.0.0 دەیکاتەوە بۆ وەشانێکی نوێ (22) بەرز دەکرێتەوە.**');
    expect(before('ku')).toContain('کۆمپیوتەری سێرڤەری نووسینگە');
  });

  it('names the business types and the till settings in the words of the app', () => {
    const i18n = ['apps/web/src/i18n.ts', ...['gold.ts', 'wholesale.ts', 'clothing.ts', 'biztype.ts', 'ux-fix.ts'].map((f) => `apps/web/src/i18n/${f}`)]
      .filter((f) => existsSync(join(root, f))).map(read).join('\n');
    expect(i18n).toContain("ux_tillsSection: ['الصناديق وقواعد نقطة البيع', 'Tills and till rules', 'سندووقەکان و یاساکانی خاڵی فرۆشتن']");
    expect(section('en')).toContain('**Settings → Tills and till rules**');
    expect(section('ar')).toContain('**الإعدادات ← الصناديق وقواعد نقطة البيع**');
    expect(section('ku')).toContain('**ڕێکخستنەکان ← سندووقەکان و یاساکانی خاڵی فرۆشتن**');
    for (const [lang, words] of [['en', ['Gold and jewellery', 'Wholesale and distribution', 'Clothing and shoes']], ['ar', ['الذهب والمجوهرات', 'الجملة والتوزيع', 'الملابس والأحذية']], ['ku', ['زێڕ و خشڵ', 'جوملە و دابەشکردن', 'جل و پێڵاو']]] as const) {
      for (const word of words) expect(section(lang), `${lang} ${word}`).toContain(word);
    }
  });

  it('still tells the holders of 0.1.8 licences to connect once in the first month, in the words of 1.5.2', () => {
    const earlier = read('apps/desktop/release-notes/1.5.2.md');
    const part = (text: string, lang: string, heading: string) => new RegExp(`^::: ${lang}\\n[\\s\\S]*?(### ${heading}\\n[^\\n]+\\n)`, 'm').exec(text)?.[1];
    for (const [lang, heading] of [['en', 'Licences from 0.1.8'], ['ar', 'تراخيص الإصدار 0.1.8'], ['ku', 'مۆڵەتەکانی وەشانی 0.1.8']] as const) {
      expect(part(notes, lang, heading), lang).toBeTruthy();
      expect(part(notes, lang, heading), lang).toBe(part(earlier, lang, heading));
    }
  });

  it('writes Kurdish with no tatweel and no Arabic letters, and English with one apostrophe', () => {
    const ku = section('ku') + store['ku-arab'].releaseNotes;
    expect(ku).not.toContain('ـ');
    expect(ku).not.toMatch(/[ىيك]/);
    expect(notes + store['en-us'].releaseNotes).not.toMatch(/\w'[\w\s]/);
  });

  it('names 2.0.0 first in the Store "What\'s new" with its Before you update, within 1500 characters', () => {
    expect(lines('en-us')[0]).toBe('Qasa ERP 2.0.0.');
    expect(lines('ar')[0]).toBe('قاصة ERP 2.0.0.');
    expect(lines('ku-arab')[0]).toBe('قاسە ERP 2.0.0.');
    for (const lang of LANGS) {
      expect(store[lang].releaseNotes.length, lang).toBeLessThanOrEqual(1500);
      expect(store[lang].releaseNotes, lang).not.toMatch(/\{\{|\}\}|0\.1\.8/);
    }
    expect(lines('en-us')[1]).toMatch(/^Before you update: the company file is upgraded to version 22 the first time 2\.0\.0 opens it, /);
    expect(lines('ar')[1]).toMatch(/^قبل التحديث: يُرقّى ملف الشركة إلى الإصدار 22 /);
    expect(lines('ku-arab')[1]).toMatch(/^پێش نوێکردنەوە: فایلی کۆمپانیا /);
  });

  // the third review of 2.0.0: the notes called new features changes ("now 6 digits", "paired again"), and left out
  // what an owner must know before updating
  it('presents supervisor PINs and paired customer screens as new, never as something to redo', () => {
    const all = [notes, ...LANGS.map((l) => store[l].releaseNotes)].join('\n');
    expect(all).not.toMatch(/are now 6 digits|4-digit PIN|paired again|must be paired|which now expires/);
    expect(all).not.toMatch(/صار 6 أرقام|ذو 4 أرقام|مرة أخرى برمز جديد|ئێستا 6 ژمارەیە|پینی 4 ژمارەیی|جارێکی تر بە کۆدێکی نوێ/);
    const fresh = (lang: 'ar' | 'en' | 'ku', heading: string) => section(lang).split(`### ${heading}\n`)[1]!.split('\n### ')[0]!;
    expect(fresh('en', 'New')).toContain('A PIN is each supervisor’s own, 6 to 8 digits.');
    expect(fresh('en', 'New')).toContain('paired with a till by a 6-digit code from Settings. A code works once, for ten minutes.');
    expect(fresh('ar', 'الجديد')).toContain('من 6 إلى 8 أرقام');
    expect(fresh('ku', 'نوێ')).toContain('لە 6 تا 8 ژمارە');
    // as the server has them (till-rules.ts)
    const rules = read('packages/server/src/till-rules.ts');
    expect(rules).toContain('const NEW_PIN = /^\\d{6,8}$/;');
    expect(rules).toContain('const CODE_MS = 10 * 60 * 1000;');
  });

  it('says before the update: a server database is upgraded in place, waiting sales go first, the update installs on closing, and a company past the limit opens to be viewed', () => {
    const bullets = (lang: 'ar' | 'en' | 'ku') => before(lang).split('\n').filter((l) => l.startsWith('- '));
    for (const lang of ['ar', 'en', 'ku'] as const) expect(bullets(lang), lang).toHaveLength(5);
    expect(bullets('en')[1]).toMatch(/^- \*\*Books on your own MariaDB or MySQL server are upgraded in place, on the server itself\.\*\* No copy is kept beside them as for a company file, so back up that database first\. Then update the office server PC and every PC that connects to it together/);
    // sales a till kept while cut off are sent before the update: a card sale among them is refused by 2.0.0
    expect(bullets('en')[2]).toMatch(/^- \*\*Send what is waiting first\.\*\* If a till kept sales while the office server could not be reached, open \*\*Waiting to send\*\* on that PC and let them all be sent before you update\. Card, FIB, ZainCash and Qi at the till are switched off in 2\.0\.0 for now, so a card sale still waiting after the update is refused/);
    expect(bullets('ar')[2]).toContain('**ما ينتظر الإرسال**');
    expect(bullets('ku')[2]).toContain('**چاوەڕێی ناردن**');
    expect(read('apps/web/src/i18n/outbox.ts')).toContain("ob_title: ['ما ينتظر الإرسال', 'Waiting to send', 'چاوەڕێی ناردن']");
    expect(read('packages/core/src/till-payments.ts')).toContain('export const TILL_CARD_PAYMENTS = false as boolean;');
    expect(bullets('en')[3]).toMatch(/^- \*\*The update installs when Qasa ERP is closed\.\*\*/);
    expect(bullets('en')[3]).toContain('“Restart to update”');
    expect(read('apps/desktop/src/main.ts')).toContain('autoUpdater.autoInstallOnAppQuit = true;');
    expect(read('apps/desktop/src/texts.ts')).toContain('Click “Restart to update” in the bar at the top of the window, or it installs when you close the app.');
    expect(bullets('en')[4]).toMatch(/^- \*\*More companies than your plan allows:\*\* every company still opens\. One beyond the plan’s limit opens to be viewed only/);
    expect(bullets('en')[4]).toContain('**Plans and licence**');
    expect(bullets('ar')[1]).toContain('تُرقّى في مكانها');
    expect(bullets('ar')[4]).toContain('للعرض فقط');
    expect(bullets('ar')[4]).toContain('**الخطط والترخيص**');
    expect(bullets('ku')[1]).toContain('لە شوێنی خۆیان');
    expect(bullets('ku')[4]).toContain('تەنها بۆ بینین');
    expect(bullets('ku')[4]).toContain('**پلان و مۆڵەت**');
    // the app's own words for the bar's link and for "view only" (i18n/companies.ts), and what the server does
    const words = read('apps/web/src/i18n/companies.ts');
    expect(words).toContain("co_viewOnlyPlans: ['الخطط والترخيص', 'Plans and licence', 'پلان و مۆڵەت']");
    expect(words).toContain("co_waiting: ['للعرض فقط', 'View only', 'تەنها بۆ بینین']");
    expect(read('apps/desktop/src/server-process.ts')).toContain('configureViewOnly(viewOnly)');
    expect(read('apps/desktop/src/server-process.ts')).not.toMatch(/relaunch[^\n]*MAIN_COMPANY/);
  });

  it('keeps the Store listing true: a company past the limit is still viewed, in the description and in "What\'s new"', () => {
    const full = (JSON.parse(read('apps/desktop/store-listing.json')) as { listings: Record<(typeof LANGS)[number], { description: string }> }).listings;
    expect(full['en-us'].description).toContain('All your data stays: records made during the month remain and can be viewed');
    expect(full['en-us'].description).toContain('those beyond the limit open to be viewed only (view, print and back up), and nothing in them is hidden or deleted.');
    expect(full.ar.description).toContain('تُفتح للعرض فقط');
    expect(full['ku-arab'].description).toContain('تەنها بۆ بینین دەکرێنەوە');
    expect(store['en-us'].releaseNotes).toContain('a company beyond your plan’s limit still opens, to be viewed only');
    expect(store.ar.releaseNotes).toContain('للعرض فقط');
    expect(store['ku-arab'].releaseNotes).toContain('تەنها بۆ بینین');
    for (const lang of LANGS) {
      expect(store[lang].releaseNotes, lang).toMatch(/MariaDB/);
      expect(store[lang].releaseNotes, lang).toMatch(/Starter.*Pro.*Business/);
      expect(full[lang].description.length, lang).toBeLessThanOrEqual(10_000);
    }
  });

  it('says which of the new features need a paid plan, as the plans have them', () => {
    const plans = read('packages/core/src/plans.ts');
    const starter = /const STARTER_FEATURES: readonly Feature\[\] = \[([^\]]+)\]/.exec(plans)?.[1] ?? '';
    // the Free plan has no paid feature at all
    expect(plans).toContain("free: { id: 'free', limits: { companies: 1, users: 1, warehouses: 1 }, features: [] }");
    for (const feature of ['multiTill', 'promotions', 'consignment', 'delivery', 'priceChecker', 'goldShop', 'wholesale', 'clothingShop']) expect(starter, feature).toContain(`'${feature}'`);
    expect(section('en')).toContain('- **Which plan:** the new till with its rules, gift vouchers, debt reminders and daily-delivery suppliers are on every plan. More than one till, offers, goods on consignment, delivery orders, price checker screens, and the Gold and jewellery, Wholesale and distribution, and Clothing and shoes business types need Starter, Pro or Business; the free first month has them all.');
    expect(section('ar')).toMatch(/- \*\*أي خطة:\*\* [^\n]*تحتاج Starter أو Pro أو Business/);
    expect(section('ku')).toMatch(/- \*\*کام پلان:\*\* [^\n]*پێویستیان بە Starter، Pro یان Business هەیە/);
    // what the notes call free has no plan check of its own on the server
    for (const file of ['gift-vouchers.ts', 'till-rules.ts', 'debt-reminders.ts', 'daily-suppliers.ts']) expect(read(`packages/server/src/${file}`), file).not.toContain("'plan_limit'");
  });

  it('describes the Windows Hello reset as the server enforces it, and uses the app\'s words (gift vouchers, a 1366×768 screen, suppliers in gold)', () => {
    expect(section('en')).toContain('- **Resetting the admin password with Windows Hello:** an admin can now choose, in **Settings → Users**, the one Windows account on this PC that may do it; every other Windows account is then refused, a Windows administrator too. Until an account is chosen, only a member of this PC’s Administrators group can do it.');
    expect(section('en')).not.toMatch(/or for a Windows administrator/);
    expect(section('ar')).toContain('حتى مدير Windows');
    expect(section('ku')).toContain('بەڕێوەبەری Windows یش');
    // auth.ts: bound → that account's SID only; none bound → a Windows administrator only
    expect(read('packages/server/src/auth.ts')).toContain('(bound ? sid !== bound.sid : input.windowsAdmin !== true)');
    const all = [notes, ...LANGS.map((l) => store[l].releaseNotes)].join('\n');
    expect(all).not.toMatch(/بطاقات الهدايا|کارتی دیاری|تسع شاشة|دابینکەری زێڕ،/);
    expect(section('ar')).toContain('شاشة واحدة تناسب شاشة 1366×768');
    expect(section('ar')).toContain('قسائم الهدايا');
    expect(section('ku')).toContain('کوپۆنی دیاری');
    expect(section('ku')).toContain('ئەو دابینکەرانەی قەرزەکەیان بە زێڕە');
    expect(read('apps/web/src/i18n/day-close.ts')).toContain("dc_m_voucher: ['قسائم الهدايا', 'Gift vouchers', 'کوپۆنی دیاری']");
  });

  // the "Verify the review fixes" report, finding 10: what the last fixes changed at the till is in the notes, as the server has it
  it('says what changed at the till: cards off, the day\'s dollar rate, the PIN locks, no cancel after the shift closed, invoice-screen cash in the shift, the new approvals', () => {
    const changed = (lang: 'ar' | 'en' | 'ku', heading: string) => section(lang).split(`### ${heading}\n`)[1]!.split('\n### ')[0]!.split('\n').filter((l) => l.startsWith('- '));
    const en = changed('en', 'Changed');
    expect(en[0]).toBe('- **Card, FIB, ZainCash and Qi at the till are switched off for now.** The till takes cash and credit (on the customer’s account).');
    expect(en[1]).toBe('- **Dollars at the till follow the day’s rate:** today’s rate on the **Dollar rate** page, or the company’s rate when today has none. An admin enters today’s rate there each morning before the tills open, so that the tills are held to it. A rate within 3% of it is taken as typed, one up to 15% away needs a supervisor’s PIN, and one further away is refused. The till shows the day’s rate. A sale a till kept while it could not reach the office server is held to the rate of the day it was sold and to today’s: within 3% of both it is taken, and any other waits in **Waiting to send** for a supervisor.');
    expect(en[2]).toBe('- **A cash sale made at a till is not cancelled once its shift is closed:** its money was counted with that shift. Take the goods back with a return. A cash return that shift paid is not cancelled after it closed either.');
    expect(en[3]).toBe('- **Cash taken on the invoice screens into a till’s safe counts in that till’s shift,** and paying it back out of that safe can ask for a supervisor’s PIN, typed on the invoice screen.');
    for (const [lang, heading, words] of [['ar', 'ما تغيّر', ['متوقف حالياً', '**سعر الدولار**', 'بعد إغلاق ورديته', 'شاشات الفواتير']], ['ku', 'گۆڕاوەکان', ['بۆ ئێستا ڕاگیراوە', '**نرخی دۆلار**', 'دوای داخستنی شەفتەکەی', 'شاشەکانی پسوولەوە']]] as const) {
      const list = changed(lang, heading);
      words.forEach((w, i) => expect(list[i], `${lang} ${w}`).toContain(w));
      for (const l of list.slice(1, 2)) { expect(l).toContain('3%'); expect(l).toContain('15%'); }
    }
    // as the server has them
    const settings = read('packages/server/src/till-settings.ts');
    expect(settings).toContain('export const RATE_FREE = 0.03;');
    expect(settings).toContain('export const RATE_BAND = 0.15;');
    expect(settings).toMatch(/SELECT rate_x100 FROM fx_rates WHERE date = \?/);
    expect(read('apps/web/src/i18n/fx.ts')).toContain("fx_title: ['سعر الدولار', 'Dollar rate', 'نرخی دۆلار']");
    expect(read('packages/server/src/invoices.ts')).toContain("throw conflict('pos_sale_shift_closed')");
    expect(read('packages/server/src/till-rules.ts')).toContain("path: '/api/refund-approvals'");
    // the supervisor's bullet: the new approvals, and the locks as they are counted
    const sup = (lang: 'ar' | 'en' | 'ku', heading: string) => changed(lang, heading)[1]!;
    expect(sup('en', 'New')).toBe('- **Supervisor approval at the till:** refunds, voids, a price below the list price, discounts beyond the limit, credit over a customer’s limit and opening the drawer with no sale can ask for a supervisor’s PIN. A PIN is each supervisor’s own, 6 to 8 digits. Each cashier has one open shift at a time. Five wrong PINs within fifteen minutes lock that cashier’s approvals for fifteen minutes. With sign-in on, fifteen in one day lock them until the next day (with sign-in off the count is the till’s, and no till stops for a day); an admin can unlock them in **Settings → Tills and till rules**.');
    expect(sup('ar', 'الجديد')).toContain('بسعر أقل من سعر القائمة');
    expect(sup('ar', 'الجديد')).toContain('فوق حد الزبون');
    expect(sup('ar', 'الجديد')).toContain('فك القفل');
    expect(sup('ku', 'نوێ')).toContain('کەمتر لە نرخی لیست');
    expect(sup('ku', 'نوێ')).toContain('سەرووی سنووری کڕیار');
    expect(sup('ku', 'نوێ')).toContain('قفڵەکە بکاتەوە');
    const rules = read('packages/server/src/till-rules.ts');
    for (const line of ['const LOCK_AFTER = 5;', 'const LOCK_MS = 15 * 60 * 1000;', 'const DAY_LOCK_AFTER = 15;', "path: '/api/pos/pin-unlock'"]) expect(rules, line).toContain(line);
    // round four of the review, finding 10: the day's lock is a signed-in cashier's (as the server counts it), an
    // admin is told to enter today's rate on the rate board, a kept sale's rate is held to its day and to today, and
    // a cash return a closed shift paid is not cancelled; in the three languages
    expect(rules).toContain('if (signedIn && mine.day_on === today && mine.day_n >= DAY_LOCK_AFTER) {');
    expect(sup('ar', 'الجديد')).toContain('وعند تفعيل تسجيل الدخول، خمسة عشر رمزاً خاطئاً في يوم واحد توقفها حتى اليوم التالي');
    expect(sup('ku', 'نوێ')).toContain('کاتێک چوونەژوورەوە چالاکە، پازدە پینی هەڵە لە یەک ڕۆژدا تا ڕۆژی دواتر');
    expect(changed('ar', 'ما تغيّر')[1]).toContain('يُدخل مدير النظام سعر اليوم هناك كل صباح قبل فتح الصناديق');
    expect(changed('ku', 'گۆڕاوەکان')[1]).toContain('بەڕێوەبەری سیستەم هەموو بەیانییەک پێش کردنەوەی سندووقەکان نرخی ئەمڕۆ لەوێ دادەنێت');
    expect(changed('ar', 'ما تغيّر')[1]).toContain('**ما ينتظر الإرسال**');
    expect(changed('ku', 'گۆڕاوەکان')[1]).toContain('**چاوەڕێی ناردن**');
    expect(changed('ar', 'ما تغيّر')[2]).toContain('المرتجع النقدي الذي دفعته تلك الوردية لا يُلغى بعد إغلاقها');
    expect(changed('ku', 'گۆڕاوەکان')[2]).toContain('دوای داخستنی هەڵناوەشێتەوە');
    expect(read('packages/server/src/pos.ts')).toContain("return now === 'ok' && rateStanding(rateX100, dayRate) === 'ok' ? 'ok' : 'approve';");
    expect(read('packages/server/src/invoices.ts')).toContain("throw conflict('pos_return_shift_closed')");
    expect(store['en-us'].releaseNotes).toContain('an admin enters today’s rate on the Dollar rate page each morning');
    expect(store.ar.releaseNotes).toContain('يُدخل مدير النظام سعر اليوم في صفحة سعر الدولار كل صباح');
    expect(store['ku-arab'].releaseNotes).toContain('نرخی ئەمڕۆ لە پەڕەی نرخی دۆلار دادەنێت');
    // (the Store shows at most 1,500 characters of what is new)
    for (const lang of LANGS) expect(store[lang].releaseNotes.length, lang).toBeLessThanOrEqual(1500);
    const all = [notes, ...LANGS.map((l) => store[l].releaseNotes)].join('\n');
    expect(all).not.toMatch(/for a while\.|مدة من الوقت|بۆ ماوەیەک ڕەزامەندییەکانی/);
    // the Store text says the two an owner must know before the update
    expect(store['en-us'].releaseNotes).toContain('Send any sales a till kept while offline before you update: card, FIB, ZainCash and Qi at the till are off for now.');
    expect(store['en-us'].releaseNotes).toContain('Dollars at the till follow the day’s rate (beyond 3% a supervisor approves, beyond 15% it is refused)');
    for (const lang of LANGS) { expect(store[lang].releaseNotes, lang).toContain('ZainCash'); expect(store[lang].releaseNotes, lang).toContain('15%'); }
  });

  it('a beta of 2.0.0 has notes of its own: what joining means, what to test, what is known, and the 2.0.0 news as they are', () => {
    // (the last one, beta.6: 2.0.0 is the same code)
    const beta = read('apps/desktop/release-notes/2.0.0-beta.6.md');
    const part = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(beta)?.[1] ?? '';
    const heads = (lang: 'ar' | 'en' | 'ku') => part(lang).split('\n').filter((l) => l.startsWith('### '));
    expect(heads('en')).toEqual(['### Before you join the beta', '### What to test', '### Known in this beta', '### New', '### Changed']);
    expect(heads('ar')).toHaveLength(5);
    expect(heads('ku')).toHaveLength(5);
    const shape = (lang: 'ar' | 'en' | 'ku') => part(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
    // first: a backup, no way back to the stable version with the same books, and every PC of the company together
    const first = (lang: 'ar' | 'en' | 'ku') => part(lang).split('\n### ')[0]!;
    expect(first('en')).toContain('take a backup before you update (**Settings → Backups**)');
    expect(first('en')).toContain('**There is no way back to 1.6.0 with the same books.** The company file is upgraded to a new version (22)');
    expect(first('en')).toContain('every PC of the same company must be on the beta');
    expect(first('en')).toContain('**A Microsoft Store copy cannot join the beta.**');
    expect(first('ar')).toContain('**الإعدادات ← النسخ الاحتياطية**');
    expect(first('ar')).toContain('(22)');
    expect(first('ku')).toContain('**ڕێکخستنەکان ← باکئەپەکان**');
    expect(first('ku')).toContain('(22)');
    // the news are the 2.0.0 notes' own New and Changed, word for word, so the two never tell different stories
    for (const lang of ['ar', 'en', 'ku'] as const) {
      const news = section(lang).slice(section(lang).indexOf(heads(lang)[3]!)).trimEnd();
      expect(news.length, lang).toBeGreaterThan(500);
      expect(part(lang).trimEnd().endsWith(news), lang).toBe(true);
    }
    // the header says who gets it; nothing promises the Store or the website link
    expect(beta.split('::: en')[0]).toContain('only copies that joined the beta (**Settings → Updates → Join the beta**)');
    expect(beta.split('::: en')[0]).not.toMatch(/Microsoft Store\]|qasaerp\.com\/en\/#download/);
    expect(read('apps/web/src/i18n/updates.ts')).toContain("up_beta: ['الانضمام إلى النسخ التجريبية', 'Join the beta', 'بەشداربوون لە وەشانە تاقیکارییەکان']");
  });

  it('has a release day in docs/releasing.md', () => {
    expect(read('docs/releasing.md')).toContain('## Release day for 2.0.0 ');
    expect(read('docs/releasing.md')).toContain('It **upgrades the company file to schema 22**');
  });
});

describe('the release notes of 2.0.1 (kept as shipped: the header on every paper, orders that hold their items, local days; no change to the company file)', () => {
  const notes = read('apps/desktop/release-notes/2.0.1.md');
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';
  const store = (JSON.parse(read('apps/desktop/release-notes/store-2.0.1.json')) as { listings: Record<'en-us' | 'ar' | 'ku-arab', { releaseNotes: string }> }).listings;
  const LANGS = ['en-us', 'ar', 'ku-arab'] as const;

  it('has the same sections and bullets in each language', () => {
    expect(section('en').split('\n').filter((l) => l.startsWith('### '))).toEqual(['### Licences from 0.1.8', '### New', '### Changed', '### Fixed']);
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
  });

  it('opens the same company file as 2.0.0, as the notes say: the schema stays 22', () => {
    expect(notes).toContain('2.0.0 and 2.0.1 open the same file');
  });

  it('names 2.0.1 first in the Store "What\'s new", with what to know when coming from 1.6.0, within 1500 characters', () => {
    expect(LANGS.map((l) => store[l].releaseNotes.split('\n')[0])).toEqual(['Qasa ERP 2.0.1.', 'قاصة ERP 2.0.1.', 'قاسە ERP 2.0.1.']);
    for (const lang of LANGS) {
      const text = store[lang].releaseNotes;
      expect(text.length, lang).toBeLessThanOrEqual(1500);
      for (const word of ['1.6.0', '22', 'MariaDB', 'Starter', '2.0.0']) expect(text, `${lang} ${word}`).toContain(word);
      expect(text.split('\n'), lang).toHaveLength(5);
    }
  });

  it('writes Kurdish with no tatweel and no Arabic letters, and English with one apostrophe', () => {
    const ku = section('ku') + store['ku-arab'].releaseNotes;
    expect(ku).not.toMatch(/[ـىيك]/);
    expect(notes + store['en-us'].releaseNotes).not.toMatch(/\w'[\w\s]/);
  });

  it('has a release day in docs/releasing.md', () => {
    expect(read('docs/releasing.md')).toContain('## Release day for 2.0.1 ');
  });
});

describe('the release notes of 2.0.2 (kept as shipped: the till, papers in the customer\'s language, searches, plan messages; no change to the company file)', () => {
  const notes = read('apps/desktop/release-notes/2.0.2.md');
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';
  const store = (JSON.parse(read('apps/desktop/release-notes/store-2.0.2.json')) as { listings: Record<'en-us' | 'ar' | 'ku-arab', { releaseNotes: string }> }).listings;
  const LANGS = ['en-us', 'ar', 'ku-arab'] as const;

  it('has the same sections and bullets in each language', () => {
    expect(section('en').split('\n').filter((l) => l.startsWith('### '))).toEqual(['### Licences from 0.1.8', '### New', '### Changed', '### Fixed']);
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
  });

  it('opens the same company file as 2.0.0 and 2.0.1, as the notes say: the schema stays 22', () => {
    expect(notes).toContain('2.0.0, 2.0.1 and 2.0.2 open the same file');
  });

  it('names 2.0.2 first in the Store "What\'s new", with what to know when coming from 1.6.0, within 1500 characters', () => {
    expect(LANGS.map((l) => store[l].releaseNotes.split('\n')[0])).toEqual(['Qasa ERP 2.0.2.', 'قاصة ERP 2.0.2.', 'قاسە ERP 2.0.2.']);
    for (const lang of LANGS) {
      const text = store[lang].releaseNotes;
      expect(text.length, lang).toBeLessThanOrEqual(1500);
      for (const word of ['1.6.0', '22', 'MariaDB', 'Starter', '165,000']) expect(text, `${lang} ${word}`).toContain(word);
      expect(text.split('\n'), lang).toHaveLength(5);
    }
  });

  it('writes Kurdish with no tatweel and no Arabic letters, and English with one apostrophe', () => {
    const ku = section('ku') + store['ku-arab'].releaseNotes;
    expect(ku).not.toMatch(/[ـىيك]/);
    expect(notes + store['en-us'].releaseNotes).not.toMatch(/\w'[\w\s]/);
  });

  it('has a release day in docs/releasing.md', () => {
    expect(read('docs/releasing.md')).toContain('## Release day for 2.0.2 ');
  });
});

describe('the release notes of 2.0.3 (kept as shipped: the Free plan\'s registration, the calm look, 3D and item pictures, many items and tills; no change to the company file)', () => {
  const notes = read('apps/desktop/release-notes/2.0.3.md');
  const section = (lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';
  type Listing = Record<'en-us' | 'ar' | 'ku-arab', { description: string; features: string[]; releaseNotes: string }>;
  const listing = JSON.parse(read('apps/desktop/release-notes/store-2.0.3.json')) as { certificationNotes: string; listings: Listing };
  const store = listing.listings;
  const LANGS = ['en-us', 'ar', 'ku-arab'] as const;
  /** the sections of the notes: first what a company coming from before 2.0.0 has to do, then what a person on the Free plan has to know */
  const parts = (lang: 'ar' | 'en' | 'ku') => section(lang).split(/^(?=### )/m);
  const before2 = (lang: 'ar' | 'en' | 'ku') => parts(lang)[0]!;
  const first = (lang: 'ar' | 'en' | 'ku') => parts(lang)[1]!;

  it('has the same sections and bullets in each language: coming from an old version first, then the Free plan', () => {
    expect(section('en').split('\n').filter((l) => l.startsWith('### '))).toEqual(['### If you come from a version before 2.0.0', '### If you use the Free plan', '### Licences from 0.1.8', '### New', '### Changed', '### Fixed']);
    const shape = (lang: 'ar' | 'en' | 'ku') => section(lang).split('\n').filter((l) => /^(### |- )/.test(l)).map((l) => l.slice(0, 2)).join('');
    expect(shape('ar')).toBe(shape('en'));
    expect(shape('ku')).toBe(shape('en'));
    // the website's changelog reads headings and items only: any other line between the fences stops it
    for (const lang of ['ar', 'en', 'ku'] as const) for (const line of section(lang).split('\n')) expect(line, lang).toMatch(/^(### \S.*|- \S.*|)$/);
    // the small window of the app: a third of what 2.0.0 had to say
    for (const lang of ['ar', 'en', 'ku'] as const) expect(section(lang).length, lang).toBeLessThan(4_000);
  });

  it('tells a company from before 2.0.0 first what the update does and in which order to update, in the words of the screens', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) {
      expect(before2(lang).split('\n').filter((l) => l.startsWith('- ')), lang).toHaveLength(4);
      for (const word of ['2.0.0', '1.5.1', 'MariaDB', 'MySQL']) expect(before2(lang), `${lang} ${word}`).toContain(word);
    }
    // before the first section, for the readers on GitHub: the file is the same only from 2.0.0 on
    expect(notes).toContain('From 2.0.0 on the company file stays as it is: 2.0.0, 2.0.1, 2.0.2 and 2.0.3 open the same file. The file of an older version is upgraded');
    // waiting sales go before the backup, so that the backup has them too; the office server PC goes before the others
    expect(before2('en')).toMatch(/Waiting to send\*\*\), then make a backup \(\*\*Settings → Backups\*\*/);
    expect(before2('en')).toContain('update the office server PC first, then every other PC the same day, in a quiet hour.');
    const words: [string, string, string[]][] = [
      ['apps/web/src/i18n/outbox.ts', 'ob_title', ['ما ينتظر الإرسال', 'Waiting to send', 'چاوەڕێی ناردن']],
      ['apps/web/src/i18n.ts', 'role_pos', ['نقطة البيع (الكاشير)', 'Point of sale', 'خاڵی فرۆشتن (کاشێر)']],
      ['apps/web/src/i18n.ts', 'users', ['المستخدمون', 'Users', 'بەکارهێنەران']]
    ];
    for (const [file, key, said] of words) {
      expect(read(file)).toContain(`${key}: ['${said.join("', '")}']`);
      (['ar', 'en', 'ku'] as const).forEach((lang, i) => expect(before2(lang), `${lang} ${key}`).toContain(said[i]!));
    }
    // nobody gets the till role by an update (1.5.2), so the notes promise only that an admin is shown who lacks it
    expect(before2('en')).toContain('shows an admin which users sold at the till lately and don’t have the role yet.');
    expect(before2('en')).not.toMatch(/gets the role|automatically|by itself/);
    // an office PC on an old version has its own line under New
    expect(parts('en')[3]).toContain('- **A PC on the office network with a version before 2.0.0** shows a bar until it is updated.');
    for (const lang of ['ar', 'en', 'ku'] as const) expect(parts(lang)[3]!.match(/2\.0\.0/g), lang).toHaveLength(1);
  });

  it('tells a Free company next what the app does: one free registration, 30 days for books that were there, view only after them, no licence asked', () => {
    const code = read('packages/server/src/free-registration.ts');
    expect(read('packages/server/src/activation.ts')).toContain('export const FREE_REGISTRATION_EXISTING_DAYS = 30;');
    expect(code).toContain("if (plan.hasLicenceKey && !plan.graceOnly) {");
    expect(first('en')).toContain('one free registration when its free first month is over');
    expect(first('en')).toContain('You have 30 days** from the first time this version opens on this PC');
    expect(first('en')).toContain('your books open to view, print, export and back up, but nothing new can be entered until you register. Nothing is deleted.');
    expect(first('en')).toContain('a PC with an activated Starter, Pro or Business licence is never asked');
    expect(first('ar')).toContain('أمامك 30 يوماً** من أول مرة');
    expect(first('ku')).toContain('30 ڕۆژت هەیە** لە یەکەم کردنەوەی ئەم وەشانەوە');
    for (const lang of ['ar', 'en', 'ku'] as const) for (const word of ['Google', 'my.qasaerp.com', 'Starter', 'Business']) expect(first(lang), `${lang} ${word}`).toContain(word);
    // in the words of the screens
    const plan = ['الخطة والترخيص', 'Plan & license', 'پلان و مۆڵەت'];
    const google = ['سجّل بحساب Google', 'Register with Google', 'بە هەژماری Google تۆمار بکە'];
    expect(read('apps/web/src/i18n.ts')).toContain(`planLicense: ['${plan.join("', '")}']`);
    expect(read('apps/web/src/i18n/free-registration.ts')).toContain(`fr_google: ['${google.join("', '")}']`);
    (['ar', 'en', 'ku'] as const).forEach((lang, i) => { for (const word of [plan[i], google[i]]) expect(first(lang), lang).toContain(`**${word}**`); });
  });

  it('names the pictures and their switches as the app has them: 3D on each PC, both online searches off at first', () => {
    const words: [string, string, string[]][] = [
      ['apps/web/src/i18n/settings-sections.ts', 'ss_sales', ['المبيعات ونقطة البيع', 'Sales and point of sale', 'فرۆشتن و خاڵی فرۆشتن']],
      ['apps/web/src/i18n/item-pictures.ts', 'mp_title', ['مواد بلا صورة', 'Items without a picture', 'کاڵای بێ وێنە']],
      ['apps/web/src/i18n/outbox.ts', 'ob_title', ['ما ينتظر الإرسال', 'Waiting to send', 'چاوەڕێی ناردن']]
    ];
    for (const [file, key, said] of words) {
      expect(read(file)).toContain(`${key}: ['${said.join("', '")}']`);
      (['ar', 'en', 'ku'] as const).forEach((lang, i) => expect(section(lang), `${lang} ${key}`).toContain(said[i]!));
    }
    // which pictures the search by name shows (packages/server/src/picture-library.ts)
    expect(read('packages/server/src/picture-library.ts')).toContain('CC0, the public domain, or CC BY of any version');
    for (const lang of ['ar', 'en', 'ku'] as const) for (const library of ['Wikimedia Commons', 'Openverse']) expect(section(lang), lang).toContain(library);
    expect(section('en')).toContain('Both searches are off until an admin turns them on in Settings.');
    expect(section('en')).toContain('Printed papers look as they did.');
  });

  it('names the reorder suggestions and their page as the app does, and counts what is on order, as the code does', () => {
    const texts = read('apps/web/src/i18n/purchasing.ts');
    const page = ['أوامر الشراء', 'Purchase orders', 'داواکارییەکانی کڕین'];
    const tab = ['اقتراحات إعادة الطلب', 'Reorder suggestions', 'پێشنیارەکانی داواکردنەوە'];
    for (const words of [page, tab]) expect(texts).toContain(`['${words.join("', '")}']`);
    (['ar', 'en', 'ku'] as const).forEach((lang, i) => {
      expect(section(lang), lang).toContain(`**${tab[i]}**`);
      expect(section(lang), lang).toContain(page[i]!);
      expect(store[LANGS[lang === 'en' ? 0 : lang === 'ar' ? 1 : 2]!].releaseNotes.toLowerCase(), lang).toContain(tab[i]!.toLowerCase());
    });
    expect(read('packages/server/src/purchasing.ts')).toContain('const suggest = target - onHand - coming;');
  });

  it('promises no single click in the notes: the registration is done with Google or an email account on the website', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) expect(first(lang), lang).not.toMatch(/one click|بضغطة|یەک کلیک/i);
    // what the website keeps, and that the registration belongs to one PC
    expect(first('en')).toContain('a free one is made, which keeps your name and email address. A new PC needs a registration of its own.');
    expect(first('ar')).toContain('يحفظ اسمك وبريدك الإلكتروني. والحاسوب الجديد يحتاج إلى تسجيل خاص به.');
    expect(first('ku')).toContain('یەکێکی بەخۆڕایی بە ناو و ئیمەیڵەکەت دروست دەکرێت. کۆمپیوتەری نوێ تۆمارکردنی خۆی دەوێت.');
  });

  it('marks what Free does not have in the Store features and description, as PLANS does, and what waits for the registration', () => {
    const plans = read('packages/core/src/plans.ts');
    expect(plans).toContain("free: { id: 'free', limits: { companies: 1, users: 1, warehouses: 1 }, features: [] }");
    const paid = { 'en-us': '(paid plans)', ar: '(الخطط المدفوعة)', 'ku-arab': '(پلانەکانی بە پارە)' } as const;
    const about = { 'en-us': [/several warehouses/i, /installment sales/i, /office network/i], ar: [/عدة مخازن/, /البيع بالتقسيط مع الكفيل/, /شبكة المكتب لعدة حواسيب/], 'ku-arab': [/چەند کۆگایەک/, /فرۆشتن بە قیست لەگەڵ/, /تۆڕی نووسینگە/] } as const;
    for (const lang of LANGS) {
      const { features, description } = store[lang];
      for (const re of about[lang]) {
        const said = features.filter((f) => re.test(f));
        expect(said.length, `${lang} ${re}`).toBeGreaterThan(0);
        for (const f of said) if (!f.includes('(Pro)')) expect(f, lang).toContain(paid[lang]);
        // in the description each line on it, before the part on the plans themselves
        for (const line of description.split('\n').slice(0, description.split('\n').findIndex((l) => l.startsWith('• Free:') || l.startsWith('• المجانية:') || l.startsWith('• بەخۆڕایی:'))).filter((l) => re.test(l))) expect(line, lang).toMatch(/\((?:paid plans|الخطط المدفوعة|پلانەکانی بە پارە|Starter|Pro)/);
      }
    }
    // collecting an installment is a change like any other: refused while the company is view only
    expect(read('packages/server/src/app.ts').split('VIEW_ONLY_ALLOWED: ReadonlySet<string> = new Set([')[1]!.split(']);')[0]).not.toMatch(/installment/i);
    expect(store['en-us'].description).toContain('once the PC is registered, payments on existing installment contracts can still be collected.');
    expect(store.ar.description).toContain('وبعد تسجيل الحاسوب يمكن الاستمرار في استلام أقساط العقود الموجودة.');
    expect(store['ku-arab'].description).toContain('دوای تۆمارکردنی کۆمپیوتەرەکە قیستی گرێبەستە هەبووەکان هێشتا وەردەگیرێن.');
  });

  it('keeps the 0.1.8 licence bullet word for word, so What\'s new shows it once', () => {
    const bullet = (text: string, lang: string) => new RegExp(`^::: ${lang}\\n[\\s\\S]*?^### [^\\n]*0\\.1\\.8\\n(- [^\\n]*)$`, 'm').exec(text)?.[1];
    for (const lang of ['ar', 'en', 'ku']) {
      expect(bullet(notes, lang), lang).toBeTruthy();
      expect(bullet(notes, lang), lang).toBe(bullet(read('apps/desktop/release-notes/2.0.2.md'), lang));
    }
  });

  it('opens the same company file as 2.0.0 to 2.0.2, as the notes say: the schema stays 22', () => {
    expect(notes).toContain('2.0.0, 2.0.1, 2.0.2 and 2.0.3 open the same file');
  });

  it('names 2.0.3 first in the Store "What\'s new", then the registration, with what to know when coming from 1.6.0, within 1500 characters', () => {
    expect(LANGS.map((l) => store[l].releaseNotes.split('\n')[0])).toEqual(['Qasa ERP 2.0.3.', 'قاصة ERP 2.0.3.', 'قاسە ERP 2.0.3.']);
    for (const lang of LANGS) {
      const text = store[lang].releaseNotes;
      expect(text.length, lang).toBeLessThanOrEqual(1500);
      for (const word of ['1.6.0', '22', 'MariaDB', 'Starter', '165,000', 'Wikimedia Commons', 'Openverse']) expect(text, `${lang} ${word}`).toContain(word);
      expect(text.split('\n'), lang).toHaveLength(5);
      expect(text.split('\n')[1], lang).toMatch(/Google.*30/);
    }
    // from before 2.0.0: no way back, waiting sales and a backup first, a database server's own backup (the sentences of 2.0.1, shorter)
    expect(store['en-us'].releaseNotes).toContain('the company file is upgraded to version 22 the first time it opens, and must not be used with an older version afterwards. First send any sales a till kept while offline and take a backup, then update every PC of the company together.');
    expect(store['en-us'].releaseNotes).toContain('are upgraded in place: back up that database first.');
    expect(store.ar.releaseNotes).toContain('يُرقّى ملف الشركة إلى الإصدار 22 أول مرة يُفتح فيها، ولا يجوز فتحه بعد ذلك بإصدار أقدم.');
    expect(store['ku-arab'].releaseNotes).toContain('فایلی کۆمپانیا یەکەم جار کە دەکرێتەوە بۆ وەشانی 22 بەرز دەبێتەوە، و دواتر نابێت بە وەشانی کۆنتر بکرێتەوە.');
    // the approved sentence, word for word
    expect(store['en-us'].releaseNotes.split('\n')[1]).toBe('New: after the free first month, the Free plan needs one free registration of the PC, with Google or with your email. If you were already on the Free plan, you have 30 days from the first time you open this version. If that time passes first, your books open to view, print and back up, but nothing new can be entered until you register. Nothing is deleted.');
  });

  it('says in the Store description, from its second line on, that the Free plan needs the registration, and every limit of that plan (policies 10.1.1, 10.2.4 and 10.8.4)', () => {
    const second = (lang: (typeof LANGS)[number]) => store[lang].description.split('\n\n')[1];
    expect(second('en-us')).toBe('After the free first month, the Free plan needs one free online registration of the PC at my.qasaerp.com, with your Google account or your email. Until you register, your books open to be viewed only.');
    expect(second('ar')).toBe('بعد الشهر الأول المجاني تحتاج الخطة المجانية إلى تسجيل الحاسوب مرة واحدة مجاناً عبر الإنترنت في my.qasaerp.com، بحساب Google أو ببريدك الإلكتروني. وإلى أن تسجّله تُفتح دفاترك للعرض فقط.');
    expect(second('ku-arab')).toBe('دوای مانگی یەکەمی بەخۆڕایی، پلانی بەخۆڕایی پێویستی بە یەک جار تۆمارکردنی بەخۆڕایی کۆمپیوتەرەکە هەیە بە ئینتەرنێت لە my.qasaerp.com، بە هەژماری Google یان بە ئیمەیڵ. تا تۆماری دەکەیت، دەفتەرەکانت تەنها بۆ بینین دەکرێنەوە.');
    // the Free plan: one company, user and warehouse (PLANS.free), one till ('multiTill' is a paid feature)
    expect(store['en-us'].description).toContain('• Free: one company, one user and one warehouse, with no time limit, after one free registration of the PC when the first month ends.');
    expect(store['en-us'].description).toContain('It has one till, and the features marked “paid plans” or named with Starter, Pro or Business are not in it.');
    expect(store.ar.description).toContain('وفيها صندوق واحد، ولا تشمل الميزات المذكور معها «الخطط المدفوعة» أو Starter أو Pro أو Business.');
    expect(store['ku-arab'].description).toContain('یەک سندووقی هەیە، و ئەو تایبەتمەندییانەی تێدا نییە کە «پلانەکانی بە پارە» یان Starter، Pro یان Business یان لەگەڵ نووسراوە.');
    expect(store['en-us'].description).toContain('until then the company opens to be viewed only: you can read, print and back up your books, but not enter anything new.');
    expect(store['en-us'].description).toContain('The registration keeps your name, your email and a code made from the PC, and we delete it when you ask: qasaerp.com/en/privacy');
    expect(store.ar.description).toContain('ونحذفه عند طلبك: qasaerp.com/privacy');
    expect(store['ku-arab'].description).toContain('qasaerp.com/ku/privacy');
    for (const lang of LANGS) {
      const l = store[lang];
      expect(l.description.length, lang).toBeLessThanOrEqual(10_000);
      expect(l.features.length, lang).toBeLessThanOrEqual(20);
      for (const f of l.features) expect(f.length, `${lang}: ${f}`).toBeLessThanOrEqual(200);
      // nothing left that says the app needs nothing from the internet on the Free plan
      expect(l.features.at(-1), lang).toMatch(/registration|يُسجَّل|تۆمارکردن/);
    }
    // the testers are told how to see it; their account is written in Partner Center only
    expect(listing.certificationNotes).toContain('No sign-in is needed for the first 30 days');
    expect(listing.certificationNotes).not.toContain('No sign-in is needed to test');
    expect(listing.certificationNotes).not.toMatch(/[\w.]+@[\w.]+|password:/i);
  });

  it('writes Kurdish with no tatweel and no Arabic letters, and English with one apostrophe', () => {
    const ku = section('ku') + store['ku-arab'].releaseNotes + store['ku-arab'].description.split('\n\n')[1];
    expect(ku).not.toMatch(/[ـىيك]/);
    expect(notes + store['en-us'].releaseNotes).not.toMatch(/\w'[\w\s]/);
  });

  it('has a release day in docs/releasing.md, in the order the registration needs, and with how to stop it', () => {
    const day = read('docs/releasing.md').split(/^(?=## )/m).find((d) => d.startsWith('## Release day for 2.0.3 ')) ?? '';
    const steps = [...day.matchAll(/^\d\. \*\*(.*?)\*\*/gm)].map((m) => m[1]);
    expect(steps).toEqual(['The website and its legal texts.', 'The portal', 'The Pro tag.', 'The app tag.', 'The Store', 'Into `main`.']);
    expect(day.replace(/\s+/g, ' ')).toContain('**The order: the website with the legal texts, the portal within the same hour, the Pro tag, the app tag, the Store, then `main`.**');
    expect(day).toContain('**Stopping an update that goes wrong.**');
    expect(day).toContain('gh release edit v2.0.3 --draft');
    // Qasa never goes back by itself (updates-logic.ts), which is what makes a 2.0.4 the only way for updated copies
    expect(read('apps/desktop/src/updates-logic.ts')).toMatch(/allowDowngrade: false/);
  });

  it('asks nobody before the day the registration is dated, and the notes name no day of their own', () => {
    // a date later than the release would tell every updated PC that its clock is wrong
    const since = /export const FREE_REGISTRATION_SINCE = '(\d{4}-\d{2}-\d{2})';/.exec(read('packages/server/src/activation.ts'))?.[1] ?? '';
    expect(since >= '2026-12-26' && since <= '2026-12-31', since).toBe(true);
    expect(read('docs/releasing.md')).toContain('2026-12-26 is right for a release on that day or on any day after it');
  });
});

describe('the licence addon (native/licence) is proprietary, not open source', () => {
  it('says so in its Cargo.toml and its own LICENSE', () => {
    const cargo = read('native/licence/Cargo.toml');
    expect(cargo).toMatch(/^license = "LicenseRef-Proprietary"$/m);
    expect(cargo).toMatch(/^publish = false$/m);
    expect(cargo).not.toMatch(/AGPL|MIT|Apache/);
    const licence = read('native/licence/LICENSE');
    expect(licence).toMatch(/Copyright \(c\) \d{4} Meroxis\. All rights reserved\./);
    expect(licence).toContain('not open source');
  });

  it('is never called open source in the notices, the NOTICE, the README or the EULA', () => {
    const notices = read('THIRD_PARTY_NOTICES.md');
    expect(notices).toMatch(/licence module \(native\/licence\)[^.]*not open source/);
    expect(notices).not.toMatch(/^\| qasa-licence \|/m);
    expect(read('NOTICE')).toMatch(/Not covered by this license: the licence module in native\/licence/);
    const readme = read('README.md');
    expect(readme).toMatch(/licence addon \(`native\/licence`\) is\s+proprietary/);
    expect(readme).toMatch(/core app \(everything in this repository except `native\/licence`\) is free software/);
    const legal = read('apps/web/src/i18n/legal.ts');
    expect(legal).toContain('and the licence module are proprietary to Meroxis, not open source');
  });
});

describe('the README', () => {
  const readme = read('README.md');

  it('says the core is AGPL and the Pro and Business features are a separate proprietary module (promises-10)', () => {
    expect(readme).not.toContain('every line of the app is here');
    expect(readme).toMatch(/the core app[^.]*under the AGPL/);
    expect(readme).toContain('separate proprietary module');
  });
});

describe('the release checklist (docs/releasing.md) and the handoff notes (docs/HANDOFF.md)', () => {
  const releasing = read('docs/releasing.md');
  const handoff = read('docs/HANDOFF.md');

  it('says a stable GitHub release writes latest.yml only, which beta copies read too (app-release-15)', () => {
    expect(releasing).toMatch(/^\| Update file \| `latest\.yml` only \(beta copies read it too\) \| `beta\.yml` \(the build's `latest\.yml`, put on the release under that name by the workflow\) \|$/m);
    expect(releasing).not.toMatch(/stable release also writes `beta\.yml`|`latest\.yml` and `beta\.yml`/);
  });

  it('carries the 1.0 release-day steps: relay DNS and firewall, Cloudflare bots, licences, notes, no phone app', () => {
    for (const doc of [releasing, handoff]) {
      // no DNS-only name and no public port 8790: websites send sealed requests through Cloudflare too
      expect(doc).not.toMatch(/relay-direct|8790 (open|for the plugin)|RELAY_HOST=0\.0\.0\.0/);
      expect(doc).toMatch(/`relay\.qasaerp\.com`[^\n]*(orange|proxied)/);
      expect(doc).toContain('RELAY_HOST=127.0.0.1');
      expect(doc).toMatch(/RELAY_REQUIRE_ACTIVATION=1[^\n]*only (after|once)/);
      expect(doc).toMatch(/80 and 443[^\n]*from Cloudflare('s IP ranges)? only/);
      expect(doc).toContain('Bot Fight Mode');
      expect(doc).toContain('licensing/issue.mjs');
      expect(doc).toMatch(/connect[^\n]*once in the first month/);
      expect(doc).toContain('The phone app is not in 1.0');
      expect(doc).toContain('no release-date constant');
    }
    // the old plan (the relay name DNS only) is gone
    expect(handoff).not.toMatch(/DNS relay\.qasaerp\.com DNS-only/);
    expect(handoff).not.toMatch(/phone app link,/);
    expect(read('docs/store-compliance.md')).toMatch(/## Google Play[^\n]*\n\nThe phone app is not in 1\.0/);
  });

  it('names the author every commit carries', () => {
    expect(handoff).toContain('meroxis <333022010+meroxis@users.noreply.github.com>');
    expect(handoff).not.toContain('host4kurd@gmail.com');
  });

  it('opens with where the work stands, naming no tool to continue it with', () => {
    expect(handoff.split('\n')[2]).toBe('The 1.0 work below is merged: it is on `main` in each repository, and the branches it was built on are gone. Start new work on a branch from `main`.');
  });

  it('sends nobody to the 1.0 branches, which are deleted (their work is on main)', () => {
    for (const branch of ['feature/real-estate', 'feature/industries', 'feature/activation', 'feature/v1-site', 'feature/verify', 'feature/legal']) {
      expect(handoff, branch).not.toContain(branch);
    }
    expect(handoff).not.toContain('Pick up from here');
  });

  it('claims no approval before a release goes out: the release environment has no required reviewer (the owner\'s choice)', () => {
    const workflow = read('.github/workflows/release.yml');
    for (const doc of [releasing, workflow]) {
      expect(doc).not.toMatch(/waits for approval|give (that environment|it) a required reviewer|a person approves each release/);
      expect(doc).toMatch(/no\s+(#\s+)?required reviewer/);
    }
  });
});

describe('the release notes of this version (2.1.0: restaurants and cafés, medicine warehouses, waiters\' phones, counting a shelf at a time; schema 24)', () => {
  const appVersion = (JSON.parse(read('apps/desktop/package.json')) as { version: string }).version;
  const version = '2.1.0';
  const files = [`apps/desktop/release-notes/${version}.md`];
  const sectionOf = (notes: string, lang: 'ar' | 'en' | 'ku') => new RegExp(`^::: ${lang}\\n([\\s\\S]*?)^:::$`, 'm').exec(notes)?.[1] ?? '';

  it('is 2.1.0, the same in the app, the core and the lock file, with notes in Arabic, English and Kurdish', () => {
    expect(appVersion).toBe(version);
    expect(read('packages/core/src/version.ts')).toContain(`APP_VERSION = '${appVersion}'`);
    const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version?: string }> };
    expect(lock.packages['apps/desktop']?.version).toBe(appVersion);
    for (const file of files) for (const lang of ['ar', 'en', 'ku'] as const) expect(sectionOf(read(file), lang).trim().length, `${file} ${lang}`).toBeGreaterThan(1500);
  });

  it('has the same sections in each language, and says first that the company file goes to schema 24', () => {
    for (const file of files) {
      const notes = read(file);
      const heads = (lang: 'ar' | 'en' | 'ku') => sectionOf(notes, lang).split('\n').filter((l) => l.startsWith('### ')).length;
      expect(heads('ar'), file).toBe(heads('en'));
      expect(heads('ku'), file).toBe(heads('en'));
      for (const lang of ['ar', 'en', 'ku'] as const) expect(sectionOf(notes, lang).split('\n### ')[0], `${file} ${lang}`).toContain('(24)');
    }
    expect(read('packages/server/src/migration-v24.test.ts')).toContain('expect(SCHEMA_VERSION).toBe(24)');
  });

  it('names what is new in the words of the app, and phone app 1.3 for the phone features', () => {
    const notes = read(`apps/desktop/release-notes/${version}.md`);
    expect(sectionOf(notes, 'en')).toContain('Restaurants and cafés');
    expect(sectionOf(notes, 'ar')).toContain('المطاعم والمقاهي');
    expect(sectionOf(notes, 'ku')).toContain('چێشتخانە و کافێ');
    for (const [lang, words] of Object.entries({
      en: ['Medicine warehouses', 'Batch recall', '10 + 2', 'Supplier prices', 'Website API', '**Settings → Backups**'],
      ar: ['مذاخر الأدوية', 'سحب وجبة', '10 + 2', 'أسعار المجهزين', 'ربط المواقع الإلكترونية', '**الإعدادات ← النسخ الاحتياطية**'],
      ku: ['کۆگای دەرمان', 'کێشانەوەی وەجبە', '10 + 2', 'نرخی دابینکەران', 'بەستنەوەی ماڵپەڕ', '**ڕێکخستنەکان ← باکئەپەکان**']
    })) for (const w of words) expect(sectionOf(notes, lang as 'ar'), `${lang}: ${w}`).toContain(w);
    // the website's changelog takes no list inside a list
    expect(notes).not.toMatch(/^\s+- /m);
    for (const lang of ['ar', 'en', 'ku'] as const) expect(sectionOf(notes, lang), lang).toContain('1.3');
    expect(JSON.parse(read('apps/mobile/app.json')).expo.version).toBe('1.3.0');
  });

  it('writes Kurdish with no tatweel and no Arabic letters, and English with one apostrophe', () => {
    for (const file of files) {
      const notes = read(file);
      expect(sectionOf(notes, 'ku'), file).not.toMatch(/[ـىيك]/);
      expect(notes, file).not.toMatch(/\w'[\w\s]/);
    }
  });

  it('has release-day steps: everything on one day, phone app 1.3.0, and no beta', () => {
    const day = read('docs/releasing.md').split(/^(?=## )/m).find((d) => d.startsWith('## Release day for 2.1.0 ')) ?? '';
    expect(day).toContain('no beta, no tag, no Store package, no website');
    expect(day).toContain('**The phone app 1.3.0**');
  });
});
