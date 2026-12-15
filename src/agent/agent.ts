import { Agent } from '@mastra/core/agent';
import type { MastraModelConfig } from '@mastra/core/llm';
import type { TracingContext } from '@mastra/core/observability';
import { config } from '../config.ts';
import { runScenarios, type ScenarioCheck, type ScenarioReport } from '../prototype/scenarios.ts';
import { loadInstructions } from './instructions.ts';
import { prototypeTools } from './tools.ts';
import type { ChatMessage, DesignContext, PrototypeState, TurnContext } from './types.ts';

// GLM takes `thinking` in the request body; Mastra passes it through from providerOptions keyed by
// the provider id (zai or zai-coding-plan). Other providers ignore it.
const provider = config.model.id.split('/')[0];
const providerOptions =
  provider.startsWith('zai') && !config.model.thinking
    ? { [provider]: { thinking: { type: 'disabled' } } }
    : undefined;

// Always MODEL in production. Tests swap in a scripted model to replay whole conversations.
let model: MastraModelConfig = config.model.id;
export const setModel = (m: MastraModelConfig) => { model = m; };

// Headless Chrome in production. Tests plug in a fake, or null to skip it.
let checkScenarios: ScenarioCheck | null = config.scenarioCheck ? runScenarios : null;
export const setScenarioCheck = (c: ScenarioCheck | null) => { checkScenarios = c; };

/** A model call that took longer than MODEL_TIMEOUT_MS: the provider stopped answering. */
export class ModelTimeoutError extends Error {
  constructor(minutes: number) {
    super(`The model didn't answer within ${minutes} minutes.`);
  }
}

/** One model call, cut at MODEL_TIMEOUT_MS (its retries included), still stoppable from Slack. */
async function generate(agent: Agent, messages: Parameters<Agent['generate']>[0], options: { abortSignal?: AbortSignal } & Record<string, unknown>) {
  const timeout = AbortSignal.timeout(config.modelTimeoutMs);
  const abortSignal = options.abortSignal ? AbortSignal.any([options.abortSignal, timeout]) : timeout;
  const timedOut = () => timeout.aborted && !options.abortSignal?.aborted;
  try {
    const result = await agent.generate(messages, { ...options, abortSignal } as never);
    if (timedOut()) throw new ModelTimeoutError(Math.round(config.modelTimeoutMs / 60_000));
    return result;
  } catch (err) {
    if (timedOut() && !(err instanceof ModelTimeoutError)) throw new ModelTimeoutError(Math.round(config.modelTimeoutMs / 60_000));
    throw err;
  }
}

const BRIEF_TURN = `

## This turn

This is the first turn of the thread: write the brief with \`write_brief\`, following "The brief". You can read the
product's code; you can't write the prototype yet. If the message is only a question, answer it without a brief.
`;

const FRESH_TURN = `

## This turn

Someone pressed Start over: write a new prototype with \`write_prototype\` from the reference template and everything
agreed in this thread (the brief, the changes asked for since). There is no current prototype to keep or edit.
`;

/** Fix rounds after the first run, before the version is posted as it is. */
const FIX_ROUNDS = 3;

function fixRequest(html: string, report: ScenarioReport) {
  const total = report.passed + report.failed.length;
  const failures = report.failed.map((f) => `- ${f.name}: ${f.error}`).join('\n');
  const errors = report.pageErrors.length ? `\n\nErrors in the page:\n${report.pageErrors.map((e) => `- ${e}`).join('\n')}` : '';
  const scenarios = report.failed.length
    ? `The TWD scenarios of this version ran in headless Chrome. ${report.failed.length} of ${total} failed:\n${failures}${errors}`
    : `The TWD scenarios of this version ran in headless Chrome and all ${total} passed.${errors}`;
  const unstyled = report.unstyled?.length
    ? `\n\nThese classes produce no CSS, so those elements render unstyled: ${report.unstyled.join(', ')}. Declare each token in ` +
      '@theme with the design guide\'s values (`--color-<name>`, `--text-<name>` with `--text-<name>--line-height` and ' +
      '`--text-<name>--font-weight`, `--radius-<name>`…), or use a class that exists. Change no scenario for this.'
    : '';
  return `${scenarios}${unstyled}

Fix ${report.failed.length ? 'them' : 'it'} with edit_prototype before anyone sees this version. If a scenario asserts the wrong thing (see the TWD rules), fix the scenario; if the page doesn't do what was agreed, fix the page. Don't drop a scenario to make it pass. Reply with one short line.

The prototype as it ran:

${html}`;
}

/**
 * Runs one turn: the thread so far + design guide + current prototype in, reply text out.
 * tracingContext: only from Mastra Studio and the evals, so the model and tool calls show up in its traces.
 */
