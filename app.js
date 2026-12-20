import { initializeApp } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js";
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  signInAnonymously,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js";
import {
  getDatabase,
  ref,
  get,
  set,
  remove
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

// --- Constants ---
// Salted PBKDF2-SHA-256 verifier (avoids storing the plaintext code in source)
const CODE_VERIFIER = {
  salt: "X5uVQ6AeNYXaKinDxSD2ZQ==",
  hash: "WfTMkamRRYJoCGmqWFrKV3WN7t8eO94DGzyL2ElxZbI=",
  iterations: 150000
};
const STORAGE_KEYS = {
  verified: "ambika_one_time_verified",
  items: "ambika_stored_items",
  lastSync: "ambika_last_sync_ms",
  iosBannerDismissed: "ambika_ios_banner_dismissed"
};
const AUTO_SYNC_INTERVAL_MS = 60_000;
const INVALID_RTDB_KEY_RE = /[.#$\[\]/]/;

// --- Firebase Setup ---
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

// Keep authenticated session persisted in browser storage across restarts
setPersistence(auth, browserLocalPersistence).catch((err) => {
  console.warn("Could not set local persistence:", err);
});

// --- App State ---
let currentItems = loadCachedItems();
let selectedEditItemName = null;
let currentView = "loading";
let deferredInstallPrompt = null;
let isSyncing = false;

// --- DOM Elements ---
const views = {
  loading: document.getElementById("view-loading"),
  login: document.getElementById("view-login"),
  home: document.getElementById("view-home"),
  items: document.getElementById("view-items"),
  edit: document.getElementById("view-edit")
};

// One-time code elements
const loginForm = document.getElementById("login-form");
const passcodeInput = document.getElementById("passcode-input");
const togglePasswordBtn = document.getElementById("toggle-password-btn");
const loginError = document.getElementById("login-error");
const loginSubmitBtn = document.getElementById("login-submit-btn");

// Home elements
const networkBadge = document.getElementById("network-badge");
const itemCountText = document.getElementById("item-count-text");
const lastSyncText = document.getElementById("last-sync-text");
const syncNowBtn = document.getElementById("sync-now-btn");
const navItemsBtn = document.getElementById("nav-items-btn");
const navEditBtn = document.getElementById("nav-edit-btn");
const androidInstallBanner = document.getElementById("android-install-banner");
const androidInstallBtn = document.getElementById("android-install-btn");
const iosInstallBanner = document.getElementById("ios-install-banner");
const iosDismissBtn = document.getElementById("ios-dismiss-btn");

// Items list elements
const itemsBackBtn = document.getElementById("items-back-btn");
const itemsSyncBtn = document.getElementById("items-sync-btn");
const searchInput = document.getElementById("search-input");
const clearSearchBtn = document.getElementById("clear-search-btn");
const itemsListEl = document.getElementById("items-list");
const itemsEmptyEl = document.getElementById("items-empty");

// Edit items elements
const editBackBtn = document.getElementById("edit-back-btn");
const editClearBtn = document.getElementById("edit-clear-btn");
const entryForm = document.getElementById("entry-form");
const itemNameInput = document.getElementById("item-name-input");
const itemRateInput = document.getElementById("item-rate-input");
const entryError = document.getElementById("entry-error");
const addItemBtn = document.getElementById("add-item-btn");
const editItemsListEl = document.getElementById("edit-items-list");
const editEmptyEl = document.getElementById("edit-empty");
const deleteItemBtn = document.getElementById("delete-item-btn");

// Modal & Toast
const confirmModal = document.getElementById("confirm-modal");
const confirmMessage = document.getElementById("confirm-message");
const confirmCancelBtn = document.getElementById("confirm-cancel-btn");
const confirmOkBtn = document.getElementById("confirm-ok-btn");
const toastEl = document.getElementById("toast");

let toastTimer = null;

// --- Service Worker Registration ---
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((err) => {
      console.warn("Service worker registration failed:", err);
    });
  });
}

// --- View Navigation ---
function showView(name) {
  currentView = name;
  Object.entries(views).forEach(([key, el]) => {
    el.classList.toggle("active", key === name);
  });

  if (name === "home") {
    updateHomeStatus();
  } else if (name === "items") {
    renderItemsList();
  } else if (name === "edit") {
    renderEditList();
  }
}

// --- Toast ---
function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.add("hidden");
  }, 2600);
}

// --- Local Cache Helpers (Repo.java equivalent) ---
function sortItems(items) {
  return [...items].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  );
}

function loadCachedItems() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.items);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return sortItems(
      parsed
        .filter((it) => it && typeof it.name === "string")
        .map((it) => ({
          name: it.name,
          rate: Number.isFinite(Number(it.rate)) ? Number(it.rate) : 0
        }))
    );
  } catch {
    return [];
  }
}

