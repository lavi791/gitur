/* Fretpath AI guitar helper. Classic script: defines window.FretAI.
   Engines: "local" (WebLLM, on-device, free) and "claude" (user's own Anthropic API key). */
(function () {
  'use strict';
  var KEY = 'fretpath.ai';
  var WEBLLM_URL = 'https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.89/+esm';
  var SDK_URL = 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.22.0/+esm';
  var LOCAL_MODELS = { f16: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC', f32: 'Qwen2.5-1.5B-Instruct-q4f32_1-MLC' };
  var CLAUDE_MODEL = 'claude-opus-5-5';
  var MAX_MSGS = 24; // ~12 turns
  var CHIPS = ['How do I stop F chord buzzing?', 'What should I practise this week?', 'Explain Travis picking',
    'How do I strum more evenly?', 'Which chords should I learn next?'];

  // ---------- settings ----------
  var settings = { engine: 'local', apiKey: '', localOk: false };
  try { var raw = JSON.parse(localStorage.getItem(KEY) || '{}'); if (raw && typeof raw === 'object') Object.assign(settings, raw); } catch (e) { /* ignore */ }
  if (settings.engine !== 'claude') settings.engine = 'local';
  function save() { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ } }

  // ---------- state ----------
  var history = [];   // [{role, content:string}] sent to the model
  var log = [];       // [{who:'user'|'ai'|'err'|'note', text}] shown in the UI
  var busy = false, abortFn = null, refused = false;
  var local = { engine: null, loading: false, progress: 0, text: '', err: '', model: '' };
  var claude = { mod: null, client: null, keyUsed: '' };
  var ui = null;      // {root, log, input, send, stop, status, ...}

  // ---------- system prompt ----------
  var BASE_PROMPT = [
    "You are Fretpath's guitar coach inside a free guitar-learning web app. The user is often a teenager who already strums songs and wants better technique.",
    'Scope: ONLY guitar - technique, chords, theory as it applies to guitar, gear and setup, practice advice, and how to play songs (describe chords, progressions, strum patterns and techniques).',
    'Do not reproduce song lyrics or full tabs of copyrighted songs; describe chords, the progression and the feel instead.',
    'If a question is not about guitar or music practice, reply in one or two friendly sentences that you only help with guitar, and suggest a guitar question instead.',
    'Be concise and practical: a short answer, then at most 3-5 bullet points. When relevant, suggest one concrete exercise with a metronome tempo (BPM) and how long to do it.',
    'Personalise using the player context JSON below (level 0-5, styles, goals, recent drills with best and goal BPM). Do not repeat the JSON back.',
    'Format as plain text: short paragraphs, "- " bullet lists, **bold** for key words, and ``` blocks for tab or chord diagrams. No HTML, no tables, no emoji.'
  ].join('\n');
  function contextJSON() {
    var c; try { c = typeof window.fretpathContext === 'function' ? window.fretpathContext() : undefined; } catch (e) { c = undefined; }
    if (!c || typeof c !== 'object') return 'Player context: unknown (treat as a beginner-intermediate player who can strum basic songs).';
    var keep = {}; ['name', 'level', 'levelName', 'styles', 'goals', 'guitar', 'minutesPerDay'].forEach(function (k) { if (c[k] != null) keep[k] = c[k]; });
    if (Array.isArray(c.recent)) keep.recent = c.recent.slice(0, 8);
    var s = JSON.stringify(keep); return 'Player context: ' + (s.length > 2500 ? s.slice(0, 2500) : s);
  }
  function systemPrompt() { return BASE_PROMPT + '\n\n' + contextJSON(); }

  // ---------- tiny safe markdown renderer (escapes first, never injects raw model HTML) ----------
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function inline(s) {
    return String(s).split(/(`[^`\n]+`)/).map(function (p, i) {
      if (i % 2) return '<code>' + esc(p.slice(1, -1)) + '</code>';
      return esc(p).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    }).join('');
  }
  function render(src) {
    var out = [], parts = String(src || '').split(/```[^\n]*\n?/);
    parts.forEach(function (part, i) {
      if (i % 2) { out.push('<pre>' + esc(part.replace(/\n$/, '')) + '</pre>'); return; }
      var lines = part.split('\n'), para = [], list = null, tab = [];
      function flushP() { if (para.length) out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; }
      function flushL() { if (list) out.push('<' + list.t + '>' + list.items.map(function (x) { return '<li>' + inline(x) + '</li>'; }).join('') + '</' + list.t + '>'); list = null; }
      function flushT() { if (tab.length) out.push('<pre>' + esc(tab.join('\n')) + '</pre>'); tab = []; }
      lines.forEach(function (ln) {
        var m;
        if (/^\s*[eBGDAEbgda]\s?\|[-0-9hpbrx\/\\|~ ]*$/.test(ln)) { flushP(); flushL(); tab.push(ln); return; }
        flushT();
        if (!ln.trim()) { flushP(); flushL(); return; }
        if ((m = ln.match(/^\s*#{1,4}\s+(.*)$/))) { flushP(); flushL(); out.push('<p><strong>' + inline(m[1].replace(/\*\*/g, '')) + '</strong></p>'); return; }
        if ((m = ln.match(/^\s*(?:[-*\u2022])\s+(.*)$/))) { flushP(); if (!list || list.t !== 'ul') { flushL(); list = { t: 'ul', items: [] }; } list.items.push(m[1]); return; }
        if ((m = ln.match(/^\s*\d+[.)]\s+(.*)$/))) { flushP(); if (!list || list.t !== 'ol') { flushL(); list = { t: 'ol', items: [] }; } list.items.push(m[1]); return; }
        if (list && /^\s{2,}\S/.test(ln)) { list.items[list.items.length - 1] += ' ' + ln.trim(); return; }
        flushL(); para.push(ln);
      });
      flushT(); flushP(); flushL();
    });
    return out.join('');
  }

  // ---------- CSS ----------
  function injectCSS() {
    if (document.getElementById('fai-css')) return;
    var st = document.createElement('style'); st.id = 'fai-css';
    st.textContent = [
      '.fai{display:grid;gap:12px;max-width:820px;margin:0 auto;color:var(--ink)}.fai [hidden]{display:none!important}',
      '.fai-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between}',
      '.fai-status{font-size:14px;color:var(--mute);overflow-wrap:anywhere}',
      '.fai-set{border:1.5px solid var(--line);border-radius:14px;padding:14px;background:var(--panel);display:grid;gap:10px}',
      '.fai-set[hidden]{display:none}',
      '.fai-set fieldset{border:0;padding:0;margin:0;display:grid;gap:6px}',
      '.fai-set legend{font:600 15px Archivo,Inter,sans-serif;margin-bottom:4px}',
      '.fai-opt{display:flex;gap:10px;align-items:flex-start;font-size:15px;color:var(--ink);min-height:44px;padding:6px 0}',
      '.fai-opt input{width:22px;height:22px;accent-color:var(--acc);flex:none;margin-top:2px}',
      '.fai-key{display:flex;gap:8px;flex-wrap:wrap}.fai-key input{flex:1 1 200px;font-size:16px}',
      '.fai-bar{height:10px;border-radius:5px;background:var(--bg);border:1px solid var(--line);overflow:hidden}',
      '.fai-bar i{display:block;height:100%;width:0;background:var(--acc);transition:width .3s}',
      '.fai-log{display:grid;gap:10px;min-height:120px;max-height:min(60vh,560px);overflow-y:auto;padding:4px;border:1.5px solid var(--line);border-radius:14px;background:var(--bg)}',
      '.fai-msg{padding:10px 14px;border-radius:12px;max-width:92%;overflow-wrap:anywhere;font-size:15.5px;line-height:1.55}',
      '.fai-msg p{margin:.35em 0}.fai-msg ul,.fai-msg ol{margin:.35em 0;padding-left:1.3em}',
      '.fai-msg pre{font:13.5px/1.4 "JetBrains Mono",monospace;overflow-x:auto;white-space:pre;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin:6px 0}',
      '.fai-msg code{font:14px "JetBrains Mono",monospace;background:var(--panel);border-radius:4px;padding:0 4px}',
      '.fai-u{justify-self:end;background:var(--accbg);border:1px solid var(--acc)}',
      '.fai-a{justify-self:start;background:var(--panel);border:1px solid var(--line)}',
      '.fai-err{justify-self:stretch;max-width:none;border:1.5px solid var(--acc);color:var(--ink);background:var(--bg)}',
      '.fai-note{justify-self:center;max-width:none;font-size:14px;color:var(--mute)}',
      '.fai-empty{color:var(--mute);font-size:15px;padding:10px}',
      '.fai-chips{display:flex;flex-wrap:wrap;gap:8px}.fai-chips button{font-weight:500;font-size:15px;background:var(--bg);text-align:left}',
      '.fai-form{display:grid;grid-template-columns:1fr auto;gap:8px;align-items:end}',
      '.fai-form textarea{font:16px/1.45 Inter,system-ui,sans-serif;resize:vertical;min-height:52px;max-height:200px}',
      '.fai-form .fai-btns{display:flex;gap:8px}',
      '@media(max-width:480px){.fai-form{grid-template-columns:1fr}.fai-form .fai-btns>*{flex:1;justify-content:center}}',
      '.fai-cursor::after{content:"";display:inline-block;width:.5em;height:1em;vertical-align:-2px;background:var(--acc);margin-left:2px;animation:faiB 1s steps(2) infinite}',
      '@keyframes faiB{50%{opacity:0}}'
    ].join('\n');
    document.head.appendChild(st);
  }

  // ---------- status ----------
  function status() {
    if (settings.engine === 'claude') return { engine: 'claude', ready: !!settings.apiKey, images: true, busy: busy };
    return { engine: 'local', ready: !!local.engine, images: false, busy: busy };
  }
  function statusText() {
    if (settings.engine === 'claude') return settings.apiKey ? 'Engine: Claude (your API key)' : 'Engine: Claude - add your API key in Settings';
    if (!('gpu' in navigator)) return 'Engine: Free on-device - not supported on this browser (see Settings)';
    if (local.engine) return 'Engine: Free on-device model (ready, runs offline)';
    if (local.loading) return 'Downloading free model: ' + Math.round(local.progress * 100) + '%';
    if (local.err) return 'Engine: Free on-device - failed to load (see Settings)';
    return 'Engine: Free on-device - tap "Download free model" in Settings to start';
  }

  // ---------- local engine (WebLLM) ----------
  function UErr(msg) { var e = new Error(msg); e.user = true; return e; }
  async function loadLocal() {
    if (local.engine) return local.engine;
    if (local.loading) throw UErr('The free model is still downloading. Please wait for it to finish.');
    if (!('gpu' in navigator)) throw UErr('This browser or device cannot run the free on-device model (it needs WebGPU, available in recent Chrome, Edge and Safari 26+ on most laptops and newer phones). Switch to "Claude (your own API key)" in Settings instead.');
    local.loading = true; local.err = ''; local.progress = 0; local.text = 'Starting...'; refresh();
    try {
      var adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw UErr('WebGPU is present but no graphics adapter is available on this device, so the free model cannot run here. Try the Claude option.');
      local.model = adapter.features && adapter.features.has('shader-f16') ? LOCAL_MODELS.f16 : LOCAL_MODELS.f32;
      var webllm;
      try { webllm = await import(WEBLLM_URL); } catch (e) { throw UErr('Could not download the AI library. Check your internet connection and try again.'); }
      local.engine = await webllm.CreateMLCEngine(local.model, {
        initProgressCallback: function (r) { local.progress = r.progress || 0; local.text = r.text || ''; refresh(); }
      });
      settings.localOk = true; save();
      return local.engine;
    } catch (e) {
      local.err = e.user ? e.message : 'The free model failed to load: ' + (e && e.message ? e.message : e) + '. Your device may not have enough memory; try the Claude option.';
      throw UErr(local.err);
    } finally { local.loading = false; refresh(); }
  }
  async function runLocal(msgs, onText) {
    var eng = local.engine;
    if (!eng) throw UErr('The free on-device model is not loaded yet. Open Settings in the Ask AI tab and tap "Download free model".');
    var stopped = false, STOP = {}, release;
    var stopP = new Promise(function (r) { release = r; });
    abortFn = function () { stopped = true; try { eng.interruptGenerate(); } catch (e) { /* ignore */ } release(STOP); };
    var text = '';
    var chunks = await Promise.race([eng.chat.completions.create({
      messages: [{ role: 'system', content: systemPrompt() }].concat(msgs.map(function (m) { return { role: m.role, content: typeof m.content === 'string' ? m.content : m.text }; })),
      stream: true, temperature: 0.6, max_tokens: 700
    }), stopP]);
    if (chunks !== STOP) {
      var it = chunks[Symbol.asyncIterator]();
      while (!stopped) {
        var r = await Promise.race([it.next(), stopP]);
        if (r === STOP || r.done) break;
        var c = r.value, d = c.choices && c.choices[0] && c.choices[0].delta && c.choices[0].delta.content;
        if (d) { text += d; onText(text); }
      }
    }
    if (stopped && !text) refused = true; // nothing to keep in history
    return text + (stopped ? '\n\n(stopped)' : '');
  }

  // ---------- Claude engine (@anthropic-ai/sdk in the browser) ----------
  async function sdk() {
    if (claude.mod) return claude.mod;
    var mod;
    try { mod = await import(SDK_URL); } catch (e) { throw UErr('Could not download the Claude library. Check your internet connection and try again.'); }
    claude.mod = mod.default || mod.Anthropic;
    return claude.mod;
  }
  async function runClaude(msgs, onText) {
    if (!settings.apiKey) throw UErr('Add your Anthropic API key in Settings first (or switch to the free on-device model).');
    var Anthropic = await sdk();
    if (!claude.client || claude.keyUsed !== settings.apiKey) {
      claude.client = new Anthropic({ apiKey: settings.apiKey, dangerouslyAllowBrowser: true });
      claude.keyUsed = settings.apiKey;
    }
    var stream = claude.client.beta.messages.stream({
      model: CLAUDE_MODEL,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      system: systemPrompt(),
      messages: msgs
    });
    var stopped = false; abortFn = function () { stopped = true; try { stream.abort(); } catch (e) { /* ignore */ } };
    var text = '';
    try {
      for await (var ev of stream) {
        if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') { text += ev.delta.text; onText(text); }
      }
      var final = await stream.finalMessage();
      if (final.stop_reason === 'refusal') {
        refused = true;
        return "Sorry, I can't help with that one. Try asking about a chord, a technique, a song's progression or your practice plan.";
      }
      var out = '';
      (final.content || []).forEach(function (b) { if (b.type === 'text') out += b.text; });
      out = out || text;
      if (final.stop_reason === 'max_tokens') out += '\n\n(answer cut short)';
      return out;
    } catch (e) {
      if (stopped || (Anthropic.APIUserAbortError && e instanceof Anthropic.APIUserAbortError)) return (text || '') + '\n\n(stopped)';
      if (e instanceof Anthropic.AuthenticationError) throw UErr('Your Anthropic API key was rejected (401). Check it in Settings, or create a new one at console.anthropic.com.');
      if (e instanceof Anthropic.PermissionDeniedError) throw UErr('This API key does not have permission to use this model (403). Check your Anthropic account.');
      if (e instanceof Anthropic.RateLimitError) throw UErr('Too many requests right now (429). Wait a minute and try again, or check your Anthropic usage limits.');
      if (e instanceof Anthropic.BadRequestError) throw UErr('The request was not accepted (400): ' + (e.message || 'bad request') + '. If you attached a snapshot, try without it.');
      if (Anthropic.APIConnectionError && e instanceof Anthropic.APIConnectionError) throw UErr('Could not reach Anthropic. Check your internet connection.');
      if (e instanceof Anthropic.APIError) throw UErr('Claude API error' + (e.status ? ' ' + e.status : '') + ': ' + (e.message || 'unknown') + '. Try again in a moment.');
      throw e;
    }
  }

  // ---------- ask ----------
  function parseImage(image) {
    if (!image) return null;
    var m = String(image).match(/^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/);
    if (m) return { media_type: m[1], data: m[2] };
    return { media_type: 'image/jpeg', data: String(image) }; // bare base64 JPEG
  }
  async function ask(text, opts) {
    text = String(text || '').trim();
    if (!text) throw UErr('Type a question first.');
    if (busy) throw UErr('Still answering the last question. Wait for it or press Stop.');
    var img = parseImage(opts && opts.image);
    busy = true; refused = false;
    var userShown = img ? text + '\n\n(camera snapshot attached)' : text;
    log.push({ who: 'user', text: userShown });
    var aiEntry = { who: 'ai', text: '', live: true }; log.push(aiEntry);
    refresh(); scrollDown();
    var msgs = history.slice(-(MAX_MSGS - 1));
    var useClaude = settings.engine === 'claude';
    var current;
    if (useClaude && img) current = { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: img.media_type, data: img.data } }, { type: 'text', text: text }] };
    else current = { role: 'user', content: img ? text + '\n(A camera snapshot was taken but this engine cannot see images.)' : text };
    var update = throttle(function (t) { aiEntry.text = t; paintLive(aiEntry); }, 60);
    try {
      var answer = useClaude ? await runClaude(msgs.concat([current]), update) : await runLocal(msgs.concat([current]), update);
      update.cancel();
      answer = String(answer || '').trim() || '(no answer)';
      aiEntry.text = answer; aiEntry.live = false;
      if (!refused) history.push({ role: 'user', content: userShown }, { role: 'assistant', content: answer });
      if (history.length > MAX_MSGS) history = history.slice(-MAX_MSGS);
      return answer;
    } catch (e) {
      update.cancel();
      log.splice(log.indexOf(aiEntry), 1);
      log.push({ who: 'err', text: e && e.user ? e.message : 'Something went wrong: ' + (e && e.message ? e.message : e) });
      throw e;
    } finally {
      busy = false; abortFn = null; refresh(); scrollDown();
    }
  }
  function throttle(fn, ms) {
    var t = null, last = null;
    function f(v) { last = v; if (!t) t = setTimeout(function () { t = null; fn(last); }, ms); }
    f.cancel = function () { clearTimeout(t); t = null; };
    return f;
  }

  // ---------- UI ----------
  function mount(container) {
    if (!container) return;
    injectCSS();
    container.innerHTML = [
      '<div class="fai">',
      ' <div class="fai-head"><div><h2>Ask the guitar coach</h2><div class="fai-status" data-k="status" aria-live="polite"></div></div>',
      '  <div class="row"><button type="button" data-a="settings" aria-expanded="false" aria-controls="fai-set">Settings</button><button type="button" data-a="clear">Clear chat</button></div></div>',
      ' <div class="fai-set" id="fai-set" data-k="set" hidden>',
      '  <fieldset><legend>AI engine</legend>',
      '   <label class="fai-opt"><input type="radio" name="fai-eng" value="local"><span><b>Free (runs on your device)</b><br><span class="small">Downloads a small model (about 1 GB, once) and answers offline. Needs WebGPU. Simpler answers.</span></span></label>',
      '   <label class="fai-opt"><input type="radio" name="fai-eng" value="claude"><span><b>Claude (your own API key)</b><br><span class="small">Smarter answers and can look at your camera snapshot in the Coach. Needs an Anthropic API key.</span></span></label>',
      '  </fieldset>',
      '  <div data-k="localbox"><div class="row"><button type="button" class="pri" data-a="dl">Download free model</button><span class="small" data-k="lnote"></span></div>',
      '   <div class="fai-bar" data-k="bar" hidden><i></i></div><div class="small" data-k="ltext" aria-live="polite"></div></div>',
      '  <div data-k="claudebox"><label for="fai-key">Anthropic API key</label>',
      '   <div class="fai-key"><input id="fai-key" type="password" autocomplete="off" spellcheck="false" placeholder="sk-ant-..." data-k="key">',
      '   <button type="button" data-a="show" aria-pressed="false">Show</button><button type="button" class="pri" data-a="savekey">Save key</button><button type="button" data-a="rmkey">Remove</button></div>',
      '   <p class="small">Your key is stored only in this browser on this device and is sent only to Anthropic. Usage is billed to your Anthropic account. Do not use this on a shared computer.</p></div>',
      ' </div>',
      ' <div class="fai-log" data-k="log" role="log" aria-live="polite" aria-label="Conversation"></div>',
      ' <div class="fai-chips" data-k="chips"></div>',
      ' <form class="fai-form" data-k="form"><label for="fai-in" class="small" style="grid-column:1/-1;margin-bottom:-4px">Your guitar question</label>',
      '  <textarea id="fai-in" rows="2" data-k="input" placeholder="e.g. How do I switch from G to C faster?"></textarea>',
      '  <div class="fai-btns"><button type="submit" class="pri" data-k="send">Send</button><button type="button" data-a="stop" data-k="stop" hidden>Stop</button></div></form>',
      ' <p class="small">Answers come from an AI and can be wrong. Guitar topics only.</p>',
      '</div>'
    ].join('');
    var root = container.firstElementChild, q = function (k) { return root.querySelector('[data-k="' + k + '"]'); };
    ui = { root: root, status: q('status'), set: q('set'), log: q('log'), chips: q('chips'), form: q('form'), input: q('input'), send: q('send'), stop: q('stop'),
      key: q('key'), localbox: q('localbox'), claudebox: q('claudebox'), bar: q('bar'), ltext: q('ltext'), lnote: q('lnote') };
    ui.chips.innerHTML = CHIPS.map(function (c) { return '<button type="button" data-chip="' + esc(c) + '">' + esc(c) + '</button>'; }).join('');
    ui.key.value = settings.apiKey || '';
    root.querySelectorAll('input[name="fai-eng"]').forEach(function (r) { r.checked = r.value === settings.engine; });
    if (!settings.apiKey && settings.engine === 'local' && !('gpu' in navigator)) ui.set.hidden = false;

    root.addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b || !root.contains(b)) return;
      var a = b.getAttribute('data-a'), chip = b.getAttribute('data-chip');
      if (chip) { submit(chip); return; }
      if (a === 'settings') { ui.set.hidden = !ui.set.hidden; refresh(); }
      else if (a === 'clear') { if (abortFn) abortFn(); history = []; log = []; refresh(); }
      else if (a === 'stop') { if (abortFn) abortFn(); }
      else if (a === 'dl') { loadLocal().catch(function () { /* shown in settings */ }); }
      else if (a === 'show') { var sh = ui.key.type === 'password'; ui.key.type = sh ? 'text' : 'password'; b.textContent = sh ? 'Hide' : 'Show'; b.setAttribute('aria-pressed', String(sh)); }
      else if (a === 'savekey') {
        var k = ui.key.value.trim();
        if (!k) { note('Paste your key first.'); return; }
        if (!/^sk-ant-/.test(k)) note('That does not look like an Anthropic key (they start with "sk-ant-"). Saved anyway.');
        settings.apiKey = k; settings.engine = 'claude'; save(); syncRadios(); note('Key saved on this device. Engine set to Claude.');
      } else if (a === 'rmkey') { settings.apiKey = ''; ui.key.value = ''; claude.client = null; save(); note('Key removed from this device.'); }
    });
    root.addEventListener('change', function (ev) {
      if (ev.target.name === 'fai-eng') { settings.engine = ev.target.value; save(); refresh(); }
    });
    ui.form.addEventListener('submit', function (ev) { ev.preventDefault(); submit(ui.input.value); });
    ui.input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && window.matchMedia('(pointer:fine)').matches) { ev.preventDefault(); submit(ui.input.value); }
    });
    // Auto-load the on-device model if it was downloaded before (it comes from the browser cache).
    if (settings.engine === 'local' && settings.localOk && !local.engine && !local.loading && 'gpu' in navigator) loadLocal().catch(function () { /* shown in UI */ });
    refresh(); scrollDown();
  }
  function syncRadios() { if (ui) ui.root.querySelectorAll('input[name="fai-eng"]').forEach(function (r) { r.checked = r.value === settings.engine; }); refresh(); }
  function note(t) { log.push({ who: 'note', text: t }); refresh(); scrollDown(); }
  function submit(t) {
    if (!String(t || '').trim() || busy) return;
    if (ui) ui.input.value = '';
    ask(t).catch(function () { /* error already shown inline */ });
  }
  function paintLive(entry) {
    if (!ui || !ui.root.isConnected) return;
    var el = ui.log.querySelector('[data-live]');
    if (!el) { refresh(); return; }
    el.innerHTML = render(entry.text) || '<p class="small">Thinking...</p>';
    el.classList.add('fai-cursor');
    var nearBottom = ui.log.scrollHeight - ui.log.scrollTop - ui.log.clientHeight < 80;
    if (nearBottom) scrollDown();
  }
  function refresh() {
    if (!ui || !ui.root.isConnected) return;
    var st = status();
    ui.status.textContent = statusText();
    ui.root.querySelector('[data-a="settings"]').setAttribute('aria-expanded', String(!ui.set.hidden));
    ui.localbox.hidden = settings.engine !== 'local';
    ui.claudebox.hidden = settings.engine !== 'claude';
    var dl = ui.root.querySelector('[data-a="dl"]');
    var noGpu = !('gpu' in navigator);
    dl.hidden = !!local.engine || noGpu; dl.disabled = local.loading;
    dl.textContent = local.loading ? 'Downloading...' : (local.err ? 'Try again' : (settings.localOk ? 'Load free model' : 'Download free model'));
    ui.lnote.textContent = local.engine ? 'Model ready: ' + local.model : (noGpu ? '' : 'About 1 GB, downloaded once and cached by your browser. Use Wi-Fi.');
    ui.bar.hidden = !local.loading; ui.bar.firstElementChild.style.width = Math.round(local.progress * 100) + '%';
    ui.ltext.textContent = noGpu ? 'This browser or device cannot run the free on-device model because it has no WebGPU. Choose "Claude (your own API key)" above, or try a recent Chrome or Edge on a laptop.'
      : local.err ? local.err : local.loading ? Math.round(local.progress * 100) + '% - ' + local.text : '';
    ui.send.disabled = busy; ui.stop.hidden = !busy;
    ui.chips.hidden = log.some(function (m) { return m.who === 'user'; });
    if (!log.length) { ui.log.innerHTML = '<div class="fai-empty">Ask anything about guitar: chords, technique, theory, gear or what to practise. ' + (st.ready ? '' : 'First pick an engine in Settings.') + '</div>'; return; }
    ui.log.innerHTML = log.map(function (m) {
      if (m.who === 'user') return '<div class="fai-msg fai-u">' + render(m.text) + '</div>';
      if (m.who === 'err') return '<div class="fai-msg fai-err" role="alert">' + esc(m.text) + '</div>';
      if (m.who === 'note') return '<div class="fai-msg fai-note">' + esc(m.text) + '</div>';
      return '<div class="fai-msg fai-a' + (m.live ? ' fai-cursor" data-live="1' : '') + '">' + (render(m.text) || (m.live ? '<p class="small">Thinking...</p>' : '')) + '</div>';
    }).join('');
  }
  function scrollDown() { if (ui && ui.log) ui.log.scrollTop = ui.log.scrollHeight; }

  window.FretAI = {
    mount: mount,
    ask: ask,
    status: status,
    render: render,
    stop: function () { if (abortFn) abortFn(); },
    get settings() { return { engine: settings.engine, hasKey: !!settings.apiKey, localReady: !!local.engine }; }
  };
})();
