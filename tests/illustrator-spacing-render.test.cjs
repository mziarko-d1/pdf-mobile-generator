const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const root=path.join(__dirname,'../illustrator');
function render(element,fonts){
  const context={state:{artworkFonts:fonts},document:{createElement:()=>({getContext:()=>({measureText:()=>({width:6})})})},renderPreview:()=>{},renderEditor:()=>{},makeEditablePdf:()=>{},render:()=>{},URL,Blob,setTimeout,clearTimeout,console};context.window=context;vm.createContext(context);
  for(const file of ['artwork-layout.js','artwork-text.js','artwork-system.js'])vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),context);
  context.page={artwork:{width:100,height:100,background:'',elements:[element]}};return vm.runInContext('PdfArtwork.svgFor(page)',context);
}
const font={f:{data:'',map:{A:'\uE001',B:'\uE002',' ':'\uE003'},advance:{A:.6,B:.6,' ':.2}}};
const element={kind:'text',id:'t',text:'AB AB',originalText:'AB AB',font:'f',x:10,y:20,width:40,fontSize:10,color:'#123456',letterSpacing:2,trackedText:true,originalLines:[{font:'f',text:'AB AB',x:0,y:0,fontSize:10,color:'#123456',charX:[0,8,14,21,29]}]};
test('Tracked labels have independent glyph positions and no visible character for real spaces',()=>{
  const svg=render(element,font);
  assert.deepEqual([...svg.matchAll(/<text x="([^"]+)"/g)].map(m=>Number(m[1])),[10,18,31,39]);
  assert.equal((svg.match(/<text x=/g)||[]).length,4);assert.ok(!svg.includes('\uE003'));
});
test('Editing a tracked label preserves separate character and word advances',()=>{
  const svg=render({...element,text:'BA BA'},font);
  assert.deepEqual([...svg.matchAll(/<text x="([^"]+)"/g)].map(m=>Number(m[1])),[10,18,30,38]);
  assert.ok(!svg.includes('\uE003'));
});