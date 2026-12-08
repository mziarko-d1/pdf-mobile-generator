const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
test('Illustrator SVG preview survives invalid subset glyphs and embeds only page fonts',()=>{
 const context={document:{createElement:()=>({getContext:()=>({measureText:()=>({width:10})})})},renderPreview:()=>{},renderEditor:()=>{},makeEditablePdf:()=>{},render:()=>{},URL,Blob,setTimeout,clearTimeout,console};
 context.window=context;vm.createContext(context);
 for(const name of ['artwork-layout','artwork-text','artwork-system'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../illustrator',name+'.js'),'utf8'),context);
 const svg=vm.runInContext(`state={artworkFonts:{bad:{map:{A:'\\u0001',B:'\\uFFFF',C:'\\u000b',D:'\\uD800'},data:''},unused:{data:'data:font/ttf;base64,QUJDRA==',map:{}}},w:400,h:600,selected:'x'};const page={id:'x',artwork:{width:400,height:600,background:'',elements:[{id:'field',kind:'text',text:'ABCD & emoji 😀',font:'bad',x:20,y:40,width:350,fontSize:20,fit:true,color:'#1d1e3c'}]}};PdfArtwork.svgFor(page)`,context);
 assert.doesNotMatch(svg,/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u);
 assert.ok(svg.includes('😀'));assert.ok(svg.includes('&amp;'));assert.ok(svg.includes('font-family="Arial">A'));assert.ok(!svg.includes('QUJDRA=='));
 assert.ok(vm.runInContext('PdfArtwork.pageHtml(page,0,1).includes("blob:")',context));
});