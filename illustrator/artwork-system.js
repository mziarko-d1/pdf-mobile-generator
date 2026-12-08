(function(){
  'use strict';
  let selectedId='',gesture=null,inlineEdit=null,lastTextTap=null;
  const loadedFonts=new Map();
  // PDF subset glyph mappings may contain characters forbidden in XML 1.0.
  const invalidXml=/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u;
  const cleanXml=value=>String(value??'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu,'\uFFFD');
  const escapeXml=value=>cleanXml(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number=(value,fallback=0,min=-10000,max=10000)=>Math.max(min,Math.min(max,Number.isFinite(Number(value))?Number(value):fallback));
  const color=value=>/^#[a-f\d]{6}$/i.test(value)?value:'#1d1e3c';
  const imageData=value=>/^data:image\/(png|jpeg|webp);base64,[a-z\d+/=\s]+$/i.test(value||'')?value:'';
  const fontData=value=>/^data:font\/(ttf|otf|woff2?);base64,[a-z\d+/=\s]+$/i.test(value||'')?value:'';
  const unicodeRange=value=>/^(U\+[a-f\d]+(?:-[a-f\d]+)?)(,U\+[a-f\d]+(?:-[a-f\d]+)?)*$/i.test(value||'')?value:'';
  const family=key=>'Artwork_'+String(key||'').replace(/[^a-z\d_]/gi,'');
  const checkpoint=()=>window.pdfMobileUndo?.checkpoint();
  const selected=page=>(page.artwork.elements||[]).find(e=>e.id===selectedId);
  const fontFamily=element=>element.font?family(element.font):'Arial';
  const measure=document.createElement('canvas').getContext('2d');
  const {safeLink,restoreTrackedText,groupElements,linkRect,bounds,resizeElement,removalPlan}=window.ArtworkLayout;
  const originalLayout=element=>element.originalLines?.length&&element.text===element.originalText&&!element.layoutEdited;
  const {applyStyle,remapStyles,runs,originalOffsets,sourceStyles,cells}=window.ArtworkText;
  function rememberSourceStyles(element){
    if(!element.sourceStyles&&element.text===element.originalText)element.sourceStyles=sourceStyles(element);
  }
  function styledRuns(element){
    let styles=element.sourceStyles||[];
    if(element.colorOverride)styles=styles.map(({color,...rest})=>rest);
    return runs(String(element.text||''),[...styles,...(element.textStyles||[])]);
  }
  // Use full Unicode Libre Franklin for edited runs. Adobe's PDF subsets
  // have different outlines but frequently all claim the same "Thin" name.
  const fullFonts=window.ArtworkLibreFranklin;
  const fontMatchCache=new WeakMap();
  const fullFamily='ArtworkLibreFranklin';
  function matchFont(key){
    const f=(state.artworkFonts||{})[key];
    if(!fullFonts)return null;
    if(!f)return {weight:400,italic:false};
    if(fontMatchCache.has(f))return fontMatchCache.get(f);
    let raw='';try{raw=atob(f.data.split(',')[1]).replace(/\0/g,'');}catch{}
    const isLibre=/Libre\s*Franklin/i.test(raw);
    const values=Object.entries(f.advance||{}).filter(([c,v])=>/^[A-Za-z]$/.test(c)&&Number.isFinite(v));
    let best={error:Infinity,weight:400,italic:false};
    for(const [kind,desc] of Object.entries(fullFonts)){
      if(/Italic/i.test(raw)&&kind!=='italic')continue;
      if(isLibre&&!/Italic/i.test(raw)&&kind==='italic')continue;
      for(const [w,profile] of Object.entries(desc.profiles)){
        const diffs=values.filter(([c])=>Number.isFinite(profile[c])).map(([c,v])=>(profile[c]-v)**2);
        const error=diffs.length>=3?diffs.reduce((n,v)=>n+v,0)/diffs.length:Infinity;
        if(error<best.error)best={error,weight:Number(w),italic:kind==='italic'};
      }
    }
    const match=isLibre||best.error<0.000025?best:null;
    fontMatchCache.set(f,match);return match;
  }
  function unicodeStyle(key,bold){
    const s=matchFont(key);if(!s)return null;
    return {weight:bold===true?Math.max(700,s.weight):s.weight,italic:s.italic};
  }
  function unicodeMeasure(text,key,bold,size){
    const s=unicodeStyle(key,bold);if(!s)return null;
    measure.font=(s.italic?'italic ':'')+s.weight+' '+size+'px '+fullFamily;
    return measure.measureText(text).width;
  }
  const fullFontsReady=fullFonts?Promise.all(Object.entries(fullFonts).map(async ([kind,f])=>{
    const face=new FontFace(fullFamily,'url('+f.data+')',{weight:'100 900',style:kind});
    await face.load();document.fonts.add(face);
  })):Promise.resolve();
  fullFontsReady.then(()=>renderPreview()).catch(console.error);
  function flowLines(element){
    const text=String(element.text||''),width=number(element.width,200,4,10000),size=number(element.fontSize,12,1,300),styles=styledRuns(element);
    function widthOf(start,end){
      let total=0;
      for(const run of styles){
        const left=Math.max(start,run.start),right=Math.min(end,run.end);if(right<=left)continue;
        const font=run.style.font??element.font;
        measure.font=(run.style.bold?'bold ':'')+size+'px '+fontFamily({font})+',Arial';
        total+=unicodeMeasure(text.slice(left,right),font,run.style.bold,size)??measure.measureText(glyphText(text.slice(left,right),(state.artworkFonts||{})[font])).width;
      }
      return total+Math.max(0,[...text.slice(start,end)].length-1)*number(element.letterSpacing,0,-20,100);
    }
    const out=[];let offset=0;
    for(const paragraph of text.split('\n')){
      const end=offset+paragraph.length;
      if(element.fit||!paragraph){out.push({text:paragraph,start:offset,end});offset=end+1;continue;}
      let start=offset;
      while(start<end){
        let limit=start;
        for(const char of text.slice(start,end)){
          const next=limit+char.length;
          if(limit>start&&widthOf(start,next)>width)break;
          limit=next;
        }
        if(limit===end){out.push({text:text.slice(start,end),start,end});break;}
        // Break at a word boundary, otherwise split an overlong word by code point.
        const part=text.slice(start,limit),spaces=[...part.matchAll(/\s+/gu)];
        const space=spaces.filter(m=>m.index>0).at(-1);
        let stop=space?start+space.index:limit;
        if(/\s/u.test(text[limit]||''))stop=limit;
        const line=text.slice(start,stop).trimEnd();out.push({text:line,start,end:start+line.length});
        start=stop;while(start<end&&/\s/u.test(text[start]))start++;
      }
      offset=end+1;
    }
    return out;
  }
  function linesFor(element){
    return originalLayout(element)?element.originalLines.map(l=>l.text):element.trackedText?String(element.text||'').split('\n'):flowLines(element).map(l=>l.text);
  }
  function formattedMarkup(text,element,start){
    const end=start+text.length;
    return styledRuns(element).filter(run=>run.end>start&&run.start<end).map(run=>{
      const font=run.style.font??element.font;
      const text=String(element.text).slice(Math.max(start,run.start),Math.min(end,run.end)),s=unicodeStyle(font,run.style.bold);
      if(s)return '<tspan font-family="'+fullFamily+'" font-weight="'+s.weight+'" font-style="'+(s.italic?'italic':'normal')+'" fill="'+color(run.style.color||element.color)+'">'+escapeXml(text)+'</tspan>';
      return '<tspan font-family="'+fontFamily({font})+',Arial" font-weight="'+(run.style.bold?'700':'400')+'" fill="'+color(run.style.color||element.color)+'">'+glyphMarkup(String(element.text).slice(Math.max(start,run.start),Math.min(end,run.end)),(state.artworkFonts||{})[font])+'</tspan>';
    }).join('');
  }
  function originalMarkup(element,line,index,offsets){
    if(!offsets||!element.textStyles?.length)return glyphMarkup(line.text,(state.artworkFonts||{})[line.font]);
    const styles=cells(element.text,element.textStyles);
    return [...line.text].map((char,i)=>{
      const style=styles[offsets[index][i]]||{};
      return '<tspan'+(style.color?' fill="'+color(style.color)+'"':'')+(typeof style.bold==='boolean'?' font-weight="'+(style.bold?'700':'400')+'"':'')+'>'+glyphMarkup(char,(state.artworkFonts||{})[line.font])+'</tspan>';
    }).join('');
  }
  function elementHeight(element){
    if(element.kind!=='text')return number(element.height,32,1);
    if(originalLayout(element))return Math.max(number(element.boxHeight,0,0),...element.originalLines.map(l=>number(l.y)+number(l.fontSize,12)*1.3));
    return Math.max(number(element.boxHeight,0,0),number(element.fontSize,12)*1.3,linesFor(element).length*number(element.fontSize,12)*number(element.lineHeight,1.5,.5,5));
  }
  function glyphText(text,font){
    return [...text].map(ch=>{const mapped=font?.map?.[ch];return mapped&&!invalidXml.test(mapped)?mapped:cleanXml(ch);}).join('');
  }
  function glyphMarkup(text,font){
    if(!font||!Object.keys(font.map||{}).length) return escapeXml(text);
    return [...text].map(ch=>{const mapped=font.map[ch];return mapped&&!invalidXml.test(mapped)?escapeXml(mapped):'<tspan font-family="Arial">'+escapeXml(ch)+'</tspan>';}).join('');
  }
  // A coordinate list on one SVG text span can be reshaped by the renderer,
  // especially when PDF subset fonts and fallback spaces are mixed. Give each
  // visible glyph its own independent text node and preserve real word gaps.
  function trackedGlyphs(element){
    const fonts=state.artworkFonts||{},size=number(element.fontSize,12,1,300),parts=[];
    const styles=cells(element.text,element.textStyles);
    const add=(ch,x,y,fs,key,ink,bold)=>{
      if(/^\s$/u.test(ch))return;
      const font=fonts[key],mapped=font?.map?.[ch],valid=!!(mapped&&!invalidXml.test(mapped));
      const name=valid?family(key):'Arial';
      parts.push('<text x="'+x+'" y="'+y+'" font-family="'+name+'" font-size="'+fs+'" fill="'+color(ink)+'" font-weight="'+(bold?'700':'400')+'" letter-spacing="0" word-spacing="0">'+escapeXml(valid?mapped:ch)+'</text>');
    };
    if(originalLayout(element)){
      const offsets=originalOffsets(element);
      element.originalLines.forEach((line,i)=>{
        [...line.text].forEach((ch,j)=>{
          const style=styles[offsets?.[i]?.[j]]||{};
          if(!Number.isFinite(line.charX?.[j]))return;
          add(ch,number(element.x)+number(line.x)+line.charX[j],number(element.y)+number(line.y),number(line.fontSize,size,1,300),style.font??line.font,style.color||(element.colorOverride?element.color:line.color),style.bold);
        });
      });
    }else{
      const tracking=number(element.letterSpacing,0,-20,100),source=(element.sourceStyles||[]).map(s=>element.colorOverride?{...s,color:undefined}:s),allStyles=cells(element.text,[...source,...(element.textStyles||[])]);
      let baseline=number(element.y),offset=0;
      for(const row of String(element.text||'').split('\n')){
        let x=number(element.x);
        for(const ch of row){
          const style=allStyles[offset]||{},key=style.font??element.font,font=fonts[key],mapped=font?.map?.[ch],valid=!!(mapped&&!invalidXml.test(mapped));
          const fs=size;
          const s=unicodeStyle(key,style.bold);
          if(s){if(!/^\s$/u.test(ch))parts.push('<text x="'+x+'" y="'+baseline+'" font-family="'+fullFamily+'" font-weight="'+s.weight+'" font-style="'+(s.italic?'italic':'normal')+'" font-size="'+fs+'" fill="'+color(style.color||element.color)+'">'+escapeXml(ch)+'</text>');}
          else add(ch,x,baseline,fs,key,style.color||element.color,style.bold);
          const advance=font?.advance?.[ch];
          measure.font=(style.bold?'bold ':'')+fs+'px '+(valid?family(key):'Arial');
          const w=unicodeMeasure(ch,key,style.bold,fs)??(Number.isFinite(advance)?advance*fs:measure.measureText(valid?mapped:ch).width);
          x+=w+tracking;offset+=ch.length;
        }
        offset++;baseline+=size*number(element.lineHeight,1.5,.5,5);
      }
    }
    return '<g'+(element.rotation?' transform="rotate('+number(element.rotation,0,-360,360)+' '+number(element.x)+' '+number(element.y)+')"':'')+'>'+parts.join('')+'</g>';
  }
  function svgFor(page){
    const artwork=page.artwork,fonts=state.artworkFonts||{};
    // Include only fonts actually used on this page, not every font in the imported document.
    const usedFonts=new Set();
    for(const el of artwork.elements||[]){
      if(el.kind!=='text')continue;
      if(el.font)usedFonts.add(el.font);
      for(const line of el.originalLines||[])if(line.font)usedFonts.add(line.font);
      for(const run of [...(el.sourceStyles||[]),...(el.textStyles||[])])if(run.font)usedFonts.add(run.font);
    }
    let css='';
    if(fullFonts&&artwork.elements.some(e=>e.kind==='text'&&!originalLayout(e)))for(const [kind,f] of Object.entries(fullFonts))css+='@font-face{font-family:'+fullFamily+';src:url('+f.data+');font-weight:100 900;font-style:'+kind+';}';
    for(const [key,font] of Object.entries(fonts)){
      if(!usedFonts.has(key))continue;
      const data=fontData(font.data);
      if(data) css+='@font-face{font-family:'+family(key)+';src:url('+data+');'+(unicodeRange(font.unicodeRange)?'unicode-range:'+font.unicodeRange+';':'')+'}';
    }
    let body='';
    const background=imageData(artwork.background);
    if(background) body+='<image width="100%" height="100%" href="'+background+'"/>';
    for(const element of artwork.elements||[]){
      const x=number(element.x),y=number(element.y);
      if(element.kind==='link')continue;
      if(element.kind==='bubble'){
        const commands=(element.commands||[]).filter(c=>Array.isArray(c)&&({M:2,L:2,C:6,Z:0}[c[0]]===c.length-1)&&c.slice(1).every(Number.isFinite));
        const d=commands.map(c=>c.join(' ')).join(' ');
        const id='bubble_'+String(element.id).replace(/[^a-z\d_]/gi,'');
        body+='<svg x="'+x+'" y="'+y+'" width="'+number(element.width,100,1)+'" height="'+number(element.height,50,1)+'" viewBox="0 0 '+number(element.sourceWidth,100,1)+' '+number(element.sourceHeight,50,1)+'" overflow="visible" preserveAspectRatio="none">'+(element.shadow?'<defs><filter id="'+id+'" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="1" dy="3" stdDeviation="3" flood-color="#68738a" flood-opacity=".24"/></filter></defs>':'')+'<path d="'+d+'" fill="'+color(element.color)+'"'+(element.shadow?' filter="url(#'+id+')"':'')+'/></svg>';
        continue;
      }
      if(element.kind==='image'){
        const src=imageData(element.src);
        if(src) body+='<image x="'+x+'" y="'+y+'" width="'+number(element.width,100,1)+'" height="'+number(element.height,100,1)+'" href="'+src+'"/>';
        continue;
      }
      if(element.trackedText){body+=trackedGlyphs(element);continue;}
      const size=number(element.fontSize,12,1,300),font=fonts[element.font];
      let spans;
      if(originalLayout(element)){
        const offsets=originalOffsets(element);
        spans=element.originalLines.map((line,index)=>{
          const left=x+number(line.x),baseline=y+number(line.y);
          const positions=Array.isArray(line.charX)?line.charX.map(dx=>left+number(dx)).join(' '):String(left);
          return '<tspan x="'+positions+'" y="'+baseline+'" font-family="'+fontFamily(line)+',Arial" font-size="'+number(line.fontSize,size,1,300)+'" fill="'+color(element.colorOverride?element.color:line.color)+'"'+(!line.charX?' letter-spacing="'+number(line.letterSpacing,0,-20,100)+'"'+(line.fit&&line.text?' textLength="'+number(line.width,100,1)+'" lengthAdjust="spacingAndGlyphs"':''):'')+'>'+originalMarkup(element,line,index,offsets)+'</tspan>';
        }).join('');
      }else{
        spans=flowLines(element).map((line,i)=>'<tspan x="'+x+'" y="'+(y+i*size*number(element.lineHeight,1.5,.5,5))+'" letter-spacing="'+number(element.letterSpacing,0,-20,100)+'"'+(element.fit&&line.text?' textLength="'+number(element.width,100,1)+'" lengthAdjust="spacingAndGlyphs"':'')+'>'+formattedMarkup(line.text,element,line.start)+'</tspan>').join('');
      }
      body+='<text xml:space="preserve" fill="'+color(element.color)+'" font-family="'+fontFamily(element)+',Arial" font-size="'+size+'"'+(element.rotation?' transform="rotate('+number(element.rotation,0,-360,360)+' '+x+' '+y+')"':'')+'>'+spans+'</text>';
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" width="'+number(artwork.width,595,1)+'" height="'+number(artwork.height,842,1)+'" viewBox="0 0 '+number(artwork.width,595,1)+' '+number(artwork.height,842,1)+'"><style>'+css+'</style>'+body+'</svg>';
  }
  // Blob URLs avoid browser data-URL limits on multi-page, font-heavy AI files.
  const liveArtworkUrls=new Set();
  function svgUrl(page){
    const url=URL.createObjectURL(new Blob([cleanXml(svgFor(page))],{type:'image/svg+xml;charset=utf-8'}));
    liveArtworkUrls.add(url);return url;
  }
  let cleanupTimer,exportingArtwork=0;
  function schedulePreviewCleanup(){
    if(cleanupTimer||exportingArtwork)return;
    cleanupTimer=setTimeout(()=>{
      cleanupTimer=null;if(exportingArtwork)return;
      const active=new Set([...document.querySelectorAll('.artwork-sheet')].map(img=>img.src));
      for(const url of liveArtworkUrls)if(!active.has(url)){URL.revokeObjectURL(url);liveArtworkUrls.delete(url);}
    },1000);
  }
  function ensureFonts(){
    for(const [key,font] of Object.entries(state.artworkFonts||{})){
      const data=fontData(font.data),name=family(key);
      if(!data||loadedFonts.get(name)===data) continue;
      loadedFonts.set(name,data);
      const face=new FontFace(name,'url('+data+')',unicodeRange(font.unicodeRange)?{unicodeRange:font.unicodeRange}:{});
      face.load().then(loaded=>{document.fonts.add(loaded);renderPreview();}).catch(()=>{});
    }
  }
  function pageHtml(page,index,scale){
    const w=number(state.w,794,1),h=number(state.h,1123,1);
    return '<div class="page-wrap" draggable="true" data-page-id="'+escapeXml(page.id)+'"><div class="page-dragbar"><span>Strona '+(index+1)+' · szablon z Illustratora / PDF</span><span>⠿</span></div><div class="page-stage" style="width:'+(w*scale)+'px;height:'+(h*scale)+'px"><section class="page artwork-page '+(page.id===state.selected?'selected-page':'')+'" data-select-page="'+escapeXml(page.id)+'" style="width:'+w+'px;height:'+h+'px;transform:scale('+scale+')"><img class="artwork-sheet" alt="Podgląd edytowalnego szablonu" src="'+svgUrl(page)+'"><div class="artwork-hit-layer" data-html2canvas-ignore="true"></div></section></div></div>';
  }
  const basePreview=renderPreview;
  renderPreview=function(){
    if(gesture||inlineEdit)return;
    basePreview();ensureFonts();schedulePreviewCleanup();
    document.querySelectorAll('.artwork-page').forEach(node=>{
      const page=state.screens.find(p=>p.id===node.dataset.selectPage),art=page.artwork;
      const sx=state.w/art.width,sy=state.h/art.height;
      node.querySelector('.artwork-hit-layer').innerHTML=art.elements.map(element=>{
        const fs=number(element.fontSize,12,1,300),height=elementHeight(element);
        return '<button type="button" class="artwork-hit '+(selectedId===element.id&&state.selected===page.id?'is-selected':'')+(element.kind==='link'?' is-link':'')+'" data-artwork-id="'+escapeXml(element.id)+'" aria-label="Edytuj: '+escapeXml((element.text||'Obrazek').slice(0,90))+'" style="left:'+(number(element.x)*sx)+'px;top:'+((number(element.y)-(element.kind==='text'?fs:0))*sy)+'px;width:'+(number(element.width,100,1)*sx)+'px;height:'+(height*sy)+'px"></button>';
      }).join('');
      const active=selected(page);
      if(active&&state.selected===page.id)drawHandles(node,active,art);
      node.querySelectorAll('.artwork-hit').forEach(hit=>{
        hit.onclick=e=>{e.stopPropagation();state.selected=page.id;selectedId=hit.dataset.artworkId;renderScreenList();renderEditor();renderPreview();};
        hit.onpointerdown=e=>{
          const element=art.elements.find(el=>el.id===hit.dataset.artworkId);
          if(e.button===0&&element?.kind==='text'&&lastTextTap?.id===element.id&&lastTextTap.page===page.id&&performance.now()-lastTextTap.time<550&&Math.hypot(e.clientX-lastTextTap.x,e.clientY-lastTextTap.y)<12){
            e.preventDefault();e.stopPropagation();lastTextTap=null;openInlineEditor(page,element);return;
          }
          lastTextTap=null;startGesture(e,page,hit.dataset.artworkId,'move');
        };
        hit.onkeydown=e=>{
          if(!['Enter','F2'].includes(e.key))return;
          const element=art.elements.find(el=>el.id===hit.dataset.artworkId);
          if(element?.kind==='text'){e.preventDefault();e.stopPropagation();openInlineEditor(page,element);}
        };
        hit.ondragstart=e=>{e.preventDefault();e.stopPropagation();};
      });
    });
  };
  function updateArtworkText(el,value){
    if(el.text===value)return;
    rememberSourceStyles(el);
    if(el.textStyles)el.textStyles=remapStyles(el.text,value,el.textStyles);
    if(el.sourceStyles)el.sourceStyles=remapStyles(el.text,value,el.sourceStyles);
    el.text=value.normalize('NFC');el.fit=false;
  }
  function openInlineEditor(page,element){
    if(inlineEdit||gesture||element.kind!=='text')return;
    state.selected=page.id;selectedId=element.id;renderScreenList();renderEditor();renderPreview();
    const node=[...document.querySelectorAll('.artwork-page')].find(n=>n.dataset.selectPage===page.id);
    if(!node)return;
    const art=page.artwork,sx=state.w/art.width,sy=state.h/art.height,box=bounds(element,elementHeight(element));
    const input=document.createElement('textarea');
    input.className='artwork-inline-input';input.value=String(element.text||'');input.setAttribute('aria-label','Edytuj tekst na stronie');input.title='Esc – anuluj; Ctrl/⌘+Enter – zatwierdź';
    input.spellcheck=true;input.setAttribute('data-html2canvas-ignore','true');
    Object.assign(input.style,{left:box.x*sx+'px',top:box.y*sy+'px',width:Math.max(20,box.width*sx)+'px',height:Math.max(24,box.height*sy)+'px',fontSize:number(element.fontSize,12,1,300)*sy+'px',lineHeight:String(number(element.lineHeight,1.5,.5,5)),color:color(element.color),letterSpacing:number(element.letterSpacing,0,-20,100)*sx+'px'});
    const style=unicodeStyle(element.font,false);if(style){input.style.fontFamily=fullFamily;input.style.fontWeight=String(style.weight);input.style.fontStyle=style.italic?'italic':'normal';}
    if(element.rotation){input.style.transform='rotate('+number(element.rotation,0,-360,360)+'deg)';input.style.transformOrigin='0 '+number(element.fontSize,12)*sy+'px';}
    const image=node.querySelector('.artwork-sheet');
    // Hide the underlying text while the native text field is being edited.
    image.src=svgUrl({...page,artwork:{...art,elements:art.elements.filter(el=>el!==element)}});
    node.querySelector('.artwork-selection')?.remove();
    node.querySelector('.artwork-hit-layer').append(input);
    const originalState=state;
    inlineEdit={input};
    function finish(commit){
      if(inlineEdit?.input!==input)return;
      inlineEdit=null;
      if(commit&&state===originalState&&art.elements.includes(element)&&input.value!==element.text){checkpoint();updateArtworkText(element,input.value);}
      input.remove();renderEditor();renderPreview();
    }
    input.addEventListener('input',()=>{input.style.height=Math.min(Math.max(24,(art.height-box.y)*sy),Math.max(24,box.height*sy,input.scrollHeight))+'px';});
    for(const type of ['pointerdown','click','dblclick','dragstart'])input.addEventListener(type,e=>e.stopPropagation());
    input.addEventListener('keydown',e=>{
      e.stopPropagation();
      if(e.key==='Escape'){e.preventDefault();finish(false);}
      else if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();finish(true);}
    });
    input.addEventListener('blur',()=>finish(true),{once:true});
    input.focus({preventScroll:true});input.setSelectionRange(input.value.length,input.value.length);
  }
  function drawHandles(node,element,art){
    node.querySelector('.artwork-selection')?.remove();
    const box=bounds(element,elementHeight(element)),sx=state.w/art.width,sy=state.h/art.height;
    const overlay=document.createElement('div');overlay.className='artwork-selection';
    Object.assign(overlay.style,{left:box.x*sx+'px',top:box.y*sy+'px',width:box.width*sx+'px',height:box.height*sy+'px'});
    const handles=element.rotation?[]:[['w','Zmień szerokość z lewej'],['e','Zmień szerokość z prawej'],['s','Zmień wysokość ramki'],['se','Zmień rozmiar ramki']];
    overlay.innerHTML=handles.map(([handle,label])=>'<button type="button" class="artwork-resize artwork-resize-'+handle+'" data-artwork-resize="'+handle+'" aria-label="'+label+'" title="'+label+'"></button>').join('');
    node.querySelector('.artwork-hit-layer').append(overlay);
    if(element.kind==='text'){
      const edit=document.createElement('button');edit.type='button';edit.className='artwork-swap';edit.textContent='Edytuj tekst';
      edit.onpointerdown=e=>e.stopPropagation();edit.ondragstart=e=>{e.preventDefault();e.stopPropagation();};
      edit.onclick=e=>{e.stopPropagation();openInlineEditor(state.screens.find(p=>p.id===node.dataset.selectPage),element);};overlay.append(edit);
    }
    if(element.kind==='image'){
      const swap=document.createElement('button');swap.type='button';swap.className='artwork-swap';swap.textContent='Podmień';swap.setAttribute('aria-label','Podmień wybrany obrazek');
      swap.onpointerdown=e=>e.stopPropagation();swap.ondragstart=e=>{e.preventDefault();e.stopPropagation();};
      swap.onclick=e=>{e.stopPropagation();$('artworkReplaceImage')?.click();};overlay.append(swap);
    }
    overlay.querySelectorAll('[data-artwork-resize]').forEach(button=>{
      button.onpointerdown=e=>startGesture(e,state.screens.find(p=>p.id===node.dataset.selectPage),element.id,button.dataset.artworkResize);
      button.onclick=e=>e.stopPropagation();button.ondragstart=e=>{e.preventDefault();e.stopPropagation();};
      button.onkeydown=e=>{
        const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
        if(!delta)return;e.preventDefault();e.stopPropagation();checkpoint();
        Object.assign(element,resizeElement(element,button.dataset.artworkResize,delta[0]*(e.shiftKey?10:1),delta[1]*(e.shiftKey?10:1),art,elementHeight(element)));
        renderEditor();renderPreview();
        document.querySelector('[data-select-page="'+CSS.escape(state.selected)+'"] [data-artwork-resize="'+button.dataset.artworkResize+'"]')?.focus();
      };
    });
  }
  function startGesture(event,page,id,handle){
    if(event.button!==0||gesture||!page)return;
    event.preventDefault();event.stopPropagation();
    state.selected=page.id;selectedId=id;renderScreenList();renderEditor();renderPreview();
    const element=selected(page),art=page.artwork,originalState=state;
    if(!element||element.rotation)return;
    const node=[...document.querySelectorAll('.artwork-page')].find(n=>n.dataset.selectPage===page.id);
    const rect=node.getBoundingClientRect(),origin={x:event.clientX,y:event.clientY},original={...element};
    const height=elementHeight(element),pointerId=event.pointerId;
    let draft=original,moved=false;
    gesture={cancel:()=>finish(false)};
    node.setPointerCapture(pointerId);
    function move(e){
      if(e.pointerId!==pointerId)return;
      const px=e.clientX-origin.x,py=e.clientY-origin.y;
      if(!moved&&Math.hypot(px,py)<3)return;
      moved=true;e.preventDefault();
      draft=resizeElement(original,handle,px*art.width/rect.width,py*art.height/rect.height,art,height);
      node.querySelector('.artwork-sheet').src=svgUrl({...page,artwork:{...art,elements:art.elements.map(el=>el===element?draft:handle==='move'&&element.kind==='bubble'&&el.bubbleId===id?{...el,x:el.x+draft.x-original.x,y:el.y+draft.y-original.y}:el)}});schedulePreviewCleanup();
      const hit=[...node.querySelectorAll('.artwork-hit')].find(n=>n.dataset.artworkId===id),box=bounds(draft,elementHeight(draft));
      Object.assign(hit.style,{left:box.x*state.w/art.width+'px',top:box.y*state.h/art.height+'px',width:box.width*state.w/art.width+'px',height:box.height*state.h/art.height+'px'});
      drawHandles(node,draft,art);
    }
    function finish(commit){
      document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',up);document.removeEventListener('pointercancel',cancel);document.removeEventListener('keydown',key,true);window.removeEventListener('blur',cancel);
      if(node.hasPointerCapture(pointerId))node.releasePointerCapture(pointerId);
      gesture=null;
      if(commit&&!moved&&handle==='move'&&element.kind==='text')lastTextTap={id:element.id,page:page.id,time:performance.now(),x:origin.x,y:origin.y};
      if(commit&&moved&&state===originalState&&art.elements.includes(element)&&JSON.stringify(draft)!==JSON.stringify(original)){checkpoint();if(handle==='move'&&element.kind==='bubble')for(const child of art.elements.filter(e=>e.bubbleId===id)){child.x+=draft.x-original.x;child.y+=draft.y-original.y;}Object.assign(element,draft);}
      renderEditor();renderPreview();
      // Pointer capture ends before click dispatch: don't select an underlying block.
      const suppress=e=>{e.stopPropagation();e.preventDefault();};
      document.addEventListener('click',suppress,true);setTimeout(()=>document.removeEventListener('click',suppress,true),0);
    }
    function up(e){if(e.pointerId===pointerId)finish(true);}
    function cancel(){finish(false);}
    function key(e){if(e.key==='Escape'||((e.ctrlKey||e.metaKey)&&['z','y'].includes(e.key.toLowerCase()))){e.preventDefault();e.stopImmediatePropagation();finish(false);}}
    document.addEventListener('pointermove',move,{passive:false});document.addEventListener('pointerup',up);document.addEventListener('pointercancel',cancel);document.addEventListener('keydown',key,true);window.addEventListener('blur',cancel);
  }
  const baseEditor=renderEditor;
  renderEditor=function(){
    const page=current();
    if(!page?.artwork) return baseEditor();
    const fields=page.artwork.elements||[];
    if(!selected(page)) selectedId=fields[0]?.id||'';
    const el=selected(page);
    const compact=el?removalPlan(fields,el.id,elementHeight):{shift:0,ids:[]};
    $('editor').innerHTML='<div class="brand-note">Kliknij blok na stronie. Dwuklik w tekst lub przycisk „Edytuj tekst” otwiera edycję na stronie. Kliknięcie poza polem zapisuje zmianę, Esc ją anuluje. Przeciągnij jego środek, aby go przesunąć, lub uchwyt ramki, aby zmienić rozmiar. Tekst zawija się do szerokości ramki; jej wysokość rośnie, jeśli treść potrzebuje więcej miejsca. Esc anuluje przeciąganie. Zdjęcia i ikony z aktywną ramką podmienisz przyciskiem „Podmień”. Dekoracje strony pozostają w tle.</div>'+(page.artwork.version<3?'<button type="button" id="artworkEnableGraphics" class="secondary full">Uaktywnij zdjęcia i ikony w starszej kopii</button><div id="artworkUpgradeStatus" class="status" role="status"></div>':'')+'<label>Element</label><select id="artworkSelect">'+fields.map((e,i)=>'<option value="'+escapeXml(e.id)+'" '+(e.id===selectedId?'selected':'')+'>'+(i+1)+'. '+escapeXml((e.text||'Obrazek').slice(0,80))+'</option>').join('')+'</select><div class="actions"><button type="button" id="artworkAddText" class="mini secondary">+ Tekst</button><button type="button" id="artworkAddLink" class="mini secondary">+ Obszar linku</button><button type="button" id="artworkDelete" class="mini danger" '+(!el?'disabled':'')+'>Usuń element</button><button type="button" id="artworkDeleteCompact" class="mini secondary" '+(!compact.ids.length?'disabled':'')+'>Usuń i dosuń poniżej ('+compact.ids.length+')</button></div><p class="import-note">Dosuwanie obejmuje osobne elementy w tej samej kolumnie, do najbliższego bloku przecinającego kolumnę. Wspólne tło pozostaje nieruchome. Osobne zdjęcia i ikony możesz usuwać lub podmieniać.</p><label>Dodaj obrazek</label><input type="file" id="artworkImage" accept="image/png,image/jpeg,image/webp">'+(el?'<label>'+(el.kind==='text'?'Treść całego bloku':'Nazwa elementu')+'</label><textarea id="artworkText">'+escapeXml(el.text||'')+'</textarea>'+(el.kind==='text'?'<div class="artwork-format-toolbar" role="group" aria-label="Formatowanie zaznaczenia"><button type="button" id="artworkBold" class="mini secondary" aria-label="Pogrub zaznaczenie" aria-pressed="false"><b>B</b></button><label>Kolor zaznaczenia<input type="color" id="artworkSelectionColor" value="#1d1e3c"></label><button type="button" id="artworkApplyColor" class="mini secondary">Zastosuj kolor</button><button type="button" id="artworkClearFormat" class="mini ghost">Wyczyść formatowanie</button></div><p id="artworkSelectionNote" class="import-note" aria-live="polite">Zaznacz fragment tekstu powyżej, a następnie wybierz formatowanie. Efekt zobaczysz na stronie.</p>':'')+(el.kind==='image'?'<label>Podmień wybrany obrazek<input type="file" id="artworkReplaceImage" accept="image/png,image/jpeg,image/webp"></label><p class="import-note">Nowy obrazek zachowa ramkę, położenie i link wybranego elementu.</p><p id="artworkImageStatus" class="status" role="status"></p>':'')+'<div class="artwork-controls">'+[['x','X'],['y','Y'],['width','Szerokość'],...(el.kind!=='text'?[['height','Wysokość']]:[['boxHeight','Wysokość ramki (min.)'],['fontSize','Rozmiar tekstu'],['lineHeight','Interlinia'],['letterSpacing','Odstęp między literami']])].map(([key,label])=>'<label>'+label+'<input type="number" step="0.1" data-artwork-key="'+key+'" value="'+number(el[key],key==='lineHeight'?1.5:0)+'"></label>').join('')+'</div>'+(el.kind==='bubble'?'<label>Kolor dymku <input type="color" id="artworkColor" value="'+color(el.color)+'"></label>':el.kind!=='text'?'':'<label>Kolor bazowy tekstu <input type="color" id="artworkColor" value="'+color(el.color)+'"></label><label><input type="checkbox" id="artworkFit" '+(el.fit?'checked':'')+'> Zachowaj szerokość oryginalnego wiersza</label>')+'<label>Link (opcjonalnie)</label><input id="artworkLink" type="text" placeholder="https://www.doctor.one" value="'+escapeXml(el.link||'')+'"><div id="artworkLinkNote" class="status"></div><label>Margines obszaru linku <input id="artworkLinkPadding" type="number" min="0" max="100" value="'+number(el.linkPadding,0,0,100)+'"></label><p class="import-note">Link będzie klikalny w wyeksportowanym PDF-ie. Dla przycisku w tle dodaj obszar linku i ustaw jego położenie oraz rozmiar.</p>':'');
    if($('artworkEnableGraphics'))$('artworkEnableGraphics').onclick=async()=>{
      const button=$('artworkEnableGraphics'),status=$('artworkUpgradeStatus');button.disabled=true;status.textContent='Sprawdzam dostępne grafiki…';
      try{const count=await enableSourceGraphics();if(!count)status.textContent='Nie znaleziono pasującej aktualizacji tła. Wybierz najnowszą wersję szablonu z biblioteki.';}
      catch(error){status.textContent=error.message||'Nie udało się wczytać grafik.';}
      finally{button.disabled=false;}
    };
    $('artworkSelect').onchange=e=>{selectedId=e.target.value;renderEditor();renderPreview();};
    $('artworkAddText').onclick=()=>{checkpoint();const field={id:uid('art'),kind:'text',text:'Nowy tekst',x:32,y:60,width:300,fontSize:14,lineHeight:1.5,color:'#1d1e3c',fit:false};fields.push(field);selectedId=field.id;renderEditor();renderPreview();};
    $('artworkAddLink').onclick=()=>{checkpoint();const field={id:uid('link'),kind:'link',text:'Obszar linku',link:'',x:32,y:page.artwork.height-70,width:240,height:32};fields.push(field);selectedId=field.id;renderEditor();renderPreview();};
    $('artworkDelete').onclick=()=>{checkpoint();page.artwork.elements=fields.filter(e=>e.id!==selectedId);selectedId='';renderEditor();renderPreview();};
    $('artworkDeleteCompact').onclick=()=>{
      const plan=removalPlan(fields,selectedId,elementHeight);if(!plan.ids.length)return;
      checkpoint();page.artwork.elements=fields.filter(e=>e.id!==selectedId);
      page.artwork.elements.forEach(e=>{if(plan.ids.includes(e.id))e.y-=plan.shift;});
      selectedId='';renderEditor();renderPreview();
    };
    $('artworkImage').onchange=async e=>{
      const file=e.target.files?.[0];if(!file) return;
      const src=await readImageFile(file);
      if(!imageData(src)||!state.screens.includes(page)) return;
      checkpoint();const field={id:uid('art'),kind:'image',src,text:file.name,x:32,y:60,width:150,height:150};fields.push(field);selectedId=field.id;renderEditor();renderPreview();
    };
    if(!el) return;
    $('artworkText').onbeforeinput=checkpoint;
    $('artworkText').oninput=e=>{
      if(el.kind==='text'){
        rememberSourceStyles(el);
        if(el.textStyles)el.textStyles=remapStyles(el.text,e.target.value,el.textStyles);
        if(el.sourceStyles)el.sourceStyles=remapStyles(el.text,e.target.value,el.sourceStyles);
      }
      el.text=e.target.value;el.fit=false;if($('artworkFit'))$('artworkFit').checked=false;renderPreview();
    };
    if(el.kind==='text'){
      const input=$('artworkText'),bold=$('artworkBold'),apply=$('artworkApplyColor'),clear=$('artworkClearFormat');
      function selection(){return {start:input.selectionStart,end:input.selectionEnd};}
      function updateFormat(){
        const {start,end}=selection(),has=end>start;
        bold.disabled=apply.disabled=clear.disabled=!has;
        const styles=cells(el.text,el.textStyles);
        bold.setAttribute('aria-pressed',String(has&&styles.slice(start,end).every(s=>s.bold===true)));
        $('artworkSelectionNote').textContent=has?'Formatowanie dotyczy zaznaczonego fragmentu. Efekt zobaczysz na stronie.':'Zaznacz fragment tekstu powyżej, a następnie wybierz formatowanie. Efekt zobaczysz na stronie.';
      }
      function format(patch){
        const {start,end}=selection();if(end<=start)return;
        checkpoint();
        if(typeof patch.bold==='boolean'){rememberSourceStyles(el);el.layoutEdited=true;el.fit=false;$('artworkFit').checked=false;}
        el.textStyles=applyStyle(el.text,el.textStyles,start,end,patch);
        // If source text cannot be aligned, use the paragraph renderer for exact selection offsets.
        if(originalLayout(el)&&!originalOffsets(el)){rememberSourceStyles(el);el.layoutEdited=true;el.fit=false;}
        renderPreview();input.focus({preventScroll:true});input.setSelectionRange(start,end);updateFormat();
      }
      input.addEventListener('select',updateFormat);input.addEventListener('keyup',updateFormat);input.addEventListener('mouseup',updateFormat);input.addEventListener('input',updateFormat);
      for(const button of [bold,apply,clear])button.onmousedown=e=>e.preventDefault();
      bold.onclick=()=>format({bold:bold.getAttribute('aria-pressed')!=='true'});
      apply.onclick=()=>format({color:$('artworkSelectionColor').value});
      clear.onclick=()=>format({bold:null,color:null});
      input.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='b'){e.preventDefault();updateFormat();bold.click();}});
      updateFormat();
    }
    if($('artworkReplaceImage'))$('artworkReplaceImage').onchange=async e=>{
      const file=e.target.files?.[0];if(!file)return;
      const status=$('artworkImageStatus'),originalState=state,originalSrc=el.src;
      status.textContent='Wczytuję obrazek…';
      try{
        if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw Error('Wybierz plik PNG, JPG lub WebP.');
        if(file.size>20*1024*1024)throw Error('Wybierz obrazek mniejszy niż 20 MB.');
        const src=await readImageFile(file);if(!imageData(src))throw Error('Nie udało się odczytać obrazka.');
        const image=new Image();image.src=src;await image.decode();
        if(!image.naturalWidth||!image.naturalHeight)throw Error('Plik nie zawiera poprawnego obrazka.');
        if(state!==originalState||!state.screens.includes(page)||!page.artwork.elements.includes(el)||el.src!==originalSrc)return;
        checkpoint();el.src=src;
        status.textContent='Obrazek podmieniony. Położenie, rozmiar i link pozostały bez zmian.';renderPreview();
      }catch(error){status.textContent=error.message||'Nie udało się podmienić obrazka.';}
      finally{e.target.value='';}
    };

    document.querySelectorAll('[data-artwork-key]').forEach(input=>{
      input.onfocus=checkpoint;
      input.oninput=()=>{const k=input.dataset.artworkKey,v=number(input.value);if(el.kind==='bubble'&&['x','y'].includes(k))for(const child of fields.filter(e=>e.bubbleId===el.id))child[k]+=v-el[k];el[k]=v;if(['fontSize','width','lineHeight','letterSpacing'].includes(input.dataset.artworkKey)){el.fit=false;el.layoutEdited=true;}renderPreview();};
    });
    $('artworkLink').onbeforeinput=checkpoint;
    $('artworkLink').oninput=e=>{el.link=e.target.value;updateLinkNote();};
    $('artworkLinkPadding').onfocus=checkpoint;
    $('artworkLinkPadding').oninput=e=>{el.linkPadding=number(e.target.value,0,0,100);};
    function updateLinkNote(){
      const url=safeLink(el.link),note=$('artworkLinkNote');
      $('artworkLink').setCustomValidity(el.link&&!url?'Podaj pełny adres https://, http://, mailto: lub tel:.':'');
      note.innerHTML=url?'<a href="'+escapeXml(url)+'" target="_blank" rel="noopener noreferrer">Sprawdź link ↗</a>':(el.link?'Niepoprawny adres linku.':'Bez linku.');
    }
    updateLinkNote();
    if($('artworkColor'))$('artworkColor').oninput=e=>{checkpoint();el.color=e.target.value;el.colorOverride=true;renderPreview();};
    if($('artworkFit'))$('artworkFit').onchange=e=>{checkpoint();el.fit=e.target.checked;el.layoutEdited=true;renderPreview();};
  };
  async function enableSourceGraphics(){
    const original=state,snapshot=JSON.stringify(state),plans=[];
    const pages=state.screens.filter(p=>p.artwork&&p.artwork.version<3);
    const hash=async text=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(n=>n.toString(16).padStart(2,'0')).join('');
    const fingerprints=await Promise.all(pages.map(p=>hash(p.artwork.background||'')));
    const response=await fetch('../templates/index.json',{cache:'no-store'});if(!response.ok)throw Error('Nie udało się odczytać biblioteki szablonów.');
    const index=await response.json();
    for(const item of (index.templates||[]).filter(t=>t.graphicsVersion>=1)){
      if(!/^templates\/[a-z\d_-]+\.json$/i.test(item.file||''))continue;
      const response=await fetch('../'+item.file,{cache:'no-store'});if(!response.ok)continue;
      const payload=await response.json();
      for(const candidate of payload.project?.screens||[]){
        const art=candidate.artwork;if(!art?.previousBackgroundSha256||art.version<3||!imageData(art.background))continue;
        pages.forEach((page,i)=>{
          if(plans.some(plan=>plan.page===page)||fingerprints[i]!==art.previousBackgroundSha256||page.artwork.width!==art.width||page.artwork.height!==art.height)return;
          const images=(art.elements||[]).filter(el=>el.kind==='image'&&el.sourceGraphic&&imageData(el.src)).map(el=>({...el,id:uid('art')}));
          if(images.length)plans.push({page,background:art.background,images});
        });
      }
    }
    if(state!==original||JSON.stringify(state)!==snapshot)throw Error('Projekt zmienił się w trakcie pobierania. Kliknij ponownie, aby uaktywnić grafiki.');
    if(!plans.length)return 0;
    checkpoint();
    for(const plan of plans){plan.page.artwork.background=plan.background;plan.page.artwork.elements.push(...plan.images);plan.page.artwork.version=3;}
    renderEditor();renderPreview();showToast('Zdjęcia i ikony są aktywne. Twoje teksty i ustawienia zostały zachowane.');
    return plans.reduce((n,p)=>n+p.images.length,0);
  }
  async function importFile(file){
    const original=state,snapshot=JSON.stringify(state),data=new Uint8Array(await file.arrayBuffer());
    if(new TextDecoder().decode(data.slice(0,5))!=='%PDF-') throw Error('Ten plik AI nie zawiera warstwy PDF. Zapisz go w Illustratorze z opcją zgodności z PDF lub wyeksportuj PDF.');
    $('importStatus').textContent='Odtwarzam układ PDF / Illustratora…';
    const pdf=await pdfjsLib.getDocument({data:data.slice(),fontExtraProperties:true,isEvalSupported:false}).promise;
    try{
      if(pdf.numPages>30) throw Error('Wybierz materiał zawierający do 30 stron.');
      const screens=[],layouts=[],fonts={},prefix=uid('font').replace(/[^a-z\d_]/gi,'');
      for(let pageNo=1;pageNo<=pdf.numPages;pageNo++){
        const page=await pdf.getPage(pageNo),viewport=page.getViewport({scale:1});
        if(viewport.width*viewport.height>4000000) throw Error('Strona jest zbyt duża do importu edytowalnego układu.');
        // Load source fonts through PDF.js; never use this render as the background.
        const canvas=document.createElement('canvas'),vp=viewport;canvas.width=Math.ceil(vp.width);canvas.height=Math.ceil(vp.height);
        await page.render({canvasContext:canvas.getContext('2d'),viewport:vp}).promise;
        const content=await page.getTextContent(),ops=await page.getOperatorList(),OPS=pdfjsLib.OPS;
        const runs=[];let ink='#000000',fontName='',textFontSize=1,charSpacing=0,wordSpacing=0;
        const colorStack=[];
        ops.fnArray.forEach((fn,i)=>{
          const args=ops.argsArray[i];
          if(fn===OPS.save)colorStack.push({ink,fontName,textFontSize,charSpacing,wordSpacing});
          if(fn===OPS.restore&&colorStack.length){const saved=colorStack.pop();ink=saved.ink;fontName=saved.fontName;textFontSize=saved.textFontSize;charSpacing=saved.charSpacing;wordSpacing=saved.wordSpacing;}
          if(fn===OPS.setFillRGBColor)ink=typeof args[0]==='string'?args[0]:'#'+Array.from(args).map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');
          if(fn===OPS.setFont){fontName=args[0];textFontSize=args[1];}
          if(fn===OPS.setCharSpacing)charSpacing=args[0];
          if(fn===OPS.setWordSpacing)wordSpacing=args[0];
          if(fn===OPS.showText){
            const glyphs=(args[0]||[]).filter(g=>typeof g==='object'&&g),key=prefix+'_'+fontName;
            if(!fonts[key]){
              const f=page.commonObjs.get(fontName);
              if(f?.data){let binary='';for(const b of f.data)binary+=String.fromCharCode(b);fonts[key]={data:'data:font/ttf;base64,'+btoa(binary),map:{},advance:{}};}
            }
            if(fonts[key])glyphs.forEach(g=>{if(g.unicode&&g.fontChar)fonts[key].map[g.unicode]=g.fontChar;if(g.unicode&&Number.isFinite(g.width))fonts[key].advance[g.unicode]=g.width/1000;});
            runs.push({text:glyphs.map(g=>g.unicode||'').join('').normalize('NFKC').trim(),color:ink,font:fontName,glyphs:args[0]||[],textFontSize,charSpacing,wordSpacing});
          }
        });
        const elements=[];
        for(const item of content.items){
          if(!item.str?.trim())continue;
          const tx=pdfjsLib.Util.transform(viewport.transform,item.transform),size=Math.hypot(tx[2],tx[3]);
          const run=runs.find(r=>r.font===item.fontName&&r.text===item.str.normalize('NFKC').trim());
          elements.push({id:uid('art'),kind:'text',text:item.str,pdfFont:item.fontName,horizontalSize:Math.hypot(tx[0],tx[1]),x:tx[4],y:tx[5],width:Math.max(4,item.width),fontSize:size,lineHeight:1.4,color:run?.color||'#1d1e3c',font:fonts[prefix+'_'+item.fontName]?prefix+'_'+item.fontName:'',rotation:Math.atan2(tx[1],tx[0])*180/Math.PI,fit:true});
        }
        layouts.push({width:viewport.width,height:viewport.height,transform:viewport.transform,texts:elements});
        screens.push({id:uid('p'),type:'artwork',title:'Strona '+pageNo,blocks:[],artwork:{version:4,width:viewport.width,height:viewport.height,background:'',elements:restoreTrackedText(elements,runs)}});
      }
      $('importStatus').textContent='Oddzielam tekst i dymki od warstwy graficznej…';
      const separated=await window.ArtworkPdfSource.textFreePdf(data,window.PDFLib,layouts);
      const graphics=await pdfjsLib.getDocument({data:separated.bytes,isEvalSupported:false}).promise;
      try{
        for(let i=0;i<screens.length;i++){
          const page=await graphics.getPage(i+1),content=await page.getTextContent();
          if(content.items.some(item=>item.str?.trim()))throw Error('Nie udało się całkowicie oddzielić tekstu. Import został przerwany.');
          const vp=page.getViewport({scale:2}),canvas=document.createElement('canvas');
          canvas.width=Math.ceil(vp.width);canvas.height=Math.ceil(vp.height);
          await page.render({canvasContext:canvas.getContext('2d'),viewport:vp}).promise;
          const art=screens[i].artwork;
          art.background=canvas.toDataURL('image/png');
          const bubbles=separated.bubbles[i].map(b=>({...b,id:uid('bubble'),text:'Dymek wiadomości'}));
          const groups=new Map();
          for(const el of art.elements){
            const b=bubbles.find(b=>el.x>=b.x-3&&el.x+el.width<=b.x+b.width+3&&el.y>=b.y&&el.y<=b.y+b.height+2);
            const key=b?.id||'';
            if(!groups.has(key))groups.set(key,[]);
            groups.get(key).push(b?{...el,bubbleId:b.id}:el);
          }
          art.elements=[...bubbles,...[...groups.values()].flatMap(groupElements)];
        }
      }finally{await graphics.destroy();}
      if(state!==original||JSON.stringify(state)!==snapshot) throw Error('Projekt zmienił się w trakcie importu. Wgraj plik ponownie.');
      checkpoint();const first=screens[0].artwork;
      state={...initialState(),name:file.name.replace(/\.(ai|pdf)$/i,''),format:'custom',w:first.width*4/3,h:first.height*4/3,screens,selected:screens[0].id,artworkFonts:fonts};
      selectedId='';render();
      const count=screens.reduce((n,p)=>n+p.artwork.elements.filter(e=>e.kind==='text').length,0),bubbleCount=screens.reduce((n,p)=>n+p.artwork.elements.filter(e=>e.kind==='bubble').length,0);
      $('importStatus').className='status ok';$('importStatus').textContent='Zaimportowano '+screens.length+' stron i '+count+' edytowalnych pól tekstowych i '+bubbleCount+' edytowalnych dymków. Tło nie zawiera tekstu PDF; napisy zapisane jako krzywe lub obrazy pozostają grafiką.'+(count?'':' Brak tekstu do edycji: może być zamieniony na krzywe lub zapisany jako obraz.');
      return state;
    }finally{await pdf.destroy();}
  }
  const baseMakePdf=makeEditablePdf;
  makeEditablePdf=async function(){
    exportingArtwork++;
    try{
    for(const page of state.screens)for(const el of page.artwork?.elements||[]){
      if(el.link&&!safeLink(el.link))throw Error('Popraw nieprawidłowy link w elemencie „'+String(el.text||'').slice(0,50)+'”.');
    }
    await fullFontsReady;
    await document.fonts.ready;
    await Promise.all([...document.querySelectorAll('.artwork-sheet')].map(image=>image.decode()));
    // Export each artwork directly from the same SVG as the editor, at 4x
    // native PDF resolution. No DOM screenshot, CSS scaling or JPEG compression.
    let doc;
    if(state.screens.length && state.screens.every(p=>p.artwork)){
      doc=await PDFLib.PDFDocument.create();
      for(const source of state.screens){
        const art=source.artwork,w=number(art.width,595,1),h=number(art.height,842,1);
        const scale=Math.min(6,8192/Math.max(w,h),Math.sqrt(22000000/(w*h)));
        const cw=Math.ceil(w*scale),ch=Math.ceil(h*scale);
        const svg=cleanXml(svgFor(source)).replace(/^<svg([^>]*?) width="[^"]+" height="[^"]+"/,(_,attrs)=>'<svg'+attrs+' width="'+cw+'" height="'+ch+'"');
        const url=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml;charset=utf-8'}));
        const canvas=document.createElement('canvas');canvas.width=cw;canvas.height=ch;
        try{
          const img=new Image();img.src=url;await img.decode();
          const ctx=canvas.getContext('2d',{alpha:false});ctx.fillStyle='#fff';ctx.fillRect(0,0,cw,ch);ctx.drawImage(img,0,0,cw,ch);
          const blob=await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Nie udało się zapisać strony PDF.')),'image/png'));
          const png=await doc.embedPng(await blob.arrayBuffer());
          const page=doc.addPage([w,h]);page.drawImage(png,{x:0,y:0,width:w,height:h});
        }finally{URL.revokeObjectURL(url);canvas.width=canvas.height=1;}
      }
      const name=$('projectName').value.trim()||state.name||'Materiał';
      const project=new TextEncoder().encode(JSON.stringify({...cloneState(),name}));
      await doc.attach(project,'pdf-mobile-generator-project.json',{mimeType:'application/json',description:'Editable project for PDF mobile generator'});
      doc.setTitle(name);doc.setCreator('PDF mobile generator - Doctor.One');
    }else{
      const bytes=await baseMakePdf();
      doc=await PDFLib.PDFDocument.load(bytes);
    }
    for(let i=0;i<state.screens.length;i++){
      const source=state.screens[i],art=source.artwork;
      if(!art)continue;
      const page=doc.getPage(i),sx=page.getWidth()/art.width,sy=page.getHeight()/art.height;
      for(const element of art.elements){
        const url=safeLink(element.link);if(!url)continue;
        const rect=linkRect(element,elementHeight(element));
        const left=Math.max(0,rect.x),top=Math.max(0,rect.y),right=Math.min(art.width,rect.x+rect.width),bottom=Math.min(art.height,rect.y+rect.height);
        if(right<=left||bottom<=top)continue;
        const annotation=doc.context.obj({Type:'Annot',Subtype:'Link',Rect:[left*sx,page.getHeight()-bottom*sy,right*sx,page.getHeight()-top*sy],Border:[0,0,0],A:{Type:'Action',S:'URI',URI:PDFLib.PDFString.of(url)}});
        page.node.addAnnot(doc.context.register(annotation));
      }
    }
    return await doc.save();
    }finally{exportingArtwork--;schedulePreviewCleanup();}
  };
  window.PdfArtwork={pageHtml,svgFor,importFile,linesFor,elementHeight,enableSourceGraphics};
  render();
})();
