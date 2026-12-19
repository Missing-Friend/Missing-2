(() => {
  'use strict';

  // =====================================================================
  //  Config
  // =====================================================================
  const MENU_URL = 'index.html';
  const CHEATER_URL = 'cheater.html';
  const PREV_KEY = 'missing2_part1';     // written by start.js when you unlock the basement door
  const SAVE_KEY = 'missing2_upstairs';  // the last checkpoint
  const RESULT_KEY = 'missing2_part2';   // written when this part ends
  const SETTINGS_KEY = 'ducks2_settings';
  const DEV_BYPASS = /[?&]dev=nick\b/.test(window.location.search); // testing shortcut: upstairs.html?dev=nick
  const SAFE_CODE = '261';
  const R = 14;                // size of the player for collisions
  const WALK = 200;            // walking speed
  const SNEAK = 100;           // sneaking speed
  const CHECK_EVERY = 5;       // a checkpoint every this many objectives

  // =====================================================================
  //  The cheater check. You only get in by coming up the basement stairs.
  // =====================================================================
  function allowedIn() {
    try {
      const prev = JSON.parse(localStorage.getItem(PREV_KEY));
      if (prev && prev.flags && prev.flags.unlocked) return true;
      if (localStorage.getItem(SAVE_KEY)) return true;
    } catch (e) {
      return true; // storage is blocked, so there is nothing to check
    }
    return DEV_BYPASS;
  }

  if (!allowedIn()) {
    window.location.replace(CHEATER_URL);
    return;
  }

  const $ = (id) => document.getElementById(id);
  const rnd = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
  const app = $('app');
  const later = (ms, fn) => setTimeout(fn, ms);

  const settings = Object.assign(
    { sound: true, volume: 70 },
    (() => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch (e) { return {}; } })()
  );

  // =====================================================================
  //  The game state (this is what a checkpoint saves)
  // =====================================================================
  function freshState() {
    return {
      v: 1,
      level: 'ground', px: 570, py: 220, dir: 'down',
      inv: {},
      n: { bottles: 0, batteries: 0, sheets: 0 },
      bat: 100,
      done: {},
      ach: {},
      info: [],
      flags: {},
      c: { deaths: 0, hides: 0, barks: 0, couch: 0, tv: 0, fridge: 0, flush: 0, wrong: 0, bottles: 0, paintings: 0, hid: 0 },
      visited: { ground: true },
      playMs: 0
    };
  }

  let state = freshState();
  let cpSnap = null;       // JSON of the last checkpoint
  let flashOn = false;

  function adopt(s) {
    const f = freshState();
    state = Object.assign(f, s);
    state.inv = Object.assign({}, s.inv);
    state.n = Object.assign(f.n, s.n);
    state.c = Object.assign(freshState().c, s.c);
    state.flags = Object.assign({}, s.flags);
    state.done = Object.assign({}, s.done);
    state.ach = Object.assign({}, s.ach);
    state.visited = Object.assign({ ground: true }, s.visited);
    state.info = Array.isArray(s.info) ? s.info.slice() : [];
  }

  function loadSave() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY));
      if (s && s.snap && s.snap.v === 1) return s;
    } catch (e) { /* no save */ }
    return null;
  }

  function saveCheckpoint(quiet) {
    state.playMs = Math.round(state.playMs);
    cpSnap = JSON.stringify(state);
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ snap: state })); } catch (e) { /* blocked */ }
    if (!quiet) toast('Checkpoint', 'Progress saved', 'ach');
  }

  // =====================================================================
  //  Sound (made in the browser, no audio files)
  // =====================================================================
  const audio = (() => {
    let ctx = null;
    let master = null;
    let noiseBuf = null;
    let ambientOn = false;
    let beatTimer = 0;

    function ensure() {
      if (ctx) return ctx;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = settings.sound ? (settings.volume / 100) * 0.9 : 0;
      master.connect(ctx.destination);
      return ctx;
    }

    function running() { return !!ctx && ctx.state === 'running' && settings.sound; }

    function unlock(cb) {
      const c = ensure();
      if (!c) return;
      if (c.state === 'suspended') c.resume().then(() => { if (cb) cb(); });
      else if (cb) cb();
    }

    function noise() {
      if (noiseBuf) return noiseBuf;
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      return noiseBuf;
    }

    function tone(type, from, to, len, vol, delay) {
      if (!running()) return;
      const t = ctx.currentTime + (delay || 0);
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(from, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(1, to), t + len);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + len);
      o.connect(g);
      g.connect(master);
      o.start(t);
      o.stop(t + len + 0.02);
    }

    function burst(len, vol, filterType, freq, sweepTo, delay) {
      if (!running()) return;
      const t = ctx.currentTime + (delay || 0);
      const src = ctx.createBufferSource();
      src.buffer = noise();
      const f = ctx.createBiquadFilter();
      f.type = filterType;
      f.frequency.setValueAtTime(freq, t);
      if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + len);
      const g = ctx.createGain();
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + len);
      src.connect(f);
      f.connect(g);
      g.connect(master);
      src.start(t);
      src.stop(t + len + 0.02);
    }

    // The house at night: a low hum, creaks, and a drip or two
    function ambient() {
      if (ambientOn || !running()) return;
      ambientOn = true;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = 44;
      g.gain.value = 0.05;
      o.connect(g);
      g.connect(master);
      o.start();
      (function creak() {
        later(rnd(6000, 15000), () => {
          if (state.level === 'yard') {
            for (let i = 0; i < 3; i++) tone('sine', 4300, 4300, 0.05, 0.03, i * 0.09);
          } else {
            burst(0.8, 0.12, 'bandpass', 260, 700);
          }
          creak();
        });
      })();
    }

    return {
      ensure, running, unlock, ambient, tone, burst,
      click: () => tone('square', 900, 700, 0.04, 0.12),
      step: () => burst(0.06, 0.1, 'lowpass', 400),
      soft: () => burst(0.05, 0.04, 'lowpass', 300),
      thud: () => tone('sine', 90, 36, 0.4, 0.7),
      zap: () => { burst(0.5, 0.7, 'bandpass', 3000, 400); tone('square', 120, 50, 0.5, 0.5); },
      snap: () => { burst(0.25, 0.9, 'highpass', 1500); tone('sawtooth', 220, 40, 0.3, 0.6); },
      smash: () => { burst(0.7, 0.9, 'highpass', 1800); tone('sine', 140, 50, 0.4, 0.6); },
      glass: () => { burst(0.5, 0.5, 'highpass', 3500); tone('triangle', 2600, 900, 0.3, 0.2); },
      chime: () => { tone('sine', 880, 880, 0.35, 0.2); later(120, () => tone('sine', 1320, 1320, 0.5, 0.2)); },
      creak: () => burst(0.9, 0.3, 'bandpass', 300, 900),
      door: () => { burst(0.6, 0.35, 'bandpass', 200, 600); tone('sine', 70, 40, 0.3, 0.3); },
      bark: () => { tone('sawtooth', 420, 150, 0.16, 0.4); tone('sawtooth', 460, 160, 0.18, 0.4, 0.24); tone('sawtooth', 400, 140, 0.2, 0.4, 0.5); },
      growl: () => { tone('sawtooth', 95, 55, 0.8, 0.22); tone('sawtooth', 101, 58, 0.8, 0.18); },
      sniff: () => { burst(0.12, 0.15, 'highpass', 2500); burst(0.12, 0.15, 'highpass', 2500, null, 0.2); },
      heart: () => { tone('sine', 62, 38, 0.18, 0.65); tone('sine', 58, 36, 0.2, 0.55, 0.22); },
      boot: () => { tone('sine', 70, 40, 0.18, 0.5); burst(0.12, 0.2, 'lowpass', 220); },
      note: (i) => tone('triangle', [330, 392, 440, 523][i] || 330, [330, 392, 440, 523][i] || 330, 0.7, 0.28),
      wrong: () => { tone('sawtooth', 110, 90, 0.5, 0.25); tone('sawtooth', 116, 92, 0.5, 0.25); },
      alarm: () => { for (let i = 0; i < 6; i++) tone('square', 1100, 700, 0.22, 0.2, i * 0.3); },
      engine: () => { burst(1.8, 0.35, 'lowpass', 160, 90); tone('sawtooth', 48, 90, 1.6, 0.35); },
      motor: () => { for (let i = 0; i < 10; i++) tone('sawtooth', 70, 60, 0.1, 0.25, i * 0.13); },
      radio: () => { burst(1.2, 0.25, 'bandpass', 1800, 800); tone('sine', 700, 700, 0.5, 0.06, 0.2); },
      whoosh: () => burst(0.4, 0.3, 'bandpass', 600, 2500),
      staticBurst: () => burst(0.8, 0.5, 'highpass', 800),
      crtOff: () => { tone('sine', 1800, 80, 0.6, 0.3); burst(0.5, 0.3, 'highpass', 3000); },
      rip: () => burst(0.5, 0.35, 'highpass', 1200, 4000),
      heartbeatOn() {
        if (beatTimer) return;
        beatTimer = setInterval(() => audio.heart(), 620);
      },
      heartbeatOff() { clearInterval(beatTimer); beatTimer = 0; }
    };
  })();

  // =====================================================================
  //  Toasts, dialog, panels
  // =====================================================================
  function toast(small, text, kind) {
    const el = document.createElement('div');
    el.className = 'toast-item' + (kind ? ' ' + kind : '');
    const s = document.createElement('small');
    const t = document.createElement('span');
    s.textContent = small;
    t.textContent = text;
    el.appendChild(s);
    el.appendChild(t);
    $('toast').appendChild(el);
    later(3700, () => el.remove());
  }

  let dlgActive = false;
  let dlgQueue = [];
  let dlgDone = null;
  let dlgTyping = null;
  let dlgFull = '';

  function say(lines, done) {
    dlgQueue = (Array.isArray(lines) ? lines : [lines]).map(l => (typeof l === 'string' ? { who: '', text: l } : l));
    dlgDone = done || null;
    dlgActive = true;
    $('dialog').classList.add('show');
    nextLine();
  }

  function nextLine() {
    if (!dlgQueue.length) {
      dlgActive = false;
      $('dialog').classList.remove('show');
      const d = dlgDone;
      dlgDone = null;
      if (d) d();
      return;
    }
    const l = dlgQueue.shift();
    $('dlg-who').textContent = l.who || '';
    $('dialog').classList.toggle('narr', !l.who);
    dlgFull = l.text;
    $('dlg-text').textContent = '';
    clearInterval(dlgTyping);
    let i = 0;
    dlgTyping = setInterval(() => {
      i++;
      $('dlg-text').textContent = dlgFull.slice(0, i);
      if (i >= dlgFull.length) { clearInterval(dlgTyping); dlgTyping = null; }
    }, 14);
  }

  function advanceDialog() {
    if (!dlgActive) return;
    if (dlgTyping) {
      clearInterval(dlgTyping);
      dlgTyping = null;
      $('dlg-text').textContent = dlgFull;
    } else {
      nextLine();
    }
  }

  $('dialog').addEventListener('click', advanceDialog);

  let panelOpen = null;

  function openPanel(id) {
    closePanel();
    const p = $(id);
    p.hidden = false;
    panelOpen = p;
    const first = p.querySelector('input, button');
    if (first) first.focus();
  }

  function closePanel() {
    if (!panelOpen) return;
    panelOpen.hidden = true;
    delete panelOpen.dataset.locked;
    panelOpen = null;
  }

  document.querySelectorAll('.panel-close').forEach(b => b.addEventListener('click', closePanel));

  // A menu of choices. options: [{ label, fn }]. cancel lets Escape close it.
  function menu(question, options, cancel, shuffle) {
    $('choice-q').textContent = question;
    const box = $('choice-btns');
    box.innerHTML = '';
    const list = shuffle ? options.slice().sort(() => Math.random() - 0.5) : options;
    list.forEach((o, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = (list.length > 2 ? (i + 1) + '. ' : '') + o.label;
      b.addEventListener('click', () => { closePanel(); if (o.fn) o.fn(); });
      box.appendChild(b);
    });
    openPanel('panel-choice');
    if (!cancel) $('panel-choice').dataset.locked = '1';
  }

  // =====================================================================
  //  Objectives, info and achievements
  // =====================================================================
  const LEVEL_NAMES = { ground: 'Ground floor', upper: 'Second floor', yard: 'Backyard' };
  const LEVEL_TAG = { ground: 'Downstairs', upper: 'Upstairs', yard: 'Outside' };

  const TASKS = [
    // ---- downstairs
    { id: 'light', lv: 'ground', title: 'Find a light', hint: 'There is a coat closet in the entrance hall.' },
    { id: 'wallet', lv: 'ground', title: 'Lift the kidnapper\'s wallet', hint: 'His coat hangs near the front door.' },
    { id: 'steak', lv: 'ground', title: 'Steal the steak', hint: 'Dogs love meat. Try the kitchen.' },
    { id: 'bowl', lv: 'ground', title: 'Put the steak in the dog\'s bowl', hint: 'The mudroom, at the back of the house.' },
    { id: 'sheet', lv: 'ground', title: 'Find the sheet music', hint: 'Something musical in the living room.' },
    { id: 'piano', lv: 'ground', title: 'Play the tune', hint: 'Every note is loud. Pick your moment.' },
    { id: 'lock', lv: 'ground', title: 'Pick the study lock', hint: 'You need something thin and bendy. Check the kitchen drawers.' },
    { id: 'safe', lv: 'ground', title: 'Open the safe', hint: 'The study. The code is somewhere in the house.' },
    { id: 'power', lv: 'ground', title: 'Cut the back door alarm', hint: 'The fuse box is in the pantry.' },
    { id: 'backdoor', lv: 'ground', title: 'Unlock the back door', hint: 'The mudroom. You will need a key.' },
    // ---- upstairs
    { id: 'batteries', lv: 'upper', title: 'Find batteries', hint: 'People keep them by the bed.' },
    { id: 'scissors', lv: 'upper', title: 'Find a pair of scissors', hint: 'Somewhere dark and dusty in the master bedroom.' },
    { id: 'sheets', lv: 'upper', title: 'Gather two bedsheets', hint: 'A bed and a linen closet.', progress: () => `(${state.n.sheets}/2)` },
    { id: 'rope', lv: 'upper', title: 'Tie the sheets into a rope', hint: 'Do it somewhere with a bed. You will need scissors.' },
    { id: 'board', lv: 'upper', title: 'Read the evidence board', hint: 'The room in the north east corner of the house.' },
    { id: 'books', lv: 'upper', title: 'Find what the books are hiding', hint: 'The library. The board may tell you where to look.' },
    { id: 'pole', lv: 'upper', title: 'Grab the hooked pole', hint: 'The laundry room.' },
    { id: 'attic', lv: 'upper', title: 'Climb into the attic', hint: 'The hatch is on the landing. It is out of reach.' },
    { id: 'radio', lv: 'upper', title: 'Fix the radio', hint: 'It needs batteries and a replacement tube.' },
    { id: 'balcony', lv: 'upper', title: 'Drop the rope off the balcony', hint: 'Find the balcony. Have your rope ready.' },
    // ---- outside
    { id: 'gnome', lv: 'yard', title: 'Check the garden gnome', hint: 'Gnomes always know where the key is.' },
    { id: 'shed', lv: 'yard', title: 'Open the shed', hint: 'You will need its key.' },
    { id: 'cutters', lv: 'yard', title: 'Take the bolt cutters', hint: 'It is pitch black in there. Bring your light.' },
    { id: 'gen', lv: 'yard', title: 'Fuel up and start the generator', hint: 'A gas can, and a generator. It will be loud. Have somewhere to hide.' },
    { id: 'cables', lv: 'yard', title: 'Find the jumper cables', hint: 'The garage.' },
    { id: 'battery', lv: 'yard', title: 'Charge the truck battery', hint: 'Cables, power, and a truck.' },
    { id: 'well', lv: 'yard', title: 'Fish the truck key from the well', hint: 'Something long with a hook on the end.' },
    { id: 'trap', lv: 'yard', title: 'Disarm the bear trap', hint: 'Near the gate. Steady hands.' },
    { id: 'gate', lv: 'yard', title: 'Cut the gate chain', hint: 'Bolt cutters, and the gate on the east fence.' },
    { id: 'truck', lv: 'yard', title: 'Start the truck and drive away', hint: 'The truck by the driveway. Finish everything else first.' }
  ];

  const ACH = {
    goodboy: { name: 'Who\'s A Good Boy?', desc: 'Feed the dog.' },
    wimp: { name: 'Wimp', desc: 'Hide when nobody is after you.' },
    hide3: { name: 'Hide And Seek Champion', desc: 'Survive three skill checks while hiding.' },
    bark: { name: 'Bark Bark', desc: 'Get spotted by the dog.' },
    couch: { name: 'Couch Potato', desc: 'Sit on the couch four times.' },
    tv: { name: 'Channel Surfer', desc: 'Change the TV channel five times.' },
    fridge: { name: 'Midnight Snacker', desc: 'Open the fridge three times.' },
    flush: { name: 'Plumber\'s Best Friend', desc: 'Flush the toilet three times.' },
    duck: { name: 'Gerald', desc: 'Look at the duck painting.' },
    nick: { name: 'Nick Was Here (Again)', desc: 'He got in before you did.' },
    gnome: { name: 'Gnome Sweet Gnome', desc: 'Talk to the gnome twice.' },
    glass: { name: 'Bottle Rocket', desc: 'Throw a bottle.' },
    off: { name: 'Off Key', desc: 'Get the tune wrong three times.' },
    ghost: { name: 'Ghost', desc: 'Finish the ground floor without being spotted.' },
    snap: { name: 'Ouch', desc: 'Step in the bear trap.' }
  };

  function addInfo(text) { if (!state.info.includes(text)) state.info.push(text); }

  function achieve(id) {
    if (state.ach[id]) return;
    state.ach[id] = true;
    addInfo('Achievement: ' + ACH[id].name);
    toast('Achievement unlocked', ACH[id].name, 'ach');
    audio.chime();
  }

  const allTasks = () => TASKS;
  const doneCount = () => TASKS.filter(t => state.done[t.id]).length;

  function completeTask(id) {
    if (state.done[id]) return;
    state.done[id] = true;
    const t = allTasks().find(x => x.id === id);
    toast('Objective complete', t.title);
    audio.chime();
    renderHud();
    const n = doneCount();
    if (id !== 'truck' && n % CHECK_EVERY === 0) later(900, () => saveCheckpoint());
    if (n === 29) later(1200, () => toast('Last objective', 'Only the truck is left', 'ach'));
  }

  function nextTask() {
    const rem = TASKS.filter(t => !state.done[t.id]);
    if (!rem.length) return null;
    // the truck always waits until last
    const pool = rem.length > 1 ? rem.filter(t => t.id !== 'truck') : rem;
    return pool.find(t => t.lv === state.level) || pool[0];
  }

  function taskTitle(t) { return t.title + (t.progress ? ' ' + t.progress() : ''); }

  function renderHud() {
    const left = TASKS.filter(t => !state.done[t.id]).length;
    const t = nextTask();
    $('obj-left').textContent = left + (left === 1 ? ' OBJECTIVE LEFT' : ' OBJECTIVES LEFT');
    $('obj-now').textContent = t ? taskTitle(t) : 'You made it out';
    renderInv();
  }

  function renderObjList() {
    const box = $('obj-list');
    box.innerHTML = '';
    ['ground', 'upper', 'yard'].forEach(lv => {
      const mine = TASKS.filter(t => t.lv === lv);
      const done = mine.filter(t => state.done[t.id]).length;
      const h = document.createElement('h3');
      h.textContent = `${LEVEL_TAG[lv]}: ${LEVEL_NAMES[lv]} (${done}/10)`;
      box.appendChild(h);
      const ul = document.createElement('ul');
      const rem = mine.filter(t => !state.done[t.id]);
      if (!rem.length) {
        const li = document.createElement('li');
        li.className = 'none';
        li.textContent = 'All done here.';
        ul.appendChild(li);
      } else if (lv === state.level || rem.length <= 3) {
        rem.forEach(t => {
          const li = document.createElement('li');
          const b = document.createElement('b');
          b.textContent = taskTitle(t);
          const s = document.createElement('small');
          s.textContent = t.hint;
          li.appendChild(b);
          li.appendChild(s);
          ul.appendChild(li);
        });
      } else {
        const li = document.createElement('li');
        li.className = 'none';
        li.textContent = `${rem.length} left. Go there to see them.`;
        ul.appendChild(li);
      }
      box.appendChild(ul);
    });
  }

  function renderInfo() {
    const fill = (id, items, emptyText, cls) => {
      const ul = $(id);
      ul.innerHTML = '';
      if (!items.length) {
        const li = document.createElement('li');
        li.className = 'none';
        li.textContent = emptyText;
        ul.appendChild(li);
        return;
      }
      items.forEach(text => {
        const li = document.createElement('li');
        if (cls) li.className = cls;
        if (typeof text === 'string') {
          li.textContent = text;
        } else {
          const b = document.createElement('b');
          b.textContent = text.name;
          const s = document.createElement('small');
          s.textContent = text.desc;
          li.appendChild(b);
          li.appendChild(s);
        }
        ul.appendChild(li);
      });
    };
    $('done-count').textContent = `(${doneCount()}/30)`;
    fill('info-done', allTasks().filter(t => state.done[t.id]).map(t => t.title), 'Nothing yet.');
    const got = Object.keys(ACH).filter(id => state.ach[id]).map(id => ACH[id]);
    $('ach-count').textContent = `(${got.length}/${Object.keys(ACH).length})`;
    fill('info-ach', got, 'None yet. Some are hidden well.', 'ach');
    fill('info-list', state.info.filter(t => !t.startsWith('Achievement: ')), 'Nothing yet.');
  }

  // The little item strip on the bottom right
  const ITEM_ICONS = [
    ['flashlight', '🔦', 'Flashlight'], ['steak', '🥩', 'Steak'], ['pin', '📎', 'Hairpin'],
    ['studykey', '🗝️', 'Back door key'], ['scissors', '✂️', 'Scissors'], ['rope', '🪢', 'Rope'],
    ['pole', '🪝', 'Hooked pole'], ['tube', '📻', 'Radio tube'], ['shedkey', '🔑', 'Shed key'],
    ['cutters', '🔧', 'Bolt cutters'], ['gascan', '⛽', 'Gas can'], ['cables', '🔌', 'Jumper cables'],
    ['truckkey', '🚗', 'Truck key']
  ];

  function renderInv() {
    const box = $('inv');
    box.innerHTML = '';
    const add = (icon, label) => {
      const s = document.createElement('span');
      s.className = 'chip';
      s.title = label;
      s.textContent = icon + ' ' + label;
      box.appendChild(s);
    };
    ITEM_ICONS.forEach(([k, icon, label]) => { if (state.inv[k]) add(icon, label); });
    if (state.n.batteries) add('🔋', 'Batteries x' + state.n.batteries);
    if (state.n.bottles) add('🍾', 'Bottles x' + state.n.bottles);
    if (state.n.sheets) add('🛏️', 'Sheets x' + state.n.sheets);
    const fb = $('flash-box');
    if (state.inv.flashlight) {
      fb.textContent = '🔦 ' + (flashOn ? 'ON ' : 'OFF ') + Math.round(state.bat) + '%';
      fb.className = flashOn ? 'on' : '';
      fb.style.display = 'block';
    } else {
      fb.style.display = 'none';
    }
  }

  // =====================================================================
  //  Quick time events
  // =====================================================================
  let qteActive = false;
  let qteHandler = null;
  let qteRaf = 0;
  const qteEl = $('qte');

  const ARROWS = { up: '↑', down: '↓', left: '←', right: '→' };
  const DIR_KEYS = { up: ['ArrowUp', 'w'], down: ['ArrowDown', 's'], left: ['ArrowLeft', 'a'], right: ['ArrowRight', 'd'] };
  const ALL_DIR_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'w', 'a', 's', 'd'];

  function stepPress(s, cb) {
    const fill = $('qte-fill');
    fill.style.display = 'block';
    fill.style.transform = 'scaleX(1)';
    $('qte-zone').style.display = 'none';
    $('qte-marker').style.display = 'none';
    $('qte-prompt').textContent = s.text.replace('{k}', ARROWS[s.dir]);
    const start = performance.now();
    let over = false;

    function finish(ok) {
      if (over) return;
      over = true;
      cancelAnimationFrame(qteRaf);
      qteHandler = null;
      cb(ok);
    }

    qteHandler = (e) => {
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (DIR_KEYS[s.dir].includes(k)) finish(true);
      else if (ALL_DIR_KEYS.includes(k)) finish(false);
    };

    (function tick() {
      const p = (performance.now() - start) / s.time;
      fill.style.transform = `scaleX(${Math.max(0, 1 - p)})`;
      if (p >= 1) finish(false);
      else qteRaf = requestAnimationFrame(tick);
    })();
  }

  function stepTiming(s, cb) {
    const zoneW = s.zone;
    const zl = clamp(rnd(0.15, 0.85) - zoneW / 2, 0.02, 0.98 - zoneW);
    const zone = $('qte-zone');
    const marker = $('qte-marker');
    $('qte-fill').style.display = 'none';
    zone.style.display = 'block';
    zone.style.left = zl * 100 + '%';
    zone.style.width = zoneW * 100 + '%';
    marker.style.display = 'block';
    $('qte-prompt').textContent = s.text;

    let pos = 0;
    let dir = 1;
    let last = performance.now();
    let over = false;
    const start = last;

    function finish(ok) {
      if (over) return;
      over = true;
      cancelAnimationFrame(qteRaf);
      qteHandler = null;
      cb(ok);
    }

    qteHandler = (e) => {
      if (e.key === ' ' || e.key === 'e' || e.key === 'E' || e.key === 'Enter') finish(pos >= zl && pos <= zl + zoneW);
    };

    (function tick() {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      pos += dir * s.speed * dt;
      if (pos > 1) { pos = 1; dir = -1; }
      if (pos < 0) { pos = 0; dir = 1; }
      marker.style.left = pos * 100 + '%';
      if (now - start > 9000) finish(false);
      else qteRaf = requestAnimationFrame(tick);
    })();
  }

  function stepMash(s, cb) {
    const fill = $('qte-fill');
    fill.style.display = 'block';
    fill.style.transform = 'scaleX(0)';
    $('qte-zone').style.display = 'none';
    $('qte-marker').style.display = 'none';
    $('qte-prompt').textContent = s.text;
    let value = 0;
    let last = performance.now();
    let over = false;
    const start = last;

    function press() {
      if (over) return;
      value = Math.min(1, value + s.gain);
      audio.click();
      fill.style.transform = `scaleX(${value})`;
      if (value >= 1) finish(true);
    }

    const onPointer = () => press();
    qteEl.addEventListener('pointerdown', onPointer);

    function finish(ok) {
      if (over) return;
      over = true;
      cancelAnimationFrame(qteRaf);
      qteEl.removeEventListener('pointerdown', onPointer);
      qteHandler = null;
      cb(ok);
    }

    qteHandler = (e) => {
      if (e.key === ' ' || e.key === 'e' || e.key === 'E' || e.key === 'Enter') press();
    };
    qteHandler.allowRepeat = true;

    (function tick() {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      value = Math.max(0, value - s.decay * dt);
      fill.style.transform = `scaleX(${value})`;
      const left = Math.max(0, s.time - (now - start));
      $('qte-note').textContent = `Fill the bar before time runs out: ${(left / 1000).toFixed(1)}s`;
      if (now - start > s.time) finish(false);
      else qteRaf = requestAnimationFrame(tick);
    })();
  }

  // steps: { type: 'press' | 'timing' | 'mash', ... }
  // opts.maxFails: more misses than this ends it (opts.onLose). opts.onMiss runs on every miss.
  function runQTE(title, steps, opts, onWin) {
    opts = opts || {};
    qteActive = true;
    qteEl.classList.add('show');
    $('qte-title').textContent = title;
    let i = 0;
    let fails = 0;

    function next() {
      if (i >= steps.length) {
        qteActive = false;
        qteEl.classList.remove('show');
        onWin();
        return;
      }
      const s = steps[i];
      $('qte-note').textContent = steps.length > 1 ? `Step ${i + 1} of ${steps.length}` : '';
      const run = s.type === 'timing' ? stepTiming : s.type === 'mash' ? stepMash : stepPress;
      run(s, (ok) => {
        if (ok) {
          audio.chime();
          i++;
          later(300, next);
        } else {
          fails++;
          if (opts.onMiss) opts.onMiss(fails);
          if (opts.maxFails !== undefined && fails > opts.maxFails) {
            qteActive = false;
            qteEl.classList.remove('show');
            if (opts.onLose) opts.onLose();
            return;
          }
          $('qte-note').textContent = opts.maxFails !== undefined ? 'Too loud! One more and you are done.' : 'Missed. Try again.';
          later(900, next);
        }
      });
    }

    next();
  }

  function doSnap(done) {
    audio.snap();
    app.classList.remove('shaking');
    void app.offsetWidth;
    app.classList.add('shaking');
    const s = $('shock');
    s.classList.remove('zap');
    void s.offsetWidth;
    s.classList.add('zap');
    later(900, () => { if (done) done(); });
  }

  // =====================================================================
  //  The levels: ground floor, second floor, backyard
  // =====================================================================
  const T = 24; // wall thickness
  const levels = {};
  let L = null; // the level you are in

  function cutRange(a, b, gaps) {
    const res = [];
    let cur = a;
    gaps.slice().sort((p, q) => p[0] - q[0]).forEach(g => {
      if (g[0] > cur) res.push([cur, g[0]]);
      cur = g[1];
    });
    if (cur < b) res.push([cur, b]);
    return res;
  }
  function wallH(list, y, x1, x2, gaps) { cutRange(x1, x2, gaps || []).forEach(s => list.push({ x: s[0], y: y - T / 2, w: s[1] - s[0], h: T })); }
  function wallV(list, x, y1, y2, gaps) { cutRange(y1, y2, gaps || []).forEach(s => list.push({ x: x - T / 2, y: s[0], w: T, h: s[1] - s[0] })); }

  const isSolid = (o) => (typeof o.solid === 'function' ? o.solid() : !!o.solid);

  function thing(type, x, y, w, h, extra) {
    return Object.assign({ type, x, y, w, h, solid: false, reach: 56 }, extra || {});
  }

  // The shared footprint of the two floors of the house (the same rooms, the same size)
  function houseWalls(open) {
    const w = [];
    wallH(w, 100, 100, 2700);
    wallH(w, 1700, 100, 2700);
    wallV(w, 100, 100, 1700, open.west || []);
    wallV(w, 2700, 100, 1700, open.east || []);
    wallV(w, 900, 100, 800, [[380, 520]]);
    wallH(w, 800, 100, 900, [[380, 520]]);
    wallH(w, 800, 900, 1800, [[1250, 1450]]);
    wallV(w, 1800, 100, 800, [[380, 560]]);
    wallV(w, 1800, 800, 1700, [[1150, 1300]]);
    wallH(w, 800, 1800, 2700, [[1950, 2090]]);
    return w;
  }

  function buildGround() {
    const walls = houseWalls({ west: [[380, 520]], east: [[1200, 1340]] });
    wallV(walls, 900, 800, 1700, []);                  // study | dining
    wallV(walls, 2250, 800, 1700, [[1150, 1290]]);     // pantry | mudroom
    const rooms = [
      { name: 'Entrance hall', x: 100, y: 100, w: 800, h: 700, floor: 'wood' },
      { name: 'Study', x: 100, y: 800, w: 800, h: 900, floor: 'carpet' },
      { name: 'Living room', x: 900, y: 100, w: 900, h: 700, floor: 'wood' },
      { name: 'Dining room', x: 900, y: 800, w: 900, h: 900, floor: 'wood' },
      { name: 'Kitchen', x: 1800, y: 100, w: 900, h: 700, floor: 'tile' },
      { name: 'Pantry', x: 1800, y: 800, w: 450, h: 900, floor: 'tile' },
      { name: 'Mudroom', x: 2250, y: 800, w: 450, h: 900, floor: 'stone' }
    ];
    const props = [
      thing('rug', 300, 300, 400, 260), thing('rug', 1050, 200, 500, 360),
      thing('rug', 1020, 940, 700, 500), thing('rug', 200, 1100, 500, 300),
      thing('counter', 1960, 112, 100, 60, { solid: true }),
      thing('counter', 2220, 112, 420, 60, { solid: true }),
      thing('stove', 1830, 260, 70, 90, { solid: true }),
      thing('plant', 760, 700, 60, 60, { solid: true }),
      thing('chair', 1020, 1180, 50, 50), thing('chair', 1020, 1260, 50, 50), thing('chair', 1640, 1180, 50, 50), thing('chair', 1640, 1260, 50, 50),
      thing('shelf', 1900, 1500, 300, 60, { solid: true }),
      thing('washer', 2540, 830, 100, 100, { solid: true }),
      thing('bench', 2530, 1560, 140, 70, { solid: true }),
      thing('bookcase', 700, 812, 170, 60, { solid: true }),
      thing('armchair', 1400, 560, 90, 90, { solid: true }),
      thing('chair', 380, 1060, 60, 60)
    ];
    const objs = [
      // ---- entrance hall
      thing('closet', 720, 112, 150, 70, { id: 'closet', solid: true, label: () => (state.inv.flashlight ? 'Look in the coat closet' : 'Search the coat closet'), act: () => useCloset() }),
      thing('coat', 260, 112, 90, 70, { id: 'coat', label: () => (state.done.wallet ? 'Look at the coat' : 'Search the dark coat'), act: () => useCoat() }),
      thing('stairs', 120, 560, 220, 200, { id: 'stairs', reach: 50, label: () => 'Go upstairs', act: () => goLevel('upper', 430, 650, 'right') }),
      thing('basementdoor', 500, 88, 140, 24, { id: 'bdoor', reach: 70, label: () => 'Look at the basement door', act: () => say([{ who: 'YOU', text: 'Not going back down there. Not ever.' }]) }),
      thing('frontdoor', 88, 380, 24, 140, { id: 'front', solid: true, door: true, reach: 70, label: () => 'Try the front door', act: () => useFrontDoor() }),
      thing('studydoor', 380, 788, 140, 24, { id: 'studydoor', solid: () => !state.flags.studyOpen, door: true, reach: 70, enabled: () => true, label: () => (state.flags.studyOpen ? 'Go through' : 'Try the study door'), act: () => useStudyDoor() }),
      thing('table', 620, 470, 110, 110, { id: 'hall-table', solid: true, hide: true, label: () => 'Hide under the table' }),
      thing('bottle', 680, 330, 26, 40, { id: 'b-hall', label: () => 'Pick up the bottle', enabled: () => !state.flags.b_hall, act: () => pickBottle('b_hall') }),
      // ---- study
      thing('desk', 200, 1000, 280, 120, { id: 'desk', solid: true, label: () => 'Search the desk', act: () => useDesk() }),
      thing('safe', 124, 1540, 90, 90, { id: 'safe', solid: true, reach: 60, label: () => (state.done.safe ? 'Look in the safe' : 'Open the safe'), act: () => useSafe() }),
      thing('bottle', 700, 1500, 26, 40, { id: 'b-study', label: () => 'Pick up the bottle', enabled: () => !state.flags.b_study, act: () => pickBottle('b_study') }),
      // ---- living room
      thing('tv', 1100, 112, 240, 60, { id: 'tv', solid: true, label: () => 'Use the TV', act: () => useTV() }),
      thing('couch', 1100, 300, 260, 100, { id: 'couch', solid: true, label: () => 'Sit on the couch', act: () => useCouch() }),
      thing('table', 1120, 470, 180, 90, { id: 'coffee-table', solid: true, hide: true, label: () => 'Hide under the coffee table' }),
      thing('piano', 1620, 130, 130, 260, { id: 'piano', solid: true, reach: 70, label: () => (state.done.piano ? 'Look at the piano' : 'Play the piano'), act: () => usePiano() }),
      thing('stand', 1520, 440, 50, 60, { id: 'stand', solid: true, label: () => (state.done.sheet ? 'Look at the music stand' : 'Read the sheet music'), act: () => useStand() }),
      thing('fireplace', 920, 112, 150, 60, { id: 'fireplace', solid: true, label: () => 'Look at the fireplace', act: () => say(['Ashes, and half a burnt photograph. You can only make out a pair of shoes.']) }),
      thing('painting', 1450, 92, 90, 20, { id: 'painting', reach: 90, label: () => 'Look at the painting', act: () => usePainting() }),
      thing('bottle', 1400, 700, 26, 40, { id: 'b-living', label: () => 'Pick up the bottle', enabled: () => !state.flags.b_living, act: () => pickBottle('b_living') }),
      // ---- dining room
      thing('table', 1050, 1110, 560, 200, { id: 'dining-table', solid: true, hide: true, label: () => 'Hide under the dining table' }),
      thing('cabinet', 1000, 1620, 220, 64, { id: 'cabinet', solid: true, label: () => 'Look in the cabinet', act: () => say(['Fine china. Nobody has eaten off these in years.', { who: 'YOU', text: 'Eight plates. Eight. Please be for guests.' }]) }),
      // ---- kitchen
      thing('fridge', 1830, 112, 110, 90, { id: 'fridge', solid: true, label: () => 'Open the fridge', act: () => useFridge() }),
      thing('drawer', 2060, 112, 160, 70, { id: 'drawer', solid: true, label: () => 'Search the drawers', act: () => useDrawer() }),
      thing('table', 2150, 400, 300, 130, { id: 'island', solid: true, hide: true, label: () => 'Hide under the island' }),
      thing('phone', 2646, 330, 40, 60, { id: 'phone', label: () => 'Pick up the phone', act: () => usePhone() }),
      // ---- pantry
      thing('fusebox', 2000, 812, 80, 60, { id: 'fusebox', solid: true, label: () => 'Open the fuse box', act: () => useFuseBox() }),
      thing('crate', 2060, 1340, 130, 100, { id: 'crate', solid: true, hide: true, label: () => 'Hide behind the crates' }),
      // ---- mudroom
      thing('bowl', 2330, 1560, 70, 40, { id: 'bowl', label: () => 'Look at the dog bowl', act: () => useBowl() }),
      thing('dogbed', 2440, 1380, 150, 100, { id: 'dogbed', label: () => 'Look at the dog bed', act: () => say(['A huge, chewed-up dog bed. It is warm.']) }),
      thing('backdoor', 2688, 1200, 24, 140, { id: 'backdoor', solid: () => !state.flags.backOpen, door: true, reach: 70, label: () => (state.flags.backOpen ? 'Go outside' : 'Try the back door'), act: () => useBackdoor() })
    ];
    const lights = [
      { x: 500, y: 400, r: 330, a: 0.8 }, { x: 1350, y: 330, r: 360, a: 0.85 }, { x: 2200, y: 330, r: 300, a: 0.6 },
      { x: 340, y: 1080, r: 280, a: 0.7 }, { x: 1330, y: 1200, r: 280, a: 0.55 }, { x: 2000, y: 1200, r: 240, a: 0.4 }
    ];
    const patrol = [[560, 420], [1300, 440], [1700, 620], [2150, 320], [2150, 600], [2000, 1000], [2000, 1500], [2450, 1100], [2450, 1500], [1350, 1000], [1000, 1500], [1650, 1450], [1300, 700]];
    return { id: 'ground', name: LEVEL_NAMES.ground, W: 2800, H: 1800, dark: 0.82, rooms, walls, props, objs, lights, patrol, entryStairs: [430, 650], entryDoor: [2560, 1270], manStart: [2150, 440], dogStart: [2480, 1420] };
  }

  function buildUpper() {
    const walls = houseWalls({});
    wallV(walls, 900, 800, 1700, [[1100, 1240]]);      // bathroom | library
    wallV(walls, 2250, 800, 1700, [[1150, 1290]]);     // laundry | balcony
    const rooms = [
      { name: 'Landing', x: 100, y: 100, w: 800, h: 700, floor: 'wood' },
      { name: 'Bathroom', x: 100, y: 800, w: 800, h: 900, floor: 'tile' },
      { name: 'Master bedroom', x: 900, y: 100, w: 900, h: 700, floor: 'carpet' },
      { name: 'Library', x: 900, y: 800, w: 900, h: 900, floor: 'wood' },
      { name: 'Evidence room', x: 1800, y: 100, w: 900, h: 700, floor: 'concrete' },
      { name: 'Laundry', x: 1800, y: 800, w: 450, h: 900, floor: 'tile' },
      { name: 'Balcony', x: 2250, y: 800, w: 450, h: 900, floor: 'deck' }
    ];
    const props = [
      thing('rug', 1000, 400, 560, 300), thing('rug', 1080, 1000, 480, 420), thing('rug', 220, 260, 420, 220),
      thing('toilet', 140, 1000, 70, 90, { solid: true }),
      thing('sink', 140, 1200, 70, 120, { solid: true }),
      thing('dresser', 1300, 620, 220, 70, { solid: true }),
      thing('armchair', 1560, 1000, 100, 100, { solid: true }),
      thing('bookcase', 920, 900, 60, 300, { solid: true }),
      thing('washer', 1860, 840, 100, 100, { solid: true }),
      thing('washer', 1980, 840, 100, 100, { solid: true }),
      thing('chair', 2380, 1500, 70, 70, { solid: true }),
      thing('plant', 2580, 1580, 60, 60, { solid: true })
    ];
    const objs = [
      // ---- landing
      thing('stairs', 120, 560, 220, 200, { id: 'stairs-d', reach: 50, label: () => 'Go downstairs', act: () => goLevel('ground', 430, 650, 'right') }),
      thing('hatch', 410, 250, 110, 110, { id: 'hatch', label: () => (state.done.attic ? 'Look at the attic hatch' : 'Look at the attic hatch'), act: () => useHatch() }),
      thing('linen', 720, 112, 150, 70, { id: 'linen', solid: true, label: () => 'Search the linen closet', act: () => useLinen() }),
      thing('table', 560, 480, 110, 110, { id: 'hall-table-u', solid: true, hide: true, label: () => 'Hide under the table' }),
      thing('bottle', 780, 700, 26, 40, { id: 'b-landing', label: () => 'Pick up the bottle', enabled: () => !state.flags.b_landing, act: () => pickBottle('b_landing') }),
      // ---- bathroom
      thing('mirror', 400, 812, 100, 24, { id: 'bmirror', reach: 80, label: () => 'Look in the mirror', act: () => say([{ who: 'YOU', text: 'Okay. I have looked better. I have looked worse. Mostly yesterday.' }]) }),
      thing('tub', 600, 1500, 240, 120, { solid: true, hide: true, id: 'tub', label: () => 'Hide behind the shower curtain' }),
      thing('flush', 230, 1010, 40, 70, { id: 'flush', label: () => 'Flush the toilet', act: () => useFlush() }),
      // ---- master bedroom
      thing('bed', 1000, 140, 200, 260, { id: 'bed', solid: true, label: () => 'Use the bed', act: () => useBed() }),
      thing('nightstand', 1230, 170, 80, 80, { id: 'nightstand', solid: true, label: () => (state.done.batteries ? 'Look in the nightstand' : 'Search the nightstand'), act: () => useNightstand() }),
      thing('wardrobe', 1580, 112, 170, 80, { id: 'wardrobe', solid: true, hide: true, label: () => 'Hide in the wardrobe' }),
      thing('bottle', 1700, 700, 26, 40, { id: 'b-master', label: () => 'Pick up the bottle', enabled: () => !state.flags.b_master, act: () => pickBottle('b_master') }),
      // ---- library
      thing('puzzleshelf', 1000, 1612, 500, 70, { id: 'books', solid: true, label: () => (state.done.books ? 'Look at the bookshelf' : 'Search the bookshelf'), act: () => useBooks() }),
      thing('table', 1260, 1100, 240, 140, { id: 'read-table', solid: true, hide: true, label: () => 'Hide under the reading table' }),
      // ---- evidence room
      thing('board', 2000, 112, 400, 60, { id: 'board', solid: true, reach: 70, label: () => 'Read the evidence board', act: () => useBoard() }),
      thing('table', 2150, 420, 260, 120, { id: 'ev-table', solid: true, hide: true, label: () => 'Hide under the table' }),
      // ---- laundry
      thing('pole', 2160, 880, 30, 190, { id: 'pole', enabled: () => !state.inv.pole, label: () => 'Take the hooked pole', act: () => usePole() }),
      thing('hamper', 1850, 1500, 90, 90, { id: 'hamper', solid: true, label: () => 'Dig through the hamper', act: () => say(['Laundry. Mostly flannel. One tiny sock that you really do not want to think about.']) }),
      // ---- balcony
      thing('rail', 2620, 1000, 80, 260, { id: 'rail', reach: 80, label: () => (state.flags.ropeDropped ? 'Climb down the rope' : 'Look over the railing'), act: () => useRail() })
    ];
    const lights = [
      { x: 500, y: 420, r: 300, a: 0.6 }, { x: 1250, y: 330, r: 300, a: 0.5 }, { x: 2200, y: 330, r: 320, a: 0.75 },
      { x: 1350, y: 1200, r: 260, a: 0.45 }
    ];
    const patrol = [[450, 420], [450, 1250], [1100, 450], [1500, 600], [1350, 1000], [1600, 1450], [2150, 350], [2500, 600], [2000, 1000], [2000, 1500], [2450, 1100], [2450, 1500]];
    return { id: 'upper', name: LEVEL_NAMES.upper, W: 2800, H: 1800, dark: 0.86, rooms, walls, props, objs, lights, patrol, entryStairs: [430, 650], entryDoor: [430, 650], manStart: [2150, 350], dogStart: [1350, 1000] };
  }

  function buildYard() {
    const walls = [];
    wallH(walls, 160, 320, 3100);
    wallH(walls, 2040, 320, 3100);
    wallV(walls, 3100, 160, 2040, [[1000, 1200]]);
    wallV(walls, 320, 160, 2040, [[1030, 1170]]);
    // the shed
    wallH(walls, 300, 700, 980);
    wallV(walls, 700, 300, 540);
    wallV(walls, 980, 300, 540);
    wallH(walls, 540, 700, 980, [[800, 880]]);
    // the garage
    wallH(walls, 300, 1500, 2000);
    wallV(walls, 1500, 300, 640);
    wallV(walls, 2000, 300, 640);
    wallH(walls, 640, 1500, 2000, [[1680, 1820]]);
    const rooms = [
      { name: 'Backyard', x: 320, y: 160, w: 2780, h: 1880, floor: 'grass' },
      { name: 'Back porch', x: 320, y: 900, w: 360, h: 400, floor: 'deck' },
      { name: 'Shed', x: 700, y: 300, w: 280, h: 240, floor: 'plank' },
      { name: 'Garage', x: 1500, y: 300, w: 500, h: 340, floor: 'concrete' },
      { name: 'Driveway', x: 2300, y: 1300, w: 800, h: 700, floor: 'dirt' },
      { name: 'Gate', x: 2800, y: 900, w: 300, h: 400, floor: 'dirt' }
    ];
    const tree = (x, y, s) => thing('tree', x, y, s, s, { solid: true });
    const props = [
      tree(520, 300, 120), tree(1150, 280, 110), tree(2200, 260, 130), tree(2900, 330, 120), tree(2850, 1700, 130),
      tree(450, 1650, 140), tree(1500, 1500, 120), tree(1950, 1850, 110), tree(1300, 1150, 100), tree(2400, 800, 110),
      thing('bale', 1100, 1500, 90, 70, { solid: true }), thing('bale', 1200, 1540, 90, 70, { solid: true }),
      thing('bale', 2950, 880, 80, 70, { solid: true }), thing('bale', 2950, 1240, 80, 70, { solid: true }),
      thing('wood', 740, 650, 200, 70, { solid: true }),
      thing('chair', 520, 760, 60, 60), thing('car', 1530, 350, 220, 120, { solid: true }),
      thing('barrel', 1020, 460, 50, 50, { solid: true })
    ];
    const bush = (x, y, id) => thing('bush', x, y, 130, 100, { id, solid: true, hide: true, label: () => 'Hide in the bushes' });
    const objs = [
      thing('door', 296, 1030, 24, 140, { id: 'goin', reach: 80, label: () => 'Go inside', act: () => goLevel('ground', 2560, 1270, 'left') }),
      thing('gnome', 1250, 1700, 44, 56, { id: 'gnome', solid: true, label: () => 'Look at the garden gnome', act: () => useGnome() }),
      thing('shed-door', 800, 528, 80, 24, { id: 'shed-door', solid: () => !state.flags.shedOpen, door: true, reach: 70, label: () => (state.flags.shedOpen ? 'Go in the shed' : 'Try the shed door'), act: () => useShedDoor() }),
      thing('bench', 720, 320, 240, 70, { id: 'workbench', solid: true, label: () => (state.done.cutters ? 'Look at the workbench' : 'Search the workbench'), act: () => useWorkbench() }),
      thing('gascan', 900, 450, 40, 50, { id: 'gascan', enabled: () => !state.inv.gascan && !state.flags.fueled, label: () => 'Take the gas can', act: () => useGasCan() }),
      thing('graffiti', 712, 304, 120, 24, { id: 'graffiti', reach: 80, label: () => 'Read the wall', act: () => useGraffiti() }),
      thing('gshelf', 1520, 320, 200, 60, { id: 'gshelf', solid: true, label: () => (state.done.cables ? 'Look at the shelf' : 'Search the shelf'), act: () => useGarageShelf() }),
      thing('crate', 1890, 420, 90, 80, { id: 'gcrate', solid: true, hide: true, label: () => 'Hide behind the crate' }),
      thing('generator', 1200, 1000, 110, 80, { id: 'generator', solid: true, label: () => (state.flags.genOn ? 'Look at the generator' : 'Use the generator'), act: () => useGenerator() }),
      thing('well', 1700, 1150, 110, 110, { id: 'well', solid: true, reach: 70, label: () => 'Look down the well', act: () => useWell() }),
      thing('truck', 2480, 1500, 300, 140, { id: 'truck', solid: true, reach: 70, label: () => (state.done.battery ? 'Get in the truck' : 'Use the truck'), act: () => useTruck() }),
      thing('trap', 2900, 1040, 80, 80, { id: 'trap', label: () => (state.flags.trapOff ? 'Look at the disarmed trap' : 'Disarm the bear trap'), act: () => useTrap(), reach: 70 }),
      thing('gate', 3088, 1000, 24, 200, { id: 'gate', solid: () => !state.flags.gateOpen, door: true, reach: 70, label: () => (state.flags.gateOpen ? 'The gate is open' : 'Look at the gate'), act: () => useGate() }),
      thing('doghouse', 540, 1820, 130, 110, { id: 'doghouse', solid: true, label: () => 'Look in the doghouse', act: () => say(['A roomy doghouse. A chewed bone and a dent in the straw. Whoever sleeps here has been inside all night.']) }),
      thing('scarecrow', 2000, 1700, 60, 90, { id: 'scarecrow', solid: true, label: () => 'Look at the scarecrow', act: () => say(['A scarecrow in a flannel shirt. It has been placed to face the house.', { who: 'YOU', text: 'That is... not scaring any crows. That is watching.' }]) }),
      bush(780, 1280, 'bush1'), bush(1420, 640, 'bush2'), bush(2250, 950, 'bush3'), bush(1000, 1860, 'bush4'), bush(2650, 1150, 'bush5'),
      thing('bottle', 650, 1130, 26, 40, { id: 'b-yard1', label: () => 'Pick up the bottle', enabled: () => !state.flags.b_yard1, act: () => pickBottle('b_yard1') }),
      thing('bottle', 2150, 1750, 26, 40, { id: 'b-yard2', label: () => 'Pick up the bottle', enabled: () => !state.flags.b_yard2, act: () => pickBottle('b_yard2') })
    ];
    const lights = [
      { x: 380, y: 1100, r: 340, a: 0.85 }, { x: 1750, y: 480, r: 260, a: 0.5, if: () => state.flags.genOn },
      { x: 1200, y: 1000, r: 200, a: 0.7, if: () => state.flags.genOn }, { x: 2400, y: 1450, r: 340, a: 0.75, if: () => state.flags.genOn },
      { x: 2950, y: 1100, r: 300, a: 0.6, if: () => state.flags.genOn }
    ];
    const patrol = [[450, 1100], [600, 800], [1100, 700], [1300, 1300], [1700, 900], [2000, 1100], [2300, 1000], [2600, 1700], [1600, 1800], [900, 1700], [600, 1500], [2700, 600], [1800, 700]];
    return { id: 'yard', name: LEVEL_NAMES.yard, W: 3200, H: 2200, dark: 0.9, rooms, walls, props, objs, lights, patrol, entryStairs: [430, 1100], entryDoor: [430, 1100], manStart: [2000, 1100], dogStart: [600, 1750] };
  }

  // =====================================================================
  //  Collision, line of sight and finding a way
  // =====================================================================
  function rectHit(r, px, py, rad) {
    const cx = clamp(px, r.x, r.x + r.w);
    const cy = clamp(py, r.y, r.y + r.h);
    const dx = px - cx;
    const dy = py - cy;
    return dx * dx + dy * dy < rad * rad;
  }

  function blocked(px, py) {
    for (const w of L.walls) if (rectHit(w, px, py, R)) return true;
    for (const p of L.props) if (p.solid && rectHit(p, px, py, R)) return true;
    for (const o of L.objs) {
      if (o.enabled && !o.enabled() && !o.door) continue;
      if (isSolid(o) && rectHit(o, px, py, R)) return true;
    }
    return false;
  }

  function opaqueRects() {
    const list = L.walls.slice();
    L.objs.forEach(o => { if (o.door && isSolid(o)) list.push(o); });
    return list;
  }

  function losClear(ax, ay, bx, by) {
    const rects = L.opaque || (L.opaque = opaqueRects());
    const d = dist(ax, ay, bx, by);
    const n = Math.max(1, Math.ceil(d / 14));
    for (let i = 1; i < n; i++) {
      const x = ax + (bx - ax) * i / n;
      const y = ay + (by - ay) * i / n;
      for (const r of rects) if (x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h) return false;
    }
    return true;
  }

  const CELL = 40;

  function invalidateGrid() { if (L) { L.grid = null; L.opaque = null; } }

  function gridOf(lv) {
    if (lv.grid) return lv.grid;
    const cols = Math.ceil(lv.W / CELL);
    const rows = Math.ceil(lv.H / CELL);
    const g = new Uint8Array(cols * rows);
    const block = (r, pad) => {
      const x0 = Math.max(0, Math.floor((r.x - pad) / CELL));
      const x1 = Math.min(cols - 1, Math.floor((r.x + r.w + pad) / CELL));
      const y0 = Math.max(0, Math.floor((r.y - pad) / CELL));
      const y1 = Math.min(rows - 1, Math.floor((r.y + r.h + pad) / CELL));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) g[y * cols + x] = 1;
    };
    lv.walls.forEach(w => block(w, 8));
    lv.props.forEach(p => { if (p.solid) block(p, 6); });
    lv.objs.forEach(o => { if ((!o.enabled || o.enabled() || o.door) && isSolid(o)) block(o, 6); });
    // outside the map is blocked
    lv.grid = { cols, rows, g };
    return lv.grid;
  }

  function nearestFree(gr, cx, cy) {
    cx = clamp(cx, 0, gr.cols - 1);
    cy = clamp(cy, 0, gr.rows - 1);
    if (!gr.g[cy * gr.cols + cx]) return [cx, cy];
    for (let r = 1; r < 12; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= gr.cols || y >= gr.rows) continue;
          if (!gr.g[y * gr.cols + x]) return [x, y];
        }
      }
    }
    return null;
  }

  // A* over the grid. Returns a list of points, or null.
  function findPath(sx, sy, tx, ty) {
    const gr = gridOf(L);
    const a = nearestFree(gr, Math.floor(sx / CELL), Math.floor(sy / CELL));
    const b = nearestFree(gr, Math.floor(tx / CELL), Math.floor(ty / CELL));
    if (!a || !b) return null;
    const { cols, rows, g } = gr;
    const N = cols * rows;
    const gs = new Float32Array(N).fill(1e9);
    const came = new Int32Array(N).fill(-1);
    const closed = new Uint8Array(N);
    const open = []; // binary heap of [f, idx]
    const push = (f, idx) => {
      open.push([f, idx]);
      let i = open.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (open[p][0] <= open[i][0]) break;
        [open[p], open[i]] = [open[i], open[p]];
        i = p;
      }
    };
    const pop = () => {
      const top = open[0];
      const last = open.pop();
      if (open.length) {
        open[0] = last;
        let i = 0;
        for (;;) {
          let l = i * 2 + 1;
          const r = l + 1;
          if (l >= open.length) break;
          if (r < open.length && open[r][0] < open[l][0]) l = r;
          if (open[i][0] <= open[l][0]) break;
          [open[i], open[l]] = [open[l], open[i]];
          i = l;
        }
      }
      return top;
    };
    const start = a[1] * cols + a[0];
    const goal = b[1] * cols + b[0];
    const h = (idx) => { const x = idx % cols; const y = (idx / cols) | 0; return Math.hypot(x - b[0], y - b[1]); };
    gs[start] = 0;
    push(h(start), start);
    let found = false;
    while (open.length) {
      const [, cur] = pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      if (cur === goal) { found = true; break; }
      const cx = cur % cols;
      const cy = (cur / cols) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const ni = ny * cols + nx;
          if (g[ni] || closed[ni]) continue;
          if (dx && dy && (g[cy * cols + nx] || g[ny * cols + cx])) continue; // no cutting corners
          const ng = gs[cur] + (dx && dy ? 1.414 : 1);
          if (ng < gs[ni]) { gs[ni] = ng; came[ni] = cur; push(ng + h(ni), ni); }
        }
      }
    }
    if (!found) return null;
    const pts = [];
    let c = goal;
    while (c !== -1) { pts.push({ x: (c % cols) * CELL + CELL / 2, y: ((c / cols) | 0) * CELL + CELL / 2 }); c = came[c]; }
    pts.reverse();
    pts.shift();
    return pts;
  }

  function roomAt(x, y) {
    let best = null;
    for (const r of L.rooms) {
      if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) {
        if (!best || r.w * r.h < best.w * best.h) best = r;
      }
    }
    return best;
  }

  // =====================================================================
  //  What you can do in the house
  // =====================================================================
  const YOU = (text) => ({ who: 'YOU', text });
  const hasSeen = () => (state.flags.seenBy || 0);

  function pickBottle(flag) {
    state.flags[flag] = true;
    state.n.bottles++;
    audio.click();
    toast('Picked up', 'A glass bottle');
    if (!state.flags.bottleTip) {
      state.flags.bottleTip = true;
      say(['A glass bottle.', YOU('If I throw this, it will be loud. Loud enough to pull him away from me.'), 'Press Q to throw a bottle in the direction you are facing.']);
    }
    renderInv();
  }

  // ---- changing floors ------------------------------------------------
  function goLevel(id, x, y, dir) {
    if (cinema) return;
    cinema = true;
    audio.door();
    const el = $('arrive');
    el.classList.add('on');
    later(450, () => {
      const old = state.level;
      state.level = id;
      L = levels[id];
      state.px = x;
      state.py = y;
      state.dir = dir || 'down';
      flashPulse = 0;
      enemiesFollow(old, id);
      invalidateGrid();
      const first = !state.visited[id];
      state.visited[id] = true;
      renderHud();
      el.classList.remove('on');
      cinema = false;
      if (first) {
        later(600, () => saveCheckpoint());
        if (id === 'upper') later(900, () => say([YOU('Upstairs. Quiet. Too quiet. Every house I have ever been in has at least one noisy pipe.')]));
        if (id === 'yard') later(900, () => say([YOU('Cold. Dark. Crickets. Somewhere out there is a fence, and past the fence is the way out.')]));
      }
    });
  }

  // ---- the entrance hall ---------------------------------------------
  function useCloset() {
    if (state.inv.flashlight) { say(['Empty hangers. A pair of galoshes. Someone has labelled the shelf "HATS". There are no hats.']); return; }
    state.inv.flashlight = true;
    state.bat = 100;
    renderInv();
    say(['You dig through coats that smell like woodsmoke and wet dog. Behind them, on a hook: a heavy black flashlight.',
      YOU('Please work. Please work. Please...'),
      'It does. Press F to turn it on or off. It helps you see in the dark, but the light also makes you easier to spot, and the battery will not last forever.'], () => completeTask('light'));
  }

  function useCoat() {
    if (state.done.wallet) { say(['The kidnapper\'s coat. You do not want to touch it again.']); return; }
    say(['A dark canvas coat, still damp. A heavy shape sags in the right pocket.', YOU('Slowly. Slowly. Do not rustle.')], () => {
      runQTE('Lift the wallet', [
        { type: 'timing', text: 'Ease it out... SPACE', zone: 0.3, speed: 0.8 },
        { type: 'timing', text: 'Almost... SPACE', zone: 0.26, speed: 0.9 }
      ], { onMiss: () => makeNoise(state.px, state.py, 150) }, () => {
        addInfo('The wallet: a driver\'s licence for VICTOR HARLAN, and a photo-booth strip of five kids. Four of the faces have been scratched out.');
        say(['You slip the wallet out. A licence: VICTOR HARLAN. Behind it, a photo strip of five kids. Four of the faces have been scratched out.',
          YOU('Victor Harlan. Okay, Victor. I know your name now.')], () => completeTask('wallet'));
      });
    });
  }

  function useFrontDoor() {
    say(['Three deadbolts and a chain. All of them lock from the inside, with keys, and you do not have any.', YOU('He locked himself in, too. That is a special level of paranoid.')]);
  }

  function useStudyDoor() {
    if (state.flags.studyOpen) return;
    if (!state.inv.pin) {
      say(['A heavy oak door, locked.', YOU('I need something thin and bendy. A hairpin. A paperclip. A very small, very patient friend.')]);
      return;
    }
    say(['You straighten the hairpin and slide it into the lock. Your hands are shaking.'], () => {
      runQTE('Pick the lock', [
        { type: 'timing', text: 'Feel for the pin. SPACE', zone: 0.2, speed: 0.95 },
        { type: 'timing', text: 'Another one. SPACE', zone: 0.17, speed: 1.05 },
        { type: 'timing', text: 'Last one. SPACE', zone: 0.15, speed: 1.15 }
      ], {
        maxFails: 3,
        onMiss: () => { makeNoise(state.px, state.py, 200); audio.click(); },
        onLose: () => say(['The pin bends. You straighten it out again and breathe.', YOU('Again. Calmly.')])
      }, () => {
        state.flags.studyOpen = true;
        invalidateGrid();
        audio.door();
        say(['CLICK. The door swings open on a dark little study.'], () => completeTask('lock'));
      });
    });
  }

  // ---- the study --------------------------------------------------------
  function useDesk() {
    addInfo('The desk ledger: names, dates and tally marks going back twenty years. A scribble in the margin: "Mother\'s piano. Keep the important things where she kept the music."');
    say(['A ledger of names, dates and tally marks. Twenty years of them.',
      'In the margin, in shaky pencil: "Mother\'s piano. Keep the important things where she kept the music."',
      YOU('That is the creepiest sentence I have ever read, and I just read about the tally marks.')]);
  }

  function useSafe() {
    if (state.done.safe) { say(['The safe is open and empty. The key is in your pocket.']); return; }
    $('code-feedback').textContent = '';
    $('code-input').value = '';
    openPanel('panel-code');
  }

  function tryCode() {
    const v = $('code-input').value.trim();
    if (v === SAFE_CODE) {
      closePanel();
      state.inv.studykey = true;
      renderInv();
      audio.door();
      say(['The safe opens with a heavy thunk. Inside: cash, a stack of letters, and a brass key tagged "BACK".',
        YOU('The back door. Please let that be the back door.')], () => completeTask('safe'));
    } else {
      state.c.wrong++;
      audio.wrong();
      $('code-feedback').textContent = v.length < 3 ? 'The safe wants three digits.' : 'Click. Wrong.';
    }
  }

  // ---- the living room --------------------------------------------------
  const CHANNELS = [
    'A cooking show. Someone is chopping an onion with great emotion.',
    'A very loud infomercial for a knife that can cut through another knife.',
    'Static. In the static, for a second, a face. Then more static.',
    'A man in a suit explains the weather. It is going to be dark, with a chance of nothing.',
    'A nature documentary. A duck is having a better day than you.',
    'A shopping channel selling a single, enormous cheese.'
  ];

  function useTV() {
    state.c.tv++;
    audio.staticBurst();
    say([CHANNELS[(state.c.tv - 1) % CHANNELS.length]], () => { if (state.c.tv >= 5) achieve('tv'); });
    makeNoise(state.px, state.py, 160);
  }

  function useCouch() {
    state.c.couch++;
    const lines = [
      'You sit. It is the most comfortable thing you have touched in days. You get up before you fall asleep.',
      'You sit again. Something under the cushion crinkles. It is a coupon for 20% off ladders.',
      'You sit a third time. A moment of peace. You think: Is this a good time to relax? It is not. You stand up.',
      'Fourth time. You are not even tired. You just really like this couch.'
    ];
    say([lines[Math.min(state.c.couch, 4) - 1] || 'You sit down, just for a second. It is nice.'], () => { if (state.c.couch >= 4) achieve('couch'); });
  }

  function usePainting() {
    achieve('duck');
    say(['A painting of a duck on a pond at dusk. A brass plate underneath says: "GERALD, 2019".', YOU('I think I know who this is. And he is OKAY. He is just living his best life.')]);
  }

  function useStand() {
    if (!state.done.sheet) {
      addInfo('The sheet music, in order: SQUARE, TRIANGLE, STAR, CIRCLE (■ ▲ ★ ●).');
      say(['A music stand with a handwritten page of sheet music. Instead of notes, someone has drawn shapes: a square, a triangle, a star, a circle.',
        YOU('Square. Triangle. Star. Circle. Got it.')], () => completeTask('sheet'));
    } else {
      say(['Square. Triangle. Star. Circle.']);
    }
  }

  const TUNE = [2, 0, 3, 1];   // ■ ▲ ★ ●
  let pianoPlayed = [];

  function usePiano() {
    if (state.done.piano) { say(['The lid is propped open, the compartment empty. You are not playing it again. You really are not.']); return; }
    pianoPlayed = [];
    $('piano-played').textContent = '';
    $('piano-hint').textContent = state.done.sheet ? 'The sheet music: ■ ▲ ★ ●' : 'You do not know the tune. You could just hit keys and hope.';
    openPanel('panel-piano');
  }

  function pianoKey(i) {
    audio.note(i);
    makeNoise(1680, 250, 600);
    pianoPlayed.push(i);
    const glyph = ['▲', '●', '■', '★'];
    $('piano-played').textContent = pianoPlayed.map(k => glyph[k]).join(' ');
    if (pianoPlayed.length < 4) return;
    const ok = pianoPlayed.every((k, j) => k === TUNE[j]);
    pianoPlayed = [];
    if (ok) {
      later(500, () => {
        closePanel();
        audio.door();
        state.flags.safeKnown = true;
        addInfo('Found inside the piano: a slip of paper with three numbers: 2 - 6 - 1.');
        say(['The last note rings out. Inside the lid, something clicks: a hidden compartment. A slip of paper, three numbers: 2, 6, 1.',
          YOU('Two, six, one. Okay. Now somebody please tell me nobody heard that.')], () => completeTask('piano'));
      });
    } else {
      state.c.wrong++;
      later(500, () => { audio.wrong(); $('piano-played').textContent = 'Wrong.'; });
      if (state.c.wrong >= 3) achieve('off');
    }
  }

  // ---- the kitchen -----------------------------------------------------------
  function useFridge() {
    state.c.fridge++;
    if (state.c.fridge >= 3) achieve('fridge');
    if (!state.inv.steak) {
      state.inv.steak = true;
      renderInv();
      say(['The fridge light flickers on. Mostly mustard. But on the middle shelf: a thick raw steak on a plate, with a note: "FOR ROCKY".',
        YOU('Sorry, Rocky. Priorities.')], () => completeTask('steak'));
    } else {
      say([['Half a lemon and a jar of pickles. Not a single vegetable.', 'A single yogurt. Expired in March.', 'An entire shelf of mustard.'][(state.c.fridge - 1) % 3]]);
    }
  }

  function useDrawer() {
    if (!state.inv.pin) {
      state.inv.pin = true;
      renderInv();
      say(['A junk drawer. Takeout menus, rubber bands, batteries that are probably dead, and a bent hairpin.',
        YOU('Hairpin. That is a lock pick, if you are brave and slightly unhinged.')]);
    } else {
      say(['Takeout menus and rubber bands. Nothing else of use.']);
    }
  }

  function usePhone() {
    addInfo('A sticky note on the phone: "Yellow = alarm. RED = freezer. Do not mix them up AGAIN!"');
    say(['You lift the receiver. No dial tone. The cord has been cut clean through.',
      'A sticky note on the wall next to it, in marker: "Yellow = alarm. RED = freezer. Do not mix them up AGAIN!"',
      YOU('Duly noted, whoever has issues with their breakers.')]);
  }

  // ---- the pantry and the mudroom --------------------------------------
  function useFuseBox() {
    if (state.flags.alarmOff) { say(['The yellow switch is down. The alarm is dead.']); return; }
    menu('Which breaker kills the back door alarm?', [
      { label: 'The red switch', fn: () => breakerChoice(false) },
      { label: 'The yellow switch', fn: () => breakerChoice(true) }
    ], true, true);
  }

  function breakerChoice(right) {
    if (right) {
      state.flags.alarmOff = true;
      audio.click();
      say(['You flip it. Somewhere in the wall, a quiet little beep dies.', YOU('The alarm is off. I think. I hope.')], () => completeTask('power'));
    } else {
      audio.alarm();
      makeNoise(state.px, state.py, 1500);
      app.classList.remove('shaking');
      void app.offsetWidth;
      app.classList.add('shaking');
      say(['Wrong one. Somewhere deep in the freezer, a compressor dies, and every light in the house flickers.', YOU('That was the FREEZER. The note said RED is the freezer! I did that to myself.')]);
    }
  }

  function useBowl() {
    if (state.flags.fed) { say(['An empty bowl, licked clean. The name on the side says "ROCKY".']); return; }
    if (!state.inv.steak) { say(['A huge steel dog bowl. "ROCKY" is painted on the side. It is empty.', YOU('A steak would be a very good distraction.')]); return; }
    state.inv.steak = false;
    state.flags.fed = true;
    renderInv();
    achieve('goodboy');
    say(['You set the steak in the bowl and back away.'], () => {
      feedDog();
      completeTask('bowl');
    });
  }

  function useBackdoor() {
    if (state.flags.backOpen) { goLevel('yard', 430, 1100, 'right'); return; }
    if (!state.inv.studykey) {
      say(['A steel back door with a deadbolt. It needs a key.', YOU('The kidnapper has a key. And so does his safe, probably.')]);
      return;
    }
    state.flags.backOpen = true;
    invalidateGrid();
    audio.door();
    if (!state.flags.alarmOff) {
      audio.alarm();
      say(['You turn the key and the door swings open. A shrieking alarm tears through the whole house.',
        YOU('The alarm! I never cut the alarm!')], () => {
        completeTask('backdoor');
        makeNoise(state.px, state.py, 3000);
        alertMan(state.px, state.py, true);
      });
    } else {
      say(['The brass key turns. The door swings open on cold air and the smell of cut grass. No alarm. Not a peep.'], () => completeTask('backdoor'));
    }
  }

  // ---- the second floor ------------------------------------------------
  function useFlush() {
    state.c.flush++;
    audio.whoosh();
    makeNoise(state.px, state.py, 260);
    say(['FLUSH. The pipes bang all through the wall.'], () => { if (state.c.flush >= 3) achieve('flush'); });
  }

  function useNightstand() {
    if (state.done.batteries) { say(['An empty nightstand. A book about birds, bookmarked on the ducks.']); return; }
    state.n.batteries += 2;
    renderInv();
    say(['In the drawer: a pack of four AA batteries, a book about birds, and a pair of reading glasses.', YOU('Four batteries. Wait, two are dead. Two batteries. That is still two more than I had.')], () => completeTask('batteries'));
  }

  function useBed() {
    const opts = [{ label: 'Hide under the bed', fn: () => enterHide(findObj('bed')) }];
    if (!state.inv.scissors) opts.push({ label: 'Search under the bed', fn: () => searchUnderBed() });
    if (!state.flags.sheet1) opts.push({ label: 'Take the bedsheet', fn: () => takeSheet('sheet1', 'You peel the sheet off the bed. It smells like pine.') });
    if (state.n.sheets >= 2 && state.inv.scissors && !state.inv.rope) opts.push({ label: 'Tie the sheets into a rope', fn: () => tieRope() });
    opts.push({ label: 'Leave it', fn: null });
    menu('The bed.', opts, true);
  }

  function searchUnderBed() {
    state.inv.scissors = true;
    renderInv();
    say(['You get down on your belly and slide a hand under the bed. Dust. A lunchbox. In the lunchbox: a sturdy pair of scissors.',
      YOU('Why does a grown man have a lunchbox under the bed? Do not answer that.')], () => completeTask('scissors'));
  }

  function takeSheet(flag, text) {
    state.flags[flag] = true;
    state.n.sheets++;
    audio.rip();
    renderInv();
    say([text], () => { if (state.n.sheets >= 2) completeTask('sheets'); });
  }

  function useLinen() {
    if (state.flags.sheet2) { say(['Empty shelves. Even the towels are folded to a creepy standard.']); return; }
    takeSheet('sheet2', 'A neat stack of sheets. You take one, and try not to ruin the corners.');
  }

  function tieRope() {
    say(['You cut the sheets into long strips and start knotting them together.'], () => {
      runQTE('Tie the rope', [
        { type: 'press', text: 'Knot it {k}', dir: randDir(), time: 2200 },
        { type: 'press', text: 'Pull tight {k}', dir: randDir(), time: 2000 },
        { type: 'timing', text: 'Test the knot. SPACE', zone: 0.3, speed: 0.8 }
      ], {}, () => {
        state.inv.rope = true;
        state.n.sheets = 0;
        renderInv();
        say(['It is not pretty. It is not elegant. But it is long, and it holds.', YOU('If it breaks, I will have words.')], () => completeTask('rope'));
      });
    });
  }

  function randDir() { return ['up', 'down', 'left', 'right'][Math.floor(Math.random() * 4)]; }

  function useBoard() {
    state.flags.boardRead = true;
    addInfo('The evidence board: newspaper clippings, five photos with four crossed out, and a hand-drawn map of the house. In the library, a circle and a note: "behind the GREEN book".');
    say(['A huge cork board covered in clippings: MISSING posters, a map of the county, and five photographs pinned in a row. Four have big red Xs through them.',
      YOU('The fifth one is... me. That is my face.'),
      'Beside the photos, a hand-drawn map of the house. In the library, a circle, and a note in red marker: "behind the GREEN book".'], () => completeTask('board'));
  }

  function useBooks() {
    if (state.done.books) { say(['Rows of dusty paperbacks, and a green one with a gap behind it.']); return; }
    const right = () => {
      state.inv.tube = true;
      renderInv();
      audio.door();
      say(['You pull the green book. Behind it, a hollow cut into the shelf, and inside it, wrapped in a handkerchief: a glass radio tube.',
        YOU('That is not a book about birds. That is a vacuum tube.')], () => completeTask('books'));
    };
    const wrong = (name) => () => {
      audio.creak();
      makeNoise(state.px, state.py, 160);
      say([`You tug the ${name} book. Nothing. Just dust, and the very sad feeling of a dead end.`]);
    };
    menu('Which book do you pull?', [
      { label: 'The red book', fn: wrong('red') },
      { label: 'The green book', fn: right },
      { label: 'The blue book', fn: wrong('blue') }
    ], true, true);
  }

  function usePole() {
    state.inv.pole = true;
    renderInv();
    say(['A long wooden pole with a hook on the end, leaning in the corner. For opening high windows, probably.', YOU('Or for opening a hatch in the ceiling. Or for fishing in wells.')], () => completeTask('pole'));
  }

  function useHatch() {
    if (!state.inv.pole && !state.flags.atticOpen) {
      say(['A square hatch in the ceiling with a little ring on the end. It is just out of reach.', YOU('Something long with a hook on the end would do it.')]);
      return;
    }
    if (!state.flags.atticOpen) {
      say(['You hook the ring with the pole and pull.'], () => {
        runQTE('Pull the ladder down', [{ type: 'mash', text: 'PULL! Hammer SPACE!', gain: 0.1, decay: 0.05, time: 10000 }], {}, () => {
          state.flags.atticOpen = true;
          audio.door();
          say(['With a shriek of springs the ladder unfolds. You climb up into a dark, dusty attic full of boxes.',
            'And in the corner, on a trunk: an old CB radio, its glass tube missing and its battery bay empty.',
            YOU('I need batteries and a replacement tube. Then maybe I can hear what he is up to.')], () => completeTask('attic'));
        });
      });
      return;
    }
    if (state.done.radio) { say(['The attic is quiet now. The radio hisses a little.']); return; }
    if (!state.n.batteries || !state.inv.tube) {
      const miss = [];
      if (!state.inv.tube) miss.push('a tube');
      if (!state.n.batteries) miss.push('batteries');
      say(['You climb back into the attic. The CB radio is cold and dead.', YOU('It still needs ' + miss.join(' and ') + '.')]);
      return;
    }
    state.n.batteries = 0;
    state.inv.tube = false;
    renderInv();
    audio.radio();
    addInfo('The radio: Victor, on a CB channel: "The truck battery has been dead since Tuesday. Nobody is going anywhere. Dog will keep it company."');
    say(['You seat the tube, pop in the batteries and flip the switch. Static. Then, a voice.',
      { who: 'RADIO', text: '"...yeah, I am out till dawn. Dog will keep an eye on things. The truck? Battery has been dead since Tuesday. Nobody is going anywhere."' },
      YOU('A dead truck battery. A generator. Jumper cables. I have a plan. Maybe.')], () => completeTask('radio'));
  }

  function useRail() {
    if (state.flags.ropeDropped) { goLevel('yard', 430, 1500, 'down'); return; }
    if (!state.inv.rope) {
      say(['A long drop to the dark yard below. Too far to jump.', YOU('If I had a rope...')]);
      return;
    }
    state.flags.ropeDropped = true;
    state.inv.rope = false;
    renderInv();
    audio.whoosh();
    say(['You knot the rope around the railing and toss the other end into the dark. It hits the ground with a quiet slap.',
      YOU('A back route out. Quick. Quiet. I like it.')], () => completeTask('balcony'));
  }

  // ---- the backyard -----------------------------------------------------------
  function useGnome() {
    state.c.gnome = (state.c.gnome || 0) + 1;
    if (!state.inv.shedkey && !state.flags.gotShedKey) {
      state.inv.shedkey = true;
      state.flags.gotShedKey = true;
      renderInv();
      say(['A garden gnome with a smug little smile. You lift it up. Underneath: a small brass key, tagged "SHED".',
        YOU('Every garden gnome. Every. Single. One.')], () => completeTask('gnome'));
    } else {
      say(['The gnome smiles up at you. He knows something. He is not telling.'], () => { if (state.c.gnome >= 2) achieve('gnome'); });
    }
  }

  function useShedDoor() {
    if (state.flags.shedOpen) return;
    if (!state.inv.shedkey) { say(['A padlocked shed. Whatever is inside, he has something to hide.', YOU('Gnomes know where keys go.')]); return; }
    state.flags.shedOpen = true;
    invalidateGrid();
    audio.door();
    say(['The padlock drops. The shed door creaks open on the smell of oil and old wood.'], () => completeTask('shed'));
  }

  function useWorkbench() {
    if (state.done.cutters) { say(['The workbench is bare, apart from a grease stain shaped like Ohio.']); return; }
    if (!flashOn) {
      say(['You feel along the workbench in the dark. Something rolls off and clangs on the floor.', YOU('I cannot see a thing. A light would help. (Press F.)')]);
      makeNoise(state.px, state.py, 200);
      return;
    }
    state.inv.cutters = true;
    renderInv();
    say(['In the flashlight beam: a long red-handled pair of bolt cutters hanging on a nail.', YOU('Gate chain, meet your match.')], () => completeTask('cutters'));
  }

  function useGasCan() {
    state.inv.gascan = true;
    renderInv();
    say(['A red gas can, nearly full.', YOU('Heavy. Smells like trouble.')]);
  }

  function useGraffiti() {
    achieve('nick');
    say(['Scratched into the wall: "nick waz here".', YOU('...He got in before me. And he is still the worst at spelling.')]);
  }

  function useGarageShelf() {
    if (state.done.cables) { say(['A shelf of rusty tools and unlabeled jars.']); return; }
    state.inv.cables = true;
    renderInv();
    say(['Among the jars and oily rags: a coil of heavy jumper cables with red and black clamps.', YOU('Jumper cables. Now I just need something to jump from.')], () => completeTask('cables'));
  }

  function useGenerator() {
    if (state.flags.genOn) { say(['The generator rumbles away. Floodlights buzz on the fence.']); return; }
    if (!state.flags.fueled) {
      if (!state.inv.gascan) {
        say(['A portable generator on a pallet. The tank is bone dry.', YOU('Gas. There has to be gas around here somewhere.')]);
        return;
      }
      state.flags.fueled = true;
      state.inv.gascan = false;
      renderInv();
      say(['You twist off the cap and pour. The can gurgles and empties.']);
      return;
    }
    say(['You grip the pull cord. This is going to be loud.'], () => {
      runQTE('Start the generator', [{ type: 'mash', text: 'PULL THE CORD! Hammer SPACE!', gain: 0.1, decay: 0.05, time: 10000 }], {}, () => {
        state.flags.genOn = true;
        audio.motor();
        makeNoise(1255, 1040, 1100);
        say(['It coughs, sputters, and roars to life. The yard floods with sound.', YOU('That is... a lot louder than I wanted.')], () => completeTask('gen'));
      });
    });
  }

  function useWell() {
    if (state.inv.truckkey || state.done.well) { say(['A deep, dark well. You can hear a faint, hollow echo of your own voice.']); return; }
    if (!state.inv.pole) {
      say(['A deep well. Far below, a bucket, and in the bucket, something that glints like metal.', YOU('A key? It has to be a key. I need something long to reach it.')]);
      return;
    }
    say(['You lower the hooked pole into the dark and feel for the bucket handle.'], () => {
      runQTE('Hook the bucket', [
        { type: 'timing', text: 'Find the handle. SPACE', zone: 0.24, speed: 0.9 },
        { type: 'timing', text: 'Lift it. SPACE', zone: 0.2, speed: 1.0 }
      ], {}, () => {
        state.inv.truckkey = true;
        renderInv();
        say(['The pole catches. You haul the bucket up, hand over hand. In it: a truck key, wet and cold.', YOU('He hid the key in a well. Who does that? A guy who watches too many movies, that is who.')], () => completeTask('well'));
      });
    });
  }

  function useTrap() {
    if (state.flags.trapOff) { say(['A rusty bear trap, jaws folded shut. Its work here is done.']); return; }
    say(['A huge rusted bear trap, half-hidden in the grass, sits right in front of the gate. Its jaws are wide open.', YOU('One wrong move and I am a very sad lawn ornament.')], () => {
      runQTE('Disarm the trap', [
        { type: 'timing', text: 'Find the pin. SPACE', zone: 0.2, speed: 0.95 },
        { type: 'timing', text: 'Ease the spring. SPACE', zone: 0.16, speed: 1.05 }
      ], {
        maxFails: 1,
        onLose: () => { makeNoise(state.px, state.py, 700); doSnap(() => say(['SNAP! The jaws close on the pole, not your hand. Barely.', YOU('Okay. Okay. Not doing THAT again. Okay, doing it again.')])); }
      }, () => {
        state.flags.trapOff = true;
        say(['The jaws sigh shut. You carefully kick the trap aside.'], () => completeTask('trap'));
      });
    });
  }

  function trapStep() {
    if (state.flags.trapOff || state.flags.trapHit) return;
    state.flags.trapHit = true;
    achieve('snap');
    cinema = true;
    makeNoise(state.px, state.py, 800);
    doSnap(() => {
      cinema = false;
      say(['SNAP! The trap clamps on your boot. You wrench it out, but the whole yard heard it.', YOU('Ow, ow, ow! That is going to be a fun bruise.')], () => { state.flags.trapHit = false; state.px -= 60; });
    });
  }

  function useGate() {
    if (state.flags.gateOpen) { say(['The gate hangs open on its hinges.']); return; }
    if (!state.inv.cutters) {
      say(['A chain and a heavy padlock. The gate is the only way out of the yard.', YOU('Bolt cutters. There has to be a pair somewhere.')]);
      return;
    }
    say(['You set the bolt cutters on the chain.'], () => {
      runQTE('Cut the chain', [
        { type: 'press', text: 'Squeeze {k}', dir: randDir(), time: 2400 },
        { type: 'press', text: 'Harder {k}', dir: randDir(), time: 2200 },
        { type: 'press', text: 'SNAP IT {k}', dir: randDir(), time: 2000 }
      ], {}, () => {
        state.flags.gateOpen = true;
        invalidateGrid();
        audio.smash();
        say(['The chain parts and the gate swings open on the dark road beyond.', YOU('That is the way out. Now I just need a ride.')], () => completeTask('gate'));
      });
    });
  }

  function useTruck() {
    const opts = [];
    if (!state.done.battery) opts.push({ label: 'Open the hood', fn: () => truckHood() });
    opts.push({ label: 'Get in the cab', fn: () => truckCab() });
    opts.push({ label: 'Step back', fn: null });
    menu('The truck.', opts, true);
  }

  function truckHood() {
    if (!state.inv.cables) { say(['The hood creaks up. The battery is dead as a doornail.', YOU('I need jumper cables, and something to jump from.')]); return; }
    if (!state.flags.genOn) { say(['The cables are ready, but you have nothing to jump from. The generator is quiet.', YOU('I need that thing running.')]); return; }
    say(['You run the cables from the generator across the grass to the truck.'], () => {
      runQTE('Jump the battery', [
        { type: 'press', text: 'Red clamp {k}', dir: randDir(), time: 2200 },
        { type: 'press', text: 'Black clamp {k}', dir: randDir(), time: 2200 },
        { type: 'timing', text: 'Give it juice. SPACE', zone: 0.26, speed: 0.9 }
      ], {
        maxFails: 2,
        onMiss: () => { makeNoise(state.px, state.py, 300); },
        onLose: () => say(['A spark bites your fingers. You drop the clamp and shake your hand.', YOU('Ow. Okay. Again.')])
      }, () => {
        say(['The cables hum. The dead battery wakes up with a groan.', YOU('One battery. Check.')], () => completeTask('battery'));
      });
    });
  }

  function truckCab() {
    const others = TASKS.filter(t => t.id !== 'truck' && !state.done[t.id]);
    if (others.length) {
      say(['You climb into the cab. The seat smells like old fries and gasoline.',
        YOU('I cannot leave yet. Not until I have everything I need to put him away, and my head is still full of questions. ' + others.length + ' things left to do.')]);
      return;
    }
    if (!state.inv.truckkey) { say(['The ignition is empty.', YOU('The key. The well.')]); return; }
    cinema = true;
    $('hud').classList.remove('on');
    say(['You slide the key into the ignition and turn it. For one long second, nothing.', 'Then the engine catches with a roar.'], () => endScene());
  }

  function findObj(id) { return L.objs.find(o => o.id === id); }

  // =====================================================================
  //  The man, the dog, noise, hiding and getting caught
  // =====================================================================
  let cinema = false;
  let playing = false;
  let dead = false;
  let flashPulse = 0;
  let hideSpot = null;
  let hide = null;
  const fx = [];            // noise rings, flying bottles
  const DIRV = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

  const man = { active: true, lvl: 'ground', x: 2150, y: 440, a: Math.PI, state: 'patrol', alert: 0, path: null, pi: 0, wait: 0, lose: 0, last: null, target: null, delay: 0, anim: 0, huntSpot: null, repath: 0, searchLeft: 0, entry: null, follow: false, hold: 0 };
  const dog = { active: true, lvl: 'ground', x: 2480, y: 1420, a: 0, state: 'nap', timer: 25, path: null, pi: 0, wait: 0, cd: 0, anim: 0, target: null, delay: 0, entry: null, last: 0 };

  const CHASING = ['chase', 'hunt', 'search', 'inspect'];
  const chased = () => man.active && man.lvl === state.level && CHASING.includes(man.state);

  const angleOf = (ax, ay, bx, by) => Math.atan2(by - ay, bx - ax);
  function angleDiff(a, b) {
    let d = Math.abs(a - b) % (Math.PI * 2);
    if (d > Math.PI) d = Math.PI * 2 - d;
    return d;
  }
  function turnTo(e, target, rate) {
    let d = target - e.a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    e.a += clamp(d, -rate, rate);
  }

  function resetEnemies() {
    // Place them far from where you are
    const far = (list) => {
      const options = list.filter(p => dist(p[0], p[1], state.px, state.py) > 900);
      const pool = options.length ? options : list;
      return pool[Math.floor(Math.random() * pool.length)];
    };
    const mp = far(L.patrol);
    Object.assign(man, { active: true, lvl: state.level, x: mp[0], y: mp[1], a: 0, state: 'patrol', alert: 0, path: null, pi: 0, wait: 1, lose: 0, last: null, target: null, delay: 0, huntSpot: null, repath: 0, follow: false, hold: 0 });
    const dp = far(L.patrol.filter(p => dist(p[0], p[1], mp[0], mp[1]) > 500).concat([L.dogStart]));
    Object.assign(dog, { active: true, lvl: state.level, x: dp[0], y: dp[1], a: 0, state: state.flags.fed ? 'wander' : 'nap', timer: 25, path: null, pi: 0, wait: 0, cd: 2, target: null, delay: 0 });
    if (state.level === 'ground' && !state.flags.fed && L.dogStart) { dog.x = L.dogStart[0]; dog.y = L.dogStart[1]; }
  }

  // The man and the dog come through the door after you change floors
  function enemiesFollow(oldLevel, newLevel) {
    const wasChasing = man.active && man.lvl === oldLevel && CHASING.includes(man.state);
    const entry = { x: state.px, y: state.py };
    man.active = false;
    man.lvl = newLevel;
    man.entry = entry;
    man.follow = wasChasing;
    man.delay = wasChasing ? 3.4 : rnd(10, 18);
    man.state = wasChasing ? 'chase' : 'patrol';
    man.alert = wasChasing ? 1 : 0;
    man.path = null;
    dog.active = false;
    dog.lvl = newLevel;
    dog.entry = entry;
    dog.delay = man.delay + rnd(1, 4);
    dog.state = 'wander';
    dog.cd = 3;
    clearHideUI();
  }

  function spawnCheck(e, dt) {
    e.delay -= dt;
    if (e.delay > 0) return;
    const en = e.entry || { x: L.entryStairs[0], y: L.entryStairs[1] };
    if (!e.follow && dist(en.x, en.y, state.px, state.py) < 380) return; // wait until you have moved away from the door
    e.active = true;
    e.x = en.x;
    e.y = en.y;
    e.path = null;
    e.wait = 0;
    if (e === man) {
      audio.door();
      if (man.follow) {
        man.state = 'chase';
        man.last = { x: state.px, y: state.py };
        man.lose = 0;
        toast('Footsteps', 'He is right behind you!');
      } else {
        toast('A door opens', 'He is somewhere on this floor.');
      }
      man.follow = false;
    }
  }

  // ---- movement along a found path ----------------------------------
  function goTo(e, x, y) {
    e.path = findPath(e.x, e.y, x, y);
    e.pi = 0;
    return !!e.path;
  }

  function stepAlong(e, dt, speed) {
    if (!e.path || e.pi >= e.path.length) return true;
    const p = e.path[e.pi];
    const d = dist(e.x, e.y, p.x, p.y);
    const mv = speed * dt;
    turnTo(e, angleOf(e.x, e.y, p.x, p.y), dt * 7);
    if (d <= mv) { e.x = p.x; e.y = p.y; e.pi++; } else { e.x += (p.x - e.x) / d * mv; e.y += (p.y - e.y) / d * mv; }
    return e.pi >= e.path.length;
  }

  function pickWaypoint(e, nearPlayer) {
    const pts = L.patrol.slice().sort(() => Math.random() - 0.5);
    if (nearPlayer) pts.sort((a, b) => dist(a[0], a[1], state.px, state.py) - dist(b[0], b[1], state.px, state.py));
    for (const p of pts) {
      if (dist(p[0], p[1], e.x, e.y) < 260) continue;
      if (goTo(e, p[0], p[1])) return true;
    }
    return false;
  }

  // ---- seeing and hearing ---------------------------------------------
  const sneaking = () => keys.shift && !hideSpot;

  function sightRange() {
    let r = 470;
    if (sneaking()) r *= 0.6;
    if (flashOn) r *= 1.4;
    return r;
  }

  function manSees() {
    if (hideSpot || !man.active) return { sees: false, d: 9999 };
    const d = dist(man.x, man.y, state.px, state.py);
    const range = sightRange();
    let sees = false;
    if (d < range && angleDiff(man.a, angleOf(man.x, man.y, state.px, state.py)) < 0.75) sees = losClear(man.x, man.y, state.px, state.py);
    if (!sees && d < 70) sees = losClear(man.x, man.y, state.px, state.py);
    return { sees, d, range };
  }

  function makeNoise(x, y, r) {
    fx.push({ k: 'ring', x, y, r: Math.min(r, 700), t: 0, dur: 0.9 });
    if (man.active && man.lvl === state.level) {
      const d = dist(man.x, man.y, x, y) * (losClear(man.x, man.y, x, y) ? 1 : 1.5);
      if (d < r && ['patrol', 'suspicious', 'search', 'investigate', 'leave'].includes(man.state)) {
        man.state = 'investigate';
        man.target = { x, y };
        man.alert = Math.max(man.alert, 0.25);
        man.wait = 0;
        goTo(man, x, y);
      }
    }
    if (dog.active && dog.lvl === state.level) {
      const d = dist(dog.x, dog.y, x, y) * (losClear(dog.x, dog.y, x, y) ? 1 : 1.4);
      if (d < r * 1.1 && ['nap', 'wander', 'sniff'].includes(dog.state)) {
        dog.state = 'investigate';
        dog.target = { x, y };
        goTo(dog, x, y);
      }
    }
  }

  function startChase(x, y) {
    if (man.state !== 'chase') {
      audio.growl();
      if (!state.flags.chaseTip) {
        state.flags.chaseTip = true;
        toast('He sees you!', 'Run, or hide under a table, bed or closet (E)', 'ach');
      }
    }
    man.state = 'chase';
    man.alert = 1;
    man.lose = 0;
    man.last = { x, y };
    man.repath = 0;
    state.flags.seenBy = (state.flags.seenBy || 0) + 1;
  }

  function alertMan(x, y, force) {
    if (!man.active || man.lvl !== state.level) return;
    if (force || ['patrol', 'suspicious', 'search', 'investigate', 'leave'].includes(man.state)) startChase(x, y);
    else if (man.state === 'chase') man.last = { x, y };
  }

  function feedDog() {
    // Rocky smells the steak
    dog.active = true;
    dog.lvl = state.level;
    dog.state = 'eatwalk';
    dog.timer = 45;
    if (!goTo(dog, 2365, 1520)) { dog.state = 'eat'; }
  }

  // ---- the man ---------------------------------------------------------
  function updateMan(dt) {
    const m = man;
    if (!m.active) { spawnCheck(m, dt); return; }
    m.anim += dt * 6;
    const px = state.px;
    const py = state.py;
    const look = manSees();
    const d = look.d;

    // How much has he noticed?
    if (look.sees && m.state !== 'hunt' && m.state !== 'inspect') m.alert = Math.min(1.2, m.alert + dt * 1.7 * clamp(1.35 - d / look.range, 0.25, 1.3));
    else m.alert = Math.max(0, m.alert - dt * (m.state === 'chase' ? 0.15 : 0.45));

    if (['patrol', 'investigate', 'search', 'leave', 'suspicious'].includes(m.state)) {
      if (m.alert >= 1) startChase(px, py);
      else if (m.alert > 0.3 && m.state !== 'suspicious') { m.pre = m.state; m.state = 'suspicious'; }
    }

    switch (m.state) {
      case 'patrol': {
        if (m.wait > 0) {
          m.wait -= dt;
          turnTo(m, m.a + Math.sin(m.anim * 0.35) * 1.2, dt * 1.6);
          break;
        }
        if (!m.path || stepAlong(m, dt, 88)) {
          if (m.path) { m.wait = rnd(0.8, 2.2); m.path = null; break; }
          if (!pickWaypoint(m, Math.random() < 0.35)) m.wait = 1;
        }
        break;
      }
      case 'investigate': {
        if (m.wait > 0) {
          m.wait -= dt;
          turnTo(m, m.a + Math.sin(m.anim * 0.5) * 1.4, dt * 2);
          if (m.wait <= 0) m.state = 'patrol';
          break;
        }
        if (!m.path || stepAlong(m, dt, 125)) m.wait = m.path ? 2.4 : 0.1;
        break;
      }
      case 'suspicious': {
        turnTo(m, angleOf(m.x, m.y, px, py), dt * 4);
        if (look.sees) m.last = { x: px, y: py };
        if (m.alert < 0.15) {
          m.state = 'search';
          m.searchLeft = 1;
          m.wait = 0;
          if (m.last) goTo(m, m.last.x, m.last.y);
        }
        break;
      }
      case 'chase': {
        if (look.sees) { m.lose = 0; m.last = { x: px, y: py }; } else m.lose += dt;
        m.repath -= dt;
        if (m.repath <= 0) {
          m.repath = 0.35;
          const tx = look.sees ? px : m.last.x;
          const ty = look.sees ? py : m.last.y;
          goTo(m, tx, ty);
        }
        stepAlong(m, dt, 188);
        if (m.lose > 5.5) { m.state = 'search'; m.searchLeft = 2; m.wait = 0; m.path = null; if (m.last) goTo(m, m.last.x, m.last.y); }
        break;
      }
      case 'search': {
        if (look.sees) { m.alert = Math.max(m.alert, 0.7); }
        if (m.wait > 0) {
          m.wait -= dt;
          turnTo(m, m.a + Math.sin(m.anim * 0.7) * 1.8, dt * 3);
          if (m.wait <= 0) {
            if (m.searchLeft > 0) {
              m.searchLeft--;
              const near = L.patrol.filter(p => dist(p[0], p[1], m.x, m.y) < 700 && dist(p[0], p[1], m.x, m.y) > 120);
              const p = near[Math.floor(Math.random() * near.length)] || L.patrol[0];
              goTo(m, p[0], p[1]);
            } else {
              m.state = 'patrol';
              m.path = null;
              m.alert = 0;
            }
          }
          break;
        }
        if (stepAlong(m, dt, 120)) m.wait = 3;
        break;
      }
      case 'hunt': {
        if (!m.path || m.path.length === 0) goTo(m, hideSpot ? hideSpot.x + hideSpot.w / 2 : m.x, hideSpot ? hideSpot.y + hideSpot.h / 2 : m.y);
        stepAlong(m, dt, 150);
        if (hideSpot && hide && !hide.checking && dist(m.x, m.y, hideSpot.x + hideSpot.w / 2, hideSpot.y + hideSpot.h / 2) < Math.max(hideSpot.w, hideSpot.h) / 2 + 75) startHideCheck();
        break;
      }
      case 'inspect': {
        turnTo(m, angleOf(m.x, m.y, px, py), dt * 3);
        break;
      }
      case 'leave': {
        if (!m.path || stepAlong(m, dt, 100)) {
          if (m.path) { m.state = 'patrol'; m.path = null; m.wait = 1.5; m.alert = 0; break; }
          m.state = 'patrol';
        }
        break;
      }
      default: break;
    }

    // Did he get you?
    if (!hideSpot && !cinema && !dead) {
      const near = d < 30;
      if (near && (CHASING.includes(m.state) || m.state === 'suspicious' || look.sees)) deathScene('grab');
    }
  }

  // ---- the dog -----------------------------------------------------------
  function updateDog(dt) {
    const g = dog;
    if (!g.active) { spawnCheck(g, dt); return; }
    g.anim += dt * 9;
    g.cd = Math.max(0, g.cd - dt);
    const px = state.px;
    const py = state.py;
    const d = dist(g.x, g.y, px, py);

    // Smell and sight
    let sees = false;
    if (!hideSpot && g.state !== 'bark' && g.state !== 'eat' && g.state !== 'eatwalk' && g.state !== 'drag') {
      const smell = g.state === 'nap' ? 90 : (keys.shift ? 90 : 190);
      const los = d < 420 ? losClear(g.x, g.y, px, py) : false;
      if (los && d < smell) sees = true;
      if (!sees && los && d < 330 * (flashOn ? 1.3 : 1) && angleDiff(g.a, angleOf(g.x, g.y, px, py)) < 0.9 && g.state !== 'nap') sees = true;
    }
    if (sees && g.cd <= 0) {
      g.state = 'bark';
      g.timer = 2.4;
      g.path = null;
      audio.bark();
      state.c.barks++;
      achieve('bark');
      toast('The dog spotted you!', 'He is calling the man', 'ach');
      alertMan(px, py, false);
    }

    switch (g.state) {
      case 'nap': {
        g.timer -= dt;
        if (g.timer <= 0) { g.state = 'wander'; g.wait = 0; }
        break;
      }
      case 'wander': {
        if (g.wait > 0) { g.wait -= dt; break; }
        if (!g.path || stepAlong(g, dt, 115)) {
          if (g.path) { g.path = null; g.wait = rnd(0.4, 1.4); if (Math.random() < 0.4) { g.state = 'sniff'; g.timer = 1.3; audio.sniff(); } break; }
          const pts = L.patrol;
          const p = pts[Math.floor(Math.random() * pts.length)];
          if (!goTo(g, p[0] + rnd(-60, 60), p[1] + rnd(-60, 60))) g.wait = 0.5;
        }
        break;
      }
      case 'sniff': {
        g.timer -= dt;
        if (g.timer <= 0) g.state = 'wander';
        break;
      }
      case 'investigate': {
        if (!g.path || stepAlong(g, dt, 170)) { g.state = 'sniff'; g.timer = 2; g.path = null; audio.sniff(); }
        break;
      }
      case 'bark': {
        g.timer -= dt;
        turnTo(g, angleOf(g.x, g.y, px, py), dt * 8);
        if (g.timer > 0 && Math.floor(g.timer * 2) !== Math.floor((g.timer + dt) * 2)) { if (!hideSpot) alertMan(px, py, false); }
        if (g.timer <= 0) { g.state = 'wander'; g.cd = 5; g.wait = 1; }
        break;
      }
      case 'eatwalk': {
        if (!g.path || stepAlong(g, dt, 190)) { g.state = 'eat'; g.timer = 45; }
        break;
      }
      case 'eat': {
        g.timer -= dt;
        if (g.timer <= 0) { g.state = 'wander'; g.wait = 1; }
        break;
      }
      default: break;
    }
  }

  // ---- hiding -------------------------------------------------------------
  function enterHide(o) {
    if (!o || hideSpot || cinema) return;
    const wasChased = chased();
    let seen = false;
    if (!wasChased && man.active && man.lvl === state.level && man.state !== 'chase') {
      const look = manSees();
      seen = look.sees || man.alert > 0.5;
    }
    keys.up = keys.down = keys.left = keys.right = false;
    hideSpot = o;
    hide = { t: 0, mode: (wasChased || seen) ? 'chased' : 'wimp', checking: false, safe: 0, spotX: state.px, spotY: state.py };
    state.px = o.x + o.w / 2;
    state.py = o.y + o.h / 2;
    audio.soft();
    if (hide.mode === 'chased') {
      man.state = 'hunt';
      man.path = null;
      man.alert = 1;
      man.huntSpot = o;
      goTo(man, state.px, state.py);
    }
    const hv = $('hide-view');
    hv.className = 'show ' + (o.type === 'bush' ? 'bush' : 'cloth');
    hv.dataset.mode = hide.mode;
    $('hv-text').textContent = hide.mode === 'chased' ? 'HE SAW YOU. HOLD STILL.' : 'You are hidden.';
    $('hv-sub').textContent = hide.mode === 'chased' ? 'Footsteps are coming this way...' : 'Nobody is looking for you. Why are you hiding?';
    $('hv-nose').className = '';
    $('hv-boots').className = '';
    audio.heartbeatOn();
  }

  function clearHideUI() {
    $('hide-view').className = '';
    $('hv-nose').className = '';
    $('hv-boots').className = '';
  }

  function freeNear(o) {
    const cx = o.x + o.w / 2;
    const cy = o.y + o.h / 2;
    const cand = [];
    for (let a = 0; a < 16; a++) {
      const ang = a / 16 * Math.PI * 2;
      for (const rr of [Math.max(o.w, o.h) / 2 + 30, Math.max(o.w, o.h) / 2 + 55]) cand.push([cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr]);
    }
    cand.sort((p, q) => dist(p[0], p[1], hide.spotX, hide.spotY) - dist(q[0], q[1], hide.spotX, hide.spotY));
    for (const c of cand) if (!blocked(c[0], c[1])) return c;
    return [hide.spotX, hide.spotY];
  }

  function leaveHide(force) {
    if (!hideSpot || !hide) return;
    if (hide.checking && !force) return;
    const p = freeNear(hideSpot);
    state.px = p[0];
    state.py = p[1];
    hideSpot = null;
    hide = null;
    clearHideUI();
    if (!chased()) audio.heartbeatOff();
    // coming out while he is standing right there
    if (man.active && man.state === 'hunt') { startChase(state.px, state.py); }
  }

  function startHideCheck() {
    if (!hide || hide.checking) return;
    hide.checking = true;
    man.state = 'inspect';
    man.path = null;
    $('hv-text').textContent = 'HOLD STILL.';
    $('hv-sub').textContent = 'He is standing right in front of you.';
    $('hide-view').classList.add('close');
    audio.boot();
    later(1100, () => {
      if (!hideSpot || dead) return;
      runQTE('Hold still', [
        { type: 'timing', text: 'Breathe... SPACE', zone: 0.42, speed: 0.7 },
        { type: 'timing', text: 'Steady... SPACE', zone: 0.4, speed: 0.75 },
        { type: 'timing', text: 'Do not move... SPACE', zone: 0.38, speed: 0.8 }
      ], {
        maxFails: 1,
        onMiss: () => { $('hv-sub').textContent = 'A floorboard creaks...'; audio.creak(); },
        onLose: () => deathScene('hide')
      }, () => {
        state.c.hides++;
        if (state.c.hides >= 3) achieve('hide3');
        $('hide-view').classList.remove('close');
        $('hv-text').textContent = 'He is moving away.';
        $('hv-sub').textContent = 'Stay put for a moment.';
        hide.checking = false;
        hide.mode = 'safe';
        hide.safe = 0;
        man.state = 'leave';
        man.alert = 0;
        man.path = null;
        const far = L.patrol.filter(p => dist(p[0], p[1], man.x, man.y) > 700);
        const p = far[Math.floor(Math.random() * far.length)] || L.patrol[0];
        goTo(man, p[0], p[1]);
        if (dog.active) { dog.state = 'wander'; dog.cd = 6; dog.path = null; }
        audio.heartbeatOff();
      });
    });
  }

  function updateHide(dt) {
    if (!hideSpot || !hide || dead) return;
    hide.t += dt;
    const boots = $('hv-boots');
    if (hide.mode === 'chased') {
      const d = dist(man.x, man.y, state.px, state.py);
      boots.className = d < 420 ? 'show' : '';
      const k = clamp(1 - d / 420, 0, 1);
      boots.style.setProperty('--near', k.toFixed(2));
      if (!hide.checking && hide.t > 14) startHideCheck();
      if (!hide.checking && man.state === 'chase') {
        // he lost the path; keep him coming
        man.state = 'hunt';
      }
    } else if (hide.mode === 'safe') {
      hide.safe += dt;
      boots.className = '';
      if (hide.safe > 9) { hide.mode = 'wimp'; hide.t = 0; $('hv-text').textContent = 'All clear.'; $('hv-sub').textContent = 'Do not get comfortable.'; }
    } else {
      boots.className = '';
      if (hide.t > 2.2 && hide.t < 3.6) $('hv-sub').textContent = 'Something is moving around the room...';
      if (hide.t >= 3.6 && hide.t < 5.4) {
        $('hv-sub').textContent = 'Claws on the floor. A wet nose pushes at the cloth.';
        $('hv-nose').className = 'show';
        if (Math.floor(hide.t * 2) !== Math.floor((hide.t - dt) * 2)) audio.sniff();
        if (!hide.sniffed) { hide.sniffed = true; audio.growl(); }
      }
      if (hide.t >= 5.4 && !dead) {
        achieve('wimp');
        deathScene('dog');
      }
    }
  }

  // ---- flashlight and throwing ---------------------------------------------
  function toggleFlash() {
    if (!state.inv.flashlight) { toast('No light', 'You have nothing to shine yet.'); return; }
    if (state.bat <= 0 && !state.n.batteries) { toast('Dead', 'The flashlight is out of power.'); return; }
    if (state.bat <= 0 && state.n.batteries) { state.n.batteries--; state.bat = 60; toast('New batteries', 'Flashlight recharged'); }
    flashOn = !flashOn;
    audio.click();
    renderInv();
  }

  function updateFlash(dt) {
    if (!flashOn) return;
    state.bat = Math.max(0, state.bat - dt * 0.45);
    if (state.bat <= 0) {
      flashOn = false;
      if (state.n.batteries) { state.n.batteries--; state.bat = 60; toast('Swapped batteries', 'Flashlight is back'); flashOn = true; } else toast('Dead', 'The flashlight died.');
      renderInv();
    }
    flashPulse += dt;
    if (flashPulse > 1) { flashPulse = 0; renderInv(); }
  }

  function throwBottle() {
    if (!state.n.bottles) { toast('No bottles', 'Pick up glass bottles around the house.'); return; }
    state.n.bottles--;
    state.c.bottles++;
    achieve('glass');
    renderInv();
    const v = DIRV[state.dir];
    let x = state.px;
    let y = state.py;
    for (let i = 0; i < 34; i++) {
      const nx = x + v[0] * 10;
      const ny = y + v[1] * 10;
      if (blocked(nx, ny)) break;
      x = nx;
      y = ny;
    }
    fx.push({ k: 'bottle', x0: state.px, y0: state.py, x1: x, y1: y, t: 0, dur: 0.4 });
    audio.whoosh();
    later(400, () => { audio.glass(); makeNoise(x, y, 560); });
  }

  // ---- noise from your own feet -------------------------------------------------
  function footstep() {
    if (sneaking()) { audio.soft(); return; }
    audio.step();
    makeNoise(state.px, state.py, 130);
  }

  // ---- danger UI ----------------------------------------------------------------
  function updateDanger() {
    const c = chased();
    const sus = man.active && man.lvl === state.level && man.alert > 0.15 && !c;
    $('danger').className = c ? 'chase' : (sus ? 'warn' : '');
    const eye = $('eye');
    if (c) {
      eye.className = 'show chase';
      $('eye-text').textContent = man.state === 'search' ? 'HE IS LOOKING FOR YOU' : (hideSpot ? 'HE IS COMING' : 'HE SEES YOU! RUN OR HIDE (E)');
      $('eye-fill').style.width = '100%';
      audio.heartbeatOn();
    } else if (sus) {
      eye.className = 'show warn';
      $('eye-text').textContent = man.alert > 0.6 ? 'ALMOST SPOTTED' : 'SUSPICIOUS';
      $('eye-fill').style.width = Math.min(100, man.alert * 100) + '%';
    } else {
      eye.className = '';
      if (!hideSpot) audio.heartbeatOff();
    }
  }

  function updateEnemies(dt) {
    if (man.lvl === state.level || !man.active) updateMan(dt);
    if (dog.lvl === state.level || !dog.active) updateDog(dt);
    updateHide(dt);
    updateDanger();
    for (let i = fx.length - 1; i >= 0; i--) {
      fx[i].t += dt;
      if (fx[i].t > fx[i].dur) fx.splice(i, 1);
    }
  }

  // =====================================================================
  //  Game over
  // =====================================================================
  const DEATH_TEXT = {
    grab: 'He caught you in the open. He did not even breathe hard.',
    hide: 'The tablecloth lifts. A face looks right back at you.',
    dog: 'The dog dragged you out by your sleeve. He was right behind it.'
  };

  function deathScene(kind) {
    if (dead) return;
    dead = true;
    cinema = true;
    state.c.deaths++;
    closePanel();
    qteActive = false;
    qteHandler = null;
    cancelAnimationFrame(qteRaf);
    qteEl.classList.remove('show');
    dlgActive = false;
    $('dialog').classList.remove('show');
    $('hud').classList.remove('on');
    $('danger').className = '';
    $('eye').className = '';
    audio.heartbeatOff();
    clearHideUI();
    const d = $('death');
    d.className = 'show k-' + kind;
    $('d-msg').textContent = DEATH_TEXT[kind];
    const T = (ms, fn) => later(ms, fn);
    const shake = () => { app.classList.remove('shaking'); void app.offsetWidth; app.classList.add('shaking'); };
    if (kind === 'dog') {
      T(100, () => { d.classList.add('s-dog'); audio.growl(); audio.bark(); });
      T(1300, () => { shake(); audio.thud(); d.classList.add('s-drag'); });
      T(2300, () => { shake(); audio.boot(); });
      T(2800, () => { d.classList.add('s-man'); audio.growl(); });
      T(3800, () => { d.classList.add('s-hands'); audio.rip(); shake(); });
      T(4500, () => { d.classList.add('flash'); audio.thud(); });
      T(5000, () => { d.classList.add('over'); });
    } else if (kind === 'hide') {
      T(100, () => { d.classList.add('s-cloth'); audio.creak(); });
      T(1000, () => { d.classList.add('s-man'); audio.growl(); });
      T(2000, () => { d.classList.add('s-hands'); audio.rip(); shake(); });
      T(2700, () => { d.classList.add('flash'); audio.thud(); });
      T(3200, () => { d.classList.add('over'); });
    } else {
      T(100, () => { d.classList.add('s-man'); audio.growl(); });
      T(900, () => { d.classList.add('s-hands'); audio.rip(); shake(); });
      T(1700, () => { d.classList.add('flash'); audio.thud(); });
      T(2200, () => { d.classList.add('over'); });
    }
  }

  function restoreCheckpoint() {
    let snap = null;
    try { snap = cpSnap ? JSON.parse(cpSnap) : null; } catch (e) { snap = null; }
    if (!snap) { const s = loadSave(); snap = s ? s.snap : freshState(); }
    const deaths = state.c.deaths;
    adopt(snap);
    state.c.deaths = deaths;
    L = levels[state.level];
    invalidateGrid();
    Object.values(levels).forEach(lv => { lv.grid = null; lv.opaque = null; });
    flashOn = false;
    hideSpot = null;
    hide = null;
    fx.length = 0;
    resetEnemies();
    const el = $('death');
    el.className = 'show fadeout';
    later(500, () => {
      el.className = '';
      dead = false;
      cinema = false;
      $('hud').classList.add('on');
      renderHud();
      toast('Checkpoint', 'Back to your last checkpoint', 'ach');
    });
  }

  // =====================================================================
  //  The end of the part
  // =====================================================================
  function endScene() {
    cinema = true;
    completeTask('truck');
    audio.engine();
    const white = $('arrive');
    app.classList.add('shaking');
    later(1500, () => { white.classList.add('white'); white.classList.add('on'); });
    later(3300, () => {
      const mins = Math.floor(state.playMs / 60000);
      const secs = Math.floor((state.playMs % 60000) / 1000);
      const got = Object.keys(state.ach).length;
      $('end-stats').textContent = `Time ${mins}m ${String(secs).padStart(2, '0')}s  |  Game overs ${state.c.deaths}  |  Achievements ${got}/${Object.keys(ACH).length}`;
      try {
        localStorage.setItem(RESULT_KEY, JSON.stringify({ done: state.done, ach: state.ach, info: state.info, playMs: Math.round(state.playMs), deaths: state.c.deaths }));
        localStorage.removeItem(SAVE_KEY);
      } catch (e) { /* storage blocked */ }
      $('ending').classList.add('show');
    });
  }

  // =====================================================================
  //  Drawing
  // =====================================================================
  const canvas = $('game');
  const ctx = canvas.getContext('2d');
  const lightCanvas = document.createElement('canvas');
  const lctx = lightCanvas.getContext('2d');
  let camX = 0;
  let camY = 0;
  let walkAnim = 0;

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    lightCanvas.width = canvas.width;
    lightCanvas.height = canvas.height;
  }
  window.addEventListener('resize', resize);
  resize();

  function makePattern(draw) {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    draw(c.getContext('2d'));
    return ctx.createPattern(c, 'repeat');
  }
  const speck = (t, n, base, spread, alpha) => {
    for (let i = 0; i < n; i++) {
      const g = Math.floor(base + rnd(-spread, spread));
      t.fillStyle = `rgba(${g},${g},${g},${alpha})`;
      t.fillRect(rnd(0, 128), rnd(0, 128), rnd(1, 3), rnd(1, 3));
    }
  };
  const FLOORS = {
    wood: makePattern(t => { t.fillStyle = '#5b4228'; t.fillRect(0, 0, 128, 128); for (let y = 0; y < 128; y += 32) { t.fillStyle = y % 64 ? '#634830' : '#554026'; t.fillRect(0, y, 128, 31); t.fillStyle = 'rgba(0,0,0,0.35)'; t.fillRect(0, y, 128, 2); t.fillRect((y * 3) % 128, y, 2, 32); } speck(t, 200, 90, 40, 0.12); }),
    tile: makePattern(t => { t.fillStyle = '#7d8284'; t.fillRect(0, 0, 128, 128); t.fillStyle = '#6d7274'; t.fillRect(0, 0, 64, 64); t.fillRect(64, 64, 64, 64); t.strokeStyle = 'rgba(0,0,0,0.3)'; t.strokeRect(0, 0, 128, 128); t.beginPath(); t.moveTo(64, 0); t.lineTo(64, 128); t.moveTo(0, 64); t.lineTo(128, 64); t.stroke(); }),
    carpet: makePattern(t => { t.fillStyle = '#4d2a2e'; t.fillRect(0, 0, 128, 128); speck(t, 500, 90, 40, 0.15); }),
    stone: makePattern(t => { t.fillStyle = '#585a58'; t.fillRect(0, 0, 128, 128); t.strokeStyle = 'rgba(0,0,0,0.3)'; t.strokeRect(2, 2, 60, 60); t.strokeRect(66, 2, 60, 60); t.strokeRect(2, 66, 60, 60); t.strokeRect(66, 66, 60, 60); speck(t, 300, 90, 30, 0.15); }),
    concrete: makePattern(t => { t.fillStyle = '#4e5051'; t.fillRect(0, 0, 128, 128); speck(t, 400, 90, 30, 0.15); t.strokeStyle = 'rgba(0,0,0,0.25)'; t.strokeRect(0, 0, 128, 128); }),
    grass: makePattern(t => { t.fillStyle = '#26381f'; t.fillRect(0, 0, 128, 128); for (let i = 0; i < 260; i++) { t.fillStyle = `rgba(${40 + rnd(0, 25)},${70 + rnd(0, 45)},${30 + rnd(0, 20)},0.5)`; t.fillRect(rnd(0, 128), rnd(0, 128), 2, rnd(3, 7)); } }),
    dirt: makePattern(t => { t.fillStyle = '#3d3224'; t.fillRect(0, 0, 128, 128); speck(t, 400, 80, 30, 0.2); }),
    deck: makePattern(t => { t.fillStyle = '#4a3c2c'; t.fillRect(0, 0, 128, 128); for (let x = 0; x < 128; x += 32) { t.fillStyle = 'rgba(0,0,0,0.4)'; t.fillRect(x, 0, 2, 128); } speck(t, 200, 80, 25, 0.12); }),
    plank: makePattern(t => { t.fillStyle = '#4a3a26'; t.fillRect(0, 0, 128, 128); for (let y = 0; y < 128; y += 24) { t.fillStyle = 'rgba(0,0,0,0.4)'; t.fillRect(0, y, 128, 2); } speck(t, 200, 80, 25, 0.12); })
  };

  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawFloors() {
    // the yard has a house wall behind it
    if (L.id === 'yard') {
      ctx.fillStyle = '#17120e';
      ctx.fillRect(0, 0, 320, L.H);
      ctx.fillStyle = '#2a2018';
      for (let y = 0; y < L.H; y += 40) ctx.fillRect(0, y, 320, 3);
    }
    L.rooms.forEach(r => {
      ctx.fillStyle = FLOORS[r.floor] || FLOORS.wood;
      ctx.fillRect(r.x, r.y, r.w, r.h);
    });
    if (L.id === 'yard') {
      // a dirt path from the back door to the gate
      ctx.fillStyle = 'rgba(70,52,34,0.55)';
      ctx.fillRect(320, 1040, 2780, 120);
    }
  }

  function drawWalls() {
    const house = L.id !== 'yard';
    L.walls.forEach(w => {
      ctx.fillStyle = house ? '#2a1f17' : '#2d2b26';
      ctx.fillRect(w.x, w.y, w.w, w.h);
      ctx.fillStyle = house ? '#4a382a' : '#4a4639';
      ctx.fillRect(w.x, w.y, w.w, Math.min(5, w.h));
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.lineWidth = 2;
      ctx.strokeRect(w.x, w.y, w.w, w.h);
    });
  }

  const COLORS = {
    rug: ['#5a2d2d', null], table: ['#6b4a2b', '#3b2816'], bed: ['#7b7a72', '#3b3a36'], wardrobe: ['#4b3220', '#1f140b'],
    couch: ['#3f4f5e', '#1e272f'], tv: ['#16181a', '#050505'], piano: ['#111', '#000'], stand: ['#5a4a32', '#2b2418'],
    fireplace: ['#3a3532', '#1b1917'], painting: ['#6a5a2a', '#2a2210'], cabinet: ['#5d4128', '#2b1d10'], fridge: ['#aeb4b6', '#575c5e'],
    drawer: ['#6a5036', '#2b2014'], counter: ['#6f6f6a', '#303030'], stove: ['#22262a', '#0c0e10'], phone: ['#e8e2c8', '#555'],
    fusebox: ['#585c60', '#202224'], crate: ['#7a5a32', '#3a2a14'], bowl: ['#b0b4b8', '#555'], dogbed: ['#6b3d3d', '#351c1c'],
    closet: ['#4a3626', '#20160d'], coat: ['#2d3a2a', '#141c12'], desk: ['#5a3f26', '#27190d'], safe: ['#26292c', '#0c0d0e'],
    stairs: ['#6e5a42', '#2e2418'], hatch: ['#4c3e2e', '#1b140c'], linen: ['#8f8a7e', '#3c3a33'], nightstand: ['#65482c', '#2a1c0f'],
    tub: ['#d8dcd8', '#6a6e6a'], toilet: ['#d8dcd8', '#6a6e6a'], sink: ['#d8dcd8', '#6a6e6a'], dresser: ['#5d4128', '#2b1d10'],
    puzzleshelf: ['#4a3322', '#1c1209'], bookcase: ['#4a3322', '#1c1209'], board: ['#a98859', '#4a3b24'], pole: ['#7a5a32', '#3a2a14'],
    hamper: ['#b8a878', '#6a5f40'], washer: ['#c8ccd0', '#6a6e72'], shelf: ['#4a3322', '#1c1209'], bench: ['#5d4128', '#2b1d10'],
    armchair: ['#5a3a3a', '#2a1a1a'], plant: ['#2f5a2f', '#1b351b'], chair: ['#5d4128', '#2b1d10'], gnome: ['#b83a3a', '#5a1a1a'],
    generator: ['#b8651f', '#4f2a08'], truck: ['#4e6a86', '#1f2e3d'], trap: ['#6a5a44', '#2a2218'], gate: ['#3b3b3b', '#151515'],
    doghouse: ['#6a4a2c', '#2b1d10'], scarecrow: ['#8a7a3a', '#3a3216'], bale: ['#a8903a', '#5a4a1a'], wood: ['#5a3d22', '#2a1c0f'],
    car: ['#6d6f72', '#2a2b2d'], barrel: ['#3d5a74', '#1b2a38'], gshelf: ['#4a3322', '#1c1209'], well: ['#6f6d68', '#2f2e2b'],
    basementdoor: ['#3a2a1c', '#140d07'], frontdoor: ['#4a3222', '#140d07'], studydoor: ['#4a3222', '#140d07'], backdoor: ['#3a3a3a', '#111'],
    'shed-door': ['#4a3a26', '#140d07'], door: ['#3a2a1c', '#140d07'], mirror: ['#8fb0c4', '#2a3a44'], flush: ['#c8ccd0', '#555'],
    rail: ['#5a4a38', '#241b12'], graffiti: ['#4a3a26', null], gascan: ['#b8321f', '#4f1008'], bottle: ['#4f8a52', '#1d3a20']
  };

  function drawThing(o, t) {
    if (o.enabled && !o.enabled() && !o.door && o.type !== 'trap') return;
    const c = COLORS[o.type];
    switch (o.type) {
      case 'tree': {
        ctx.fillStyle = '#2b1d12';
        ctx.beginPath(); ctx.arc(o.x + o.w / 2, o.y + o.h / 2, o.w * 0.12, 0, 7); ctx.fill();
        ctx.fillStyle = '#18331a';
        ctx.beginPath(); ctx.arc(o.x + o.w / 2, o.y + o.h / 2, o.w / 2, 0, 7); ctx.fill();
        ctx.fillStyle = '#21451f';
        ctx.beginPath(); ctx.arc(o.x + o.w / 2 - 6, o.y + o.h / 2 - 6, o.w / 2.6, 0, 7); ctx.fill();
        return;
      }
      case 'bush': {
        ctx.fillStyle = '#1b3a1d';
        [[0.3, 0.55, 0.32], [0.62, 0.5, 0.36], [0.5, 0.35, 0.3], [0.42, 0.65, 0.3]].forEach(b => { ctx.beginPath(); ctx.arc(o.x + o.w * b[0], o.y + o.h * b[1], o.h * b[2], 0, 7); ctx.fill(); });
        ctx.fillStyle = '#2a5a2a';
        ctx.beginPath(); ctx.arc(o.x + o.w * 0.5, o.y + o.h * 0.4, o.h * 0.25, 0, 7); ctx.fill();
        return;
      }
      case 'well': case 'barrel': {
        ctx.fillStyle = c[0]; ctx.beginPath(); ctx.arc(o.x + o.w / 2, o.y + o.h / 2, o.w / 2, 0, 7); ctx.fill();
        ctx.strokeStyle = c[1]; ctx.lineWidth = 4; ctx.stroke();
        ctx.fillStyle = '#050505'; ctx.beginPath(); ctx.arc(o.x + o.w / 2, o.y + o.h / 2, o.w / 2 - 14, 0, 7); ctx.fill();
        return;
      }
      case 'trap': {
        ctx.fillStyle = state.flags.trapOff ? '#4a3f30' : '#7a5a3a';
        ctx.beginPath(); ctx.arc(o.x + 40, o.y + 40, state.flags.trapOff ? 14 : 34, 0, 7); ctx.fill();
        ctx.strokeStyle = '#2a1a0a'; ctx.lineWidth = 4; ctx.stroke();
        if (!state.flags.trapOff) {
          ctx.fillStyle = '#c9c9c0';
          for (let i = 0; i < 10; i++) { const a = i / 10 * 6.28; ctx.beginPath(); ctx.moveTo(o.x + 40 + Math.cos(a) * 30, o.y + 40 + Math.sin(a) * 30); ctx.lineTo(o.x + 40 + Math.cos(a + 0.2) * 20, o.y + 40 + Math.sin(a + 0.2) * 20); ctx.lineTo(o.x + 40 + Math.cos(a + 0.4) * 30, o.y + 40 + Math.sin(a + 0.4) * 30); ctx.fill(); }
        }
        return;
      }
      case 'gate': {
        ctx.fillStyle = state.flags.gateOpen ? '#222' : '#3b3b3b';
        if (state.flags.gateOpen) { ctx.fillRect(o.x, o.y - 40, o.w, 40); ctx.fillRect(o.x, o.y + o.h, o.w, 40); } else {
          ctx.fillRect(o.x, o.y, o.w, o.h);
          ctx.strokeStyle = '#a0a09a'; ctx.lineWidth = 3;
          ctx.beginPath(); for (let i = 0; i < 6; i++) { ctx.moveTo(o.x - 4, o.y + 20 + i * 32); ctx.lineTo(o.x + o.w + 4, o.y + 20 + i * 32); } ctx.stroke();
          ctx.fillStyle = '#b0b020'; ctx.fillRect(o.x - 4, o.y + 96, 32, 12);
        }
        return;
      }
      case 'bed': {
        ctx.fillStyle = '#4a3a2a'; rr(o.x - 6, o.y - 6, o.w + 12, o.h + 12, 8); ctx.fill();
        ctx.fillStyle = state.flags.sheet1 ? '#555' : '#8f8d82'; rr(o.x, o.y, o.w, o.h, 8); ctx.fill();
        ctx.fillStyle = '#c8c6bb'; rr(o.x + 14, o.y + 14, 70, 44, 8); rr(o.x + 116, o.y + 14, 70, 44, 8); ctx.fill();
        return;
      }
      case 'table': {
        ctx.fillStyle = '#6b4a2b'; rr(o.x, o.y, o.w, o.h, 8); ctx.fill();
        ctx.fillStyle = '#7a5836'; rr(o.x + 6, o.y + 6, o.w - 12, o.h - 12, 6); ctx.fill();
        if (o.id === 'dining-table') { ctx.fillStyle = '#d8d2c0'; for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.arc(o.x + 90 + i * 120, o.y + 50, 14, 0, 7); ctx.fill(); } }
        return;
      }
      case 'piano': {
        ctx.fillStyle = '#0d0d0f'; rr(o.x, o.y, o.w, o.h, 8); ctx.fill();
        ctx.fillStyle = '#e8e4d8'; ctx.fillRect(o.x + 4, o.y + 20, 26, o.h - 40);
        ctx.fillStyle = '#111'; for (let i = 0; i < 9; i++) ctx.fillRect(o.x + 4, o.y + 30 + i * 22, 16, 11);
        return;
      }
      case 'truck': {
        ctx.fillStyle = '#1b1b1b'; rr(o.x, o.y + 10, o.w, o.h - 20, 10); ctx.fill();
        ctx.fillStyle = c[0]; rr(o.x + 4, o.y + 4, o.w - 8, o.h - 8, 14); ctx.fill();
        ctx.fillStyle = '#2a3a4a'; ctx.fillRect(o.x + 190, o.y + 14, 70, o.h - 28);
        ctx.fillStyle = '#3a526a'; ctx.fillRect(o.x + 8, o.y + 14, 160, o.h - 28);
        ctx.fillStyle = '#e0e0a0'; ctx.fillRect(o.x + o.w - 8, o.y + 14, 6, 18); ctx.fillRect(o.x + o.w - 8, o.y + o.h - 32, 6, 18);
        return;
      }
      case 'car': {
        ctx.fillStyle = '#3a3b3d'; rr(o.x, o.y, o.w, o.h, 14); ctx.fill();
        ctx.fillStyle = '#26282a'; rr(o.x + 50, o.y + 14, 100, o.h - 28, 8); ctx.fill();
        return;
      }
      case 'stairs': {
        for (let i = 0; i < 8; i++) { ctx.fillStyle = i % 2 ? '#6e5a42' : '#7c664c'; ctx.fillRect(o.x, o.y + i * (o.h / 8), o.w, o.h / 8 - 2); }
        ctx.fillStyle = '#e8d58a'; ctx.font = 'bold 20px monospace'; ctx.textAlign = 'center';
        ctx.fillText(L.id === 'ground' ? 'UP' : 'DOWN', o.x + o.w / 2, o.y + o.h / 2 + 7);
        return;
      }
      case 'hatch': {
        ctx.fillStyle = '#35291d'; ctx.fillRect(o.x, o.y, o.w, o.h);
        ctx.strokeStyle = '#8a6a3a'; ctx.lineWidth = 4; ctx.strokeRect(o.x + 4, o.y + 4, o.w - 8, o.h - 8);
        ctx.fillStyle = '#b09050'; ctx.beginPath(); ctx.arc(o.x + o.w / 2, o.y + o.h / 2, 8, 0, 7); ctx.fill();
        return;
      }
      case 'safe': {
        ctx.fillStyle = '#26292c'; ctx.fillRect(o.x, o.y, o.w, o.h);
        ctx.strokeStyle = '#111'; ctx.lineWidth = 4; ctx.strokeRect(o.x, o.y, o.w, o.h);
        ctx.fillStyle = state.done.safe ? '#111' : '#6c7176'; ctx.beginPath(); ctx.arc(o.x + o.w / 2, o.y + o.h / 2, 20, 0, 7); ctx.fill();
        return;
      }
      case 'fusebox': {
        ctx.fillStyle = '#585c60'; ctx.fillRect(o.x, o.y, o.w, o.h);
        ctx.fillStyle = '#d6c84a'; ctx.fillRect(o.x + 14, o.y + 14, 16, 30);
        ctx.fillStyle = '#c0392b'; ctx.fillRect(o.x + 46, o.y + 14, 16, 30);
        return;
      }
      case 'generator': {
        ctx.fillStyle = c[0]; rr(o.x, o.y, o.w, o.h, 6); ctx.fill();
        ctx.strokeStyle = c[1]; ctx.lineWidth = 4; ctx.stroke();
        ctx.fillStyle = '#222'; ctx.fillRect(o.x + 12, o.y + 12, 40, 20);
        ctx.fillStyle = state.flags.genOn ? '#5be06c' : '#8a2a2a'; ctx.beginPath(); ctx.arc(o.x + o.w - 20, o.y + 20, 7, 0, 7); ctx.fill();
        return;
      }
      case 'pole': {
        ctx.fillStyle = c[0]; ctx.fillRect(o.x + 10, o.y, 10, o.h);
        ctx.fillRect(o.x + 10, o.y, 24, 8);
        return;
      }
      case 'bottle': {
        ctx.fillStyle = c[0]; rr(o.x + 6, o.y + 10, o.w - 12, o.h - 10, 6); ctx.fill();
        ctx.fillRect(o.x + 10, o.y, o.w - 20, 14);
        ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fillRect(o.x + 9, o.y + 16, 4, 14);
        return;
      }
      case 'gnome': {
        ctx.fillStyle = '#e8c9a0'; ctx.beginPath(); ctx.arc(o.x + 22, o.y + 34, 12, 0, 7); ctx.fill();
        ctx.fillStyle = '#b83a3a'; ctx.beginPath(); ctx.moveTo(o.x + 6, o.y + 28); ctx.lineTo(o.x + 22, o.y - 4); ctx.lineTo(o.x + 38, o.y + 28); ctx.fill();
        ctx.fillStyle = '#eee'; ctx.beginPath(); ctx.ellipse(o.x + 22, o.y + 44, 12, 10, 0, 0, 7); ctx.fill();
        ctx.fillStyle = '#2a5ab8'; ctx.fillRect(o.x + 8, o.y + 46, 28, 10);
        return;
      }
      case 'scarecrow': {
        ctx.fillStyle = '#3a2a18'; ctx.fillRect(o.x + 26, o.y, 8, o.h);
        ctx.fillStyle = '#8a3a2a'; ctx.fillRect(o.x, o.y + 20, o.w, 14);
        ctx.fillStyle = '#c8a860'; ctx.beginPath(); ctx.arc(o.x + 30, o.y + 10, 12, 0, 7); ctx.fill();
        return;
      }
      case 'graffiti': {
        ctx.fillStyle = '#d8d4a0'; ctx.font = 'italic 14px monospace'; ctx.textAlign = 'left';
        ctx.fillText('nick waz here', o.x + 6, o.y + 16);
        return;
      }
      case 'door': case 'frontdoor': case 'studydoor': case 'backdoor': case 'shed-door': case 'basementdoor': {
        const open = (o.id === 'studydoor' && state.flags.studyOpen) || (o.id === 'backdoor' && state.flags.backOpen) || (o.id === 'shed-door' && state.flags.shedOpen);
        if (open) { ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.fillRect(o.x, o.y, o.w, o.h); return; }
        ctx.fillStyle = c[0]; ctx.fillRect(o.x, o.y, o.w, o.h);
        ctx.fillStyle = '#c9a54a'; ctx.beginPath(); ctx.arc(o.x + (o.w > o.h ? o.w - 14 : o.w / 2), o.y + (o.w > o.h ? o.h / 2 : o.h - 14), 4, 0, 7); ctx.fill();
        return;
      }
      case 'board': {
        ctx.fillStyle = c[0]; ctx.fillRect(o.x, o.y, o.w, o.h);
        ctx.strokeStyle = c[1]; ctx.lineWidth = 5; ctx.strokeRect(o.x, o.y, o.w, o.h);
        for (let i = 0; i < 5; i++) { ctx.fillStyle = '#e8e4d0'; ctx.fillRect(o.x + 20 + i * 72, o.y + 10, 40, 38); if (i < 4) { ctx.strokeStyle = '#c0392b'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(o.x + 22 + i * 72, o.y + 12); ctx.lineTo(o.x + 58 + i * 72, o.y + 46); ctx.stroke(); } }
        return;
      }
      case 'rail': {
        ctx.fillStyle = '#3a2d20'; ctx.fillRect(o.x + 50, o.y - 200, 30, o.h + 400);
        ctx.fillStyle = state.flags.ropeDropped ? '#d8d4c0' : 'rgba(0,0,0,0)';
        if (state.flags.ropeDropped) ctx.fillRect(o.x + 58, o.y + 80, 14, 100);
        return;
      }
      case 'plant': {
        ctx.fillStyle = '#5a3a22'; ctx.beginPath(); ctx.arc(o.x + o.w / 2, o.y + o.h / 2, o.w / 2, 0, 7); ctx.fill();
        ctx.fillStyle = '#2f6a2f'; for (let i = 0; i < 6; i++) { const a = i / 6 * 6.28; ctx.beginPath(); ctx.arc(o.x + o.w / 2 + Math.cos(a) * 14, o.y + o.h / 2 + Math.sin(a) * 14, 12, 0, 7); ctx.fill(); }
        return;
      }
      case 'rug': {
        ctx.fillStyle = 'rgba(110,40,40,0.55)'; rr(o.x, o.y, o.w, o.h, 14); ctx.fill();
        ctx.strokeStyle = 'rgba(210,170,90,0.45)'; ctx.lineWidth = 6; ctx.strokeRect(o.x + 14, o.y + 14, o.w - 28, o.h - 28);
        return;
      }
      default: break;
    }
    if (!c) return;
    ctx.fillStyle = c[0];
    rr(o.x, o.y, o.w, o.h, 6); ctx.fill();
    if (c[1]) { ctx.strokeStyle = c[1]; ctx.lineWidth = 3; ctx.stroke(); }
    if (o.type === 'couch') { ctx.fillStyle = 'rgba(255,255,255,0.1)'; ctx.fillRect(o.x + 10, o.y + 10, o.w - 20, 30); }
    if (o.type === 'tv') { ctx.fillStyle = state.c.tv ? 'rgba(120,160,200,0.45)' : '#0a0a0a'; ctx.fillRect(o.x + 8, o.y + 8, o.w - 16, o.h - 16); }
    if (o.type === 'fridge') { ctx.fillStyle = '#333'; ctx.fillRect(o.x + o.w - 14, o.y + 20, 5, 40); }
    if (o.type === 'wardrobe') { ctx.fillStyle = '#1f140b'; ctx.fillRect(o.x + o.w / 2 - 1, o.y, 2, o.h); }
    if (o.type === 'bowl') { ctx.fillStyle = state.flags.fed ? '#3a2a1a' : '#6a3a2a'; ctx.beginPath(); ctx.arc(o.x + o.w / 2, o.y + o.h / 2, 11, 0, 7); ctx.fill(); }
  }

  function drawPlayer() {
    if (hideSpot) return;
    const x = state.px;
    const y = state.py;
    const bob = Math.sin(walkAnim) * 1.6;
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.ellipse(0, 9, 16, 9, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#4a5a6b';
    ctx.beginPath(); ctx.ellipse(0, 2 + bob * 0.4, 15, 12, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#c9a283';
    ctx.beginPath(); ctx.arc(-13, 3 - bob, 4.5, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.arc(13, 3 + bob, 4.5, 0, 7); ctx.fill();
    const off = { up: [0, -3], down: [0, 3], left: [-3, 0], right: [3, 0] }[state.dir];
    ctx.fillStyle = '#c9a283';
    ctx.beginPath(); ctx.arc(off[0], off[1] - 5 + bob * 0.4, 10, 0, 7); ctx.fill();
    ctx.fillStyle = '#1f1a17';
    ctx.beginPath();
    if (state.dir === 'down') ctx.arc(0, -10 + bob * 0.4, 10, Math.PI * 1.05, Math.PI * 1.95);
    else if (state.dir === 'up') ctx.arc(0, -7 + bob * 0.4, 10, 0, Math.PI * 2);
    else ctx.arc(off[0] + (state.dir === 'left' ? 3 : -3), -6 + bob * 0.4, 10, 0, Math.PI * 2);
    ctx.fill();
    if (state.dir !== 'up') {
      ctx.fillStyle = '#2a1f1a';
      const ex = state.dir === 'down' ? [-4, 4] : [off[0] + (state.dir === 'left' ? -2 : 2)];
      ex.forEach(e => ctx.fillRect(e - 1, off[1] - 5 + bob * 0.4, 2, 3));
    }
    ctx.restore();
  }

  function drawMan() {
    if (!man.active || man.lvl !== state.level) return;
    const bob = Math.sin(man.anim) * 1.5;
    ctx.save();
    ctx.translate(man.x, man.y);
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.beginPath(); ctx.ellipse(0, 11, 20, 11, 0, 0, 7); ctx.fill();
    ctx.rotate(man.a);
    ctx.fillStyle = '#4b2323';                        // flannel shoulders
    ctx.beginPath(); ctx.ellipse(0, 0, 14, 22, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#2a1414';
    ctx.fillRect(-4, -20, 8, 40);
    ctx.fillStyle = '#c0987a';                        // hands
    ctx.beginPath(); ctx.arc(14 + bob, -18, 5, 0, 7); ctx.arc(14 - bob, 18, 5, 0, 7); ctx.fill();
    ctx.fillStyle = '#c0987a';
    ctx.beginPath(); ctx.arc(2, 0, 11, 0, 7); ctx.fill();
    ctx.fillStyle = '#151515';                        // cap
    ctx.beginPath(); ctx.arc(0, 0, 11.5, Math.PI * 0.6, Math.PI * 1.4, true); ctx.fill();
    ctx.fillRect(4, -9, 12, 18);
    ctx.restore();
    // exclamation
    if (man.state === 'chase' || man.state === 'hunt' || man.alert > 0.4) {
      ctx.fillStyle = man.state === 'chase' || man.alert >= 1 ? '#ff3b3b' : '#ffd23f';
      ctx.font = 'bold 34px Impact, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(man.state === 'chase' || man.alert >= 1 ? '!' : '?', man.x, man.y - 34);
    }
  }

  function drawDog() {
    if (!dog.active || dog.lvl !== state.level) return;
    const g = dog;
    const wag = Math.sin(g.anim * 2) * 0.5;
    ctx.save();
    ctx.translate(g.x, g.y);
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.beginPath(); ctx.ellipse(0, 8, 20, 9, 0, 0, 7); ctx.fill();
    ctx.rotate(g.state === 'nap' || g.state === 'eat' ? (g.state === 'eat' ? 0 : 0.4) : g.a);
    ctx.fillStyle = '#6d4a2c';
    ctx.beginPath(); ctx.ellipse(0, 0, 19, 10, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#7d5a38';
    ctx.beginPath(); ctx.arc(17, 0, 9, 0, 7); ctx.fill();
    ctx.fillStyle = '#3e2a18';
    ctx.beginPath(); ctx.ellipse(15, -8, 5, 3, 0.3, 0, 7); ctx.ellipse(15, 8, 5, 3, -0.3, 0, 7); ctx.fill();
    ctx.fillStyle = '#111';
    ctx.beginPath(); ctx.arc(25, 0, 3, 0, 7); ctx.fill();
    ctx.strokeStyle = '#6d4a2c'; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-18, 0); ctx.lineTo(-30, wag * 14); ctx.stroke();
    ctx.restore();
    if (g.state === 'bark') {
      ctx.fillStyle = '#ffd23f'; ctx.font = 'bold 20px monospace'; ctx.textAlign = 'center';
      ctx.fillText('WOOF!', g.x, g.y - 24 - Math.abs(Math.sin(g.anim)) * 5);
    }
  }

  function drawFx() {
    fx.forEach(f => {
      const p = f.t / f.dur;
      if (f.k === 'ring') {
        ctx.strokeStyle = `rgba(255,255,255,${(0.28 * (1 - p)).toFixed(2)})`;
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r * p, 0, 7); ctx.stroke();
      } else if (f.k === 'bottle') {
        const x = f.x0 + (f.x1 - f.x0) * p;
        const y = f.y0 + (f.y1 - f.y0) * p - Math.sin(p * Math.PI) * 30;
        ctx.save(); ctx.translate(x, y); ctx.rotate(p * 14);
        ctx.fillStyle = '#4f8a52'; ctx.fillRect(-4, -9, 8, 18); ctx.restore();
      }
    });
  }

  function hole(x, y, r, a) {
    const g = lctx.createRadialGradient(x, y, r * 0.12, x, y, r);
    g.addColorStop(0, `rgba(0,0,0,${a})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    lctx.fillStyle = g;
    lctx.beginPath();
    lctx.arc(x, y, r, 0, Math.PI * 2);
    lctx.fill();
  }

  function cone(x, y, ang, range, half, a) {
    const g = lctx.createRadialGradient(x, y, 10, x, y, range);
    g.addColorStop(0, `rgba(0,0,0,${a})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    lctx.fillStyle = g;
    lctx.beginPath();
    lctx.moveTo(x, y);
    lctx.arc(x, y, range, ang - half, ang + half);
    lctx.closePath();
    lctx.fill();
  }

  function drawLighting(t) {
    const vw = canvas.width;
    const vh = canvas.height;
    lctx.globalCompositeOperation = 'source-over';
    lctx.clearRect(0, 0, vw, vh);
    lctx.fillStyle = `rgba(0,0,6,${L.dark})`;
    lctx.fillRect(0, 0, vw, vh);
    lctx.globalCompositeOperation = 'destination-out';
    const px = state.px - camX;
    const py = state.py - camY;
    hole(px, py, 150, 0.95);
    if (flashOn) {
      const v = DIRV[state.dir];
      cone(px, py, Math.atan2(v[1], v[0]), 460, 0.55, 1);
      hole(px, py, 210, 1);
    }
    L.lights.forEach(l => { if (!l.if || l.if()) hole(l.x - camX, l.y - camY, l.r, l.a * (0.94 + Math.sin(t / 170 + l.x) * 0.03)); });
    if (man.active && man.lvl === state.level) {
      hole(man.x - camX, man.y - camY, 150, 0.7);
      cone(man.x - camX, man.y - camY, man.a, 360, 0.5, 0.55);
    }
    lctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(lightCanvas, 0, 0);
  }

  function draw(t) {
    const vw = canvas.width;
    const vh = canvas.height;
    camX = clamp(state.px - vw / 2, 0, Math.max(0, L.W - vw));
    camY = clamp(state.py - vh / 2, 0, Math.max(0, L.H - vh));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#030303';
    ctx.fillRect(0, 0, vw, vh);
    ctx.translate(-camX, -camY);
    drawFloors();
    L.props.filter(p => p.type === 'rug').forEach(p => drawThing(p, t));
    drawWalls();
    L.props.filter(p => p.type !== 'rug').forEach(p => drawThing(p, t));
    L.objs.forEach(o => drawThing(o, t));
    drawDog();
    drawMan();
    drawPlayer();
    drawFx();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawLighting(t);
    // the man's cone through the dark, so you can see where he is looking
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // =====================================================================
  //  The radar: a circle map in the corner
  // =====================================================================
  const radarC = $('radar-canvas');
  const rctx = radarC.getContext('2d');
  const RADAR_R = 760;
  let sweep = 0;
  const blips = [];

  function drawRadar(dt, now) {
    const S = radarC.width;
    const c = S / 2;
    const k = c / RADAR_R;
    const prev = sweep;
    sweep += dt * (Math.PI * 2 / (chased() ? 1.5 : 2.6));
    rctx.clearRect(0, 0, S, S);
    rctx.save();
    rctx.beginPath(); rctx.arc(c, c, c - 1, 0, 7); rctx.clip();
    rctx.fillStyle = 'rgba(6,24,14,0.92)';
    rctx.fillRect(0, 0, S, S);
    // rooms and walls near you
    rctx.translate(c - state.px * k, c - state.py * k);
    L.rooms.forEach(r => { rctx.fillStyle = r.name === (roomAt(state.px, state.py) || {}).name ? 'rgba(60,140,90,0.28)' : 'rgba(40,90,60,0.14)'; rctx.fillRect(r.x * k, r.y * k, r.w * k, r.h * k); });
    rctx.scale(1, 1);
    rctx.fillStyle = '#6fe39a';
    L.walls.forEach(w => rctx.fillRect(w.x * k, w.y * k, Math.max(1.5, w.w * k), Math.max(1.5, w.h * k)));
    rctx.fillStyle = '#d8c85a';
    L.objs.forEach(o => { if (o.door && isSolid(o)) rctx.fillRect(o.x * k, o.y * k, Math.max(2, o.w * k), Math.max(2, o.h * k)); });
    rctx.setTransform(1, 0, 0, 1, 0, 0);
    // blips appear when the sweep passes over someone
    [man, dog].forEach(e => {
      if (!e.active || e.lvl !== state.level) return;
      const dx = e.x - state.px;
      const dy = e.y - state.py;
      if (Math.hypot(dx, dy) > RADAR_R) return;
      const a = (Math.atan2(dy, dx) + Math.PI * 2) % (Math.PI * 2);
      const s0 = prev % (Math.PI * 2);
      const s1 = sweep % (Math.PI * 2);
      const hit = s1 >= s0 ? (a >= s0 && a <= s1) : (a >= s0 || a <= s1);
      if (hit) blips.push({ x: e.x, y: e.y, t: now, kind: e === man ? 'man' : 'dog' });
    });
    for (let i = blips.length - 1; i >= 0; i--) {
      const b = blips[i];
      const age = (now - b.t) / 1700;
      if (age >= 1) { blips.splice(i, 1); continue; }
      const bx = c + (b.x - state.px) * k;
      const by = c + (b.y - state.py) * k;
      rctx.fillStyle = `rgba(255,50,50,${(1 - age).toFixed(2)})`;
      rctx.beginPath(); rctx.arc(bx, by, (b.kind === 'man' ? 5 : 3.5) + age * 4, 0, 7); rctx.fill();
      rctx.strokeStyle = `rgba(255,90,90,${(0.6 * (1 - age)).toFixed(2)})`;
      rctx.beginPath(); rctx.arc(bx, by, 8 + age * 10, 0, 7); rctx.stroke();
    }
    // the sweep line
    const g = rctx.createConicGradient ? rctx.createConicGradient(sweep - 0.9, c, c) : null;
    if (g) {
      g.addColorStop(0, 'rgba(80,255,140,0)');
      g.addColorStop(0.14, 'rgba(80,255,140,0.28)');
      g.addColorStop(0.1401, 'rgba(80,255,140,0)');
      rctx.fillStyle = g;
      rctx.fillRect(0, 0, S, S);
    }
    rctx.strokeStyle = 'rgba(120,255,170,0.8)';
    rctx.lineWidth = 2;
    rctx.beginPath(); rctx.moveTo(c, c); rctx.lineTo(c + Math.cos(sweep) * c, c + Math.sin(sweep) * c); rctx.stroke();
    // you
    const v = DIRV[state.dir];
    rctx.fillStyle = '#ffd23f';
    rctx.save();
    rctx.translate(c, c);
    rctx.rotate(Math.atan2(v[1], v[0]));
    rctx.beginPath(); rctx.moveTo(9, 0); rctx.lineTo(-6, -6); rctx.lineTo(-3, 0); rctx.lineTo(-6, 6); rctx.closePath(); rctx.fill();
    rctx.restore();
    rctx.restore();
    const room = roomAt(state.px, state.py);
    $('radar-level').textContent = LEVEL_NAMES[state.level];
    $('radar-room').textContent = room ? room.name : '';
  }

  // =====================================================================
  //  Input and the game loop
  // =====================================================================
  const keys = { up: false, down: false, left: false, right: false, shift: false };
  const keyMap = { ArrowUp: 'up', w: 'up', ArrowDown: 'down', s: 'down', ArrowLeft: 'left', a: 'left', ArrowRight: 'right', d: 'right' };

  const busy = () => dlgActive || qteActive || !!panelOpen || cinema || !playing || dead;

  let target = null;

  function findTarget() {
    let best = null;
    let bestD = Infinity;
    for (const o of L.objs) {
      if (!o.act && !o.hide) continue;
      if (o.enabled && !o.enabled()) continue;
      const dx = Math.max(o.x - state.px, 0, state.px - (o.x + o.w));
      const dy = Math.max(o.y - state.py, 0, state.py - (o.y + o.h));
      const d = Math.hypot(dx, dy);
      if (d <= o.reach && d < bestD) { best = o; bestD = d; }
    }
    return best;
  }

  function interact() {
    if (hideSpot) { leaveHide(); return; }
    if (busy() || !target) return;
    audio.click();
    if (target.act) target.act();
    else if (target.hide) enterHide(target);
  }

  function openObjectives() { if (busy() || hideSpot) return; renderObjList(); openPanel('panel-obj'); }
  function openInfo() { if (busy() || hideSpot) return; renderInfo(); openPanel('panel-info'); }

  window.addEventListener('keydown', (e) => {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'Shift') { keys.shift = true; return; }

    if (qteActive) {
      if (qteHandler && (!e.repeat || qteHandler.allowRepeat)) { e.preventDefault(); qteHandler(e); }
      else if (k === ' ') e.preventDefault();
      return;
    }
    if (dead) return;
    if (dlgActive) {
      if (k === 'e' || k === 'Enter' || k === ' ') { e.preventDefault(); if (!e.repeat) advanceDialog(); }
      return;
    }
    if (panelOpen) {
      if (k === 'Escape' && !panelOpen.dataset.locked) closePanel();
      if (k === 'Enter' && panelOpen.id === 'panel-code') tryCode();
      if (panelOpen.id === 'panel-choice' && /^[1-9]$/.test(k)) { const b = $('choice-btns').children[Number(k) - 1]; if (b) b.click(); }
      if (panelOpen.id === 'panel-piano' && /^[1-4]$/.test(k)) pianoKey([0, 1, 2, 3][Number(k) - 1]);
      return;
    }
    if (cinema || !playing) return;
    if (hideSpot) {
      if ((k === 'e' || k === 'Enter' || k === ' ' || k === 'Escape') && !e.repeat) { e.preventDefault(); leaveHide(); }
      return;
    }
    if (keyMap[k]) { keys[keyMap[k]] = true; e.preventDefault(); }
    if ((k === 'e' || k === 'Enter' || k === ' ') && !e.repeat) { e.preventDefault(); interact(); }
    if (k === 'f' && !e.repeat) toggleFlash();
    if (k === 'q' && !e.repeat) throwBottle();
    if (k === 'i' && !e.repeat) openInfo();
    if (k === 'o' && !e.repeat) openObjectives();
  });

  window.addEventListener('keyup', (e) => {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'Shift') keys.shift = false;
    if (keyMap[k]) keys[keyMap[k]] = false;
  });

  window.addEventListener('blur', () => { keys.up = keys.down = keys.left = keys.right = keys.shift = false; });

  let stepTimer = 0;

  function update(dt) {
    state.playMs += dt * 1000;
    if (hideSpot) return;
    let dx = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    let dy = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
    if (dx || dy) {
      const len = Math.hypot(dx, dy);
      dx /= len;
      dy /= len;
      state.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    }
    const sp = (keys.shift ? SNEAK : WALK) * dt;
    const nx = state.px + dx * sp;
    if (!blocked(nx, state.py)) state.px = nx;
    const ny = state.py + dy * sp;
    if (!blocked(state.px, ny)) state.py = ny;
    if (dx || dy) {
      walkAnim += dt * (keys.shift ? 6 : 11);
      stepTimer -= dt;
      if (stepTimer <= 0) { footstep(); stepTimer = keys.shift ? 0.6 : 0.34; }
    }
    if (state.level === 'yard' && !state.flags.trapOff) {
      if (dist(state.px, state.py, 2940, 1080) < 34) trapStep();
    }
    updateFlash(dt);
  }

  function updatePrompt() {
    if (hideSpot) {
      $('prompt').classList.remove('show');
      target = null;
      return;
    }
    if (busy()) { target = null; $('prompt').classList.remove('show'); return; }
    target = findTarget();
    if (target) {
      $('prompt').textContent = 'E: ' + target.label();
      $('prompt').classList.add('show');
    } else {
      $('prompt').classList.remove('show');
    }
  }

  let last = performance.now();

  function frame(t) {
    const dt = Math.min(0.05, (t - last) / 1000);
    last = t;
    if (playing) {
      if (!busy()) { update(dt); updateEnemies(dt); }
      updatePrompt();
      drawRadar(dt, t);
    }
    if (L) draw(t);
    requestAnimationFrame(frame);
  }

  // =====================================================================
  //  Menu, panels and boot
  // =====================================================================
  function quitToMenu() {
    closePanel();
    cinema = true;
    audio.heartbeatOff();
    app.classList.add('glitch');
    audio.staticBurst();
    later(1300, () => { app.classList.remove('glitch'); app.classList.add('crt-off'); audio.crtOff(); });
    later(2200, () => { window.location.href = MENU_URL; });
  }

  $('obj-box').addEventListener('click', (e) => { e.currentTarget.blur(); openObjectives(); });
  $('btn-info').addEventListener('click', (e) => { e.currentTarget.blur(); openInfo(); });
  $('btn-menu').addEventListener('click', (e) => { e.currentTarget.blur(); if (busy() || hideSpot) return; openPanel('panel-menu'); });
  $('menu-no').addEventListener('click', closePanel);
  $('menu-yes').addEventListener('click', quitToMenu);
  $('code-ok').addEventListener('click', tryCode);
  $('hv-leave').addEventListener('click', () => leaveHide());
  document.querySelectorAll('.pk').forEach(b => b.addEventListener('click', () => pianoKey(Number(b.dataset.k))));
  $('d-retry').addEventListener('click', restoreCheckpoint);
  $('d-menu').addEventListener('click', () => { $('death').className = 'show over'; quitToMenu(); });
  $('end-menu').addEventListener('click', () => { window.location.href = MENU_URL; });

  function startGame(fresh) {
    levels.ground = buildGround();
    levels.upper = buildUpper();
    levels.yard = buildYard();
    if (fresh) state = freshState();
    L = levels[state.level];
    cinema = false;
    playing = true;
    renderHud();
    resetEnemies();
    if (fresh) saveCheckpoint(true);
    else cpSnap = JSON.stringify(state);
    $('hud').classList.add('on');
    audio.unlock(() => audio.ambient());
    document.addEventListener('pointerdown', () => audio.unlock(() => audio.ambient()), { once: true });
    later(14000, () => $('controls-hint').classList.add('fade'));
    $('arrive').classList.remove('on');
    if (fresh) {
      later(700, () => say([
        'The basement door clicks shut behind you. You are standing in a dim entrance hall, in a huge wooden house with no neighbours for miles.',
        YOU('Okay. A house. A big, quiet, creepy house. That is better than a basement.'),
        'Somewhere in here is the man who took you, and his dog. Watch the radar in the corner: red blips mean one of them is close. Hold SHIFT to sneak.'
      ]));
    }
  }

  function boot() {
    levels.ground = buildGround();
    levels.upper = buildUpper();
    levels.yard = buildYard();
    L = levels.ground;
    $('arrive').classList.add('on');
    const saved = loadSave();
    if (saved) {
      menu('Continue from your last checkpoint?', [
        { label: 'Continue', fn: () => { adopt(saved.snap); startGame(false); } },
        { label: 'New game', fn: () => { try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* blocked */ } startGame(true); } }
      ], false);
    } else {
      startGame(true);
    }
    requestAnimationFrame(frame);
  }

  if (DEV_BYPASS) window.__missing2 = { get state() { return state; }, levels, man, dog, restoreCheckpoint, saveCheckpoint, get L() { return L; }, goLevel, deathScene, enterHide, makeNoise, completeTask, get hideSpot() { return hideSpot; } };
  boot();
})();
