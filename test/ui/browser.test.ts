import { describe, expect, it } from 'vitest';
import { browserCommand } from '../../src/ui/browser.js';

const URL = 'http://127.0.0.1:4310/?token=abc';

describe('opening the page in a browser', () => {
  it.each([
    ['darwin', 'open'],
    ['win32', 'explorer.exe'],
    ['linux', 'xdg-open'],
    ['freebsd', 'xdg-open'],
  ] as const)('opens the link on %s with %s and no shell', (platform, program) => {
    expect(browserCommand(URL, platform)).toEqual([program, [URL]]);
  });
});
