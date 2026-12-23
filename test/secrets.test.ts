import { describe, expect, it } from 'vitest';
import { findSecret } from '../src/secrets.js';

const join = (...parts: string[]) => parts.join('');

const SEEDED: Array<[family: string, secret: string]> = [
  ['an AWS access key id', join('AKIA', 'IOSFODNN7EXAMPLE')],
  ['an AWS temporary access key id', join('ASIA', 'IOSFODNN7EXAMPLE')],
  ['a GitHub personal access token', join('gh', 'p_', 'a1B2'.repeat(9))],
  ['a GitHub app token', join('gh', 's_', 'a1B2'.repeat(9))],
  ['a fine-grained GitHub token', join('github', '_pat_', '11ABCDEFG0', 'a1B2_'.repeat(12))],
  ['a Slack bot token', join('xo', 'xb-', '1234567890-1234567890123-', 'a1B2'.repeat(6))],
  ['a Slack incoming webhook', join('https://hooks.slack', '.com/services/', 'T0123ABCD/B0123ABCD/', 'a1B2'.repeat(6))],
  ['a Google API key', join('AI', 'za', 'Sy', 'a1B2-'.repeat(6), 'a1B')],
  ['a Stripe live secret key', join('sk', '_live_', 'a1B2'.repeat(6))],
  ['a Stripe live restricted key', join('rk', '_live_', 'a1B2'.repeat(6))],
  ['an npm token', join('np', 'm_', 'a1B2'.repeat(9))],
  ['an Anthropic API key', join('sk', '-ant-', 'api03-', 'a1B2_-'.repeat(6))],
  ['an OpenAI project key', join('sk', '-proj-', 'a1B2_-'.repeat(6))],
  ['an OpenAI legacy key', join('sk', '-', 'a1B2'.repeat(12))],
  ['an RSA private key header', join('-----BEGIN ', 'RSA PRIVATE', ' KEY-----')],
  ['an OpenSSH private key header', join('-----BEGIN ', 'OPENSSH PRIVATE', ' KEY-----')],
  ['a PKCS #8 private key header', join('-----BEGIN ', 'PRIVATE', ' KEY-----')],
  ['a password assignment', join('pass', 'word=', 'hunter22')],
  ['a quoted password assignment', join('PASS', 'WORD = "', 'hunter22"')],
  ['a passwd assignment', join('pass', 'wd=', 'hunter22')],
];
const PREFIXED = join('DB_PASS', 'WORD=', 'hunter22');

describe('findSecret', () => {
  it.each(SEEDED)('finds %s and where it starts', (_family, secret) => {
    const before = 'Should we keep the staging setup? It uses ';
    expect(findSecret(`${before}${secret} for now.`)).toEqual({ index: before.length, length: secret.length });
  });

  it('finds a password assigned to a variable with a longer name', () => {
    expect(findSecret(`Keep ${PREFIXED} in the env file?`)).toBeDefined();
    expect(findSecret('Is DB_PASSWORD=? enough in the sample file?')).toBeUndefined();
  });

  it('returns the first of several secrets in the text', () => {
    const npm = join('np', 'm_', 'a1B2'.repeat(9));
    const aws = join('AKIA', 'IOSFODNN7EXAMPLE');
    expect(findSecret(`Rotate ${npm} or ${aws}?`)).toEqual({ index: 7, length: npm.length });
    expect(findSecret(`Rotate ${aws} or ${npm}?`)).toEqual({ index: 7, length: aws.length });
  });

  it('finds a secret on any line of a text with Windows line endings', () => {
    const header = join('-----BEGIN ', 'EC PRIVATE', ' KEY-----');
    expect(findSecret(`First line\r\nSecond line\r\n${header}\r\n`)).toEqual({ index: 25, length: header.length });
  });

  it.each([
    'Should guests be able to check out without an account?',
    'Should the form require a password: 12 characters or more?',
    'Do we store the password hash with bcrypt or argon2?',
    'Is a password=? placeholder fine in the docs?',
    'See decision 2027-01-12-guest-checkout and ticket 2027-02-01-skip-the-staging-step.',
    'The run id is 3f2b8c1e-9a4d-4e6f-8b21-5c7d9e0f1a2b.',
    'Fixed in e0dba12 and 88dbc7c4d0b1f2e3a4b5c6d7e8f9a0b1c2d3e4f5.',
    'Use the task-runner-for-every-long-running-branch-name script.',
    'Do we ask the risk-assessment-and-sign-off-for-releases team?',
  ])('finds nothing in %j', (prose) => {
    expect(findSecret(prose)).toBeUndefined();
  });
});
