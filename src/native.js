import { registerPlugin, Capacitor } from '@capacitor/core';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Geolocation } from '@capacitor/geolocation';
import { CameraPreview } from '@capacitor-community/camera-preview';
import { App } from '@capacitor/app';
import { BarcodeScanner, BarcodeFormat } from '@capacitor-mlkit/barcode-scanning';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { CapacitorUpdater } from '@capgo/capacitor-updater';

// Exposes a small, promise-based bridge the plain app.js script can call.
// Falls back gracefully if running in a plain desktop browser during development.

// direction: 'FRONT' for a worker's own selfie, 'REAR' when Site HR photographs the
// worker on HR's phone (assisted registration).
async function takeSelfie(direction) {
  if (!Capacitor.isNativePlatform()) return captureWebPhoto(direction === 'REAR' ? 'environment' : 'user', 960);
  try {
    const photo = await Camera.getPhoto({
      quality: 70,
      allowEditing: false,
      resultType: CameraResultType.DataUrl,
      source: CameraSource.Camera, // forces live camera, never the gallery (FR-K05)
      direction: direction === 'REAR' ? 'REAR' : 'FRONT',
      saveToGallery: false,
    });
    return { ok: true, dataUrl: photo.dataUrl };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Camera unavailable or permission denied' };
  }
}

// ---- Live camera preview, for hands-free punch selfies. The native preview renders
// BEHIND the WebView (toBack: true); app.js makes the page background transparent
// over the preview area so it shows through, with an HTML circle guide on top.
//
// In a plain browser (the worker PWA at manpower.thesachdevgroup.com/worker, served
// since 2026-12-01 for iPhones with no Store/signing budget — see server.js), there is
// no native layer "behind the WebView" to begin with: @capacitor-community/camera-
// preview's web fallback instead inserts a real <video> element into the page, into
// whichever container its `parent` option names. We never passed one, so on web it
// tried to append the video into a null container and silently never showed anything,
// even though getUserMedia permission was granted (2026-12-04, Harpreet: "camera access
// mil raha h but show nhi ho raha h" on both desktop and Android browsers). `parent` is
// web-only — ignored on native, where toBack already does the real work. ----

const CAMERA_PREVIEW_PARENT_ID = 'camera-preview-parent';

function cameraError(error) {
  if (error.name === 'NotAllowedError') return 'Camera access is blocked. Allow Camera for this site, then try again.';
  if (error.name === 'NotFoundError') return 'No camera was found on this device.';
  if (error.name === 'NotReadableError') return 'The camera is busy. Close other apps using it and try again.';
  return error.message || 'Could not open the camera.';
}

function stopWebCamera(video) {
  video?.srcObject?.getTracks().forEach(track => track.stop());
  if (video) video.srcObject = null;
}

async function startWebCamera(video, facingMode) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Open this app over HTTPS in a browser that supports camera access.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facingMode } } });
  if (!video.isConnected) { stream.getTracks().forEach(track => track.stop()); return; }
  video.srcObject = stream;
  try { await video.play(); }
  catch (error) { stopWebCamera(video); throw error; }
}

function captureWebFrame(video, maxSize, quality) {
  if (!video?.videoWidth || !video.videoHeight) throw new Error('Camera is still starting. Try again in a moment.');
  const scale = Math.min(1, maxSize / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return { ok: true, dataUrl: canvas.toDataURL('image/jpeg', quality) };
}

function captureWebPhoto(facingMode, maxSize) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'web-camera-dialog';
    dialog.setAttribute('aria-labelledby', 'liveCameraTitle');
    dialog.innerHTML = `
      <h3 id="liveCameraTitle">Live camera</h3>
      <video autoplay muted playsinline></video>
      <p role="status">Waiting for camera permission…</p>
      <div class="web-camera-actions">
        <button type="button" class="btn primary" data-capture disabled>Take photo</button>
        <button type="button" class="btn secondary" data-close>Cancel</button>
      </div>`;
    document.body.appendChild(dialog);
    const video = dialog.querySelector('video');
    const status = dialog.querySelector('[role="status"]');
    const button = dialog.querySelector('[data-capture]');
    let result = { ok: false, cancelled: true };
    dialog.addEventListener('close', () => {
      stopWebCamera(video);
      dialog.remove();
      resolve(result);
    }, { once: true });
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    button.onclick = () => {
      try { result = captureWebFrame(video, maxSize, 0.85); dialog.close(); }
      catch (error) { status.textContent = cameraError(error); }
    };
    dialog.showModal();
    startWebCamera(video, facingMode).then(() => {
      if (!dialog.open) return;
      status.textContent = 'Camera ready.';
      button.disabled = false;
    }).catch(error => { status.textContent = cameraError(error); });
  });
}

