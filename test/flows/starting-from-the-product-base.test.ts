// The neutral template fills every gap with its own look: a top bar in an app with a sidebar, an email and
// password sign-in in an app that signs in with Slack. A repo can keep a base, design/base.html, with the
// app's shell, sign-in and components wired like a prototype: prototypes for that repo start from it.

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { githubRepo } from '../helpers/github-repo.ts';
import { decide, scriptedModel } from '../helpers/scripted-model.ts';
import { slackWorkspace } from '../helpers/slack-workspace.ts';
import { DESIGN_MD, LOGIN_V1 } from './fixtures.ts';

const BASE = `<aside><nav aria-label="Main"><a href="#/">Dashboard</a></nav></aside>
<main id="app"><button>Continue with Slack</button></main>`;

describe('Prototypes start from the product base when the repo has one', () => {
  const net = fakeFetch();
  after(() => net.restore());
  const slack = slackWorkspace(net);
  githubRepo(net, 'acme/web', { files: { 'design/DESIGN.md': DESIGN_MD, 'design/base.html': BASE } });
  githubRepo(net, 'acme/landing', { files: { 'design/DESIGN.md': DESIGN_MD } });
  const model = scriptedModel();

  test('With a base, the model starts from it instead of the neutral template', async () => {
    model.willDo(decide.write('settings.html', LOGIN_V1), decide.reply('Settings, in the app shell.'));

    await slack.post('U_ANA', slack.mention('a settings page for <https://github.com/acme/web>'));

    const seen = model.saw(model.calls() - 2);
    assert.ok(seen.includes('Continue with Slack') && seen.includes('This product has a base'), 'the base is the reference template');
    assert.ok(!seen.includes('Your projects'), 'the neutral template is left out');
  });

  test('Without one, prototypes start from the neutral template as before', async () => {
    model.willDo(decide.write('pricing.html', LOGIN_V1), decide.reply('Pricing.'));

    await slack.post('U_ANA', slack.mention('a pricing page for <https://github.com/acme/landing>'));

    const seen = model.saw(model.calls() - 2);
    assert.ok(seen.includes('Your projects') && !seen.includes('This product has a base'));
  });
});
