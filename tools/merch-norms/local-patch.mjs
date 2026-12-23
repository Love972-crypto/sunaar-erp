/* LOCAL additions to the merch site's bundle (index-*.js), applied by server.mjs (localhost copy)
 * and export-erp.mjs (the ERP page). ./site-original stays untouched.
 *
 * 1. Showroom columns. In a category's "Actual vs Norms" table, with all slabs and no MFG
 *    filter the table is the site's own (rows = manufacturer / design, columns = weight slabs).
 *    Once the Weight slab filter picks some slabs (no MFG filter), the columns become the showroom
 *    codes (CHK, MMK, DLK, PRA, DRG, JMI, N18, GBA), each with Norm · Actual · Diff (· Sale · Turn),
 *    then a Total; rows stay manufacturer / design. The picked slabs are added in each cell.
 *    Diff = Actual − Norm, added over the slabs that have a norm: minus = short (red),
 *    plus = extra (amber). Pieces or weight follows the dialog's Pieces / Weight toggle; norms are
 *    the site's own (Edit norms included); the search box still filters the rows.
 * 2. MFG type / Design filter, next to the weight slab filter (also in the full screen table):
 *    one MFG type (or All), then one of its designs (or All). With an MFG type picked the table
 *    turns round (owner, 2026-12-15): header = the MFG type (· design), under it the weight slabs
 *    (no slab picked = all) and a Total, each with Norm · Actual · Diff · Sale · Turn; rows = the
 *    showrooms, then Total (8 showrooms) and KHO (stock only). All header rows stay frozen.
 *    Kept per category while the dialog is open.
 * 3. Stock turn (window.LOCAL_TURN from the build): Sale = signed sold pcs / net g of the year up to
 *    the stock date (each sold tag traced by tag id to its last stock row, mapped by code).
 *    Turn = Sale ÷ the category's turn number (divisions.json; the ERP's stock turn divisors),
 *    divided straight (owner, 2026-12-15): every figure shown is its own Sale ÷ number, pcs
 *    rounded up once at the end (141 ÷ 3 = 47, 28 ÷ 5 = 5.6 → 6); totals are the total Sale ÷
 *    number, not the sum of the cells' turns. Weight is not rounded. With no turn number,
 *    Turn = Sale. Shown in the showroom table and on every category tile (for the
 *    showroom picked above the tiles: All = the 8 showrooms).
 *
 * The bundle is minified; every anchor below must appear exactly once or the patch
 * stops with an error (a new site build needs this file checked, not guessed).
 */

/* Names used from the bundle's module scope (checked once, when the patch is made):
 *   s = jsx runtime, U = React, Bt = live stock/norm model, A0 = getResult(group, category, branch, opts),
 *   Db / Rb = slab options / slab filter, Hb = pieces → weight, hi = slab label,
 *   Re = pcs format, Wt = weight format, Ca = is number, mn = chevron icon, tS = category tile. */
