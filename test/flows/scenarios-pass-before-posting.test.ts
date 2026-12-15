// The promise is "TWD scenarios that already pass". Every new version runs its scenarios in headless
// Chrome before anyone sees it; if some fail, the model gets the failures and fixes them first.

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setScenarioCheck } from '../../src/agent/agent.ts';
import { config } from '../../src/config.ts';
import type { ScenarioReport } from '../../src/prototype/scenarios.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { decide, scriptedModel } from '../helpers/scripted-model.ts';
import { slackWorkspace } from '../helpers/slack-workspace.ts';

const BROKEN = `<main id="app"><button role="switch" aria-checked="true">Email</button></main>
<script>it('email is on', async () => { twd.should(await screenDom.findByRole('switch'), 'be.checked'); });</script>`;
const FIXED_ASSERT = `'have.attr', 'aria-checked', 'true'`;

const pass = (passed: number): ScenarioReport => ({ passed, failed: [], skipped: 0, pageErrors: [], ms: 900 });
const fail = (passed: number, name: string, error: string): ScenarioReport =>
  ({ passed, failed: [{ name, error }], skipped: 0, pageErrors: [], ms: 900 });

describe('Scenarios pass before a version is posted', () => {
  const net = fakeFetch();
  after(() => { net.restore(); setScenarioCheck(null); });
  const slack = slackWorkspace(net);
  const model = scriptedModel();
  const checked: string[] = [];
  const reports: (ScenarioReport | { unavailable: string })[] = [];
  setScenarioCheck(async (html) => {
    checked.push(html);
    const next = reports.shift();
    if (!next) throw new Error('The story did not expect another scenario run');
    return next;
  });
  const comment = (root: Awaited<ReturnType<typeof slack.post>>) => slack.botReplies(root).filter((m) => m.html).at(-1)!.text!;

  test('Scenarios that pass: the version is posted, saying how many pass', async () => {
    model.willDo(decide.write('settings.html', BROKEN.replace(`'be.checked'`, FIXED_ASSERT)), decide.reply('Here is a first version.'));
    reports.push(pass(4));

    const root = await slack.ask('U_ANA', 'notification settings');

    assert.equal(checked.at(-1), slack.versions(root)[0].html, 'what was checked is what was posted');
    assert.match(comment(root), /^Here is a first version\.\n\n.*4 TWD scenarios pass/);
    assert.equal(model.calls(), 2, 'no extra model call');
  });

  test('A failing scenario is fixed before anyone sees it', async () => {
    const calls = model.calls();
    model.willDo(
      decide.write('settings.html', BROKEN), decide.reply('Here is a first version.'),
      decide.edit({ old: `'be.checked'`, new: FIXED_ASSERT }), decide.reply('Fixed the assertion.'),
    );
    reports.push(fail(3, 'Settings > email is on', 'Assertion failed: Expected element to be checked'), pass(4));

    const root = await slack.ask('U_ANA', 'notification settings');

    const fixPrompt = model.saw(calls + 2);
    assert.ok(fixPrompt.includes('Settings > email is on') && fixPrompt.includes('Expected element to be checked'), 'the model got the failure');
    assert.ok(fixPrompt.includes(`'be.checked'`), 'and the prototype as it was checked');
    const versions = slack.versions(root);
    assert.equal(versions.length, 1, 'only the fixed version is posted');
    assert.ok(versions[0].html.includes(FIXED_ASSERT));
    assert.match(comment(root), /^Here is a first version\.\n\n.*4 TWD scenarios pass/, 'the team reads about the version, not the fix');
  });

  test('Still failing after three fixes: it is posted, and the team is told which scenario fails', async () => {
    model.willDo(
      decide.write('settings.html', BROKEN), decide.reply('Here is a first version.'),
      decide.edit({ old: 'Email', new: 'Email alerts' }), decide.reply('Tried a fix.'),
      decide.edit({ old: 'Email alerts', new: 'Email' }), decide.reply('Tried another fix.'),
      decide.edit({ old: 'Email', new: 'Email alerts' }), decide.reply('One last try.'),
    );
    const failing = fail(3, 'Settings > email is on', 'Assertion failed: Expected element to be checked');
    reports.push(failing, failing, failing, failing);

    const root = await slack.ask('U_ANA', 'notification settings');

    assert.equal(slack.versions(root).length, 1);
    assert.match(comment(root), /1 of 4 TWD scenarios fails: "Settings > email is on"/);
    assert.equal(model.pending(), 0);
  });

  test('The model stops answering during a fix: the version is posted as it is, saying what fails', async () => {
    const timeout = config.modelTimeoutMs;
    config.modelTimeoutMs = 60; // stands for the 8 minutes
    try {
      model.willDo(decide.write('settings.html', BROKEN), decide.reply('Here is a first version.'));
      model.willHang(2); // the fix round, after the two calls that write the page
      reports.push(fail(3, 'Settings > email is on', 'Assertion failed: Expected element to be checked'));

      const root = await slack.ask('U_ANA', 'notification settings');

      assert.equal(slack.versions(root).length, 1);
      assert.match(comment(root), /1 of 4 TWD scenarios fails: "Settings > email is on"/);
    } finally {
      config.modelTimeoutMs = timeout;
    }
  });

  test('A fix that makes things worse is not posted: the version that passed the most is', async () => {
    model.willDo(
      decide.write('settings.html', BROKEN), decide.reply('Here is a first version.'),
      decide.edit({ old: 'Email', new: 'Email alerts' }), decide.reply('Tried a fix.'),
      decide.edit({ old: '<main id="app">', new: '<main id="app" v-if="broken">' }), decide.reply('Tried another fix.'),
      decide.edit({ old: 'Email alerts', new: 'Email' }), decide.reply('One last try.'),
    );
    const loads = 'Loading the prototype';
    reports.push(fail(2, 'Settings > email is on', 'failed'), fail(3, 'Settings > email is on', 'failed'),
      { passed: 0, failed: [{ name: loads, error: 'the page did not load' }], skipped: 0, pageErrors: [], ms: 900 },
      fail(2, 'Settings > email is on', 'failed'));

    const root = await slack.ask('U_ANA', 'notification settings');

    const [posted] = slack.versions(root);
    assert.ok(posted.html.includes('Email alerts') && !posted.html.includes('v-if="broken"'), 'the version after the first fix (3 of 4)');
    assert.match(comment(root), /1 of 4 TWD scenarios fails/, 'and its own result');
    assert.equal(model.pending(), 0);
  });

  test('Classes the design never declared are fixed too, even when every scenario passes', async () => {
    const calls = model.calls();
    model.willDo(
      decide.write('settings.html', BROKEN.replace(`'be.checked'`, FIXED_ASSERT).replace('<main', '<h1 class="text-h3">Settings</h1><main')),
      decide.reply('Here is a first version.'),
      decide.edit({ old: '<h1', new: '<style type="text/tailwindcss">@theme { --text-h3: 34px; }</style><h1' }), decide.reply('Declared the type scale.'),
    );
    reports.push({ ...pass(4), unstyled: ['text-h3'] }, pass(4));

    const root = await slack.ask('U_ANA', 'notification settings');

    const fixPrompt = model.saw(calls + 2);
    assert.ok(fixPrompt.includes('all 4 passed') && fixPrompt.includes('text-h3') && fixPrompt.includes('@theme'),
      'the model is told which classes have no style and where they go');
    const [posted] = slack.versions(root);
    assert.ok(posted.html.includes('--text-h3'), 'the version posted declares them');
    assert.match(comment(root), /4 TWD scenarios pass/);
  });

  test('Without a headless browser, versions are posted as before', async () => {
    model.willDo(decide.write('settings.html', BROKEN), decide.reply('Here is a first version.'));
    reports.push({ unavailable: 'no headless browser' });

    const root = await slack.ask('U_ANA', 'notification settings');

    assert.equal(comment(root), 'Here is a first version.');
  });

  test('A version that is only an answer runs nothing', async () => {
    model.willDo(decide.reply('Errors show under the form.'));

    await slack.ask('U_ANA', 'where do errors show?');

    assert.equal(reports.length, 0);
  });
});
