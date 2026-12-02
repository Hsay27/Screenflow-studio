import { describe, expect, it } from 'vitest';
import {
  fileManagerName,
  fileNameOf,
  modKey,
  osFromUserAgent,
  shortenHome,
  videosFolderName,
} from './platform';

const WIN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';

describe('platform labels', () => {
  it('detects Windows and macOS from the user agent', () => {
    expect(osFromUserAgent(WIN_UA)).toBe('windows');
    expect(osFromUserAgent(MAC_UA)).toBe('mac');
    expect(osFromUserAgent('Mozilla/5.0 (X11; Linux x86_64)')).toBe('other');
  });

  it('names the folder, file manager and modifier key per OS', () => {
    expect(videosFolderName('mac')).toBe('Movies');
    expect(videosFolderName('windows')).toBe('Videos');
    expect(fileManagerName('mac')).toBe('Finder');
    expect(fileManagerName('windows')).toBe('File Explorer');
    expect(modKey('mac')).toBe('⌘');
    expect(modKey('windows')).toBe('Ctrl+');
  });

  it('takes the file name from macOS and Windows paths', () => {
    expect(fileNameOf('/Users/ana/Movies/ScreenFlow Studio/demo.mp4')).toBe('demo.mp4');
    expect(fileNameOf('C:\\Users\\ana\\Videos\\ScreenFlow Studio\\demo.mp4')).toBe('demo.mp4');
  });

  it('shortens the home folder to ~', () => {
    expect(shortenHome('/Users/ana/Movies/ScreenFlow Studio/a.mp4')).toBe(
      '~/Movies/ScreenFlow Studio/a.mp4',
    );
    expect(shortenHome('C:\\Users\\ana\\Videos\\ScreenFlow Studio\\a.mp4')).toBe(
      '~\\Videos\\ScreenFlow Studio\\a.mp4',
    );
    expect(shortenHome('D:\\clips\\a.mp4')).toBe('D:\\clips\\a.mp4');
  });
});
