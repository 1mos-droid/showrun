import type { Label } from "./agentDemoScript";

// Finds something on a web page by the words on it, the way a person does.

/** Where something is, or how many things have that name when nothing tells them apart. */
export type Found = { x: number; y: number } | { many: number } | null;

/**
 * Runs inside the page, away from the page's own code. The words are JSON
 * data: nobody but Showrun supplies code.
 */
export const findLabel = (label: Label) => `(({label,near,at})=>{
 const tidy=(text)=>(text||"").replace(/\\s+/g," ").trim().toLowerCase();
 const isShown=(el)=>!el.matches(":disabled,[inert],[inert] *")&&el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
 const middle=(el)=>{const r=el.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}};
 const reached=(el)=>{const {x,y}=middle(el);return x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&el.contains(document.elementFromPoint(x,y))};
 const isButton=(el)=>el instanceof HTMLInputElement&&["button","submit","reset"].includes(el.type);
 const names=(el)=>[
  el.getAttribute("aria-label"),
  ...(el.getAttribute("aria-labelledby")||"").split(/\\s+/).filter(Boolean).map((id)=>document.getElementById(id)?.innerText),
  ...Array.from(el.labels||[]).map(ownText),
  el.getAttribute("placeholder"),el.getAttribute("title"),el.getAttribute("alt"),
  isButton(el)?el.value:"",
  el.matches("input,select,textarea")?"":el.innerText,
 ].map(tidy).filter(Boolean);
 // What a label says apart from the control inside it.
 function ownText(el){return Array.from(el.childNodes).filter((node)=>node.nodeType===3||(node.nodeType===1&&!node.matches("input,select,textarea")&&!node.querySelector("input,select,textarea"))).map((node)=>node.textContent).join(" ")}
 const controls="a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=textbox],[role=treeitem],[contenteditable=true]";
 const all=Array.from(document.body.querySelectorAll("*")).filter((el)=>!el.matches("script,style,template,noscript"));
 const outermost=(list)=>list.filter((el)=>!list.some((other)=>other!==el&&other.contains(el)));
 const innermost=(list)=>list.filter((el)=>!list.some((other)=>other!==el&&el.contains(other)));
 const wanted=tidy(label);
 const tries=[
  ()=>outermost(all.filter((el)=>el.matches(controls)&&names(el).includes(wanted))),
  ()=>innermost(all.filter((el)=>tidy(el.innerText)===wanted)),
  ()=>outermost(all.filter((el)=>el.matches(controls)&&names(el).some((name)=>name.includes(wanted)))),
 ];
 let found=[];
 for(const look of tries){found=look().filter((el)=>isShown(el)&&reached(el));if(found.length)break}
 if(!found.length)return null;
 const beside=near?innermost(all.filter((el)=>isShown(el)&&names(el).includes(tidy(near)))).map(middle):at?[{x:at.cx*innerWidth,y:at.cy*innerHeight}]:[];
 if(near&&!beside.length)return null;
 const places=found.map(middle);
 if(places.length>1&&!beside.length)return {many:places.length};
 const far=(p)=>Math.min(...beside.map((b)=>Math.hypot(b.x-p.x,b.y-p.y)));
 return places.length>1?places.reduce((a,b)=>far(b)<far(a)?b:a):places[0];
})(${JSON.stringify(label)})`;
