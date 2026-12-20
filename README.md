# Ambika Masale — Progressive Web App (PWA)

This folder (`docs/`) contains a zero-build static PWA version of the Android app that works on **iOS**, **Android**, and **Desktop** browsers and can be hosted for free on **GitHub Pages**.

---

## 1. Firebase Console Setup (One-Time)

1. Open [Firebase Console](https://console.firebase.google.com/) and select your **`ambika-list`** project.
2. **Register a Web App** (recommended):
   - Go to **Project Settings → Your apps → Add app (`</>`)**.
   - Copy the `appId` (and `apiKey` if different) into [`docs/firebase-config.js`](./firebase-config.js).
3. **Confirm Anonymous Sign-In is enabled**:
   - Go to **Authentication → Sign-in method → Anonymous** and verify it is enabled (already used by the Android app).
   - The app prompts once per device for the fixed code (verified via salted PBKDF2 hash `CODE_VERIFIER` in [`docs/app.js`](./app.js)) and remembers verification in `localStorage`.
4. **Authorize your GitHub Pages domain**:
   - Go to **Authentication → Settings → Authorized domains → Add domain**.
   - Add `<your-github-username>.github.io` (and `localhost` if testing locally).
5. **Check Realtime Database Rules**:
   - Ensure authenticated users can read/write `/items`:
     ```json
     {
       "rules": {
         "items": {
           ".read": "auth != null",
           ".write": "auth != null"
         }
       }
     }
     ```
   - To lock writes to only your specific account UID, replace `"auth != null"` with `"auth != null && auth.uid === 'YOUR_USER_UID'"`.

---

## 2. Deploy Free on GitHub Pages

1. Push this repository (including the `docs/` folder) to GitHub.
2. Open your repository on GitHub → **Settings → Pages**.
3. Under **Build and deployment**:
   - **Source**: `Deploy from a branch`
   - **Branch**: `main` (or your default branch) and folder **`/docs`**
4. Click **Save**. Within ~1 minute, your app will be live at:
   `https://<your-github-username>.github.io/<repo-name>/`

---

## 3. Install on iOS & Android

- **Android (Chrome)**: Open the GitHub Pages URL and tap **Install** (or Chrome menu `⋮` → **Add to Home screen / Install app**).
- **iOS (Safari)**: Open the GitHub Pages URL in Safari, tap the **Share** icon (`↑`), and select **Add to Home Screen**.

---

## 4. Test Locally

Service Workers require `https://` or `http://localhost`:

```bash
cd docs
python3 -m http.server 8080
```

Then open `http://localhost:8080` in your browser.
