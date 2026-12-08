const test=require('node:test'),assert=require('node:assert/strict');
const {restoreTrackedText,groupElements}=require('../illustrator/artwork-layout.js');
const g=(unicode,width=600)=>({unicode,width});
const item=(text,x,width,id='1',y=10)=>({id,kind:'text',text,x,y,width,fontSize:10,pdfFont:'f',font:'subset',color:'#123456',rotation:0});
test('tracked letters become normal editable words with original glyph coordinates and correct word spacing',()=>{
  const elems=[item('A B',10,14,'a'),item('C D',28,14,'b')];
  const result=restoreTrackedText(elems,[{font:'f',color:'#345678',glyphs:[g('A'),g('B'),g(' ',200),g('C'),g('D')]}]);
  assert.equal(result.length,1);const block=result[0];
  assert.equal(block.text,'AB CD');assert.equal(block.letterSpacing,2);
  assert.equal(block.color,'#345678');assert.deepEqual(block.originalLines[0].charX,[0,8,14,18,26]);
  assert.equal(block.width,32);assert.equal(groupElements(result).length,1);
});
test('real spaces are not stripped from a genuinely spaced string',()=>{
  const elem=item('A B',10,14);
  const result=restoreTrackedText([elem],[{font:'f',color:'#000000',glyphs:[g('A'),g(' ',200),g('B')]}]);
  assert.equal(result[0].text,'A B');assert.equal(result[0].trackedText,undefined);
});
test('kerning adjustments are preserved in tracked text',()=>{
  const elem=item('A V A',10,21);
  const result=restoreTrackedText([elem],[{font:'f',color:'#000000',glyphs:[g('A'),100,g('V'),g('A')]}]);
  assert.equal(result[0].text,'AVA');assert.deepEqual(result[0].originalLines[0].charX,[0,7,15]);
});