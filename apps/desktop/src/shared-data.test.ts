import { describe, expect, it } from 'vitest';
import { sharedDataDirs } from './shared-data.ts';

describe('the PC\'s shared folder for its records (%PROGRAMDATA%\\Qasa ERP)', () => {
  it('is the folder Windows names, once', () => {
    expect(sharedDataDirs({ ProgramData: 'C:\\ProgramData', ALLUSERSPROFILE: 'C:\\ProgramData', SystemDrive: 'C:' }, 'win32')).toEqual(['C:\\ProgramData\\Qasa ERP']);
    expect(sharedDataDirs({ ProgramData: 'D:\\ProgramData', SystemDrive: 'D:' }, 'win32')).toEqual(['D:\\ProgramData\\Qasa ERP', 'C:\\ProgramData\\Qasa ERP']);
  });

  it('is still found when the app is started with an environment that names another folder, or none', () => {
    expect(sharedDataDirs({}, 'win32')).toEqual(['C:\\ProgramData\\Qasa ERP']);
    expect(sharedDataDirs({ ProgramData: 'C:\\Users\\Mer\\empty', ALLUSERSPROFILE: 'relative', SystemDrive: 'nonsense' }, 'win32'))
      .toEqual(['C:\\Users\\Mer\\empty\\Qasa ERP', 'C:\\ProgramData\\Qasa ERP']);
  });

  it('is nowhere outside Windows', () => {
    expect(sharedDataDirs({ ProgramData: 'C:\\ProgramData' }, 'linux')).toEqual([]);
  });
});