const COMPONENT = String.raw`/* Showroom count from the ERP branch master (window.MERCH_BRANCHES), else the site's eight. */
/* Owner 2026-12-19 ("difference only hata do"): the closed "Difference only" table under the dialog table is gone. */
/* Owner 2026-12-17 ("2 aur 3 karo"): the category table drops weight slab columns that are empty in every row
   (no norm or norm 0, no stock) and in the Category stock row; the row totals do not change, as those columns
   hold nothing. Every per-slab array of the matrix, the rows and the category result is cut the same way. */
function SxTrim(dt,yt,cat){
const n=dt&&dt.slabs?dt.slabs.length:0;if(!n)return{matrix:dt,rows:yt,categoryResult:cat};
const nz=v=>Ca(v)&&Number(v)!==0;
const keep=dt.slabs.map((_,w)=>yt.some(r=>nz(r.norms&&r.norms[w])||nz(r.actuals&&r.actuals[w])||nz(r.pieceActuals&&r.pieceActuals[w]))
 ||!!(cat&&cat.slabs&&cat.slabs[w]&&(nz(cat.slabs[w].normPcs)||nz(cat.slabs[w].actualPcs))));
if(keep.every(Boolean)||!keep.some(Boolean))return{matrix:dt,rows:yt,categoryResult:cat};
const cut=o=>{if(!o)return o;const c={...o};for(const k of Object.keys(c))if(Array.isArray(c[k])&&c[k].length===n)c[k]=c[k].filter((_,w)=>keep[w]);return c};
return{matrix:cut(dt),rows:yt.map(cut),categoryResult:cut(cat)}}
/* Cards (owner 2026-12-17, "2 aur 3 karo"): the biggest shortage first (Actual − Norm, lowest first), then the rest,
   "Norm not set" last; within a tie the site's own order. */
function SxSortCards(list){const d=z=>Ca(z.result&&z.result.normPcs)&&Ca(z.result&&z.result.actualPcs)?z.result.actualPcs-z.result.normPcs:null;
return list.map((z,i)=>({z,i,v:d(z)})).sort((a,b)=>(a.v===null)-(b.v===null)||(a.v??0)-(b.v??0)||a.i-b.i).map(x=>x.z)}
/* A strip above the cards naming the categories whose norm is not set; each name opens that category. */
function SxNotSet({items:I,onOpen:q}){const l=I.filter(z=>!Ca(z.result&&z.result.normPcs)).sort((a,b)=>(b.result.actualPcs||0)-(a.result.actualPcs||0));if(!l.length)return null;
return s.jsxs("div",{className:"sx-notset",role:"note",children:[s.jsxs("span",{className:"sx-notset-title",children:["Norm not set · ",l.length]}),
 l.map(z=>s.jsxs("button",{type:"button",className:"sx-notset-chip",onClick:e=>q(z.category,e),children:[z.category.name,s.jsx("small",{children:Ca(z.result.actualPcs)?Re(z.result.actualPcs)+(z.result.actualPcs===1?" pc":" pcs")+" in stock":""})]},z.category.name))]})}
/* Edit norms (owner 2026-12-19, "naya weight slab dal na ho toh"): add a weight slab to this category, Gold Plain and
   PJWS only (Diamond's carat slabs come from the ERP's Weight / Carat Norm). The laptop bridge keeps it in
   backend/.../merchNorms/config/local-slabs.json and builds the model again (no server, no database); the page then
   reloads. A slab inside another one splits it (35–1000 g + 40–50 g → 35–40 · 40–50 · 50–1000 g); one across two
   slabs is refused. "Undo slab changes" puts the category back to its divisions.json slabs. */
function SxAddSlab({draft:c,dirty:w}){
 const[open,setOpen]=U.useState(!1),[fv,setF]=U.useState(""),[tv,setT]=U.useState(""),[busy,setBusy]=U.useState(!1),[msg,setMsg]=U.useState(null);
 if(!c||(c.collectionId!=="pjws"&&c.collectionId!=="gold-plain"))return null;
 const list=(c.slabs||[]).filter(z=>Ca(z.from)&&Ca(z.to)).map(z=>[z.from,z.to]).sort((p,q)=>p[0]-q[0]);
 if(!list.length)return null;
 const added=(c.slabs||[]).filter(z=>z.addedLocally);
 const lab=z=>z[0]+"–"+z[1]+" g";
 const num=v=>{const t=String(v).trim();if(t==="")return null;const n=Number(t);return Number.isFinite(n)?Math.round(n*1000)/1000:null};
 const a=num(fv),b=num(tv);let plan=null,err=null;
 if(fv.trim()!==""&&tv.trim()!==""){
  if(a===null||b===null)err="Enter From and To in grams, for example 40 and 50.";
  else if(a<0)err="From cannot be below 0 g.";else if(b<=a)err="To must be more than From.";else if(b>100000)err="To cannot be more than 100000 g.";
  else if(list.some(z=>z[0]===a&&z[1]===b))err=lab([a,b])+" is already a slab.";
  else{const hit=list.filter(z=>a<z[1]&&b>z[0]);
   if(!hit.length)plan=lab([a,b])+" becomes a new slab: no current slab holds this weight.";
   else if(hit.length===1&&hit[0][0]<=a&&b<=hit[0][1]){const h=hit[0],parts=[...(a>h[0]?[[h[0],a]]:[]),[a,b],...(h[1]>b?[[b,h[1]]]:[])];
    plan=lab(h)+" becomes "+parts.map(lab).join(" · ")+". A norm set for "+lab(h)+" is not split up: check these norms after the page reloads."}
   else err=lab([a,b])+" runs across "+hit.map(lab).join(" and ")+". Pick a range inside one slab, or in a gap between slabs."}}
 const send=async body=>{setBusy(!0);setMsg(null);
  try{const r=await fetch(Ob+"/slabs",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({categoryId:c.categoryId,...body})});
   const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j&&j.error&&j.error.message||j&&j.message||"The slab was not saved.");
   setMsg({ok:!0,text:body.action==="reset"?"Slabs are back to the original. The page reloads…":"Slab saved. The page reloads with the new slab…"});setTimeout(()=>location.reload(),900)}
  catch(e){setMsg({ok:!1,text:e&&e.message||"The slab was not saved."});setBusy(!1)}};
 const noEnter=e=>{e.key==="Enter"&&e.preventDefault()};
 return s.jsxs("div",{className:"sx-addslab",children:[
  !open&&s.jsxs("div",{className:"sx-addslab-bar",children:[
   s.jsx("button",{type:"button",className:"button button-secondary",disabled:w||busy,onClick:()=>{setOpen(!0);setMsg(null)},children:"+ Add weight slab"}),
   w?s.jsx("span",{className:"sx-addslab-note",children:"Save or cancel the norm entries first: the page reloads after a new slab."}):
    added.length>0&&s.jsxs("span",{className:"sx-addslab-note",children:["Added here: ",added.map(z=>z.range).join(" · ")]}),
   added.length>0&&s.jsx("button",{type:"button",className:"sx-addslab-undo",disabled:w||busy,onClick:()=>{window.confirm("Put the weight slabs of "+c.categoryName+" back to the original? Norm pieces saved for the added slabs stop showing.")&&send({action:"reset"})},children:"Undo slab changes"})]}),
  open&&s.jsxs("div",{className:"sx-addslab-form",role:"group","aria-label":"Add weight slab",children:[
   s.jsxs("label",{children:[s.jsx("span",{children:"From (g)"}),s.jsx("input",{type:"text",inputMode:"decimal",value:fv,onChange:e=>setF(e.target.value),onKeyDown:noEnter,placeholder:"40",autoFocus:!0})]}),
   s.jsxs("label",{children:[s.jsx("span",{children:"To (g)"}),s.jsx("input",{type:"text",inputMode:"decimal",value:tv,onChange:e=>setT(e.target.value),onKeyDown:noEnter,placeholder:"50"})]}),
   s.jsx("button",{type:"button",className:"button button-primary",disabled:busy||!plan,onClick:()=>send({action:"add",from:a,to:b}),children:busy?"Saving…":"Add slab"}),
   s.jsx("button",{type:"button",className:"button button-secondary",disabled:busy,onClick:()=>{setOpen(!1);setF("");setT("");setMsg(null)},children:"Cancel"}),
   s.jsx("p",{className:"sx-addslab-hint"+(err?" is-error":""),role:err?"alert":void 0,children:err||plan||"Pieces from From g up to under To g go into the new slab. Its norm starts as Not set. Now: "+list.map(lab).join(" · ")})]}),
  msg&&s.jsx("p",{className:"sx-addslab-msg"+(msg.ok?"":" is-error"),role:"status",children:msg.text})]})}
/* Owner 2026-12-19 (Diamond, ERP norms): a category whose norms are on the category only (the ERP's per product ×
   carat slab; no MFG × design row has one) shows them on the table's total row. In weight the category result
   already holds the estimated norm weight. w = slab index, or -1 for the row total over the slabs shown. */
function SxCatNorm(rows,cat,w,slabCount){
 if(rows.some(r=>(r.norms||[]).some(Ca))||!cat||!cat.slabs)return w<0?Ht(rows.map(r=>r.normTotal)):Ht(rows.map(r=>r.norms[w]));
 if(w>=0){const v=cat.slabs[w]?cat.slabs[w].normPcs:null;return Ca(v)?v:null}
 return Ht(Array.from({length:slabCount},(_,k)=>cat.slabs[k]?cat.slabs[k].normPcs:null))}
/* Owner 2026-12-19 ("product ka ek he card rahe us k andr uski categories k diff cards"), Gold Plain, then PJWS ("Haan, PJWS mein bhi"): the grid
   shows one card per SP master product (sum of its gender categories); opening it shows that product's category
   cards (the site's own cards), and a category card opens the dialog as before. A product with one category opens
   its dialog at once. Other collections keep the plain category grid. */
function SxPid(c){return c.groupKey||c.productId||((/:p(\d+)-g/.exec(c.id)||[])[1])||c.name}
function SxShort(cat,pn){if(cat.genderName)return cat.genderName;if(cat.kindName)return cat.kindName;let n=String(cat.name).replace(/\s*·\s*auto$/,"");const p=String(pn||"").toUpperCase();
 if(p&&n.toUpperCase().startsWith(p+" "))n=n.slice(p.length+1);return n}
function SxGrid({group:g,items:L,render:r,open:q}){
 const[sel,setSel]=U.useState(null);
 if(!g||!["gold-plain","pjws"].includes(g.id))return s.jsx("div",{className:"product-grid",children:L.map(r)});
 const by=new Map();
 L.forEach(z=>{const k=SxPid(z.category);if(!by.has(k))by.set(k,{id:k,name:z.category.groupName||z.category.productName||z.category.name,items:[]});by.get(k).items.push(z)});
 const prods=[...by.values()].map(p=>{let n=0,a=0,both=0,act=0,anyA=!1;
  p.items.forEach(z=>{const N=z.result&&z.result.normPcs,A=z.result&&z.result.actualPcs;if(Ca(A)){act+=A;anyA=!0}if(Ca(N)&&Ca(A)){n+=N;a+=A;both++}});
  return{...p,norm:both?n:null,match:both?a:null,actual:anyA?act:null,noNorm:p.items.length-both,st:both?ws(n,a):"unavailable"}});
 prods.sort((x,y)=>(x.norm===null)-(y.norm===null)||((x.match??0)-(x.norm??0))-((y.match??0)-(y.norm??0))||String(x.name).localeCompare(String(y.name)));
 const cur=sel&&sel.g===g.id?prods.find(p=>p.id===sel.p):null;
 if(cur)return s.jsxs("div",{className:"sx-prod-open",children:[
  s.jsxs("div",{className:"sx-prod-bar",children:[
   s.jsxs("button",{type:"button",className:"button button-secondary sx-prod-back",onClick:()=>setSel(null),children:["← All products"]}),
   s.jsxs("h3",{className:"sx-prod-title",children:[cur.name,s.jsx("small",{children:cur.items.length+(cur.items.length===1?" category":" categories")})]})]}),
  s.jsx("div",{className:"product-grid",children:cur.items.map(r)})]});
 const Icon=jf[g.id]||fi;
 return s.jsx("div",{className:"product-grid sx-prod-grid",children:prods.map(p=>s.jsxs(S0,{as:"button",className:"product-card sx-prod-card "+p.st,
  "aria-label":"Open "+p.name+": "+p.items.length+" categories",
  onClick:e=>p.items.length===1?q(p.items[0].category,e):setSel({g:g.id,p:p.id}),children:[
  s.jsxs("div",{className:"product-card-top",children:[s.jsx("span",{className:"product-symbol",children:s.jsx(Icon,{size:20,strokeWidth:1.25})}),
   s.jsx("span",{className:"product-id sx-prod-count",children:p.items.length+(p.items.length===1?" category":" categories")})]}),
  s.jsx("h3",{className:"product-card-name",children:p.name}),
  s.jsx("div",{className:"product-meta sx-prod-kinds",children:p.items.map(z=>s.jsx("span",{className:"sx-prod-kind",children:SxShort(z.category,p.name)},z.category.id||z.category.name))}),
  s.jsxs("div",{className:"sx-card-diff sx-card-"+p.st,children:[s.jsx("strong",{children:SxDef(p.norm,p.match,Re)}),s.jsx("span",{children:p.norm===null?"norm not set":"pcs vs norm"})]}),
  s.jsxs("div",{className:"card-quantities sx-pq",children:[
   s.jsxs("div",{children:[s.jsx("span",{className:"quantity-label",children:"NORM PCS"}),s.jsx("strong",{className:"quantity-value",children:Re(p.norm)})]}),
   s.jsx("span",{className:"quantity-rule"}),
   s.jsxs("div",{children:[s.jsx("span",{className:"quantity-label",children:"ACTUAL PCS"}),s.jsx("strong",{className:"quantity-value actual-"+p.st,children:Re(p.norm===null?p.actual:p.match)})]})]}),
  p.noNorm>0&&p.norm!==null&&(p.actual??0)>(p.match??0)&&s.jsx("div",{className:"sx-prod-note",children:"+"+Re((p.actual??0)-(p.match??0))+" pcs in "+p.noNorm+(p.noNorm===1?" category":" categories")+" without a norm"}),
  s.jsx("div",{className:"card-divider"}),
  s.jsx("div",{className:"card-footer",children:s.jsxs("span",{className:"card-open",children:[p.items.length===1?"View detail":"Open categories",s.jsx(hf,{size:14})]})})]},p.id))})}
/* Projection and WIP (owner 2026-12-19: "norm, actual, projection, wip, diff" with diff = Norm − Actual + Projection − WIP;
   "uska source mai provide krru ga tum bs feild add krro"). The page reads window.LOCAL_PW:
   {collections:{[collectionId]:{categories:{[categoryId]:{cells:[[branch,"MANUFACTURER|DESIGN",slab,projPcs,wipPcs,projWt,wipWt],…]}}}}}
   (row key = the row's manufacturer and design text, slab = the slab as the table has it). With no data yet the
   two columns show "—" and count 0, so Difference = Norm − Actual. Plus = to make up, minus = extra. */
function SxRowKey(r){return String(r?.manufacturer??"")+"|"+String(r?.design??"")}
function SxPW(ctx,rows,slabs,isW){const C=window.LOCAL_PW?.collections?.[ctx?.cid]?.categories?.[ctx?.catId]?.cells;if(!C)return null;
 const rk=rows?new Set(rows.map(SxRowKey)):null,sk=slabs?new Set(slabs.map(String)):null,br=ctx.branch&&ctx.branch!=="all"?String(ctx.branch).split(","):null;let p=0,w=0;
 for(const[b,r,sl,pp,wp,pw,ww]of C){if(br&&!br.includes(b))continue;if(rk&&!rk.has(r))continue;if(sk&&!sk.has(String(sl)))continue;p+=Number(isW?pw:pp)||0;w+=Number(isW?ww:wp)||0}
 return isW?{p:Math.round(p*1000)/1000,w:Math.round(w*1000)/1000}:{p,w}}
function SxNd(c,o,pw){if(!Ca(c)||!Ca(o))return null;return Math.round((c-o+(pw?.p||0)-(pw?.w||0))*1000)/1000}
function SxNdCls(v){return!Ca(v)?"unset":v>0?"below":v<0?"above":"equal"}
function SxSign(v,D){return!Ca(v)?"—":v>0?"+"+D(v):v<0?"−"+D(-v):"0"}
function SxPwTd(v,D,band,key){return s.jsx("td",{className:"number sx-pw"+(band?" dialog-total-band":""),children:Ca(v)?D(v):"—"},key)}
/* Owner 2026-12-20 ("match gold category here Gold Plain 43" → "Cards ki ginti dikhao"): where the cards are product cards
   (Gold Plain, PJWS) the heading count and "Showing N of M" count products, not categories. */
function SxProdN(g,cats){if(!g||!["gold-plain","pjws"].includes(g.id))return cats.length;return new Set(cats.map(SxPid)).size}
/* Manufacturer / Design labels without the code (owner 2026-12-17: "in manufactoring/design remove - and every code
   after it"): "ANTIQUE-AE" → "ANTIQUE", "OTHERS-O · not in Excel" → "OTHERS · not in Excel". Display only; mapping stays code → ID. */
function SxName(t){return t==null?t:String(t).replace(/\s*-\s*[A-Z0-9]+(?=\s*(?:·|$))/g,"")}
/* Deficit cell of the dialog table: Actual − Norm with its sign; "—" without both numbers. */
function SxDef(c,o,D){if(!Ca(c)||!Ca(o))return"—";const v=Math.round((o-c)*1000)/1000;return v>0?"+"+D(v):v<0?"−"+D(-v):"0"}
function SxPart(m,Q,se){return String(se).includes(",")?String(se).split(",").flatMap(b=>m.get(Q+"|"+b)||[]):m.get(Q+"|"+se)||[]}
function SxN(){const b=window.MERCH_BRANCHES;return Array.isArray(b)&&b.length?b.length:8}
/* Showroom checklist (owner 2026-12-17, "all showroom ka drop down dedo top left pe with checklist"): top left of
   the Norms view; tick any showrooms. The value stays the site's branch string: "all", one code, or codes joined
   by "," in master order (the engine patches below read such a list as the sum of those showrooms). */
function SxShowroomPick({value:v,onChange:set}){
 const ids=E0.map(b=>b.id);
 const [open,setOpen]=U.useState(!1),[none,setNone]=U.useState(!1),box=U.useRef(null);
 const on=none?[]:v==="all"?ids:String(v).split(",").filter(id=>ids.includes(id));
 U.useEffect(()=>{if(!open)return;
  const out=e=>{if(box.current&&!box.current.contains(e.target)){setOpen(!1);setNone(!1)}},esc=e=>{if(e.key==="Escape"){setOpen(!1);setNone(!1)}};
  document.addEventListener("pointerdown",out);document.addEventListener("keydown",esc);
  return()=>{document.removeEventListener("pointerdown",out);document.removeEventListener("keydown",esc)}},[open]);
 const put=list=>{const l=ids.filter(id=>list.includes(id));if(!l.length){setNone(!0);return}setNone(!1);set(l.length===ids.length?"all":l.join(","))};
 const flip=id=>put(on.includes(id)?on.filter(x=>x!==id):on.concat(id));
 const all=on.length===ids.length,shown=none?(v==="all"?ids:String(v).split(",")):on;
 const label=shown.length===ids.length?"All showrooms ("+ids.length+")":shown.length===1?wa(shown[0]):shown.length<=3?shown.join(", "):shown.length+" of "+ids.length+" showrooms";
 return s.jsxs("div",{className:"sx-pick",ref:box,children:[
  s.jsx("span",{className:"control-label",children:"SHOWROOM"}),
  s.jsxs("button",{type:"button",className:"sx-pick-button","aria-haspopup":"true","aria-expanded":open,onClick:()=>{setOpen(!open);setNone(!1)},children:[
   s.jsx(Ir,{size:15,"aria-hidden":"true"}),s.jsx("span",{className:"sx-pick-label",children:label}),s.jsx(mn,{size:13,"aria-hidden":"true"})]}),
  open&&s.jsxs("div",{className:"sx-pick-panel",role:"group","aria-label":"Showrooms",children:[
   s.jsxs("label",{className:"sx-pick-all",children:[s.jsx("input",{type:"checkbox",checked:all,onChange:()=>put(all?[]:ids)}),s.jsx("span",{children:"All showrooms"}),s.jsx("small",{children:ids.length})]}),
   ...E0.map(b=>s.jsxs("label",{children:[s.jsx("input",{type:"checkbox",checked:on.includes(b.id),onChange:()=>flip(b.id)}),s.jsx("span",{children:wa(b.id)})]},b.id)),
   none&&s.jsx("p",{className:"sx-pick-hint",role:"status",children:"Tick at least one showroom."}),
   s.jsx("div",{className:"sx-pick-foot",children:s.jsx("button",{type:"button",onClick:()=>{setOpen(!1);setNone(!1)},children:"Done"})})]})]})}
/* Collection dropdown (owner 2026-12-17): Diamond / PJWS / Gold Plain, labelled PRODUCT CATEGORY, above the collection heading. */
function SxCollectionPick({value:v,onChange:set}){
 return s.jsxs("label",{className:"sx-pick sx-collection",children:[
  s.jsx("span",{className:"control-label",children:"PRODUCT CATEGORY"}),
  s.jsxs("span",{className:"sx-pick-button sx-select",children:[
   s.jsx("select",{"aria-label":"Product category",value:v,onChange:e=>set(e.target.value),children:eS.map(o=>s.jsx("option",{value:o.value,children:o.label},o.value))}),
   s.jsx(mn,{size:13,"aria-hidden":"true"})]})]})}
/* Stock turn of one category (window.LOCAL_TURN): sold pcs / net g and Turn for one showroom (or "all"),
   some rows (a Set of row indexes, or all) and some slab indexes (or all).
   Turn = Sale ÷ turn number, divided straight: pcs rounded up once (SxTurn), weight to 3 decimals. */
function SxTurn(sale,TV,isW){if(!Ca(sale))return null;if(!TV)return sale;const q=sale/TV;
 if(isW)return Math.round(q*1000)/1000;const v=Math.ceil(Math.round(q*1e6)/1e6);return v===0?0:v}
function SxSale(cid,catId,f){const TD=window.LOCAL_TURN||null;if(!TD)return null;
 const TC=TD.collections?.[cid]?.categories?.[catId]||null,TV=Ca(TC?.turn)&&TC.turn>0?TC.turn:null;let sp=0,sw=0;
 for(const[b,r,si,p,w]of TC?.cells||[]){if(f.branch&&f.branch!=="all"&&!String(f.branch).split(",").includes(b))continue;if(f.rows&&!f.rows.has(r))continue;if(f.slabs&&!f.slabs.includes(si))continue;
  sp+=p;sw+=w}
 sw=Math.round(sw*1000)/1000;
 return{TD,TV,sp,sw,tp:SxTurn(sp,TV,!1),tw:SxTurn(sw,TV,!0)}}
/* Category tile: Sale and Turn of the whole category for the showroom picked above the tiles. */
function SxTileTurn({collectionId:cid,category:o,branch:b,unit:u}){const z=SxSale(cid,o.id,{branch:b});if(!z)return null;
 const who=b&&b!=="all"?String(b).split(",").join(", "):SxN()+" showrooms";
 return s.jsxs("div",{className:"card-turn",title:"Sale "+z.TD.from+" → "+z.TD.to+" · "+who+" · "+(z.TV?"Turn = Sale ÷ "+z.TV+", pcs rounded up once":"turn number not set: Turn = Sale"),children:[
  s.jsxs("div",{children:[s.jsx("span",{className:"quantity-label",children:"Sale · 1 yr"}),s.jsx("strong",{className:"card-turn-value",children:Re(z.sp)}),s.jsx("small",{children:Wt(z.sw)+" "+u})]}),
  s.jsx("span",{className:"quantity-rule"}),
  s.jsxs("div",{children:[s.jsx("span",{className:"quantity-label",children:z.TV?"Turn ÷ "+z.TV:"Turn = Sale"}),s.jsx("strong",{className:"card-turn-value",children:Re(z.tp)}),s.jsx("small",{children:Wt(z.tw)+" "+u})]})]})}
/* MFG type / Design filter in the category dialog: one MFG type (or All), then one of its designs (or All). */
function SxRowFilter({rows,value:v,onChange:set}){
 const nm=r=>r.manufacturer||"Unspecified";
 const mfgs=[...new Set(rows.map(nm))];
 const designs=v.mfg?[...new Set(rows.filter(r=>nm(r)===v.mfg).map(r=>r.design).filter(Boolean))]:[];
 const sel=(label,aria,val,opts,on,key)=>s.jsxs("label",{className:"dialog-select sx-row-filter",children:[s.jsx("span",{children:label}),s.jsxs("span",{children:[
  s.jsxs("select",{"aria-label":aria,value:val,onChange:e=>on(e.target.value),children:[s.jsx("option",{value:"",children:"All"},""),...opts.map(z=>s.jsx("option",{value:z,children:SxName(z)},z))]}),
  s.jsx(mn,{size:15,"aria-hidden":"true"})]})]},key);
 return s.jsxs(s.Fragment,{children:[sel("MFG type","MFG type in table",v.mfg,mfgs,z=>set({...v,mfg:z,design:""}),"m"),
  v.mfg&&designs.length>1&&sel("Design","Design in table",v.design,designs,z=>set({...v,design:z}),"d")]})}
/* Per showroom: the category's result with the picked slabs (and the head office difference for KHO). */
function SxBuildAll(c,o,x,Q,ae,X){
 const build=(b,opts)=>{const r=A0(c.id,o.name,b,opts);if(!r)return null;
  const hasM=!!(r.matrix?.rows?.length&&r.matrix?.slabs?.length);
  const e=hasM?r.matrix:{slabs:r.slabs.map(z=>z.range),rows:[{manufacturer:o.name,design:"",norms:r.slabs.map(z=>z.normPcs),actuals:r.slabs.map(z=>z.actualPcs),actualWeights:r.slabs.map(z=>z.actualWeight??null),actualWeightTotal:r.actualWeight,normTotal:r.normPcs,actualTotal:r.actualPcs}]};
  const f=Rb(r,e,Db(r,e),Q),h=Hb(f.matrix,f.result,ae,x);
  return{slabs:f.matrix.slabs,idx:f.indices,rows:h.matrix.rows,cat:h.categoryResult,hasM};};
 const list=(Bt.branches||[]).map(b=>({id:b.id,res:build(b.id,x)})).filter(b=>b.res);
 let kho=null;
 if(X){const w=build("CHK",{...x,includeHeadOffice:!0}),wo=list.find(z=>z.id==="CHK")?.res;if(w&&wo)kho={w,wo};}
 return{list,kho}}
/* MFG type filter set: the table turns round. Header = the MFG type (· design), under it the weight
   slabs (no slab picked = all) and a Total, each with Norm · Actual · Diff · Sale · Turn.
   Rows = the showrooms (scroll down), then Total (8 showrooms) and KHO (stock only). */
function SxMfgMatrix({group:c,category:o,weightOptions:x,selectedIds:Q,metric:ae,unit:ct,headOfficeAvailable:X,normRevision:v,stockRevision:C,rowFilter:rf}){
const isW=ae==="weight";
const tref=U.useRef(null);
/* All three header rows stay frozen: each sits under the one above (heights measured). */
(U.useLayoutEffect||U.useEffect)(()=>{const t=tref.current;if(!t?.tHead)return;const hr=t.tHead.rows;
 const h1=hr[0]?.cells?.[1]?.getBoundingClientRect().height,h2=hr[1]?.cells?.[0]?.getBoundingClientRect().height;
 const c1=hr[0]?.cells?.[0]?.getBoundingClientRect().width;
 if(h1)t.style.setProperty("--sx-h1",h1+"px");if(h2)t.style.setProperty("--sx-h2",h2+"px");if(c1)t.style.setProperty("--sx-c1",c1+"px")});
/* The MFG name moves with the sideways scroll, so it stays just right of the frozen showroom column
   (CSS sticky does not work inside a sticky table cell). */
U.useEffect(()=>{const t=tref.current,w=t?.parentElement,nm=t?.querySelector(".sx-mfg-name");if(!w||!nm)return;
 const on=()=>{nm.style.transform="translateX("+w.scrollLeft+"px)"};on();w.addEventListener("scroll",on,{passive:!0});return()=>w.removeEventListener("scroll",on)});
const data=U.useMemo(()=>SxBuildAll(c,o,x,Q,ae,X),[c.id,o?.name,x,Q,ae,X,v,C]);
const first=data.list[0]?.res;
if(!first||!first.slabs.length)return s.jsx("p",{className:"dialog-empty",children:"No weight slabs selected."});
const n=first.slabs.length;
const rnd=z=>Ca(z)?(isW?Math.round(z*1000)/1000:z):null;
const sum=a=>{const k=a.filter(Ca);return k.length?rnd(k.reduce((p,q)=>p+q,0)):null};
const fmt=z=>isW?Wt(z):Re(z);
const fmtD=z=>Ca(z)?(z>0?"+"+fmt(z):z<0?"−"+fmt(-z):"0"):"—";
const nm=r=>r.manufacturer||"Unspecified";
const ids=first.rows.map((r,i)=>({i,r})).filter(({r})=>nm(r)===rf.mfg&&(!rf.design||r.design===rf.design)).map(z=>z.i);
const idSet=new Set(ids),pwRows=ids.map(i=>first.rows[i]);
const pwOf=(bid,sl)=>SxPW({cid:c.id,catId:o.id,branch:bid},pwRows,sl,isW);
const TD=window.LOCAL_TURN||null,TCt=TD?.collections?.[c.id]?.categories?.[o.id]||null,TV=Ca(TCt?.turn)&&TCt.turn>0?TCt.turn:null,TCov=TD?.collections?.[c.id]?.coverage;
const turnOf=z=>TD?SxTurn(z,TV,isW):null;
const saleOf=(bid,slabs)=>{const z=SxSale(c.id,o.id,{branch:bid,rows:idSet,slabs});if(!z)return null;return isW?rnd(z.sw):z.sp};
/* Norm and actual of the picked MFG type (and design) in slab k of one showroom's result. */
const slabNA=(res,k)=>({norm:sum(ids.map(i=>res.rows[i]?.norms?.[k]??null)),actual:sum(ids.map(i=>{const a=res.rows[i]?.actuals?.[k];return Ca(a)?a:0}))});
const mk=(norm,actual,sale,pw)=>({norm,actual,p:pw?pw.p:null,w:pw?pw.w:null,diff:Ca(norm)?rnd(norm-(actual??0)+(pw?.p||0)-(pw?.w||0)):null,sale,turn:turnOf(sale)});
/* A showroom row: one cell per slab, then its Total (Diff over the slabs that have a norm; Turn = total Sale ÷ number). */
const rowOf=(res,bid)=>{const cs=first.slabs.map((_,k)=>{const z=slabNA(res,k);return mk(z.norm,z.actual,TD?saleOf(bid,[first.idx[k]]):null,pwOf(bid,[first.slabs[k]]))});
 return{cs,tot:{norm:sum(cs.map(z=>z.norm)),actual:sum(cs.map(z=>z.actual)),p:sum(cs.map(z=>z.p)),w:sum(cs.map(z=>z.w)),diff:sum(cs.map(z=>z.diff)),sale:TD?saleOf(bid,first.idx):null,turn:TD?turnOf(saleOf(bid,first.idx)):null}}};
const branches=data.list.map(b=>({id:b.id,...rowOf(b.res,b.id)}));
const addUp=list=>{const one=a=>({norm:sum(a.map(z=>z.norm)),actual:sum(a.map(z=>z.actual)),p:sum(a.map(z=>z.p)),w:sum(a.map(z=>z.w)),diff:sum(a.map(z=>z.diff)),sale:sum(a.map(z=>z.sale))});
 const fin=z=>({...z,turn:TD?turnOf(z.sale):null});
 return{cs:first.slabs.map((_,k)=>fin(one(list.map(b=>b.cs[k])))),tot:fin(one(list.map(b=>b.tot)))}};
const totalRow=addUp(branches);
const kho=data.kho?(()=>{const w=data.kho.w,wo=data.kho.wo;const cs=first.slabs.map((_,k)=>rnd((slabNA(w,k).actual??0)-(slabNA(wo,k).actual??0)));return{cs,tot:sum(cs)}})():null;
const per=TD?7:5,turnHead=TV?"Turn ÷ "+TV:"Turn",fmtS=z=>Ca(z)?fmt(z):"—";
const head=SxName(rf.mfg)+(rf.design?" · "+SxName(rf.design):"");
const diffTd=(z,key,band)=>{const cls="cell-"+SxNdCls(z);
 return s.jsx("td",{className:"number split-short cell-deficit "+cls+(band?" dialog-total-band":""),children:fmtD(z)},key)};
const five=(z,key,band)=>{const bd=band?" dialog-total-band":"";return[
 s.jsx("td",{className:"number cell-norm"+(Ca(z.norm)?"":" cell-unset")+bd+" split-first",children:fmt(z.norm)},key+"n"),
 s.jsx("td",{className:"number"+bd,children:fmt(z.actual)},key+"a"),
 SxPwTd(z.p,fmt,band,key+"p"),SxPwTd(z.w,fmt,band,key+"w"),
 diffTd(z.diff,key+"s",band),
 ...TD?[s.jsx("td",{className:"number split-sale"+bd,children:fmtS(z.sale)},key+"y"),
  s.jsx("td",{className:"number split-turn"+bd,children:fmtS(z.turn)},key+"u")]:[]]};
const line=(row,key,th,cls)=>s.jsxs("tr",{className:cls||void 0,children:[th,...row.cs.flatMap((z,k)=>five(z,key+"s"+k,!1)),...five(row.tot,key+"t",!0)]},key);
const khoLine=kho&&s.jsxs("tr",{className:"showroom-matrix-cat",children:[s.jsxs("th",{scope:"row",children:["KHO",s.jsx("small",{className:"showroom-matrix-note",children:"head office · stock only, not in Total"})]}),
 ...kho.cs.flatMap((z,k)=>[s.jsx("td",{className:"number split-first",colSpan:2,children:fmt(z)},"k"+k+"a"),s.jsx("td",{className:"cell-unset",colSpan:per-2},"k"+k+"r")]),
 s.jsx("td",{className:"number split-first dialog-total-band",colSpan:2,children:fmt(kho.tot)},"kta"),s.jsx("td",{className:"cell-unset dialog-total-band",colSpan:per-2},"ktr")]},"kho");
const subHeads=bd=>[
 s.jsx("th",{scope:"col",className:"norm-column-header split-first"+bd,children:isW?"Norm · est.":"Norm"},"n"),
 s.jsx("th",{scope:"col",className:"actual-column-header"+bd,children:"Actual"},"a"),
 s.jsx("th",{scope:"col",className:"sx-pw-header"+bd,children:"Projection"},"p"),s.jsx("th",{scope:"col",className:"sx-pw-header"+bd,children:"WIP"},"w"),s.jsx("th",{scope:"col",className:"split-short-header"+bd,title:"Norm − Actual + Projection − WIP: plus = to make up, minus = extra",children:"Difference"},"s"),
 ...TD?[s.jsx("th",{scope:"col",className:"split-sale-header"+bd,children:"Sale"},"y"),s.jsx("th",{scope:"col",className:"split-turn-header"+bd,children:turnHead},"u")]:[]];
return s.jsxs("table",{ref:tref,className:"norms-matrix stock-comparison-matrix showroom-matrix sx-mfg-matrix",children:[
 s.jsx("caption",{className:"sr-only",children:head+": norm, actual and difference "+(isW?"weight in "+ct:"pieces")+" per weight slab, one row per showroom."}),
 s.jsxs("thead",{children:[
  s.jsxs("tr",{children:[s.jsxs("th",{scope:"col",rowSpan:3,children:["Showroom",s.jsx("span",{className:"showroom-matrix-slabs",children:Q===null?"all weight slabs":n+" weight slab"+(n>1?"s":"")}),
    TD&&s.jsx("span",{className:"showroom-matrix-turn",children:"Sale "+TD.from+" → "+TD.to+" · "+(TV?"Turn = Sale ÷ "+TV+(isW?"":", pcs rounded up once"):"turn number not set: Turn = Sale")}),
    TD&&TCov&&s.jsx("span",{className:"showroom-matrix-turn",children:"Sale found by code: "+Re(TCov.usedPcs)+" of "+Re(TCov.soldPcs)+" pcs this year (codes in stock since Nov 2026)"})]}),
   s.jsx("th",{scope:"colgroup",colSpan:per*(n+1),className:"split-first sx-mfg-head",style:{textAlign:"left"},children:s.jsx("span",{className:"sx-mfg-name",children:head})},"mfg")]}),
  s.jsx("tr",{children:[...first.slabs.map((sl,k)=>s.jsx("th",{scope:"colgroup",colSpan:per,className:"split-first",children:hi(sl)},"sl"+k)),
   s.jsx("th",{scope:"colgroup",colSpan:per,className:"dialog-total-band",children:n>1?"Total · "+n+" slabs":"Total"},"slt")]}),
  s.jsx("tr",{children:[...first.slabs.map((_,k)=>subHeads("").map(e=>U.cloneElement(e,{key:e.key+k}))),...subHeads(" dialog-total-band").map(e=>U.cloneElement(e,{key:e.key+"t"}))].flat()})]}),
 s.jsxs("tbody",{children:[...branches.map(b=>line(b,"b"+b.id,s.jsx("th",{scope:"row",children:b.id}))),
  !ids.length&&s.jsx("tr",{children:s.jsx("td",{colSpan:per*(n+1)+1,className:"dialog-empty",children:"No stock rows for this MFG type."})})]}),
 s.jsxs("tfoot",{children:[line(totalRow,"tot",s.jsx("th",{scope:"row",children:"Total · "+branches.length+" showrooms"}),"matrix-total"),khoLine]})]});
}
function SxBranchMatrix({group:c,category:o,weightOptions:x,selectedIds:Q,metric:ae,unit:ct,search:T,headOfficeAvailable:X,normRevision:v,stockRevision:C}){
const isW=ae==="weight";
const tref=U.useRef(null);
/* Both header rows stay frozen: the second row sits under the first (its height measured). */
(U.useLayoutEffect||U.useEffect)(()=>{const t=tref.current;if(!t)return;const h=t.tHead?.rows?.[0]?.querySelector("th[colspan]")?.getBoundingClientRect().height;if(h)t.style.setProperty("--sx-h1",h+"px")});
const data=U.useMemo(()=>SxBuildAll(c,o,x,Q,ae,X),[c.id,o?.name,x,Q,ae,X,v,C]);
const first=data.list[0]?.res;
if(!first||!first.slabs.length)return s.jsx("p",{className:"dialog-empty",children:"No weight slabs selected."});
const n=first.slabs.length,isDesign=first.hasM;
const rnd=z=>Ca(z)?(isW?Math.round(z*1000)/1000:z):null;
const sum=a=>{const k=a.filter(Ca);return k.length?rnd(k.reduce((p,q)=>p+q,0)):null};
const fmt=z=>isW?Wt(z):Re(z);
const fmtD=z=>Ca(z)?(z>0?"+"+fmt(z):z<0?"−"+fmt(-z):"0"):"—";
/* One cell = the slabs of one showroom: norm and actual added, Diff = Actual − Norm over the slabs that have a norm. */
const cell=(norms,actuals,st,pw)=>{const df=norms.map((nv,i)=>Ca(nv)?rnd(nv-(Ca(actuals[i])?actuals[i]:0)):null),dd=sum(df);
 return{norm:sum(norms),actual:sum(actuals.map(z=>Ca(z)?z:0)),p:pw?pw.p:null,w:pw?pw.w:null,diff:Ca(dd)?rnd(dd+(pw?.p||0)-(pw?.w||0)):null,sale:st.sale,turn:st.turn}};
const TD=window.LOCAL_TURN||null,TCt=TD?.collections?.[c.id]?.categories?.[o.id]||null,TV=Ca(TCt?.turn)&&TCt.turn>0?TCt.turn:null,TCov=TD?.collections?.[c.id]?.coverage;
const saleOf=(bid,set)=>{const z=SxSale(c.id,o.id,{branch:bid,rows:set,slabs:first.idx});
 if(!z)return{sale:null,turn:null};return isW?{sale:rnd(z.sw),turn:rnd(z.tw)}:{sale:z.sp,turn:z.tp}};
/* A total's Turn is its own Sale ÷ number (divided straight), never the sum of the cells' turns. */
const turnOf=z=>SxTurn(z,TV,isW);
const rowCells=(res,i,bid)=>{const r=res.rows[i];return cell(Array.from({length:n},(_,k)=>r?.norms?.[k]??null),Array.from({length:n},(_,k)=>r?.actuals?.[k]??null),bid?saleOf(bid,new Set([i])):{sale:null,turn:null},bid?SxPW({cid:c.id,catId:o.id,branch:bid},[r],first.slabs,isW):null)};
const catCells=(res,bid)=>{const sl=res.cat?.slabs||[];return cell(Array.from({length:n},(_,k)=>sl[k]?.normPcs??null),Array.from({length:n},(_,k)=>sl[k]?.actualPcs??null),bid?saleOf(bid,null):{sale:null,turn:null},bid?SxPW({cid:c.id,catId:o.id,branch:bid},null,first.slabs,isW):null)};
const khoActual=pick=>data.kho?rnd((pick(data.kho.w).actual??0)-(pick(data.kho.wo).actual??0)):null;
const q=String(T||"").trim().toLocaleLowerCase();
const nm=r=>r.manufacturer||"Unspecified";
const rows=first.rows.map((r,i)=>({i,r})).filter(({r})=>!q||[r.manufacturer,r.design,o?.name].some(z=>String(z??"").toLocaleLowerCase().includes(q)));
const branches=data.list;
const total=cs=>({norm:sum(cs.map(z=>z.norm)),actual:sum(cs.map(z=>z.actual)),p:sum(cs.map(z=>z.p)),w:sum(cs.map(z=>z.w)),diff:sum(cs.map(z=>z.diff)),sale:sum(cs.map(z=>z.sale)),turn:TD?turnOf(sum(cs.map(z=>z.sale))):null});
const bodyRows=rows.map(({i,r})=>{const cs=branches.map(b=>rowCells(b.res,i,b.id));return{key:"r"+i,r,cs,tot:total(cs),kho:khoActual(res=>rowCells(res,i))}});
const sumRow=(()=>{const cs=branches.map((_,bi)=>total(bodyRows.map(z=>z.cs[bi])));return{cs,tot:total(cs),kho:sum(bodyRows.map(z=>z.kho))}})();
const catRow=(()=>{const cs=branches.map(b=>catCells(b.res,b.id));return{cs,tot:total(cs),kho:khoActual(res=>catCells(res))}})();
const per=TD?7:5,turnHead=TV?"Turn ÷ "+TV:"Turn",fmtS=z=>Ca(z)?fmt(z):"—";
const showCat=isDesign&&!q&&(catRow.tot.actual!==sumRow.tot.actual||catRow.tot.sale!==sumRow.tot.sale);
const scope=Q===null?"all weight slabs":first.slabs.map(hi).join(" + ");
const diffTd=(z,key,band)=>{const cls="cell-"+SxNdCls(z);
 return s.jsx("td",{className:"number split-short cell-deficit "+cls+(band?" dialog-total-band":""),children:fmtD(z)},key)};
const trio=(z,key,band)=>{const bd=band?" dialog-total-band":"";return[
 s.jsx("td",{className:"number cell-norm"+(Ca(z.norm)?"":" cell-unset")+bd+" split-first",children:fmt(z.norm)},key+"n"),
 s.jsx("td",{className:"number"+bd,children:fmt(z.actual)},key+"a"),
 SxPwTd(z.p,fmt,band,key+"p"),SxPwTd(z.w,fmt,band,key+"w"),
 diffTd(z.diff,key+"s",band),
 ...TD?[s.jsx("td",{className:"number split-sale"+bd,children:fmtS(z.sale)},key+"y"),
  s.jsx("td",{className:"number split-turn"+bd,children:fmtS(z.turn)},key+"u")]:[]]};
const line=(row,key,head,cls)=>s.jsxs("tr",{className:cls||void 0,children:[head,...row.cs.flatMap((z,bi)=>trio(z,key+"b"+bi,!1)),
 ...data.kho?[s.jsx("td",{className:"number split-kho split-first",children:fmt(row.kho)},key+"k")]:[],...trio(row.tot,key+"t",!0)]},key);
const label=r=>s.jsxs("th",{scope:"row",children:[s.jsx("span",{className:"manufacturer-name",children:SxName(r.manufacturer)||"Unspecified"}),r.design&&s.jsx("span",{className:"design-name",children:SxName(r.design)})]});
const cols=branches.length*per+(data.kho?1:0)+per+1;
return s.jsxs("table",{ref:tref,className:"norms-matrix stock-comparison-matrix showroom-matrix",children:[
 s.jsx("caption",{className:"sr-only",children:"Norm, actual and difference "+(isW?"weight in "+ct:"pieces")+" per showroom: "+scope+"."}),
 s.jsxs("thead",{children:[s.jsxs("tr",{children:[s.jsxs("th",{scope:"col",rowSpan:2,children:[isDesign?"MFG type / Design":"Product",s.jsx("span",{className:"showroom-matrix-slabs",children:scope}),
   TD&&s.jsx("span",{className:"showroom-matrix-turn",children:"Sale "+TD.from+" → "+TD.to+" · "+(TV?"Turn = Sale ÷ "+TV+(isW?"":", pcs rounded up once"):"turn number not set: Turn = Sale")}),
   TD&&TCov&&s.jsx("span",{className:"showroom-matrix-turn",children:"Sale found by code: "+Re(TCov.usedPcs)+" of "+Re(TCov.soldPcs)+" pcs this year (codes in stock since Nov 2026)"})]}),
   ...branches.map(b=>s.jsx("th",{scope:"colgroup",colSpan:per,className:"split-first",children:b.id},"h"+b.id)),
   ...data.kho?[s.jsx("th",{scope:"col",rowSpan:2,className:"split-kho split-first",children:["KHO",s.jsx("small",{children:"stock only"})]},"hk")]:[],
   s.jsx("th",{scope:"colgroup",colSpan:per,className:"dialog-total-band",children:"Total · "+branches.length+" showrooms"},"ht")]}),
  s.jsx("tr",{children:[...branches.map(b=>b.id),"t"].flatMap(id=>{const bd=id==="t"?" dialog-total-band":"";return[
   s.jsx("th",{scope:"col",className:"norm-column-header split-first"+bd,children:isW?"Norm · est.":"Norm"},"n"+id),
   s.jsx("th",{scope:"col",className:"actual-column-header"+bd,children:"Actual"},"a"+id),
   s.jsx("th",{scope:"col",className:"sx-pw-header"+bd,children:"Projection"},"p"+id),s.jsx("th",{scope:"col",className:"sx-pw-header"+bd,children:"WIP"},"w"+id),s.jsx("th",{scope:"col",className:"split-short-header"+bd,title:"Norm − Actual + Projection − WIP: plus = to make up, minus = extra",children:"Difference"},"s"+id),
   ...TD?[s.jsx("th",{scope:"col",className:"split-sale-header"+bd,children:"Sale"},"y"+id),
    s.jsx("th",{scope:"col",className:"split-turn-header"+bd,children:turnHead},"u"+id)]:[]]})})]}),
 s.jsxs("tbody",{children:[...bodyRows.map(z=>line(z,z.key,label(z.r))),
  !bodyRows.length&&s.jsx("tr",{children:s.jsx("td",{colSpan:cols,className:"dialog-empty",children:"No matching manufacturer or design."})})]}),
 !!bodyRows.length&&s.jsxs("tfoot",{children:[line(sumRow,"sum",s.jsx("th",{scope:"row",children:isDesign?(isW?"Total weight · "+ct:"Total pieces"):"Total"}),"matrix-total"),
  showCat&&line(catRow,"cat",s.jsxs("th",{scope:"row",children:["Category stock",s.jsx("small",{className:"showroom-matrix-note",children:"all tags, incl. mapping pending"})]}),"matrix-total showroom-matrix-cat")]})]});
}`;