async function startFacePreview() {
  try {
    if (!Capacitor.isNativePlatform()) {
      await stopFacePreview();
      const parent = document.createElement('div');
      parent.id = CAMERA_PREVIEW_PARENT_ID;
      const video = document.createElement('video');
      video.autoplay = video.muted = video.playsInline = true;
      parent.appendChild(video);
      document.body.appendChild(parent);
      await startWebCamera(video, 'user');
      return { ok: true };
    }
    await CameraPreview.start({
      position: 'front',
      toBack: true,
      width: Math.round(window.innerWidth),
      height: Math.round(window.innerHeight),
      x: 0,
      y: 0,
      enableOpacity: false,
      disableAudio: true,
    });
    return { ok: true };
  } catch (err) {
    if (!Capacitor.isNativePlatform()) await stopFacePreview();
    return { ok: false, error: cameraError(err) };
  }
}

async function stopFacePreview() {
  if (Capacitor.isNativePlatform()) {
    try { await CameraPreview.stop(); } catch (err) { /* already stopped, ignore */ }
    return;
  }
  const parent = document.getElementById(CAMERA_PREVIEW_PARENT_ID);
  stopWebCamera(parent?.querySelector('video'));
  parent?.remove();
}

// This plugin's capture()/captureSample() return the raw sensor frame without the
// orientation correction Capacitor's own Camera plugin applies, so these frames often
// come back rotated. Tried correcting it with a client-side canvas rotation first, but
// the exact rotation needed didn't come out consistent across capture calls on-device
// (guessing the transform blind cost two build cycles without landing on upright).
// Gemini's vision judgement turned out to be reliably tolerant of a rotated/upside-down
// frame when explicitly told to expect one (see compareFaces'/detectFace's prompts in
// geminiClient.js) — that's a more robust fix than fighting device-specific rotation
// behavior blind, so the frame is sent through as-is.

// captureSample() has no width/height option (unlike capture()), so it comes back at
// roughly the full preview resolution — needlessly large and slow to upload+process for
// a "is a face visible" poll that runs every second or two. Downscaled client-side
// before it ever leaves the phone; this is the single biggest lever on scan speed since
// it shrinks both the network upload and Gemini's own processing time.
function downscaleDataUrl(dataUrl, maxDim, quality) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => resolve(dataUrl); // fall back to the full-size frame rather than fail the poll
    img.src = dataUrl;
  });
}

async function grabPreviewSample() {
  try {
    if (!Capacitor.isNativePlatform()) return captureWebFrame(document.querySelector('#camera-preview-parent video'), 360, 0.6);
    const result = await CameraPreview.captureSample({ quality: 50 });
    const dataUrl = await downscaleDataUrl('data:image/jpeg;base64,' + result.value, 360, 0.6);
    return { ok: true, dataUrl };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Could not sample preview frame' };
  }
}

// Full-quality frame once a face has been detected, used as the actual punch selfie.
// width/height are explicit (not left at the plugin's "0 = device default") because on
// at least some devices that default path picks a tiny ~192x144 picture size instead of
// a real one (confirmed live: a punch-out selfie came back 192x144 vs. an expected
// closer to a megapixel, which left the server's AI face-match too little detail to be
// confident - see geminiClient.js's compareFaces). 1280x960 (4:3, matches the preview)
// is comfortably above what shrinkDataUrl(…, 960, 0.8) in app.js downscales to anyway.
async function capturePreviewPhoto() {
  try {
    if (!Capacitor.isNativePlatform()) return captureWebFrame(document.querySelector('#camera-preview-parent video'), 960, 0.8);
    const result = await CameraPreview.capture({ width: 1280, height: 960, quality: 80 });
    return { ok: true, dataUrl: 'data:image/jpeg;base64,' + result.value };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Could not capture photo' };
  }
}

// ---- Document capture (BRD R04 / design rule 4: Aadhaar QR and PAN by camera) ----

// Google's code scanner UI (ML Kit). Returns the QR's raw text; decoding the Aadhaar
// payload happens on the server, never here.
async function scanQrCode() {
  try {
    const { supported } = await BarcodeScanner.isSupported();
    if (!supported) return { ok: false, error: 'QR scanning is not supported on this phone' };
    const mod = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable().catch(() => ({ available: true }));
    if (!mod.available) {
      // One-time download by Google Play services on first use.
      await BarcodeScanner.installGoogleBarcodeScannerModule().catch(() => {});
      return { ok: false, error: 'Setting up the scanner — wait a minute and try again' };
    }
    const { barcodes } = await BarcodeScanner.scan({ formats: [BarcodeFormat.QrCode] });
    if (!barcodes || !barcodes.length) return { ok: false, cancelled: true };
    return { ok: true, text: barcodes[0].rawValue };
  } catch (err) {
    const msg = (err && err.message) || '';
    if (/cancel/i.test(msg)) return { ok: false, cancelled: true };
    return { ok: false, error: msg || 'Could not open the QR scanner' };
  }
}