function saveCachedItems(items) {
  currentItems = sortItems(items);
  localStorage.setItem(STORAGE_KEYS.items, JSON.stringify(currentItems));
  updateHomeStatus();
}

function upsertLocalItem(name, rate) {
  const next = [...currentItems];
  const idx = next.findIndex((it) => it.name.toLowerCase() === name.toLowerCase());
  if (idx >= 0) {
    next[idx] = { name, rate };
  } else {
    next.push({ name, rate });
  }
  saveCachedItems(next);
}

function removeLocalItem(name) {
  const next = currentItems.filter((it) => it.name.toLowerCase() !== name.toLowerCase());
  saveCachedItems(next);
}

// --- Network & Status ---
function updateNetworkBadge() {
  const online = navigator.onLine;
  networkBadge.textContent = online ? "Online" : "Offline";
  networkBadge.classList.toggle("badge-online", online);
  networkBadge.classList.toggle("badge-offline", !online);
}

function updateHomeStatus() {
  updateNetworkBadge();
  const count = currentItems.length;
  itemCountText.textContent = `${count} ${count === 1 ? "item" : "items"}`;

  const lastSyncMs = Number(localStorage.getItem(STORAGE_KEYS.lastSync) || "0");
  if (!lastSyncMs) {
    lastSyncText.textContent = "Not synced yet";
  } else {
    const formatted = new Date(lastSyncMs).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit"
    });
    lastSyncText.textContent = `Last synced at ${formatted}`;
  }
}

window.addEventListener("online", () => {
  updateNetworkBadge();
  if (isDeviceVerified()) {
    syncFromFirebase({ silent: true });
  }
});

window.addEventListener("offline", updateNetworkBadge);

// --- Firebase Sync (MainActivity.syncLocalDatabaseWithFirebase equivalent) ---
async function syncFromFirebase({ silent = false } = {}) {
  if (!isDeviceVerified() || isSyncing) return;
  if (!navigator.onLine) {
    if (!silent) showToast("Offline — showing cached items");
    return;
  }

  isSyncing = true;
  syncNowBtn.disabled = true;
  itemsSyncBtn.disabled = true;

  try {
    const user = await ensureFirebaseAuth();
    if (!user) {
      if (!silent) showToast("Error: Unable to connect to Firebase");
      return;
    }

    const snapshot = await get(ref(db, "items"));
    const firebaseItems = [];

    if (snapshot.exists()) {
      const data = snapshot.val();
      if (data && typeof data === "object") {
        for (const [name, rawVal] of Object.entries(data)) {
          const parsedRate = Number(rawVal);
          firebaseItems.push({
            name,
            rate: Number.isFinite(parsedRate) ? parsedRate : 0
          });
        }
      }
    }

    localStorage.setItem(STORAGE_KEYS.lastSync, String(Date.now()));
    saveCachedItems(firebaseItems);

    if (currentView === "items") renderItemsList();
    if (currentView === "edit") renderEditList();

    if (!silent) {
      showToast(`Sync complete: ${firebaseItems.length} items`);
    }
  } catch (err) {
    console.error("Sync failed:", err);
    if (!silent) {
      showToast(`Sync failed: ${err.message || "Permission denied"}`);
    }
  } finally {
    isSyncing = false;
    syncNowBtn.disabled = false;
    itemsSyncBtn.disabled = false;
    updateHomeStatus();
  }
}

function maybeAutoSync() {
  if (!auth.currentUser || !navigator.onLine) return;
  const lastSyncMs = Number(localStorage.getItem(STORAGE_KEYS.lastSync) || "0");
  if (Date.now() - lastSyncMs >= AUTO_SYNC_INTERVAL_MS) {
    syncFromFirebase({ silent: true });
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    maybeAutoSync();
  }
});

// --- One-Time Verification & Anonymous Firebase Auth ---
let authPromise = null;

function isDeviceVerified() {
  return localStorage.getItem(STORAGE_KEYS.verified) === "1";
}

function ensureFirebaseAuth() {
  if (auth.currentUser) {
    return Promise.resolve(auth.currentUser);
  }
  if (!navigator.onLine) {
    return Promise.resolve(null);
  }
  if (!authPromise) {
    authPromise = signInAnonymously(auth)
      .then((cred) => cred.user)
      .catch((err) => {
        console.error("Anonymous sign-in failed:", err);
        return null;
      })
      .finally(() => {
        authPromise = null;
      });
  }
  return authPromise;
}

onAuthStateChanged(auth, (user) => {
  if (!isDeviceVerified()) return;
  if (user) {
    maybeAutoSync();
    if (currentItems.length === 0) {
      syncFromFirebase({ silent: true });
    }
  }
});