const PATCHES = [
    /* Owner 2026-12-23 (live page: "Stock reports are restricted to the configured Sunaar website or localhost"): the site lets
       stock load only on merch.sunaarthejeweller.tech and localhost. The ERP serves the page on erp.anvatrix.cloud and
       erpmobile.anvatrix.cloud, so those hosts are allowed too (the data still needs the ERP sign-in). */
    ['F1=c=>c?.location?.hostname==="merch.sunaarthejeweller.tech"', 'F1=c=>["merch.sunaarthejeweller.tech","erp.anvatrix.cloud","erpmobile.anvatrix.cloud"].includes(c?.location?.hostname)'],
    ['Tb=()=>globalThis.window?.location?.hostname==="merch.sunaarthejeweller.tech"', 'Tb=()=>["merch.sunaarthejeweller.tech","erp.anvatrix.cloud","erpmobile.anvatrix.cloud"].includes(globalThis.window?.location?.hostname)'],
    /* Heading count and Showing N of M: products where the cards are product cards (SxProdN). */
    ['s.jsx("span",{className:"category-count",children:se.categories.length})', 's.jsx("span",{className:"category-count",children:SxProdN(se,se.categories)})'],
    ['["Showing ",s.jsx("strong",{children:I.length})," of ",se.categories.length]', '["Showing ",s.jsx("strong",{children:SxProdN(se,I.map(z=>z.category))})," of ",SxProdN(se,se.categories)]'],
    /* The showroom list comes from the ERP branch master (window.MERCH_BRANCHES, comparison patch below). */
    ['". The same norm applies to CHK, MMK, DLK, PRA, DRG, JMI, N18 and GBA. All showrooms shows this norm × 8. Use 0 for zero pieces; leave blank for “Not set”."',
        '". The same norm applies to "+((window.MERCH_BRANCHES||[]).map(b=>b.id).join(", ")||"CHK, MMK, DLK, PRA, DRG, JMI, N18 and GBA")+". All showrooms shows this norm × "+((window.MERCH_BRANCHES||[]).length||8)+". Use 0 for zero pieces; leave blank for “Not set”."'],
    /* Put the component in module scope, right after the category dialog (kb). */
    ['}const g0={diamond', `}${COMPONENT}const g0={diamond`],
    /* With some slabs picked (tt), the dialog's table becomes the showroom-column table. */
    ['s.jsx(Yb,{matrix:dt,rows:yt,isDesignMatrix:xi,pendingMapping:Fe(V)&&V.pendingPcs>0,categoryResult:ua.categoryResult,filtered:!!T,slabFiltered:tt,metric:ae,unit:ct})',
        'sxf.mfg&&o?s.jsx(SxMfgMatrix,{group:c,category:o,weightOptions:x,selectedIds:Q,metric:ae,unit:ct,headOfficeAvailable:X,normRevision:v,stockRevision:C,rowFilter:sxf}):tt&&o?s.jsx(SxBranchMatrix,{group:c,category:o,weightOptions:x,selectedIds:Q,metric:ae,unit:ct,search:T,headOfficeAvailable:X,normRevision:v,stockRevision:C}):s.jsx(Yb,{sxCtx:{cid:c.id,catId:o?.id,branch:d},...SxTrim(dt,yt,ua.categoryResult),isDesignMatrix:xi,pendingMapping:Fe(V)&&V.pendingPcs>0,filtered:!!T,slabFiltered:tt,metric:ae,unit:ct})'],
    /* The dialog keeps the MFG type / Design filter (per category: another category starts at All). */
    ['tt=ze.active,', 'tt=ze.active,[sxF0,sxSetF]=U.useState(null),sxk=c.id+"|"+(o?.name??""),sxf=sxF0&&sxF0.k===sxk?sxF0:{k:sxk,mfg:"",design:""},'],
    /* The filter sits after the weight slab picker (only for categories with manufacturer / design rows). */
    ['!P&&s.jsx(m0,{options:be,selectedIds:Q,onChange:se,categoryName:o?.name,unit:ct})',
        '!P&&s.jsx(m0,{options:be,selectedIds:Q,onChange:se,categoryName:o?.name,unit:ct}),!P&&Ee.rows.length>1&&s.jsx(SxRowFilter,{rows:Ee.rows,value:sxf,onChange:sxSetF})'],
    /* Category tiles: Sale and Turn of the whole category, for the showroom picked above the tiles. */
    ['tS=U.memo(function({category:o,result:d,stockContext:f,group:m,unit:g,ordinal:x,onOpen:H})',
        'tS=U.memo(function({category:o,result:d,stockContext:f,group:m,unit:g,ordinal:x,onOpen:H,sxBranch:sxb})'],
    ['d.weightEstimate.usesOpenMinimum&&s.jsx("div",{className:"weight-estimate-note",children:"Open slab · minimum weight used"}),s.jsx("div",{className:"card-divider"})',
        'd.weightEstimate.usesOpenMinimum&&s.jsx("div",{className:"weight-estimate-note",children:"Open slab · minimum weight used"}),s.jsx(SxTileTurn,{collectionId:m.id,category:o,branch:sxb,unit:g}),s.jsx("div",{className:"card-divider"})'],
    ['s.jsx(tS,{category:j,result:Z,stockContext:Ne,group:se,unit:pe,ordinal:O,onOpen:q}',
        's.jsx(tS,{category:j,result:Z,stockContext:Ne,group:se,unit:pe,ordinal:O,onOpen:q,sxBranch:D}'],
    /* Showroom checklist (SxShowroomPick) at the top left of the Norms view, in place of the one-showroom select. */
    /* Owner 2026-12-17: the Norm history button sits beside it; the wide "Norm pieces can be edited…" bar is gone. */
    ['s.jsxs("main",{className:"main",children:[', 's.jsxs("main",{className:"main",children:[s.jsxs("div",{className:"sx-top",children:[s.jsx(SxShowroomPick,{value:D,onChange:X}),s.jsxs("button",{type:"button",className:"button button-secondary sx-history",onClick:K,children:[s.jsx(nu,{size:13}),"Norm history",k>0?` · ${k} versions`:""]})]}),'],
    ['s.jsxs("div",{className:"norm-edit-context",children:[s.jsx("span",{children:"Norm pieces can be edited inside a category · shared across all 8 showrooms"}),s.jsxs("button",{type:"button",className:"button button-secondary",onClick:K,children:[s.jsx(nu,{size:13}),"Norm history",k>0?` · ${k} versions`:""]})]}),', ''],
    ['s.jsxs("label",{className:"showroom-control",children:[s.jsx("span",{className:"control-label",children:"SHOWROOM"}),s.jsxs("span",{className:"showroom-select",children:[s.jsx(Ir,{size:15}),s.jsxs("select",{value:D,onChange:j=>X(j.target.value),"aria-label":"Showroom",children:[s.jsx("option",{value:"all",children:"All showrooms (8)"}),E0.map(j=>s.jsx("option",{value:j.id,children:wa(j.id)},j.id))]}),s.jsx(mn,{size:13})]})]}),', ''],
    /* Owner 2026-12-17: no Include Head Office toggle and no Weight basis select in the Norms view's control bar.
       Both keep the site's default (Head Office stock added once when there is any; Average (min + max) / 2).
       The category dialog keeps its own. */
    ['s.jsx(H0,{available:ge,value:je,onChange:Se}),s.jsx(z0,{options:Ue,onChange:Pe,unit:pe})', ''],
    /* Owner 2026-12-17: the "Estimated Norm weight · … / Partial totals … / Actual stock weight stays fixed." line moves
       from under the control bar to the end of the Norms page, just above the footer ("isko last mai krdo"). */
    ['s.jsxs("div",{className:"weight-context","aria-live":"polite",children:[s.jsxs("span",{children:["Estimated Norm weight · ",s.jsx("strong",{children:ue})]}),P.usesOpenMinimum&&s.jsx("span",{children:"Open slabs use their minimum weight."}),P.isPartial&&!P.invalidCustom&&s.jsx("span",{children:"Partial totals include configured norms only."}),s.jsx("span",{children:"Actual stock weight stays fixed."})]}),', ''],
    ['s.jsxs("footer",{className:"page-footer",children:[', 's.jsxs("div",{className:"weight-context","aria-live":"polite",children:[s.jsxs("span",{children:["Estimated Norm weight · ",s.jsx("strong",{children:ue})]}),P.usesOpenMinimum&&s.jsx("span",{children:"Open slabs use their minimum weight."}),P.isPartial&&!P.invalidCustom&&s.jsx("span",{children:"Partial totals include configured norms only."}),s.jsx("span",{children:"Actual stock weight stays fixed."})]}),s.jsxs("footer",{className:"page-footer",children:['],
    /* Owner 2026-12-17: no "Product categories" tile (27 categories · 9 with configured norms) above the Norms page. */
    [',s.jsx(eu,{title:"Product categories",value:g.categories.length,unit:"categories",caption:`${o.configured} with configured norms`,icon:s.jsx(gf,{size:19}),footnote:g.name+" collection"})', ''],
    /* Owner 2026-12-17: the category dialog loses the same things as the page: Include Head Office and Weight
       basis (both keep their defaults), the "All N showrooms + KHO head office · Norm = …" line (kept while
       editing norms or on the source workbook, where it says what is shown), and the "Estimate basis" line.
       The dialog's "Uploaded stock" box is hidden in local-fixes.css. */
    ['s.jsx(H0,{available:X,value:D,onChange:R,inDialog:!0}),s.jsx(z0,{options:x,onChange:H,unit:ct,idPrefix:"dialog",compact:!0}),', ''],
    ['!Z&&s.jsxs("div",{className:"dialog-context",children:[', '!Z&&(j||Oe)&&s.jsxs("div",{className:"dialog-context",children:['],
    ['Ne&&!Oe&&s.jsxs("div",{className:"weight-estimate-note",children:[s.jsxs("span",{children:["Estimate basis: "', '!1&&s.jsxs("div",{className:"weight-estimate-note",children:[s.jsxs("span",{children:["Estimate basis: "'],
    /* A list of showrooms ("CHK,MMK"): its label, the dialog's select shows it, and each engine layer sums those
       showrooms (comparison getAggregate already takes a list; the stock layer and the norm layer pass it on). */
    ['wa=c=>c==="all"?"All showrooms":', 'wa=c=>c==="all"?"All showrooms":String(c).includes(",")?String(c).split(",").join(", "):'],
    ['wa(D)+" showroom"', 'wa(D)+(String(D).includes(",")?" showrooms":" showroom")'],
    ['"aria-label":"Showroom in table",value:d,onChange:ee=>f(ee.target.value),children:[', '"aria-label":"Showroom in table",value:d,onChange:ee=>f(ee.target.value),children:[String(d).includes(",")&&s.jsx("option",{value:d,children:wa(d)},"sx-list"),'],
    ['if(X!=="all"&&!m.branches.some(le=>le.id===X))return null', 'if(X!=="all"&&!String(X).split(",").every(sx=>m.branches.some(le=>le.id===sx)))return null'],
    ['const W=$==="all"?c.getAggregate(O,T.name):c.getCategory(O,T.name,$);', 'const W=$==="all"?c.getAggregate(O,T.name):String($).includes(",")?c.getAggregate(O,T.name,$.split(",")):c.getCategory(O,T.name,$);'],
    ['const we=J==="all"?f.length:1', 'const we=J==="all"?f.length:String(J).includes(",")?J.split(",").length:1'],
    ['if($==="all"){const qe=f.map(Ce=>{', 'if($==="all"||String($).includes(",")){const sxF=$==="all"?f:f.filter(Ce=>$.split(",").includes(Ce.id)),qe=sxF.map(Ce=>{'],
    ['isPartial:qe.length!==f.length||', 'isPartial:qe.length!==sxF.length||'],
    ['ze=ze||qe.length!==f.length||', 'ze=ze||qe.length!==sxF.length||'],
    ['function ge(Q,se){if(!C.has(Q))return x.getAggregate(Q,se);', 'function ge(Q,se,sxIds){if(!C.has(Q))return x.getAggregate(Q,se,sxIds);'],
    ['const De=`${Q}|${Oa(ae.name)}|all`;', 'const De=`${Q}|${Oa(ae.name)}|${sxIds?sxIds.join(","):"all"}`;'],
    ['const ve=x.getAggregate(Q,ae.name),k=D.map(', 'const ve=x.getAggregate(Q,ae.name,sxIds),k=(sxIds||D).map('],
    ['branch:x.branches[Pe],branchId:D[Pe],isDemo:!1', 'branch:sxIds?x.branches.find(sb=>sb.id===sxIds[Pe]):x.branches[Pe],branchId:(sxIds||D)[Pe],isDemo:!1'],
    ['(me.get(`${Q}|${se}`)||[])', 'SxPart(me,Q,se)'],
    ['(te.get(`${Q}|${se}`)||[])', 'SxPart(te,Q,se)'],
    ['branchId:se,scopeLabel:F', 'branchId:se,scopeLabel:F.replace(/,/g,", ")'],
    /* Owner 2026-12-17 ("isko dropdown mai rkho"): the Collection switch is a dropdown (SxCollectionPick) at the top
       left, before the showroom checklist; the control bar, left with nothing else in it, is gone. Runs after the
       patches that took the showroom select, Head Office and Weight basis out of that bar. */
    ['s.jsxs("div",{className:"control-bar",children:[s.jsxs("div",{className:"collection-control",children:[s.jsx("span",{className:"control-label",children:"COLLECTION"}),s.jsx(Y1,{label:"Collection",value:x,onValueChange:y,options:eS})]}),]}),', ''],
    /* Owner 2026-12-17 ("collection pjws k upar ho ar us ka naam product category ho"): the dropdown sits right above
       the collection heading (PJWS · 27), in place of its "THE COLLECTION" eyebrow, labelled PRODUCT CATEGORY. */
    ['s.jsx("span",{className:"eyebrow",children:"THE COLLECTION"})', 's.jsx(SxCollectionPick,{value:x,onChange:y})'],
    /* Full screen table: the same filter next to its own weight slab picker. */
    ['P?s.jsxs(s.Fragment,{children:[s.jsx(m0,{options:be,selectedIds:Q,onChange:se,categoryName:o?.name,unit:ct}),',
        'P?s.jsxs(s.Fragment,{children:[s.jsx(m0,{options:be,selectedIds:Q,onChange:se,categoryName:o?.name,unit:ct}),Ee.rows.length>1&&s.jsx(SxRowFilter,{rows:Ee.rows,value:sxf,onChange:sxSetF}),'],
    /* Category dialog table (owner 2026-12-17: "actual mapped ki jgh actual krro ar ek ar coloum add krdo deficit ki
       ar is k neche only deficit and plus"): header "Actual", and a third column per slab and in the total band,
       Difference = Actual − Norm (owner, same day: "deficet ki jagah difference krdo"), shown with its sign ("−3" short, "+2" extra, "0"); "—" while the norm is not set.
       Coloured like the page (below / above / equal). Every row of the table goes through the cell ci, so the
       design rows, the subtotal and the Category stock row all get it. */
    ['children:[D(o),f&&s.jsx("sup",{className:"stock-partial-marker","aria-hidden":"true",children:"†"})]})]})}const Yb',
        'children:[D(o),f&&s.jsx("sup",{className:"stock-partial-marker","aria-hidden":"true",children:"†"})]}),SxPwTd(sxp?sxp.p:null,D,d,"p"),SxPwTd(sxp?sxp.w:null,D,d,"w"),(()=>{const v=SxNd(c,o,sxp);return s.jsx("td",{className:"number cell-deficit cell-"+SxNdCls(v)+(d?" dialog-total-band":""),children:SxSign(v,D)},"s")})()]})}const Yb'],
    /* Projection and WIP (SxPW): the cell gets them from Yb, Yb gets the collection, category and showroom from the dialog. */
    ['function ci({norm:c,actual:o,total:d=!1,', 'function ci({norm:c,actual:o,sxPw:sxp,total:d=!1,'],
    ['const Yb=U.memo(function({matrix:o,rows:d,', 'const Yb=U.memo(function({sxCtx:sxc,matrix:o,rows:d,'],
    ['s.jsx(ci,{...v,norm:Y.norms[le],actual:Y.actuals[le],', 's.jsx(ci,{...v,sxPw:SxPW(sxc,[Y],[_],R),norm:Y.norms[le],actual:Y.actuals[le],'],
    ['s.jsx(ci,{...v,norm:Y.normTotal,actual:Y.actualTotal,total:!0,', 's.jsx(ci,{...v,sxPw:SxPW(sxc,[Y],o.slabs,R),norm:Y.normTotal,actual:Y.actualTotal,total:!0,'],
    ['s.jsx(ci,{...v,norm:C.slabs[w].norm,actual:C.slabs[w].actual,', 's.jsx(ci,{...v,sxPw:SxPW(sxc,d,[Y],R),norm:C.slabs[w].norm,actual:C.slabs[w].actual,'],
    ['s.jsx(ci,{...v,norm:C.norm,actual:C.actual,total:!0,', 's.jsx(ci,{...v,sxPw:SxPW(sxc,d,o.slabs,R),norm:C.norm,actual:C.actual,total:!0,'],
    ['s.jsx(ci,{...v,norm:g.slabs[w]?.normPcs,actual:g.slabs[w]?.actualPcs,', 's.jsx(ci,{...v,sxPw:SxPW(sxc,null,[Y],R),norm:g.slabs[w]?.normPcs,actual:g.slabs[w]?.actualPcs,'],
    ['s.jsx(ci,{...v,norm:g.normPcs,actual:g.actualPcs,total:!0,', 's.jsx(ci,{...v,sxPw:SxPW(sxc,null,o.slabs,R),norm:g.normPcs,actual:g.actualPcs,total:!0,'],
    ['A=3+o.slabs.length*2', 'A=6+o.slabs.length*5'],
    ['s.jsx("th",{scope:"colgroup",colSpan:2,children:hi(Y)},', 's.jsx("th",{scope:"colgroup",colSpan:5,children:hi(Y)},'],
    ['s.jsx("th",{scope:"colgroup",colSpan:2,className:"dialog-total-band",children:R?', 's.jsx("th",{scope:"colgroup",colSpan:5,className:"dialog-total-band",children:R?'],
    ['s.jsx("th",{scope:"col",className:"actual-column-header",children:m?"Actual · mapped":"Actual"})',
        's.jsx("th",{scope:"col",className:"actual-column-header",children:"Actual"}),s.jsx("th",{scope:"col",className:"sx-pw-header",children:"Projection"}),s.jsx("th",{scope:"col",className:"sx-pw-header",children:"WIP"}),s.jsx("th",{scope:"col",className:"deficit-column-header",title:"Norm − Actual + Projection − WIP: plus = to make up, minus = extra",children:"Difference"})'],
    ['s.jsx("th",{scope:"col",className:"dialog-total-band actual-column-header",children:m?"Actual · mapped":"Actual"})',
        's.jsx("th",{scope:"col",className:"dialog-total-band actual-column-header",children:"Actual"}),s.jsx("th",{scope:"col",className:"dialog-total-band sx-pw-header",children:"Projection"}),s.jsx("th",{scope:"col",className:"dialog-total-band sx-pw-header",children:"WIP"}),s.jsx("th",{scope:"col",className:"dialog-total-band deficit-column-header",title:"Norm − Actual + Projection − WIP: plus = to make up, minus = extra",children:"Difference"})'],
    /* Manufacturer / Design without the "-CODE" (SxName), in the category table and the norm edit table. */
    ['s.jsx("span",{className:"manufacturer-name",children:Y.manufacturer||"Unspecified"}),Y.design&&s.jsx("span",{className:"design-name",children:Y.design})',
        's.jsx("span",{className:"manufacturer-name",children:SxName(Y.manufacturer)||"Unspecified"}),Y.design&&s.jsx("span",{className:"design-name",children:SxName(Y.design)})'],
    ['s.jsx("span",{className:"manufacturer-name",children:te.manufacturer||c.categoryName}),te.design&&s.jsx("span",{className:"design-name",children:te.design})',
        's.jsx("span",{className:"manufacturer-name",children:SxName(te.manufacturer)||c.categoryName}),te.design&&s.jsx("span",{className:"design-name",children:SxName(te.design)})'],
    /* Category table (owner 2026-12-17, "2 aur 3 karo"): rows with no norm in any slab fold under one row
       "N rows without a norm" (click to show); the subtotal and totals still count every row. */
    ['A=6+o.slabs.length*5;return s.jsxs("table"',
        'A=6+o.slabs.length*5,[sxOpen,sxSet]=U.useState(!1),sxHas=Y=>(Y.norms||[]).some(n=>Ca(n)),sxA=d.filter(sxHas),sxB=d.filter(Y=>!sxHas(Y)),sxList=sxA.length&&sxB.length?[...sxA,{sxToggle:1},...(sxOpen?sxB:[])]:d,sxToggleRow=s.jsx("tr",{className:"sx-nonorm-row",children:s.jsx("td",{colSpan:A,children:s.jsxs("button",{type:"button",className:"sx-nonorm-toggle","aria-expanded":sxOpen,onClick:()=>sxSet(v=>!v),children:[s.jsx("span",{className:"sx-nonorm-caret","aria-hidden":"true",children:sxOpen?"▾":"▸"}),sxB.length+" row"+(sxB.length>1?"s":"")+" without a norm",s.jsx("small",{children:sxOpen?"Hide":"Show"})]})})},"sx-nonorm");return s.jsxs("table"'],
    ['s.jsxs("tbody",{children:[d.map((Y,w)=>s.jsxs("tr",{children:[', 's.jsxs("tbody",{children:[sxList.map((Y,w)=>Y.sxToggle?sxToggleRow:s.jsxs("tr",{children:[' ],
    /* Cards: biggest shortage first and the difference as the big number. (The "Norm not set" strip was removed by the owner 2026-12-17: "hata do".) */
    ['s.jsx("div",{className:"product-grid",children:I.map(', 's.jsxs(s.Fragment,{children:[s.jsx("div",{className:"product-grid",children:SxSortCards(I).map('],
    ['onOpen:q,sxBranch:D},se.id+"|"+j.name))}),!De&&!I.length', 'onOpen:q,sxBranch:D},se.id+"|"+j.name))})]}),!De&&!I.length'],
    ['s.jsxs("div",{className:"card-quantities",children:[', 's.jsxs("div",{className:"sx-card-diff sx-card-"+D,children:[s.jsx("strong",{children:SxDef(d.normPcs,d.actualPcs,Re)}),s.jsx("span",{children:Ca(d.normPcs)&&Ca(d.actualPcs)?"pcs vs norm":"norm not set"})]}),s.jsxs("div",{className:"card-quantities",children:['],
    /* Owner 2026-12-19 ("edit ka option … norm edit krne ka"): Edit norms and Restore original come back in the dialog's
       filter row (marked sx-keep; local-fixes.css still hides Search and Export CSV there). Edits are kept by the site
       in this browser only (localStorage), never sent to the server or the database. */
    ['Ne&&!P&&s.jsxs("button",{type:"button",className:"button button-secondary",onClick:()=>{Ue(""),y(""),F(""),Se(we)}', 'Ne&&!P&&s.jsxs("button",{type:"button",className:"button button-secondary sx-keep",onClick:()=>{Ue(""),y(""),F(""),Se(we)}'],
    ['Ne&&!P&&we?.hasEdits&&s.jsxs("button",{type:"button",className:"button button-secondary",onClick:Lt', 'Ne&&!P&&we?.hasEdits&&s.jsxs("button",{type:"button",className:"button button-secondary sx-keep",onClick:Lt'],
    /* Edit norms: the Add weight slab bar (SxAddSlab) under the heading. */
    ['s.jsxs("p",{className:"norm-edit-scope",children:[', 's.jsx(SxAddSlab,{draft:c,dirty:w}),s.jsxs("p",{className:"norm-edit-scope",children:['],
    /* Owner 2026-12-19 (Diamond from SP codes with live stock): the saved stock now carries Diamond too; the
       site's preview check allowed only PJWS and Gold Plain. */
    ['if([...C].some(Q=>!["pjws","gold-plain"].includes(Q)))throw new Error("Only PJWS and Gold Plain are enabled for this preview.");',
     'if([...C].some(Q=>!["pjws","gold-plain","diamond"].includes(Q)))throw new Error("Only PJWS, Gold Plain and Diamond are enabled for this preview.");'],
    /* Owner 2026-12-19 (Diamond, ERP norms on the category): the table's total row reads the category norms when no row has one. */
    ['C=U.useMemo(()=>({norm:Ht(d.map(Y=>Y.normTotal)),', 'C=U.useMemo(()=>({norm:SxCatNorm(d,g,-1,o.slabs.length),'],
    ['slabs:o.slabs.map((Y,w)=>({norm:Ht(d.map(_=>_.norms[w])),actual:R?Wa(d.map(_=>_.actuals[w]),d.map(_=>_.pieceActuals[w])):Ht(d.map(_=>_.actuals[w]))}))}),[o.slabs,d,R])',
     'slabs:o.slabs.map((Y,w)=>({norm:SxCatNorm(d,g,w),actual:R?Wa(d.map(_=>_.actuals[w]),d.map(_=>_.pieceActuals[w])):Ht(d.map(_=>_.actuals[w]))}))}),[o.slabs,d,R,g])'],
    /* Owner 2026-12-19: Gold Plain grid by product (SxGrid); other collections unchanged. */
    ['s.jsx("div",{className:"product-grid",children:SxSortCards(I).map(', 's.jsx(SxGrid,{group:se,items:SxSortCards(I),open:q,render:'],
    ['onOpen:q,sxBranch:D},se.id+"|"+j.name))})]}),!De&&!I.length', 'onOpen:q,sxBranch:D},se.id+"|"+j.name)})]}),!De&&!I.length'],
];
/* Anchors that prove the names the component relies on are still what they were. */
const REQUIRED = ['A0=(c,o,d,f={})=>Bt.getResult', 'function Db(', 'function Rb(', 'function Hb(', ',hi=c=>', ',Re=c=>', ',Wt=c=>',
    'const Ca=c=>', 'let Bt=', 'tt=ze.active', ',ct=c.weightUnitLabel', ',T=je.trim().toLocaleLowerCase()',
    '[Q,se]=U.useState(null),[ae,De]=U.useState("pieces")', 'headOfficeAvailable:X=!1', 'normRevision:v=0,stockRevision:C=0',
    ',mn=Ve("chevron-down"', '[D,X]=U.useState(()=>"all")', 'result:A0(x,j.name,D,Ue)', 'Ee=U.useMemo(()=>W?W.matrix?.rows?.length'];

