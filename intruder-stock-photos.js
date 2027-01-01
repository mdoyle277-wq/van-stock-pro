import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./supabase-config.js";
const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession:true, autoRefreshToken:true, detectSessionInUrl:true } });
const BUCKET="intruder-stock-photos", TABLE="intruder_stock_item_photos";
const slug=s=>String(s||"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,90);
function statusFor(card,msg,bad=false){
 const section=card.closest(".tabpanel");
 let el=section?.querySelector(".intruder-photo-status");
 if(!el&&section){el=document.createElement("div");el.className="panel small intruder-photo-status";el.setAttribute("role","status");el.setAttribute("aria-live","polite");section.prepend(el)}
 if(el){el.textContent=msg;el.style.color=bad?"#ff929c":"var(--muted)"}
}
async function user(){const {data,error}=await supabase.auth.getUser();if(error)throw error;if(!data.user)throw new Error("Sign in to add and view your private photographs.");return data.user}
function cardFor(fig,scope){
 const cap=fig.querySelector("figcaption"),title=cap?.querySelector("strong")?.textContent?.trim()||"Reference photograph",desc=cap?.querySelector("span")?.textContent?.trim()||"",source=cap?.querySelector("small")?.textContent?.trim()||"";
 const sku=(desc.match(/Stock SKUs?:\s*([^.]*)/i)||[])[1],key=scope==="stock"?slug(sku||title):slug(scope+"-"+(sku||title));
 const card=document.createElement("article");card.className="stock-item-card";card.dataset.itemKey=key;
 const h=document.createElement("strong");h.textContent=title;h.contentEditable="true";h.setAttribute("aria-label","Edit section heading");const p=document.createElement("p");p.textContent=desc;p.contentEditable="true";p.setAttribute("aria-label","Edit section description");const sm=document.createElement("div");sm.className="stock-sku";sm.textContent=source;
 const detailsActions=document.createElement("div");detailsActions.className="stock-photo-actions";const saveDetails=document.createElement("button");saveDetails.type="button";saveDetails.textContent="Save section details";saveDetails.addEventListener("click",()=>{try{const saved=JSON.parse(localStorage.getItem("van-stock-pro-intruder-section-details-v1")||"{}");saved[key]={title:h.textContent.trim(),description:p.textContent.trim()};localStorage.setItem("van-stock-pro-intruder-section-details-v1",JSON.stringify(saved));statusFor(card,"Section heading and description saved on this device.");}catch(e){statusFor(card,"Could not save section details on this device.",true)}});const removeSection=document.createElement("button");removeSection.type="button";removeSection.textContent="Remove section";removeSection.addEventListener("click",()=>{if(!confirm("Remove this entire section from this device? Any personal photos stored in cloud storage for this section will not be deleted."))return;try{const removed=JSON.parse(localStorage.getItem("van-stock-pro-intruder-removed-sections-v1")||"[]");if(!removed.includes(key))removed.push(key);localStorage.setItem("van-stock-pro-intruder-removed-sections-v1",JSON.stringify(removed));card.remove();}catch(e){statusFor(card,"Could not remove this section on this device.",true)}});detailsActions.append(saveDetails,removeSection);
 const actions=document.createElement("div");actions.className="stock-photo-actions";const label=document.createElement("label");label.textContent="Add from gallery";const input=document.createElement("input");input.type="file";input.accept="image/jpeg,image/png,image/webp";input.multiple=true;label.append(input);const cameraLabel=document.createElement("label");cameraLabel.textContent="Take photo";const cameraInput=document.createElement("input");cameraInput.type="file";cameraInput.accept="image/jpeg,image/png,image/webp";cameraInput.capture="environment";cameraLabel.append(cameraInput);actions.append(label,cameraLabel);
 const grid=document.createElement("div");grid.className="stock-user-photo-grid";card.append(h,p,detailsActions,sm,actions,grid);
 try{const removed=JSON.parse(localStorage.getItem("van-stock-pro-intruder-removed-sections-v1")||"[]");if(removed.includes(key)){card.dataset.removed="true";}const saved=JSON.parse(localStorage.getItem("van-stock-pro-intruder-section-details-v1")||"{}")[key];if(saved){if(typeof saved.title==="string")h.textContent=saved.title;if(typeof saved.description==="string")p.textContent=saved.description;}}catch(e){console.warn("Section details could not be loaded",e)}
 for(const picker of [input,cameraInput])picker.addEventListener("change",async()=>{const files=[...(picker.files||[])];picker.value="";if(files.length)await upload(card,files)});return card;
}
async function upload(card,files){
 try{
  const u=await user();
  for(const f of files){
   if(!["image/jpeg","image/png","image/webp"].includes(f.type))throw new Error("Use JPG, PNG or WEBP pictures.");
   if(f.size>5242880)throw new Error(f.name+" is over the 5 MB limit.");
   const caption=prompt("Add a caption or description for "+f.name+":","")??"";
   const ext=f.type==="image/png"?"png":f.type==="image/webp"?"webp":"jpg";
   const path=u.id+"/"+card.dataset.itemKey+"/"+crypto.randomUUID()+"."+ext;
   const up=await supabase.storage.from(BUCKET).upload(path,f,{contentType:f.type,upsert:false});if(up.error)throw up.error;
   const ins=await supabase.from(TABLE).insert({owner_user_id:u.id,item_key:card.dataset.itemKey,original_name:f.name,storage_path:path,caption:caption.trim()});
   if(ins.error){await supabase.storage.from(BUCKET).remove([path]);throw ins.error}
  }
  await load(card);statusFor(card,"Pictures uploaded privately and synced to your signed-in devices.");
 }catch(e){statusFor(card,e.message||"Picture upload failed.",true)}
}
async function load(card){
 const grid=card.querySelector(".stock-user-photo-grid");grid.replaceChildren();
 const u=await user(),q=await supabase.from(TABLE).select("id,original_name,storage_path,caption,created_at").eq("owner_user_id",u.id).eq("item_key",card.dataset.itemKey).order("created_at",{ascending:true});
 if(q.error)throw q.error;
 if(!q.data?.length){const empty=document.createElement("div");empty.className="stock-photo-empty";empty.textContent="No personal pictures added yet.";grid.append(empty);return}
 for(const photo of q.data){
  const signed=await supabase.storage.from(BUCKET).createSignedUrl(photo.storage_path,3600);if(signed.error)throw signed.error;
  const tile=document.createElement("div");tile.className="stock-user-photo";
  const img=document.createElement("img");img.src=signed.data.signedUrl;img.alt=photo.caption||photo.original_name;img.loading="lazy";img.title="Tap to enlarge";img.addEventListener("click",()=>window.open(img.src,"_blank","noopener"));
  const caption=document.createElement("textarea");caption.rows=2;caption.maxLength=500;caption.placeholder="Add a caption or description";caption.value=photo.caption||"";
  const save=document.createElement("button");save.type="button";save.textContent="Save caption";save.addEventListener("click",async()=>{try{const r=await supabase.from(TABLE).update({caption:caption.value.trim()}).eq("id",photo.id).eq("owner_user_id",u.id);if(r.error)throw r.error;statusFor(card,"Caption saved.")}catch(e){statusFor(card,e.message||"Could not save caption.",true)}});
  const replaceLabel=document.createElement("label");replaceLabel.textContent="Replace photo";const replace=document.createElement("input");replace.type="file";replace.accept="image/jpeg,image/png,image/webp";replaceLabel.append(replace);
  replace.addEventListener("change",async()=>{const f=replace.files?.[0];replace.value="";if(!f)return;try{if(!["image/jpeg","image/png","image/webp"].includes(f.type)||f.size>5242880)throw new Error("Use a JPG, PNG or WEBP image up to 5 MB.");const ext=f.type==="image/png"?"png":f.type==="image/webp"?"webp":"jpg";const path=u.id+"/"+card.dataset.itemKey+"/"+crypto.randomUUID()+"."+ext;const up=await supabase.storage.from(BUCKET).upload(path,f,{contentType:f.type,upsert:false});if(up.error)throw up.error;const row=await supabase.from(TABLE).update({storage_path:path,original_name:f.name}).eq("id",photo.id).eq("owner_user_id",u.id);if(row.error){await supabase.storage.from(BUCKET).remove([path]);throw row.error}const rm=await supabase.storage.from(BUCKET).remove([photo.storage_path]);if(rm.error)throw rm.error;await load(card);statusFor(card,"Photograph replaced.")}catch(e){statusFor(card,e.message||"Could not replace photograph.",true)}});
  const del=document.createElement("button");del.type="button";del.textContent="Delete picture";del.addEventListener("click",async()=>{if(!confirm("Delete this picture from your private cloud storage?"))return;try{const row=await supabase.from(TABLE).delete().eq("id",photo.id).eq("owner_user_id",u.id);if(row.error)throw row.error;const rm=await supabase.storage.from(BUCKET).remove([photo.storage_path]);if(rm.error)throw rm.error;await load(card);statusFor(card,"Picture deleted.")}catch(e){statusFor(card,e.message||"Could not delete picture.",true)}});
  tile.append(img,caption,save,replaceLabel,del);grid.append(tile);
 }
}
async function init(){
 const sections=[...document.querySelectorAll(".tabpanel")];
 for(const section of sections){
  const scope=section.id||"reference";
  section.querySelectorAll(".photo-grid").forEach(old=>{
   const list=document.createElement("div");list.className="stock-item-list";
   old.querySelectorAll("figure.photo-card").forEach(fig=>{const card=cardFor(fig,scope);if(card.dataset.removed!=="true")list.append(card)});
   old.replaceWith(list);
  });
 }
 try{await user();for(const card of document.querySelectorAll(".stock-item-card"))await load(card);document.querySelectorAll(".tabpanel").forEach(s=>{const el=s.querySelector(".intruder-photo-status");if(el)el.textContent="Private photo storage ready. Your pictures sync across signed-in devices."})}
 catch(e){document.querySelectorAll(".tabpanel").forEach(s=>{let el=s.querySelector(".intruder-photo-status");if(!el){el=document.createElement("div");el.className="panel small intruder-photo-status";s.prepend(el)}el.textContent=e.message||"Sign in to use private photo storage.";el.style.color="#ff929c"});document.querySelectorAll(".stock-item-card input").forEach(x=>x.disabled=true)}
}
document.addEventListener("DOMContentLoaded",init);