// Boot directly to Home if already verified on this device, otherwise ask once
if (isDeviceVerified()) {
  showView("home");
  ensureFirebaseAuth().then((user) => {
    if (!user && navigator.onLine) {
      showToast("Error: Unable to sign in to Firebase");
    }
  });
} else {
  showView("login");
}

togglePasswordBtn.addEventListener("click", () => {
  const isHidden = passcodeInput.type === "password";
  passcodeInput.type = isHidden ? "text" : "password";
  togglePasswordBtn.textContent = isHidden ? "Hide" : "Show";
  togglePasswordBtn.setAttribute("aria-label", isHidden ? "Hide code" : "Show code");
});

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function verifyCode(entered) {
  const enc = new TextEncoder();
  const salt = base64ToBytes(CODE_VERIFIER.salt);
  const expected = base64ToBytes(CODE_VERIFIER.hash);
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(entered),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: CODE_VERIFIER.iterations, hash: "SHA-256" },
      key,
      256
    )
  );
  return constantTimeEqual(derived, expected);
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.classList.add("hidden");

  const entered = passcodeInput.value.trim();
  if (!entered) {
    loginError.textContent = "Code required";
    loginError.classList.remove("hidden");
    passcodeInput.focus();
    return;
  }

  loginSubmitBtn.disabled = true;
  loginSubmitBtn.textContent = "Verifying…";

  try {
    const isValid = await verifyCode(entered);
    if (!isValid) {
      loginError.textContent = "Incorrect code";
      loginError.classList.remove("hidden");
      passcodeInput.focus();
      return;
    }

    localStorage.setItem(STORAGE_KEYS.verified, "1");
    passcodeInput.value = "";
    showView("home");
    showToast("Verified — thank you!");

    const user = await ensureFirebaseAuth();
    if (user) {
      await syncFromFirebase({ silent: true });
    } else if (navigator.onLine) {
      showToast("Error: Unable to sign in to Firebase");
    }
  } catch (err) {
    console.error("Verification error:", err);
    loginError.textContent = "Verification failed in this browser.";
    loginError.classList.remove("hidden");
  } finally {
    loginSubmitBtn.disabled = false;
    loginSubmitBtn.textContent = "Verify";
  }
});

// --- Navigation Buttons ---
navItemsBtn.addEventListener("click", () => showView("items"));
navEditBtn.addEventListener("click", () => {
  clearEditSelection();
  showView("edit");
});
itemsBackBtn.addEventListener("click", () => showView("home"));
editBackBtn.addEventListener("click", () => showView("home"));

syncNowBtn.addEventListener("click", () => syncFromFirebase({ silent: false }));
itemsSyncBtn.addEventListener("click", () => syncFromFirebase({ silent: false }));

// --- Items View (Search & Render) ---
function formatRate(rate) {
  return `₹${Number(rate).toFixed(2)}`;
}

function renderItemsList() {
  const query = searchInput.value.trim().toLowerCase();
  clearSearchBtn.classList.toggle("hidden", query.length === 0);

  const filtered = query
    ? currentItems.filter(
        (item) =>
          item.name.toLowerCase().includes(query) ||
          String(item.rate).includes(query) ||
          formatRate(item.rate).toLowerCase().includes(query)
      )
    : currentItems;

  itemsListEl.replaceChildren();
  itemsEmptyEl.classList.toggle("hidden", filtered.length > 0);

  const frag = document.createDocumentFragment();
  for (const item of filtered) {
    const li = document.createElement("li");
    li.className = "item-row";
    li.tabIndex = 0;

    const nameSpan = document.createElement("span");
    nameSpan.className = "item-name";
    nameSpan.textContent = item.name;

    const rateSpan = document.createElement("span");
    rateSpan.className = "item-rate";
    rateSpan.textContent = formatRate(item.rate);

    li.append(nameSpan, rateSpan);
    li.addEventListener("click", () => {
      showToast(`${item.name}: ${formatRate(item.rate)}`);
    });
    frag.appendChild(li);
  }
  itemsListEl.appendChild(frag);
}

searchInput.addEventListener("input", renderItemsList);
clearSearchBtn.addEventListener("click", () => {
  searchInput.value = "";
  renderItemsList();
  searchInput.focus();
});

// --- Edit Items View ---
function clearEditSelection() {
  selectedEditItemName = null;
  itemNameInput.value = "";
  itemRateInput.value = "";
  entryError.classList.add("hidden");
  deleteItemBtn.disabled = true;
  renderEditList();
}

