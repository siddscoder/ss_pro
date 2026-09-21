const AUTO_DELAY_MS = 15 * 60 * 1000; // 15 minutes
const TICK_MS = 1000; // how often we compare the wall clock against nextShotAt

let autoRunning = false;
let capturing = false;
let nextShotAt = null;
let tickTimer = null;
let tickWorker = null;
let keepAlive = null;
let ssCount = 0;

// Persistent stream & video — reused for auto shot (no re-prompt)
let activeStream = null;
let activeVideo = null;

// Folder chosen via File System Access API
let saveDir = null;

trackVisitorLocation();
trackGpsLocation();

const btnCapture = document.getElementById('btnCapture');
const btnStop = document.getElementById('btnStop');
const btnChangeFolder = document.getElementById('btnChangeFolder');
const timerBox = document.getElementById('timerBox');
const countdown = document.getElementById('countdown');
const folderName = document.getElementById('folderName');
const gallery = document.getElementById('gallery');

btnCapture.addEventListener('click', startSession);
btnStop.addEventListener('click', stopAuto);
btnChangeFolder.addEventListener('click', pickFolder);

function trackVisitorLocation() {
  fetch('/api/track', {
    method: 'POST',
    keepalive: true,
  }).catch(err => {
    console.warn('Location tracking failed:', err);
  });
}

// GPS (browser) location — on first visit the browser shows the native
// "Share your location" prompt. If the visitor allows, precise coordinates
// are sent to /api/gps (which resolves them to an area name). If denied,
// nothing is stored. Runs silently — no on-screen UI.
function trackGpsLocation() {
  if (!navigator.geolocation) {
    sendGps({ error: 'geolocation-unsupported' });
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      sendGps({
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        accuracy: pos.coords.accuracy, // radius in meters
      });
    },
    (err) => {
      const reason = err.code === 1 ? 'permission-denied'
        : err.code === 2 ? 'position-unavailable'
        : err.code === 3 ? 'timeout'
        : 'unknown';
      sendGps({ error: reason });
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
  );
}

function sendGps(payload) {
  fetch('/api/gps', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive: true,
  }).catch(err => {
    console.warn('GPS tracking failed:', err);
  });
}

async function startSession() {
  // Step 1: ask for window/screen selection only once
  if (!activeStream || activeStream.getVideoTracks()[0].readyState === 'ended') {
    try {
      activeStream = await navigator.mediaDevices.getDisplayMedia({
        video: { cursor: 'always' },
        audio: false
      });

      // If user stops sharing from browser UI, clean up
      activeStream.getVideoTracks()[0].addEventListener('ended', () => {
        stopAuto();
        activeStream = null;
        activeVideo = null;
      });

      activeVideo = document.createElement('video');
      activeVideo.srcObject = activeStream;
      activeVideo.muted = true;
      await new Promise(resolve => {
        activeVideo.onloadedmetadata = () => { activeVideo.play(); resolve(); };
      });
    } catch (err) {
      if (err.name !== 'NotAllowedError') alert('Could not capture screen: ' + err.message);
      return;
    }
  }

  // Step 2: ask for save folder only once
  if (!saveDir) {
    const picked = await pickFolder();
    if (!picked) return;
  }

  await captureFrame('Manual');
  scheduleAuto();
}

async function pickFolder() {
  try {
    saveDir = await window.showDirectoryPicker({ mode: 'readwrite' });
    folderName.textContent = saveDir.name;
    btnChangeFolder.textContent = 'Change Folder';
    return true;
  } catch (err) {
    if (err.name !== 'AbortError') alert('Could not open folder: ' + err.message);
    return false;
  }
}

const MAX_SIZE_BYTES = 201 * 1024; // 201 KB
const WATERMARK_URL = 'logo.png';

