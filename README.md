# 42nd SSG Acknowledgement Receipt Log

The GitHub Pages build is device-local. To publish owner uploads publicly across devices at no cost, deploy the shared version in `apps-script/`. It stores receipt rows in a Google Sheet and files in a private Google Drive folder; the public Apps Script site reads those records and serves only files attached to receipts.

## Set up the shared Google Apps Script site

1. Sign in to the Google account that should own the receipt data and open [script.google.com](https://script.google.com/). Create a **New project**.
2. Open `apps-script/Code.gs` in this repository. Copy all of its contents into the Apps Script editor's `Code.gs`, replacing the starter code.
3. In Apps Script, click **+** beside Files → **HTML**. Name the file `index` (Apps Script adds the `.html` extension). Copy all of `apps-script/index.html` into it.
   The HTML loads the app's public CSS and JavaScript from this repository's GitHub Pages site; make sure GitHub Pages is enabled and its latest deployment has succeeded.
4. The spreadsheet and Drive folder IDs are already configured at the top of `Code.gs` as `SPREADSHEET_ID` and `DRIVE_FOLDER_ID`. In the editor toolbar, select `setupStorage` and click **Run**. Review and approve Google's authorization prompt. This checks access to those exact items and prepares a `Receipts` tab in the existing spreadsheet; it does not create another folder or spreadsheet. The Google account running the script must have edit access to the sheet and contributor access to the folder.
5. In Apps Script, open **Project Settings** (gear icon) → **Script Properties** → **Add script property**. Add:

   | Property | Value |
   | --- | --- |
   | `OWNER_PIN` | A new private 8–12 digit passcode |

   Save the property. Use a new code, because the earlier short code was included in browser code and must be considered public. The new PIN is kept in server-side script properties and is not placed in the website source. Owner access will reject the old short code; enter this new PIN on the shared web app.

6. Click **Deploy → New deployment**. Select the gear beside **Select type**, choose **Web app**, and set:
   - **Execute as:** Me
   - **Who has access:** Anyone

   Click **Deploy** and approve any authorization prompt. Copy the **Web app URL** and open it to use the shared public receipt site.
7. When changing the Apps Script code later, use **Deploy → Manage deployments → Edit → New version → Deploy** to publish the update.

Google may restrict anonymous web apps for some school or Workspace accounts. If **Anyone** is unavailable, the account administrator must allow public Apps Script web apps, or viewers will need to sign in.

## Important privacy and usage notes

- The spreadsheet and Drive folder remain private to the Google account. The public website displays receipt information and serves documents attached to receipts to any visitor.
- Do not upload documents containing confidential information. The 8–12 digit passcode is rate-limited but is still a shared passcode, not individual identity verification.
- Images and PDFs are limited to 4 MB each, 6 MB of new uploads per save, and 10 files per receipt. Apps Script, Google Drive, and Google Sheets have free-account quotas and rate limits; Google may change them.
- Receipt photos are enhanced in the browser and OCR-scanned one at a time. The first scan needs an internet connection to load Tesseract.js. Review each scan and save it before the next photo is processed. PDFs are attached but not OCR-scanned.
- If you have existing records in the GitHub Pages device-local version, download **Backup** there. Restore is available to the owner on the shared site; existing AR numbers are skipped.
- GitHub Pages cannot itself share browser-local data. Use the Apps Script **Web app URL** for the public shared site.
