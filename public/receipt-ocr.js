(function () {
  "use strict";

  function cleanText(value) {
    return String(value || "")
      .replace(/[\r\t]+/g, " ")
      .replace(/[ ]{2,}/g, " ")
      .trim();
  }

  function isoDate(month, day, year) {
    month = Number(month);
    day = Number(day);
    year = Number(year);
    if (year < 100) year += year < 50 ? 2000 : 1900;
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 ||
        date.getDate() !== day) return "";
    return year + "-" + String(month).padStart(2, "0") + "-" +
      String(day).padStart(2, "0");
  }

  function cleanAmount(value) {
    const number = Number(String(value || "")
      .replace(/[Oo]/g, "0")
      .replace(/[Il]/g, "1")
      .replace(/,/g, ""));
    return Number.isFinite(number) && number > 0 ? number.toFixed(2) : "";
  }

  function parseReceiptText(text) {
    text = String(text || "");
    const normalized = cleanText(text.replace(/\n+/g, " "));
    const result = {no: "", date: "", name: "", amt: "", why: "", off: ""};

    const receiptNo = normalized.match(
      /(?:acknowledg(?:e)?ment\s+receipt\s*(?:no\.?|number|#)|\bAR\s*(?:no\.?|#))\s*[:#-]?\s*([0-9OIl]{1,10})/i
    );
    if (receiptNo) result.no = receiptNo[1].replace(/[O]/gi, "0").replace(/[Il]/g, "1");

    let date = normalized.match(
      /\bdate\s*[:.]?\s*(\d{1,2})[/. -](\d{1,2})[/. -](\d{2,4})\b/i
    );
    if (date) {
      result.date = isoDate(date[1], date[2], date[3]);
    } else {
      date = normalized.match(/\bdate\s*[:.]?\s*(\d{4})[/. -](\d{1,2})[/. -](\d{1,2})\b/i);
      if (date) result.date = isoDate(date[2], date[3], date[1]);
    }

    const recipient = normalized.match(
      /\bI\s*,\s*([\s\S]{2,100}?)\s*,?\s*(?:I\s+)?hereby\s+acknowledge\b/i
    );
    if (recipient) {
      result.name = cleanText(recipient[1]).replace(/^[,;:_\-\s]+|[,;:_\-\s]+$/g, "");
    }

    const paymentStart = normalized.search(/\bas payment for\b/i);
    const received = paymentStart >= 0 ?
      normalized.slice(0, paymentStart) : normalized;
    let amount = received.match(
      /\(\s*(?:(?:PHP|P|₱)\s*)?([\dOIl,]+(?:\.\d{1,2})?)\s*\)/i
    );
    if (!amount) {
      amount = received.match(/\b(?:PHP|P|₱)\s*([\dOIl,]+(?:\.\d{1,2})?)/i);
    }
    if (amount) result.amt = cleanAmount(amount[1]);

    if (paymentStart >= 0) {
      let reason = normalized.slice(paymentStart + "as payment for".length)
        .split(/\bSignature above printed name\b/i)[0]
        .split(/[.;]/)[0]
        .replace(/[_-]{2,}/g, " ")
        .trim();
      if (reason.length > 100) reason = reason.slice(0, 100).trim();
      result.why = reason;
    }

    const lines = text.split(/\r?\n/).map(cleanText).filter(Boolean);
    const officerLine = lines.findIndex((line) => /SSG\s+Officer/i.test(line));
    if (officerLine > 0) {
      for (let i = officerLine - 1; i >= Math.max(0, officerLine - 3); i--) {
        const candidate = lines[i]
          .replace(/signature above printed name.*/i, "")
          .replace(/[_-]{2,}/g, " ")
          .trim();
        if (candidate && !/^(?:date|acknowledg|supreme student government)/i.test(candidate)) {
          result.off = candidate;
          break;
        }
      }
    }

    return result;
  }

  window.parseReceiptText = parseReceiptText;
})();
