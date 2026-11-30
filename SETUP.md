# Remember-All — setup (one time)

Remember-All has its **own** Firebase project, separate from Thriftaholics.

## 1. Put the app on GitHub
1. GitHub → **+** → **New repository** → name `Remember-All` → **Public** → **Create repository** (skip if it already exists).
2. **Add file → Upload files** → drag in everything from the unzipped folder (keep the `css`, `js`, `lib`, `icons` folders) → **Commit changes**.
3. **Settings → Pages** → Branch: **main** → **Save**. After a minute the app is at https://jorge-e-t.github.io/Remember-All/

> **Later updates:** upload everything **except `firebase-config.js`** (your filled-in copy stays on GitHub).

## 2. Make the Remember-All Firebase project
1. Go to https://console.firebase.google.com → **Create a project** (or **Add project**).
2. Name it `Remember-All` → **Continue**. Google Analytics: turn it **off** → **Create project** → **Continue**.
3. On the project’s home page click the **</>** (Web) button.
   Nickname `Remember-All` → leave “Firebase Hosting” **unticked** → **Register app**.
4. Firebase shows a box with `const firebaseConfig = { … };`. Keep this page open.
5. On GitHub, open your **Remember-All** repo → click **firebase-config.js** → the ✏️ pencil (Edit).
6. Replace the six lines that say `PASTE_…` with the six lines between `{` and `}` from Firebase
   (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`). Keep the `window.FIREBASE_CONFIG = {` line and the `};` at the end.
7. **Commit changes**.
   (Lost the Firebase box? ⚙️ **Project settings** → **General** → scroll to **Your apps** → **Config**.)

## 3. Turn on sign-in and make your cloud account
1. In Firebase, left menu **Build → Authentication** → **Get started**.
2. **Sign-in method** tab → **Email/Password** → switch **Enable** on → **Save**.
3. **Users** tab → **Add user** → your e-mail and a cloud password (write it down) → **Add user**.
4. **Settings** tab → **Authorized domains** → **Add domain** → `jorge-e-t.github.io` → **Add**.

## 4. Make the database
1. Left menu **Build → Firestore Database** → **Create database**.
2. Location: **nam5 (United States)** → **Next** → **Start in production mode** → **Create**.
3. **Rules** tab → delete everything there and paste:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /remember_users/{uid}/{document=**} {
      allow read, write: if request.auth != null && request.auth.uid == uid;
    }
  }
}
```
4. **Publish**.

## 5. Turn on sync
- **First device (PC):** open the app → create your Remember-All password → **Settings → ☁️ Cloud sync** → the cloud e-mail + password from part 3 → **Turn on sync**.
- **Every other device (phone):** open the app → on the first screen tap **“I already use Remember-All on another device”** → cloud e-mail, cloud password and your Remember-All password → **Join**.
- A device that already has your list (same Remember-All password): just **Settings → ☁️ Cloud sync → Turn on sync**.

## 6. Google Calendar (optional)
Use the **Remember-All** project here too — it’s the same project as in Firebase.
1. https://console.cloud.google.com → project picker at the top → **Remember-All**.
2. ☰ → **APIs & Services → Library** → search **Google Calendar API** → **Enable**.
3. ☰ → **APIs & Services → OAuth consent screen** (or **Google Auth Platform**) → **Get started**.
   App name `Remember-All`, your Gmail as support e-mail → **Audience: External** → your e-mail as contact → agree → **Create**.
4. **Audience** → **Test users** → **Add users** → your Gmail → **Save**.
5. **Clients** → **Create client** → **Web application** → name `Remember-All` →
   **Authorized JavaScript origins** → **Add URI** → `https://jorge-e-t.github.io` → **Create**. Copy the **Client ID** (ends in `.apps.googleusercontent.com`).
6. In Remember-All → **Settings → 📅 Google Calendar** → paste the Client ID → **Connect Google Calendar**.
   Google says “hasn’t verified this app” — normal for your own app: **Continue**, tick the calendar box, **Continue**.
7. Phone: Google Calendar app → ☰ → make sure **Remember-All** is ticked.

## Handy extras
- **Home-screen shortcuts (Android):** long-press the Remember-All icon → *New reminder*, *Say a reminder*, *Log a payment* or *Search*.
- **Search:** 🔍 in the top bar, or **Ctrl K** / **/** on a computer.

Never upload backup `.json` files to the repo.
