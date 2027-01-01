/* Fretpath camera coach. Classic script: defines window.FretCoach.
   Hand tracking (MediaPipe HandLandmarker) + optional mic analysis, all on-device. */
(function () {
  'use strict';
  var MP_VER = '1.4.0';
  var MP_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MP_VER + '/vision_bundle.mjs';
  var MP_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MP_VER + '/wasm';
  var MP_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
  var PREF = 'fretpath.coach';

  var METRICS = {
    arch: { label: 'Finger arch', help: 'Bend at the middle and top finger joints of your fretting hand', tip: 'Arch your fingers so the tips press the strings, not the pads. Make a little tunnel under each finger so the open strings ring.' },
    wrist: { label: 'Wrist angle (rough)', help: 'Estimated from how your hand tilts; the camera cannot see your forearm', tip: 'Your fretting wrist looks sharply bent. Drop your thumb lower behind the neck and tilt the neck up a little so the wrist can straighten.' },
    econ: { label: 'Finger economy', help: 'How far fingertips travel away from the strings when you change', tip: 'Keep your fingers close to the strings when you change. Lift only enough to clear them and move all the fingers together.' },
    relax: { label: 'Relaxed hold', help: 'Small shaking of the fingertips while you hold a shape', tip: 'Your fretting hand looks tense while holding. Press lighter until the note just starts to buzz, then add a little. That is all the pressure you need.' },
    size: { label: 'Strum size', help: 'How big the strumming hand swings', tip: 'Use a smaller, relaxed strum from the wrist and forearm. Brush through the strings instead of swinging the whole arm.' },
    steady: { label: 'Rhythm steadiness', help: 'How even the timing of your hand strokes is', tip: 'Your strokes are uneven. Keep the hand moving down-up like a pendulum, even when you skip a strum, and practise with the metronome a bit slower.' },
    still: { label: 'Picking hand still', help: 'Whether the picking hand stays anchored while fingers pluck', tip: 'Keep your picking hand anchored and still over the strings. Let the thumb and fingers do the work, not the whole hand.' }
  };
  var DRILLS = {
    chords: { name: 'Chord changes', m: ['arch', 'econ', 'relax', 'wrist'], instr: 'Switch between two chords (for example G and C) on every 4th click. Hold each chord, then move all fingers together.' },
    finger: { name: 'Fingerpicking', m: ['arch', 'still', 'relax', 'wrist'], instr: 'Hold a chord and pick a steady pattern: thumb on the bass, fingers on the top strings. Keep the picking hand anchored.' },
    strum: { name: 'Strumming', m: ['size', 'steady', 'arch', 'wrist'], instr: 'Strum a steady down-up pattern on one chord with the metronome. Keep the hand moving even on missed strums.' },
    free: { name: 'Free play', m: ['arch', 'wrist', 'relax', 'steady'], instr: 'Play anything you like. The coach watches both hands and gives general tips.' }
  };

  var S = null;       // live session state
  var ui = null;
  var landmarker = null, lmLoading = null;
  var pref = { drill: 'chords', lefty: false, mic: false, bpm: 80, swap: false };
  try { Object.assign(pref, JSON.parse(localStorage.getItem(PREF) || '{}')); } catch (e) { /* ignore */ }
  function savePref() { try { localStorage.setItem(PREF, JSON.stringify(pref)); } catch (e) { /* ignore */ } }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lin(v, bad, good) { return clamp((v - bad) / (good - bad), 0, 1) * 100; }
  function ctxInfo() { try { return typeof window.fretpathContext === 'function' ? window.fretpathContext() : undefined; } catch (e) { return undefined; } }

  function injectCSS() {
    if (document.getElementById('fco-css')) return;
    var st = document.createElement('style'); st.id = 'fco-css';
    st.textContent = [
      '.fco{display:grid;gap:14px;color:var(--ink)}.fco [hidden]{display:none!important}',
      '.fco-intro{border:1.5px solid var(--line);border-radius:16px;padding:18px;background:var(--panel);display:grid;gap:10px}',
      '.fco-opt{display:flex;gap:10px;align-items:center;min-height:44px;font-size:15px;color:var(--ink)}',
      '.fco-opt input{width:22px;height:22px;accent-color:var(--acc);flex:none}',
      '.fco-err{border:1.5px solid var(--acc);border-radius:12px;padding:10px 14px;background:var(--bg)}',
      '.fco-main{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:16px;align-items:start}',
      '@media(max-width:820px){.fco-main{grid-template-columns:1fr}}',
      '.fco-main[hidden],.fco-intro[hidden],.fco-sum[hidden]{display:none}',
      '.fco-stage{position:relative;border-radius:14px;overflow:hidden;background:var(--panel);border:1.5px solid var(--line);max-width:760px;width:100%}',
      '.fco-stage video,.fco-stage canvas{display:block;width:100%;height:auto}',
      '.fco-stage canvas{position:absolute;inset:0;height:100%}',
      '.fco-stage.mir video,.fco-stage.mir canvas{transform:scaleX(-1)}',
      '.fco-badge{position:absolute;left:8px;top:8px;right:8px;width:max-content;max-width:calc(100% - 16px);font-size:13px;padding:4px 10px;border-radius:8px;background:var(--bg);color:var(--ink);border:1px solid var(--line)}',
      '.fco-badge:empty{display:none}',
      '.fco-side{display:grid;gap:12px}',
      '.fco-drills button[aria-pressed=true]{background:var(--acc);border-color:var(--acc);color:var(--onacc)}',
      '.fco-tip{border:1.5px solid var(--acc);background:var(--accbg);border-radius:14px;padding:12px 14px;min-height:88px}',
      '.fco-tip b{font:700 13px Archivo,Inter,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--acc)}',
      '.fco-tip p{margin:4px 0 0;font-size:16px}',
      '.fco-g{display:grid;gap:4px}.fco-g .fco-gl{display:flex;justify-content:space-between;gap:8px;font-size:14px}',
      '.fco-g .fco-gl span:last-child{font:600 14px "JetBrains Mono",monospace}',
      '.fco-bar{height:10px;border-radius:5px;background:var(--panel);border:1px solid var(--line);overflow:hidden}',
      '.fco-bar i{display:block;height:100%;width:0;background:var(--acc);transition:width .4s}',
      '.fco-bpm{display:flex;gap:6px;align-items:center}.fco-bpm input{width:88px;font-size:16px;text-align:center}',
      '.fco-ai{border:1.5px solid var(--line);border-radius:12px;padding:10px 14px;background:var(--bg);overflow-wrap:anywhere}',
      '.fco-ai:empty{display:none}.fco-ai pre{overflow-x:auto;white-space:pre;font:13.5px/1.4 "JetBrains Mono",monospace}',
      '.fco-sum{border:1.5px solid var(--line);border-radius:16px;padding:18px;display:grid;gap:8px}',
      '.fco-sum ul,.fco-side ul{margin:.3em 0;padding-left:1.2em}',
      '.fco details summary{cursor:pointer;min-height:44px;display:flex;align-items:center;font-weight:600}'
    ].join('\n');
    document.head.appendChild(st);
  }

  // ---------- mount ----------
  function mount(container) {
    if (!container) return;
    if (S) stop();
    injectCSS();
    container.innerHTML = [
      '<div class="fco">',
      ' <div class="fco-intro" data-k="intro"><h2>Camera coach</h2>',
      '  <p>Prop your phone or laptop so the camera sees <b>both hands and the guitar neck</b>, then play. The coach tracks your hands and gives live technique tips.</p>',
      '  <p class="small">The camera is needed to see your hands. The microphone is optional: it listens for clean vs buzzy notes and your timing against the metronome. Your browser will ask for permission.</p>',
      '  <label class="fco-opt"><input type="checkbox" data-k="mic"> Also use the microphone</label>',
      '  <label class="fco-opt"><input type="checkbox" data-k="lefty"> I play left-handed (fretting with my right hand)</label>',
      '  <div class="row"><button type="button" class="pri" data-a="start">Start camera</button></div>',
      '  <div data-k="err" class="fco-err" role="alert" hidden></div>',
      '  <p class="small">Privacy: video and audio are analysed on this device and never uploaded. The only exception: if you press "Ask the AI coach" while using the Claude engine, one still snapshot is sent to Anthropic with your question.</p>',
      ' </div>',
      ' <div class="fco-sum" data-k="sum" hidden></div>',
      ' <div class="fco-main" data-k="main" hidden>',
      '  <div><div class="fco-stage" data-k="stage"><video playsinline muted autoplay data-k="video"></video><canvas data-k="cv"></canvas><div class="fco-badge" data-k="badge" aria-live="polite"></div></div>',
      '   <p class="small">All numbers are estimates from the camera and microphone, not exact measurements. Good light and a steady camera help.</p></div>',
      '  <div class="fco-side">',
      '   <div class="row fco-drills" role="group" aria-label="Drill" data-k="drills"></div>',
      '   <p class="small" data-k="instr"></p>',
      '   <div class="fco-tip"><b>Coach tip</b><p data-k="tip" aria-live="polite">Start playing...</p></div>',
      '   <div class="fco-gs" data-k="gauges" style="display:grid;gap:10px"></div>',
      '   <div class="small" data-k="audio" aria-live="off"></div>',
      '   <div class="row"><button type="button" data-a="metro" aria-pressed="false">Metronome</button>',
      '    <div class="fco-bpm"><button type="button" data-a="bpm-" aria-label="Slower">-</button><input type="number" min="40" max="220" inputmode="numeric" aria-label="Tempo in BPM" data-k="bpm"><button type="button" data-a="bpm+" aria-label="Faster">+</button><span class="small">BPM</span></div></div>',
      '   <div class="row"><button type="button" data-a="mic" aria-pressed="false" data-k="micbtn">Mic off</button><button type="button" data-a="swap">Swap hands</button><button type="button" data-a="flip">Flip camera</button></div>',
      '   <div class="small" data-k="hands"></div>',
      '   <div class="row"><button type="button" data-a="ask">Ask the AI coach</button><button type="button" class="pri" data-a="end">Stop and see summary</button></div>',
      '   <div class="fco-ai" data-k="ai" aria-live="polite"></div>',
      '   <details><summary data-k="tipsum">Tips this session (0)</summary><ul data-k="tips"></ul></details>',
      '  </div>',
      ' </div>',
      ' <span data-k="c1" style="color:var(--acc);display:none"></span>',
      '</div>'
    ].join('');
    var root = container.firstElementChild;
    ui = { root: root };
    root.querySelectorAll('[data-k]').forEach(function (el) { ui[el.getAttribute('data-k')] = el; });
    ui.mic.checked = !!pref.mic; ui.lefty.checked = !!pref.lefty; ui.bpm.value = pref.bpm;
    ui.drills.innerHTML = Object.keys(DRILLS).map(function (k) { return '<button type="button" data-drill="' + k + '" aria-pressed="false">' + DRILLS[k].name + '</button>'; }).join('');
    paintDrill();
    root.addEventListener('click', onClick);
    ui.mic.addEventListener('change', function () { pref.mic = ui.mic.checked; savePref(); });
    ui.lefty.addEventListener('change', function () { pref.lefty = ui.lefty.checked; savePref(); });
    ui.bpm.addEventListener('change', function () { setBpm(+ui.bpm.value); });
  }

  function onClick(ev) {
    var b = ev.target.closest('button'); if (!b) return;
    var a = b.getAttribute('data-a'), d = b.getAttribute('data-drill');
    if (d) { pref.drill = d; savePref(); paintDrill(); if (S) { S.lastTipAt = 0; buildGauges(); } return; }
    if (a === 'start') start();
    else if (a === 'end') stop();
    else if (a === 'metro') { if (S && S.metro) metroStop(); else metroStart(); }
    else if (a === 'bpm-') setBpm(pref.bpm - 5);
    else if (a === 'bpm+') setBpm(pref.bpm + 5);
    else if (a === 'mic') { if (S && S.mic) micStop(); else micStart(true); }
    else if (a === 'swap') { pref.swap = !pref.swap; savePref(); paintHands(); }
    else if (a === 'flip') flip();
    else if (a === 'ask') askAI();
  }
  function setBpm(v) { pref.bpm = clamp(Math.round(v) || 80, 40, 220); if (ui) ui.bpm.value = pref.bpm; savePref(); }
  function paintDrill() {
    if (!ui) return;
    ui.drills.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-drill') === pref.drill)); });
    ui.instr.textContent = DRILLS[pref.drill].instr;
  }
  function showErr(msg) { if (!ui) return; ui.err.hidden = !msg; ui.err.textContent = msg || ''; }

  // ---------- start / camera ----------
  async function start() {
    showErr('');
    if (!window.isSecureContext) { showErr('The camera only works on a secure page (https). Open Fretpath from https://lavi791.github.io/gitur/ instead.'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { showErr('This browser cannot use the camera. Try a recent Chrome, Edge, Safari or Firefox.'); return; }
    var btn = ui.root.querySelector('[data-a="start"]'); btn.disabled = true; btn.textContent = 'Starting...';
    S = { t0: performance.now(), facing: 'user', raf: 0, cam: null, hands: 0, lastSeen: performance.now(), lastVT: -1,
      ema: {}, sum: {}, cnt: {}, bufF: [], bufP: [], tips: {}, tipOrder: [], curTip: '', lastTipAt: 0, lastSample: 0, lastTipCheck: 0,
      audio: null, mic: null, metro: null, clicks: [], notes: 0, clean: 0, offs: [], askBusy: false };
    try {
      await openCam('user');
    } catch (e) {
      var msg = camErr(e); S = null; btn.disabled = false; btn.textContent = 'Start camera'; showErr(msg); return;
    }
    btn.disabled = false; btn.textContent = 'Start camera';
    ui.intro.hidden = true; ui.sum.hidden = true; ui.main.hidden = false; ui.ai.textContent = ''; ui.tips.innerHTML = ''; ui.tipsum.textContent = 'Tips this session (0)';
    ui.tip.textContent = 'Start playing...';
    buildGauges(); paintHands();
    if (pref.mic) micStart(false);
    loadLandmarker();
    S.raf = requestAnimationFrame(frame);
  }
  function camErr(e) {
    var n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Camera permission was blocked. Allow the camera for this site in your browser settings (the icon next to the address bar), then press Start camera again.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'DevicesNotFoundError') return 'No camera was found on this device.';
    if (n === 'NotReadableError' || n === 'TrackStartError') return 'The camera is busy in another app or tab. Close it there and try again.';
    return 'Could not start the camera: ' + (e && e.message ? e.message : n || e);
  }
  async function openCam(facing) {
    var st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 960 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
    if (!S) { st.getTracks().forEach(function (t) { t.stop(); }); return; }
    if (S.cam) S.cam.getTracks().forEach(function (t) { t.stop(); });
    S.cam = st; S.facing = facing;
    var set = st.getVideoTracks()[0] && st.getVideoTracks()[0].getSettings ? st.getVideoTracks()[0].getSettings() : {};
    S.mirror = (set.facingMode || facing) !== 'environment';
    ui.stage.classList.toggle('mir', S.mirror);
    ui.video.srcObject = st;
    try { await ui.video.play(); } catch (e) { /* autoplay muted should work */ }
    paintHands();
  }
  async function flip() {
    if (!S) return;
    try { await openCam(S.facing === 'user' ? 'environment' : 'user'); }
    catch (e) { badge('Could not switch camera: ' + camErr(e)); setTimeout(function () { badge(''); }, 4000); }
  }
  function badge(t) { if (ui) ui.badge.textContent = t; }

  function loadLandmarker() {
    if (landmarker) { badge(''); return; }
    badge('Loading hand tracking...');
    if (!lmLoading) {
      lmLoading = (async function () {
        var vision = await import(MP_URL);
        var files = await vision.FilesetResolver.forVisionTasks(MP_WASM);
        var opts = function (dlg) { return { baseOptions: { modelAssetPath: MP_MODEL, delegate: dlg }, runningMode: 'VIDEO', numHands: 2, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 }; };
        try { return await vision.HandLandmarker.createFromOptions(files, opts('GPU')); }
        catch (e) { return await vision.HandLandmarker.createFromOptions(files, opts('CPU')); }
      })();
    }
    lmLoading.then(function (lm) { landmarker = lm; if (S) badge(''); })
      .catch(function () { lmLoading = null; if (S) badge('Could not load hand tracking. It needs an internet connection the first time. The camera preview and microphone still work.'); });
  }

  // ---------- frame loop ----------
  function frame(now) {
    if (!S) return;
    S.raf = requestAnimationFrame(frame);
    audioTick(now);
    var v = ui.video;
    if (v.readyState < 2 || !v.videoWidth) return;
    if (v.currentTime === S.lastVT) return;
    S.lastVT = v.currentTime;
    var cv = ui.cv;
    if (cv.width !== v.videoWidth || cv.height !== v.videoHeight) { cv.width = v.videoWidth; cv.height = v.videoHeight; }
    var g = cv.getContext('2d'); g.clearRect(0, 0, cv.width, cv.height);
    if (!landmarker) return tipTick(now);
    var res; try { res = landmarker.detectForVideo(v, now); } catch (e) { return; }
    var hands = (res && res.landmarks) || [];
    S.hands = hands.length;
    if (hands.length) S.lastSeen = now;
    var roles = assign(hands, cv.width, cv.height);
    draw(g, hands, roles, cv.width, cv.height);
    analyse(roles, now);
    tipTick(now);
  }
  function fretSide() { var base = (S && S.mirror === false) ? !pref.lefty : pref.lefty; base = base !== pref.swap; return base ? 'right' : 'left'; }
  function paintHands() { if (ui && S) ui.hands.textContent = 'Fretting hand: the one on the ' + fretSide() + ' of the preview. Wrong? Press Swap hands.'; }
  function P(l, W, H) { return [l.x * W, l.y * H, l.z * W]; }
  function assign(hands, W, H) {
    var out = { fret: null, pick: null };
    if (!hands.length) return out;
    var items = hands.map(function (h) {
      var sx = 0; h.forEach(function (l) { sx += l.x; }); sx /= h.length; if (S.mirror) sx = 1 - sx;
      return { sx: sx, pts: h.map(function (l) { return P(l, W, H); }), raw: h };
    }).sort(function (a, b) { return a.sx - b.sx; });
    var side = fretSide();
    if (items.length === 1) { var it = items[0]; if ((it.sx < 0.5) === (side === 'left')) out.fret = it; else out.pick = it; }
    else { out.fret = side === 'left' ? items[0] : items[items.length - 1]; out.pick = side === 'left' ? items[items.length - 1] : items[0]; }
    return out;
  }
  var BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
  function draw(g, hands, roles, W, H) {
    var c1 = getComputedStyle(ui.c1).color;
    [['fret', c1, 'Fretting'], ['pick', '#3aa0ff', 'Picking']].forEach(function (r) {
      var h = roles[r[0]]; if (!h) return;
      g.lineWidth = Math.max(2, W / 320); g.strokeStyle = r[1]; g.fillStyle = r[1];
      g.beginPath(); BONES.forEach(function (b) { g.moveTo(h.pts[b[0]][0], h.pts[b[0]][1]); g.lineTo(h.pts[b[1]][0], h.pts[b[1]][1]); }); g.stroke();
      h.pts.forEach(function (p) { g.beginPath(); g.arc(p[0], p[1], Math.max(3, W / 200), 0, 7); g.fill(); });
      var fs = Math.round(Math.max(14, W / 40)); g.font = '600 ' + fs + 'px Inter, sans-serif';
      var x = h.pts[0][0], y = h.pts[0][1] + fs * 1.4;
      g.save(); if (S.mirror) { g.scale(-1, 1); x = -x; }
      g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,.55)'; g.strokeText(r[2], x - fs * 2, y); g.fillStyle = '#fff'; g.fillText(r[2], x - fs * 2, y);
      g.restore();
    });
  }

  // ---------- metrics ----------
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function len(v) { return Math.hypot(v[0], v[1], v[2]); }
  function ang(a, b, c) { var u = sub(a, b), w = sub(c, b), d = (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (len(u) * len(w) || 1); return Math.acos(clamp(d, -1, 1)) * 180 / Math.PI; }
  function push(m, v) { if (v == null || isNaN(v)) return; var e = S.ema[m]; S.ema[m] = e == null ? v : e + 0.12 * (v - e); }
  function pct(arr, q) { var s = arr.slice().sort(function (a, b) { return a - b; }); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; }

  function analyse(roles, now) {
    var f = roles.fret, p = roles.pick;
    if (f) {
      var pts = f.pts, palm = len(sub(pts[9], pts[0])) || 1;
      var bend = 0;
      [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16]].forEach(function (q) { bend += (180 - ang(pts[q[0]], pts[q[1]], pts[q[2]])) + (180 - ang(pts[q[1]], pts[q[2]], pts[q[3]])); });
      push('arch', lin(bend / 3, 35, 115));
      var ax = sub(pts[9], pts[0]), tilt = Math.atan2(Math.abs(ax[2]), Math.hypot(ax[0], ax[1])) * 180 / Math.PI;
      push('wrist', lin(tilt, 65, 25));
      // fingertips relative to the wrist, in palm lengths
      var tips = [8, 12, 16, 20].map(function (i) { var d = sub(pts[i], pts[0]); return [d[0] / palm, d[1] / palm, d[2] / palm]; });
      S.bufF.push({ t: now, tips: tips });
      while (S.bufF.length && now - S.bufF[0].t > 1500) S.bufF.shift();
      if (S.bufF.length >= 5) {
        var exc = 0;
        for (var k = 0; k < 4; k++) {
          var mx = 0, mean = [0, 0, 0];
          S.bufF.forEach(function (s) { mean[0] += s.tips[k][0]; mean[1] += s.tips[k][1]; mean[2] += s.tips[k][2]; });
          mean = mean.map(function (v) { return v / S.bufF.length; });
          S.bufF.forEach(function (s) { mx = Math.max(mx, Math.hypot(s.tips[k][0] - mean[0], s.tips[k][1] - mean[1])); });
          exc += mx / 4;
        }
        if (exc > 0.12) push('econ', lin(exc, 0.65, 0.2));           // moving: how far do tips travel
        else if (exc < 0.08) {                                           // holding: jitter (2nd difference)
          var b = S.bufF, n = b.length, jit = 0, cnt = 0;
          for (var i = Math.max(2, n - 12); i < n; i++) for (var j = 0; j < 4; j++) {
            jit += Math.hypot(b[i].tips[j][0] - 2 * b[i - 1].tips[j][0] + b[i - 2].tips[j][0], b[i].tips[j][1] - 2 * b[i - 1].tips[j][1] + b[i - 2].tips[j][1]); cnt++;
          }
          if (cnt) push('relax', lin(jit / cnt, 0.03, 0.007));
        }
      }
    }
    if (p) {
      var q = p.pts, pl = len(sub(q[9], q[0])) || 1;
      S.bufP.push({ t: now, y: (q[0][1] + q[5][1] + q[9][1]) / 3, x: (q[0][0] + q[5][0] + q[9][0]) / 3, palm: pl });
    }
    while (S.bufP.length && now - S.bufP[0].t > 3000) S.bufP.shift();
    if (p && S.bufP.length >= 12) {
      var ys = S.bufP.map(function (s) { return s.y; }), xs = S.bufP.map(function (s) { return s.x; }), pm = pct(S.bufP.map(function (s) { return s.palm; }), 0.5);
      var amp = (pct(ys, 0.95) - pct(ys, 0.05)) / pm, ampAll = Math.hypot(amp, (pct(xs, 0.95) - pct(xs, 0.05)) / pm);
      push('still', lin(ampAll, 1.0, 0.25));
      if (amp > 0.3) {
        push('size', lin(amp, 4.5, 2.2));
        // turning points with hysteresis -> time between "bottom" points
        var dir = 0, ext = ys[0], extT = S.bufP[0].t, bottoms = [], h = 0.12 * pm;
        S.bufP.forEach(function (s) {
          if (dir >= 0) { if (s.y > ext) { ext = s.y; extT = s.t; } else if (ext - s.y > h) { if (dir > 0) bottoms.push(extT); dir = -1; ext = s.y; extT = s.t; } }
          if (dir < 0) { if (s.y < ext) { ext = s.y; extT = s.t; } else if (s.y - ext > h) { dir = 1; ext = s.y; extT = s.t; } }
        });
        if (bottoms.length >= 4) {
          var iv = []; for (var z = 1; z < bottoms.length; z++) iv.push(bottoms[z] - bottoms[z - 1]);
          var mu = iv.reduce(function (a, c) { return a + c; }, 0) / iv.length;
          var sd = Math.sqrt(iv.reduce(function (a, c) { return a + (c - mu) * (c - mu); }, 0) / iv.length);
          push('steady', lin(sd / mu, 0.4, 0.06));
          S.spm = Math.round(60000 / mu);
        }
      }
    }
    if (now - S.lastSample > 500) {
      S.lastSample = now;
      if (S.hands) Object.keys(S.ema).forEach(function (m) { S.sum[m] = (S.sum[m] || 0) + S.ema[m]; S.cnt[m] = (S.cnt[m] || 0) + 1; });
      paintGauges();
    }
  }

  function buildGauges() {
    if (!ui) return;
    ui.gauges.innerHTML = DRILLS[pref.drill].m.map(function (m) {
      return '<div class="fco-g" title="' + esc(METRICS[m].help) + '"><div class="fco-gl"><span>' + METRICS[m].label + '</span><span data-gv="' + m + '">--</span></div>' +
        '<div class="fco-bar" role="meter" aria-label="' + METRICS[m].label + '" aria-valuemin="0" aria-valuemax="100" data-gb="' + m + '"><i></i></div><div class="small">' + esc(METRICS[m].help) + '</div></div>';
    }).join('');
    paintGauges();
  }
  function paintGauges() {
    if (!ui || !S) return;
    DRILLS[pref.drill].m.forEach(function (m) {
      var v = S.ema[m], t = ui.gauges.querySelector('[data-gv="' + m + '"]'), b = ui.gauges.querySelector('[data-gb="' + m + '"]');
      if (!t || !b) return;
      t.textContent = v == null ? '--' : Math.round(v) + '%';
      b.firstElementChild.style.width = (v == null ? 0 : Math.round(v)) + '%';
      if (v != null) b.setAttribute('aria-valuenow', Math.round(v));
    });
    var a = [];
    if (S.spm && S.ema.steady != null) a.push('Hand strokes: ~' + S.spm + ' per minute.');
    if (S.mic) {
      a.push('Mic: ' + S.notes + ' notes heard' + (S.notes ? ', ' + Math.round(100 * S.clean / S.notes) + '% sounded clean (estimate)' : '') + '.');
      var o = offStats(); if (o) a.push('Timing vs click: average ' + (o.avg >= 0 ? '+' : '') + o.avg + ' ms, spread ' + o.sd + ' ms (' + o.n + ' notes). Spread matters most; the average includes device delay.');
      else if (S.metro) a.push('Play along with the click to measure timing.');
    }
    ui.audio.textContent = a.join(' ');
  }
  function offStats() {
    var o = S.offs; if (o.length < 4) return null;
    var avg = o.reduce(function (a, c) { return a + c; }, 0) / o.length;
    var sd = Math.sqrt(o.reduce(function (a, c) { return a + (c - avg) * (c - avg); }, 0) / o.length);
    return { avg: Math.round(avg), sd: Math.round(sd), n: o.length };
  }

  // ---------- tips (one at a time, changes at most every 4 s) ----------
  function candidates() {
    var list = [];
    DRILLS[pref.drill].m.forEach(function (m) { var v = S.ema[m]; if (v != null && v < 55) list.push({ p: 55 - v, t: METRICS[m].tip }); });
    if (S.mic && S.notes >= 6 && S.clean / S.notes < 0.6) list.push({ p: 30, t: 'Some notes sound buzzy or muted. Press right behind the fret, on your fingertips, and check no finger leans on the next string.' });
    var o = S.mic && offStats();
    if (o && o.sd > 45) list.push({ p: 25, t: 'Your notes drift around the click. Drop the tempo by 10 BPM and aim to land exactly on each click.' });
    return list.sort(function (a, b) { return b.p - a.p; });
  }
  function tipTick(now) {
    if (now - S.lastTipCheck < 1000) return;
    S.lastTipCheck = now;
    if (now - S.lastTipAt < 4000) return;
    var tip;
    if (!landmarker) tip = '';
    else if (now - S.lastSeen > 3000) tip = 'I cannot see your hands. Prop the camera so both hands and the neck are in view, with light in front of you.';
    else { var c = candidates(); tip = c.length ? c[0].t : (Object.keys(S.ema).length ? 'Looking good. Stay relaxed, then try the metronome 5 BPM faster.' : ''); }
    if (!tip || tip === S.curTip) return;
    S.curTip = tip; S.lastTipAt = now; ui.tip.textContent = tip;
    if (!/^Looking good|^I cannot see/.test(tip)) {
      if (!S.tips[tip]) { S.tips[tip] = 0; S.tipOrder.push(tip); }
      S.tips[tip]++;
      ui.tips.innerHTML = S.tipOrder.map(function (t) { return '<li>' + esc(t) + (S.tips[t] > 1 ? ' <span class="small">(x' + S.tips[t] + ')</span>' : '') + '</li>'; }).join('');
      ui.tipsum.textContent = 'Tips this session (' + S.tipOrder.length + ')';
    }
  }

  // ---------- audio: mic + metronome ----------
  function ensureAudio() {
    if (!S.audio) S.audio = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    if (S.audio.state === 'suspended') S.audio.resume();
    return S.audio;
  }
  async function micStart(fromButton) {
    if (!S) return;
    try {
      var st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      if (!S) { st.getTracks().forEach(function (t) { t.stop(); }); return; }
      var ac = ensureAudio(), src = ac.createMediaStreamSource(st), an = ac.createAnalyser();
      an.fftSize = 2048; an.smoothingTimeConstant = 0; src.connect(an);
      S.mic = { stream: st, src: src, an: an, td: new Float32Array(an.fftSize), fd: new Float32Array(an.frequencyBinCount), avg: 0, last: 0, pend: [] };
      pref.mic = true; savePref();
    } catch (e) {
      var n = e && e.name;
      badge(n === 'NotAllowedError' ? 'Microphone blocked. The camera coach still works; allow the mic in site settings to get sound tips.' : n === 'NotFoundError' ? 'No microphone found. Camera tips still work.' : 'Could not start the microphone.');
      setTimeout(function () { if (S && /icrophone/.test(ui.badge.textContent)) badge(''); }, 6000);
      if (fromButton) { pref.mic = false; savePref(); }
    }
    paintMic();
  }
  function micStop() {
    if (!S || !S.mic) return;
    try { S.mic.src.disconnect(); } catch (e) { /* ignore */ }
    S.mic.stream.getTracks().forEach(function (t) { t.stop(); });
    S.mic = null; pref.mic = false; savePref(); paintMic();
  }
  function paintMic() { if (!ui || !S) return; ui.micbtn.textContent = S.mic ? 'Mic on' : 'Mic off'; ui.micbtn.setAttribute('aria-pressed', String(!!S.mic)); }
  function rms(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s / a.length); }
  function audioTick(now) {
    var m = S.mic; if (!m) return;
    m.an.getFloatTimeDomainData(m.td);
    var r = rms(m.td), ac = S.audio;
    m.pend.forEach(function (p) {
      if (!p.flat && now - p.t > 70) {
        m.an.getFloatFrequencyData(m.fd);
        var hz = ac.sampleRate / m.an.fftSize, lo = Math.floor(80 / hz), hi = Math.min(m.fd.length, Math.ceil(5000 / hz)), sl = 0, sa = 0, best = 0, bi = lo;
        for (var i = lo; i < hi; i++) { var pw = Math.pow(10, m.fd[i] / 10) + 1e-12; sl += Math.log(pw); sa += pw; if (pw > best) { best = pw; bi = i; } }
        var nb = hi - lo; p.flat = Math.exp(sl / nb) / (sa / nb); p.peakHz = bi * hz;
      }
      if (!p.done && now - p.t > 260) { p.sus = r / (p.peak || 1); p.done = true; }
      if (p.peak < r) p.peak = r;
    });
    m.pend = m.pend.filter(function (p) {
      if (!p.done) return true;
      var isClick = p.click != null && Math.abs(p.click) < 0.06 && p.peakHz > 900 && p.peakHz < 1700 && p.sus < 0.2;
      if (!isClick) {
        S.notes++; if (p.flat < 0.3 && p.sus > 0.18) S.clean++;
        if (p.click != null) { S.offs.push(Math.round(p.click * 1000)); if (S.offs.length > 64) S.offs.shift(); }
      }
      return false;
    });
    if (r > 0.012 && r > m.avg * 2.2 && now - m.last > 110) {
      m.last = now;
      var t = ac.currentTime - 0.008, click = null;
      if (S.metro && S.clicks.length) {
        var beat = 60 / S.metro.bpm, near = S.clicks.reduce(function (a, c) { return Math.abs(c - t) < Math.abs(a - t) ? c : a; });
        if (Math.abs(t - near) < beat / 2) click = t - near;
      }
      m.pend.push({ t: now, peak: r, click: click });
    }
    m.avg = m.avg ? m.avg + 0.05 * (r - m.avg) : r;
  }
  function metroStart() {
    if (!S) return;
    var ac = ensureAudio(), m = { bpm: pref.bpm, next: ac.currentTime + 0.12, beat: 0 };
    m.timer = setInterval(function () {
      if (!S || !S.audio) return;
      m.bpm = pref.bpm;
      while (m.next < S.audio.currentTime + 0.12) {
        click(m.next, m.beat % 4 === 0); S.clicks.push(m.next); if (S.clicks.length > 32) S.clicks.shift();
        m.next += 60 / m.bpm; m.beat++;
      }
    }, 25);
    S.metro = m; paintMetro();
  }
  function click(t, accent) {
    var ac = S.audio, o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = accent ? 1500 : 1000;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(accent ? 0.6 : 0.35, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + 0.06);
  }
  function metroStop() { if (S && S.metro) { clearInterval(S.metro.timer); S.metro = null; S.clicks = []; } paintMetro(); }
  function paintMetro() { if (!ui) return; var b = ui.root.querySelector('[data-a="metro"]'); if (!b) return; var on = !!(S && S.metro); b.textContent = on ? 'Stop metronome' : 'Metronome'; b.setAttribute('aria-pressed', String(on)); }

  // ---------- AI coach ----------
  function averages() {
    var out = {}; Object.keys(METRICS).forEach(function (m) { if (S.cnt[m]) out[m] = Math.round(S.sum[m] / S.cnt[m]); }); return out;
  }
  function summaryText() {
    var avg = averages(), lines = [];
    lines.push('I am using the Fretpath camera coach. Drill: ' + DRILLS[pref.drill].name + '. Session time: ' + Math.max(1, Math.round((performance.now() - S.t0) / 60000)) + ' min. ' + (pref.lefty ? 'I play left-handed.' : 'I play right-handed.'));
    var ms = Object.keys(avg).map(function (m) { return METRICS[m].label + ' ' + avg[m] + (S.ema[m] != null ? ' (now ' + Math.round(S.ema[m]) + ')' : ''); });
    lines.push(ms.length ? 'Camera estimates, 0-100, higher is better: ' + ms.join('; ') + '.' : 'The camera has not measured my hands yet.');
    if (S.spm) lines.push('Hand strokes per minute: about ' + S.spm + '.');
    if (S.metro) lines.push('Metronome: ' + pref.bpm + ' BPM.');
    if (S.mic && S.notes) { var o = offStats(); lines.push('Mic: ' + S.notes + ' notes, ' + Math.round(100 * S.clean / S.notes) + '% clean (estimate)' + (o ? ', timing average ' + o.avg + ' ms, spread ' + o.sd + ' ms' : '') + '.'); }
    if (S.tipOrder.length) lines.push('Tips the coach showed: ' + S.tipOrder.join(' | '));
    return lines.join('\n');
  }
  function snapshot() {
    var v = ui.video; if (!v.videoWidth) return null;
    var sc = Math.min(1, 768 / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * sc); c.height = Math.round(v.videoHeight * sc);
    var g = c.getContext('2d');
    if (S.mirror) { g.translate(c.width, 0); g.scale(-1, 1); }
    g.drawImage(v, 0, 0, c.width, c.height);
    try { return c.toDataURL('image/jpeg', 0.8); } catch (e) { return null; }
  }
  async function askAI() {
    if (!S || S.askBusy) return;
    var AI = window.FretAI, st = AI && typeof AI.status === 'function' ? AI.status() : null;
    if (!AI || !st || !st.ready) { ui.ai.textContent = 'The AI coach is not set up yet. Open the Ask AI tab, pick an engine (free on-device model or your Claude key), then come back.'; return; }
    if (st.busy) { ui.ai.textContent = 'The AI is still answering another question. Try again in a moment.'; return; }
    var img = st.images ? snapshot() : null;
    var q = summaryText() + '\n\nBased on this, give me the 2-3 most important technique fixes and one exercise with a tempo.' + (img ? ' A snapshot of my hands on the guitar is attached; comment on hand position if you can see it.' : '');
    S.askBusy = true; var btn = ui.root.querySelector('[data-a="ask"]'); btn.disabled = true;
    ui.ai.textContent = img ? 'Asking the AI coach (sending one snapshot)...' : 'Asking the AI coach...';
    try {
      var ans = await AI.ask(q, img ? { image: img } : undefined);
      if (!ui) return;
      if (typeof AI.render === 'function') ui.ai.innerHTML = AI.render(ans); else ui.ai.textContent = ans;
    } catch (e) {
      if (ui) ui.ai.textContent = (e && e.message) ? e.message : 'The AI coach could not answer. Try the Ask AI tab.';
    } finally { if (S) S.askBusy = false; if (btn) btn.disabled = false; }
  }

  // ---------- stop + summary ----------
  function stop() {
    if (!S) return;
    var s = S;
    cancelAnimationFrame(s.raf);
    if (s.metro) clearInterval(s.metro.timer);
    if (s.cam) s.cam.getTracks().forEach(function (t) { t.stop(); });
    if (s.mic) { try { s.mic.src.disconnect(); } catch (e) { /* ignore */ } s.mic.stream.getTracks().forEach(function (t) { t.stop(); }); }
    if (s.audio) { try { s.audio.close(); } catch (e) { /* ignore */ } }
    var html = null;
    try { html = summaryHTML(s); } catch (e) { html = null; }
    S = null;
    if (ui && ui.root.isConnected) {
      ui.video.srcObject = null;
      ui.main.hidden = true; ui.intro.hidden = false; badge('');
      if (html) { ui.sum.innerHTML = html; ui.sum.hidden = false; }
      paintMetro();
    }
  }
  function summaryHTML(s) {
    var dur = Math.round((performance.now() - s.t0) / 1000);
    if (dur < 5) return null;
    var avg = {}; Object.keys(METRICS).forEach(function (m) { if (s.cnt[m] >= 2) avg[m] = Math.round(s.sum[m] / s.cnt[m]); });
    var keys = Object.keys(avg).sort(function (a, b) { return avg[b] - avg[a]; });
    var h = '<h3>Session summary</h3><p class="small">' + DRILLS[pref.drill].name + ' - ' + Math.floor(dur / 60) + ' min ' + (dur % 60) + ' s. Camera and mic numbers are estimates.</p>';
    if (!keys.length) return h + '<p>The camera did not get a clear view of your hands this time. Next time, prop the device so both hands and the neck are in frame, with light in front of you.</p>';
    h += '<ul>' + keys.map(function (m) { return '<li>' + METRICS[m].label + ': <b>' + avg[m] + '%</b></li>'; }).join('') + '</ul>';
    var best = keys[0], worst = keys[keys.length - 1];
    if (avg[worst] >= 85) h += '<p>All the measured areas looked good. Best: <b>' + METRICS[best].label + '</b>.</p>';
    else h += '<p>Best: <b>' + METRICS[best].label + '</b>. Needs the most work: <b>' + METRICS[worst].label + '</b>.</p>';
    if (s.mic && s.notes) {
      var o = s.offs.length >= 4 ? (function () { var a = s.offs.reduce(function (x, y) { return x + y; }, 0) / s.offs.length; return Math.round(Math.sqrt(s.offs.reduce(function (x, y) { return x + (y - a) * (y - a); }, 0) / s.offs.length)); })() : null;
      h += '<p>Sound: ' + s.notes + ' notes, about ' + Math.round(100 * s.clean / s.notes) + '% clean' + (o != null ? ', timing spread ' + o + ' ms' : '') + '.</p>';
    }
    var work = keys.slice().reverse().filter(function (m) { return avg[m] < 75; }).slice(0, 3).map(function (m) { return METRICS[m].tip; });
    if (s.mic && s.notes >= 6 && s.clean / s.notes < 0.6) work.push('Clean notes: press just behind the fret on your fingertips; play each string of the chord one at a time to find the buzz.');
    if (!work.length) work.push('Everything looked solid. Raise the metronome by 5 BPM next session and keep the same relaxed feel.');
    h += '<p><b>Work on next:</b></p><ol>' + work.slice(0, 3).map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ol>';
    return h;
  }

  window.addEventListener('pagehide', stop);
  window.FretCoach = { mount: mount, stop: stop, isRunning: function () { return !!S; } };
})();