function renderEditList() {
  editItemsListEl.replaceChildren();
  editEmptyEl.classList.toggle("hidden", currentItems.length > 0);

  const frag = document.createDocumentFragment();
  for (const item of currentItems) {
    const li = document.createElement("li");
    li.className = "item-row";
    if (selectedEditItemName && selectedEditItemName.toLowerCase() === item.name.toLowerCase()) {
      li.classList.add("selected");
    }

    const nameSpan = document.createElement("span");
    nameSpan.className = "item-name";
    nameSpan.textContent = item.name;

    const rateSpan = document.createElement("span");
    rateSpan.className = "item-rate";
    rateSpan.textContent = formatRate(item.rate);

    li.append(nameSpan, rateSpan);
    li.addEventListener("click", () => {
      selectedEditItemName = item.name;
      itemNameInput.value = item.name;
      itemRateInput.value = String(item.rate);
      entryError.classList.add("hidden");
      deleteItemBtn.disabled = false;
      renderEditList();
    });
    frag.appendChild(li);
  }
  editItemsListEl.appendChild(frag);
}

editClearBtn.addEventListener("click", () => {
  clearEditSelection();
  itemNameInput.focus();
});

entryForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  entryError.classList.add("hidden");

  const name = itemNameInput.value.trim();
  const rateRaw = itemRateInput.value.trim();

  if (!name) {
    entryError.textContent = "Item name cannot be empty.";
    entryError.classList.remove("hidden");
    itemNameInput.focus();
    return;
  }

  if (INVALID_RTDB_KEY_RE.test(name)) {
    entryError.textContent = "Item name cannot contain . # $ [ ] /";
    entryError.classList.remove("hidden");
    itemNameInput.focus();
    return;
  }

  let rate = 0;
  if (rateRaw !== "") {
    rate = Number(rateRaw);
    if (!Number.isFinite(rate) || rate < 0) {
      entryError.textContent = "Enter a valid rate (e.g., 9.99).";
      entryError.classList.remove("hidden");
      itemRateInput.focus();
      return;
    }
  }

  addItemBtn.disabled = true;
  try {
    const user = await ensureFirebaseAuth();
    if (!user) {
      entryError.textContent = "Save failed: Unable to connect to Firebase.";
      entryError.classList.remove("hidden");
      return;
    }
    await set(ref(db, `items/${name}`), rate);
    upsertLocalItem(name, rate);
    localStorage.setItem(STORAGE_KEYS.lastSync, String(Date.now()));
    clearEditSelection();
    itemNameInput.focus();
    showToast(`Saved: ${name}`);
  } catch (err) {
    console.error("Failed to save item:", err);
    entryError.textContent = `Save failed: ${err.message || "Check connection or permissions."}`;
    entryError.classList.remove("hidden");
  } finally {
    addItemBtn.disabled = false;
  }
});

// Delete Confirmation Modal
function openDeleteModal(itemName) {
  confirmMessage.textContent = `Are you sure you want to delete '${itemName}'?`;
  confirmModal.classList.remove("hidden");
}

function closeDeleteModal() {
  confirmModal.classList.add("hidden");
}

deleteItemBtn.addEventListener("click", () => {
  if (!selectedEditItemName) return;
  openDeleteModal(selectedEditItemName);
});

confirmCancelBtn.addEventListener("click", closeDeleteModal);
confirmModal.addEventListener("click", (e) => {
  if (e.target === confirmModal) closeDeleteModal();
});

confirmOkBtn.addEventListener("click", async () => {
  if (!selectedEditItemName) return;
  const targetName = selectedEditItemName;
  confirmOkBtn.disabled = true;

  try {
    const user = await ensureFirebaseAuth();
    if (!user) {
      closeDeleteModal();
      showToast("Delete failed: Unable to connect to Firebase");
      return;
    }
    await remove(ref(db, `items/${targetName}`));
    removeLocalItem(targetName);
    localStorage.setItem(STORAGE_KEYS.lastSync, String(Date.now()));
    clearEditSelection();
    closeDeleteModal();
    showToast(`'${targetName}' deleted`);
  } catch (err) {
    console.error("Delete failed:", err);
    closeDeleteModal();
    showToast(`Delete failed: ${err.message || "Try again"}`);
  } finally {
    confirmOkBtn.disabled = false;
  }
});

// --- PWA Install Prompts (Android & iOS) ---
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  androidInstallBanner.classList.remove("hidden");
});

androidInstallBtn.addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  androidInstallBanner.classList.add("hidden");
});

window.addEventListener("appinstalled", () => {
  androidInstallBanner.classList.add("hidden");
  showToast("App installed!");
});

function setupIosInstallHint() {
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone = window.navigator.standalone === true ||
    window.matchMedia("(display-mode: standalone)").matches;
  const dismissed = localStorage.getItem(STORAGE_KEYS.iosBannerDismissed) === "1";

  if (isIos && !isStandalone && !dismissed) {
    iosInstallBanner.classList.remove("hidden");
  }
}

iosDismissBtn.addEventListener("click", () => {
  localStorage.setItem(STORAGE_KEYS.iosBannerDismissed, "1");
  iosInstallBanner.classList.add("hidden");
});

setupIosInstallHint();