const count = (text, needle) => text.split(needle).length - 1;

/* The site writes "8 showrooms" in its texts (and × 8 in one target): with the showrooms now from the ERP
   branch master, the number is the real count (SxN). [from, to, how many times it is in the bundle]. */
const COUNT_PATCHES = [
    /* The site's own exports (Export CSV, Export overview, a category's table, pending mapping) stay CSV
       only, as the site made them (owner 2026-12-16: "export to csv rehn do jse pehle tha"). */
    ['"All showrooms (8)"', '"All showrooms ("+SxN()+")"', 1],
    ['"All 8 showrooms"', '"All "+SxN()+" showrooms"', 1],
    ['"All 8 showrooms combined"', '"All "+SxN()+" showrooms combined"', 1],
    ['`Norm = per-showroom norm × 8 · Actual = total stock of 8 showrooms${', '`Norm = per-showroom norm × ${SxN()} · Actual = total stock of ${SxN()} showrooms${', 1],
    ['"Per-showroom norm × 8; Head Office adds no norms"', '"Per-showroom norm × "+SxN()+"; Head Office adds no norms"', 2],
    ['"Saved in this browser · Norm pieces are per showroom and apply equally to all 8 showrooms. Restoring a version creates a new history entry."',
        '"Saved in this browser · Norm pieces are per showroom and apply equally to all "+SxN()+" showrooms. Restoring a version creates a new history entry."', 1],
    ['Re(Ca(_)?_*8:null)," pcs for all 8 showrooms"', 'Re(Ca(_)?_*SxN():null)," pcs for all "+SxN()+" showrooms"', 1],
    ['"The same saved norm applies to all 8 showrooms"', '"The same saved norm applies to all "+SxN()+" showrooms"', 1],
    ['"Saved edits apply to all 8 showrooms"', '"Saved edits apply to all "+SxN()+" showrooms"', 1],
    ['children:"8 showrooms + Head Office"', 'children:SxN()+" showrooms + Head Office"', 1],
    ['m==="all"?" · Norm × 8":""', 'm==="all"?" · Norm × "+SxN():""', 1],
    ['s.jsx("span",{}),"8 showrooms",je?" + Head Office":" in view"', 's.jsx("span",{}),SxN()+" showrooms",je?" + Head Office":" in view"', 1],
    ['s.jsx("strong",{children:"× 8"})', 's.jsx("strong",{children:"× "+SxN()})', 1],
    ['s.jsxs("strong",{children:["8 showrooms",je?" + Head Office once":""]})', 's.jsxs("strong",{children:[SxN()+" showrooms",je?" + Head Office once":""]})', 1],
];