// Fallback for the dense Aadhaar Secure QR: the live scanner often can't lock onto a
// printed card, but ML Kit usually reads a full-resolution still photo of it. Returns
// { ok, text } when ML Kit read it, or { ok: false, dataUrl } so the server can try.
async function scanQrFromPhoto() {
  if (!Capacitor.isNativePlatform()) {
    const photo = await captureWebPhoto('environment', 2400);
    return photo.ok ? { ok: false, dataUrl: photo.dataUrl } : photo;
  }
  let photo;
  try {
    photo = await Camera.getPhoto({
      quality: 95, allowEditing: false, resultType: CameraResultType.Uri,
      source: CameraSource.Camera, direction: 'REAR', saveToGallery: false,
    });
  } catch (err) {
    const msg = (err && err.message) || '';
    return { ok: false, cancelled: /cancel/i.test(msg), error: msg || 'Camera unavailable' };
  }
  try {
    const { barcodes } = await BarcodeScanner.readBarcodesFromImage({ path: photo.path, formats: [BarcodeFormat.QrCode] });
    if (barcodes && barcodes.length && barcodes[0].rawValue) return { ok: true, text: barcodes[0].rawValue };
  } catch (err) { /* fall through to server decode */ }
  // Hand the photo to the server (downscaled so the upload stays reasonable).
  try {
    const blob = await (await fetch(photo.webPath)).blob();
    const dataUrl = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(blob); });
    return { ok: false, dataUrl: await downscaleDataUrl(dataUrl, 2400, 0.92) };
  } catch (err) {
    return { ok: false, error: 'Could not read the photo' };
  }
}

// Rear camera, live capture only (no gallery), sized for OCR rather than a selfie.
async function takeDocumentPhoto() {
  if (!Capacitor.isNativePlatform()) return captureWebPhoto('environment', 1600);
  try {
    const photo = await Camera.getPhoto({
      quality: 80,
      width: 1600,
      allowEditing: false,
      resultType: CameraResultType.DataUrl,
      source: CameraSource.Camera,
      direction: 'REAR',
      saveToGallery: false,
    });
    return { ok: true, dataUrl: photo.dataUrl };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Camera unavailable or permission denied' };
  }
}

// ---- Voice (BRD design rule 2 "A voice reads every screen", R11 voice result) ----
// Android's own text-to-speech engine (works offline once the Hindi voice is installed,
// which most Indian phones ship with). Falls back to the browser's speechSynthesis.
async function speakText(text, lang) {
  try {
    await TextToSpeech.stop().catch(() => {});
    await TextToSpeech.speak({ text, lang: lang || 'hi-IN', rate: 0.9, pitch: 1.0, volume: 1.0, category: 'playback' });
    return { ok: true };
  } catch (err) {
    try {
      if (window.speechSynthesis) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text); u.lang = lang || 'hi-IN'; window.speechSynthesis.speak(u);
        return { ok: true };
      }
    } catch (e) { /* no voice available */ }
    return { ok: false, error: (err && err.message) || 'Voice unavailable' };
  }
}
async function stopSpeaking() {
  try { await TextToSpeech.stop(); } catch (e) { try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e2) { /* ignore */ } }
}

// ---- Device integrity (android/.../DeviceIntegrityPlugin.java) ----
// Reports, never decides: the server blocks a punch on mock=true (BRD R10 fake GPS).
const DeviceIntegrity = registerPlugin('DeviceIntegrity');
async function mockLocationCheck() {
  try { return { ok: true, ...(await DeviceIntegrity.mockLocation()) }; }
  catch (err) { return { ok: false, error: (err && err.message) || 'unavailable' }; }
}
// Clock that can't be changed by the user (for offline punches, R19).
async function deviceClock() {
  try { return { ok: true, ...(await DeviceIntegrity.clock()) }; }
  catch (err) { return { ok: false, error: (err && err.message) || 'unavailable' }; }
}

// ---- Gate tablet / kiosk mode ----
// Hold the screen on while the gate tablet is on duty (FLAG_KEEP_SCREEN_ON). On the
// web / desktop there is no native window: resolves { ok: false }.
async function setKeepAwake(on) {
  try { return { ok: true, ...(await DeviceIntegrity.setKeepAwake({ on: !!on })) }; }
  catch (err) { return { ok: false, error: (err && err.message) || 'unavailable' }; }
}
// Persist kiosk mode natively so BootReceiver relaunches the app after a reboot or an
// app update. Returns overlayPermission:false on Android 10+ until "Display over other
// apps" is granted (needed for the auto-start); call requestOverlayPermission() then.
async function setKioskMode(on) {
  try { return { ok: true, ...(await DeviceIntegrity.setKioskMode({ on: !!on })) }; }
  catch (err) { return { ok: false, error: (err && err.message) || 'unavailable' }; }
}
// Shows Android's "choose home app" dialog so the gate tablet makes this app its home
// screen (one-time kiosk setup; resolves isHomeApp:true when already done).
async function requestHomeLauncher() {
  try { return { ok: true, ...(await DeviceIntegrity.requestHomeLauncher()) }; }
  catch (err) { return { ok: false, error: (err && err.message) || 'unavailable' }; }
}
// Opens Settings > "Display over other apps" for this app (one-time kiosk setup).
async function requestOverlayPermission() {
  try { return { ok: true, ...(await DeviceIntegrity.requestOverlayPermission()) }; }
  catch (err) { return { ok: false, error: (err && err.message) || 'unavailable' }; }
}

