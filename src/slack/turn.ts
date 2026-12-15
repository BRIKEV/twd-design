import type { WebClient } from '@slack/web-api';
import { config } from '../config.ts';
import { ModelTimeoutError, runDesignAgent } from '../agent/agent.ts';
import type { DesignContext } from '../agent/types.ts';
import { AppNotInstalledError } from '../github/client.ts';
import { BASE_FILE, readRepoFile } from '../github/files.ts';
import { errorFields, log } from '../log.ts';
import { askRepoBlocks, briefBlocks, briefReplacedBlocks, nextStepsBlocks, replacedBlocks } from './blocks.ts';
import { BRIEF_FILE, loadThread, UI, type NextSteps } from './thread.ts';

// In-memory only: avoids two runs on the same thread at once, lets someone stop a running turn,
// and lets shutdown wait for running turns.
const running = new Map<string, AbortController>();
let accepting = true;

/** Stop starting new turns and resolve when the running ones finish (or the timeout passes). */
export async function drainTurns(timeoutMs: number) {
  accepting = false;
  const deadline = Date.now() + timeoutMs;
  while (running.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
  return running.size;
}

export const isAccepting = () => accepting;
export const isBusy = (channel: string, threadTs: string) => running.has(`${channel}:${threadTs}`);

/** Someone pressed Stop: the running turn on that thread ends without posting its version. */
export function stopTurn(channel: string, threadTs: string, user: string) {
  running.get(`${channel}:${threadTs}`)?.abort({ user });
}

/**
 * approved: someone pressed Approve. build: someone pressed Make the prototype under the brief.
 * fresh: someone pressed Start over.
 */
type Turn = {
  client: WebClient; botUserId: string; channel: string; threadTs: string; messageTs: string;
  approved?: boolean; build?: boolean; fresh?: boolean;
};

/**
 * Shows that the bot is working, with the best Slack offers:
 * 1. agent sessions: Slack's indicator with its Stop button (apps declared as agents);
 * 2. the older assistant status, "is working…" under the thread;
 * 3. an hourglass reaction on the message.
 */
async function showWorking(client: WebClient, channel: string, threadTs: string, messageTs: string) {
  const session = (s: 'processing' | 'active') => client.agents.sessions.setStatus({ channel_id: channel, thread_ts: threadTs, status: s });
  try {
    await session('processing');
    return () => session('active').catch(() => {});
  } catch { /* not an agent: try the next one */ }

  const status = (s: string) => client.assistant.threads.setStatus({ channel_id: channel, thread_ts: threadTs, status: s });
  try {
    await status('is working on it…');
    return () => status('').catch(() => {});
  } catch {
    const reaction = { channel, timestamp: messageTs, name: 'hourglass_flowing_sand' };
    await client.reactions.add(reaction).catch(() => {});
    return () => client.reactions.remove(reaction).catch(() => {});
  }
}

type NewVersion = {
  channel: string;
  threadTs: string;
  filename: string;
  html: string;
  comment: string;
  version: number;
  turn: number;
  repo: string | null;
  previous?: NextSteps;
  approvedAt?: string;
};

/** Posts a version with the buttons under it, and takes the buttons off the one it replaces. */
export async function postVersion(client: WebClient, v: NewVersion) {
  await client.files.uploadV2({
    channel_id: v.channel,
    thread_ts: v.threadTs,
    filename: v.filename,
    title: v.filename,
    content: v.html,
    initial_comment: v.comment,
  });
  if (v.previous) {
    await client.chat
      .update({ channel: v.channel, ts: v.previous.ts, text: `v${v.previous.version}: replaced by v${v.version}`, blocks: replacedBlocks(v.previous.version, v.version) })
      .catch((err) => log.warn('could not update the previous buttons', errorFields(err)));
  }
  await client.chat.postMessage({
    channel: v.channel,
    thread_ts: v.threadTs,
    text: `v${v.version}: approve it, or mention me in the thread to change it`,
    blocks: nextStepsBlocks({ version: v.version, turn: v.turn, maxTurns: config.maxTurnsPerThread, repo: v.repo, github: config.github.enabled, approvedAt: v.approvedAt }),
    metadata: { event_type: UI, event_payload: { kind: 'next_steps', version: v.version, turn: v.turn } },
  });
}

/** Posts a brief with brief.md attached and the Make the prototype button, replacing the previous brief's button. */
async function postBrief(client: WebClient, b: { channel: string; threadTs: string; summary: string; details: string; previousTs?: string }) {
  await client.files.uploadV2({
    channel_id: b.channel,
    thread_ts: b.threadTs,
    filename: BRIEF_FILE,
    title: BRIEF_FILE,
    content: `${b.details}\n`,
    initial_comment: b.summary,
  });
  if (b.previousTs) {
    await client.chat
      .update({ channel: b.channel, ts: b.previousTs, text: 'Replaced by a newer brief', blocks: briefReplacedBlocks() })
      .catch((err) => log.warn('could not update the previous brief', errorFields(err)));
  }
  await client.chat.postMessage({
    channel: b.channel,
    thread_ts: b.threadTs,
    text: 'Make the prototype, or mention me in the thread to adjust the brief',
    blocks: briefBlocks(),
    metadata: { event_type: UI, event_payload: { kind: 'brief' } },
  });
}

/** One bot turn: read the thread, run the agent, post the new version (or the answer) in the thread. */
export async function handleTurn({ client, botUserId, channel, threadTs, messageTs, approved, build, fresh }: Turn) {
  const say = (text: string) => client.chat.postMessage({ channel, thread_ts: threadTs, text });
  const key = `${channel}:${threadTs}`;
  if (!accepting) {
    await say('Restarting right now, ask again in a minute.');
    return;
  }
  if (running.has(key)) {
    await say('Still working on the previous version, give me a moment.');
    return;
  }
  const stop = new AbortController();
  running.set(key, stop);
  let doneWorking: (() => Promise<unknown>) | undefined;

  try {
    const { history, state, botTurns, askedRepo, repo, issue, versions, nextSteps, briefTs } = await loadThread(client, botUserId, channel, threadTs);
    if (botTurns >= config.maxTurnsPerThread) {
      await say(`This thread hit the ${config.maxTurnsPerThread}-turn limit. Start a new thread to keep going.`);
      return;
    }

    // Before the first version, a repo makes everything better (its guide, the issue, the PR): ask once.
    if (!repo && !versions.length && !askedRepo && !approved && config.github.enabled) {
      await client.chat.postMessage({
        channel,
        thread_ts: threadTs,
        text: 'Which repo is this for? Pick it, or design without a repo.',
        blocks: askRepoBlocks(),
        metadata: { event_type: UI, event_payload: { kind: 'ask_repo' } },
      });
      return;
    }

    doneWorking = await showWorking(client, channel, threadTs, messageTs);
    let design: DesignContext = null;
    if (repo && config.github.enabled) {
      try {
        const [guide, base] = await Promise.all([readRepoFile(repo, 'design/DESIGN.md'), readRepoFile(repo, BASE_FILE)]);
        design = { repo, guide, base };
      } catch (err) {
        if (!(err instanceof AppNotInstalledError)) throw err;
        await say(`I can't read *${repo}*: the GitHub App isn't installed there. <${err.installUrl}|Install it on that repo> and ask again.`);
        return;
      }
    }

    const threadUrl = await client.chat
      .getPermalink({ channel, message_ts: threadTs })
      .then((r) => r.permalink)
      .catch(() => undefined);

    // Until there is a prototype, a turn writes the brief; the button under it builds.
    const brief = config.brief && !versions.length && !approved && !build && !fresh;
    const started = Date.now();
    const { text, usage, scenarios } = await runDesignAgent(history, state, { design, threadUrl, approved, issue, brief, fresh }, stop.signal);
    log.info('turn', {
      thread: key,
      turn: botTurns + 1,
      kind: brief ? 'brief' : fresh ? 'start-over' : undefined,
      repo,
      designGuide: design?.guide?.length ?? null,
      base: design?.base?.length ?? null,
      ms: Date.now() - started,
      calls: state.calls,
      pr: state.pr?.url,
      changed: state.changed,
      bytes: state.html?.length,
      stopped: stop.signal.aborted || undefined,
      usage,
    });

    if (stop.signal.aborted) {
      const { user } = stop.signal.reason as { user: string };
      await say(`Stopped by <@${user}>. ${versions.length ? `v${versions.length} is still the current version.` : 'Nothing was posted.'}`);
      return;
    }

    const reply = text?.trim() || 'Done.';
    if (state.brief) {
      await postBrief(client, { channel, threadTs, ...state.brief, previousTs: briefTs });
    } else if (state.changed && state.html) {
      const total = scenarios ? scenarios.passed + scenarios.failed.length : 0;
      const checked = !scenarios ? ''
        : scenarios.failed.length
          ? `\n\n_:warning: ${scenarios.failed.length} of ${total} TWD scenarios ${scenarios.failed.length === 1 ? 'fails' : 'fail'}: ${scenarios.failed.map((f) => `"${f.name}"`).join(', ')}. Ask me to fix it._`
          : `\n\n_:white_check_mark: ${total} TWD scenarios pass in headless Chrome._`;
      await postVersion(client, {
        channel,
        threadTs,
        filename: state.filename,
        html: state.html,
        comment: reply + checked,
        version: versions.length + 1,
        turn: botTurns + 1,
        repo,
        previous: nextSteps,
        // Loaded from the repo and not changed: it is the approved prototype, there is nothing to approve.
        approvedAt: state.loaded && state.html === state.loaded.html ? state.loaded.dir : undefined,
      });
    } else {
      await say(reply);
    }
  } catch (err) {
    log.error('turn failed', { thread: key, ...errorFields(err) });
    if (err instanceof ModelTimeoutError) {
      await say(`${err.message} Nothing new was posted: ask again, and if it keeps happening the model provider may be down.`);
      return;
    }
    await say(`Something failed: ${(err as Error).message}`);
  } finally {
    running.delete(key);
    await doneWorking?.();
  }
}
