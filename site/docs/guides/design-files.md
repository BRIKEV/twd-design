---
title: What your design team maintains
description: The two files in design/ that make TWD Design prototypes look and behave like your product, who owns them, and how to keep them up to date
---

# What your design team maintains

Prototypes are only as close to your product as what the bot knows about it. That knowledge lives in two
files in the product repo, in `design/`, and they are the design team's to own:

| File | What it is | Without it |
|---|---|---|
| [`design/DESIGN.md`](./design-md.md) | The product in words: tokens, components, states, naming, vocabulary, where things are in the code. | Prototypes use a neutral look and the product's generic words. |
| [`design/base.html`](./base-html.md) | The product in one working file: its shell, sign-in, tokens and components, wired like a prototype. Every prototype starts from it. | Each prototype rebuilds the shell and sign-in from the guide, and fills gaps with the neutral template. |

Start with `DESIGN.md`; add `base.html` when you want prototypes to arrive in your real shell without anyone
describing it. Whatever these files get right, every prototype gets right: this is where design sets the bar
once, instead of correcting prototype after prototype.

## Create them

Each page has a prompt to run with the coding agent your team already uses (Claude Code, Cursor,
Copilot…) in the product repo. It reads the code and writes the file; you review it like any pull request.

1. [Generate `DESIGN.md`](./design-md.md#generate-it-with-your-coding-agent).
2. [Generate `base.html`](./base-html.md#generate-it-with-your-coding-agent), after `DESIGN.md`: it reads it.

Review them against the running app: open `base.html` in a browser next to it, and run its scenarios from
the TWD sidebar.

## Keep them up to date

They describe the product as it is, so they change when the product does, not on every new screen (the bot
reads the code of the screen it changes).

| When this changes in the product | Update |
|---|---|
| Colors, type scale, radius, fonts | Both: the tokens in `DESIGN.md` and the `@theme` of `base.html` |
| The shell: navigation, sidebar, header, bottom nav | `base.html`, and Layout in `DESIGN.md` |
| Sign-in, or who can see what (roles) | `base.html` |
| A shared component is added or changes (buttons, inputs, cards, tables, dialogs, toasts) | `DESIGN.md`, and `base.html` if one of its screens uses it |
| How empty, loading, error or success states look | Both |
| Vocabulary, tone, how controls are named | `DESIGN.md` |
| Where things are in the code (a new router, a folder restructure) | Where things are in `DESIGN.md` |

To update, run this in the product repo:

```text
design/DESIGN.md and design/base.html describe this app for an AI that builds HTML prototypes of it.
Compare them with the code as it is now and update what no longer matches: tokens, the shell and its
navigation, the sign-in and roles, the shared components and their states, vocabulary, and where things
are. Change only what is out of date, keep everything else as it is, and keep base.html's wiring (the
script tags, the Vue structure, the router, resetApp and the TWD block) untouched. Then open base.html,
check its scenarios still pass from the TWD sidebar, and list what you changed and why.
```

A good habit: when a pull request changes the shell, the tokens or a shared component, update the two
files in the same pull request.

## How to tell they work

Ask the bot for a change to a screen you know well. The prototype should arrive in your real shell, with your
sign-in, colors and components, and use your words, without anyone describing them in the request. Where it
doesn't, the fix usually belongs in one of these files, not in the request.
