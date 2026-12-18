const SPREADSHEET_ID = "11ctmyFi3VzYaC_Ve2ApWBeO3H-HdCVAkJNgK8ux5zoU";
const DRIVE_FOLDER_ID = "10_I6wO9gpmA4qudi6JFt4DKcp3ITjl1s";
const CONFIG_KEYS = {
  ownerPin: "OWNER_PIN",
};
const RECEIPT_HEADERS = [
  "ID", "AR No.", "Date", "Name", "Amount", "Reason", "SSG Officer",
  "Documents", "Updated",
];
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_UPLOAD_BYTES_PER_SAVE = 6 * 1024 * 1024;
const MAX_FILES_PER_RECEIPT = 10;

function doGet() {
  return HtmlService.createHtmlOutputFromFile("index")
    .setTitle("42nd SSG Acknowledgement Receipt Log")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function setupStorage() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
    DriveApp.getFolderById(DRIVE_FOLDER_ID);

    let sheet = spreadsheet.getSheetByName("Receipts");
    if (!sheet) {
      const sheets = spreadsheet.getSheets();
      const first = sheets[0];
      if (sheets.length === 1 && first.getLastRow() === 0) {
        first.setName("Receipts");
        sheet = first;
      } else {
        sheet = spreadsheet.insertSheet("Receipts");
      }
    }

    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, RECEIPT_HEADERS.length).setValues([RECEIPT_HEADERS]);
      sheet.setFrozenRows(1);
    } else {
      const existingHeaders = sheet.getRange(1, 1, 1, RECEIPT_HEADERS.length).getValues()[0];
      if (RECEIPT_HEADERS.some(function (header, index) {
        return String(existingHeaders[index] || "").trim() !== header;
      })) {
        throw new Error(
          "The Receipts tab already has different headers. Back up its contents, then create or clear a Receipts tab and run setupStorage() again."
        );
      }
    }
  } finally {
    lock.releaseLock();
  }
}

function verifyOwnerPasscode(pin) {
  const cache = CacheService.getScriptCache();
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    const blockedUntil = Number(cache.get("pin-blocked-until") || 0);
    if (blockedUntil > Date.now()) {
      throw new Error("Too many incorrect attempts. Try again later.");
    }

    const expected = PropertiesService.getScriptProperties()
      .getProperty(CONFIG_KEYS.ownerPin);
    if (!expected || !/^\d{8,12}$/.test(expected)) {
      throw new Error("Set a new 8 to 12 digit owner passcode in Script Properties.");
    }

    if (String(pin || "") !== expected) {
      const attempts = Number(cache.get("pin-attempts") || 0) + 1;
      cache.put("pin-attempts", String(attempts), 900);
      if (attempts >= 5) {
        cache.put("pin-blocked-until", String(Date.now() + 900000), 900);
      }
      throw new Error("Incorrect passcode.");
    }

    cache.remove("pin-attempts");
    cache.remove("pin-blocked-until");
    const token = Utilities.getUuid() + Utilities.getUuid();
    cache.put("owner-session-" + token, "owner", 21600);
    return {token: token};
  } finally {
    lock.releaseLock();
  }
}

function assertOwner_(token) {
  if (!token || CacheService.getScriptCache().get("owner-session-" + token) !== "owner") {
    throw new Error("Owner access expired. Unlock again to make changes.");
  }
}

function sheet_() {
  const sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName("Receipts");
  if (!sheet) throw new Error("The Receipts sheet is missing.");
  return sheet;
}

function uploadFolder_() {
  return DriveApp.getFolderById(DRIVE_FOLDER_ID);
}

function publicReceipts() {
  const sheet = sheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const timezone = Session.getScriptTimeZone();
  return sheet.getRange(2, 1, lastRow - 1, RECEIPT_HEADERS.length)
    .getValues()
    .map(function (row) {
      const date = row[2] instanceof Date ?
        Utilities.formatDate(row[2], timezone, "yyyy-MM-dd") : String(row[2]);
      return {
        id: String(row[0]),
        no: String(row[1]),
        date: date,
        name: String(row[3]),
        amt: Number(row[4]),
        why: String(row[5] || ""),
        off: String(row[6] || ""),
        scans: parseDocuments_(row[7]),
        updated: Number(row[8]) || 0,
      };
    });
}

function parseDocuments_(value) {
  if (!value) return [];
  try {
    const documents = JSON.parse(String(value));
    if (!Array.isArray(documents) || documents.some(function (document) {
      return !document ||
        typeof document.id !== "string" ||
        !/^[a-zA-Z0-9_-]+$/.test(document.id) ||
        typeof document.name !== "string" ||
        !/^(?:image\/[a-zA-Z0-9.+-]+|application\/pdf)$/.test(document.contentType);
    })) {
      throw new Error("Invalid receipt document metadata.");
    }
    return documents;
  } catch (error) {
    throw new Error("A receipt contains invalid document metadata. Fix the sheet row before continuing.");
  }
}