export async function runDesignAgent(history: ChatMessage[], state: PrototypeState, ctx: TurnContext, abortSignal?: AbortSignal, tracingContext?: TracingContext) {
  const agent = new Agent({
    id: 'twd-design',
    name: 'TWD Design',
    instructions: loadInstructions(ctx.design?.base) + (ctx.brief ? BRIEF_TURN : ctx.fresh ? FRESH_TURN : ''),
    model,
    tools: prototypeTools(state, ctx),
  });

  // Start over: the model never sees the current prototype, and there is nothing to edit.
  if (ctx.fresh) state.html = null;
  const messages = [...designMessages(ctx.design, ctx.issue), ...prototypeMessages(state), ...history];
  const options = { maxSteps: 16, providerOptions, abortSignal, tracingContext };
  const first = await generate(agent, messages, options);
  const usage = [first.usage];

  // A new version runs its scenarios; failures, and classes that produce no CSS, go back to the model, up to
  // FIX_ROUNDS times.
  let scenarios: ScenarioReport | undefined;
  const checks: ScenarioReport[] = [];
  // A fix can make things worse (a page that no longer loads): the version posted is the one that passed the
  // largest share of its scenarios, then the one with fewer unstyled classes, the latest of equals.
  let best: { html: string; report: ScenarioReport } | undefined;
  let checkedHtml: string | null = null;
  if (state.changed && state.html && checkScenarios) {
    let conversation = [...messages, { role: 'assistant' as const, content: first.text || 'Done.' }];
    for (let round = 0; !abortSignal?.aborted; round++) {
      const report = await checkScenarios(state.html);
      if ('unavailable' in report) break;
      scenarios = report;
      checks.push(report);
      state.calls.push(`check:${report.passed}/${report.passed + report.failed.length}`);
      if (report.unstyled?.length) state.calls.push(`unstyled:${report.unstyled.length}`);
      checkedHtml = state.html;
      if (!best || better(report, best.report)) best = { html: state.html, report };
      if ((!report.failed.length && !report.unstyled?.length) || round === FIX_ROUNDS) break;
      conversation = [...conversation, { role: 'user', content: fixRequest(state.html, report) }];
      // A fix that times out ends the rounds: the best version checked so far is posted.
      const fix = await generate(agent, conversation, options).catch((err) => {
        if (err instanceof ModelTimeoutError) return null;
        throw err;
      });
      if (!fix) break;
      usage.push(fix.usage);
      conversation = [...conversation, { role: 'assistant', content: fix.text || 'Done.' }];
    }
    // Also when a fix timed out after editing: what is posted is always a version that was checked.
    if (best && scenarios && (best.report !== scenarios || state.html !== checkedHtml)) {
      if (state.html !== best.html) state.calls.push(`kept:${best.report.passed}/${best.report.passed + best.report.failed.length}`);
      state.html = best.html;
      scenarios = best.report;
    }
  }
  return { text: first.text, usage: sumUsage(usage), scenarios, checks };
}

const share = (r: ScenarioReport) => r.passed / Math.max(1, r.passed + r.failed.length);
/** Scenarios first; between equals, fewer unstyled classes; between those, the latest. */
const better = (r: ScenarioReport, than: ScenarioReport) =>
  share(r) > share(than) || (share(r) === share(than) && (r.unstyled?.length ?? 0) <= (than.unstyled?.length ?? 0));

type Usage = { inputTokens?: number; outputTokens?: number; totalTokens?: number };
function sumUsage(all: Usage[]): Usage {
  if (all.length === 1) return all[0];
  const add = (k: keyof Usage) => all.reduce((n, u) => n + (u?.[k] ?? 0), 0);
  return { inputTokens: add('inputTokens'), outputTokens: add('outputTokens'), totalTokens: add('totalTokens') };
}

function designMessages(design: DesignContext, issue?: number | null): ChatMessage[] {
  if (!design) return [];
  const about = issue ? `\n\nThis thread is about issue #${issue} (https://github.com/${design.repo}/issues/${issue}): link it at the top of intent.md.` : '';
  const content = (design.guide
    ? `Design guide for this product, from ${design.repo} (design/DESIGN.md). Follow it: colors, typography, spacing, components and tone.\n\n${design.guide}`
    : `The product repo is ${design.repo}, but it has no design/DESIGN.md. Use the default neutral design and say so in your reply.`) + about;
  return [
    { role: 'user', content },
    { role: 'assistant', content: 'Understood, I will design with that.' },
  ];
}

function prototypeMessages(state: PrototypeState): ChatMessage[] {
  if (!state.html) return [];
  return [
    { role: 'user', content: `Current prototype (${state.filename}):\n\n${state.html}` },
    { role: 'assistant', content: 'Got it, I have the current prototype.' },
  ];
}
