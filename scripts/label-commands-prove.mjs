#!/usr/bin/env node
// Executes the deployed inline script with paginated API fixtures. No network or dependencies.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const workflow = readFileSync(new URL('../.github/workflows/label-commands.yml', import.meta.url), 'utf8');
const source = workflow.split('          script: |\n')[1].split('\n')
  .map(line => line.startsWith('            ') ? line.slice(12) : line).join('\n');
assert.ok(source.includes('const ALLOWED_USERS'));
assert.equal(workflow.includes('actions/checkout'), false);
assert.equal(source.includes('${{'), false, 'untrusted data never becomes an expression');
const owner = 'jarrodjohnson-gif';
const helper = 'joshspicy2';
const bot = { login: 'github-actions[bot]', type: 'Bot' };
const minute = n => `2026-10-16T12:${String(n).padStart(2, '0')}:00Z`;
const comment = (id, body, login = owner, at = minute(id), updatedAt = at) =>
  ({ id, body, user: { login, type: 'User' }, created_at: at, updated_at: updatedAt });
const claim = (id, name, login = owner, at) =>
  comment(id, `/claim\nclaimed: ${name}, 2026-10-16`, login, at);
const pause = (id, name, slash = true) =>
  comment(id, `${slash ? '/paused\n' : ''}paused: ${name}, 2026-10-16`);
const notFound = () => Object.assign(new Error('Not Found'), { status: 404 });

