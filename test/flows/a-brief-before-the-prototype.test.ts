// A one-line request leaves the model to fill the gaps blind, and the first prototype takes minutes. So a
// thread starts with a brief the whole product trio can read in seconds: what people can do, how it will
// look, what is assumed, with the details for development in brief.md. The prototype comes when someone
// presses "Make the prototype", and "Start over" rebuilds it from everything agreed, without the old one.

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setBriefFirst } from '../../src/slack/turn.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { githubRepo } from '../helpers/github-repo.ts';
import { decide, scriptedModel } from '../helpers/scripted-model.ts';
import { slackWorkspace } from '../helpers/slack-workspace.ts';

const SUMMARY = `*Admin panel* — workspace admins change how the karma bot behaves.

*What people can do*
• An admin changes the karma channel and saves

*How it will look*
• The Settings screen as it is today

*Assuming* (reply if any is wrong)
• The channel is picked from a list`;
const DETAILS = '# Admin panel\n\n## Code it follows\n- src/pages/settings.tsx\n\n## Data\n- DEV (proposed): PUT /api/admin/settings';
const V1 = '<main id="app"><h1>Settings</h1><label>Karma channel ID <input></label></main>';

describe('A thread starts with a brief, and the prototype comes when someone asks for it', () => {
  const net = fakeFetch();
  setBriefFirst(true);
  after(() => { net.restore(); setBriefFirst(false); });
  const slack = slackWorkspace(net);
  githubRepo(net, 'acme/web', { files: { 'design/DESIGN.md': '# Acme', 'src/pages/settings.tsx': 'export const Settings = () => null;' } });
  const model = scriptedModel();
  let thread: Awaited<ReturnType<typeof slack.post>>;

  test('Ana asks for a screen: she gets a brief to read, with the details for development attached, and no prototype yet', async () => {
    model.willDo(decide.read('src/pages/settings.tsx'), decide.brief(SUMMARY, DETAILS), decide.reply('Done.'));

    thread = await slack.post('U_ANA', slack.mention('an admin panel for the karma bot in <https://github.com/acme/web>'));

    assert.ok(model.saw(0).includes('This is the first turn of the thread'), 'the model knew this turn is the brief');
    assert.equal(slack.versions(thread).length, 0, 'no prototype yet');
    const [file] = slack.attachments(thread);
    assert.equal(file.name, 'brief.md');
    assert.equal(file.text, SUMMARY, 'the message is the brief for product and design');
    assert.match(file.content, /src\/pages\/settings\.tsx/, 'and brief.md has what development needs');
    const controls = slack.controls(thread)!;
    assert.deepEqual(slack.buttons(controls), ['Make the prototype']);
    assert.match(slack.textOf(controls), /The prototype is for trying the idea and agreeing on it\. Development builds the real thing from it\./,
      'nobody takes the prototype for the finished product');
  });

  test('Bruno corrects an assumption: a new brief replaces the old one, whose button goes away', async () => {
    const first = slack.controls(thread)!;
    model.willDo(decide.brief(SUMMARY.replace('picked from a list', 'typed as an ID (C0123ABCD)'), DETAILS), decide.reply('Done.'));

    await slack.post('U_BRUNO', slack.mention('there is no channel list, it is the channel ID'), { thread });

    assert.equal(slack.versions(thread).length, 0);
    assert.deepEqual(slack.buttons(slack.thread(thread).find((m) => m.ts === first.ts)), [], 'the old brief has no button');
    assert.match(slack.attachments(thread).at(-1)!.text, /typed as an ID/);
    assert.deepEqual(slack.buttons(slack.controls(thread)), ['Make the prototype']);
  });

  test('Ana presses "Make the prototype": the prototype is built from the brief and its details', async () => {
    const calls = model.calls();
    model.willDo(decide.write('admin-panel.html', V1), decide.reply('*Admin panel* — first version.'));
    const briefControls = slack.controls(thread)!;

    await slack.click('U_ANA', briefControls, 'Make the prototype');

    const seen = model.saw(calls);
    assert.ok(seen.includes('typed as an ID') && seen.includes('PUT /api/admin/settings'), 'the model built from the brief and brief.md');
    assert.ok(!seen.includes('This is the first turn of the thread'), 'this turn builds');
    assert.equal(slack.versions(thread).length, 1);
    assert.match(slack.textOf(slack.thread(thread).find((m) => m.ts === briefControls.ts)), /Prototype requested by <@U_ANA>/);
    assert.deepEqual(slack.buttons(slack.controls(thread)), ['Approve and open PR', 'Start over']);
  });

  test('A second press on an old brief builds nothing', async () => {
    const calls = model.calls();
    const old = slack.thread(thread).filter((m) => slack.buttons(m).length === 0 && /Replaced by a newer brief/.test(slack.textOf(m)))[0];
    const stale = { ...old, blocks: [{ type: 'actions', elements: [{ type: 'button', action_id: 'twd_build', text: { type: 'plain_text', text: 'Make the prototype' }, value: 'brief' }] }] };

    await slack.click('U_BRUNO', stale as any, 'Make the prototype', { asSeen: true });

    assert.equal(model.calls(), calls, 'the model was not called');
    assert.match(slack.ephemerals.at(-1)!.text, /already made \(v1\)/);
  });

  test('Bruno presses "Start over": a new prototype from everything agreed, without the old one', async () => {
    const calls = model.calls();
    model.willDo(decide.write('admin-panel.html', V1.replace('Settings', 'Admin panel')), decide.reply('*Admin panel* — started over.'));

    await slack.click('U_BRUNO', slack.controls(thread)!, 'Start over');

    const seen = model.saw(calls);
    assert.ok(!seen.includes('Current prototype') && !seen.includes('<h1>Settings</h1>'), 'the old prototype is left out');
    assert.ok(seen.includes('pressed Start over') && seen.includes('typed as an ID'), 'and the model works from the thread');
    const versions = slack.versions(thread);
    assert.equal(versions.length, 2);
    assert.match(versions[1].html, /Admin panel/);
    assert.deepEqual(slack.buttons(slack.controls(thread)), ['Approve and open PR', 'Back to v1', 'Start over']);
  });
});