export function patchBundle(text) {
    for (const need of REQUIRED) {
        if (count(text, need) !== 1) throw new Error(`local-patch: bundle anchor not found exactly once: ${need}`);
    }
    let out = text;
    for (const [from, to] of PATCHES) {
        if (count(out, from) !== 1) throw new Error(`local-patch: patch anchor not found exactly once: ${from}`);
        out = out.replace(from, () => to);
    }
    for (const [from, to, n] of COUNT_PATCHES) {
        if (count(out, from) !== n) throw new Error(`local-patch: count text found ${count(out, from)} times, not ${n}: ${from}`);
        out = out.split(from).join(to);
    }
    return out;
}

/* LOCAL addition to the merch site's comparison.js (NORMS_COMPARISON): the site gives every showroom
 * the same norms. Our build puts each showroom's own norms on a category (branchNorms, from the
 * owner's norms sheet: { CHK: { rows, slabs, normPcs }, ... }). getCategory now reads the showroom's
 * own: rows × slabs, slab sums and total. A showroom with no norms of its own reads Not set. The
 * "all" figures stay the site's own sum of the 8 showrooms. Categories without branchNorms are untouched. */
const COMPARISON_HELPER = `
  const sxBranchNorms = (category, branchId) => {
    const all = category && category.branchNorms;
    if (!all) return category;
    const own = all[branchId] || null;
    const slabNorm = index => own ? (own.slabs[index] ?? null) : null;
    return {...category,
      normPcs: own ? own.normPcs : null,
      slabs: category.slabs.map((slab, index) => ({...slab, normPcs: slabNorm(index)})),
      designRows: (category.designRows || []).map((row, index) => {
        const norms = row.norms.map((_, slab) => own && own.rows[index] ? (own.rows[index][slab] ?? null) : null);
        const known = norms.filter(value => typeof value === 'number');
        return {...row, norms, normTotal: known.length ? known.reduce((a, b) => a + b, 0) : null};
      })};
  };`;
