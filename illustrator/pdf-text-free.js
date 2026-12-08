(function(root){
  'use strict';
  const ws=c=>c===0||c===9||c===10||c===12||c===13||c===32;
  const delim=c=>ws(c)||[40,41,60,62,91,93,123,125,47,37].includes(c);
  function operations(bytes){
    let i=0,depth=0,operandStart=-1;const ops=[];
    function skipString(){let level=1;i++;while(i<bytes.length&&level){const c=bytes[i++];if(c===92)i++;else if(c===40)level++;else if(c===41)level--;}if(level)throw Error('Niepełny napis PDF.');}
    function skipHex(){i++;while(i<bytes.length&&bytes[i]!==62)i++;if(i===bytes.length)throw Error('Niepełny ciąg PDF.');i++;}
    while(i<bytes.length){
      const c=bytes[i];
      if(ws(c)){i++;continue;}
      if(c===37){while(i<bytes.length&&bytes[i]!==10&&bytes[i]!==13)i++;continue;}
      const start=i;
      if(operandStart<0)operandStart=start;
      if(c===40){skipString();continue;}
      if(c===47){i++;while(i<bytes.length&&!delim(bytes[i]))i++;continue;}
      if(c===60){if(bytes[i+1]===60){depth++;i+=2;}else skipHex();continue;}
      if(c===62&&bytes[i+1]===62){depth--;i+=2;continue;}
      if(c===91){depth++;i++;continue;}
      if(c===93){depth--;i++;continue;}
      if(delim(c)){i++;continue;}
      while(i<bytes.length&&!delim(bytes[i]))i++;
      const token=String.fromCharCode(...bytes.subarray(start,i));
      if(depth||/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(token)||['true','false','null'].includes(token))continue;
      if(token==='BI')throw Error('Dokument zawiera obraz inline. Nie można bezpiecznie rozdzielić tekstu.');
      ops.push({token,start:operandStart,end:i,operatorStart:start,args:new TextDecoder('latin1').decode(bytes.subarray(operandStart,start)).trim()});
      operandStart=-1;
    }
    if(depth!==0)throw Error('Niepełna struktura PDF.');
    return ops;
  }
  function stripText(bytes,extra=[]){
    const edits=operations(bytes).filter(op=>['Tj','TJ',"'",'"'].includes(op.token)).map(op=>({start:op.start,end:op.end,value:' [] TJ '}));
    const removed=edits.length;edits.push(...extra);edits.sort((a,b)=>a.start-b.start);
    if(!edits.length)return {bytes,removed,changed:false};
    const chunks=[];let last=0;
    for(const e of edits){if(e.start<last)continue;chunks.push(bytes.subarray(last,e.start),new TextEncoder().encode(e.value));last=e.end;}
    chunks.push(bytes.subarray(last));const result=new Uint8Array(chunks.reduce((n,c)=>n+c.length,0));let off=0;for(const c of chunks){result.set(c,off);off+=c.length;}
    return {bytes:result,removed,changed:true};
  }

  const identity=[1,0,0,1,0,0];
  const mul=(a,b)=>[a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];
  const point=(m,x,y)=>[m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]];
  const bbox=pts=>({x:Math.min(...pts.map(p=>p[0])),y:Math.min(...pts.map(p=>p[1])),right:Math.max(...pts.map(p=>p[0])),bottom:Math.max(...pts.map(p=>p[1]))});
  const hex=rgb=>'#'+rgb.map(v=>Math.round(Math.max(0,Math.min(1,v))*255).toString(16).padStart(2,'0')).join('');
  function findBubbles(bytes,layout,forms={}){
    const ops=operations(bytes),edits=[],bubbles=[],stack=[],shadowOps=[];let ctm=identity,fill='#000000',path=[],clipped=false;
    const view=layout.transform||[1,0,0,-1,0,layout.height],texts=layout.texts||[];
    const toView=(x,y)=>point(mul(view,ctm),x,y);
    const reset=()=>{path=[];clipped=false;};
    const rounded=n=>Math.round(n*1000)/1000;
    for(const [index,op] of ops.entries()){
      const a=op.args.split(/\s+/).map(Number),t=op.token;
      if(t==='q'){stack.push({ctm,fill});continue;}
      if(t==='Q'){const st=stack.pop();if(st){ctm=st.ctm;fill=st.fill;}continue;}
      if(t==='cm'&&a.length===6&&a.every(Number.isFinite)){ctm=mul(ctm,a);continue;}
      if(['rg','sc','scn'].includes(t)&&a.length===3&&a.every(Number.isFinite))fill=hex(a);
      if(t==='g'&&a.length===1&&Number.isFinite(a[0]))fill=hex([a[0],a[0],a[0]]);
      if(t==='Do'){
        const form=forms[op.args.replace(/^\//,'')];
        if(form){const [x0,y0,x1,y1]=form.box,m=mul(mul(view,ctm),form.matrix);
          shadowOps.push({op,index,box:bbox([point(m,x0,y0),point(m,x0,y1),point(m,x1,y0),point(m,x1,y1)])});}
        continue;
      }
      if((t==='m'||t==='l'||t==='c')&&a.length===(t==='c'?6:2)&&a.every(Number.isFinite)){
        const pts=[];for(let i=0;i<a.length;i+=2)pts.push(toView(a[i],a[i+1]));path.push({t,pts});continue;
      }
      if(t==='h'){path.push({t,pts:[]});continue;}
      if(['re','v','y'].includes(t)){path.push({t,pts:[]});continue;}
      if(t==='W'||t==='W*'){clipped=true;continue;}
      if(!['f','F','f*','S','s','B','B*','b','b*','n'].includes(t))continue;
      if(!clipped&&['f','F','f*'].includes(t)&&path.filter(p=>p.t==='c').length===4&&path.filter(p=>p.t==='l').length>=3&&path.every(p=>['m','l','c','h'].includes(p.t))){
        const pts=path.flatMap(p=>p.pts),box=bbox(pts),w=box.right-box.x,h=box.bottom-box.y;
        const inside=texts.filter(e=>e.x>=box.x-2&&e.x+e.width<=box.right+3&&e.y>=box.y&&e.y<=box.bottom+1);
        const rows=new Set(inside.map(e=>Math.round(e.y/3)));
        if(w>=55&&w<=230&&h>=25&&h<=85&&rows.size>=2&&box.x>=0&&box.y>=0&&box.right<=layout.width+1&&box.bottom<=layout.height+1){
          const shadow=shadowOps.filter(v=>index-v.index<40&&v.box.x<=box.x+.5&&v.box.y<=box.y+.5&&v.box.right>=box.right-.5&&v.box.bottom>=box.bottom-.5&&v.box.right-v.box.x<=w+25&&v.box.bottom-v.box.y<=h+25&&v.box.right-v.box.x>w+1&&v.box.bottom-v.box.y>h+1).at(-1);
          if(shadow)edits.push({start:shadow.op.start,end:shadow.op.end,value:' '});
          edits.push({start:op.operatorStart,end:op.end,value:'n'});
          const commands=path.map(p=>[p.t.toUpperCase()==='H'?'Z':p.t.toUpperCase(),...p.pts.flatMap(([x,y])=>[rounded(x-box.x),rounded(y-box.y)])]);
          bubbles.push({kind:'bubble',x:rounded(box.x),y:rounded(box.y),width:rounded(w),height:rounded(h),sourceWidth:rounded(w),sourceHeight:rounded(h),color:fill,commands,shadow:!!shadow});
        }
      }
      reset();
    }
    return {edits,bubbles};
  }
  async function textFreePdf(data,P,layouts=[]){
    const doc=await P.PDFDocument.load(data,{updateMetadata:false}),ctx=doc.context,N=P.PDFName.of;
    const seen=new Set();let removed=0;const bubbles=[];
    const process=(entry,replace,layout,forms,pageBubbles)=>{
      const stream=ctx.lookup(entry);
      if(!(stream instanceof P.PDFRawStream))throw Error('Nieobsługiwany strumień PDF.');
      if(seen.has(stream))return;
      seen.add(stream);
      const decoded=P.decodePDFRawStream(stream).decode();
      const shapes=layout?findBubbles(decoded,layout,forms):{edits:[],bubbles:[]};
      if(pageBubbles)pageBubbles.push(...shapes.bubbles);
      const result=stripText(decoded,shapes.edits);
      if(!result.changed)return;
      removed+=result.removed;
      const dict=stream.dict.clone(ctx);
      for(const key of ['Filter','DecodeParms','Length'])dict.delete(N(key));
      const replacement=P.PDFRawStream.of(dict,result.bytes);
      if(entry instanceof P.PDFRef)ctx.assign(entry,replacement);else replace(replacement);
    };
    for(const [pageIndex,page] of doc.getPages().entries()){
      const pageBubbles=[];bubbles.push(pageBubbles);
      const forms={};
      const resources=page.node.Resources(),objects=resources?.lookupMaybe(N('XObject'),P.PDFDict);
      if(objects)for(const [name,ref] of objects.entries()){
        const object=ctx.lookup(ref);
        if(!(object instanceof P.PDFRawStream)||object.dict.get(N('Subtype'))!==N('Form'))continue;
        const box=object.dict.lookupMaybe(N('BBox'),P.PDFArray),matrix=object.dict.lookupMaybe(N('Matrix'),P.PDFArray);
        if(box)forms[name.decodeText()]={box:box.asArray().map(n=>n.asNumber()),matrix:matrix?matrix.asArray().map(n=>n.asNumber()):[1,0,0,1,0,0]};
      }
      const entry=page.node.get(N('Contents'));if(!entry)continue;
      const obj=ctx.lookup(entry);
      if(obj instanceof P.PDFArray){for(let j=0;j<obj.size();j++)process(obj.get(j),value=>obj.set(j,value),layouts[pageIndex],forms,pageBubbles);}
      else process(entry,value=>page.node.set(N('Contents'),value),layouts[pageIndex],forms,pageBubbles);
    }
    for(const [ref,obj] of ctx.enumerateIndirectObjects()){
      if(obj instanceof P.PDFRawStream&&obj.dict.get(N('Subtype'))===N('Form'))process(ref,()=>{});
    }
    return {bytes:await doc.save({useObjectStreams:false}),removed,bubbles};
  }
  const api={stripText,textFreePdf,findBubbles};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.ArtworkPdfSource=api;
})(typeof window==='undefined'?globalThis:window);
