import { createServer, type Server } from 'node:http';
import { Script } from 'node:vm';
import type { AddressInfo } from 'node:net';
import type { Browser } from 'puppeteer';
import { errorFields, log } from '../log.ts';

// Runs a prototype's TWD scenarios in headless Chrome, the way twd-cli does: Puppeteer only opens
// the page, the scenarios run inside it with TWD's own runner. The page is served from 127.0.0.1
// because the router uses history and hashes, which about:blank doesn't allow.

export type ScenarioFailure = { name: string; error: string };
export type ScenarioReport = {
  passed: number;
  failed: ScenarioFailure[];
  skipped: number;
  pageErrors: string[];
  ms: number;
  /** Classes the page uses that produce no CSS (a token missing from @theme): they render as plain text. */
  unstyled?: string[];
};

/** What checking a prototype answers: a report, or why there is none (no browser, the page broke). */
export type ScenarioCheck = (html: string) => Promise<ScenarioReport | { unavailable: string }>;

let browser: Promise<Browser> | undefined;
// Chrome holds ~150 MB while open. It stays open between versions of a conversation, and closes after
// a few idle minutes so a small instance (512 MB) only pays for it while people are iterating.
const IDLE_MS = 3 * 60_000;
let idleTimer: NodeJS.Timeout | undefined;

async function getBrowser() {
  clearTimeout(idleTimer);
  browser ??= import('puppeteer').then(({ default: puppeteer }) =>
    puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] }));
  try {
    return await browser;
  } catch (err) {
    browser = undefined; // try again next time
    throw err;
  }
}

export async function closeBrowser() {
  const b = browser;
  browser = undefined;
  await (await b?.catch(() => undefined))?.close().catch(() => {});
}

function serve(html: string): Promise<Server> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

type Result = { name: string; status: string; error?: string };
type Viewport = { minWidth?: number; maxWidth?: number };

/** What the page registered: every scenario, and which viewport takes which (twd-js's own answer). */
export type Registry = {
  all: string[];
  names: Record<string, string>;
  /** Ids twd-js runs at the current width; null when the prototype declares no viewports. */
  current: string[] | null;
  named: Record<string, string[]>;
  viewports: Record<string, Viewport>;
};
export type Pass = { viewport: string | null; width: number | null; ids: string[] };

const inRange = ({ minWidth, maxWidth }: Viewport, width: number) =>
  (minWidth === undefined || width >= minWidth) && (maxWidth === undefined || width <= maxWidth);

/**
 * twd-js runs only the scenarios that match the window width, so a prototype with a mobile scenario
 * needs one pass per viewport, each scenario once, the way twd-cli does it: what is in scope at the
 * base width first, then each remaining viewport at a width inside its range. `unmatched` are
 * scenarios tagged with a viewport nobody declared: they would never run.
 */
export function planPasses(r: Registry, baseWidth: number): { passes: Pass[]; unmatched: string[] } {
  if (!r.current) return { passes: [{ viewport: null, width: null, ids: r.all }], unmatched: [] };
  const assigned = new Set<string>();
  const take = (scope: string[]) => {
    const ids = r.all.filter((id) => scope.includes(id) && !assigned.has(id));
    ids.forEach((id) => assigned.add(id));
    return ids;
  };
  const passes: Pass[] = [];
  const base = take(r.current);
  if (base.length) passes.push({ viewport: null, width: null, ids: base });
  for (const [name, vp] of Object.entries(r.viewports)) {
    const ids = take(r.named[name] ?? []);
    if (!ids.length) continue;
    passes.push({ viewport: name, width: inRange(vp, baseWidth) ? baseWidth : (vp.maxWidth ?? vp.minWidth ?? baseWidth), ids });
  }
  return { passes, unmatched: r.all.filter((id) => !assigned.has(id)) };
}

