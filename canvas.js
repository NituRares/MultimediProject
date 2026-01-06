// --- 1. BOOT & SAFETY CHECK ---
console.log("[boot] canvas.js starting...");
window.onerror = function(msg, url, line) {
    alert("Code Error: " + msg + "\nLine: " + line);
    return false;
};

// --- 2. HELPERS & DOM ELEMENTS ---
const $ = (s) => document.querySelector(s);
const safe = (v, fb) => (v ?? fb);
const px = (n) => `${n}px`;
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

// Elements
const video = $("#video");
const fileVideo = $("#video-file");
const textRadio = $("#wm-text-type");
const imgRadio = $("#wm-image-type");
const textPanel = document.querySelector('[data-panel="text"]');
const imgPanel = document.querySelector('[data-panel="image"]');

// Live Overlay
const wmTextOverlay = $("#wm-overlay-text");
const wmImgOverlay = $("#wm-overlay-img");
const overlayBox = $("#wm-overlay");

// Inputs
const textInput = $("#wm-text");
const fontSel = $("#wm-font");
const weightSel = $("#wm-weight");
const sizeInput = $("#wm-size");
const colorInput = $("#wm-color");
const outlineSel = $("#wm-outline");
const opacityRng = $("#wm-opacity");
const rotationInp = $("#wm-rotation");
const paddingInp = $("#wm-padding");
// Removed tileChk

const imgFile = $("#wm-image");
const scaleInp = $("#wm-img-scale");
const posRadios = Array.from(document.querySelectorAll('input[name="wm-pos"]'));

const exportBtn = $("#btn-export");
const fpsInput = $("#export-fps");
const qualitySel = $("#export-quality");

// Audio Inputs (Simplified)
const keepAudioChk = $("#keep-audio");
const videoVolRng = $("#video-volume");

// Canvas
const canvas = document.getElementById("render-canvas");
const ctx = canvas.getContext("2d", { alpha: false });

// Global State
let rafId = null;
let rendering = false;
let wmImgBitmap = null;
let lastPos = "middle-center";
let mediaRecorder = null;
let chunks = [];
let autoStopTimer = null;

// Audio Graph State
let ac = null;
let videoSrc = null;
let videoGain = null;
let mixDest = null;
let audioGraphReady = false;

// --- 3. UI LOGIC (Stage 1 & 2) ---

function syncPanels() {
    const isText = textRadio?.checked ?? true;
    if (textPanel && imgPanel) {
        textPanel.hidden = !isText;
        imgPanel.hidden = isText;
    }
    if (wmTextOverlay && wmImgOverlay) {
        wmTextOverlay.hidden = !isText;
        wmImgOverlay.hidden = isText;
    }
}
if(textRadio && imgRadio) {
    textRadio.addEventListener("change", syncPanels);
    imgRadio.addEventListener("change", syncPanels);
    syncPanels();
}

// Text Preview Updates
textInput?.addEventListener("input", () => { if(wmTextOverlay) wmTextOverlay.textContent = textInput.value || "© YourName"; });
fontSel?.addEventListener("change", () => { if(wmTextOverlay) wmTextOverlay.style.fontFamily = `${fontSel.value}, Arial, sans-serif`; });
weightSel?.addEventListener("change", () => { if(wmTextOverlay) wmTextOverlay.style.fontWeight = weightSel.value; });
sizeInput?.addEventListener("input", () => { if(wmTextOverlay) wmTextOverlay.style.fontSize = px(parseInt(sizeInput.value || "24", 10)); });
colorInput?.addEventListener("input", () => { if(wmTextOverlay) wmTextOverlay.style.color = colorInput.value; });

outlineSel?.addEventListener("change", () => {
    if (!wmTextOverlay) return;
    wmTextOverlay.classList.remove("outline-light", "outline-dark");
    if (outlineSel.value === "light") wmTextOverlay.classList.add("outline-light");
    if (outlineSel.value === "dark") wmTextOverlay.classList.add("outline-dark");
});

// Styles
opacityRng?.addEventListener("input", () => {
    const o = (parseInt(opacityRng.value || "60", 10)) / 100;
    if(wmTextOverlay) wmTextOverlay.style.opacity = o;
    if(wmImgOverlay) wmImgOverlay.style.opacity = o;
});
paddingInp?.addEventListener("input", () => {
    if(overlayBox) overlayBox.style.padding = px(parseInt(paddingInp.value || "16", 10));
});