const COMPARISON_PATCHES = [
    /* Showrooms from the ERP branch master (owner 2026-12-16: a new branch comes in by itself), sent with
       the site data as window.MERCH_BRANCHES; the site's own eight stay as the fallback. */
    [`  const branches = freeze([
    {id: 'CHK', name: 'Sector 22', isDemo: false},
    {id: 'MMK', name: 'MMK', isDemo: true},
    {id: 'DLK', name: 'DLK', isDemo: true},
    {id: 'PRA', name: 'PRA', isDemo: true},
    {id: 'DRG', name: 'DRG', isDemo: true},
    {id: 'JMI', name: 'JMI', isDemo: true},
    {id: 'N18', name: 'N18', isDemo: true},
    {id: 'GBA', name: 'GBA', isDemo: true}
  ]);
`, `  const sxShops = Array.isArray(window.MERCH_BRANCHES) && window.MERCH_BRANCHES.length ? window.MERCH_BRANCHES
    : ['CHK', 'MMK', 'DLK', 'PRA', 'DRG', 'JMI', 'N18', 'GBA'].map(id => ({id, name: id === 'CHK' ? 'Sector 22' : id}));
  const branches = freeze(sxShops.map(shop => ({id: shop.id, name: shop.name || shop.id, isDemo: shop.id !== 'CHK'})));
`],
    ["  const difference = (norm, actual) => norm === null ? null : actual - norm;\n",
        "  const difference = (norm, actual) => norm === null ? null : actual - norm;\n" + COMPARISON_HELPER + "\n"],
    ["    const category = group.categories[categoryIndex];\n    const key = group.id + '|' + category.name;",
        "    const category = sxBranchNorms(group.categories[categoryIndex], 'CHK');\n    const key = group.id + '|' + category.name;"],
    ["    const sourceCategory = group.categories[categoryIndex];",
        "    const sourceCategory = sxBranchNorms(group.categories[categoryIndex], branchId);"],
];

export function patchComparison(text) {
    let out = text.replace(/\r\n/g, '\n');
    for (const [from, to] of COMPARISON_PATCHES) {
        if (count(out, from) !== 1) throw new Error(`local-patch: comparison anchor not found exactly once: ${from.slice(0, 60)}`);
        out = out.replace(from, () => to);
    }
    return out;
}
