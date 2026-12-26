import { win32 } from 'node:path';

/**
 * %PROGRAMDATA%\Qasa ERP: a third place for this PC's records (the free month used, the first day and the registration
 * of the Free plan), outside every Windows user's own folders, so another Windows user and a new data folder find
 * them (activation.ts sharedDirs: evidence only, never a reason to stop anything). The folder Windows names in the
 * environment and the usual one: the environment the app was started with can't hide it. Windows only.
 */
export function sharedDataDirs(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string[] {
  if (platform !== 'win32') return [];
  const drive = /^[A-Za-z]:$/.test(env.SystemDrive ?? '') ? env.SystemDrive! : 'C:';
  const roots = [env.ProgramData, env.ALLUSERSPROFILE, `${drive}\\ProgramData`, 'C:\\ProgramData'].filter((root): root is string => !!root && /^[A-Za-z]:\\/.test(root));
  const seen = new Set<string>();
  return roots.map((root) => win32.join(root, 'Qasa ERP')).filter((dir) => !seen.has(dir.toLowerCase()) && !!seen.add(dir.toLowerCase()));
}
