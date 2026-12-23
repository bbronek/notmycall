import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { AGENTS } from '../../src/init.js';
import { buildPackage, cliRepo } from '../cli/binary.js';
import { createLoaf } from '../../examples/loaf/project.mjs';
import { removeFolder } from '../remove-folder.js';
import { answeredInvoices, documentedShop, familyPlan } from './documents.js';
import { checkoutHistory, openQuestionFromCodex, refundBranch, releaseHistory, supersededQueue } from './history.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const read = (file: string) => readFileSync(join(ROOT, ...file.split('/')), 'utf8').replaceAll('\r\n', '\n');
const pkg = JSON.parse(read('package.json')) as {
  name: string;
  files: string[];
  scripts: Record<string, string>;
  repository: { url: string };
};
const REPOSITORY = pkg.repository.url.replace(/^git\+/, '');
const CLONE = `${homedir()}/.${pkg.name}`;
const PAGES = readdirSync(join(ROOT, 'docs')).filter((file) => file.endsWith('.md')).map((file) => `docs/${file}`);
const GUIDES = ['README.md', 'AGENTS-INSTALL.md', ...PAGES];
const clock = { NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, 'clock.ts')).href}` };

interface Block {
  file: string;
  lang: string;
  body: string;
  section: string;
  config: string | undefined;
}

function blocks(file: string): Block[] {
  const found: Block[] = [];
  let section = '';
  let config: string | undefined;
  let open: { lang: string; lines: string[] } | undefined;
  for (const line of read(file).split('\n')) {
    if (open !== undefined) {
      if (line !== '```') {
        open.lines.push(line);
        continue;
      }
      const block = { file, lang: open.lang, body: open.lines.join('\n'), section, config };
      if (block.lang === 'yaml') config = block.body;
      found.push(block);
      open = undefined;
    } else if (line.startsWith('```')) {
      open = { lang: line.slice(3), lines: [] };
    } else if (line.startsWith('## ')) {
      section = line.slice(3);
      config = undefined;
    }
  }
  return found;
}

