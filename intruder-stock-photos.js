import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./supabase-config.js";

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});
const BUCKET = "intruder-stock-photos";
const SHARED_BUCKET = "intruder-stock-shared-photos";
const SHARED_PHOTO_TABLE = "intruder_stock_shared_photos";
const PHOTO_TABLE = "intruder_stock_item_photos";
const SECTION_TABLE = "intruder_stock_custom_sections";
const slug = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 90);

function statusFor(card, msg, bad = false) {
  const section = card.closest(".tabpanel");
  let el = section?.querySelector(".intruder-photo-status");
  if (!el && section) {
    el = document.createElement("div");
    el.className = "panel small intruder-photo-status";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    section.prepend(el);
  }
  if (el) { el.textContent = msg; el.style.color = bad ? "#ff929c" : "var(--muted)"; }
}
async function user() {
  const { data, error } = await supabase.auth.getUser();
  if (error) throw error;
  if (!data.user) throw new Error("Sign in to create and view your private sections and photographs.");
  return data.user;
}
function button(label, handler) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.addEventListener("click", handler);
  return b;
}
function photoPicker(labelText, capture = false) {
  const label = document.createElement("label");
  label.textContent = labelText;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/jpeg,image/png,image/webp";
  input.multiple = !capture;
  if (capture) input.capture = "environment";
  label.append(input);
  return { label, input };
}
function makePhotoCard(fig, scope, owner, workspaceId, canManageShared, override, isWorkspaceOwner) {
  const cap = fig.querySelector("figcaption");
  const baseTitle = cap?.querySelector("strong")?.textContent?.trim() || "Reference photograph";
  const baseDesc = cap?.querySelector("span")?.textContent?.trim() || "";
  const source = cap?.querySelector("small")?.textContent?.trim() || "";
  const sku = (baseDesc.match(/Stock SKUs?:\s*([^.]*)/i) || [])[1];
  const key = scope === "stock" ? slug(sku || baseTitle) : slug(scope + "-" + (sku || baseTitle));
  if (override?.is_removed) return null;
  const card = document.createElement("article");
  card.className = "stock-item-card";
  card.dataset.itemKey = key;
  const h = document.createElement("strong"); h.textContent = override?.title || baseTitle;
  const p = document.createElement("p"); p.textContent = override?.description ?? baseDesc;
  h.contentEditable = String(Boolean(canManageShared));
  p.contentEditable = String(Boolean(canManageShared));
  if (canManageShared) {
    h.setAttribute("aria-label", "Edit shared section heading");
    p.setAttribute("aria-label", "Edit shared section description");
  }
  const sm = document.createElement("div"); sm.className = "stock-sku"; sm.textContent = source;
  const actions = document.createElement("div"); actions.className = "stock-photo-actions";
  const gallery = photoPicker("Add from gallery");
  const camera = photoPicker("Take photo", true);
  actions.append(gallery.label, camera.label);
  if (canManageShared) {
    actions.append(button("Save shared section", async () => {
      try {
        const title = h.textContent.trim(), description = p.textContent.trim();
        if (!title) throw new Error("Enter a heading before saving.");
        const result = await supabase.from("intruder_stock_shared_section_overrides").upsert({
          workspace_id: workspaceId, item_key: key, scope, title, description,
          is_removed: false, updated_by: owner.id, updated_at: new Date().toISOString()
        }, { onConflict: "workspace_id,item_key" });
        if (result.error) throw result.error;
        statusFor(card, "Shared section saved for everyone in this workspace.");
      } catch (e) { statusFor(card, e.message || "Could not save shared section.", true); }
    }));
    actions.append(button("Remove shared section", async () => {
      if (!confirm("Remove this shared section for everyone in the workspace? Owners and admins can restore it later.")) return;
      try {
        const result = await supabase.from("intruder_stock_shared_section_overrides").upsert({
          workspace_id: workspaceId, item_key: key, scope, title: h.textContent.trim() || baseTitle,
          description: p.textContent.trim(), is_removed: true, updated_by: owner.id,
          updated_at: new Date().toISOString()
        }, { onConflict: "workspace_id,item_key" });
        if (result.error) throw result.error;
        card.remove();
        statusFor(fig.closest(".tabpanel"), "Shared section removed for this workspace. An owner or admin can restore it.");
      } catch (e) { statusFor(card, e.message || "Could not remove shared section.", true); }
    }));
  }
  const grid = document.createElement("div"); grid.className = "stock-user-photo-grid shared-user-photo-grid";
  grid.dataset.sharedPhotos = "true";
  card.append(h, p, sm, actions, grid);
  // Reuse the original photo buttons and caption area for the owner/admin
  // shared library. Members cannot add or view these shared reference photos.
  if (canManageShared) {
    for (const picker of [gallery.input, camera.input]) picker.addEventListener("change", async () => {
      const files = [...(picker.files || [])]; picker.value = "";
      if (files.length) await uploadShared(card, files, workspaceId, owner);
    });
    void loadSharedPhotos(card, workspaceId, owner).catch(e => statusFor(card, "Shared photo loading failed: " + (e.message || "Unknown error"), true));
    if (isWorkspaceOwner) void migrateOwnerPhotosToShared(card, workspaceId, owner);
  } else {
    actions.replaceChildren();
    const note = document.createElement("p");
    note.className = "small";
    note.textContent = "Reference photographs are shared by workspace owners and admins.";
    actions.append(note);
    const noteGrid = document.createElement("div");
    noteGrid.className = "stock-photo-empty";
    noteGrid.textContent = "Shared photographs are available to workspace owners and admins only.";
    grid.append(noteGrid);
  }
  return card;
}
function addSharedRestorePanel(tab, hiddenOverrides, owner, workspaceId) {
  if (!hiddenOverrides.length) return;
  const panel = document.createElement("div");
  panel.className = "panel shared-section-restore";
  const heading = document.createElement("h2"); heading.textContent = "Restore shared sections";
  const note = document.createElement("p"); note.className = "small";
  note.textContent = "Only workspace owners and admins can restore sections removed from the shared reference.";
  panel.append(heading, note);
  for (const item of hiddenOverrides) {
    panel.append(button("Restore: " + item.title, async () => {
      try {
        const result = await supabase.from("intruder_stock_shared_section_overrides").upsert({
          workspace_id: workspaceId, item_key: item.item_key, scope: item.scope,
          title: item.title, description: item.description || "", is_removed: false,
          updated_by: owner.id, updated_at: new Date().toISOString()
        }, { onConflict: "workspace_id,item_key" });
        if (result.error) throw result.error;
        location.reload();
      } catch (e) { statusFor(panel, e.message || "Could not restore section.", true); }
    }));
  }
  tab.append(panel);
}
function makePrivateCard(section, owner) {
  const card = document.createElement("article");
  card.className = "stock-item-card private-section-card";
  card.dataset.itemKey = "private-" + section.id;
  card.dataset.sectionId = section.id;
  const h = document.createElement("strong");
  h.textContent = section.title;
  h.contentEditable = "true";
  h.setAttribute("aria-label", "Edit your private section heading");
  const p = document.createElement("p");
  p.textContent = section.description || "";
  p.contentEditable = "true";
  p.setAttribute("aria-label", "Edit your private section description");
  const actions = document.createElement("div");
  actions.className = "stock-photo-actions";
  const gallery = photoPicker("Add from gallery");
  const camera = photoPicker("Take photo", true);
  const save = button("Save section", async () => {
    try {
      const title = h.textContent.trim(), description = p.textContent.trim();
      if (!title) throw new Error("Enter a heading before saving.");
      const r = await supabase.from(SECTION_TABLE).update({ title, description, updated_at: new Date().toISOString() }).eq("id", section.id).eq("owner_user_id", owner.id);
      if (r.error) throw r.error;
      h.textContent = title; p.textContent = description;
      statusFor(card, "Your private section has been saved and synced.");
    } catch (e) { statusFor(card, e.message || "Could not save section.", true); }
  });
  const remove = button("Remove my section", async () => {
    if (!confirm("Permanently remove this private section and all photographs attached to it?")) return;
    try {
      const rows = await supabase.from(PHOTO_TABLE).select("id,storage_path").eq("owner_user_id", owner.id).eq("item_key", card.dataset.itemKey);
      if (rows.error) throw rows.error;
      if (rows.data?.length) {
        const delRows = await supabase.from(PHOTO_TABLE).delete().eq("owner_user_id", owner.id).eq("item_key", card.dataset.itemKey);
        if (delRows.error) throw delRows.error;
        const rm = await supabase.storage.from(BUCKET).remove(rows.data.map(x => x.storage_path));
        if (rm.error) throw rm.error;
      }
      const del = await supabase.from(SECTION_TABLE).delete().eq("id", section.id).eq("owner_user_id", owner.id);
      if (del.error) throw del.error;
      card.remove();
      statusFor(document.querySelector("#" + CSS.escape(section.scope)), "Private section removed.");
    } catch (e) { statusFor(card, e.message || "Could not remove private section.", true); }
  });
  actions.append(gallery.label, camera.label, save, remove);
  const grid = document.createElement("div"); grid.className = "stock-user-photo-grid";
  card.append(h, p, actions, grid);
  for (const picker of [gallery.input, camera.input]) picker.addEventListener("change", async () => {
    const files = [...(picker.files || [])]; picker.value = "";
    if (files.length) await upload(card, files);
  });
  return card;
}
async function upload(card, files) {
  try {
    const u = await user();
    for (const f of files) {
      if (!["image/jpeg", "image/png", "image/webp"].includes(f.type)) throw new Error("Use JPG, PNG or WEBP pictures.");
      if (f.size > 5242880) throw new Error(f.name + " is over the 5 MB limit.");
      const caption = prompt("Add a caption or description for " + f.name + ":", "") ?? "";
      const ext = f.type === "image/png" ? "png" : f.type === "image/webp" ? "webp" : "jpg";
      const path = u.id + "/" + card.dataset.itemKey + "/" + crypto.randomUUID() + "." + ext;
      const up = await supabase.storage.from(BUCKET).upload(path, f, { contentType: f.type, upsert: false });
      if (up.error) throw up.error;
      const ins = await supabase.from(PHOTO_TABLE).insert({
        owner_user_id: u.id, item_key: card.dataset.itemKey,
        original_name: f.name, storage_path: path, caption: caption.trim()
      });
      if (ins.error) { await supabase.storage.from(BUCKET).remove([path]); throw ins.error; }
    }
    await loadPhotos(card);
    statusFor(card, "Pictures uploaded privately and synced to your signed-in devices.");
  } catch (e) { statusFor(card, e.message || "Picture upload failed.", true); }
}
async function loadPhotos(card) {
  const grid = card.querySelector(".stock-user-photo-grid");
  grid.replaceChildren();
  const u = await user();
  const q = await supabase.from(PHOTO_TABLE).select("id,original_name,storage_path,caption,created_at")
    .eq("owner_user_id", u.id).eq("item_key", card.dataset.itemKey).order("created_at", { ascending: true });
  if (q.error) throw q.error;
  if (!q.data?.length) {
    const empty = document.createElement("div"); empty.className = "stock-photo-empty";
    empty.textContent = "No personal pictures added yet."; grid.append(empty); return;
  }
  for (const photo of q.data) {
    const signed = await supabase.storage.from(BUCKET).createSignedUrl(photo.storage_path, 3600);
    if (signed.error) throw signed.error;
    const tile = document.createElement("div"); tile.className = "stock-user-photo shared-user-photo";
    const img = document.createElement("img"); img.src = signed.data.signedUrl;
    img.alt = photo.caption || photo.original_name; img.loading = "lazy"; img.title = "Tap to enlarge";
    img.addEventListener("click", () => window.open(img.src, "_blank", "noopener"));
    const caption = document.createElement("textarea"); caption.rows = 2; caption.maxLength = 500;
    caption.placeholder = "Add a caption or description"; caption.value = photo.caption || "";
    const save = button("Save caption", async () => {
      try {
        const r = await supabase.from(PHOTO_TABLE).update({ caption: caption.value.trim() })
          .eq("id", photo.id).eq("owner_user_id", u.id);
        if (r.error) throw r.error;
        statusFor(card, "Caption saved.");
      } catch (e) { statusFor(card, e.message || "Could not save caption.", true); }
    });
    const replace = photoPicker("Replace photo", true);
    replace.input.addEventListener("change", async () => {
      const f = replace.input.files?.[0]; replace.input.value = ""; if (!f) return;
      try {
        if (!["image/jpeg", "image/png", "image/webp"].includes(f.type) || f.size > 5242880) throw new Error("Use a JPG, PNG or WEBP image up to 5 MB.");
        const ext = f.type === "image/png" ? "png" : f.type === "image/webp" ? "webp" : "jpg";
        const path = u.id + "/" + card.dataset.itemKey + "/" + crypto.randomUUID() + "." + ext;
        const up = await supabase.storage.from(BUCKET).upload(path, f, { contentType: f.type, upsert: false });
        if (up.error) throw up.error;
        const row = await supabase.from(PHOTO_TABLE).update({ storage_path: path, original_name: f.name })
          .eq("id", photo.id).eq("owner_user_id", u.id);
        if (row.error) { await supabase.storage.from(BUCKET).remove([path]); throw row.error; }
        const rm = await supabase.storage.from(BUCKET).remove([photo.storage_path]);
        if (rm.error) throw rm.error;
        await loadPhotos(card); statusFor(card, "Photograph replaced.");
      } catch (e) { statusFor(card, e.message || "Could not replace photograph.", true); }
    });
    const del = button("Delete picture", async () => {
      if (!confirm("Delete this picture from your private cloud storage?")) return;
      try {
        const row = await supabase.from(PHOTO_TABLE).delete().eq("id", photo.id).eq("owner_user_id", u.id);
        if (row.error) throw row.error;
        const rm = await supabase.storage.from(BUCKET).remove([photo.storage_path]);
        if (rm.error) throw rm.error;
        await loadPhotos(card); statusFor(card, "Picture deleted.");
      } catch (e) { statusFor(card, e.message || "Could not delete picture.", true); }
    });
    tile.append(img, caption, save, replace.label, del); grid.append(tile);
  }
}
async function uploadShared(card, files, workspaceId, owner) {
  try {
    if (!workspaceId) throw new Error("No shared workspace is selected.");
    for (const f of files) {
      if (!["image/jpeg", "image/png", "image/webp"].includes(f.type)) throw new Error("Use JPG, PNG or WEBP pictures.");
      if (f.size > 5242880) throw new Error(f.name + " is over the 5 MB limit.");
      const caption = prompt("Add a shared caption for " + f.name + ":", "") ?? "";
      const ext = f.type === "image/png" ? "png" : f.type === "image/webp" ? "webp" : "jpg";
      const path = workspaceId + "/" + card.dataset.itemKey + "/" + crypto.randomUUID() + "." + ext;
      const up = await supabase.storage.from(SHARED_BUCKET).upload(path, f, { contentType: f.type, upsert: false });
      if (up.error) throw up.error;
      const ins = await supabase.from(SHARED_PHOTO_TABLE).insert({
        workspace_id: workspaceId, uploaded_by: owner.id, item_key: card.dataset.itemKey,
        original_name: f.name, storage_path: path, caption: caption.trim()
      });
      if (ins.error) { await supabase.storage.from(SHARED_BUCKET).remove([path]); throw ins.error; }
    }
    await loadSharedPhotos(card, workspaceId, owner);
    statusFor(card, "Shared photograph saved for workspace owners and admins.");
  } catch (e) { statusFor(card, e.message || "Shared photo upload failed.", true); }
}
async function migrateOwnerPhotosToShared(card, workspaceId, owner) {
  // Move existing owner-uploaded photographs into the shared owner/admin
  // collection once, preserving their captions and leaving source files intact.
  if (!workspaceId) return;
  try {
    const existing = await supabase.from(PHOTO_TABLE)
      .select("id,original_name,storage_path,caption")
      .eq("owner_user_id", owner.id).eq("item_key", card.dataset.itemKey);
    if (existing.error) throw existing.error;
    if (!existing.data?.length) return;
    const shared = await supabase.from(SHARED_PHOTO_TABLE)
      .select("id,original_name").eq("workspace_id", workspaceId)
      .eq("item_key", card.dataset.itemKey);
    if (shared.error) throw shared.error;
    const known = new Set((shared.data || []).map(x => x.original_name));
    let moved = false;
    for (const photo of existing.data) {
      if (known.has(photo.original_name)) continue;
      const download = await supabase.storage.from(BUCKET).download(photo.storage_path);
      if (download.error) throw download.error;
      const ext = (photo.storage_path.split(".").pop() || "jpg").toLowerCase();
      const path = workspaceId + "/" + card.dataset.itemKey + "/" + crypto.randomUUID() + "." + ext;
      const up = await supabase.storage.from(SHARED_BUCKET).upload(path, download.data, {
        contentType: ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg",
        upsert: false
      });
      if (up.error) throw up.error;
      const insert = await supabase.from(SHARED_PHOTO_TABLE).insert({
        workspace_id: workspaceId, uploaded_by: owner.id, item_key: card.dataset.itemKey,
        original_name: photo.original_name, storage_path: path, caption: photo.caption || ""
      });
      if (insert.error) {
        await supabase.storage.from(SHARED_BUCKET).remove([path]);
        throw insert.error;
      }
      moved = true;
    }
    if (moved) await loadSharedPhotos(card, workspaceId, owner);
  } catch (e) {
    statusFor(card, "Could not transfer an existing owner photo to shared storage: " + (e.message || "Unknown error"), true);
  }
}
async function loadSharedPhotos(card, workspaceId, owner) {
  const grid = card.querySelector(".shared-user-photo-grid");
  if (!grid) return;
  grid.replaceChildren();
  const q = await supabase.from(SHARED_PHOTO_TABLE)
    .select("id,original_name,storage_path,caption,created_at")
    .eq("workspace_id", workspaceId).eq("item_key", card.dataset.itemKey)
    .order("created_at", { ascending: true });
  if (q.error) throw q.error;
  if (!q.data?.length) {
    const empty = document.createElement("div"); empty.className = "stock-photo-empty";
    empty.textContent = "No owner/admin shared photographs added yet."; grid.append(empty); return;
  }
  for (const photo of q.data) {
    const signed = await supabase.storage.from(SHARED_BUCKET).createSignedUrl(photo.storage_path, 3600);
    if (signed.error) throw signed.error;
    const tile = document.createElement("div"); tile.className = "stock-user-photo shared-user-photo";
    const img = document.createElement("img"); img.src = signed.data.signedUrl;
    img.alt = photo.caption || photo.original_name; img.loading = "lazy"; img.title = "Tap to enlarge";
    img.addEventListener("click", () => window.open(img.src, "_blank", "noopener"));
    const caption = document.createElement("textarea"); caption.rows = 2; caption.maxLength = 500;
    caption.placeholder = "Shared caption — add #pyronix, #honeywell, #orisec, #texecom, #ajax or #common";
    caption.value = photo.caption || "";
    const tagMatch = caption.value.match(/#(pyronix|honeywell|galaxy|orisec|texecom|ajax|common)\b/i);
    const captionText = caption.value.toLowerCase();
    tile.dataset.panelType = tagMatch ? (tagMatch[1].toLowerCase()==="galaxy"?"honeywell":tagMatch[1].toLowerCase()) :
      (/pyronix|enforcer/.test(captionText)?"pyronix":(/honeywell|galaxy|g\\s*2\\s*[- ]?\\s*20|g2[- ]?20/.test(captionText)?"honeywell":(/orisec/.test(captionText)?"orisec":(/texecom/.test(captionText)?"texecom":(/ajax/.test(captionText)?"ajax":"common")))));
    tile.hidden = tile.dataset.panelType !== (window.activeIntruderPhotoFilter || "common");
    caption.addEventListener("input", () => {
      const match = caption.value.match(/#(pyronix|honeywell|galaxy|orisec|texecom|ajax|common)\b/i);
      const captionText = caption.value.toLowerCase();
      tile.dataset.panelType = match ? (match[1].toLowerCase()==="galaxy"?"honeywell":match[1].toLowerCase()) :
        (/pyronix|enforcer/.test(captionText)?"pyronix":(/honeywell|galaxy|g\\s*2\\s*[- ]?\\s*20|g2[- ]?20/.test(captionText)?"honeywell":(/orisec/.test(captionText)?"orisec":(/texecom/.test(captionText)?"texecom":(/ajax/.test(captionText)?"ajax":"common")))));
      if (typeof window.applyIntruderPhotoFilter === "function") window.applyIntruderPhotoFilter();
    });
    const save = button("Save shared caption", async () => {
      try {
        const r = await supabase.from(SHARED_PHOTO_TABLE).update({ caption: caption.value.trim() })
          .eq("id", photo.id).eq("workspace_id", workspaceId);
        if (r.error) throw r.error;
        const match = caption.value.match(/#(pyronix|honeywell|galaxy|orisec|texecom|ajax|common)\b/i);
        const captionText = caption.value.toLowerCase();
        tile.dataset.panelType = match ? (match[1].toLowerCase()==="galaxy"?"honeywell":match[1].toLowerCase()) :
          (/pyronix|enforcer/.test(captionText)?"pyronix":(/honeywell|galaxy|g\\s*2\\s*[- ]?\\s*20|g2[- ]?20/.test(captionText)?"honeywell":(/orisec/.test(captionText)?"orisec":(/texecom/.test(captionText)?"texecom":(/ajax/.test(captionText)?"ajax":"common")))));
        if (typeof window.applyIntruderPhotoFilter === "function") window.applyIntruderPhotoFilter();
        statusFor(card, "Shared caption saved. Hashtag determines the manufacturer menu.");
      } catch (e) { statusFor(card, e.message || "Could not save shared caption.", true); }
    });
    const del = button("Delete shared picture", async () => {
      if (!confirm("Delete this shared picture for the workspace owner and admins?")) return;
      try {
        const row = await supabase.from(SHARED_PHOTO_TABLE).delete().eq("id", photo.id).eq("workspace_id", workspaceId);
        if (row.error) throw row.error;
        const rm = await supabase.storage.from(SHARED_BUCKET).remove([photo.storage_path]);
        if (rm.error) throw rm.error;
        await loadSharedPhotos(card, workspaceId, owner);
        statusFor(card, "Shared picture deleted.");
      } catch (e) { statusFor(card, e.message || "Could not delete shared picture.", true); }
    });
    tile.append(img, caption, save, del); grid.append(tile);
  }
  if (typeof window.applyIntruderPhotoFilter === "function") window.applyIntruderPhotoFilter();
}
function addPrivateSectionPanel(tab, owner) {
  const panel = document.createElement("div");
  panel.className = "panel private-section-manager";
  const heading = document.createElement("h2"); heading.textContent = "My private sections";
  const note = document.createElement("p"); note.className = "small";
  note.textContent = "Only you can see, edit or remove sections you create here. Your personal photographs are private too.";
  const actions = document.createElement("div"); actions.className = "stock-photo-actions";
  const title = document.createElement("input"); title.type = "text"; title.maxLength = 120;
  title.placeholder = "New section heading"; title.setAttribute("aria-label", "New private section heading");
  const description = document.createElement("textarea"); description.rows = 2; description.maxLength = 2000;
  description.placeholder = "Description or wiring notes"; description.setAttribute("aria-label", "New private section description");
  const add = button("Add private section", async () => {
    try {
      const name = title.value.trim();
      if (!name) throw new Error("Enter a heading for your new section.");
      const result = await supabase.from(SECTION_TABLE).insert({
        owner_user_id: owner.id, scope: tab.id, title: name, description: description.value.trim()
      }).select("id,owner_user_id,scope,title,description,created_at").single();
      if (result.error) throw result.error;
      const list = tab.querySelector(".private-section-list");
      const card = makePrivateCard(result.data, owner);
      list.append(card);
      await loadPhotos(card);
      title.value = ""; description.value = "";
      statusFor(card, "Private section created and synced to your account.");
    } catch (e) { statusFor(tab.querySelector(".private-section-list") || tab, e.message || "Could not create private section.", true); }
  });
  actions.append(title, description, add);
  const list = document.createElement("div"); list.className = "stock-item-list private-section-list";
  panel.append(heading, note, actions, list);
  tab.append(panel);
  return list;
}
async function init() {
  const tabs = [...document.querySelectorAll(".tabpanel")];
  try {
    const u = await user();
    // A user can belong to more than one workspace (for example, their own
    // personal workspace and the shared Van Stock Pro workspace). Do not use
    // an unordered limit(1), which can make two teammates read/write different
    // workspace copies of the shared sections. Prefer an admin membership,
    // then an owner membership, then a regular member membership.
    const membership = await supabase.from("workspace_members").select("workspace_id,role")
      .eq("user_id", u.id);
    if (membership.error) throw membership.error;
    const rolePriority = role => role === "admin" ? 0 : role === "owner" ? 1 : 2;
    const selectedMembership = (membership.data || []).slice()
      .sort((a, b) => rolePriority(a.role) - rolePriority(b.role))[0] || null;
    const workspaceId = selectedMembership?.workspace_id || null;
    const canManageShared = Boolean(workspaceId && ["owner", "admin"].includes(selectedMembership.role));
    let overrides = [];
    if (workspaceId) {
      const result = await supabase.from("intruder_stock_shared_section_overrides")
        .select("workspace_id,item_key,scope,title,description,is_removed")
        .eq("workspace_id", workspaceId);
      if (result.error) throw result.error;
      overrides = result.data || [];
    }
    const overrideMap = new Map(overrides.map(x => [x.item_key, x]));
    for (const tab of tabs) {
      const hidden = [];
      tab.querySelectorAll(".photo-grid").forEach(old => {
        const list = document.createElement("div"); list.className = "stock-item-list";
        old.querySelectorAll("figure.photo-card").forEach(fig => {
          const cap = fig.querySelector("figcaption");
          const baseTitle = cap?.querySelector("strong")?.textContent?.trim() || "Reference photograph";
          const baseDesc = cap?.querySelector("span")?.textContent?.trim() || "";
          const sku = (baseDesc.match(/Stock SKUs?:\s*([^.]*)/i) || [])[1];
          const key = tab.id === "stock" ? slug(sku || baseTitle) : slug(tab.id + "-" + (sku || baseTitle));
          const override = overrideMap.get(key);
          if (override?.is_removed) { hidden.push(override); return; }
          const card = makePhotoCard(fig, tab.id || "reference", u, workspaceId, canManageShared, override, selectedMembership?.role === "owner");
          if (card) list.append(card);
        });
        old.replaceWith(list);
      });
      if (canManageShared) addSharedRestorePanel(tab, hidden, u, workspaceId);
      const privateList = addPrivateSectionPanel(tab, u);
      const q = await supabase.from(SECTION_TABLE).select("id,owner_user_id,scope,title,description,created_at")
        .eq("owner_user_id", u.id).eq("scope", tab.id).order("created_at", { ascending: true });
      if (q.error) throw q.error;
      for (const section of q.data || []) {
        const card = makePrivateCard(section, u); privateList.append(card); await loadPhotos(card);
      }
    }
    // Default reference cards use the shared owner/admin gallery above. Do not run the private-photo loader on them: it targets the same photo grid and would clear the shared photographs just loaded. Private sections are loaded individually when they are created or rendered.
    document.querySelectorAll(".tabpanel").forEach(s => {
      const el = s.querySelector(".intruder-photo-status");
      if (el) el.textContent = "Private photographs and sections are synced to your account. Shared sections are managed by workspace owners and admins.";
    });
  } catch (e) {
    document.querySelectorAll(".tabpanel").forEach(s => {
      let el = s.querySelector(".intruder-photo-status");
      if (!el) { el = document.createElement("div"); el.className = "panel small intruder-photo-status"; s.prepend(el); }
      el.textContent = e.message || "Sign in to use private photo storage.";
      el.style.color = "#ff929c";
    });
    document.querySelectorAll(".private-section-manager input,.private-section-manager textarea,.private-section-manager button").forEach(x => x.disabled = true);
  }
}
document.addEventListener("DOMContentLoaded", init);
