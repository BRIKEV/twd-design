// The design guide's tokens (text-h3, bg-surface-canvas) only exist once @theme declares them; Tailwind writes
// nothing for the rest and the page looks off with no error. The check lists the classes written in the
// markup so the browser can tell which ones got no CSS.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classesIn } from '../../src/prototype/scenarios.ts';

test('Classes come from the markup, not from Vue expressions or markers', () => {
  const html = `<h1 class="text-h3 bg-gradient-highlight">Users</h1>
<a class="group flex  md:w-96" :class="route.name === 'users' ? 'font-bold' : ''">Users</a>
<span class="group/item hover:text-[#fff]">x</span><p class="text-h3">again</p>`;

  assert.deepEqual(classesIn(html), ['text-h3', 'bg-gradient-highlight', 'flex', 'md:w-96', 'hover:text-[#fff]']);
});