function headingsOf(file: string): string[] {
  const prose = read(file).replace(/^```[^\n]*\n[\s\S]*?^```$/gm, '');
  return [...prose.matchAll(/^#+ (.+)$/gm)].map(([, heading]) =>
    heading!.toLowerCase().replace(/[^a-z0-9_ -]/g, '').replaceAll(' ', '-'),
  );
}

function argsWithoutShell(command: string): string[] {
  const parts = [...command.matchAll(/"([^"]*)"|(\S+)/g)];
  for (const [part, , bare] of parts) {
    if (bare !== undefined && /["'`\\|&;<>$(){}*?]/.test(bare)) throw new Error(`${command}: ${part} needs a shell`);
  }
  return parts.map(([, quoted, bare]) => (quoted ?? bare!).replace('$HOME', homedir()));
}

const DONE = { status: 0, stdout: '', stderr: '' };

function emptyMachine() {
  const done: string[] = [];
  let cwd = '';
  const steps: Record<string, () => void> = {
    [`git clone ${REPOSITORY} ${CLONE}`]: () => expect(done).toEqual([]),
    [`cd ${CLONE}`]: () => {
      cwd = CLONE;
    },
    'npm ci': () => expect([cwd, done.length]).toEqual([CLONE, 1]),
    'npm run build': () => expect([cwd, done.at(-1), pkg.scripts.build]).toEqual([CLONE, 'npm ci', expect.any(String)]),
    'npm run demo': () => {
      expect([cwd, done.at(-1)]).toEqual([CLONE, 'npm ci']);
      expect(pkg.scripts.demo).toMatch(/^npm run (?:--silent )?build && /);
    },
    'npm link': () => expect([cwd, done.at(-1)]).toEqual([CLONE, expect.stringMatching(/^npm run (?:build|demo)$/)]),
    [`npm ls --global ${pkg.name}`]: () => expect(done).toContain('npm link'),
  };
  return {
    done,
    openShell() {
      cwd = '';
    },
    step(command: string) {
      expect(Object.keys(steps)).toContain(command);
      steps[command]!();
      if (!command.startsWith('cd ')) done.push(command);
      return DONE;
    },
  };
}

const histories: Record<string, typeof checkoutHistory> = {
  'See why the code is the way it is': checkoutHistory,
  'Compare decisions between versions': releaseHistory,
  'Check decisions before merge': refundBranch,
  'Keep the decisions folder small': supersededQueue,
  'Follow one decision': checkoutHistory,
  'With your specs and ADRs': familyPlan,
  'Name your documents': documentedShop,
  'What agents get before they ask': documentedShop,
  'List what a document leaves open': documentedShop,
  'Tie a question to its document': documentedShop,
  'Bring the answer back': answeredInvoices,
  'Draft an ADR from an answer': answeredInvoices,
  'Ask once, for every agent': openQuestionFromCodex,
  'Start from CODEOWNERS': (repo) => repo.write('.github/CODEOWNERS', '* @alex\n/app/checkout/ @priya\n/db/ @sam @alex\n'),
};

const all = GUIDES.flatMap(blocks);
const setup = all.filter(({ file }) => file === 'docs/setup.md');

describe('the README and the guides', { timeout: 60_000 }, () => {
  let binary: ReturnType<typeof buildPackage>;

  beforeAll(() => {
    binary = buildPackage();
  });

  function loaf() {
    const dir = mkdtempSync(join(tmpdir(), 'notmycall-readme-'));
    const { repo, env } = createLoaf(dir);
    return {
      run(command: string) {
        const [program, ...args] = argsWithoutShell(command);
        expect(program).toBe(pkg.name);
        return binary.run(repo, args, { ...env, ...clock });
      },
      remove: () => removeFolder(dir),
    };
  }

  function session({ config, section }: Pick<Block, 'config' | 'section'>) {
    const repo = cliRepo(config);
    histories[section]?.(repo);
    return {
      repo,
      run(command: string) {
        const [program, ...args] = argsWithoutShell(command);
        expect(program).toBe(pkg.name);
        return binary.run(repo.root, args, clock);
      },
      remove: repo.remove,
    };
  }

  it('shows only commands, configs, the files they write, prompts and diagrams', () => {
    for (const file of GUIDES) expect(headingsOf(file).length, file).toBeGreaterThan(1);
    const langs = ['bash', 'console', 'json', 'mermaid', 'text', 'toml', 'yaml'];
    for (const { file, lang } of all) expect(langs, file).toContain(lang);
  });

  it.each([...GUIDES, 'CONTRIBUTING.md', 'PROTOCOL.md', 'conformance/README.md'])('links only to files and sections that exist in %s', (file) => {
    const prose = read(file).replace(/^```[^\n]*\n[\s\S]*?^```$/gm, '');
    const links = /\]\(([^)\s]+)\)|(?:src|srcset)="([^"]+)"/g;
    const targets = [...prose.matchAll(links)].map(([, link, src]) => link ?? src!);
    const local = targets.filter((target) => !/^https?:/.test(target));
    expect(local.length).toBeGreaterThan(0);
    for (const target of local) {
      const [path, section] = target.split('#');
      const linked = path ? posix.join(posix.dirname(file), path) : file;
      expect(existsSync(join(ROOT, ...linked.split('/'))), target).toBe(true);
      if (section) expect(headingsOf(linked), target).toContain(section);
    }
  });

  it.each([...GUIDES, 'llms.txt'])('installs notmycall in %s, or links to the steps, before the first command it shows', (file) => {
    const text = read(file);
    const first = text.search(/(?:`|^\$ )notmycall [a-z]|^notmycall init/m);
    if (first !== -1) expect(text.slice(0, first)).toMatch(/^npm link$|\]\(setup\.md[#)]|as the setup topic says/m);
  });

  it.each([
    ...GUIDES,
    '.github/ISSUE_TEMPLATE/bug.md',
    'CONTRIBUTING.md',
    'decisions/README.md',
    'examples/git-hooks/pre-push',
    'llms.txt',
    'src/texts.ts',
  ])('never sends anyone to the npm registry in %s', (file) => {
    expect(read(file)).not.toMatch(/npm (?:install|i|add)\b[^`\n]*\bnotmycall\b|npx (?:(?:-y|--yes)\b|notmycall\b|\{bin\})|\bnotmycall@/);
  });

  it.each(
    all.filter(({ lang }) => lang === 'console').map((block) => [block.file, block.body.split('\n')[0], block] as const),
  )(
    'prints what %s shows for %s',
    (_file, _command, block) => {
      const { run, remove } = block.file === 'README.md' && histories[block.section] === undefined ? loaf() : session(block);
      try {
        const transcript = block.body
          .split(/^\$ /m)
          .slice(1)
          .map((step) => {
            const command = step.slice(0, step.indexOf('\n'));
            const { status, stdout, stderr } = run(command);
            expect({ command, status, stderr }).toEqual({ command, status: 0, stderr: '' });
            return `$ ${command}\n${stdout}`;
          });
        expect(transcript.join('\n')).toBe(`${block.body}\n`);
      } finally {
        remove();
      }
    },
  );

  it.each(['README.md', 'AGENTS-INSTALL.md', 'docs/setup.md'])(
    'runs every command of %s in order, on a machine that has only Node.js, npm and git',
    (file) => {
      const machine = emptyMachine();
      const { run, remove } = session({ config: undefined, section: '' });
      try {
        for (const { body } of all.filter((block) => block.file === file && block.lang === 'bash')) {
          machine.openShell();
          for (const command of body.split('\n')) {
            const ours = command.startsWith(`${pkg.name} `);
            if (ours) expect(machine.done).toContain('npm link');
            const { status, stderr } = ours ? run(command) : machine.step(argsWithoutShell(command).join(' '));
            expect({ command, status, stderr }).toEqual({ command, status: 0, stderr: '' });
          }
        }
        expect(machine.done).toContain('npm link');
      } finally {
        remove();
      }
    },
  );

  it('shows in the README the areas of the sample project, and the command that plays it', () => {
    const [shown] = all.filter(({ file, lang }) => file === 'README.md' && lang === 'yaml');
    expect(read('examples/loaf/project/NOTMYCALL.yml')).toContain(`\n${shown!.body}\n`);

    const [demo] = all.filter(({ file, lang }) => file === 'README.md' && lang === 'bash');
    expect(demo!.body.split('\n').at(-1)).toBe('npm run demo');
    expect(pkg.scripts.demo).toContain('examples/loaf/run.mjs');
  });

  it('shows the .mcp.json that init writes', () => {
    const { repo, run } = session({ config: undefined, section: '' });
    try {
      expect(run('notmycall init').status).toBe(0);
      const written = readFileSync(join(repo.root, '.mcp.json'), 'utf8');
      const [mcpJson, ...others] = setup.filter(({ lang }) => lang === 'json' || lang === 'toml');
      expect(`${mcpJson!.body}\n`).toBe(written);
      expect(others).toEqual([]);
    } finally {
      repo.remove();
    }
  });

  it('lists for each agent the file that init --agent adds the server to, or prints an entry for', () => {
    const rows = [...read('docs/setup.md').matchAll(/^\| ([^|]+) \| `([a-z]+)` \| (.+) \| (added|printed) for you.* \|$/gm)];
    const listed = rows.map(([, label, name, file, how]) => ({ label, name, file: file!.replaceAll('`', ''), how }));
    const agents = Object.entries(AGENTS).map(([name, { label, file, merge }]) => {
      return { label, name, file, how: merge ? 'added' : 'printed' };
    });
    const byName = (a: { name?: string }, b: { name?: string }) => a.name!.localeCompare(b.name!);
    expect(listed.sort(byName)).toEqual(agents.sort(byName));

    for (const { name, file, how } of listed) {
      const { repo, run } = session({ config: undefined, section: '' });
      try {
        const { status, stdout } = run(`notmycall init --agent ${name}`);
        expect(status).toBe(0);
        const shown = how === 'added' ? readFileSync(join(repo.root, ...file.split('/')), 'utf8') : stdout.split('\n\n')[1];
        expect(shown, name).toContain(pkg.name);
        if (how === 'printed') expect(existsSync(join(repo.root, ...file.split('/')))).toBe(false);
      } finally {
        repo.remove();
      }
    }
  });

  it('gives one prompt that names the repo and the steps for agents, which the package ships', () => {
    const [prompt] = all.filter(({ file, lang }) => file === 'README.md' && lang === 'text');
    const repository = REPOSITORY.replace(/\.git$/, '');

    expect(prompt!.body).toContain(`Clone ${repository} to ~/.${pkg.name},`);
    expect(prompt!.body).toContain('AGENTS-INSTALL.md');
    expect(pkg.files).toContain('AGENTS-INSTALL.md');
  });
});