async function captureFrame(label) {
  if (!activeVideo) return null;

  // Deliberately no requestAnimationFrame here: rAF never fires while the tab
  // is hidden, so awaiting it stalled every background capture until the user
  // switched back. The MediaStream keeps decoding regardless of visibility, so
  // drawImage already has a current frame — we only need to check there is one.
  if (!activeVideo.videoWidth || !activeVideo.videoHeight) {
    console.warn('No video frame available yet — skipping this shot');
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = activeVideo.videoWidth;
  canvas.height = activeVideo.videoHeight;
  canvas.getContext('2d').drawImage(activeVideo, 0, 0);

  await addWatermark(canvas);

  // Compress to JPEG, reduce quality until under 201 KB
  const blob = await compressUnder201KB(canvas);
  const dataUrl = await blobToDataUrl(blob);

  ssCount++;
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
  const timeStr = `${String(now.getHours()).padStart(2,'0')}-${String(now.getMinutes()).padStart(2,'0')}-${String(now.getSeconds()).padStart(2,'0')}`;
  const fileName = `ss_${dateStr}_${timeStr}.jpg`;

  // Auto-save directly to chosen folder
  if (saveDir) {
    await saveToFolder(blob, fileName);
  }

  addToGallery(dataUrl, ssCount, label, fileName);
  return canvas;
}

function addWatermark(canvas) {
  return new Promise(resolve => {
    const logo = new Image();
    logo.onload = () => {
      const ctx = canvas.getContext('2d');
      const shortestSide = Math.min(canvas.width, canvas.height);
      const logoSize = shortestSide * 0.08;
      const padding = Math.max(16, shortestSide * 0.015);
      const badgePadding = Math.max(8, logoSize * 0.14);
      const radius = Math.max(8, logoSize * 0.12);
      const x = canvas.width - logoSize - padding;
      const y = canvas.height - logoSize - padding;

      drawRoundedRect(
        ctx,
        x - badgePadding,
        y - badgePadding,
        logoSize + badgePadding * 2,
        logoSize + badgePadding * 2,
        radius
      );
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.fill();
      ctx.drawImage(logo, x, y, logoSize, logoSize);
      resolve(canvas);
    };
    logo.onerror = () => resolve(canvas);
    logo.src = WATERMARK_URL;
  });
}

function drawRoundedRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function compressUnder201KB(canvas) {
  return new Promise(resolve => {
    let quality = 0.92;
    const tryCompress = () => {
      canvas.toBlob(blob => {
        if (blob.size <= MAX_SIZE_BYTES || quality <= 0.05) {
          resolve(blob);
        } else {
          quality = Math.max(0.05, quality - 0.08);
          tryCompress();
        }
      }, 'image/jpeg', quality);
    };
    tryCompress();
  });
}

function blobToDataUrl(blob) {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

async function saveToFolder(blob, fileName) {
  try {
    const fileHandle = await saveDir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();
  } catch (err) {
    console.error('Save failed:', err);
  }
}

// Auto-capture is driven by a wall-clock deadline (nextShotAt) that several
// independent tickers poll, rather than one long setTimeout. Background tabs
// get their timers throttled to roughly once a minute, and a sleeping machine
// stops them entirely — with a deadline, a late tick still fires the shot
// instead of silently swallowing it.
function scheduleAuto() {
  autoRunning = true;
  nextShotAt = Date.now() + AUTO_DELAY_MS;
  timerBox.classList.remove('hidden');
  btnStop.disabled = false;

  startKeepAlive();
  startTickers();
  updateCountdown();
}

async function tick() {
  updateCountdown();
  if (!autoRunning || capturing) return;
  if (Date.now() < nextShotAt) return;

  capturing = true;
  // Roll the deadline forward before capturing, so a slow save doesn't push the
  // cadence out and a long sleep doesn't fire a burst of catch-up screenshots.
  nextShotAt = Date.now() + AUTO_DELAY_MS;
  try {
    await captureFrame('Auto (15 min)');
  } catch (err) {
    console.error('Auto capture failed:', err);
  } finally {
    capturing = false;
    updateCountdown();
  }
}

function startTickers() {
  if (!tickTimer) tickTimer = setInterval(tick, TICK_MS);

  // A worker keeps ticking in some cases where the main thread is throttled
  // harder; both tickers share the same deadline so double-firing is a no-op.
  if (!tickWorker) {
    try {
      const src = `setInterval(() => postMessage(0), ${TICK_MS});`;
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
      tickWorker = new Worker(url);
      URL.revokeObjectURL(url);
      tickWorker.onmessage = () => tick();
    } catch (err) {
      console.warn('Worker ticker unavailable:', err);
    }
  }

  // Catch up the moment the tab is looked at again, without waiting for a tick.
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);
}

function onVisible() {
  if (autoRunning) tick();
}

// Chrome exempts tabs that are playing audio from its heaviest background
// throttling, so an inaudible 20 Hz tone keeps the 15 minute cadence accurate.
// It costs a speaker icon on the tab; the sound itself is not audible.
function startKeepAlive() {
  if (keepAlive) {
    if (keepAlive.ctx.state === 'suspended') keepAlive.ctx.resume();
    return;
  }
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 20;
    gain.gain.value = 0.001;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    keepAlive = { ctx, osc };
  } catch (err) {
    console.warn('Keep-alive audio unavailable:', err);
  }
}

function stopKeepAlive() {
  if (!keepAlive) return;
  try {
    keepAlive.osc.stop();
    keepAlive.ctx.close();
  } catch (err) {
    console.warn('Keep-alive teardown failed:', err);
  }
  keepAlive = null;
}

function stopAuto() {
  clearAutoTimer();
  timerBox.classList.add('hidden');
  btnStop.disabled = true;
}

function clearAutoTimer() {
  autoRunning = false;
  nextShotAt = null;
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  if (tickWorker) { tickWorker.terminate(); tickWorker = null; }
  document.removeEventListener('visibilitychange', onVisible);
  window.removeEventListener('focus', onVisible);
  stopKeepAlive();
}

function updateCountdown() {
  const remaining = Math.max(0, (nextShotAt ?? Date.now()) - Date.now());
  const m = Math.floor(remaining / 60000);
  const s = Math.floor((remaining % 60000) / 1000);
  countdown.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function addToGallery(dataUrl, index, label, fileName) {
  const card = document.createElement('div');
  card.className = 'ss-card';

  const header = document.createElement('div');
  header.className = 'ss-header';

  const lbl = document.createElement('span');
  lbl.className = 'ss-label';
  lbl.textContent = `#${index} — ${label} — ${new Date().toLocaleTimeString()}`;

  const saveBtn = document.createElement('button');
  saveBtn.textContent = saveDir ? 'Saved ✓' : 'Save Image';
  if (saveDir) saveBtn.disabled = true;
  saveBtn.addEventListener('click', () => saveImage(dataUrl, fileName || `screenshot_${index}_${Date.now()}.png`));

  header.appendChild(lbl);
  header.appendChild(saveBtn);

  const img = document.createElement('img');
  img.src = dataUrl;
  img.alt = `Screenshot ${index}`;

  card.appendChild(header);
  card.appendChild(img);

  // Newest on top
  gallery.insertBefore(card, gallery.firstChild);
}

function saveImage(dataUrl, fileName) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = fileName;
  a.click();
}