// Runs in the page: the scenarios TWD registered, their full "Suite > test" names, and the viewports.
function readRegistry(): Registry {
  type Handler = { id: string; name: string; parent?: string; type: string };
  const w = window as unknown as {
    __TWD_STATE__?: { handlers: Map<string, Handler> };
    __TWD_VIEWPORTS__?: { viewports?: Record<string, { minWidth?: number; maxWidth?: number }> };
    __testRunner: any;
  };
  const handlers = Array.from(w.__TWD_STATE__?.handlers.values() ?? []);
  const byId = new Map(handlers.map((h) => [h.id, h]));
  const fullName = (h: Handler): string => (h.parent && byId.get(h.parent) ? `${fullName(byId.get(h.parent)!)} > ${h.name}` : h.name);
  const tests = handlers.filter((h) => h.type === 'test');
  const viewports = w.__TWD_VIEWPORTS__?.viewports ?? {};
  const runner = new w.__testRunner({});
  const scoped = Object.keys(viewports).length > 0 && typeof runner.viewportScope === 'function';
  const current: Set<string> | null = scoped ? runner.viewportScope() : null;
  const named: Record<string, string[]> = {};
  if (scoped) for (const name of Object.keys(viewports)) named[name] = Array.from(runner.viewportScope({ viewport: name }) ?? []);
  return {
    all: tests.map((h) => h.id),
    names: Object.fromEntries(tests.map((h) => [h.id, fullName(h)])),
    current: current ? Array.from(current) : null,
    named,
    viewports,
  };
}

// Runs in the page: the given scenarios, with TWD's own runner. A failure carries what the screen showed
// at that moment, so the fix round sees why ("Loading…", an empty list) instead of fixing blind.
function runInPage(ids: string[], names: Record<string, string>): Promise<Result[]> {
  const results: Result[] = [];
  const screen = () => {
    const app = document.querySelector('#app') as HTMLElement | null;
    if (!app) return '\nThe page has no #app: the Vue app did not mount. The errors in the page say why.';
    const text = app.innerText.replace(/\n\s*\n+/g, '\n').trim();
    const shown = text.length > 600 ? `${text.slice(0, 600)}…` : text;
    return `\nThe screen (#app) showed:\n${shown || '(nothing)'}`;
  };
  // When a role query finds nothing, or more than one, the roles and names the page does have: the fix round
  // sees `button "Apply"` instead of guessing why `button "Apply coupon"` is missing. twd-js 1.16 prints them
  // with logRoles; older prototypes don't have it and get the screen text only.
  const roles = (message: string) => {
    const logRoles = (window as any).TWD?.logRoles;
    if (!logRoles || !/Unable to find (an accessible element with the )?role|Found multiple elements with the role/.test(message)) return '';
    const listed = (el: Element) => {
      const out: string[] = [];
      const log = console.log;
      console.log = (...a: unknown[]) => out.push(a.join(' '));
      try { logRoles(el); } catch { /* nothing to list */ } finally { console.log = log; }
      return out.join('\n').split(/^-{10,}$/m).flatMap((block) => {
        const role = block.match(/^\s*([\w-]+):/m)?.[1];
        if (!role || ['main', 'generic', 'paragraph'].includes(role)) return [];
        const named = [...block.matchAll(/Name "(.*)":/g)].map((n) => (n[1] ? `${role} "${n[1]}"` : role));
        return named.length ? named : [role];
      }).join(', ');
    };
    // The app shell may be a header, a sidebar or both: its outermost header, aside and nav outside #app.
    const shell = Array.from(document.querySelectorAll('header, aside, nav'))
      .filter((el) => !el.closest('#app, dialog, #twd-sidebar-root')
        && !el.parentElement?.closest('header, aside, nav'));
    const places: [string, Element | null][] = [
      ['#app', document.querySelector('#app')],
      ...shell.map((el): [string, Element] => [`the ${el.tagName === 'NAV' ? 'navigation' : el.tagName === 'ASIDE' ? 'sidebar' : 'header'}`, el]),
      ['the open dialog', document.querySelector('dialog[open]')],
    ];
    // A place with nothing to list (the mobile bottom nav, hidden on desktop) is left out.
    const lines = places.flatMap(([where, el]) => {
      const found = el ? listed(el) : '';
      return found || where === '#app' ? [`In ${where}: ${found || '(no roles)'}`] : [];
    });
    const text = lines.join('\n');
    return lines.length ? `\nRoles and names on the page:\n${text.length > 900 ? `${text.slice(0, 900)}…` : text}` : '';
  };
  const runner = new (window as any).__testRunner({
    onStart: (t: any) => { t.status = 'running'; },
    onPass: (t: any) => { t.status = 'done'; results.push({ name: names[t.id], status: 'pass' }); },
    onFail: (t: any, err: Error) => {
      t.status = 'done';
      const message = err?.message ?? String(err);
      results.push({ name: names[t.id], status: 'fail', error: message + roles(message) + screen() });
    },
    onSkip: (t: any) => { t.status = 'done'; results.push({ name: names[t.id], status: 'skip' }); },
  }, { retryCount: 1 });
  return runner.runByIds(ids).then(() => results);
}