// Transforms
function applyPreviewTransforms() {
    const deg = `${rotationInp?.value || 0}deg`;
    if (wmTextOverlay) wmTextOverlay.style.transform = `rotate(${deg})`;
    if (wmImgOverlay) {
        const s = clamp(parseFloat(scaleInp?.value || "30") / 100, 0.05, 4);
        wmImgOverlay.style.transform = `rotate(${deg}) scale(${s})`;
    }
}
rotationInp?.addEventListener("input", applyPreviewTransforms);
scaleInp?.addEventListener("input", applyPreviewTransforms);

// Positioning
posRadios.forEach(r => r.addEventListener("change", () => {
    lastPos = r.value;
    const map = {
        "top-left": "start start", "top-center": "start center", "top-right": "start end",
        "middle-left": "center start", "middle-center": "center center", "middle-right": "center end",
        "bottom-left": "end start", "bottom-center": "end center", "bottom-right": "end end"
    };
    if(overlayBox) overlayBox.style.placeItems = map[lastPos] || "center center";
}));

// Loaders
fileVideo?.addEventListener("change", () => {
    const f = fileVideo.files?.[0];
    if (!f) return;
    video.src = URL.createObjectURL(f);
    video.load();
});

video?.addEventListener("loadedmetadata", () => {
    if (exportBtn) exportBtn.disabled = false;
});

imgFile?.addEventListener("change", async () => {
    const f = imgFile.files?.[0];
    if (!f) return;
    if(wmImgOverlay) {
        wmImgOverlay.src = URL.createObjectURL(f);
        wmImgOverlay.onload = applyPreviewTransforms;
    }
    try {
        wmImgBitmap = await createImageBitmap(f);
    } catch (e) {
        console.error("Bitmap error", e);
        wmImgBitmap = null;
    }
});

// --- 4. AUDIO GRAPH LOGIC (Simplified: Video Only) ---

async function ensureAudioGraph() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!ac) ac = new AudioCtx();
    
    // Resume if suspended
    try { if (ac.state === "suspended") await ac.resume(); } catch (e) {}

    // Create Nodes
    if (!videoSrc) videoSrc = ac.createMediaElementSource(video);
    if (!videoGain) videoGain = ac.createGain();
    if (!mixDest) mixDest = ac.createMediaStreamDestination();

    // -- Connect Graph --
    // 1. To Recorder Destination
    videoSrc.connect(videoGain);
    videoGain.connect(mixDest);

    // 2. To Speakers (Live Preview)
    videoGain.connect(ac.destination);

    // Ensure video is not muted so the source works
    video.muted = false; 

    updateVideoVolume();
    audioGraphReady = true;
}

function updateVideoVolume() {
    if (!ac || !videoGain) return;
    const keep = keepAudioChk?.checked ?? true;
    const v = Math.max(0, parseInt(videoVolRng?.value || "100", 10) / 100);
    videoGain.gain.setTargetAtTime(keep ? v : 0, ac.currentTime, 0.05);
}

// Audio Listeners
videoVolRng?.addEventListener("input", updateVideoVolume);
keepAudioChk?.addEventListener("change", updateVideoVolume);

// Auto-init audio on Play
video?.addEventListener("play", async () => {
    await ensureAudioGraph();
    updateVideoVolume();
});

// --- 5. CANVAS RENDERER ---

function fitCanvas(scale) {
    const w = video.videoWidth || 1280;
    const h = video.videoHeight || 720;
    canvas.width = Math.max(2, Math.round(w * scale));
    canvas.height = Math.max(2, Math.round(h * scale));
}

function getAnchor(w, h, pad) {
    const safeX = Math.round(w * 0.06);
    const safeY = Math.round(h * 0.06);
    const l = safeX + pad, r = w - safeX - pad;
    const t = safeY + pad, b = h - safeY - pad;
    const cx = (l + r) / 2, cy = (t + b) / 2;
    
    // Map lastPos string to coordinates
    if(lastPos.includes("top-left")) return {x:l, y:t};
    if(lastPos.includes("top-center")) return {x:cx, y:t};
    if(lastPos.includes("top-right")) return {x:r, y:t};
    if(lastPos.includes("middle-left")) return {x:l, y:cy};
    if(lastPos.includes("middle-center")) return {x:cx, y:cy};
    if(lastPos.includes("middle-right")) return {x:r, y:cy};
    if(lastPos.includes("bottom-left")) return {x:l, y:b};
    if(lastPos.includes("bottom-center")) return {x:cx, y:b};
    if(lastPos.includes("bottom-right")) return {x:r, y:b};
    return {x:cx, y:cy};
}

