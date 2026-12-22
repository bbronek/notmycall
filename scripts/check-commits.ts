import { execFileSync } from 'node:child_process';

const SUBJECT = /^(feat|fix|test|docs|refactor|perf|build|ci|chore)(\([a-z0-9-]+\))?!?: [a-z0-9]/;
const VAGUE =
  /: (wip|tmp|temp|update|updates|changes|misc|stuff|fix|fixes|cleanup|clean up|more work|address (the )?(review|feedback|comments).*|fix (the )?(lint|tests?|typos?|build|ci))$/i;

export function commitProblems(message: string): string[] {
  const [subject = '', second = ''] = message.split('\n');
  const problems: string[] = [];
  if (!SUBJECT.test(subject)) problems.push("the subject must read 'type(scope): subject', lower case after the colon");
  if (subject.length > 72) problems.push('the subject is longer than 72 characters');
  if (subject.endsWith('.')) problems.push('the subject ends with a period');
  if (second !== '') problems.push('the second line must be empty');
  if (/[^\n -~]/.test(message)) problems.push('the message holds a character outside plain ASCII');
  if (VAGUE.test(subject)) problems.push('the subject does not say what changed');
  return problems;
}

if (import.meta.main) {
  const base = process.argv[2];
  const log = execFileSync('git', ['log', '-z', '--reverse', '--format=%h%n%B', base ? `${base}..HEAD` : 'HEAD'], {
    encoding: 'utf8',
  });
  const commits = log.split('\0').filter(Boolean);
  let failed = 0;
  for (const commit of commits) {
    const [hash = '', ...rest] = commit.split('\n');
    const message = rest.join('\n').trimEnd();
    const problems = commitProblems(message);
    if (problems.length === 0) continue;
    failed += 1;
    console.error(`${hash} ${message.split('\n')[0]}`);
    for (const problem of problems) console.error(`  ${problem}`);
  }
  if (failed > 0) {
    console.error(`${failed} of ${commits.length} commit messages break the rules.`);
    process.exitCode = 1;
  } else {
    console.log(`Every commit message follows the rules (${commits.length}).`);
  }
}
