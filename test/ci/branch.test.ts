import { afterEach, describe, expect, it } from 'vitest';
import { checkBranch, defaultBase, failsStrict } from '../../src/ci.js';
import { parseDecision, renderDecision } from '../../src/decisions.js';
import { git } from '../../src/git.js';
import type { Decision } from '../../src/types.js';
import { isolateFromGit } from '../engine/repo.js';
import { createRepo } from '../git-repo.js';
import { decision } from '../history/decision.js';

isolateFromGit();

const assumption = { status: 'assumed', decidedBy: 'agent', via: 'agent' } as const;

const trialLength = decision('2027-01-05-trial-length', { ...assumption, awaiting: 'priya' });
const searchEngine = decision('2027-01-06-search-engine', { ...assumption, awaiting: 'jordan' });
const refundWindow = decision('2027-01-07-refund-window');
const logFormat = decision('2027-01-13-log-format', { ...assumption, priority: 'fyi' });

const ids = (list: Decision[]) => list.map(({ id }) => id);

describe('checkBranch', { timeout: 30_000 }, () => {
  let repo: ReturnType<typeof createRepo>;

  afterEach(() => repo.remove());

  function context() {
    return { git, root: repo.git('rev-parse', '--show-toplevel').trim(), decisionsDir: 'decisions' };
  }

  function record(file: string, written: Decision) {
    repo.write(`decisions/${file}`, renderDecision(written));
  }

  function branch(changes: () => void) {
    repo = createRepo();
    record(`2027/01/${trialLength.id}.md`, trialLength);
    record(`2027/01/${searchEngine.id}.md`, searchEngine);
    record(`2027/01/${refundWindow.id}.md`, refundWindow);
    repo.commit('Start');
    repo.git('branch', '--move', 'main');
    repo.git('checkout', '--quiet', '-b', 'guests');
    changes();
    repo.commit('Let guests check out');
    return context();
  }

  it('tells Slack answers from those anyone with a shell could have written', async () => {
    const answers = {
      reaction: decision('2027-01-20-reaction', { via: 'slack-reaction', evidence: 'https://acme.slack.com/x' }),
      reply: decision('2027-01-21-reply', { via: 'slack-reply', evidence: 'https://acme.slack.com/y' }),
      inbox: decision('2027-01-22-inbox', { via: 'inbox' }),
      chat: decision('2027-01-23-chat', { via: 'chat' }),
      file: decision('2027-01-24-file', { via: 'file' }),
      agentDecider: decision('2027-01-25-agent-decider', { via: 'agent-decider', accountable: 'priya' }),
      fyi: logFormat,
    };
    const later = renderDecision(decision('2027-01-26-later')).replace('via: inbox', 'via: peer-review');
    const laterFile = 'decisions/2027/01/2027-01-26-later.md';
    const decisions = [...Object.values(answers), parseDecision(later, laterFile, new Date(0))!];
    const checked = await checkBranch(
      'main',
      decisions,
      branch(() => {
        for (const answer of Object.values(answers)) record(`2027/01/${answer.id}.md`, answer);
        repo.write(laterFile, later);
        repo.write('.github/NOTMYCALL.yml', 'version: 1\n');
      }),
    );
    expect(ids(checked.verifiable)).toEqual([answers.reply.id, answers.reaction.id]);
    expect(ids(checked.unverified)).toEqual([
      '2027-01-26-later',
      answers.agentDecider.id,
      answers.file.id,
      answers.chat.id,
      answers.inbox.id,
      logFormat.id,
    ]);
    expect(checked.waiting).toEqual([]);
    expect(checked.configFiles).toEqual(['.github/NOTMYCALL.yml']);
  });

  it('holds strict mode on the state of a file, whoever recorded the decision', async () => {
    const byAgent = decision('2027-01-20-by-agent', {
      decidedBy: 'reviewer-bot',
      via: 'agent-decider',
      accountable: 'priya',
      overturned: true,
      followUp: 'open',
    });
    const awaitingAgent = decision('2027-01-21-awaiting-agent', {
      ...assumption,
      decidedBy: 'planner',
      awaiting: 'reviewer-bot',
    });
    const context = branch(() => {
      record(`2027/01/${byAgent.id}.md`, byAgent);
      record(`2027/01/${awaitingAgent.id}.md`, awaitingAgent);
    });
    const checked = await checkBranch('main', [byAgent, awaitingAgent], context);
    expect(ids(checked.followUps)).toEqual([byAgent.id]);
    expect(ids(checked.waiting)).toEqual([awaitingAgent.id]);
    expect(failsStrict(checked)).toBe(true);
  });
});

describe('defaultBase', { timeout: 30_000 }, () => {
  let repo: ReturnType<typeof createRepo>;

  afterEach(() => repo.remove());

  function started(branch: string) {
    repo = createRepo();
    repo.commit('Start');
    repo.git('branch', '--move', branch);
    repo.git('checkout', '--quiet', '-b', 'guests');
    return { git, root: repo.git('rev-parse', '--show-toplevel').trim(), decisionsDir: 'decisions' };
  }

  it('compares with the base a pull request names, even before it is fetched', async () => {
    expect(await defaultBase(started('trunk'), 'release/2027')).toBe('origin/release/2027');
  });
});