function saveReceipt(payload, token) {
  assertOwner_(token);
  const dateParts = payload && String(payload.date || "").match(/^(\d{4})-(\d\d)-(\d\d)$/);
  const parsedDate = dateParts ? new Date(
    Number(dateParts[1]), Number(dateParts[2]) - 1, Number(dateParts[3])
  ) : null;
  const validDate = parsedDate && parsedDate.getFullYear() === Number(dateParts[1]) &&
    parsedDate.getMonth() === Number(dateParts[2]) - 1 &&
    parsedDate.getDate() === Number(dateParts[3]);
  if (!payload || !/^[a-zA-Z0-9_-]{1,80}$/.test(String(payload.id || "")) ||
      !/^\d{1,12}$/.test(String(payload.no || "")) ||
      !validDate ||
      !String(payload.name || "").trim() ||
      !Number.isFinite(Number(payload.amt)) || Number(payload.amt) <= 0 ||
      !Array.isArray(payload.scans) || payload.scans.length > MAX_FILES_PER_RECEIPT ||
      payload.scans.some(function (document) {
        return !document || typeof document !== "object" ||
          (document.id && typeof document.id !== "string") ||
          (document.dataUrl && typeof document.dataUrl !== "string");
      })) {
    throw new Error("Enter a valid receipt number, date, name, amount, and documents.");
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  const createdFiles = [];
  try {
    const sheet = sheet_();
    const rows = sheet.getLastRow() > 1 ?
      sheet.getRange(2, 1, sheet.getLastRow() - 1, RECEIPT_HEADERS.length).getValues() : [];
    const existing = rows.find(function (row) {
      return String(row[0]) === String(payload.id);
    });
    const duplicate = rows.some(function (row) {
      return String(row[1]) === String(payload.no) &&
        String(row[0]) !== String(payload.id);
    });
    if (duplicate) throw new Error("That AR number is already in the log.");

    const previousDocuments = existing ? parseDocuments_(existing[7]) : [];
    const previousById = {};
    let uploadBytes = 0;
    previousDocuments.forEach(function (document) {
      previousById[document.id] = document;
    });
    const retainedIds = {};
    const documents = payload.scans.map(function (document) {
      if (document.id && previousById[document.id]) {
        retainedIds[document.id] = true;
        return previousById[document.id];
      }
      if (!document.dataUrl) throw new Error("A receipt document is missing its data.");
      const match = String(document.dataUrl).match(/^data:(image\/[a-zA-Z0-9.+-]+|application\/pdf);base64,([A-Za-z0-9+/=]+)$/);
      if (!match) throw new Error("A document must be an image or PDF.");
      const bytes = Utilities.base64Decode(match[2]);
      if (bytes.length > MAX_FILE_BYTES) {
        throw new Error("Each document must be no larger than 4 MB.");
      }
      uploadBytes += bytes.length;
      if (uploadBytes > MAX_UPLOAD_BYTES_PER_SAVE) {
        throw new Error("New documents in one save must total no more than 6 MB.");
      }
      const mimeType = match[1].toLowerCase();
      const blob = Utilities.newBlob(
        bytes,
        mimeType,
        String(document.name || "receipt-document").slice(0, 120)
      );
      const file = uploadFolder_().createFile(blob);
      createdFiles.push(file);
      return {
        id: file.getId(),
        name: file.getName(),
        contentType: mimeType,
      };
    });

    const record = [
      String(payload.id),
      String(payload.no),
      String(payload.date),
      String(payload.name).trim().slice(0, 200),
      Number(payload.amt),
      String(payload.why || "").trim().slice(0, 500),
      String(payload.off || "").trim().slice(0, 200),
      JSON.stringify(documents),
      Date.now(),
    ];
    if (existing) {
      const rowNumber = rows.indexOf(existing) + 2;
      sheet.getRange(rowNumber, 1, 1, RECEIPT_HEADERS.length).setValues([record]);
    } else {
      sheet.appendRow(record);
    }

    previousDocuments.forEach(function (document) {
      if (!retainedIds[document.id] && !documents.some(function (saved) {
        return saved.id === document.id;
      })) {
        try {
          DriveApp.getFileById(document.id).setTrashed(true);
        } catch (error) {
          console.error("Could not remove deleted receipt document: " + error);
        }
      }
    });
    return {ok: true};
  } catch (error) {
    createdFiles.forEach(function (file) {
      try {
        file.setTrashed(true);
      } catch (cleanupError) {
        console.error("Could not clean up an incomplete upload: " + cleanupError);
      }
    });
    throw error;
  } finally {
    lock.releaseLock();
  }
}

function deleteReceipt(id, token) {
  assertOwner_(token);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = sheet_();
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return {ok: true};
    const rows = sheet.getRange(2, 1, lastRow - 1, RECEIPT_HEADERS.length).getValues();
    const index = rows.findIndex(function (row) {
      return String(row[0]) === String(id);
    });
    if (index < 0) return {ok: true};
    parseDocuments_(rows[index][7]).forEach(function (document) {
      try {
        DriveApp.getFileById(document.id).setTrashed(true);
      } catch (error) {
        console.error("Could not remove receipt document: " + error);
      }
    });
    sheet.deleteRow(index + 2);
    return {ok: true};
  } finally {
    lock.releaseLock();
  }
}

function publicDocument(id) {
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(String(id))) {
    throw new Error("Invalid document.");
  }
  const isAttached = publicReceipts().some(function (receipt) {
    return receipt.scans.some(function (document) {
      return document.id === String(id);
    });
  });
  if (!isAttached) throw new Error("This document is not attached to a public receipt.");
  const file = DriveApp.getFileById(String(id));
  const blob = file.getBlob();
  return {
    name: file.getName(),
    contentType: blob.getContentType(),
    data: Utilities.base64Encode(blob.getBytes()),
  };
}
