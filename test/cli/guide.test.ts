import { afterEach, describe, expect, it } from 'vitest';
import { configExplained, guideTopics, renderGuide} from '../../src/guide.js';
import { text } from '../../src/texts.js';
import { buildPackage, cliRepo } from './binary.js';

describe('notmycall guide', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  it('prints the whole guide, the same on every run and with or without a config', async () => {
    repo = cliRepo();
    const solo = binary.run(repo.root, ['guide']);
    repo.write('NOTMYCALL.yml', 'people:\n  priya: {}\n  sam: {}\ndefault: sam\n');

    expect(solo).toEqual({ status: 0, stdout: `${renderGuide(guideTopics())}\n`, stderr: '' });
    expect(binary.run(repo.root, ['guide'])).toEqual(solo);
    await expect(solo.stdout).toMatchFileSnapshot('__snapshots__/guide.md');
  });

  it("explains this repo's NOTMYCALL.yml with guide config, in the words of the config resource", async () => {
    repo = cliRepo('people:\n  priya: { role: product }\n  sam: {}\nroles:\n  product: [pricing]\ndefault: sam\n');

    const explained = await configExplained(repo.root);
    expect(explained).toContain('- priya holds the role product.');
    expect(binary.run(repo.root, ['guide', 'config'])).toEqual({ status: 0, stdout: `${explained}\n`, stderr: '' });
    expect(JSON.parse(binary.run(repo.root, ['guide', 'config', '--json']).stdout)).toEqual({
      status: 'guide',
      topics: [{ topic: 'config', title: text('resource.config_title'), text: explained }],
    });
  });
});
