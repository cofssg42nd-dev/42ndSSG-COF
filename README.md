# 42nd SSG Acknowledgement Receipt Log

A no-cost static receipt log hosted with GitHub Pages. It stores receipts and uploaded images/PDFs in the current browser using IndexedDB.

## Important storage and privacy notes

- Data is local to one browser profile on one device. It is not shared or synchronized with other users or devices.
- Clearing the browser's site data or losing the device can delete receipts. Use **Backup** regularly and store the downloaded JSON backup somewhere safe. **Restore** merges receipt records and skips AR numbers already present.
- The passcode is a basic convenience gate in the website, not a security boundary. A visitor who can inspect or change the page can bypass it. Do not rely on it to protect confidential files.
- Files are limited to 10 MB each; total saved data depends on available browser storage.
- Receipt photos are enhanced in the browser (upscaled, contrast-normalized, and tried in grayscale and black-and-white OCR passes) using Tesseract.js. The first scan needs an internet connection to download the free OCR engine. Review the extracted values before saving each receipt. PDFs are attached but not OCR-scanned.
- The log and monthly report show total cash movement: all receipt amounts are added together without a Received/Given classification.

## Publish with GitHub Pages

1. In the GitHub repository, open **Settings → Pages** and set the source to **GitHub Actions**.
2. Push changes to `main`. The Pages workflow publishes the `public` folder.
3. Open the **Actions** tab and wait for **Deploy static site to GitHub Pages** to succeed.
4. Visit `https://cofssg42nd-dev.github.io/42ndSSG-COF/`.

No Firebase project, billing account, or command-line deployment is needed.
