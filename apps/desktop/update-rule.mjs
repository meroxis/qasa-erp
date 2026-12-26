// The rule a stable release can carry: "every copy older than X.Y.Z has to update" (docs/releasing.md, "Requiring an
// update"). The release run puts it into the release's own update file, before the checksums are made:
//   node apps/desktop/update-rule.mjs release-files/latest.yml
// update-rule.json holds the version, or null for no rule (then the file stays as electron-builder wrote it). A value
// that isn't a plain X.Y.Z, or asks for a version this release doesn't bring, stops the release.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const STABLE = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;

/** The rule's version out of update-rule.json, or null. Throws for anything else than null or a version up to `version`. */
export function minimumOf(rule, version) {
  const own = STABLE.exec(version);
  if (!own) throw new Error(`update rule: ${JSON.stringify(version)} is not a stable version`);
  if (!rule || typeof rule !== 'object' || Array.isArray(rule) || Object.keys(rule).join() !== 'minimumVersion') throw new Error('update rule: update-rule.json holds "minimumVersion" and nothing else');
  const minimum = rule.minimumVersion;
  if (minimum === null) return null;
  const asked = typeof minimum === 'string' ? STABLE.exec(minimum) : null;
  if (!asked) throw new Error(`update rule: ${JSON.stringify(minimum)} is not null or a version such as 2.0.4`);
  const newer = [1, 2, 3].map((i) => Number(asked[i]) - Number(own[i])).find((d) => d !== 0) ?? 0;
  if (newer > 0) throw new Error(`update rule: ${minimum} is newer than this release (${version})`);
  return minimum;
}

/** The update file with the rule's line at its end; as it was when there is no rule. */
export function withRule(updateFile, rule, version) {
  const minimum = minimumOf(rule, version);
  const lines = updateFile.split(/\r?\n/);
  if (!lines.includes(`version: ${version}`)) throw new Error(`update rule: the update file is not for ${version}`);
  if (lines.some((line) => /^['"]?minimumVersion/.test(line))) throw new Error('update rule: the update file already has a minimumVersion');
  if (minimum === null) return updateFile;
  return `${updateFile}${updateFile.endsWith('\n') ? '' : '\n'}minimumVersion: ${minimum}\n`;
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(here)) {
  const file = process.argv[2];
  if (!file) throw new Error('update rule: name the update file (latest.yml)');
  const json = (name) => JSON.parse(readFileSync(join(dirname(here), name), 'utf8'));
  const rule = json('update-rule.json');
  const { version } = json('package.json');
  writeFileSync(file, withRule(readFileSync(file, 'utf8'), rule, version));
  console.log(`minimumVersion in ${file}: ${rule.minimumVersion ?? 'none'}`);
}
