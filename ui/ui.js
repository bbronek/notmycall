'use strict';

(() => {
  const token = document.querySelector('meta[name="notmycall-token"]')?.content;
  const live = token !== undefined;
  let data = JSON.parse(document.getElementById('notmycall-data').textContent);
  let query = '';
  let open = nextForMe();
  let allDecisions = false;
  let busy = false;
  let statusTimer;

  const RECENT = 10;
  const DAY = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const MOMENT = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
      if (value === undefined || value === false || value === null) continue;
      if (name === 'class') node.className = value;
      else if (name === 'text') node.textContent = value;
      else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
      else node.setAttribute(name, value === true ? '' : String(value));
    }
    for (const child of children.flat())
      if (child !== undefined && child !== null && child !== false) node.append(child);
    return node;
  }

  function ago(at) {
    const ms = Date.parse(data.generatedAt) - Date.parse(at);
    if (!Number.isFinite(ms)) return '';
    const minutes = Math.max(0, Math.round(ms / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
  }

  function day(at) {
    const date = new Date(at);
    return Number.isNaN(date.getTime()) ? at : DAY.format(date);
  }

  function moment(at) {
    const date = new Date(at);
    return Number.isNaN(date.getTime()) ? at : MOMENT.format(date);
  }

  /** The first question or agent answer the viewer can settle, so that it opens by itself. */
  function nextForMe() {
    if (!live || data.readOnly) return null;
    const question = data.questions.find(({ mine }) => mine);
    if (question) return `q-${question.id}`;
    const answer = data.agentAnswers.find(({ awaiting }) => awaiting === data.me);
    return answer ? `a-${answer.id}` : null;
  }

  function shortName(key) {
    return data.people.find((candidate) => candidate.key === key)?.name ?? key;
  }

  function personName(key) {
    const person = data.people.find((candidate) => candidate.key === key);
    return person?.name ? `${person.name} (${key})` : key;
  }

  function matches(...fields) {
    if (query === '') return true;
    return fields
      .flat()
      .filter((field) => field !== undefined && field !== null)
      .some((field) => String(field).toLowerCase().includes(query));
  }

  function facts(pairs) {
    const shown = pairs.filter(([, value]) => value !== undefined && value !== null && value !== '');
    if (shown.length === 0) return null;
    return el(
      'dl',
      { class: 'facts' },
      shown.flatMap(([name, value, mono]) => [
        el('dt', { text: name }),
        el('dd', { class: mono ? 'mono' : undefined, text: value }),
      ]),
    );
  }

  function showStatus(message) {
    const status = document.getElementById('status');
    status.hidden = true;
    status.textContent = message;
    status.hidden = false;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      status.hidden = true;
    }, 5000);
  }

  async function act(body, feedback) {
    if (busy) return;
    busy = true;
    const panel = feedback.closest('.detail');
    for (const control of panel.querySelectorAll('button, input')) control.disabled = true;
    panel.setAttribute('aria-busy', 'true');
    feedback.textContent = '';
    try {
      const response = await fetch('/api/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-notmycall-token': token },
        body: JSON.stringify(body),
        credentials: 'same-origin',
      });
      const result = await response.json().catch(() => ({ error: `The server answered ${response.status}.` }));
      if (!response.ok) {
        feedback.textContent = result.error ?? `The server answered ${response.status}.`;
        return;
      }
      data = result.overview;
      showStatus(result.message);
      open = nextForMe();
      render(open);
    } catch {
      feedback.textContent = 'The server stopped. Start notmycall ui again and open the new link.';
    } finally {
      busy = false;
      if (panel.isConnected) {
        panel.removeAttribute('aria-busy');
        for (const control of panel.querySelectorAll('button, input')) control.disabled = false;
      }
    }
  }

  function wordsForm(label, submit, placeholder) {
    const input = el('input', { type: 'text', placeholder, 'aria-label': placeholder, maxlength: 2000 });
    return el(
      'form',
      {
        onsubmit: (event) => {
          event.preventDefault();
          if (input.value.trim() !== '') submit(input.value.trim());
        },
      },
      input,
      el('button', { class: 'btn', type: 'submit', text: label }),
    );
  }

  function confirmButton(label, run) {
    const button = el(
      'button',
      { class: 'btn danger twostep', type: 'button' },
      el('span', { text: label }),
      el('span', { text: 'Click again to confirm' }),
    );
    button.addEventListener('click', () => {
      if (button.dataset.armed === 'true') return run();
      button.dataset.armed = 'true';
    });
    button.addEventListener('blur', () => {
      delete button.dataset.armed;
    });
    return button;
  }

  /** The answers a question offers. The one the agent goes ahead with, or recommends, is the primary action. */
  function choices(options, primary, mark, pick) {
    if (options.length === 0) return null;
    return el(
      'ol',
      { class: 'choices' },
      options.map((option, index) => {
        const chosen = index === primary;
        const words = [el('span', { text: option }), chosen ? el('small', { text: mark }) : null];
        const name = `choice${chosen ? ' primary' : ''}`;
        return el(
          'li',
          {},
          pick
            ? el('button', { class: name, type: 'button', onclick: () => pick(index) }, words)
            : el('div', { class: name }, words),
        );
      }),
    );
  }

  function more(...children) {
    return el('details', { class: 'more' }, el('summary', { text: 'Details' }), children.flat().filter(Boolean));
  }

  function questionDetail(question, feedback) {
    const { id, options = [], recommendation, agentAnswer, askedBy = 'agent', priority } = question;
    const canAct = live && !data.readOnly;
    const canAnswer = canAct && question.mine;
    const goesAhead = !question.deferred && (priority === 'can-wait' || priority === 'fyi');
    const mark = goesAhead ? `${askedBy} is going ahead with this` : `${askedBy} recommends this`;
    const inWords = typeof recommendation === 'string';
    const answer = (body) => act({ action: 'answer', id, ...body }, feedback);
    return [
      question.context ? el('p', { text: question.context }) : null,
      question.whyUrgent ? el('p', { class: 'urgent', text: question.whyUrgent }) : null,
      question.deferred ? el('p', { text: `Deferred by ${question.deferred.by}: ${question.deferred.reason}` }) : null,
      agentAnswer
        ? el('p', {
            text: `${agentAnswer.by} was not sure (confidence ${agentAnswer.confidence}): ${agentAnswer.reason}`,
          })
        : null,
      inWords ? choices([recommendation], 0, mark, canAnswer && (() => answer({ text: recommendation }))) : null,
      choices(options, recommendation, mark, canAnswer && ((option) => answer({ option }))),
      canAnswer ? wordsForm('Answer', (text) => answer({ text }), 'Or answer in your own words') : null,
      feedback,
      more(
        facts([
          ['Goes to', `${personName(question.decider)}, because ${question.because}`],
          ['Asked', `${moment(question.askedAt)} by ${askedBy}`],
          ['Kind', question.kind],
          ['Paths', question.paths?.join(', '), true],
          ['Id', id, true],
        ]),
        canAnswer
          ? wordsForm('Defer', (reason) => act({ action: 'defer', id, reason }, feedback), 'Why it has to wait')
          : null,
        canAct ? confirmButton('Withdraw question', () => act({ action: 'cancel', id }, feedback)) : null,
      ),
    ];
  }

  function answerDetail(decision, feedback) {
    const { id, options = [], assumed, assumedBy } = decision;
    const mine = live && !data.readOnly && decision.awaiting === data.me;
    const confirm = () => act({ action: 'confirm', id }, feedback);
    const change = (body) => act({ action: 'answer', id, ...body }, feedback);
    const mark = `${assumedBy} answered this`;
    return [
      decision.reason ? el('p', { text: decision.reason }) : null,
      assumed === undefined ? choices([decision.decision], 0, mark, mine && confirm) : null,
      choices(options, assumed, mark, mine && ((option) => (option === assumed ? confirm() : change({ option })))),
      mine ? wordsForm('Answer', (text) => change({ text }), 'Or answer in your own words') : null,
      feedback,
      more(
        facts([
          ['Confidence', decision.confidence],
          ['Waiting for', personName(decision.awaiting)],
          ['Answered', moment(decision.decidedAt)],
          ['File', decision.file, true],
        ]),
      ),
    ];
  }

  function decisionDetail(decision, feedback) {
    const { id, options = [], chosen, overturned, accountable, decidedBy } = decision;
    return [
      choices(options, chosen, 'chosen'),
      facts([
        ['Note', decision.note],
        ['Reason', decision.reason],
        ['Decided', `${moment(decision.decidedAt)} by ${personName(decidedBy)}`],
        ['Accountable', accountable && accountable !== decidedBy ? personName(accountable) : undefined],
        ['Overturned', overturned ? 'yes, the answer differs from the assumption' : undefined],
        ['Replaced by', decision.supersededBy, true],
        ['Kind', decision.kind],
        ['Areas', decision.areas?.join(', ')],
        ['Paths', decision.paths?.join(', '), true],
        ['Asked by', decision.askedBy],
        ['File', decision.file, true],
      ]),
      live && !data.readOnly && decision.followUp === 'open'
        ? el('button', {
            class: 'btn',
            type: 'button',
            text: 'The code matches now',
            onclick: () => act({ action: 'resolve', id }, feedback),
          })
        : null,
      feedback,
    ];
  }

  function item(key, cells, detail) {
    const id = `detail-${key}`;
    const expanded = open === key;
    const panel = el('div', { class: 'detail', id, hidden: !expanded });
    if (expanded) panel.append(...detail(el('div', { class: 'feedback', role: 'alert' })).filter(Boolean));
    const row = el(
      'button',
      {
        class: 'row',
        type: 'button',
        'aria-expanded': String(expanded),
        'aria-controls': id,
        'data-key': key,
        onclick: () => {
          open = open === key ? null : key;
          render(key);
        },
      },
      cells,
    );
    return el('li', {}, row, panel);
  }

  function block(name, cls, items, ...after) {
    if (items.length === 0) return null;
    const heading = name === undefined ? null : el('h2', { text: name });
    return el('section', { class: cls }, heading, el('ul', { class: 'list' }, items), after);
  }

  function questionItem(question) {
    const { priority, askedBy = 'agent', askedAt, mine, decider } = question;
    const pressing = priority === 'urgent' || priority === 'blocking';
    return item(
      `q-${question.id}`,
      [
        el('span', { class: 'title', text: question.question }),
        el(
          'span',
          { class: 'meta', title: moment(askedAt) },
          pressing ? el('b', { class: priority, text: priority === 'urgent' ? 'Urgent' : 'Blocking' }) : null,
          el('span', { text: `${askedBy}, ${ago(askedAt)}` }),
          mine ? null : el('span', { text: `waits for ${shortName(decider)}` }),
        ),
      ],
      (feedback) => questionDetail(question, feedback),
    );
  }

  function answerItem(decision) {
    const { assumedBy, awaiting, decidedAt } = decision;
    return item(
      `a-${decision.id}`,
      [
        el('span', { class: 'title', text: decision.question }),
        el(
          'span',
          { class: 'meta', title: moment(decidedAt) },
          el('span', { text: `answered by ${assumedBy}, ${ago(decidedAt)}` }),
          awaiting === data.me ? null : el('span', { text: `waits for ${shortName(awaiting)}` }),
        ),
      ],
      (feedback) => answerDetail(decision, feedback),
    );
  }

  function decisionItem(decision) {
    const { status, decidedBy, decidedAt, followUp, chosen } = decision;
    const key = `d-${decision.id}`;
    const who = { assumed: 'assumed', superseded: 'replaced' }[status] ?? shortName(decidedBy);
    return item(
      key,
      [
        el('span', { class: 'title', text: decision.question }),
        open === key && chosen !== undefined ? null : el('span', { class: 'answer', text: decision.decision }),
        el(
          'span',
          { class: 'meta', title: moment(decidedAt) },
          el('span', { text: `${who}, ${day(decidedAt)}` }),
          followUp === 'open' ? el('b', { class: 'blocking', text: 'Code to change' }) : null,
        ),
      ],
      (feedback) => decisionDetail(decision, feedback),
    );
  }

  function waitingLine(count) {
    if (data.me === undefined) return null;
    const words = count === 1 ? '1 question waits for you' : `${count} questions wait for you`;
    return el('h1', { text: count === 0 ? 'Nothing waits for you' : words });
  }

  function sections() {
    const questions = data.questions.filter((found) =>
      matches(found.id, found.question, found.decider, found.askedBy, found.kind, found.paths, found.options),
    );
    const answers = data.agentAnswers.filter((found) =>
      matches(found.id, found.question, found.decision, found.assumedBy, found.awaiting, found.reason),
    );
    const waiting = new Set([...data.questions, ...data.agentAnswers].map(({ id }) => id));
    const decisions = data.decisions.filter(
      (found) =>
        !waiting.has(found.id) &&
        matches(
          found.id,
          found.question,
          found.decision,
          found.decidedBy,
          found.kind,
          found.areas,
          found.paths,
          found.reason,
          found.note,
        ),
    );
    const isMine = (found) => found.mine || (data.me !== undefined && found.awaiting === data.me);
    const mine = [...questions.filter(isMine).map(questionItem), ...answers.filter(isMine).map(answerItem)];
    const others = [
      ...questions.filter((found) => !isMine(found)).map(questionItem),
      ...answers.filter((found) => !isMine(found)).map(answerItem),
    ];
    const shown = allDecisions || query !== '' ? decisions : decisions.slice(0, RECENT);
    const rest = el('button', {
      class: 'btn',
      type: 'button',
      text: `Show all ${decisions.length}`,
      onclick: () => {
        allDecisions = true;
        render();
      },
    });
    const found = [
      block(query === '' ? undefined : 'For you', 'mine', mine),
      block(data.me ? 'Waiting for others' : 'Open questions', 'others', others),
      block('Decided', 'decided', shown.map(decisionItem), shown.length < decisions.length ? rest : null),
    ].filter(Boolean);
    if (found.length > 0) return query === '' ? [waitingLine(mine.length), ...found] : found;
    const nothing = query === '' ? 'No agent has asked anything yet' : 'Nothing matches';
    return [el('h1', { text: nothing })];
  }

  function render(focusKey) {
    document
      .getElementById('who')
      .replaceChildren(
        live && data.me
          ? el('span', {}, 'Acting as ', el('b', { text: personName(data.me) }))
          : el('span', { text: live ? 'Read only' : `Snapshot from ${moment(data.generatedAt)}` }),
      );
    document.getElementById('repo').textContent = data.repo;
    const main = document.getElementById('main');
    const keys = new Set([
      ...data.questions.map((question) => `q-${question.id}`),
      ...data.agentAnswers.map((decision) => `a-${decision.id}`),
      ...data.decisions.map((decision) => `d-${decision.id}`),
    ]);
    if (open !== null && !keys.has(open)) open = null;
    main.replaceChildren(...sections().filter(Boolean));
    if (focusKey) main.querySelector(`.row[data-key="${CSS.escape(focusKey)}"]`)?.focus();
  }

  function rows() {
    return [...document.querySelectorAll('.row')];
  }

  function move(step) {
    const all = rows();
    if (all.length === 0) return;
    const at = all.indexOf(document.activeElement);
    const next = at === -1 ? (step > 0 ? 0 : all.length - 1) : Math.min(all.length - 1, Math.max(0, at + step));
    all[next].focus();
    all[next].scrollIntoView({ block: 'nearest' });
  }

  const search = document.getElementById('search');
  search.addEventListener('input', () => {
    query = search.value.trim().toLowerCase();
    render();
  });

  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
    if (event.key === 'Escape') {
      if (event.target === search) {
        search.value = '';
        query = '';
        search.blur();
        render();
      } else if (open !== null) {
        const key = open;
        open = null;
        render(key);
      }
      return;
    }
    if (typing) return;
    if (event.key === '/') {
      event.preventDefault();
      search.focus();
    } else if (event.key === 'j' || event.key === 'ArrowDown') {
      event.preventDefault();
      move(1);
    } else if (event.key === 'k' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1);
    }
  });

  render();
})();
