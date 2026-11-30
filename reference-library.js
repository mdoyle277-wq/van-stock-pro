import { supabase } from "./cloud-auth.js?v=20261122-cloud-authoritative";
const el = id => document.getElementById(id);
const panel = el("referenceLibraryPanel");
if (panel) {
  const status = el("referenceLibraryStatus");
  const list = el("referenceLibraryList");
  const folderLabel = el("referenceLibraryCurrentFolder");
  const search = el("referenceLibrarySearch");
  const uploadInput = el("referenceLibraryUpload");
  const storageChoice = el("referenceLibraryStorage");
  let session = null;
  let currentFolder = "";
  let localItems = [];
  let cloudItems = [];
  let db = null;
  const BUCKET = "account-reference-library";
  const MAX_BYTES = 20 * 1024 * 1024;

  function say(message, kind) {
    status.textContent = message;
    status.dataset.kind = kind || "info";
  }
  function safeName(value) {
    return String(value || "document").replace(/[\\\/]/g, "-").replace(/[^a-zA-Z0-9._() -]/g, "_").slice(0, 140);
  }
  function openDb(userId) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("vsp-reference-library-" + userId, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains("items")) database.createObjectStore("items", { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  function store(mode, item) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("items", mode);
      const req = tx.objectStore("items")[mode === "readonly" ? "getAll" : "put"](item);
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Local file storage failed"));
    });
  }
  function removeLocal(id) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("items", "readwrite");
      tx.objectStore("items").delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }
  function relativeFolder() {
    return currentFolder;
  }
  function parentFolder(path) {
    const parts = path.split("/").filter(Boolean);
    parts.pop();
    return parts.join("/");
  }
  function isInCurrentFolder(path) {
    return String(path || "") === currentFolder;
  }
  // Match legacy local/cloud records that were created with different IDs.
  // Only merge an exact one-to-one filename/folder/type/size match; ambiguous
  // matches remain separate so genuinely different documents are never hidden.
  function documentMatchKey(item) {
    return JSON.stringify([
      item.item_type || "file",
      String(item.folder_path || "").toLowerCase(),
      String(item.original_name || "").trim().toLowerCase(),
      String(item.mime_type || "").toLowerCase(),
      Number(item.file_size || item.blob?.size || 0)
    ]);
  }
  function cloudMatchForLocal(item) {
    const exact = cloudItems.find(cloud => cloud.id === item.id);
    if (exact) return exact;
    const key = documentMatchKey(item);
    const localMatches = localItems.filter(local => documentMatchKey(local) === key);
    const cloudMatches = cloudItems.filter(cloud => documentMatchKey(cloud) === key);
    return localMatches.length === 1 && cloudMatches.length === 1 ? cloudMatches[0] : null;
  }
  function mergedItems() {
    const result = [];
    const usedCloudIds = new Set();
    for (const local of localItems) {
      const cloud = cloudMatchForLocal(local);
      if (cloud) usedCloudIds.add(cloud.id);
      result.push({
        ...local,
        ...(cloud || {}),
        id: local.id,
        localId: local.id,
        cloudId: cloud?.id || null,
        localRecord: local,
        cloudRecord: cloud || null,
        local: true,
        cloud: !!cloud,
        blob: local.blob
      });
    }
    for (const cloud of cloudItems) {
      if (usedCloudIds.has(cloud.id)) continue;
      result.push({
        ...cloud,
        id: cloud.id,
        localId: null,
        cloudId: cloud.id,
        localRecord: null,
        cloudRecord: cloud,
        local: false,
        cloud: true
      });
    }
    return result.filter(item => isInCurrentFolder(item.folder_path))
      .filter(item => !search.value || item.original_name.toLowerCase().includes(search.value.toLowerCase()))
      .sort((a,b) => (a.item_type === b.item_type ? a.original_name.localeCompare(b.original_name) : a.item_type === "folder" ? -1 : 1));
  }
  function makeButton(label, action, className) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className || "secondary smallbtn";
    button.textContent = label;
    button.addEventListener("click", action);
    return button;
  }
  const backupAllButton = makeButton("Back up all local files", () => {
    void backupAllLocal();
  }, "secondary smallbtn");
  backupAllButton.id = "referenceLibraryBackupAll";
  const referenceToolbar = storageChoice?.closest(".reference-library-toolbar");
  if (referenceToolbar) referenceToolbar.append(backupAllButton);

  function updateBackupAllButton() {
    const count = localItems.filter(item =>
      item.item_type === "file" && !cloudMatchForLocal(item)
    ).length;
    backupAllButton.textContent = count ? "☁ Back up all local files (" + count + ")" : "✓ All local files backed up";
    backupAllButton.disabled = count === 0;
    backupAllButton.title = count
      ? "Back up " + count + " local-only document(s) to this account's private cloud library"
      : "There are no local-only documents waiting for backup";
  }
  function render() {
    if (!session) return;
    updateBackupAllButton();
    folderLabel.textContent = currentFolder ? " / " + currentFolder.replace(/\//g, " / ") : " / All references";
    list.replaceChildren();
    const items = mergedItems();
    if (currentFolder) {
      const up = document.createElement("div");
      up.className = "reference-library-row";
      up.append(makeButton("← Back", () => { currentFolder = parentFolder(currentFolder); render(); }));
      list.append(up);
    }
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "No references here yet. Add a folder or upload a document.";
      list.append(empty);
      return;
    }
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "reference-library-row";
      const details = document.createElement("div");
      details.className = "reference-library-details";
      const name = document.createElement("strong");
      name.textContent = (item.item_type === "folder" ? "📁 " : (item.mime_type === "application/pdf" ? "📕 " : "📄 ")) + item.original_name;
      const meta = document.createElement("small");
      const labels = [];
      if (item.item_type === "folder") labels.push("Folder");
      else {
        labels.push(formatBytes(item.file_size || item.blob?.size || 0));
        if (item.local) labels.push("Local copy");
        if (item.cloud) labels.push("Cloud backup");
        if (!item.local && !item.cloud) labels.push("Status unavailable");
      }
      meta.textContent = labels.join(" · ");
      details.append(name, meta);
      const actions = document.createElement("div");
      actions.className = "reference-library-actions";
      if (item.item_type === "folder") {
        actions.append(makeButton("Open", () => { currentFolder = [currentFolder, item.original_name].filter(Boolean).join("/"); render(); }));
      } else {
        actions.append(makeButton("Open", () => openItem(item)));
        if (item.local && !item.cloud) actions.append(makeButton("Back up", () => backupItem(item)));
        if (item.cloud && !item.local) actions.append(makeButton("Save offline", () => saveOffline(item)));
      }
      actions.append(makeButton("Rename", () => renameItem(item)));
      actions.append(makeButton("Delete", () => deleteItem(item), "danger smallbtn"));
      row.append(details, actions);
      list.append(row);
    }
  }
  function formatBytes(bytes) {
    if (!bytes) return "0 B";
    const units = ["B","KB","MB","GB"];
    const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 3);
    return (bytes / Math.pow(1024,index)).toFixed(index ? 1 : 0) + " " + units[index];
  }
  async function refresh() {
    if (!session?.user?.id) return;
    localItems = await store("readonly");
    const { data, error } = await supabase.from("reference_library_items")
      .select("id,owner_user_id,item_type,original_name,folder_path,mime_type,file_size,storage_path,created_at,updated_at")
      .eq("owner_user_id", session.user.id)
      .order("item_type", { ascending: true }).order("original_name", { ascending: true });
    if (error) throw error;
    cloudItems = data || [];
    render();
  }
  async function addFolder() {
    const name = prompt("Folder name");
    if (!name || !name.trim()) return;
    const clean = safeName(name.trim());
    if (clean.includes("/")) { say("Folder names cannot contain a slash.", "error"); return; }
    const path = [currentFolder, clean].filter(Boolean).join("/");
    if (localItems.some(item => item.item_type === "folder" && item.folder_path === currentFolder && item.original_name.toLowerCase() === clean.toLowerCase())) {
      say("That folder already exists.", "error"); return;
    }
    const folder = { id: crypto.randomUUID(), user_id: session.user.id, item_type: "folder", original_name: clean, folder_path: currentFolder, mime_type: "", file_size: 0, storage_mode: storageChoice.value === "cloud" ? "both" : "local", created_at: new Date().toISOString() };
    await store("readwrite", folder);
    if (storageChoice.value === "cloud") {
      const { error } = await supabase.from("reference_library_items").insert({ id: folder.id, owner_user_id: session.user.id, item_type: "folder", original_name: clean, folder_path: currentFolder, mime_type: "", file_size: 0, storage_path: null });
      if (error) throw error;
      say("Folder created and backed up to your account.", "success");
    } else { say("Folder created on this device only.", "success"); }
    await refresh();
  }
  async function uploadFile(file) {
    if (!file) return;
    if (file.size > MAX_BYTES) { say("This file is over the 20 MB limit.", "error"); return; }
    const id = crypto.randomUUID();
    const local = { id, user_id: session.user.id, item_type: "file", original_name: file.name, folder_path: relativeFolder(), mime_type: file.type || "application/octet-stream", file_size: file.size, blob: file, storage_mode: "local", created_at: new Date().toISOString() };
    if (storageChoice.value === "cloud") {
      await store("readwrite", local);
      await uploadLocalToCloud(local);
    } else {
      await store("readwrite", local);
      say("Saved locally on this device. It is not backed up to the cloud.", "success");
    }
    await refresh();
  }
  async function uploadLocalToCloud(item) {
    await ensureCloudFolders(item.folder_path || "");
    const path = session.user.id + "/" + item.id + "/" + safeName(item.original_name);
    const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, item.blob, {
      contentType: item.mime_type || "application/octet-stream",
      upsert: false
    });
    if (uploadError) throw uploadError;
    const record = {
      id: item.id,
      owner_user_id: session.user.id,
      item_type: "file",
      original_name: item.original_name,
      folder_path: item.folder_path || "",
      mime_type: item.mime_type || "application/octet-stream",
      file_size: item.file_size || item.blob.size,
      storage_path: path
    };
    const { error } = await supabase.from("reference_library_items").insert(record);
    if (error) {
      await supabase.storage.from(BUCKET).remove([path]);
      throw error;
    }
    await store("readwrite", { ...item, storage_mode: "both" });
    say("Cloud backup complete. A local copy is also kept on this device.", "success");
  }
  async function ensureCloudFolders(path) {
    const parts = String(path || "").split("/").filter(Boolean);
    let parent = "";
    for (const part of parts) {
      const existing = cloudItems.find(x => x.item_type === "folder" && x.folder_path === parent && x.original_name === part);
      if (!existing) {
        const localFolder = localItems.find(x => x.item_type === "folder" && x.folder_path === parent && x.original_name === part);
        const id = localFolder?.id || crypto.randomUUID();
        const { error } = await supabase.from("reference_library_items").insert({
          id, owner_user_id: session.user.id, item_type: "folder",
          original_name: part, folder_path: parent, mime_type: "", file_size: 0, storage_path: null
        });
        if (error && !/duplicate key/i.test(error.message || "")) throw error;
        if (localFolder) await store("readwrite", { ...localFolder, storage_mode: "both" });
      }
      parent = [parent, part].filter(Boolean).join("/");
    }
  }
  async function backupItem(item) {
    try {
      say("Backing up " + item.original_name + "…");
      await uploadLocalToCloud(item);
      await refresh();
    } catch (error) { say("Backup failed: " + (error.message || "Unknown error"), "error"); }
  }
  async function backupAllLocal() {
    if (!session?.user?.id) {
      say("Sign in before backing up reference files.", "error");
      return;
    }
    try {
      const snapshot = await store("readonly");
      const files = snapshot.filter(item =>
        item.item_type === "file" && !cloudMatchForLocal(item)
      );
      const folders = snapshot.filter(item =>
        item.item_type === "folder" && !cloudMatchForLocal(item)
      );
      if (!files.length) {
        say("There are no local-only documents waiting for cloud backup.", "success");
        return;
      }
      const totalBytes = files.reduce((sum, item) => sum + Number(item.file_size || item.blob?.size || 0), 0);
      if (!confirm(
        "Back up " + files.length + " local document(s) (" + formatBytes(totalBytes) +
        ") to your private cloud library?\n\nYour local copies will remain on this device. " +
        "Only your signed-in account will be able to access the cloud copies."
      )) return;

      let completed = 0;
      const failures = [];
      say("Preparing your private cloud backup…");
      // Back up folder records first, including empty folders, without moving or deleting local data.
      folders.sort((a, b) => String(a.folder_path || "").split("/").length - String(b.folder_path || "").split("/").length);
      for (const folder of folders) {
        try {
          const { error } = await supabase.from("reference_library_items").insert({
            id: folder.id,
            owner_user_id: session.user.id,
            item_type: "folder",
            original_name: folder.original_name,
            folder_path: folder.folder_path || "",
            mime_type: "",
            file_size: 0,
            storage_path: null
          });
          if (error && !/duplicate key/i.test(error.message || "")) throw error;
          await store("readwrite", { ...folder, storage_mode: "both" });
        } catch (error) {
          failures.push(folder.original_name + ": " + (error.message || "Folder backup failed"));
        }
      }

      for (let index = 0; index < files.length; index++) {
        const item = files[index];
        try {
          if (!(item.blob instanceof Blob)) throw new Error("Local file data is unavailable on this device");
          say("Backing up " + (index + 1) + " of " + files.length + ": " + item.original_name);
          await uploadLocalToCloud(item);
          completed++;
        } catch (error) {
          failures.push(item.original_name + ": " + (error.message || "Backup failed"));
        }
      }
      await refresh();
      if (failures.length) {
        say("Backup finished: " + completed + " of " + files.length +
          " documents backed up. " + failures.length + " need attention. First issue: " +
          failures[0], "error");
      } else {
        say("Cloud backup complete: " + completed + " document(s) backed up. Local copies are still on this device.", "success");
      }
    } catch (error) {
      say("Cloud backup could not start: " + (error.message || "Unknown error"), "error");
    }
  }
  async function saveOffline(item) {
    try {
      say("Downloading " + item.original_name + "…");
      const { data, error } = await supabase.storage.from(BUCKET).download(item.storage_path);
      if (error) throw error;
      await store("readwrite", { id: item.id, user_id: session.user.id, item_type: "file", original_name: item.original_name, folder_path: item.folder_path || "", mime_type: item.mime_type, file_size: item.file_size, blob: data, storage_mode: "both", created_at: item.created_at });
      say("A local offline copy has been saved.", "success");
      await refresh();
    } catch (error) { say("Download failed: " + (error.message || "Unknown error"), "error"); }
  }
  const privateViewer = el("privateReferenceViewer");
  const privateViewerTitle = el("privateReferenceViewerTitle");
  const privateViewerFrame = el("privateReferenceViewerFrame");
  const privatePdfPages = el("privateReferencePdfPages");
  const privateImageWrap = el("privateReferenceImageWrap");
  const privateImage = el("privateReferenceImage");
  const privateViewerNotice = el("privateReferenceViewerNotice");
  let privateViewerUrl = null;
  let privateViewerBlob = null;
  let privateViewerFileName = "reference";
  let privateViewerMime = "";
  let privatePdfJsPromise = null;
  function shareFileType(blob, fileName, mimeType) {
    const name = String(fileName || "reference");
    const known = mimeType || blob.type || "";
    const pdf = /^application\/pdf$/i.test(known) || /\.pdf$/i.test(name);
    const type = pdf ? "application/pdf" :
      known && known !== "application/octet-stream" ? known :
      /\.(png)$/i.test(name) ? "image/png" :
      /\.(jpe?g)$/i.test(name) ? "image/jpeg" :
      /\.(txt)$/i.test(name) ? "text/plain" : "application/octet-stream";
    const safeName = pdf && !/\.pdf$/i.test(name) ? name + ".pdf" : name;
    return { type, name: safeName };
  }
  async function shareReferenceFile(blob, fileName, mimeType, report) {
    const info = shareFileType(blob, fileName, mimeType);
    if (!navigator.share) {
      report("This browser does not provide Android file sharing. Open Van Stock Pro in Chrome and try Share again.", "error");
      return;
    }
    try {
      // Build the File synchronously and invoke navigator.share before any
      // await. Chrome for Android requires the native share call to retain
      // the transient user activation from the Share button tap.
      const file = new File([blob], info.name, {
        type: info.type,
        lastModified: Date.now()
      });
      if (typeof navigator.canShare === "function" && !navigator.canShare({ files: [file] })) {
        report("This browser cannot attach files to Android sharing. Open Van Stock Pro in Chrome (not the installed app shortcut) and try again.", "error");
        return;
      }
      await navigator.share({ files: [file] });
      report("Android share menu opened.", "success");
    } catch (error) {
      if (error.name !== "AbortError") {
        const policy = document.permissionsPolicy || document.featurePolicy;
        const webShareAllowed = policy && typeof policy.allowsFeature === "function"
          ? policy.allowsFeature("web-share") : null;
        const context = !window.isSecureContext ? " Page is not in a secure context." :
          window.top !== window.self ? " Page is embedded in a frame." :
          webShareAllowed === false ? " The browser permission policy blocks web-share." : "";
        report("Android sharing failed (" + (error.name || "Error") + "): " +
          (error.message || "Unknown sharing error") + "." + context, "error");
      }
    }
  }
  el("privateReferenceViewerShare")?.addEventListener("click", () => {
    if (!privateViewerBlob) { say("Share could not start: the document data is not loaded. Close and reopen the file.", "error"); return; }
    // Do not update the status or await anything before navigator.share().
    // Chrome for Android can revoke the tap's transient user activation if
    // any asynchronous work runs first.
    void shareReferenceFile(privateViewerBlob, privateViewerFileName, privateViewerMime, say)
      .catch(error => say("Share failed (" + (error.name || "Error") + "): " + (error.message || "Unknown error"), "error"));
  });
  function closePrivateViewer() {
    privateViewer.hidden = true;
    privateViewerBlob = null;
    privateViewerFrame.removeAttribute("src");
    privateViewerFrame.hidden = false;
    privatePdfPages.hidden = true;
    privatePdfPages.replaceChildren();
    privateImageWrap.hidden = true;
    privateImage.removeAttribute("src");
    if (privateViewerUrl) URL.revokeObjectURL(privateViewerUrl);
    privateViewerUrl = null;
  }
  el("privateReferenceViewerClose")?.addEventListener("click", closePrivateViewer);
  privateViewer?.addEventListener("click", event => { if (event.target === privateViewer) closePrivateViewer(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && privateViewer && !privateViewer.hidden) closePrivateViewer(); });
  async function renderPrivatePdf(blob) {
    if (!privatePdfJsPromise) privatePdfJsPromise = import("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.min.mjs").then(pdfjs => {
      pdfjs.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.worker.min.mjs";
      return pdfjs;
    });
    const pdfjs = await privatePdfJsPromise;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const pdf = await pdfjs.getDocument({ data: bytes }).promise;
    privatePdfPages.replaceChildren();
    const availableWidth = Math.max(240, privatePdfPages.clientWidth - 20);
    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
      const page = await pdf.getPage(pageNo);
      const base = page.getViewport({ scale: 1 });
      const scale = availableWidth / base.width;
      const viewport = page.getViewport({ scale });
      const outputScale = Math.min(window.devicePixelRatio || 1, 2);
      const canvas = document.createElement("canvas");
      canvas.className = "shared-reference-pdf-page";
      canvas.width = Math.floor(viewport.width * outputScale);
      canvas.height = Math.floor(viewport.height * outputScale);
      canvas.style.width = Math.floor(viewport.width) + "px";
      canvas.style.height = Math.floor(viewport.height) + "px";
      privatePdfPages.append(canvas);
      await page.render({ canvasContext: canvas.getContext("2d", { alpha: false }), viewport, transform: outputScale === 1 ? null : [outputScale, 0, 0, outputScale, 0, 0] }).promise;
    }
  }
  async function openItem(item) {
    try {
      say("Opening " + item.original_name + "…");
      let blob = item.blob;
      if (!blob) {
        const { data, error } = await supabase.storage.from(BUCKET).download(item.storage_path);
        if (error) throw error;
        blob = data;
      }
      if (!(blob instanceof Blob)) throw new Error("The saved document data could not be read. Refresh the library and try again.");
      if (privateViewerUrl) URL.revokeObjectURL(privateViewerUrl);
      privateViewerUrl = URL.createObjectURL(blob);
      privateViewerBlob = blob;
      privateViewerFileName = item.original_name || "reference";
      privateViewerMime = item.mime_type || blob.type || "";
      privateViewerTitle.textContent = item.original_name;
      const header = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
      const hasPdfSignature = header.length === 5 && header[0] === 0x25 && header[1] === 0x50 && header[2] === 0x44 && header[3] === 0x46 && header[4] === 0x2d;
      const isPdf = hasPdfSignature || /^application\/pdf$/i.test(item.mime_type || "") || /\.pdf$/i.test(item.original_name || "");
      const isImage = /^image\//i.test(item.mime_type || "") || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(item.original_name || "");
      const isText = /^text\//i.test(item.mime_type || "") || /\.(txt|csv)$/i.test(item.original_name || "");
      privateViewerNotice.hidden = true;
      privateViewer.hidden = false;
      if (isPdf) {
        privateViewerFrame.hidden = true;
        privateImageWrap.hidden = true;
        privateImage.removeAttribute("src");
        privatePdfPages.hidden = false;
        await renderPrivatePdf(blob);
      } else if (isImage) {
        privateViewerFrame.hidden = true;
        privatePdfPages.hidden = true;
        privatePdfPages.replaceChildren();
        privateImageWrap.hidden = false;
        privateImage.src = privateViewerUrl;
        privateImage.alt = item.original_name || "Reference image";
      } else if (isText) {
        privatePdfPages.hidden = true;
        privatePdfPages.replaceChildren();
        privateImageWrap.hidden = true;
        privateImage.removeAttribute("src");
        privateViewerFrame.hidden = false;
        privateViewerFrame.src = privateViewerUrl;
      } else {
        const link = document.createElement("a");
        link.href = privateViewerUrl;
        link.download = item.original_name;
        document.body.append(link);
        link.click();
        link.remove();
        window.setTimeout(closePrivateViewer, 1000);
        say("This file type cannot be previewed here, so its download has started.", "info");
        return;
      }
      say("Reference opened.", "success");
    } catch (error) {
      privateViewerNotice.hidden = false;
      privateViewerNotice.textContent = "Could not preview this file: " + (error.message || "Unknown error");
      say("Could not open file: " + (error.message || "Unknown error"), "error");
    }
  }
  async function renameItem(item) {
    const name = prompt("New name", item.original_name);
    if (!name || !name.trim() || name.trim() === item.original_name) return;
    const clean = safeName(name.trim());
    try {
      if (item.cloud) {
        const { error } = await supabase.from("reference_library_items")
          .update({ original_name: clean, updated_at: new Date().toISOString() })
          .eq("id", item.cloudId || item.id).eq("owner_user_id", session.user.id);
        if (error) throw error;
      }
      const local = localItems.find(x => x.id === (item.localId || item.id));
      if (local) await store("readwrite", { ...local, original_name: clean });
      say("Renamed.", "success");
      await refresh();
    } catch (error) { say("Rename failed: " + (error.message || "Unknown error"), "error"); }
  }
  async function deleteItem(item) {
    if (!confirm("Delete " + item.original_name + "? This cannot be undone.")) return;
    try {
      if (item.item_type === "folder") {
        const folderPath = [item.folder_path, item.original_name].filter(Boolean).join("/");
        const hasChildren = [...localItems, ...cloudItems].some(child => child.id !== item.id && child.folder_path === folderPath);
        if (hasChildren) throw new Error("This folder is not empty. Move or delete its contents first.");
      }
      if (item.cloud) {
        if (item.item_type === "file" && item.storage_path) {
          const { error: storageError } = await supabase.storage.from(BUCKET).remove([item.storage_path]);
          if (storageError) throw storageError;
        }
        const { error } = await supabase.from("reference_library_items").delete()
          .eq("id", item.cloudId || item.id).eq("owner_user_id", session.user.id);
        if (error) throw error;
      }
      if (item.local) await removeLocal(item.localId || item.id);
      say("Deleted.", "success");
      await refresh();
    } catch (error) { say("Delete failed: " + (error.message || "Unknown error"), "error"); }
  }
  async function loadSession(nextSession) {
    // Hide immediately on an account/session change, before any async work.
    // Do not hide again after awaiting IndexedDB: the user may have opened
    // the panel while account initialisation was still completing.
    panel.hidden = true;
    const nextId = nextSession?.user?.id || null;
    const oldId = session?.user?.id || null;
    session = nextSession;
    if (!nextId) {
      db?.close(); db = null; localItems = []; cloudItems = [];
      panel.hidden = true;
      say("Sign in to use your private reference library.", "info");
      list.replaceChildren();
      return;
    }
    if (oldId !== nextId) {
      db?.close();
      db = await openDb(nextId);
      currentFolder = "";
    }
    try { await refresh(); say("Private library ready for " + (session.user.email || "this account") + ".", "success"); }
    catch (error) { say("Library could not load: " + (error.message || "Unknown error"), "error"); }
  }
  el("referenceLibraryOpenTop")?.addEventListener("click", () => { panel.hidden = false; panel.scrollIntoView({ behavior: "smooth", block: "start" }); });
  el("referenceLibraryClose")?.addEventListener("click", () => { panel.hidden = true; });
  el("sharedReferenceLibraryOpenTop")?.addEventListener("click", () => { sharedPanel.hidden = false; sharedPanel.scrollIntoView({ behavior: "smooth", block: "start" }); });
  el("sharedReferenceLibraryClose")?.addEventListener("click", () => { const libraryPanel = document.getElementById("referenceLibraryPanel"); if (libraryPanel) libraryPanel.hidden = true; });
  el("referenceLibraryAddFolder").addEventListener("click", () => addFolder().catch(error => say(error.message, "error")));
  el("referenceLibraryUploadButton").addEventListener("click", () => uploadInput.click());
  uploadInput.addEventListener("change", async () => {
    const file = uploadInput.files?.[0];
    uploadInput.value = "";
    try { await uploadFile(file); } catch (error) { say("Upload failed: " + (error.message || "Unknown error"), "error"); }
  });
  search.addEventListener("input", render);
  el("referenceLibraryRefresh").addEventListener("click", () => refresh().then(() => say("Library refreshed.", "success")).catch(error => say(error.message, "error")));
  el("referenceLibraryHome").addEventListener("click", () => { currentFolder = ""; render(); });
  // Use the shared Supabase client's INITIAL_SESSION/auth events as the single
  // source of truth. A second getSession() here can resolve with a stale null
  // session after INITIAL_SESSION has already supplied the signed-in user.
  // That race incorrectly resets both reference libraries to signed-out.
  supabase.auth.onAuthStateChange((_event, nextSession) => { void loadSession(nextSession); });
}


