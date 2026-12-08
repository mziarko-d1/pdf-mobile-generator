const test=require('node:test'),assert=require('node:assert/strict');
const {stripText,findBubbles}=require('../illustrator/pdf-text-free.js');
const enc=s=>new TextEncoder().encode(s),dec=b=>new TextDecoder().decode(b);
test('PDF operator filtering leaves graphics and names intact and removes every text show',()=>{
  const input='q /Tj Do BT (a\\(b\\) TJ) Tj [(a) -5 <6263>] TJ ET 0.2 0.3 0.5 rg 10 20 30 40 re f Q';
  const r=stripText(enc(input));assert.equal(r.removed,2);assert.match(dec(r.bytes),/\/Tj Do/);assert.match(dec(r.bytes),/10 20 30 40 re f/);assert.doesNotMatch(dec(r.bytes),/6263/);
});
test('rounded filled message shape can be extracted and removed without painting over other graphics',()=>{
  const input='1 g 10 15 m 10 10 15 10 20 10 c 100 10 l 105 10 110 10 110 15 c 110 40 l 110 45 105 50 100 50 c 20 50 l 15 50 10 45 10 40 c h f 200 200 5 5 re f';
  const r=findBubbles(enc(input),{width:300,height:300,transform:[1,0,0,1,0,0],texts:[{x:20,y:23,width:70},{x:20,y:35,width:70}]});
  assert.equal(r.bubbles.length,1);assert.equal(r.bubbles[0].color,'#ffffff');assert.match(dec(stripText(enc(input),r.edits).bytes),/h n 200 200 5 5 re f/);
});