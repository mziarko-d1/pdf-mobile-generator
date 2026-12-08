(function(root){
  'use strict';
  function safeLink(value){
    const text=String(value||'').trim();
    if(!text||/[\u0000-\u001f\u007f]/.test(text))return '';
    try{
      const url=new URL(text);
      if(['http:','https:'].includes(url.protocol)&&url.hostname&&!url.username&&!url.password)return url.href;
      if(['mailto:','tel:'].includes(url.protocol)&&url.pathname)return url.href;
    }catch{}
    return '';
  }
  // PDF.js inserts synthetic spaces when glyph tracking exceeds its word threshold.
  // Compare against the actual glyph stream, not an uppercase-text heuristic.
  function glyphWords(glyphs){
    const words=[];let word=null,position=0;
    for(const glyph of glyphs||[]){
      if(typeof glyph==='number'){position-=glyph/1000;continue;}
      if(!glyph||typeof glyph.unicode!=='string')continue;
      const char=glyph.unicode.normalize('NFKC'),width=Number(glyph.width)/1000;
      if(!Number.isFinite(width))return [];
      if(/^\s+$/u.test(char)){word=null;position+=width;continue;}
      if([...char].length!==1)return [];
      if(!word){word={text:'',start:position,positions:[],end:0};words.push(word);}
      word.text+=char;word.positions.push(position-word.start);
      word.end=position-word.start+width;position+=width;
    }
    return words;
  }
  const compactText=s=>String(s||'').normalize('NFKC').replace(/\s/gu,'');
  const syntheticSpacing=(item,word)=>/\s/u.test(item.text.trim())&&compactText(item.text)===word.text&&item.text.trim()!==word.text;
  // Restore tracking directly from PDF showText glyphs and text-state operators.
  // PDF.js versions disagree on whether to insert spaces, split words or join them.
  // Match the complete source run, allowing any of these extraction shapes.
  function operatorTrackedLayout(run,override){
    const size=Math.abs(Number(run.textFontSize))||1,tracking=override??Number(run.charSpacing)/size;
    if(!Number.isFinite(tracking)||tracking<0||tracking>.8)return null;
    const chars=[];let pos=0;
    for(const g of run.glyphs||[]){
      if(typeof g==='number'){pos-=g/1000;continue;}
      if(!g||typeof g.unicode!=='string')continue;
      const char=g.unicode.normalize('NFKC'),width=Number(g.width)/1000;
      if([...char].length!==1||!Number.isFinite(width))return null;
      chars.push({char:/\s/u.test(char)?' ':char,pos,width});
      pos+=width+tracking+(g.isSpace?Number(run.wordSpacing||0)/size:0);
    }
    while(chars[0]?.char===' ')chars.shift();
    while(chars.at(-1)?.char===' ')chars.pop();
    if(chars.length<2)return null;
    const start=chars[0].pos,last=chars.at(-1);
    return {text:chars.map(c=>c.char).join(''),chars:chars.map(c=>({...c,pos:c.pos-start})),width:last.pos+last.width-start,tracking};
  }
  function restoreOperatorTracking(elements,runs){
    const ordered=[...elements].sort((a,b)=>a.y-b.y||a.x-b.x),used=new Set(),out=[];
    const source=runs.filter(run=>Number.isFinite(run.textFontSize)).map(run=>({...run,layout:operatorTrackedLayout(run,0)})).filter(r=>r.layout).sort((a,b)=>b.layout.chars.length-a.layout.chars.length);
    for(let i=0;i<ordered.length;i++){
      const first=ordered[i];if(used.has(first))continue;
      if(first.originalLines?.length||Math.abs(first.rotation||0)>.1){out.push(first);continue;}
      let found=null;
      for(const r of source){
        if(r.font!==first.pdfFont)continue;
        const layout=r.layout,compact=compactText(layout.text),firstCompact=compactText(first.text);
        if(!firstCompact||!compact.startsWith(firstCompact))continue;
        const items=[],offsets=[];
        const scale=first.horizontalSize||first.fontSize;
        let joined='',offset=0;
        for(let j=i;j<ordered.length&&joined.length<compact.length;j++){
          const e=ordered[j],piece=compactText(e.text);
          if(!piece||used.has(e)||e.pdfFont!==first.pdfFont||Math.abs(e.y-first.y)>.3||Math.abs(e.fontSize-first.fontSize)>.15||Math.abs(e.rotation||0)>.1||!compact.startsWith(joined+piece))break;
          items.push(e);offsets.push(offset);joined+=piece;offset+=[...piece].length;
        }
        if(joined!==compact||!items.length)continue;
        const observed=items.at(-1).x+items.at(-1).width-first.x;
        // Older PDF.js can flatten a complete tracked line into a single item
        // and omit charSpacing state. Infer it from the full measured extent.
        const inferred=(observed/scale-layout.width)/(layout.chars.length-1);
        const explicit=Number(r.charSpacing)/(Math.abs(Number(r.textFontSize))||1);
        const choices=[explicit,inferred].filter(t=>Number.isFinite(t)&&t>=.075&&t<=.8);
        let exact=null;
        for(const t of choices){
          const candidate=operatorTrackedLayout(r,t),visible=candidate.chars.filter(c=>c.char!==' ');
          if(Math.abs(candidate.width*scale-observed)>Math.max(1.1,scale*.55))continue;
          if(!items.every((e,j)=>Math.abs(e.x-first.x-visible[offsets[j]].pos*scale)<=Math.max(.8,scale*.22)))continue;
          exact=candidate;break;
        }
        if(!exact)continue;
        found={items,layout:exact,scale,color:r.color};break;
      }
      if(!found){out.push(first);continue;}
      const {items,layout,scale,color}=found;items.forEach(e=>used.add(e));
      const element={...first,text:layout.text,originalText:layout.text,color,width:layout.width*scale,letterSpacing:layout.tracking*scale,fit:false,trackedText:true};
      element.originalLines=[{...element,x:0,y:0,charX:layout.chars.map(c=>c.pos*scale)}];
      out.push(element);
    }
    return out;
  }
  function restoreTrackedText(elements,runs){
    elements=restoreOperatorTracking(elements,runs);
    const ordered=[...elements].sort((a,b)=>a.y-b.y||a.x-b.x);
    const source=runs.map(run=>({...run,words:glyphWords(run.glyphs)})).filter(r=>r.words.length).sort((a,b)=>b.words.length-a.words.length);
    const used=new Set(),out=[];
    function positions(item,word){
      const size=item.fontSize,n=word.positions.length;
      const spacing=n>1?(item.width-word.end*size)/(n-1):0;
      if(n>1&&(spacing<-.1*size||spacing>.8*size))return null;
      return {spacing,positions:word.positions.map((x,i)=>x*size+i*spacing)};
    }
    for(let i=0;i<ordered.length;i++){
      const first=ordered[i];if(used.has(first))continue;
      if(first.originalLines?.length){out.push(first);continue;}
      let match=null;
      for(const r of source){
        if(r.font!==first.pdfFont||compactText(first.text)!==r.words[0].text)continue;
        const items=ordered.slice(i,i+r.words.length);
        if(items.length!==r.words.length||!items.some((e,j)=>syntheticSpacing(e,r.words[j])))continue;
        if(!items.every((e,j)=>!used.has(e)&&e.pdfFont===first.pdfFont&&Math.abs(e.y-first.y)<.3&&Math.abs(e.fontSize-first.fontSize)<.15&&compactText(e.text)===r.words[j].text&&(!j||(e.x-(items[j-1].x+items[j-1].width)>=-.5&&e.x-(items[j-1].x+items[j-1].width)<=first.fontSize*1.1))))continue;
        const geometry=items.map((e,j)=>positions(e,r.words[j]));
        if(geometry.some(v=>!v))continue;
        match={items,words:r.words,geometry,color:r.color};break;
      }
      // If a source run spans several disconnected regions, still recover an individual tracked word.
      if(!match&&/\s/u.test(first.text.trim())){
        for(const r of source){
          if(r.font!==first.pdfFont)continue;
          const word=r.words.find(w=>syntheticSpacing(first,w));if(!word)continue;
          const geometry=positions(first,word);if(!geometry||geometry.spacing<first.fontSize*.05)continue;
          match={items:[first],words:[word],geometry:[geometry],color:r.color};break;
        }
      }
      if(!match){out.push(first);continue;}
      const {items,words,geometry,color}=match,chars=[],spacings=[];
      for(let j=0;j<items.length;j++){
        if(j)chars.push(items[j-1].x+items[j-1].width-first.x);
        chars.push(...geometry[j].positions.map(x=>x+items[j].x-first.x));
        if(words[j].positions.length>1)spacings.push(geometry[j].spacing);
        used.add(items[j]);
      }
      const text=words.map(w=>w.text).join(' '),letterSpacing=spacings.length?spacings.sort((a,b)=>a-b)[Math.floor(spacings.length/2)]:0;
      const width=items.at(-1).x+items.at(-1).width-first.x;
      const element={...first,text,originalText:text,color,width,letterSpacing,fit:false,trackedText:true};
      element.originalLines=[{...element,x:0,y:0,charX:chars}];
      out.push(element);
    }
    return out;
  }
  function groupElements(elements){
    const result=elements.filter(e=>e.kind!=='text'||e.originalLines?.length).map(e=>({...e}));
    const lines=elements.filter(e=>e.kind==='text'&&!e.originalLines?.length).map(e=>({...e})).sort((a,b)=>a.y-b.y||a.x-b.x);
    const rows=[];
    for(const el of lines){
      const prev=rows.at(-1);
      if(prev&&Math.abs(prev.y-el.y)<.3&&Math.abs(prev.fontSize-el.fontSize)<.15&&el.x-prev.right>=-.5&&el.x-prev.right<=Math.max(3,el.fontSize*.8)){
        prev.parts.push(el);prev.right=Math.max(prev.right,el.x+el.width);
      }else rows.push({x:el.x,y:el.y,right:el.x+el.width,fontSize:el.fontSize,parts:[el]});
    }
    const primary=row=>row.parts.reduce((a,b)=>a.text.length>b.text.length?a:b);
    const groups=[];
    for(const row of rows){
      const candidates=groups.filter(g=>{
        const last=g.at(-1),gap=row.y-last.y,fs=row.fontSize;
        return Math.abs(row.x-last.x)<Math.max(1.5,fs*.15)&&Math.abs(fs-last.fontSize)<.15&&gap>=fs*1.05&&gap<=fs*2.25&&(primary(last).font===primary(row).font||fs>=14)&&primary(last).color===primary(row).color;
      });
      candidates.sort((a,b)=>b.at(-1).y-a.at(-1).y);
      if(candidates.length)candidates[0].push(row);else groups.push([row]);
    }
    for(const rows of groups){
      const pieces=rows.flatMap(r=>r.parts),first=pieces[0];
      const base=pieces.reduce((a,b)=>pieces.filter(p=>p.font===a.font).reduce((n,p)=>n+p.text.length,0)>=pieces.filter(p=>p.font===b.font).reduce((n,p)=>n+p.text.length,0)?a:b);
      const text=rows.map(r=>r.parts.map(p=>p.text).join('').trim()).join(' ').replace(/(?<=\p{L})- (?=\p{Ll})/gu,'');
      result.push({...base,id:first.id,x:rows[0].x,y:rows[0].y,width:Math.max(...rows.map(r=>r.right))-rows[0].x,text,originalText:text,fit:false,
        lineHeight:rows.length>1?(rows[1].y-rows[0].y)/base.fontSize:base.lineHeight||1.5,
        originalLines:pieces.map(p=>({...p,x:p.x-rows[0].x,y:p.y-rows[0].y}))});
    }
    return result.sort((a,b)=>a.y-b.y||a.x-b.x);
  }
  function linkRect(element,height){
    const box=element.linkBox;
    if(box)return {x:element.x+Number(box.x||0),y:element.y+Number(box.y||0),width:Number(box.width),height:Number(box.height)};
    const padding=Math.max(0,Math.min(100,Number(element.linkPadding)||0));
    return {x:element.x-padding,y:element.y-(element.kind==='text'?Number(element.fontSize)||12:0)-padding,width:Number(element.width)+padding*2,height:Number(height)+padding*2};
  }
  function bounds(element,height){
    return {x:Number(element.x)||0,y:(Number(element.y)||0)-(element.kind==='text'?Number(element.fontSize)||12:0),width:Number(element.width)||1,height};
  }
  function resizeElement(element,handle,dx,dy,art,height){
    const result={...element},box=bounds(element,height),min=12;
    if(handle==='move'){
      result.x=Math.max(0,Math.min(Math.max(0,art.width-box.width),box.x+dx));
      result.y=Math.max(0,Math.min(Math.max(0,art.height-box.height),box.y+dy))+(element.kind==='text'?Number(element.fontSize)||12:0);
      return result;
    }
    if(handle.includes('e'))result.width=Math.max(min,Math.min(art.width-box.x,box.width+dx));
    if(handle.includes('w')){
      result.x=Math.max(0,Math.min(box.x+box.width-min,box.x+dx));
      result.width=box.width+box.x-result.x;
    }
    if(handle.includes('s'))result[element.kind==='text'?'boxHeight':'height']=Math.max(min,Math.min(art.height-box.y,box.height+dy));
    if(element.kind==='text'&&(handle.includes('e')||handle.includes('w'))){result.fit=false;result.layoutEdited=true;}
    return result;
  }
  // Only wholly contained elements below the removed box are in this column.
  // Stop at a crossing/full-width element; never pull later content through it.
  function removalPlan(elements,id,heightOf){
    const target=elements.find(e=>e.id===id);if(!target||target.kind==='link')return {shift:0,ids:[]};
    const box=bounds(target,heightOf(target)),bottom=box.y+box.height,tolerance=2;
    const below=elements.filter(e=>e!==target).map(e=>({element:e,box:bounds(e,heightOf(e))}));
    const overlaps=b=>b.x<box.x+box.width-.1&&b.x+b.width>box.x+.1;
    const inside=b=>b.x>=box.x-tolerance&&b.x+b.width<=box.x+box.width+tolerance;
    if(below.some(({box:b})=>overlaps(b)&&b.y<bottom-.1&&b.y+b.height>box.y+.1))return {shift:0,ids:[]};
    const candidates=below.filter(({box:b})=>overlaps(b)&&b.y>=bottom-.1).sort((a,b)=>a.box.y-b.box.y);
    const barrier=candidates.find(({box:b,element:e})=>!inside(b)||e.rotation);
    const stop=barrier?barrier.box.y:Infinity;
    const moving=candidates.filter(({box:b,element:e})=>inside(b)&&!e.rotation&&b.y+b.height<=stop+.1);
    if(!moving.length)return {shift:0,ids:[]};
    // Move the next block to the removed block's top, closing its trailing gap too.
    return {shift:Math.max(0,moving[0].box.y-box.y),ids:moving.map(({element:e})=>e.id)};
  }
  const api={safeLink,restoreTrackedText,groupElements,linkRect,bounds,resizeElement,removalPlan};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.ArtworkLayout=api;
})(typeof window==='undefined'?globalThis:window);