// Company-wide Owner/Admin reference library. This is separate from private
// account libraries: all authenticated accounts can read; only Owner/Admin
// workspace members can create, rename or delete shared content.
const sharedPanel = document.getElementById("sharedReferenceLibraryPanel");
if (sharedPanel) {
  const sharedList = document.getElementById("sharedReferenceLibraryList");
  const sharedStatus = document.getElementById("sharedReferenceLibraryStatus");
  const sharedSearch = document.getElementById("sharedReferenceLibrarySearch");
  const sharedFolderLabel = document.getElementById("sharedReferenceLibraryCurrentFolder");
  const sharedAdminTools = document.getElementById("sharedReferenceLibraryAdminTools");
  const sharedUploadInput = document.getElementById("sharedReferenceLibraryUpload");
  const SHARED_BUCKET = "shared-reference-library";
  const SHARED_MAX_BYTES = 20 * 1024 * 1024;
  let sharedSession = null;
  let sharedCanManage = false;
  let sharedCurrentFolder = "";
  let sharedItems = [];

  function sharedSay(message, kind = "info") {
    sharedStatus.textContent = message;
    sharedStatus.dataset.kind = kind;
  }
  function sharedShareFileType(blob, fileName, mimeType) {
    const name = String(fileName || "reference");
    const known = mimeType || blob.type || "";
    const pdf = /^application\/pdf$/i.test(known) || /\.pdf$/i.test(name);
    const type = pdf ? "application/pdf" :
      known && known !== "application/octet-stream" ? known :
      /\.(png)$/i.test(name) ? "image/png" :
      /\.(jpe?g)$/i.test(name) ? "image/jpeg" :
      /\.(txt)$/i.test(name) ? "text/plain" : "application/octet-stream";
    return { type, name: pdf && !/\.pdf$/i.test(name) ? name + ".pdf" : name };
  }
  function sharedSafeName(value) {
    return String(value || "document").replace(/[\/]/g, "-")
      .replace(/[^a-zA-Z0-9._() -]/g, "_").slice(0, 140);
  }
  function sharedParent(path) {
    const parts = String(path || "").split("/").filter(Boolean);
    parts.pop();
    return parts.join("/");
  }
  function sharedBytes(bytes) {
    if (!bytes) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    const n = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 3);
    return (bytes / Math.pow(1024, n)).toFixed(n ? 1 : 0) + " " + units[n];
  }
  function sharedButton(label, action, className = "secondary smallbtn") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    button.addEventListener("click", action);
    return button;
  }
  async function sharedRefresh() {
    if (!sharedSession?.user?.id) return;
    const { data, error } = await supabase.from("shared_reference_library_items")
      .select("id,item_type,original_name,folder_path,mime_type,file_size,storage_path,created_by,created_at,updated_at")
      .order("item_type", { ascending: true }).order("original_name", { ascending: true });
    if (error) throw error;
    sharedItems = data || [];
    sharedRender();
  }
  function sharedRender() {
    if (!sharedSession?.user?.id) return;
    sharedFolderLabel.textContent = sharedCurrentFolder
      ? " / " + sharedCurrentFolder.split("/").join(" / ")
      : " / All shared references";
    sharedList.replaceChildren();
    sharedList.classList.toggle("shared-member-list", !sharedCanManage);
    const items = sharedItems.filter(item => item.folder_path === sharedCurrentFolder)
      .filter(item => !sharedSearch.value || item.original_name.toLowerCase().includes(sharedSearch.value.toLowerCase()));
    if (sharedCurrentFolder) {
      const backRow = document.createElement("div");
      backRow.className = "reference-library-row";
      backRow.append(sharedButton("← Back", () => {
        sharedCurrentFolder = sharedParent(sharedCurrentFolder);
        sharedRender();
      }));
      sharedList.append(backRow);
    }
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = sharedCanManage
        ? "No shared references here yet. Add a folder or upload a file."
        : "No shared references in this folder yet.";
      sharedList.append(empty);
      return;
    }
    for (const item of items) {
      if (!sharedCanManage) {
        const memberRow = document.createElement("div");
        memberRow.className = "shared-member-item";
        const tile = sharedButton(item.original_name, () => {
          if (item.item_type === "folder") {
            sharedCurrentFolder = [sharedCurrentFolder, item.original_name].filter(Boolean).join("/");
            sharedRender();
          } else {
            sharedOpen(item);
          }
        }, "shared-member-tile");
        if (item.item_type === "folder") tile.textContent = "📁  " + item.original_name;
        memberRow.append(tile);
        sharedList.append(memberRow);
        continue;
      }
      // Owner/Admin management layout remains unchanged.
      const row = document.createElement("div");
      row.className = "reference-library-row";
      const details = document.createElement("div");
      details.className = "reference-library-details";
      const name = document.createElement("strong");
      name.textContent = (item.item_type === "folder" ? "📁 " : item.mime_type === "application/pdf" ? "📕 " : "📄 ") + item.original_name;
      const meta = document.createElement("small");
      meta.textContent = item.item_type === "folder" ? "Shared folder" : sharedBytes(item.file_size) + " · Available to all accounts";
      details.append(name, meta);
      const actions = document.createElement("div");
      actions.className = "reference-library-actions";
      if (item.item_type === "folder") {
        actions.append(sharedButton("Open", () => {
          sharedCurrentFolder = [sharedCurrentFolder, item.original_name].filter(Boolean).join("/");
          sharedRender();
        }));
      } else {
        actions.append(sharedButton("View", () => sharedOpen(item)));
        // Download remains available only in this Owner/Admin management branch.
        if (sharedCanManage) actions.append(sharedButton("Download", () => sharedDownload(item)));
      }
      actions.append(sharedButton("Rename", () => sharedRename(item)));
      actions.append(sharedButton("Delete", () => sharedDelete(item), "danger smallbtn"));
      row.append(details, actions);
      sharedList.append(row);
    }
  }
  async function sharedAddFolder() {
    const name = prompt("New shared folder name");
    if (!name || !name.trim()) return;
    const clean = sharedSafeName(name.trim());
    if (clean.includes("/")) throw new Error("Folder names cannot contain a slash.");
    if (sharedItems.some(item => item.item_type === "folder" && item.folder_path === sharedCurrentFolder && item.original_name.toLowerCase() === clean.toLowerCase())) {
      throw new Error("That shared folder already exists.");
    }
    const { error } = await supabase.from("shared_reference_library_items").insert({
      id: crypto.randomUUID(), item_type: "folder", original_name: clean,
      folder_path: sharedCurrentFolder, mime_type: "", file_size: 0,
      storage_path: null, created_by: sharedSession.user.id
    });
    if (error) throw error;
    sharedSay("Shared folder created. All signed-in accounts can see it.", "success");
    await sharedRefresh();
  }
  async function sharedUpload(file) {
    if (!file) return;
    if (file.size > SHARED_MAX_BYTES) throw new Error("This file is over the 20 MB limit.");
    const id = crypto.randomUUID();
    const path = "shared/" + id + "/" + sharedSafeName(file.name);
    const { error: uploadError } = await supabase.storage.from(SHARED_BUCKET).upload(path, file, {
      contentType: file.type || "application/octet-stream", upsert: false
    });
    if (uploadError) throw uploadError;
    const { error } = await supabase.from("shared_reference_library_items").insert({
      id, item_type: "file", original_name: file.name, folder_path: sharedCurrentFolder,
      mime_type: file.type || "application/octet-stream", file_size: file.size,
      storage_path: path, created_by: sharedSession.user.id
    });
    if (error) {
      await supabase.storage.from(SHARED_BUCKET).remove([path]);
      throw error;
    }
    sharedSay("Shared file uploaded. It is now visible to every signed-in account.", "success");
    await sharedRefresh();
  }
  async function sharedGetBlob(item) {
    const { data, error } = await supabase.storage.from(SHARED_BUCKET).download(item.storage_path);
    if (error) throw error;
    return data;
  }
  const sharedViewer = document.getElementById("sharedReferenceViewer");
  const sharedViewerFrame = document.getElementById("sharedReferenceViewerFrame");
  const sharedPdfPages = document.getElementById("sharedReferencePdfPages");
  const sharedImageWrap = document.getElementById("sharedReferenceImageWrap");
  const sharedImage = document.getElementById("sharedReferenceImage");
  const sharedViewerTitle = document.getElementById("sharedReferenceViewerTitle");
  let sharedPdfJsPromise = null;
  async function sharedRenderPdf(blob) {
    if (!sharedPdfJsPromise) sharedPdfJsPromise = import("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.min.mjs").then(pdfjs => {
      pdfjs.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.worker.min.mjs";
      return pdfjs;
    });
    const pdfjs = await sharedPdfJsPromise;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const pdf = await pdfjs.getDocument({ data: bytes }).promise;
    sharedPdfPages.replaceChildren();
    const availableWidth = Math.max(240, sharedPdfPages.clientWidth - 20);
    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
      const page = await pdf.getPage(pageNo);
      const base = page.getViewport({ scale: 1 });
      const scale = availableWidth / base.width;
      const viewport = page.getViewport({ scale });
      const outputScale = Math.min(window.devicePixelRatio || 1, 2);
      const canvas = document.createElement("canvas");
      canvas.className = "shared-reference-pdf-page";
      canvas.width = Math.floor(viewport.width * outputScale);
      canvas.height = Math.floor(viewport.height * outputScale);
      canvas.style.width = Math.floor(viewport.width) + "px";
      canvas.style.height = Math.floor(viewport.height) + "px";
      sharedPdfPages.append(canvas);
      const context = canvas.getContext("2d", { alpha: false });
      await page.render({ canvasContext: context, viewport, transform: outputScale === 1 ? null : [outputScale, 0, 0, outputScale, 0, 0] }).promise;
    }
  }
  const sharedViewerNotice = document.getElementById("sharedReferenceViewerNotice");
  let sharedViewerUrl = null;
  let sharedViewerBlob = null;
  let sharedViewerFileName = "reference";
  let sharedViewerMime = "";
  // Shared viewer has its own scoped share handler. The private viewer's
  // helper is inside a separate block and is not visible here.
  function sharedShareFileType(blob, fileName, mimeType) {
    const name = String(fileName || "reference");
    const known = mimeType || blob.type || "";
    const pdf = /^application\/pdf$/i.test(known) || /\.pdf$/i.test(name);
    const type = pdf ? "application/pdf" :
      known && known !== "application/octet-stream" ? known :
      /\.(png)$/i.test(name) ? "image/png" :
      /\.(jpe?g)$/i.test(name) ? "image/jpeg" :
      /\.(txt)$/i.test(name) ? "text/plain" : "application/octet-stream";
    return { type, name: pdf && !/\.pdf$/i.test(name) ? name + ".pdf" : name };
  }
  async function sharedShareReferenceFile(blob, fileName, mimeType) {
    const info = sharedShareFileType(blob, fileName, mimeType);
    if (!navigator.share) {
      sharedSay("This browser does not provide Android file sharing. Open Van Stock Pro in Chrome and try Share again.", "error");
      return;
    }
    try {
      // Construct the File and invoke the native share sheet directly in the
      // click handler's user activation; do not await anything beforehand.
      const file = new File([blob], info.name, { type: info.type, lastModified: Date.now() });
      if (typeof navigator.canShare === "function" && !navigator.canShare({ files: [file] })) {
        sharedSay("This browser cannot attach files to Android sharing. Open Van Stock Pro in Chrome and try again.", "error");
        return;
      }
      await navigator.share({ files: [file] });
      sharedSay("Android share menu opened.", "success");
    } catch (error) {
      if (error.name !== "AbortError") {
        const policy = document.permissionsPolicy || document.featurePolicy;
        const allowed = policy && typeof policy.allowsFeature === "function" ? policy.allowsFeature("web-share") : null;
        const context = !window.isSecureContext ? " Page is not in a secure context." :
          window.top !== window.self ? " Page is embedded in a frame." :
          allowed === false ? " The browser permission policy blocks web-share." : "";
        sharedSay("Android sharing failed (" + (error.name || "Error") + "): " +
          (error.message || "Unknown sharing error") + "." + context, "error");
      }
    }
  }
  document.getElementById("sharedReferenceViewerShare")?.addEventListener("click", event => {
    event.preventDefault();
    if (!sharedViewerBlob) {
      sharedSay("Share could not start: the document data is not loaded. Close and reopen the file.", "error");
      return;
    }
    void sharedShareReferenceFile(sharedViewerBlob, sharedViewerFileName, sharedViewerMime);
  });
  function sharedCloseViewer() {
    sharedViewer.hidden = true;
    sharedViewerBlob = null;
    sharedViewerFrame.removeAttribute("src");
    sharedViewerFrame.hidden = false;
    sharedPdfPages.hidden = true;
    sharedPdfPages.replaceChildren();
    sharedImageWrap.hidden = true;
    sharedImage.removeAttribute("src");
    if (sharedViewerUrl) URL.revokeObjectURL(sharedViewerUrl);
    sharedViewerUrl = null;
  }
  document.getElementById("sharedReferenceViewerClose").addEventListener("click", sharedCloseViewer);
  sharedViewer.addEventListener("click", event => { if (event.target === sharedViewer) sharedCloseViewer(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && !sharedViewer.hidden) sharedCloseViewer(); });
  async function sharedOpen(item) {
    try {
      sharedSay("Opening " + item.original_name + "…");
      const blob = await sharedGetBlob(item);
      // All accounts, including Owners/Admins, use the same in-app viewer.
      // This keeps Share and Close available consistently; Admin Download
      // remains a separate action in the library list.
      if (sharedViewerUrl) URL.revokeObjectURL(sharedViewerUrl);
      sharedViewerUrl = URL.createObjectURL(blob);
      sharedViewerBlob = blob;
      sharedViewerFileName = item.original_name || "reference";
      sharedViewerMime = item.mime_type || blob.type || "";
      sharedViewerTitle.textContent = item.original_name;
      const canPreview = /^application\/pdf$|^image\/|^text\//i.test(item.mime_type || "");
      sharedViewerNotice.hidden = canPreview;
      sharedViewerNotice.textContent = canPreview
        ? ""
        : "This file type may not preview in your browser. Close this preview and ask an Owner/Admin for an alternative format.";
      const isPdf = /^application\/pdf$/i.test(item.mime_type || "") || /\.pdf$/i.test(item.original_name || "");
      sharedViewer.hidden = false;
      if (isPdf) {
        // Render every PDF page ourselves at the available phone width.
        sharedViewerFrame.hidden = true;
        sharedImageWrap.hidden = true;
        sharedImage.removeAttribute("src");
        sharedPdfPages.hidden = false;
        await sharedRenderPdf(blob);
      } else if (/^image\//i.test(item.mime_type || "") || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(item.original_name || "")) {
        sharedViewerFrame.hidden = true;
        sharedPdfPages.hidden = true;
        sharedPdfPages.replaceChildren();
        sharedImageWrap.hidden = false;
        sharedImage.src = sharedViewerUrl;
        sharedImage.alt = item.original_name || "Reference image";
      } else {
        sharedPdfPages.hidden = true;
        sharedPdfPages.replaceChildren();
        sharedImageWrap.hidden = true;
        sharedImage.removeAttribute("src");
        sharedViewerFrame.hidden = false;
        sharedViewerFrame.src = canPreview ? sharedViewerUrl : "about:blank";
      }
      sharedSay("Reference opened.", "success");
    } catch (error) { sharedSay("Could not open file: " + (error.message || "Unknown error"), "error"); }
  }
  async function sharedDownload(item) {
    try {
      sharedSay("Preparing download…");
      const blob = await sharedGetBlob(item);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = item.original_name;
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      sharedSay("Download started.", "success");
    } catch (error) { sharedSay("Download failed: " + (error.message || "Unknown error"), "error"); }
  }
  async function sharedRename(item) {
    const name = prompt("New shared name", item.original_name);
    if (!name || !name.trim() || name.trim() === item.original_name) return;
    const clean = sharedSafeName(name.trim());
    try {
      const { error } = await supabase.from("shared_reference_library_items")
        .update({ original_name: clean, updated_at: new Date().toISOString() }).eq("id", item.id);
      if (error) throw error;
      sharedSay("Shared reference renamed.", "success");
      await sharedRefresh();
    } catch (error) { sharedSay("Rename failed: " + (error.message || "Unknown error"), "error"); }
  }
  async function sharedDelete(item) {
    if (!confirm("Delete this shared " + item.item_type + " for every account? This cannot be undone.")) return;
    try {
      if (item.item_type === "folder") {
        const folderPath = [item.folder_path, item.original_name].filter(Boolean).join("/");
        if (sharedItems.some(child => child.id !== item.id && child.folder_path === folderPath)) {
          throw new Error("This folder is not empty. Delete or move its contents first.");
        }
      } else if (item.storage_path) {
        const { error: storageError } = await supabase.storage.from(SHARED_BUCKET).remove([item.storage_path]);
        if (storageError) throw storageError;
      }
      const { error } = await supabase.from("shared_reference_library_items").delete().eq("id", item.id);
      if (error) throw error;
      sharedSay("Shared reference deleted for all accounts.", "success");
      await sharedRefresh();
    } catch (error) { sharedSay("Delete failed: " + (error.message || "Unknown error"), "error"); }
  }
  async function sharedLoadSession(nextSession) {
    sharedSession = nextSession;
    if (!nextSession?.user?.id) {
      sharedCanManage = false;
      sharedItems = [];
      sharedAdminTools.hidden = true;
      sharedList.replaceChildren();
      sharedSay("Sign in to view the Owner/Admin shared library.");
      return;
    }
    try {
      const { data: memberships, error } = await supabase.from("workspace_members")
        .select("workspace_id,role").eq("user_id", nextSession.user.id);
      if (error) throw error;
      const workspaceIds = [...new Set((memberships || []).map(row => row.workspace_id))];
      let workspaces = [];
      if (workspaceIds.length) {
        const { data, error: workspaceError } = await supabase.from("workspaces")
          .select("id,created_by").in("id", workspaceIds);
        if (workspaceError) throw workspaceError;
        workspaces = data || [];
      }
      // Do not mistake an account's automatically-created personal workspace
      // (where it is OWNER) for Owner status in the shared company workspace.
      // The company owner is the creator/owner; company admins are admins in
      // a workspace created by someone else.
      sharedCanManage = (memberships || []).some(row => {
        const workspace = workspaces.find(item => item.id === row.workspace_id);
        const role = String(row.role || "").toLowerCase();
        return !!workspace && (
          (role === "owner" && workspace.created_by === nextSession.user.id) ||
          (role === "admin" && workspace.created_by !== nextSession.user.id)
        );
      });
      sharedAdminTools.hidden = !sharedCanManage;
      sharedSay(sharedCanManage
        ? "You can manage this shared library as an Owner/Admin. Changes are visible to every account."
        : "View-only access. You can open references but cannot edit or delete them.", "success");
      await sharedRefresh();
    } catch (error) {
      sharedAdminTools.hidden = true;
      sharedSay("Shared library could not load: " + (error.message || "Unknown error"), "error");
    }
  }
  document.getElementById("sharedReferenceLibraryAddFolder").addEventListener("click", () => {
    if (sharedCanManage) sharedAddFolder().catch(error => sharedSay(error.message, "error"));
  });
  document.getElementById("sharedReferenceLibraryUploadButton").addEventListener("click", () => {
    if (sharedCanManage) sharedUploadInput.click();
  });
  sharedUploadInput.addEventListener("change", async () => {
    const file = sharedUploadInput.files?.[0];
    sharedUploadInput.value = "";
    if (!file || !sharedCanManage) return;
    try { await sharedUpload(file); } catch (error) { sharedSay("Upload failed: " + (error.message || "Unknown error"), "error"); }
  });
  sharedSearch.addEventListener("input", sharedRender);
  document.getElementById("sharedReferenceLibraryHome").addEventListener("click", () => {
    sharedCurrentFolder = ""; sharedRender();
  });
  document.getElementById("sharedReferenceLibraryRefresh").addEventListener("click", () => {
    sharedRefresh().then(() => sharedSay("Shared references refreshed.", "success"))
      .catch(error => sharedSay(error.message, "error"));
  });
  // Share the same INITIAL_SESSION/auth event stream as the main app and
  // private library; do not issue a competing getSession() that can overwrite
  // a newer authenticated event with a stale signed-out result.
  supabase.auth.onAuthStateChange((_event, nextSession) => { void sharedLoadSession(nextSession); });
}