const BASE = { width: 1280, height: 800 };

// Classes that only mark an element for other classes (group-hover:, peer-checked:) and produce no CSS.
const MARKERS = /^(group|peer)(\/[\w-]+)?$/;

/** The classes written in the page's markup (static `class="…"`, not Vue `:class` expressions). */
export function classesIn(html: string): string[] {
  const all = new Set<string>();
  for (const m of html.matchAll(/\sclass="([^"]*)"/g)) {
    for (const c of m[1].split(/\s+/)) if (c && !/[{}$]/.test(c) && !MARKERS.test(c)) all.add(c);
  }
  return [...all];
}

// Runs in the page: which of these classes no stylesheet rule styles. Tailwind's browser build writes CSS
// only for the classes it sees in the DOM, so they are all put in a hidden element first.
async function findUnstyled(classes: string[]): Promise<string[] | null> {
  const probe = document.createElement('div');
  probe.hidden = true;
  probe.innerHTML = classes.map((c) => `<i class="${c.replace(/"/g, '')}"></i>`).join('') + '<i class="flex"></i>';
  document.body.append(probe);
  const selectors = () => {
    const out: string[] = [];
    const walk = (rules: CSSRuleList) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSStyleRule) out.push(rule.selectorText);
        if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules) walk((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      try { walk(sheet.cssRules); } catch { /* a cross-origin sheet (Google Fonts) */ }
    }
    return out.join('\n');
  };
  const styled = (all: string, c: string) => all.includes(`.${CSS.escape(c)}`);
  let all = '';
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 50));
    all = selectors();
    if (styled(all, 'flex')) break;
  }
  probe.remove();
  // Tailwind never ran (blocked, offline): saying every class is unstyled would be wrong.
  if (!styled(all, 'flex')) return null;
  return classes.filter((c) => !styled(all, c));
}

/**
 * Syntax errors in the prototype's inline scripts, each with the script, the line and what is on it.
 * The browser only says "missing ) after argument list" and runs nothing, so a fix round can't find it.
 */
