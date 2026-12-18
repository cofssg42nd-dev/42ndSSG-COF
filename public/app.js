(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const sharedMode = Boolean(window.google && window.google.script && window.google.script.run);
  let localDb;
  let receipts = [];
  let owner = false;
  let ownerSession = "";
  let editing = null;
  let removedFiles = new Set();
  let pendingFiles = [];
  let scanQueue = [];
  let scanTotal = 0;
  let scanCompleted = 0;
  let scanGeneration = 0;
  let currentScanFile = null;
  let ocrWorker;
  let ocrScriptPromise;
  let toastTimer;
  let activeDocumentUrl;

  function toast(message) {
    const node = $("toast");
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove("show"), 3200);
  }

  async function documentDataUrl(file) {
    if (!sharedMode) return blobAsDataUrl(file.blob);
    const document = await serverCall("publicDocument", file.id);
    return "data:" + document.contentType + ";base64," + document.data;
  }

  function serverCall(name, ...args) {
    return new Promise((resolve, reject) => {
      const runner = window.google.script.run
        .withSuccessHandler(resolve)
        .withFailureHandler((error) => reject(new Error(error.message || "The shared service request failed.")));
      runner[name](...args);
    });
  }

  function amount(value) {
    return "₱" + Number(value || 0).toLocaleString("en-PH", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function storeReceiptsBatch(list) {
    if (sharedMode) {
      return list.reduce((promise, receipt) =>
        promise.then(() => storeReceipt(receipt)), Promise.resolve());
    }
    return new Promise((resolve, reject) => {
      const transaction = localDb.transaction("receipts", "readwrite");
      const store = transaction.objectStore("receipts");
      list.forEach((receipt) => store.put(receipt));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Could not restore the backup."));
      transaction.onabort = () => reject(transaction.error || new Error("Restoring the backup was cancelled."));
    });
  }

  function dateLabel(value) {
    if (!value) return "";
    const [year, month, day] = value.split("-");
    return month + "/" + day + "/" + year;
  }

  function monthKey(date) {
    return date ? date.slice(0, 7) : "";
  }

  function monthLabel(key) {
    const [year, month] = key.split("-");
    return new Date(Number(year), Number(month) - 1).toLocaleString("en", {
      month: "long",
      year: "numeric"
    });
  }

  function localToday() {
    const now = new Date();
    return now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") +
      "-" + String(now.getDate()).padStart(2, "0");
  }

  function makeCell(text, className) {
    const cell = document.createElement("td");
    cell.textContent = text == null ? "" : String(text);
    if (className) cell.className = className;
    return cell;
  }

  function sortedReceipts(list) {
    return list.slice().sort((a, b) =>
      (b.date || "").localeCompare(a.date || "") ||
      (parseInt(b.no, 10) || 0) - (parseInt(a.no, 10) || 0)
    );
  }

  function updateSummary(list, countId, movementId) {
    const movement = list.reduce((sum, item) => sum + Number(item.amt || 0), 0);
    $(countId).textContent = String(list.length);
    $(movementId).textContent = amount(movement);
  }

  function renderLog() {
    updateSummary(receipts, "totalCount", "totalMovement");
    const query = $("search").value.trim().toLowerCase();
    const filtered = sortedReceipts(receipts).filter((item) =>
      [item.no, item.name, item.why, item.off].join(" ").toLowerCase().includes(query)
    );
    const body = $("receiptRows");
    body.replaceChildren();

    filtered.forEach((item) => {
      const row = document.createElement("tr");
      row.className = "receipt-row";
      row.dataset.id = item.id;
      row.append(
        makeCell(item.no),
        makeCell(dateLabel(item.date)),
        makeCell(item.name),
        makeCell(amount(item.amt), "numeric"),
        makeCell(item.why),
        makeCell(item.off)
      );
      const docs = makeCell("");
      const docButton = document.createElement("button");
      docButton.type = "button";
      docButton.className = "document-count";
      docButton.textContent = item.scans && item.scans.length ?
        item.scans.length + " document" + (item.scans.length === 1 ? "" : "s") : "View";
      docButton.addEventListener("click", (event) => {
        event.stopPropagation();
        openReceipt(item);
      });
      docs.append(docButton);
      row.append(docs);
      row.addEventListener("click", () => openReceipt(item));
      body.append(row);
    });

    $("emptyLog").hidden = filtered.length > 0;
    $("emptyLog").textContent = receipts.length ?
      "No receipts match your search." : "No receipts have been added yet.";
  }

  function renderReport() {
    const select = $("reportMonth");
    const previous = select.value;
    const keys = new Set(receipts.map((item) => monthKey(item.date)).filter(Boolean));
    const today = new Date();
    const current = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0");
    keys.add(current);
    const months = Array.from(keys).sort().reverse();
    select.replaceChildren(...months.map((key) => {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = monthLabel(key);
      return option;
    }));
    select.value = keys.has(previous) ? previous : current;

    const list = receipts.filter((item) => monthKey(item.date) === select.value);
    updateSummary(list, "monthCount", "monthMovement");

    const reasons = new Map();
    list.forEach((item) => {
      const key = (item.why || "").trim() || "(No reason)";
      const record = reasons.get(key) || {count: 0, movement: 0};
      record.count += 1;
      record.movement += Number(item.amt || 0);
      reasons.set(key, record);
    });
    const body = $("reasonRows");
    body.replaceChildren(...Array.from(reasons.entries())
      .sort((a, b) => b[1].movement - a[1].movement)
      .map(([reason, values]) => {
        const row = document.createElement("tr");
        row.append(
          makeCell(reason),
          makeCell(values.count, "numeric"),
          makeCell(amount(values.movement), "numeric")
        );
        return row;
      }));
    $("emptyReasons").hidden = list.length > 0;
  }

  function setOwner(value) {
    owner = value;
    if (!value) ownerSession = "";
    $("ownerButton").textContent = owner ? "Lock editing" : "Owner access";
    $("addReceipt").hidden = !owner;
    if (!owner && $("receiptDialog").open) $("receiptDialog").close();
    renderLog();
  }

  async function showFileDialog(file) {
    const content = $("documentContent");
    content.replaceChildren();
    if (activeDocumentUrl) URL.revokeObjectURL(activeDocumentUrl);
    try {
      let blob = file.blob;
      if (sharedMode) {
        const document = await serverCall("publicDocument", file.id);
        const binary = atob(document.data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        blob = new Blob([bytes], {type: document.contentType});
      }
      activeDocumentUrl = URL.createObjectURL(blob);
    } catch (error) {
      toast(error.message || "Could not open this document.");
      return;
    }
    if (file.contentType === "application/pdf" || /\.pdf$/i.test(file.name)) {
      const frame = document.createElement("iframe");
      frame.title = file.name;
      frame.src = activeDocumentUrl;
      content.append(frame);
    } else {
      const image = document.createElement("img");
      image.alt = file.name;
      image.src = activeDocumentUrl;
      content.append(image);
    }
    $("documentDialog").showModal();
  }

  function renderFiles(item) {
    const list = $("existingFiles");
    list.replaceChildren();
    (item && item.scans ? item.scans : []).forEach((file) => {
      if (removedFiles.has(file.id || file.path)) return;
      const line = document.createElement("div");
      line.className = "file-item";
      const open = document.createElement("button");
      open.type = "button";
      open.className = "file-link";
      open.textContent = file.name || "Receipt document";
      open.addEventListener("click", () => showFileDialog(file));
      line.append(open);
      if (owner) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", "Remove " + (file.name || "document"));
        remove.addEventListener("click", () => {
          removedFiles.add(file.id || file.path);
          renderFiles(item);
        });
        line.append(remove);
      }
      list.append(line);
    });
    pendingFiles.forEach((file, index) => {
      const line = document.createElement("div");
      line.className = "file-item";
      const name = document.createElement("span");
      name.textContent = file.name;
      line.append(name);
      if (owner) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Remove";
        remove.addEventListener("click", () => {
          pendingFiles.splice(index, 1);
          renderFiles(item);
        });
        line.append(remove);
      }
      list.append(line);
    });
    if (!list.childElementCount) {
      const note = document.createElement("p");
      note.textContent = "No documents attached.";
      list.append(note);
    }
  }

  function openReceipt(item) {
    editing = item || null;
    removedFiles = new Set();
    pendingFiles = [];
    $("scanStatus").textContent = "";
    $("receiptForm").reset();
    $("receiptTitle").textContent = item ?
      (owner ? "Edit receipt" : "Receipt details") : "New receipt";
    $("receiptNo").value = item ? item.no : String(
      receipts.reduce((max, entry) => Math.max(max, parseInt(entry.no, 10) || 0), 0) + 1
    );
    $("receiptDate").value = item ? item.date : localToday();
    $("receiptName").value = item ? item.name : "";
    $("receiptAmount").value = item ? Number(item.amt).toFixed(2) : "";
    $("receiptReason").value = item ? item.why || "" : "";
    $("receiptOfficer").value = item ? item.off || "" :
      ((sortedReceipts(receipts)[0] || {}).off || "");
    $("receiptFiles").value = "";

    ["receiptNo", "receiptDate", "receiptName", "receiptAmount", "receiptReason", "receiptOfficer", "receiptFiles"]
      .forEach((id) => { $(id).disabled = !owner; });
    $("receiptSave").hidden = !owner;
    $("receiptDelete").hidden = !owner || !item;
    $("receiptCancel").textContent = owner ? "Cancel" : "Close";
    $("receiptError").textContent = "";
    renderFiles(item);
    if (!$("receiptDialog").open) $("receiptDialog").showModal();
  }

  function loadOcrLibrary() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (!ocrScriptPromise) {
      ocrScriptPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
        script.onload = () => window.Tesseract ?
          resolve(window.Tesseract) : reject(new Error("OCR library did not load."));
        script.onerror = () => reject(new Error("Could not load the free OCR engine. Check your internet connection."));
        document.head.append(script);
      });
    }
    return ocrScriptPromise;
  }

  async function prepareOcrImages(file) {
    const bitmap = await createImageBitmap(file);
    try {
      const maxSide = Math.max(bitmap.width, bitmap.height);
      const scale = Math.min(2.5, 2000 / maxSide);
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const source = document.createElement("canvas");
      source.width = width;
      source.height = height;
      const sourceContext = source.getContext("2d", {willReadFrequently: true});
      sourceContext.drawImage(bitmap, 0, 0, width, height);

      const image = sourceContext.getImageData(0, 0, width, height);
      const values = new Uint8Array(width * height);
      const histogram = new Uint32Array(256);
      for (let pixel = 0, offset = 0; offset < image.data.length; offset += 4, pixel += 1) {
        const gray = Math.round(
          image.data[offset] * 0.299 +
          image.data[offset + 1] * 0.587 +
          image.data[offset + 2] * 0.114
        );
        values[pixel] = gray;
        histogram[gray] += 1;
      }

      function percentile(target) {
        const needed = values.length * target;
        let total = 0;
        for (let level = 0; level < histogram.length; level += 1) {
          total += histogram[level];
          if (total >= needed) return level;
        }
        return 255;
      }

      const low = percentile(0.02);
      const high = percentile(0.98);
      const span = Math.max(1, high - low);
      const enhanced = new Uint8Array(values.length);
      const enhancedHistogram = new Uint32Array(256);
      for (let i = 0; i < values.length; i += 1) {
        const gray = Math.max(0, Math.min(255, Math.round((values[i] - low) * 255 / span)));
        enhanced[i] = gray;
        enhancedHistogram[gray] += 1;
      }

      const total = enhanced.length;
      let sum = 0;
      for (let level = 0; level < 256; level += 1) sum += level * enhancedHistogram[level];
      let backgroundWeight = 0;
      let backgroundSum = 0;
      let bestVariance = -1;
      let threshold = 160;
      for (let level = 0; level < 256; level += 1) {
        backgroundWeight += enhancedHistogram[level];
        if (!backgroundWeight) continue;
        const foregroundWeight = total - backgroundWeight;
        if (!foregroundWeight) break;
        backgroundSum += level * enhancedHistogram[level];
        const backgroundMean = backgroundSum / backgroundWeight;
        const foregroundMean = (sum - backgroundSum) / foregroundWeight;
        const variance = backgroundWeight * foregroundWeight *
          (backgroundMean - foregroundMean) ** 2;
        if (variance > bestVariance) {
          bestVariance = variance;
          threshold = level;
        }
      }

      const grayscale = document.createElement("canvas");
      grayscale.width = width;
      grayscale.height = height;
      const grayContext = grayscale.getContext("2d");
      const grayImage = grayContext.createImageData(width, height);
      const binary = document.createElement("canvas");
      binary.width = width;
      binary.height = height;
      const binaryContext = binary.getContext("2d");
      const binaryImage = binaryContext.createImageData(width, height);
      for (let pixel = 0, offset = 0; pixel < enhanced.length; pixel += 1, offset += 4) {
        const gray = enhanced[pixel];
        grayImage.data[offset] = grayImage.data[offset + 1] = grayImage.data[offset + 2] = gray;
        grayImage.data[offset + 3] = 255;
        const bw = gray > threshold ? 255 : 0;
        binaryImage.data[offset] = binaryImage.data[offset + 1] =
          binaryImage.data[offset + 2] = bw;
        binaryImage.data[offset + 3] = 255;
      }
      grayContext.putImageData(grayImage, 0, 0);
      binaryContext.putImageData(binaryImage, 0, 0);
      return [grayscale, binary];
    } finally {
      bitmap.close();
    }
  }

  async function recognizePhoto(file) {
    const tesseract = await loadOcrLibrary();
    if (!ocrWorker) ocrWorker = await tesseract.createWorker("eng");
    const images = await prepareOcrImages(file);
    let best;
    for (let index = 0; index < images.length; index += 1) {
      await ocrWorker.setParameters({
        tessedit_pageseg_mode: index === 0 ? "6" : "11"
      });
      const result = await ocrWorker.recognize(images[index]);
      const fields = window.parseReceiptText(result.data.text);
      const detected = Object.values(fields).filter(Boolean).length;
      const score = detected * 100 + Number(result.data.confidence || 0);
      if (!best || score > best.score) best = {fields, score};
    }
    return best.fields;
  }

  function applyScannedFields(fields, onlyIfEmpty) {
    const fieldMap = {
      no: "receiptNo",
      date: "receiptDate",
      name: "receiptName",
      amt: "receiptAmount",
      why: "receiptReason",
      off: "receiptOfficer"
    };
    Object.entries(fieldMap).forEach(([key, id]) => {
      const input = $(id);
      if (fields[key] && (!onlyIfEmpty || !input.value.trim())) {
        input.value = fields[key];
      }
    });
  }

  async function advanceScanQueue() {
    if (!scanQueue.length) {
      currentScanFile = null;
      $("scanStatus").textContent = "";
      return;
    }
    const generation = scanGeneration;
    const file = scanQueue.shift();
    currentScanFile = file;
    openReceipt(null);
    pendingFiles = [file];
    renderFiles(null);
    const photoNumber = scanCompleted + 1;
    const isImage = file.type.startsWith("image/");
    if (!isImage) {
      $("scanStatus").textContent =
        "File " + photoNumber + " of " + scanTotal +
        " is attached. PDFs aren’t OCR-scanned; enter its details manually, then save to continue.";
      scanCompleted = photoNumber;
      return;
    }
    $("scanStatus").textContent =
      "Scanning photo " + photoNumber + " of " + scanTotal + "…";
    try {
      const fields = await recognizePhoto(file);
      if (generation !== scanGeneration) return;
      applyScannedFields(fields, false);
      scanCompleted = photoNumber;
      const detected = [fields.no, fields.date, fields.name, fields.amt, fields.why, fields.off]
        .filter(Boolean).length;
      $("scanStatus").textContent = detected ?
        "Photo " + photoNumber + " of " + scanTotal +
          " scanned. Check the detected details, then save to scan the next photo." :
        "Photo " + photoNumber + " of " + scanTotal +
          " is attached, but no details were recognized. Enter them manually, then save to continue.";
    } catch (error) {
      if (generation !== scanGeneration) return;
      scanCompleted = photoNumber;
      $("scanStatus").textContent =
        "Couldn’t scan photo " + photoNumber +
        ". It’s attached; enter the details manually, then save to continue. " +
        (error.message || "");
    }
  }

  async function scanSingleAttachment(file) {
    if (!file.type.startsWith("image/")) {
      $("scanStatus").textContent = "PDF attached. PDFs aren’t OCR-scanned; fill in the details manually.";
      return;
    }
    const generation = ++scanGeneration;
    currentScanFile = file;
    $("scanStatus").textContent = "Scanning photo…";
    try {
      const fields = await recognizePhoto(file);
      if (generation !== scanGeneration) return;
      applyScannedFields(fields, true);
      $("scanStatus").textContent =
        "Photo scanned. Check any detected details; existing field values were kept.";
    } catch (error) {
      if (generation !== scanGeneration) return;
      $("scanStatus").textContent =
        "Couldn’t scan the photo. It’s attached; fill in the details manually. " +
        (error.message || "");
    } finally {
      if (generation === scanGeneration) currentScanFile = null;
    }
  }

  function csvCell(value) {
    let text = value == null ? "" : String(value);
    if (/^[\s]*[=+\-@]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function downloadFile(name, data, type) {
    const url = URL.createObjectURL(new Blob([data], {type}));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function downloadCsv(name, rows) {
    const content = "\ufeff" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
    downloadFile(name, content, "text/csv;charset=utf-8");
  }

  function reportRows(list) {
    const reasons = new Map();
    list.forEach((item) => {
      const key = (item.why || "").trim() || "(No reason)";
      const summary = reasons.get(key) || {count: 0, movement: 0};
      summary.count += 1;
      summary.movement += Number(item.amt || 0);
      reasons.set(key, summary);
    });
    const movement = list.reduce((sum, item) => sum + Number(item.amt || 0), 0);
    return [
      ["Month", $("reportMonth").selectedOptions[0].textContent],
      ["Receipts", list.length],
      ["Total cash movement", movement],
      [],
      ["Reason", "Count", "Cash movement"],
      ...Array.from(reasons.entries()).map(([reason, summary]) => [
        reason, summary.count, summary.movement
      ]),
      [],
      ...receiptCsvRows(list)
    ];
  }

  function receiptCsvRows(list) {
    return [
      ["AR No.", "Date", "Name", "Amount", "Reason", "SSG Officer"],
      ...sortedReceipts(list).map((item) => [
        item.no, dateLabel(item.date), item.name,
        Number(item.amt).toFixed(2), item.why, item.off
      ])
    ];
  }

  function blobAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error("Could not read a saved document."));
      reader.readAsDataURL(blob);
    });
  }

  async function exportBackup() {
    try {
      const backup = {
        format: "ssg-ar-log-backup",
        version: 1,
        exportedAt: new Date().toISOString(),
        receipts: await Promise.all(receipts.map(async (receipt) => ({
          ...receipt,
          scans: await Promise.all((receipt.scans || []).map(async (file) => ({
            name: file.name,
            contentType: file.contentType,
            data: await documentDataUrl(file)
          })))
        })))
      };
      downloadFile(
        "AR-Log-Backup-" + localToday() + ".json",
        JSON.stringify(backup),
        "application/json"
      );
      toast("Backup downloaded. Keep it somewhere safe.");
    } catch (error) {
      toast(error.message || "Could not create a backup.");
    }
  }

  async function restoreBackup(file) {
    if (!owner || !file) return;
    if (file.size > 100 * 1024 * 1024) {
      toast("That backup file is over the 100 MB limit.");
      return;
    }
    try {
      const backup = JSON.parse(await file.text());
      if (backup.format !== "ssg-ar-log-backup" || backup.version !== 1 ||
          !Array.isArray(backup.receipts)) {
        throw new Error("This is not a supported receipt backup.");
      }

      const restored = [];
      for (const item of backup.receipts) {
        if (!item || typeof item.no !== "string" || typeof item.name !== "string" ||
            !/^\d{4}-\d\d-\d\d$/.test(item.date) ||
            !Number.isFinite(Number(item.amt)) || Number(item.amt) <= 0 ||
            !Array.isArray(item.scans) || item.scans.length > 10) {
          throw new Error("The backup contains an invalid receipt.");
        }
        const scans = [];
        for (const scan of item.scans) {
          if (!scan || typeof scan.name !== "string" ||
              !(scan.contentType === "application/pdf" || scan.contentType.startsWith("image/")) ||
              typeof scan.data !== "string" ||
              !scan.data.startsWith("data:" + scan.contentType + ";base64,") ||
              scan.data.length > 15 * 1024 * 1024) {
            throw new Error("The backup contains an invalid or oversized document.");
          }
          const blob = await fetch(scan.data).then((response) => response.blob());
          if (blob.size > 4 * 1024 * 1024) {
            throw new Error("A document in this backup is over the 4 MB limit.");
          }
          scans.push({name: scan.name, contentType: scan.contentType, blob});
        }
        restored.push({
          id: typeof item.id === "string" ? item.id : crypto.randomUUID(),
          no: item.no,
          date: item.date,
          name: item.name,
          amt: Number(item.amt),
          why: String(item.why || ""),
          off: String(item.off || ""),
          scans,
          updated: Date.now()
        });
      }

      const existingNumbers = new Set(receipts.map((item) => item.no));
      const existingIds = new Set(receipts.map((item) => item.id));
      const toAdd = restored.filter((item) => {
        if (existingNumbers.has(item.no) || existingIds.has(item.id)) return false;
        existingNumbers.add(item.no);
        existingIds.add(item.id);
        return true;
      });
      if (!toAdd.length) {
        toast("No new receipts to restore; matching receipt numbers already exist.");
        return;
      }
      if (!window.confirm("Restore " + toAdd.length + " receipt(s)? Existing receipt numbers will be skipped.")) return;
      await storeReceiptsBatch(toAdd);
      receipts = await getReceipts();
      renderLog();
      renderReport();
      toast("Restored " + toAdd.length + " receipt(s) on this device.");
    } catch (error) {
      toast(error.message || "Could not restore this backup.");
    } finally {
      $("backupFile").value = "";
    }
  }

  async function saveReceipt(event) {
    event.preventDefault();
    if (!owner) return;
    const no = $("receiptNo").value.trim();
    const name = $("receiptName").value.trim();
    const amt = Number($("receiptAmount").value);
    const date = $("receiptDate").value;
    if (!no || !name || !date || !(amt > 0)) {
      $("receiptError").textContent = "Enter the AR number, date, name, and a positive amount.";
      return;
    }
    if (receipts.some((item) => item.no === no && item.id !== (editing && editing.id))) {
      $("receiptError").textContent = "That AR number is already in the log.";
      return;
    }

    const button = $("receiptSave");
    button.disabled = true;
    $("receiptError").textContent = "";
    const id = editing ? editing.id : crypto.randomUUID();
    const existing = editing && editing.scans ? editing.scans : [];
    const files = existing.filter((file) => !removedFiles.has(file.id || file.path));
    if (files.length + pendingFiles.length > 10) {
      $("receiptError").textContent = "A receipt can have no more than 10 documents.";
      button.disabled = false;
      return;
    }
    if (sharedMode && pendingFiles.reduce((sum, file) => sum + file.size, 0) > 6 * 1024 * 1024) {
      $("receiptError").textContent = "New documents in one save must total no more than 6 MB.";
      button.disabled = false;
      return;
    }
    try {
      const data = {
        id,
        no,
        date,
        name,
        amt,
        why: $("receiptReason").value.trim(),
        off: $("receiptOfficer").value.trim(),
        scans: files.concat(pendingFiles.map((file) => ({
          name: file.name,
          contentType: file.type,
          blob: file
        }))),
        updated: Date.now()
      };
      await storeReceipt(data);
      receipts = await getReceipts();
      renderLog();
      renderReport();
      if (scanQueue.length) {
        toast("Receipt saved. Scanning the next photo.");
        await advanceScanQueue();
      } else {
        currentScanFile = null;
        scanTotal = 0;
        scanCompleted = 0;
        $("receiptDialog").close();
        toast("Receipt saved on this device.");
      }
    } catch (error) {
      $("receiptError").textContent = error.name === "QuotaExceededError" ?
        "This browser is out of storage space. Download a backup or remove large documents." :
        error.message || "Could not save this receipt.";
    } finally {
      button.disabled = false;
    }
  }

  async function deleteReceipt() {
    if (!owner || !editing) return;
    if (!window.confirm("Delete receipt " + editing.no + " and its documents?")) return;
    $("receiptDelete").disabled = true;
    try {
      await removeReceipt(editing.id);
      receipts = await getReceipts();
      scanQueue = [];
      currentScanFile = null;
      $("receiptDialog").close();
      renderLog();
      renderReport();
      toast("Receipt deleted from this device.");
    } catch (error) {
      $("receiptError").textContent = error.message || "Could not delete the receipt.";
    } finally {
      $("receiptDelete").disabled = false;
    }
  }

  async function requestOwnerAccess(event) {
    event.preventDefault();
    $("pinSubmit").disabled = true;
    try {
      if (sharedMode) {
        const result = await serverCall("verifyOwnerPasscode", $("pinInput").value);
        ownerSession = result.token;
      } else {
        throw new Error("Owner uploads are available from the shared Google-hosted site.");
      }
      $("pinInput").value = "";
      $("pinDialog").close();
      setOwner(true);
    } catch (error) {
      $("pinError").textContent = error.message || "Could not unlock owner access.";
    } finally {
      $("pinSubmit").disabled = false;
    }
  }

  function openLocalDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("ssg-ar-log", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("receipts", {keyPath: "id"});
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not open browser storage."));
    });
  }

  function getReceipts() {
    if (sharedMode) return serverCall("publicReceipts");
    return new Promise((resolve, reject) => {
      const request = localDb.transaction("receipts", "readonly")
        .objectStore("receipts").getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not read saved receipts."));
    });
  }

  function storeReceipt(receipt) {
    if (sharedMode) {
      return Promise.all((receipt.scans || []).map(async (file) => {
        if (file.id) return {id: file.id};
        return {
          name: file.name,
          contentType: file.contentType,
          dataUrl: await blobAsDataUrl(file.blob)
        };
      })).then((scans) => serverCall("saveReceipt", {
        id: receipt.id,
        no: receipt.no,
        date: receipt.date,
        name: receipt.name,
        amt: receipt.amt,
        why: receipt.why,
        off: receipt.off,
        scans
      }, ownerSession));
    }
    return new Promise((resolve, reject) => {
      const transaction = localDb.transaction("receipts", "readwrite");
      transaction.objectStore("receipts").put(receipt);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Could not save the receipt."));
      transaction.onabort = () => reject(transaction.error || new Error("Saving the receipt was cancelled."));
    });
  }

  function removeReceipt(id) {
    if (sharedMode) return serverCall("deleteReceipt", id, ownerSession);
    return new Promise((resolve, reject) => {
      const transaction = localDb.transaction("receipts", "readwrite");
      transaction.objectStore("receipts").delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Could not delete the receipt."));
      transaction.onabort = () => reject(transaction.error || new Error("Deleting the receipt was cancelled."));
    });
  }

  async function initializeStorage() {
    try {
      $("publicNotice").textContent = sharedMode ?
        "Receipt records and uploaded documents are publicly viewable. Owner access is required to add or change records." :
        "This free version saves receipts and documents only in this browser on this device. Open the shared Google-hosted site to view public owner uploads.";
      if (!sharedMode) localDb = await openLocalDatabase();
      receipts = await getReceipts();
      renderLog();
      renderReport();
    } catch (error) {
      $("emptyLog").textContent = sharedMode ?
        "Could not load the shared receipt log. Check that the Google Sheets backend is set up." :
        "Could not open this browser’s storage. Try another browser or device.";
      $("ownerButton").disabled = true;
      $("download").disabled = true;
      $("reportDownload").disabled = true;
      toast(error.message || "Browser storage is unavailable.");
    }
  }

  $("ownerButton").addEventListener("click", () => {
    if (owner) {
      setOwner(false);
      return;
    }
    $("pinError").textContent = "";
    $("pinDialog").showModal();
    $("pinInput").focus();
  });
  $("pinForm").addEventListener("submit", requestOwnerAccess);
  $("pinCancel").addEventListener("click", () => $("pinDialog").close());
  $("addReceipt").addEventListener("click", () => openReceipt(null));
  $("receiptForm").addEventListener("submit", saveReceipt);
  $("receiptDelete").addEventListener("click", deleteReceipt);
  $("receiptCancel").addEventListener("click", () => {
    scanGeneration += 1;
    scanQueue = [];
    scanTotal = 0;
    scanCompleted = 0;
    currentScanFile = null;
    pendingFiles = [];
    $("scanStatus").textContent = "";
    $("receiptDialog").close();
  });
  $("receiptDialog").addEventListener("close", () => {
    if (currentScanFile || scanQueue.length) {
      scanGeneration += 1;
      scanQueue = [];
      scanTotal = 0;
      scanCompleted = 0;
      currentScanFile = null;
      pendingFiles = [];
      $("scanStatus").textContent = "";
    }
  });
  $("documentClose").addEventListener("click", () => {
    $("documentDialog").close();
    if (activeDocumentUrl) URL.revokeObjectURL(activeDocumentUrl);
    activeDocumentUrl = null;
  });
  $("receiptFiles").addEventListener("change", (event) => {
    if (!owner) return;
    const accepted = [];
    for (const file of event.target.files) {
      const maxFileSize = 4 * 1024 * 1024;
      if (file.size > maxFileSize) {
        $("receiptError").textContent = file.name + " is over the 4 MB limit.";
      } else if (!(file.type.startsWith("image/") || file.type === "application/pdf")) {
        $("receiptError").textContent = file.name + " is not an image or PDF.";
      } else {
        accepted.push(file);
      }
    }
    $("receiptFiles").value = "";
    if (!accepted.length) return;
    if (editing && accepted.length > 1) {
      $("receiptError").textContent =
        "When editing a receipt, add one attachment. Start a new receipt to scan multiple photos separately.";
      return;
    }
    $("receiptError").textContent = "";
    if (editing) {
      pendingFiles = pendingFiles.concat(accepted);
      renderFiles(editing);
      scanSingleAttachment(accepted[0]);
      return;
    }
    scanGeneration += 1;
    scanQueue = accepted;
    scanTotal = accepted.length;
    scanCompleted = 0;
    advanceScanQueue();
  });
  $("search").addEventListener("input", renderLog);
  $("reportMonth").addEventListener("change", renderReport);
  $("logTab").addEventListener("click", () => {
    $("logView").hidden = false;
    $("reportView").hidden = true;
    $("logTab").classList.add("active");
    $("reportTab").classList.remove("active");
  });
  $("reportTab").addEventListener("click", () => {
    $("logView").hidden = true;
    $("reportView").hidden = false;
    $("reportTab").classList.add("active");
    $("logTab").classList.remove("active");
    renderReport();
  });
  $("download").addEventListener("click", () => {
    downloadCsv("AR-Log-" + localToday() + ".csv", receiptCsvRows(receipts));
  });
  $("backup").addEventListener("click", exportBackup);
  $("restore").addEventListener("click", () => {
    if (!owner) {
      toast("Unlock owner access to restore a backup.");
      return;
    }
    $("backupFile").click();
  });
  $("backupFile").addEventListener("change", (event) => {
    restoreBackup(event.target.files[0]);
  });
  $("reportDownload").addEventListener("click", () => {
    const list = receipts.filter((item) => monthKey(item.date) === $("reportMonth").value);
    downloadCsv("AR-Report-" + $("reportMonth").value + ".csv", reportRows(list));
  });

  window.__arLogReady = true;
  initializeStorage();
})();
