# 42nd SSG Acknowledgement Receipt Log

A Firebase-hosted receipt ledger with public read-only access and passcode-protected receipt editing and document uploads.

## What is protected

The four-digit passcode is checked by a Cloud Function and is not included in the website source. Failed attempts are rate-limited per IP. Successful verification creates an owner sign-in; Firestore and Storage rules reject edits and uploads from anyone without that owner claim.

The public-read behavior follows the supplied AR log: receipt details and uploaded documents are visible to anyone who can access the website. Do not upload documents containing information that should remain confidential. A four-digit shared code is not a replacement for individual accounts or strong authentication.

## Firebase setup

1. Create a Firebase project and register a Web app.
2. Enable Firebase Authentication, Firestore, Firebase Storage, and Firebase App Check (reCAPTCHA v3). Cloud Functions deployment requires the Blaze billing plan.
3. Replace the placeholder values in `public/firebase-config.js` with the Web app config and your reCAPTCHA v3 site key. These browser config values are public; never put service-account keys or the passcode here.
4. Replace `YOUR_FIREBASE_PROJECT_ID` in `.firebaserc` with the project ID. Add the Hosting domain to the reCAPTCHA allowed domains.
5. Install the Firebase CLI, sign in, and set the two Functions secrets:

   ```sh
   npm install -g firebase-tools
   firebase login
   firebase functions:secrets:set UPLOAD_PIN
   firebase functions:secrets:set PIN_RATE_LIMIT_SALT
   ```

   Enter the chosen passcode when prompted for `UPLOAD_PIN`. For `PIN_RATE_LIMIT_SALT`, enter a long random value; generate one locally with `openssl rand -hex 32`.

6. Deploy from the project root:

   ```sh
   firebase deploy
   ```

The deploy publishes the Hosting site, owner-verification function, and database/storage rules. Once deployed, the website is available at the Firebase Hosting URL shown by the CLI.

## Data and files

Receipts are stored in Firestore at `receipts/{id}`. Uploaded images and PDFs are stored in Firebase Storage under `receipts/{id}/`. Files are limited to 10 MB each. Since read access is public, both receipt records and file URLs can be viewed without the passcode.
