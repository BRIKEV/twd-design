---
title: Your product's base (base.html)
description: A one-file copy of your app's shell, sign-in and components that every TWD Design prototype starts from
---

# Your product's base

`design/base.html` is a small, working copy of your app in one HTML file: its shell (sidebar, top bar,
bottom nav), its sign-in, its tokens and its components, wired the way TWD Design prototypes are. When a
thread links your repo, every prototype starts from it instead of the bot's neutral template.

The [design guide](./design-md.md) describes the product in words; the base shows it. With only the guide,
each prototype rebuilds the shell and the sign-in from a description, and fills every gap with the neutral
template (an email and password sign-in in a product that signs in with Slack, a top bar in an app with a
sidebar). With a base, those parts are already right, and the bot only designs what was asked.

It is also where designers set the bar once: whatever the base gets right, every prototype gets right. See
[what your design team maintains](./design-files.md) for when to update it.

## Where it goes

```
your-repo/
  design/
    DESIGN.md
    base.html
```

On the default branch, exactly at `design/base.html`. Keep it under 50,000 characters: it is sent on every
turn.

## Generate it with your coding agent

Run this prompt in the product repo with the coding agent your team uses, then open the file in a browser
and review it like any pull request:

```text
Create design/base.html: a one-file copy of this app that an AI will use as the starting point of every
HTML prototype. It must look like the real app and be wired exactly like the TWD Design reference template.

1. Start from the reference template, and keep its wiring verbatim: the script tags and their versions
   (Tailwind browser build, Vue, Lucide, TWD), the form-submission shim, the Vue structure (initialState,
   state, route, createApp with the v-icon directive, mounted on #prototype), the hash router (ROUTES,
   matchRoute, navigate, currentPath, the listeners), resetApp, and the TWD block (pace, the initTWD
   options, <script id="scenarios"> with function scenarios() and beforeEach(() => resetApp())).
   https://raw.githubusercontent.com/BRIKEV/twd-design/main/src/agent/template.html

2. Replace everything else with this app, reading the code, not your assumptions (design/DESIGN.md, the
   styles and tokens, the layout shell, the shared UI components, the router, the sign-in page):
   - @theme: every token the code uses, with its exact value from the code: colors, radius, fonts,
     shadows, and the type scale (each size as --text-<name> with its --text-<name>--line-height and
     --text-<name>--font-weight). Leave out palette values no token uses. Use the app's own class names so
     markup ports as is. Brand effects the app defines in CSS (gradients, glass) go in the <style> block
     with the same class names. Load the app's fonts from Google Fonts if they are there.
   - The app shell, outside <main id="app">: the real sidebar, top bar or bottom nav, with the real nav
     items, their Lucide icons by name (<span v-icon="'settings'">) and the active state. The navigation is
     <nav aria-label="Main">.
   - The sign-in, as the app has it (a Slack or Google button, SSO, email and password…), and the route
     guards: which routes need a session, which need a role. Real sign-in can't run in a file: the button
     signs in a fake user. If the app has roles, add a small control marked PROTOTYPE ONLY to sign in as
     each one ("Sign in as: Admin · Member"), never fields the app doesn't have.
   - Two or three existing screens, rebuilt faithfully with the app's components (cards, inputs, switches,
     buttons, tables, avatars, badges) and its empty, error and success states, with fake data. Pick the
     screens that together show the most components. States that come from a backend (an error, an empty
     list) can be reached with a switch marked PROTOTYPE ONLY, such as ?state=error, noted in a DEV comment.
     Plain markup, no Vue components: repeat the markup where the app repeats a component.
   - The mobile layout if the app has one (a bottom nav instead of the sidebar).
   - DEV: comments with each screen's real route and the components and files it maps to.
   - 3 to 5 scenarios in the template's style: sign in, move through the navigation, the role guard if
     there is one, one action on a screen. They must pass.

3. Check it: open it in a browser, open the TWD sidebar (on the right) and run the scenarios, and compare
   it side by side with the running app. Every class must have a style: a class with no token in @theme
   renders unstyled.

One self-contained file, no build step, no network requests besides the template's scripts and Google
Fonts, under 50,000 characters. If it doesn't fit, drop whole screens before components or states: each
component and state shown once is worth more than one more screen. Don't invent anything you didn't see in
the code.
```

Commit it at `design/base.html` on the default branch. Update it when the shell, the sign-in or the shared
components change.

## How to check it works

Open the file in a browser: it should look like your app, and its scenarios should pass from the TWD sidebar.
Then ask the bot for a change to a screen you know well. The prototype should arrive in your real shell,
with your sign-in, without you describing either.
