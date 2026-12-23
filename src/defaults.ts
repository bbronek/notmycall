import type { AgentDecider, Config, Decision, Priority } from './types.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type ConfigDefaults = Omit<Config, 'people' | 'default' | 'source' | 'agents'>;

const ASK_PRIORITY: Priority = 'can-wait';

const AGENT_DECIDER: Omit<AgentDecider, 'key' | 'name' | 'owner' | 'run' | 'roles' | 'maxOpen'> = {
  answerWithinMs: 10 * MINUTE,
  confidenceMin: 0.7,
  confirm: true,
  maxPerDay: 50,
  maxPriority: 'blocking',
  timeoutMs: 40 * SECOND,
};

const HAND_WRITTEN: Pick<Decision, 'decidedBy' | 'status' | 'via'> = {
  decidedBy: 'unknown',
  status: 'decided',
  via: 'file',
};

export const DEFAULTS = {
  adapters: {
    outputMaxBytes: 1024 * 1024,
  },
  agentAnswer: {
    modelMaxLength: 100,
    reasonMaxLength: 1000,
    textMaxLength: 500,
  },
  agentCaps: {
    perDayWindowMs: DAY,
  },
  agentDecider: AGENT_DECIDER,
  ask: {
    contextMaxLength: 2500,
    optionsMax: 9,
    optionsMin: 2,
    priority: ASK_PRIORITY,
    questionMaxLength: 500,
    titleMaxWords: 5,
    titleMinWords: 2,
  },
  askedBy: 'agent',
  check: {
    maxWaitSeconds: 50,
    waitSeconds: 0,
  },
  compact: {
    archiveDir: 'archive',
    fyiAgeMs: 90 * DAY,
  },
  config: {
    areas: [],
    decisionsDir: 'decisions',
    fallback: {
      afterMs: DAY,
      mode: 'assume',
      neverAssume: [],
    },
    limits: {
      allowUrgent: true,
      openPerDecider: 5,
    },
    notify: {
      via: 'local',
    },
    policies: [],
    priorities: {
      blocking: { waitMs: 45 * SECOND },
      'can-wait': { waitMs: 0 },
      fyi: { waitMs: 0 },
      urgent: { waitMs: 45 * SECOND },
    },
    roles: {},
    version: 1,
  } satisfies ConfigDefaults,
  doctor: {
    serverStartMs: 3 * SECOND,
  },
  files: {
    claimStaleMs: 5 * MINUTE,
    removeRetries: 4,
    renameAttempts: 20,
    renameRetryMs: 50,
  },
  find: {
    limit: 5,
    minSharedTokens: 1,
  },
  guard: {
    maxResults: 5,
    minSharedTokens: 2,
  },
  handWritten: HAND_WRITTEN,
  history: {
    commitLimit: 50,
    gitOutputBytes: 64 * 1024 * 1024,
    waitingLimit: 5,
  },
  ids: {
    emptySlug: 'decision',
    maxSlugLength: 50,
    maxSlugWords: 6,
  },
  search: {
    sameAreaScore: 2,
    sameKindScore: 2,
    samePathScore: 1,
    stopWords: (
      'a an and are as at be been but by can could did do does for from how i if in into is it may no not of on or ' +
      'shall should that the then there these this those to was we were what when where which who why will with would yes you'
    ).split(' '),
    suffixes: ['s', 'es', 'ed', 'ing'],
  },
  secrets: {
    patterns: [
      /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
      /\bgh[pousr]_[0-9A-Za-z]{30,}/,
      /\bgithub_pat_\w{22,}/,
      /\bxox[abeoprs]-[0-9A-Za-z-]{10,}/,
      /https:\/\/hooks\.slack\.com\/services\/T[0-9A-Z]+\/B[0-9A-Z]+\/[0-9A-Za-z]+/,
      /\bAIza[\w-]{35}/,
      /\b[rs]k_live_[0-9A-Za-z]{20,}/,
      /\bnpm_[0-9A-Za-z]{30,}/,
      /\bsk-ant-[\w-]{20,}/,
      /\bsk-(?:proj|svcacct|admin)-[\w-]{20,}/,
      /\bsk-[0-9A-Za-z]{40,}/,
      /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/,
      /(?<![a-z0-9])pass(?:word|wd)\s*=\s*["']?[^\s"']{3,}["']?/i,
    ],
  },
  slack: {
    graceMs: 20 * SECOND,
    requestTimeoutMs: 10 * SECOND,
  },
  soloPerson: 'me',
  sources: {
    agentLimit: 3,
    dateTimeoutMs: 2_000,
    excerptMaxLength: 300,
    find: { limit: 5, minMatch: 0.3, minSharedWords: 2 },
    gaps: {
      limit: 20,
      near: { minMatch: 0.4, minSharedWords: 2 },
      elsewhere: { minMatch: 0.6, minSharedWords: 3 },
    },
    guard: { limit: 3, minMatchAdr: 0.5, minMatchSpec: 0.6, minSharedWords: 3, maxHolders: 5, maxWords: 120 },
    maxBytes: 1024 * 1024,
    namingLimit: 10,
    plainWords: (
      'about after all also any before both each every get had has have happen he her his its just many more most much ' +
      'must need new one only other our over per she so some such than their them they too under until us use while'
    ).split(' '),
  },
  sync: {
    pollIntervalMs: 2 * SECOND,
    staleTicketMs: 14 * DAY,
    throttleMs: 15 * SECOND,
    timerMs: MINUTE,
  },
};
