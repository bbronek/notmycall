import { text } from './texts.js';

interface PromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface Prompt {
  name: string;
  title: string;
  description: string;
  arguments: PromptArgument[];
  message(values: Record<string, string | undefined>): string;
}

export const PROMPTS: Prompt[] = [
  {
    name: 'setup',
    title: text('prompt.setup_title'),
    description: text('prompt.setup_description'),
    arguments: [],
    message: () => text('prompt.setup'),
  },
  {
    name: 'add_owner',
    title: text('prompt.add_owner_title'),
    description: text('prompt.add_owner_description'),
    arguments: [
      { name: 'person', description: text('prompt.add_owner_person'), required: true },
      { name: 'owns', description: text('prompt.add_owner_owns'), required: false },
    ],
    message: ({ person = '', owns }) => {
      const first = owns ? text('prompt.add_owner', { person, owns }) : text('prompt.add_owner_ask', { person });
      return `${first} ${text('prompt.add_owner_steps')}`;
    },
  },
  {
    name: 'review_assumptions',
    title: text('prompt.review_assumptions_title'),
    description: text('prompt.review_assumptions_description'),
    arguments: [],
    message: () => text('prompt.review_assumptions'),
  },
];