export function findSyntaxErrors(html: string): string[] {
  const errors: string[] = [];
  for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] ?? '';
    if (/\ssrc=/i.test(attrs) || (/\stype=/i.test(attrs) && !/type=["']?(text|application)\/javascript/i.test(attrs))) continue;
    const id = attrs.match(/\sid=["']?([\w-]+)/i)?.[1];
    const label = id ? `<script id="${id}">` : '<script>';
    try {
      new Script(m[2], { filename: 'script' });
    } catch (err) {
      if (!(err instanceof SyntaxError)) continue;
      const line = Number(err.stack?.match(/^script:(\d+)/)?.[1]);
      const code = line ? m[2].split('\n')[line - 1]?.trim() : undefined;
      errors.push(`Syntax error in ${label}${line ? `, line ${line}` : ''}: ${err.message}${code ? `\n    ${code}` : ''}`);
    }
  }
  return errors;
}

/** Runs every scenario once: at a desktop size, plus one pass per other viewport the prototype declares. */
export const runScenarios: ScenarioCheck = async (html) => {
  const started = Date.now();
  // A script that doesn't parse runs nothing: say where, without waiting for the browser to time out.
  const syntax = findSyntaxErrors(html);
  if (syntax.length) {
    return { passed: 0, failed: [{ name: "The prototype's scripts", error: syntax.join('\n') }], skipped: 0, pageErrors: [], ms: Date.now() - started };
  }
  let b: Browser;
  try {
    b = await getBrowser();
  } catch (err) {
    log.warn('scenario check unavailable: no headless browser', errorFields(err));
    return { unavailable: `no headless browser (${(err as Error).message})` };
  }
  // Vue's production build reports a template error as a bare code ("compiler-30"): the check runs the
  // development build, which says what is wrong and where. The version posted keeps the production build.
  const server = await serve(html.replace(/(vue@[\d.]+\/dist\/vue\.global)\.prod\.js/g, '$1.js'));
  const page = await b.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push((err as Error).message));
  // Vue reports a render error with console.error, not as a page error, and unmounts the app: without this
  // the model only sees an empty screen. Missing resources (a favicon) are noise.
  page.on('console', (msg) => {
    const text = msg.text();
    // Vue's development build explains template errors in a warning, with the template around them.
    const relevant = (msg.type() === 'error' && !text.startsWith('Failed to load resource'))
      || (msg.type() === 'warn' && text.startsWith('[Vue warn]'));
    if (relevant && !pageErrors.includes(text) && pageErrors.length < 5) {
      pageErrors.push(text.slice(0, 500));
    }
  });
  try {
    await page.setViewport(BASE);
    // No pause between steps: pace is for people watching.
    await page.evaluateOnNewDocument(() => sessionStorage.setItem('twd-pace', '0'));
    const { port } = server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 20_000 });
    await page.waitForSelector('#twd-sidebar-root', { timeout: 15_000 });
    const results: Result[] = await Promise.race([
      (async () => {
        const registry = await page.evaluate(readRegistry);
        const { passes, unmatched } = planPasses(registry, BASE.width);
        const out: Result[] = unmatched.map((id) => ({
          name: registry.names[id],
          status: 'fail',
          error: 'Tagged with a viewport that initTWD does not declare, so it never runs. Declare it in viewports or remove the tag.',
        }));
        for (const pass of passes) {
          if (pass.width && pass.width !== BASE.width) await page.setViewport({ ...BASE, width: pass.width });
          const run = await page.evaluate(runInPage, pass.ids, registry.names);
          out.push(...run.map((r) => (pass.viewport ? { ...r, name: `${r.name} (${pass.viewport})` } : r)));
        }
        return out;
      })(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the scenarios took more than 60 s')), 60_000)),
    ]);
    // Only for Tailwind prototypes: a class with no rule is a token the page never declared in @theme.
    const unstyled = /@tailwindcss\/browser/.test(html)
      ? (await page.evaluate(findUnstyled, classesIn(html)).catch(() => null)) ?? []
      : [];
    if (!results.length) {
      results.push({ name: 'Scenarios', status: 'fail', error: 'No scenario ran. Keep the initTWD block with 3–5 scenarios.' });
    }
    return {
      passed: results.filter((r) => r.status === 'pass').length,
      failed: results.filter((r) => r.status === 'fail').map((r) => ({ name: r.name, error: r.error ?? '' })),
      skipped: results.filter((r) => r.status === 'skip').length,
      pageErrors,
      ms: Date.now() - started,
      ...(unstyled.length ? { unstyled } : {}),
    };
  } catch (err) {
    // The page never got to run its scenarios: that is a broken prototype, not a missing browser.
    return { passed: 0, failed: [{ name: 'Loading the prototype', error: (err as Error).message }], skipped: 0, pageErrors, ms: Date.now() - started };
  } finally {
    await page.close().catch(() => {});
    server.close();
    idleTimer = setTimeout(() => void closeBrowser(), IDLE_MS);
    idleTimer.unref();
  }
};

