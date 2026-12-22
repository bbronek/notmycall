import { DEFAULTS } from './defaults.js';

interface SecretMatch {
  index: number;
  length: number;
}

export function findSecret(text: string): SecretMatch | undefined {
  const matches = DEFAULTS.secrets.patterns.flatMap((pattern) => {
    const match = pattern.exec(text);
    return match === null ? [] : [{ index: match.index, length: match[0].length }];
  });
  return matches.sort((a, b) => a.index - b.index)[0];
}
