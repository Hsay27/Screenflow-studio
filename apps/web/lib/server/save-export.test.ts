import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { exportDirFor, revealCommand } from './save-export';

describe('export folder per OS', () => {
  it('uses Movies on macOS and Videos on Windows and Linux', () => {
    expect(exportDirFor('darwin', '/Users/ana')).toBe(
      join('/Users/ana', 'Movies', 'ScreenFlow Studio'),
    );
    expect(exportDirFor('win32', 'C:\\Users\\ana')).toBe(
      join('C:\\Users\\ana', 'Videos', 'ScreenFlow Studio'),
    );
    expect(exportDirFor('linux', '/home/ana')).toBe(
      join('/home/ana', 'Videos', 'ScreenFlow Studio'),
    );
  });
});

describe('reveal in file manager', () => {
  it('uses Finder on macOS', () => {
    expect(revealCommand('darwin', '/Users/ana/Movies/ScreenFlow Studio/a.mp4')).toEqual({
      file: 'open',
      args: ['-R', '/Users/ana/Movies/ScreenFlow Studio/a.mp4'],
      verbatim: false,
    });
  });

  it('selects the file in File Explorer on Windows, quoting a path with spaces', () => {
    expect(revealCommand('win32', 'C:\\Users\\ana\\Videos\\ScreenFlow Studio\\a b.mp4')).toEqual({
      file: 'explorer.exe',
      args: ['/select,"C:\\Users\\ana\\Videos\\ScreenFlow Studio\\a b.mp4"'],
      verbatim: true,
    });
  });
});
