import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const css=readFileSync(new URL('../styles.css',import.meta.url),'utf8');
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
test('mobile inputs retain at least 16px to prevent accidental Safari focus zoom',()=>{
  const rule=css.match(/textarea,input,select\s*\{([^}]+)\}/);
  assert(rule,'common input style present');
  assert.match(rule[1],/font-size:\s*16px/);
  assert.match(rule[1],/font-size:\s*max\(16px,1em\)/);
});
test('touch actions suppress double-tap zoom without disabling pinch zoom or scrolling',()=>{
  assert.match(css,/html,body,button,input,textarea,select,\.board,\.board-wrap,\.menu-dialog,\.menu-scroll,\.chat-log\s*\{touch-action:manipulation\}/);
  const viewport=html.match(/<meta name="viewport" content="([^"]+)"/)?.[1];
  assert(viewport);
  assert.match(viewport,/width=device-width/);
  assert.match(viewport,/initial-scale=1/);
  assert.doesNotMatch(viewport,/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(?:\.0)?(?:,|$)/i);
});
