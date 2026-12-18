const crypto = require("node:crypto");
const {onCall, HttpsError} = require("firebase-functions/v2/https");
const {defineSecret} = require("firebase-functions/params");
const {initializeApp} = require("firebase-admin/app");
const {getAuth} = require("firebase-admin/auth");
const {getFirestore, Timestamp} = require("firebase-admin/firestore");

initializeApp();

const uploadPin = defineSecret("UPLOAD_PIN");
const rateLimitSalt = defineSecret("PIN_RATE_LIMIT_SALT");
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;

exports.verifyUploadPin = onCall({
  enforceAppCheck: true,
  maxInstances: 5,
  secrets: [uploadPin, rateLimitSalt],
}, async (request) => {
  const submitted = request.data && request.data.pin;
  if (typeof submitted !== "string" || !/^\d{4,12}$/.test(submitted)) {
    throw new HttpsError("invalid-argument", "Enter a valid passcode.");
  }

  const ip = request.rawRequest.ip || "unknown";
  const key = crypto.createHmac("sha256", rateLimitSalt.value())
      .update(ip)
      .digest("hex");
  const attemptsRef = getFirestore().collection("pinAttempts").doc(key);
  const now = Date.now();

  const allowed = await getFirestore().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(attemptsRef);
    const data = snapshot.data() || {};
    const windowStartedAt = data.windowStartedAt ?
      data.windowStartedAt.toMillis() : 0;
    const lockedUntil = data.lockedUntil ? data.lockedUntil.toMillis() : 0;

    if (lockedUntil > now) return false;
    const reset = now - windowStartedAt >= WINDOW_MS;
    const attempts = (reset ? 0 : data.attempts || 0) + 1;
    if (attempts > MAX_ATTEMPTS) return false;
    transaction.set(attemptsRef, {
      attempts,
      windowStartedAt: Timestamp.fromMillis(reset ? now : windowStartedAt),
      lockedUntil: Timestamp.fromMillis(attempts >= MAX_ATTEMPTS ? now + WINDOW_MS : 0),
    });
    return true;
  });

  if (!allowed) {
    throw new HttpsError("resource-exhausted", "Too many attempts. Try again later.");
  }

  const expected = uploadPin.value();
  const suppliedBuffer = Buffer.from(submitted);
  const expectedBuffer = Buffer.from(expected);
  const correct = suppliedBuffer.length === expectedBuffer.length &&
      crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);

  if (!correct) {
    throw new HttpsError("permission-denied", "Passcode is incorrect.");
  }

  await attemptsRef.delete();
  const token = await getAuth().createCustomToken("ar-log-owner", {owner: true});
  return {token};
});