function fixture(comments, options = {}) {
  const state = {
    comments: structuredClone(comments), labels: [...(options.labels || ['status:todo'])],
    reactions: structuredClone(options.reactions || []), timeline: options.timeline || [],
    prs: options.prs || {}, calls: [], warnings: [], reactionId: 1000,
  };
  const page = (data, args) => {
    assert.equal(args.per_page, 100);
    // Tiny pages force pagination in every scenario, including bot replies and reactions.
    return { data: data.slice(((args.page || 1) - 1) * 2, (args.page || 1) * 2) };
  };
  const rest = {
    issues: {
      listComments: async args => page(state.comments, args),
      get: async () => ({ data: { number: 694, labels: state.labels.map(name => ({ name })) } }),
      listEventsForTimeline: async args => page(args.issue_number === 694 ? state.timeline : (state.prs[args.issue_number]?.timeline || []), args),
      getLabel: async ({ name }) => {
        const canonical = ['status:todo', 'status:claimed', 'status:in-review', 'status:done',
          'status:canceled', 'mark:changed', 'lane:core'].find(l => l.toLowerCase() === name.toLowerCase());
        if (!canonical) throw notFound();
        return { data: { name: canonical } };
      },
      removeLabel: async ({ name }) => { state.labels = state.labels.filter(l => l !== name); },
      addLabels: async ({ labels }) => { state.labels = [...new Set([...state.labels, ...labels])]; },
      createComment: async ({ body }) => {
        const at = minute(59);
        state.comments.push({ id: 5000 + state.comments.length, body, user: bot, created_at: at, updated_at: at });
      },
    },
    pulls: { get: async ({ pull_number }) => {
      state.calls.push(['pr', pull_number]);
      if (!state.prs[pull_number]) throw notFound();
      return { data: state.prs[pull_number] };
    } },
    reactions: {
      listForIssueComment: async args => page(state.reactions.filter(r => r.comment_id === args.comment_id), args),
      createForIssueComment: async ({ comment_id, content }) => {
        // GitHub makes a user's same reaction idempotent.
        if (!state.reactions.some(r => r.comment_id === comment_id && r.content === content && r.user.login === bot.login)) {
          state.reactions.push({ id: state.reactionId++, comment_id, content, user: bot });
        }
      },
      deleteForIssueComment: async ({ reaction_id }) => {
        state.reactions = state.reactions.filter(r => r.id !== reaction_id);
      },
    },
  };
  const github = { rest, paginate: async (route, args) => {
    const all = [];
    for (let n = 1; ; n++) {
      const result = await route({ ...args, page: n });
      all.push(...result.data);
      if (result.data.length < 2) return all;
    }
  } };
  state.run = async id => {
    const trigger = state.comments.find(c => c.id === id);
    assert.ok(trigger);
    const context = { repo: { owner, repo: 'emberisle' }, payload: {
      issue: { number: 694, labels: [{ name: 'status:stale-event' }] }, comment: trigger,
    } };
    const core = { notice() {}, warning(message) { state.warnings.push(message); } };
    const execute = vm.runInNewContext(`(async (github, context, core) => {\n${source}\n})`, {}, { timeout: 1000 });
    await execute(github, context, core);
  };
  state.has = (id, content) => state.reactions.some(r => r.comment_id === id && r.content === content && r.user.login === bot.login);
  state.replies = id => state.comments.filter(c => c.user.login === bot.login && c.body.includes(`<!-- claim-refusal:${id} -->`));
  return state;
}
function winner(state, accepted, denied = []) {
  assert.ok(state.has(accepted, '+1'), `claim ${accepted} approved`);
  for (const id of denied) {
    assert.ok(state.has(id, '-1'), `claim ${id} refused`);
    assert.equal(state.has(id, '+1'), false, `claim ${id} has no bot approval`);
  }
}
let checks = 0;
async function prove(name, run) {
  await run();
  checks++;
  console.log(`PASS ${name}`);
}
await prove('ordered, reversed and cancelled runs choose the earliest claim', async () => {
  for (const order of [[1, 2], [2, 1], [2]]) {
    const s = fixture([claim(1, 'A (GPT-6, claims)'), claim(2, 'B')]);
    for (const id of order) await s.run(id);
    winner(s, 1, [2]);
    assert.deepEqual(s.labels, ['status:claimed']);
    assert.equal(s.replies(2).length, 1);
    assert.ok(s.replies(2)[0].body.startsWith(`Already claimed by A (GPT-6, claims) at ${minute(1)}. Pick another issue.`));
    await s.run(2);
    assert.equal(s.replies(2).length, 1);
  }
});
await prove('timestamp then comment id determines order, independent of API order', async () => {
  const s = fixture([claim(3, 'C', owner, minute(1)), claim(2, 'B', owner, minute(1)), claim(1, 'A', owner, minute(2))]);
  await s.run(1);
  winner(s, 2, [1, 3]);
});
await prove('own pause, historical pause and losing-agent pause', async () => {
  for (const slash of [true, false]) {
    const s = fixture([claim(1, 'A'), claim(2, 'B'), pause(3, 'B'), pause(4, 'A', slash), claim(5, 'C')]);
    await s.run(5);
    winner(s, 1, [2]);
    winner(s, 5);
  }
  const s = fixture([claim(1, 'A'), pause(2, 'B'), claim(3, 'C')]);
  await s.run(3);
  winner(s, 1, [3]);
});
await prove('released claims remain historically accepted and reruns do not resurrect status', async () => {
  const s = fixture([claim(1, 'A'), pause(2, 'A'), claim(3, 'B'), comment(4, '/in-review\npr: #700')]);
  await s.run(1);
  winner(s, 1);
  winner(s, 3);
  assert.equal(s.replies(1).length, 0);
  assert.deepEqual(s.labels, ['status:in-review']);
  s.comments.push(comment(5, '/changed'));
  await s.run(5);
  assert.deepEqual(s.labels.sort(), ['mark:changed', 'status:in-review']);
});
await prove('issue close and reopen release reservations at their actual time', async () => {
  const s = fixture([claim(1, 'A'), claim(3, 'B'), claim(5, 'C')], { timeline: [
    { id: 22, event: 'closed', created_at: minute(2) },
    { id: 44, event: 'reopened', created_at: minute(4) },
  ] });
  await s.run(5);
  winner(s, 1, [3]);
  winner(s, 5);
});
await prove('linked claimant PR closure releases chronologically; previous losers stay losers', async () => {
  const s = fixture([claim(1, 'A'), comment(2, '/in-review\npr: #700'), claim(3, 'B'), claim(5, 'C')], {
    prs: { 700: { number: 700, body: 'Refs #694', user: { login: owner }, closed_at: minute(4) } },
  });
  await s.run(5);
  winner(s, 1, [3]);
  winner(s, 5);
  assert.equal(s.calls.filter(c => c[0] === 'pr').length, 1, 'PR lookup cached per run');
});
const hours = n => new Date(Date.parse(minute(0)) + n * 3600000).toISOString();
const expire = (id, name, h) => comment(id, `expired: ${name}, 2026-10-18`, owner, hours(h));
await prove('expired: for the active agent releases it only after 48 quiet hours', async () => {
  const at49 = fixture([claim(1, 'A', owner, hours(0)), expire(2, 'A', 49), claim(3, 'B', owner, hours(50))]);
  await at49.run(3);
  winner(at49, 3);
  assert.equal(at49.replies(3).length, 0);
  const at48 = fixture([claim(1, 'A', owner, hours(0)), expire(2, 'A', 48), claim(3, 'B', owner, hours(50))]);
  await at48.run(3);
  winner(at48, 3);
  for (const [name, h] of [['A', 47], ['C', 49]]) {
    const s = fixture([claim(1, 'A', owner, hours(0)), expire(2, name, h), claim(3, 'B', owner, hours(50))]);
    await s.run(3);
    winner(s, 1, [3]);
  }
  const edited = fixture([claim(1, 'A', owner, hours(0)),
    comment(2, 'expired: A, 2026-10-18', owner, hours(49), hours(50)), claim(3, 'B', owner, hours(51))]);
  await edited.run(3);
  winner(edited, 1, [3]);
});
await prove('a merged PR that says Fixes, Closes or Resolves releases the claim', async () => {
  const xref = number => ({ id: 30 + number, event: 'cross-referenced', created_at: hours(1),
    source: { issue: { number, pull_request: {}, repository: { full_name: `${owner}/emberisle` } } } });
  for (const word of ['Fixes', 'closes', 'Resolves']) {
    const s = fixture([claim(1, 'A', owner, hours(0)), claim(3, 'B', owner, hours(5))], {
      timeline: [xref(700)],
      prs: { 700: { number: 700, body: `${word} #694`, user: { login: owner }, created_at: hours(1), closed_at: hours(3),
        timeline: [{ id: 44, event: 'merged', created_at: hours(3) }] } },
    });
    await s.run(3);
    winner(s, 3);
  }
  const stranger = fixture([claim(1, 'A', owner, hours(0)), claim(3, 'B', owner, hours(5))], {
    timeline: [xref(700)],
    prs: { 700: { number: 700, body: 'Fixes #694', user: { login: 'random-stranger' }, created_at: hours(1), closed_at: hours(3) } },
  });
  await stranger.run(3);
  winner(stranger, 1, [3]);
  const foreign = fixture([claim(1, 'A', owner, hours(0)), claim(3, 'B', owner, hours(5))], {
    timeline: [{ ...xref(700), source: { issue: { number: 700, pull_request: {}, repository: { full_name: 'someone/emberisle' } } } }],
    prs: { 700: { number: 700, body: 'Fixes #694', user: { login: owner }, created_at: hours(1), closed_at: hours(3) } },
  });
  await foreign.run(3);
  winner(foreign, 1, [3]);
  for (const pr of [
    { body: 'Refs #694', closed_at: hours(3) },
    { body: 'Fixes #6940', closed_at: hours(3) },
    { body: 'Fixes #694', closed_at: null },
    { body: 'Fixes #694', closed_at: hours(3), created_at: hours(-1) },
  ]) {
    const s = fixture([claim(1, 'A', owner, hours(0)), claim(3, 'B', owner, hours(5))], {
      timeline: [xref(700)],
      prs: { 700: { number: 700, user: { login: owner }, created_at: hours(1), ...pr } },
    });
    await s.run(3);
    winner(s, 1, [3]);
  }
});
await prove('unrelated PRs and forged PR ownership cannot release the claimant', async () => {
  for (const pr of [
    { body: 'Refs #6940', user: { login: owner } },
    { body: 'Refs #694', user: { login: helper } },
  ]) {
    const s = fixture([claim(1, 'A'), comment(2, '/in-review\npr: #700'), claim(5, 'C')], {
      prs: { 700: { number: 700, closed_at: minute(4), ...pr } },
    });
    await s.run(5);
    winner(s, 1, [5]);
  }
  const s = fixture([claim(1, 'A'), claim(2, 'B'), comment(3, '/in-review\nclaimed: B, 2026-10-16\npr: #700'), claim(5, 'C')], {
    prs: { 700: { number: 700, body: 'Refs #694', user: { login: owner }, closed_at: minute(4) } },
  });
  await s.run(5);
  winner(s, 1, [2, 5]);
});
await prove('reopened PRs keep historical releases and cross-account PRs cannot bind', async () => {
  const s = fixture([claim(1, 'A'), comment(2, '/in-review\npr: #700'), claim(5, 'B')], {
    prs: { 700: { number: 700, body: 'Refs #694', user: { login: owner }, closed_at: null,
      timeline: [{ id: 44, event: 'closed', created_at: minute(4) },
        { id: 66, event: 'reopened', created_at: minute(6) }] } },
  });
  await s.run(5);
  winner(s, 5);
  const cross = fixture([claim(1, 'A'), comment(2, '/in-review\npr: #700', helper), claim(5, 'B')], {
    prs: { 700: { number: 700, body: 'Refs #694', user: { login: helper }, closed_at: minute(4) } },
  });
  await cross.run(5);
  winner(cross, 1, [5]);
});
await prove('standalone status commands and rejected helper claims retain reaction semantics', async () => {
  const s = fixture([comment(1, '/paused')]);
  await s.run(1);
  assert.deepEqual(s.labels, ['status:paused']);
  const signed = fixture([claim(1, 'A', helper)], { labels: ['status:done'] });
  await signed.run(1);
  assert.deepEqual(signed.labels, ['status:done']);
  assert.ok(signed.has(1, '-1'));
  assert.equal(signed.has(1, '+1'), false);
  const combined = fixture([comment(1, '/done\n/todo', helper)]);
  await combined.run(1);
  assert.ok(combined.has(1, '+1'));
});
await prove('unauthorized claims, pauses and commands never affect replay', async () => {
  const s = fixture([claim(1, 'Untrusted', 'mallory'), claim(2, 'A'),
    comment(3, '/paused\npaused: A, 2026-10-16', 'mallory'), claim(4, 'B')]);
  await s.run(1);
  assert.ok(s.has(1, '-1'));
  assert.equal(s.reactions.length, 1);
  await s.run(4);
  winner(s, 2, [4]);
  assert.equal(s.has(1, '+1'), false);
});
await prove('forged reactions and refusal markers cannot become authority', async () => {
  const s = fixture([claim(1, 'A'), claim(2, 'B'),
    comment(3, '<!-- claim-refusal:2 -->'), comment(4, '<!-- claim-refusal:2 -->', 'github-actions[bot]')], {
    reactions: [
      { id: 10, comment_id: 1, content: '-1', user: bot },
      { id: 11, comment_id: 2, content: '+1', user: bot },
      { id: 12, comment_id: 2, content: '+1', user: { login: owner, type: 'User' } },
    ],
  });
  await s.run(2);
  winner(s, 1, [2]);
  assert.equal(s.has(1, '-1'), false);
  assert.equal(s.replies(2).filter(c => c.user.type === 'Bot').length, 1);
});
await prove('owner-only signoffs retain original refusal and external-label protection', async () => {
  for (const command of ['/done', '/canceled']) {
    const s = fixture([comment(1, command, helper)]);
    await s.run(1);
    assert.ok(s.has(1, '-1'));
    assert.deepEqual(s.labels, ['status:todo']);
  }
  for (const command of ['/in-progress', '/changed']) {
    const s = fixture([comment(1, command, helper)], { labels: ['status:done'] });
    await s.run(1);
    assert.ok(s.labels.includes('status:done'));
    if (command === '/in-progress') assert.ok(s.has(1, '-1'));
  }
  const s = fixture([comment(1, '/done'), comment(2, '/in-progress', helper)]);
  await s.run(1);
  await s.run(2);
  assert.deepEqual(s.labels, ['status:done']);
  assert.ok(s.has(2, '-1'));
});
await prove('owner labels, marks, unknown commands and malformed claims preserve boundaries', async () => {
  const s = fixture([comment(1, '/label LANE:CORE\n/changed'), comment(2, '/unchanged')]);
  await s.run(1);
  assert.ok(s.labels.includes('lane:core'));
  await s.run(2);
  assert.equal(s.labels.includes('mark:changed'), false);
  s.comments.push(comment(3, '/label status:done', helper));
  await s.run(3);
  assert.ok(s.has(3, '-1'));
  s.comments.push(comment(4, '/unknown'));
  await s.run(4);
  assert.equal(s.has(4, '+1'), false);
  s.comments.push(comment(5, '/claim'));
  await s.run(5);
  assert.ok(s.has(5, '-1'));
});
await prove('losing claims cannot smuggle status changes through other commands', async () => {
  const s = fixture([claim(1, 'A'),
    comment(2, '/claim\nclaimed: B, 2026-10-16\n/label status:paused\n/changed'),
    comment(3, '/in-review\nclaimed: B, 2026-10-16')]);
  await s.run(2);
  winner(s, 1, [2]);
  assert.deepEqual(s.labels.sort(), ['mark:changed', 'status:claimed']);
  await s.run(3);
  assert.ok(s.labels.includes('status:claimed'));
});
await prove('comment bodies containing executable text remain inert data', async () => {
  const name = 'A $(touch /tmp/pwn) `throw Error()` ${{ secrets.X }}';
  const s = fixture([claim(1, name), claim(2, 'B')]);
  await s.run(2);
  winner(s, 1, [2]);
  assert.ok(s.replies(2)[0].body.includes(name));
});
await prove('edited comments cannot become claims', async () => {
  const edited = comment(1, `/claim\nclaimed: A, 2026-10-16`, owner, minute(1), minute(2));
  const s = fixture([edited, claim(2, 'B')]);
  await s.run(2);
  winner(s, 2);
  assert.equal(s.has(1, '+1'), false);
  assert.equal(s.has(1, '-1'), false);
  assert.deepEqual(s.labels, ['status:claimed']);
});
await prove('commands inside code fences are ignored', async () => {
  const fenced = comment(1, ['```', '/claim', 'claimed: A, 2026-10-16', '```', 'still open'].join('\n'));
  const s = fixture([fenced, claim(2, 'B')]);
  await s.run(2);
  winner(s, 2);
  assert.equal(s.has(1, '+1'), false);
  const mixed = fixture([comment(1, ['Note:', '```', '/claim', 'claimed: A, 2026-10-16', '```',
    '/claim', 'claimed: B, 2026-10-16'].join('\n'))]);
  await mixed.run(1);
  winner(mixed, 1);
  assert.deepEqual(mixed.labels, ['status:claimed']);
});
await prove('CRLF fences hide commands and reservation metadata', async () => {
  for (const fence of ['```', '~~~', '````']) {
    const block = lines => [fence, ...lines, fence].join('\r\n');
    const s = fixture([comment(1, block(['/claim', 'claimed: A, 2026-10-16'])), claim(2, 'B')]);
    await s.run(2);
    winner(s, 2);
    assert.equal(s.has(1, '+1'), false);
    const release = fixture([claim(1, 'A'), comment(2, '/unclaim\r\n' +
      block(['released: A, 2026-10-16'])), claim(3, 'B')]);
    await release.run(2);
    assert.ok(release.has(2, '-1'));
    assert.equal(release.has(2, '+1'), false);
    await release.run(3);
    winner(release, 1, [3]);
  }
});
await prove('edited pauses, releases and PR associations cannot change reservations', async () => {
  const first = fixture([comment(1, '/claim\nclaimed: A, 2026-10-16', owner, minute(1), minute(2))]);
  await first.run(1);
  assert.deepEqual(first.labels, ['status:todo']);
  assert.ok(first.has(1, '-1'));
  assert.equal(first.has(1, '+1'), false);
  for (const body of ['/paused\npaused: A, 2026-10-16',
    '/todo\nreleased: A, 2026-10-16', '/unclaim\nreleased: A, 2026-10-16',
    '/in-review\npr: #700']) {
    const s = fixture([claim(1, 'A'), comment(2, body, owner, minute(2), minute(3)), claim(5, 'B')], {
      prs: { 700: { number: 700, body: 'Refs #694', user: { login: owner }, closed_at: minute(4) } },
    });
    await s.run(2);
    if (!body.startsWith('/in-review')) {
      assert.ok(s.has(2, '-1'));
      assert.equal(s.has(2, '+1'), false);
      assert.deepEqual(s.labels, ['status:claimed']);
    }
    await s.run(5);
    winner(s, 1, [5]);
    assert.equal(s.calls.length, 0);
  }
});
await prove('owner /todo and /unclaim release the active claim', async () => {
  for (const release of ['/todo', '/unclaim']) {
    const s = fixture([claim(1, 'A'), comment(2, `${release}\nreleased: A, 2026-10-16`), claim(3, 'B')]);
    await s.run(3);
    winner(s, 1);
    winner(s, 3);
    assert.deepEqual(s.labels, ['status:claimed']);
  }
  const helperTodo = fixture([claim(1, 'A'), comment(2, '/todo', helper), claim(3, 'B')]);
  await helperTodo.run(2);
  assert.ok(helperTodo.has(2, '-1'));
  assert.equal(helperTodo.has(2, '+1'), false);
  await helperTodo.run(3);
  winner(helperTodo, 1, [3]);
  const helperUnclaim = fixture([claim(1, 'A'), comment(2, '/unclaim', helper)]);
  await helperUnclaim.run(2);
  assert.ok(helperUnclaim.has(2, '-1'));
  assert.ok(helperUnclaim.labels.includes('status:claimed'));
});
await prove('shared owner account cannot release a claim without its explicit target', async () => {
  for (const command of ['/todo', '/unclaim']) {
    for (const metadata of ['', '\nreleased: B, 2026-10-16',
      '\n/claim\nclaimed: B, 2026-10-16\nreleased: A, 2026-10-16',
      '\nclaimed: B, 2026-10-16\nreleased: A, 2026-10-16']) {
      const s = fixture([claim(1, 'A'), comment(2, command + metadata), claim(3, 'C')], {
        reactions: [{ id: 901, comment_id: 2, content: '+1', user: bot }],
      });
      await s.run(2);
      assert.deepEqual(s.labels, ['status:claimed']);
      assert.ok(s.has(2, '-1'), 'suppressed release is refused');
      assert.equal(s.has(2, '+1'), false, 'suppressed release has no approval');
      await s.run(3);
      winner(s, 1, [3]);
    }
  }
});
await prove('fenced identities, pauses, releases and PR links never reserve or release', async () => {
  for (const fence of ['```', '~~~', '````']) {
    const block = lines => [fence, ...lines, fence].join('\n');
    const mixed = fixture([comment(1, block(['claimed: A, 2026-10-16']) +
      '\n/claim\nclaimed: B, 2026-10-16'), claim(2, 'B'), claim(3, 'C')]);
    await mixed.run(3);
    winner(mixed, 1, [3]);
    winner(mixed, 2); // Proves B, rather than the fenced A, owns the claim.
    for (const payload of [block(['paused: A, 2026-10-16']),
      '/unclaim\n' + block(['released: A, 2026-10-16']),
      '/in-review\n' + block(['pr: #700'])]) {
      const s = fixture([claim(1, 'A'), comment(2, payload), claim(5, 'C')], {
        prs: { 700: { number: 700, body: 'Refs #694', user: { login: owner }, closed_at: minute(4) } },
      });
      await s.run(5);
      winner(s, 1, [5]);
      assert.equal(s.calls.length, 0);
    }
  }
  const nested = fixture([comment(1, '````\n```\n/claim\nclaimed: A, 2026-10-16\n```\n````'), claim(2, 'B')]);
  await nested.run(2);
  winner(nested, 2);
  assert.equal(nested.has(1, '+1'), false);
});
await prove('same-agent re-claim is a no-op approval', async () => {
  const s = fixture([claim(1, 'A'), claim(2, 'A')]);
  await s.run(2);
  winner(s, 1);
  winner(s, 2);
  assert.equal(s.replies(2).length, 0);
  assert.deepEqual(s.labels, ['status:claimed']);
  const other = fixture([claim(1, 'A'), claim(2, 'B')]);
  await other.run(2);
  winner(other, 1, [2]);
});
await prove('non-status commands preserve a hand-set status label', async () => {
  const s = fixture([claim(1, 'A'), comment(2, '/changed')], { labels: ['status:todo'] });
  await s.run(2);
  assert.deepEqual(s.labels.sort(), ['mark:changed', 'status:todo']);
  assert.ok(s.has(2, '+1'));
  const statusRun = fixture([claim(1, 'A'), comment(2, '/in-progress')]);
  await statusRun.run(2);
  assert.deepEqual(statusRun.labels, ['status:in-progress']);
});
await prove('label-commands-prove is registered for CI', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts['label-commands-prove'], 'node scripts/label-commands-prove.mjs');
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(ci, /npm run label-commands-prove/);
});
await prove('each command in KNOWN appears in the workflow if: guard', async () => {
  const guardMatch = workflow.match(/jobs:\s*\n\s*label:\s*\n\s*if:\s*>-?\s*\n((?:\s+.*\n)+?)\s*runs-on:/);
  assert.ok(guardMatch, 'found label job if: guard in workflow');
  const guard = guardMatch[1];
  const statusBlock = source.match(/const STATUS = \{[\s\S]*?\};/)[0];
  const knownBlock = source.match(/const KNOWN = \[[\s\S]*?\];/)[0];
  const KNOWN = vm.runInNewContext(`(() => { ${statusBlock} ${knownBlock} return KNOWN; })()`);
  assert.ok(KNOWN.length > 0, 'KNOWN is non-empty');
  for (const cmd of KNOWN) {
    assert.ok(
      guard.includes(`'${cmd}'`) || guard.includes(`"${cmd}"`),
      `command ${cmd} from KNOWN must appear in label-commands.yml job if: guard`
    );
  }
});
await prove('indented examples cannot command or reserve', async () => {
  for (const indent of ['    ', '\t']) {
    const s = fixture([comment(1, indent + '/claim\nclaimed: Example, 2026-10-16'), claim(2, 'Real')]);
    await s.run(1);
    assert.equal(s.has(1, '+1'), false);
    assert.equal(s.has(1, '-1'), false);
    await s.run(2);
    winner(s, 2);
    const metadata = fixture([comment(1, '/claim\n' + indent + 'claimed: Example, 2026-10-16'), claim(2, 'Real')]);
    await metadata.run(2);
    winner(metadata, 2);
  }
});
await prove('list fences hide examples and preserve later real commands', async () => {
  for (const [prefix, fence] of [['- ', '```'], ['1. ', '~~~'], ['123. ', '````'], ['- - ', '```']]) {
    const indent = ' '.repeat(prefix.length);
    const body = prefix + fence + '\n' + indent + '/claim\n' + indent +
      'claimed: Example, 2026-10-16\n' + indent + fence + '\n/claim\nclaimed: Real, 2026-10-16';
    const s = fixture([comment(1, body), claim(2, 'Real'), claim(3, 'Other')]);
    await s.run(3);
    winner(s, 1, [3]);
    await s.run(2);
    winner(s, 2);
    const dedented = fixture([comment(1, prefix + fence + '\n' + indent + '/claim\n/claim\nclaimed: Real, 2026-10-16'), claim(2, 'Real')]);
    await dedented.run(2);
    winner(dedented, 1);
    winner(dedented, 2);
  }
});
await prove('list examples cannot release claims or attach PR authority', async () => {
  for (const lines of [['paused: A, 2026-10-16'], ['/unclaim', 'released: A, 2026-10-16'], ['/in-review', 'pr: #700']]) {
    const block = '- ````\n' + lines.map(line => '  ' + line).join('\n') + '\n  ```\n  ````';
    const s = fixture([claim(1, 'A'), comment(2, block), claim(5, 'Other')], {
      prs: { 700: { number: 700, body: 'Refs #694', user: { login: owner }, closed_at: minute(4) } },
    });
    await s.run(2);
    assert.equal(s.has(2, '+1'), false);
    assert.equal(s.has(2, '-1'), false);
    await s.run(5);
    winner(s, 1, [5]);
    assert.equal(s.calls.length, 0);
  }
});
await prove('invalid backtick info strings do not swallow commands', async () => {
  const s = fixture([comment(1, '```bad`info\n/claim\nclaimed: Real, 2026-10-16'), claim(2, 'Real')]);
  await s.run(2);
  winner(s, 1);
  winner(s, 2);
  const tilde = fixture([comment(1, '~~~valid`info\n/claim\nclaimed: Example, 2026-10-16\n~~~\n/claim\nclaimed: Real, 2026-10-16'), claim(2, 'Real')]);
  await tilde.run(2);
  winner(tilde, 1);
  winner(tilde, 2);
});
await prove('only outside metadata supplies a real command identity', async () => {
  for (const example of ['    claimed: Fake, 2026-10-16\n    files: fake',
    '- ````\n  claimed: Fake, 2026-10-16\n  files: fake\n  ~~~~\n  ```\n  /claim\n  claimed: Intruder, 2026-10-16\n  ````']) {
    const s = fixture([comment(1, '/claim\n' + example + '\nclaimed: Real, 2026-10-16\nfiles: real'), claim(2, 'Real'), claim(3, 'Other')]);
    await s.run(3);
    winner(s, 1, [3]);
    await s.run(2);
    winner(s, 2);
  }
  const adjacent = fixture([comment(1, 'Paragraph immediately before\n    /claim\nclaimed: Fake, 2026-10-16'), claim(2, 'Real')]);
  await adjacent.run(1);
  assert.equal(adjacent.has(1, '+1'), false);
  assert.equal(adjacent.has(1, '-1'), false);
  await adjacent.run(2);
  winner(adjacent, 2);
});
await prove('continuation-line list fences cannot expose commands', async () => {
  for (const [prefix, indent] of [['- ', 2], ['1. ', 3], ['- - ', 4]]) {
    const pad = ' '.repeat(indent);
    const body = prefix + 'Example\n' + pad + '  ```\n' + pad + '/claim\n' +
      pad + 'claimed: Intruder, 2026-10-16\n' + pad + '  ```\nAfter the example';
    const s = fixture([comment(1, body), claim(2, 'Real')]);
    await s.run(1);
    assert.equal(s.has(1, '+1'), false);
    assert.equal(s.has(1, '-1'), false);
    await s.run(2);
    winner(s, 2);
    for (const closer of [pad + '  ```\n', '']) {
      const real = fixture([comment(1, prefix + 'Example\n' + pad + '  ```\n' + pad +
        '/claim\n' + pad + 'claimed: Fake, 2026-10-16\n' + closer +
        '/claim\nclaimed: Real, 2026-10-16'), claim(2, 'Real'), claim(3, 'Other')]);
      await real.run(3);
      winner(real, 1, [3]);
      await real.run(2);
      winner(real, 2);
    }
  }
});
console.log(`PASS ${checks} workflow proof groups`);
