import { spawn } from 'node:child_process';

/** The program and arguments that open a link in the default browser, with no shell in between. */
export function browserCommand(url: string, platform: NodeJS.Platform): [string, string[]] {
  if (platform === 'darwin') return ['open', [url]];
  if (platform === 'win32') return ['explorer.exe', [url]];
  return ['xdg-open', [url]];
}

/** Opens the link and does not wait. Without a browser to open, the printed link is still there. */
export function openBrowser(url: string, platform: NodeJS.Platform = process.platform): void {
  const [program, args] = browserCommand(url, platform);
  const child = spawn(program, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}