function drawContent(ctx, x, y, angle, opacity) {
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.translate(x, y);
    ctx.rotate((angle * Math.PI) / 180);

    if (textRadio && textRadio.checked) {
        // Draw Text
        const size = parseInt(sizeInput?.value || "24", 10);
        const weight = weightSel?.value || "600";
        const font = fontSel?.value || "Inter";
        const text = textInput?.value || "© YourName";
        const color = colorInput?.value || "#ffffff";
        
        ctx.font = `${weight} ${size}px ${font}, Arial, sans-serif`;
        ctx.fillStyle = color;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";

        const outline = outlineSel?.value || "none";
        if(outline === "light") { ctx.shadowColor="rgba(255,255,255,0.9)"; ctx.shadowBlur=8; }
        else if(outline === "dark") { ctx.shadowColor="rgba(0,0,0,0.9)"; ctx.shadowBlur=8; }
        
        ctx.fillText(text, 0, 0);

    } else if (wmImgBitmap) {
        // Draw Image
        const s = Math.max(0.05, parseFloat(scaleInp?.value || "30") / 100);
        const dw = wmImgBitmap.width * s;
        const dh = wmImgBitmap.height * s;
        ctx.drawImage(wmImgBitmap, -dw/2, -dh/2, dw, dh);
    }
    ctx.restore();
}

function renderFrame() {
    if (!rendering) return;

    // Draw Video
    ctx.globalAlpha = 1;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    // Draw Watermark
    const opacity = clamp(parseInt(opacityRng?.value || "60", 10)/100, 0, 1);
    const angle = parseFloat(rotationInp?.value || "0");
    const pad = parseInt(paddingInp?.value || "16", 10);
    const {x, y} = getAnchor(canvas.width, canvas.height, pad);

    // Just draw once (No Tiling)
    drawContent(ctx, x, y, angle, opacity);

    rafId = requestAnimationFrame(renderFrame);
}


// --- 6. EXPORT LOGIC ---

async function startExportFullDuration() {
    console.log("[export] Starting...");
    if (!window.MediaRecorder) return alert("Browser not supported (No MediaRecorder).");
    if (!video.src) return alert("Please upload a video first.");

    // 1. Setup Audio
    await ensureAudioGraph();
    if (ac.state === "suspended") await ac.resume();
    updateVideoVolume();

    // 2. Prepare Video
    const q = qualitySel?.value || "high";
    let scale = 1, vBits = 6000000, aBits = 192000;
    if(q==="medium") { scale=0.75; vBits=3000000; aBits=128000; }
    if(q==="low")    { scale=0.50; vBits=1000000; aBits=96000; }

    fitCanvas(scale);
    
    // Pause and rewind
    video.pause();
    video.currentTime = 0;
    
    // Wait for seek
    await new Promise(r => setTimeout(r, 200));

    // 3. Start Canvas Rendering
    rendering = true;
    cancelAnimationFrame(rafId);
    renderFrame();

    // 4. Capture Stream
    const fps = parseInt(fpsInput?.value || "30", 10);
    const stream = canvas.captureStream(fps);
    const audioTracks = mixDest.stream.getAudioTracks(); // Get video audio
    if(audioTracks.length > 0) {
        audioTracks.forEach(t => stream.addTrack(t));
    } else {
        console.warn("No audio tracks found.");
    }

    // 5. Start Recording
    chunks = [];
    const mime = 'video/webm;codecs=vp9,opus'; // Chrome default
    try {
        mediaRecorder = new MediaRecorder(stream, {
            mimeType: mime,
            videoBitsPerSecond: vBits,
            audioBitsPerSecond: aBits
        });
    } catch (e) {
        // Fallback
        mediaRecorder = new MediaRecorder(stream);
    }

    mediaRecorder.ondataavailable = e => { if(e.data.size) chunks.push(e.data); };
    mediaRecorder.onstop = () => {
        rendering = false;
        cancelAnimationFrame(rafId);
        clearTimeout(autoStopTimer);
        
        const blob = new Blob(chunks, {type: "video/webm"});
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `watermarked_${Date.now()}.webm`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        
        exportBtn.textContent = "Export Watermarked Video";
        exportBtn.disabled = false;
        console.log("[export] Done.");
    };

    // 6. Stop Logic
    const onEnded = () => {
        mediaRecorder.stop();
        video.removeEventListener("ended", onEnded);
    };
    video.addEventListener("ended", onEnded);
    
    // Safety timer
    const dur = (video.duration || 10) * 1000;
    autoStopTimer = setTimeout(() => {
        if(mediaRecorder.state === "recording") mediaRecorder.stop();
    }, dur + 3000);

    // 7. GO
    exportBtn.textContent = "Exporting...";
    exportBtn.disabled = true;
    mediaRecorder.start();
    
    video.play();
}

// Bind Button
if(exportBtn) exportBtn.addEventListener("click", startExportFullDuration);
// Global access
window.startExportFullDuration = startExportFullDuration;
console.log("[boot] canvas.js ready.");