export type ChatMessage = { role: 'user'; content: string } | { role: 'assistant'; content: string };

/** The prototype being worked on in this turn. Starts as the last .html the bot posted in the thread. */
export type PrototypeState = {
  filename: string;
  html: string | null;
  changed: boolean;
  /** Tool calls made this turn, for the logs (e.g. "write:16339", "edit:2", "pr:#6"). */
  calls: string[];
  pr?: { url: string; number: number; branch: string };
  /** An approved prototype loaded from the repo this turn, as merged: posted unchanged, it is not approved again. */
  loaded?: { dir: string; html: string };
  /** The brief written this turn: the Slack message, and brief.md with the details for development. */
  brief?: { summary: string; details: string };
};

/**
 * The repo linked in the thread, its design guide and its base (null when the repo has none). The base,
 * design/base.html, is a copy of the app's shell, sign-in and components that prototypes start from instead
 * of the neutral template. `ref` pins the code reads to a commit; only the evals set it, so their results
 * stay comparable while the repo moves on.
 */
export type DesignContext = { repo: string; guide: string | null; base?: string | null; ref?: string } | null;

/**
 * What the turn knows beyond the messages: the linked repo, where the thread lives, whether someone
 * pressed Approve (the only way a pull request gets opened), and what kind of turn it is:
 * - brief: the first turn of a thread writes a brief, never a prototype;
 * - fresh: someone pressed Start over, so the current prototype is left out and a new one is written.
 */
export type TurnContext = {
  design: DesignContext;
  threadUrl?: string;
  approved?: boolean;
  issue?: number | null;
  brief?: boolean;
  fresh?: boolean;
};