async function getPosition() {
  try {
    const perm = await Geolocation.requestPermissions().catch(() => null);
    const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 15000 });
    return {
      ok: true,
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: pos.coords.accuracy,
    };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Location unavailable or permission denied' };
  }
}

// ---- Hardware/gesture back button. Capacitor's default behaviour, with nothing
// listening, is to just close the app whenever there's no browser history entry to
// pop — and several of our screens (login sub-steps, registration wizard steps)
// render by directly swapping content rather than changing location.hash, so there's
// often no history entry at all. app.js registers one handler here that owns all
// back-button decisions instead. ----
function onBackButton(handler) {
  App.addListener('backButton', () => handler());
}
async function minimizeApp() {
  try { await App.minimizeApp(); } catch (err) { /* web/dev fallback: no-op */ }
}

// ---- OTA updates for the web bundle (www/*) — see backend src/routes/appOta.js. The
// native shell (this file's compiled output, plus the Android project itself — camera,
// GPS, offline-punch storage) only ships with a fresh APK install; everything that
// actually changes week to week (app.js, i18n.js, index.html, and this bundle too) can
// update itself over the network instead, so a JS-only fix reaches every phone without
// anyone reinstalling anything (Harpreet, 2026-11-20: every small fix was forcing a
// rebuild + manual reinstall on every phone — not workable once this is live).
let pendingOtaCheck;
async function prepareOtaUpdate() {
  const base = typeof getApiBase === 'function' ? getApiBase() : null;
  if (!base) throw new Error('Set the app server address first.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let latest;
  try {
    const res = await fetch(base + '/api/app/ota/latest', { cache: 'no-store', signal: controller.signal });
    if (!res.ok) throw new Error(`App update check failed (${res.status}).`);
    latest = await res.json();
  } finally {
    clearTimeout(timeout);
  }
  const current = await CapacitorUpdater.current();
  if (!latest?.version || !latest.url || current.bundle.version === latest.version) return null;
  const queued = await CapacitorUpdater.getNextBundle();
  if (queued?.version === latest.version && queued.status !== 'error') return queued;
  const { bundles } = await CapacitorUpdater.list();
  const downloaded = bundles.find(bundle => bundle.version === latest.version && ['success', 'pending'].includes(bundle.status));
  const bundle = downloaded || await CapacitorUpdater.download({ url: latest.url, version: latest.version });
  return CapacitorUpdater.next({ id: bundle.id });
}
function checkForOtaUpdate() {
  if (!pendingOtaCheck) pendingOtaCheck = prepareOtaUpdate().finally(() => { pendingOtaCheck = null; });
  return pendingOtaCheck;
}
async function checkOtaInBackground() {
  try { await checkForOtaUpdate(); }
  catch (err) { console.log('[OTA] update check failed:', err?.message || err); }
}
async function getOtaStatus() {
  const { native, bundle } = await CapacitorUpdater.current();
  return { native, active: bundle.version || 'built-in' };
}
async function applyOtaUpdate() {
  const bundle = await checkForOtaUpdate();
  if (!bundle) return false;
  await CapacitorUpdater.set({ id: bundle.id });
  return true;
}
if (Capacitor.isNativePlatform()) {
  // Mandatory on every launch: without this the plugin assumes the bundle's JS never
  // booted and rolls back to the previous one after its timeout.
  CapacitorUpdater.notifyAppReady().catch(() => {});
  checkOtaInBackground();
  App.addListener('appStateChange', ({ isActive }) => { if (isActive) checkOtaInBackground(); });
}

window.TSGNative = { mockLocationCheck, deviceClock, setKeepAwake, setKioskMode, requestOverlayPermission, requestHomeLauncher, takeSelfie, scanQrCode, scanQrFromPhoto, takeDocumentPhoto, speakText, stopSpeaking, getPosition, startFacePreview, stopFacePreview, grabPreviewSample, capturePreviewPhoto, onBackButton, minimizeApp,
  ...(Capacitor.isNativePlatform() ? { getOtaStatus, applyOtaUpdate } : {}) };
