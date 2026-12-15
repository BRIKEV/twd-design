// A prototype approved in one thread is merged into the repo at design/prototypes/<issue>-<feature>/. Another
// thread can start from it ("the admin panel approved in #80") instead of rebuilding what was agreed.

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../../src/config.ts';
import { findPrototype } from '../../src/agent/tools.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { githubRepo } from '../helpers/github-repo.ts';
import { decide, scriptedModel } from '../helpers/scripted-model.ts';
import { slackWorkspace } from '../helpers/slack-workspace.ts';
import { DESIGN_MD } from './fixtures.ts';

const APPROVED = '<main id="app"><h1>Admin panel</h1><label>Karma channel ID <input></label></main>';
const INTENT = '# Admin panel\n\n## Acceptance criteria\n- An admin saves the karma channel ID';

describe('A new thread starts from a prototype approved in another one', () => {
  const net = fakeFetch();
  const brief = config.brief;
  config.brief = true;
  after(() => { net.restore(); config.brief = brief; });
  const slack = slackWorkspace(net);
  githubRepo(net, 'acme/web', {
    files: {
      'design/DESIGN.md': DESIGN_MD,
      'design/prototypes/80-admin-panel/index.html': APPROVED,
      'design/prototypes/80-admin-panel/intent.md': INTENT,
      'design/prototypes/71-my-karma/index.html': '<main id="app">My karma</main>',
    },
  });
  const model = scriptedModel();
  let thread: Awaited<ReturnType<typeof slack.post>>;

  test('Ana points to the prototype approved in #80: it is the first version here, with what was agreed, and no brief', async () => {
    model.willDo(decide.load('80'), decide.reply('The admin panel approved in #80, as it was merged.'));

    thread = await slack.post('U_ANA', slack.mention('in <https://github.com/acme/web> start from the admin panel prototype approved in #80'));

    assert.ok(model.lastSaw().includes('An admin saves the karma channel ID'), 'the model read its intent.md');
    const [v1] = slack.versions(thread);
    assert.equal(v1.html, APPROVED, 'the approved prototype, as merged');
    assert.equal(v1.name, 'admin-panel.html');
    assert.equal(slack.attachments(thread).length, 0, 'no brief: it was agreed in the other thread');
    const controls = slack.controls(thread)!;
    assert.deepEqual(slack.buttons(controls), ['Start over'], 'nothing to approve: it is approved already');
    assert.match(slack.textOf(controls), /Already approved: merged at `design\/prototypes\/80-admin-panel`/);
  });

  test('Once it changes, the new version can be approved', async () => {
    model.willDo(decide.edit({ old: '<h1>Admin panel</h1>', new: '<h1>Workspace settings</h1>' }), decide.reply('Renamed.'));

    await slack.post('U_ANA', slack.mention('call it Workspace settings'), { thread });

    assert.match(slack.versions(thread)[1].html, /Workspace settings/);
    assert.deepEqual(slack.buttons(slack.controls(thread)), ['Approve and open PR', 'Back to v1', 'Start over']);
  });

  test('A search that matches nothing lists the approved prototypes, and loads nothing', async () => {
    model.willDo(decide.load('onboarding'), decide.reply('There is no approved onboarding prototype.'));

    const other = await slack.post('U_ANA', slack.mention('in <https://github.com/acme/web> start from the approved onboarding'));

    assert.deepEqual(model.lastToolResult().approved, ['71-my-karma', '80-admin-panel']);
    assert.equal(slack.versions(other).length, 0);
  });

  test('Found by issue number first, then by the words of the feature', () => {
    const folders = ['71-my-karma', '80-admin-panel', 'onboarding-flow'];
    assert.equal(findPrototype(folders, '#80'), '80-admin-panel');
    assert.equal(findPrototype(folders, 'the admin panel'), '80-admin-panel');
    assert.equal(findPrototype(folders, 'onboarding'), 'onboarding-flow');
    assert.equal(findPrototype(folders, '99'), null);
  });
});
