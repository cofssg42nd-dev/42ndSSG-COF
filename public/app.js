(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const appConfig = window.firebaseConfig || {};
  const configured = appConfig.apiKey &&
    !appConfig.apiKey.startsWith("YOUR_") &&
    appConfig.projectId &&
    !appConfig.projectId.startsWith("YOUR_") &&
    appConfig.appId &&
    !appConfig.appId.startsWith("YOUR_") &&
    appConfig.appCheckSiteKey &&
    !appConfig.appCheckSiteKey.startsWith("YOUR_");
  let db;
  let auth;
  let storage;
  let functions;
  let receipts = [];
  let owner = false;
  let editing = null;
  let removedFiles = new Set();
  let toastTimer;

  function toast(message) {
    const node = $("toast");
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove("show"), 3200);
  }

  function amount(value) {
    return "₱" + Number(value || 0).toLocaleString("en-PH", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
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

  function updateSummary(list, prefix) {
    const received = list.reduce((sum, item) =>
      sum + (item.type === "in" ? Number(item.amt) : 0), 0);
    const given = list.reduce((sum, item) =>
      sum + (item.type === "out" ? Number(item.amt) : 0), 0);
    $(prefix + "Count").textContent = String(list.length);
    $(prefix + "In").textContent = amount(received);
    $(prefix + "Out").textContent = amount(given);
  }

  function renderLog() {
    updateSummary(receipts, "total");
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
        makeCell(item.type === "in" ? "Received" : "Given", item.type === "in" ? "money-in" : "money-out"),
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
    updateSummary(list, "month");
    const received = list.reduce((sum, item) =>
      sum + (item.type === "in" ? Number(item.amt) : 0), 0);
    const given = list.reduce((sum, item) =>
      sum + (item.type === "out" ? Number(item.amt) : 0), 0);
    $("monthNet").textContent = amount(received - given);

    const reasons = new Map();
    list.forEach((item) => {
      const key = (item.why || "").trim() || "(No reason)";
      const record = reasons.get(key) || {count: 0, received: 0, given: 0};
      record.count += 1;
      record[item.type === "in" ? "received" : "given"] += Number(item.amt);
      reasons.set(key, record);
    });
    const body = $("reasonRows");
    body.replaceChildren(...Array.from(reasons.entries())
      .sort((a, b) => b[1].received + b[1].given - a[1].received - a[1].given)
      .map(([reason, values]) => {
        const row = document.createElement("tr");
        row.append(
          makeCell(reason),
          makeCell(values.count, "numeric"),
          makeCell(values.received ? amount(values.received) : "-", "numeric money-in"),
          makeCell(values.given ? amount(values.given) : "-", "numeric money-out")
        );
        return row;
      }));
    $("emptyReasons").hidden = list.length > 0;
  }

  function setOwner(value) {
    owner = value;
    $("ownerButton").textContent = owner ? "Sign out" : "Owner access";
    $("addReceipt").hidden = !owner;
    if (!owner && $("receiptDialog").open) $("receiptDialog").close();
    renderLog();
  }

  function showFileDialog(file) {
    const content = $("documentContent");
    content.replaceChildren();
    if (file.contentType === "application/pdf" || /\.pdf$/i.test(file.name)) {
      const frame = document.createElement("iframe");
      frame.title = file.name;
      frame.src = file.url;
      content.append(frame);
    } else {
      const image = document.createElement("img");
      image.alt = file.name;
      image.src = file.url;
      content.append(image);
    }
    $("documentDialog").showModal();
  }

  function renderFiles(item) {
    const list = $("existingFiles");
    list.replaceChildren();
    (item && item.scans ? item.scans : []).forEach((file) => {
      if (removedFiles.has(file.path)) return;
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
          removedFiles.add(file.path);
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
    $("receiptForm").reset();
    $("receiptTitle").textContent = item ?
      (owner ? "Edit receipt" : "Receipt details") : "New receipt";
    $("receiptNo").value = item ? item.no : String(
      receipts.reduce((max, entry) => Math.max(max, parseInt(entry.no, 10) || 0), 0) + 1
    );
    $("receiptDate").value = item ? item.date : localToday();
    $("receiptType").value = item ? item.type : "out";
    $("receiptName").value = item ? item.name : "";
    $("receiptAmount").value = item ? Number(item.amt).toFixed(2) : "";
    $("receiptReason").value = item ? item.why || "" : "";
    $("receiptOfficer").value = item ? item.off || "" :
      ((sortedReceipts(receipts)[0] || {}).off || "");
    $("receiptFiles").value = "";

    ["receiptNo", "receiptDate", "receiptType", "receiptName", "receiptAmount", "receiptReason", "receiptOfficer", "receiptFiles"]
      .forEach((id) => { $(id).disabled = !owner; });
    $("receiptSave").hidden = !owner;
    $("receiptDelete").hidden = !owner || !item;
    $("receiptCancel").textContent = owner ? "Cancel" : "Close";
    $("receiptError").textContent = "";
    renderFiles(item);
    $("receiptDialog").showModal();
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

  function downloadExcel(name, sheets) {
    if (!window.XLSX) {
      toast("Excel export is unavailable. Check your connection and try again.");
      return;
    }
    const workbook = XLSX.utils.book_new();
    sheets.forEach(({name: sheetName, rows}) => {
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), sheetName);
    });
    downloadFile(
      name,
      XLSX.write(workbook, {bookType: "xlsx", type: "array"}),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
  }

  function monthlySummaryRows() {
    const months = new Map();
    receipts.forEach((item) => {
      const key = monthKey(item.date) || "No date";
      const summary = months.get(key) || {count: 0, received: 0, given: 0};
      summary.count += 1;
      summary[item.type === "in" ? "received" : "given"] += Number(item.amt);
      months.set(key, summary);
    });
    return [
      ["Month", "Receipts", "Received", "Given", "Net"],
      ...Array.from(months.entries()).sort((a, b) => a[0].localeCompare(b[0]))
        .map(([key, summary]) => [
          key === "No date" ? key : monthLabel(key),
          summary.count,
          summary.received,
          summary.given,
          summary.received - summary.given
        ])
    ];
  }

  function reportRows(list) {
    const reasons = new Map();
    list.forEach((item) => {
      const key = (item.why || "").trim() || "(No reason)";
      const summary = reasons.get(key) || {count: 0, received: 0, given: 0};
      summary.count += 1;
      summary[item.type === "in" ? "received" : "given"] += Number(item.amt);
      reasons.set(key, summary);
    });
    const received = list.reduce((sum, item) =>
      sum + (item.type === "in" ? Number(item.amt) : 0), 0);
    const given = list.reduce((sum, item) =>
      sum + (item.type === "out" ? Number(item.amt) : 0), 0);
    return [
      ["Month", $("reportMonth").selectedOptions[0].textContent],
      ["Receipts", list.length],
      ["Received", received],
      ["Given", given],
      ["Net", received - given],
      [],
      ["Reason", "Count", "Received", "Given"],
      ...Array.from(reasons.entries()).map(([reason, summary]) => [
        reason, summary.count, summary.received, summary.given
      ]),
      [],
      ...receiptCsvRows(list)
    ];
  }

  function receiptCsvRows(list) {
    return [
      ["AR No.", "Date", "Name", "Type", "Amount", "Reason", "SSG Officer"],
      ...sortedReceipts(list).map((item) => [
        item.no, dateLabel(item.date), item.name,
        item.type === "in" ? "Received" : "Given",
        Number(item.amt).toFixed(2), item.why, item.off
      ])
    ];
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
    const id = editing ? editing.id : db.collection("receipts").doc().id;
    const existing = editing && editing.scans ? editing.scans : [];
    const files = existing.filter((file) => !removedFiles.has(file.path));
    if (files.length + $("receiptFiles").files.length > 10) {
      $("receiptError").textContent = "A receipt can have no more than 10 documents.";
      button.disabled = false;
      return;
    }
    const uploaded = [];
    try {
      for (const file of $("receiptFiles").files) {
        if (file.size > 10 * 1024 * 1024) throw new Error(file.name + " exceeds the 10 MB limit.");
        if (!(file.type.startsWith("image/") || file.type === "application/pdf")) {
          throw new Error(file.name + " is not an image or PDF.");
        }
        const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-100) || "document";
        const path = "receipts/" + id + "/" + crypto.randomUUID() + "-" + safeName;
        const ref = storage.ref(path);
        await ref.put(file, {contentType: file.type});
        const uploadedFile = {
          name: file.name,
          path,
          contentType: file.type,
          url: ""
        };
        uploaded.push(uploadedFile);
        uploadedFile.url = await ref.getDownloadURL();
      }

      const data = {
        no,
        date,
        type: $("receiptType").value,
        name,
        amt,
        why: $("receiptReason").value.trim(),
        off: $("receiptOfficer").value.trim(),
        scans: files.concat(uploaded),
        updated: firebase.firestore.FieldValue.serverTimestamp()
      };
      await db.collection("receipts").doc(id).set(data);

      const deleteResults = await Promise.allSettled(
        existing.filter((file) => removedFiles.has(file.path))
          .map((file) => storage.ref(file.path).delete())
      );
      $("receiptDialog").close();
      toast(deleteResults.some((result) => result.status === "rejected") ?
        "Receipt saved, but a removed document could not be deleted." : "Receipt saved.");
    } catch (error) {
      const cleanup = await Promise.allSettled(uploaded.map((file) => storage.ref(file.path).delete()));
      const cleanupFailed = cleanup.some((result) => result.status === "rejected");
      $("receiptError").textContent = error.message || "Could not save this receipt.";
      if (cleanupFailed) $("receiptError").textContent += " Some uploaded files may need cleanup.";
    } finally {
      button.disabled = false;
    }
  }

  async function deleteReceipt() {
    if (!owner || !editing) return;
    if (!window.confirm("Delete receipt " + editing.no + " and its documents?")) return;
    $("receiptDelete").disabled = true;
    try {
      const results = await Promise.allSettled(
        (editing.scans || []).map((file) => storage.ref(file.path).delete())
      );
      await db.collection("receipts").doc(editing.id).delete();
      $("receiptDialog").close();
      toast(results.some((result) => result.status === "rejected") ?
        "Receipt deleted; one or more files may need cleanup." : "Receipt deleted.");
    } catch (error) {
      $("receiptError").textContent = error.message || "Could not delete the receipt.";
    } finally {
      $("receiptDelete").disabled = false;
    }
  }

  async function requestOwnerAccess(event) {
    event.preventDefault();
    if (!configured) {
      $("pinError").textContent = "Firebase setup is incomplete. See the setup guide.";
      return;
    }
    $("pinSubmit").disabled = true;
    $("pinError").textContent = "";
    try {
      const result = await functions.httpsCallable("verifyUploadPin")({
        pin: $("pinInput").value
      });
      await auth.signInWithCustomToken(result.data.token);
      $("pinInput").value = "";
      $("pinDialog").close();
    } catch (error) {
      $("pinError").textContent = error.code === "functions/resource-exhausted" ?
        "Too many attempts. Try again later." :
        error.code === "functions/permission-denied" ? "That passcode is incorrect." :
        "Could not unlock owner access. Check the Firebase setup.";
    } finally {
      $("pinSubmit").disabled = false;
    }
  }

  function initializeFirebase() {
    if (!configured) {
      $("emptyLog").textContent = "Website setup is not complete. Configure Firebase to load the receipt log.";
      $("ownerButton").disabled = true;
      $("download").disabled = true;
      $("reportDownload").disabled = true;
      return;
    }
    firebase.initializeApp(appConfig);
    firebase.appCheck().activate(
      new firebase.appCheck.ReCaptchaV3Provider(appConfig.appCheckSiteKey),
      true
    );
    auth = firebase.auth();
    db = firebase.firestore();
    storage = firebase.storage();
    functions = firebase.app().functions("us-central1");
    auth.onAuthStateChanged(async (user) => {
      if (!user) {
        setOwner(false);
        return;
      }
      try {
        const token = await user.getIdTokenResult();
        setOwner(token.claims.owner === true);
      } catch (error) {
        setOwner(false);
        toast("Could not verify owner access.");
      }
    });
    db.collection("receipts").onSnapshot((snapshot) => {
      receipts = snapshot.docs.map((doc) => ({...doc.data(), id: doc.id}));
      renderLog();
      renderReport();
    }, () => {
      $("emptyLog").textContent = "Could not load receipts. Check the Firebase database setup.";
      toast("Could not load the receipt log.");
    });
  }

  $("ownerButton").addEventListener("click", async () => {
    if (owner) {
      try {
        await auth.signOut();
      } catch (error) {
        toast("Could not sign out.");
      }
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
  $("receiptCancel").addEventListener("click", () => $("receiptDialog").close());
  $("documentClose").addEventListener("click", () => $("documentDialog").close());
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
    downloadExcel("AR-Log-" + localToday() + ".xlsx", [
      {name: "Receipts", rows: receiptCsvRows(receipts)},
      {name: "Monthly summary", rows: monthlySummaryRows()}
    ]);
  });
  $("reportDownload").addEventListener("click", () => {
    const list = receipts.filter((item) => monthKey(item.date) === $("reportMonth").value);
    downloadExcel("AR-Report-" + $("reportMonth").value + ".xlsx", [
      {name: "Monthly report", rows: reportRows(list)}
    ]);
  });

  initializeFirebase();
})();
