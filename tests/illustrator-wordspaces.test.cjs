const test=require('node:test'),assert=require('node:assert/strict');
const {restoreTrackedText}=require('../illustrator/artwork-layout.js');
const g=(unicode,width=600,isSpace=false)=>({unicode,width,isSpace});
const run={font:'f',color:'#123456',textFontSize:1,charSpacing:.25,wordSpacing:0,glyphs:[g('A'),g('B'),g(' ',200),g('C'),g('D')]};
const e=(text,x,width,id='x')=>({kind:'text',id,pdfFont:'f',font:'f',text,x,y:10,width,fontSize:10,horizontalSize:10});
test('recovers true word space when PDF.js joins all words',()=>{
 const result=restoreTrackedText([e('ABCD',10,36)], [run]);assert.equal(result.length,1);assert.equal(result[0].trackedText,true);assert.equal(result[0].text,'AB CD');assert.deepEqual(result[0].originalLines[0].charX,[0,8.5,17,21.5,30]);assert.equal(result[0].letterSpacing,2.5);
});
test('recovers true word space when PDF.js splits words without synthetic spaces',()=>{
 const result=restoreTrackedText([e('AB',10,14.5,'a'),e('CD',31.5,14.5,'b')],[run]);assert.equal(result.length,1);assert.equal(result[0].text,'AB CD');assert.deepEqual(result[0].originalLines[0].charX,[0,8.5,17,21.5,30]);
});
test('does not merge neighboring labels if source glyph placement disagrees',()=>{
 const result=restoreTrackedText([e('AB',10,14.5,'a'),e('CD',50,14.5,'b')],[run]);assert.equal(result.length,2);
});
test('preserves word spacing from operator for actual PDF space glyph',()=>{
 const r={...run,wordSpacing:.15,glyphs:[g('A'),g('B'),g(' ',200,true),g('C'),g('D')]};
 const result=restoreTrackedText([e('ABCD',10,37.5)],[r]);assert.equal(result[0].text,'AB CD');assert.deepEqual(result[0].originalLines[0].charX.map(x=>Math.round(x*10)/10),[0,8.5,17,23,31.5]);
});
test('recovers a flattened tracked phrase even when PDF.js lost character spacing state',()=>{
 const r={...run,charSpacing:0};
 const result=restoreTrackedText([e('A B C D',10,36)], [r]);assert.equal(result[0].text,'AB CD');assert.deepEqual(result[0].originalLines[0].charX,[0,8.5,17,21.5,30]);
});
test('recovers split tracked words even when spacing state is missing',()=>{
 const r={...run,charSpacing:0};const result=restoreTrackedText([e('AB',10,14.5,'a'),e('CD',31.5,14.5,'b')],[r]);assert.equal(result.length,1);assert.equal(result[0].text,'AB CD');
});