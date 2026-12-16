/* Don't Step on Thirteen — PewPlay original.
   Fly a little ship over a brass-and-teal star-chart grid, collect stars,
   and never sit on a tile whose row number plus column number adds up to
   13. The beacon numbers slide along every few seconds; dashed crosses
   preview where the next thirteens will land. Graphics and sounds are
   generated in code. Zero-bar HUD: mode panel top-left, big scoreboard
   top-centre, red fullscreen + pause/sound/end top-right (fullscreen also
   in the menu), energy bottom-centre, ghost BOOST/SHIELD on touch. */
(function () {
  'use strict';

  var COLS = 8, ROWS = 6;
  var MODES = {
    calm:    { label: 'Calm orbit', shift: 6.5, hull: 3, mult: 1,   speed: 3.4 },
    classic: { label: 'Classic',    shift: 5.0, hull: 1, mult: 1,   speed: 3.7 },
    rush:    { label: 'Rush',       shift: 3.8, hull: 1, mult: 1.5, speed: 4.1 }
  };
  var PREFIX = 'dont-step-on-thirteen:';
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function $(id) { return document.getElementById(id); }
  var canvas = $('game'), ctx = canvas.getContext('2d');
  var els = {
    play: $('play'), start: $('start'), overlay: $('overlay'), banner: $('banner'),
    stars: $('stat-stars'), score: $('stat-score'), best: $('stat-best'),
    level: $('stat-level'), hull: $('stat-hull'), energy: $('energy-bar'),
    record: $('record'), live: $('live'),
    ovTitle: $('ov-title'), ovText: $('ov-text'),
    ovPrimary: $('ov-primary'), ovSecondary: $('ov-secondary'), ovTertiary: $('ov-tertiary'),
    modeName: $('hud-mode-name'), btnPause: $('btn-pause'), btnEnd: $('btn-end'), btnFs: $('btn-fullscreen'),
    btnSound: $('btn-sound'), btnBoost: $('btn-boost'), btnShield: $('btn-shield')
  };

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(PREFIX + key);
      localStorage.setItem(PREFIX + key, value);
    } catch (e) { /* private mode */ }
    return null;
  }
  function bestOf(mode) { return parseInt(store('best-' + mode) || '0', 10) || 0; }

  /* ---------- sound (synthesised, no files) ---------- */
  var audio = null, muted = store('muted') === '1';
  function ensureAudio() {
    if (!audio) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audio = new AC();
    }
    if (audio && audio.state === 'suspended') audio.resume();
  }
  function tone(freq, dur, type, vol, slideTo, delay) {
    if (!audio || muted) return;
    var t = audio.currentTime + (delay || 0);
    var o = audio.createOscillator(), g = audio.createGain();
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t + dur);
    g.gain.setValueAtTime(vol || 0.12, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(audio.destination);
    o.start(t); o.stop(t + dur + 0.02);
  }
  function noiseBurst(dur, vol) {
    if (!audio || muted) return;
    var n = Math.floor(audio.sampleRate * dur);
    var buf = audio.createBuffer(1, n, audio.sampleRate);
    var d = buf.getChannelData(0);
    for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    var src = audio.createBufferSource(); src.buffer = buf;
    var g = audio.createGain(); g.gain.value = vol;
    var f = audio.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900;
    src.connect(f); f.connect(g); g.connect(audio.destination); src.start();
  }
  var sfx = {
    star: function (chain) { var b = 660 * Math.pow(1.059, Math.min(chain, 12)); tone(b, 0.14, 'triangle', 0.14); tone(b * 1.5, 0.2, 'triangle', 0.1, null, 0.06); },
    nova: function () { [523, 659, 784, 1047].forEach(function (f, i) { tone(f, 0.22, 'triangle', 0.12, null, i * 0.07); }); },
    shift: function () { tone(220, 0.28, 'sawtooth', 0.045, 440); },
    warn: function () { tone(1180, 0.07, 'square', 0.035); },
    shieldOn: function () { tone(392, 0.18, 'sine', 0.09, 587); },
    hit: function () { noiseBurst(0.5, 0.3); tone(160, 0.5, 'sawtooth', 0.16, 40); },
    level: function () { [440, 554, 659, 880].forEach(function (f, i) { tone(f, 0.2, 'triangle', 0.11, null, i * 0.08); }); },
    over: function () { [392, 330, 262, 196].forEach(function (f, i) { tone(f, 0.3, 'triangle', 0.11, null, i * 0.16); }); }
  };

  /* ---------- state ---------- */
  var mode = store('mode');
  if (!MODES[mode]) mode = 'classic';
  var rng = Math.random;
  function seedRng(seed) {
    var s = (seed >>> 0) || 1;
    rng = function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }
  var G = null;          // game state, null on the start screen
  var running = false, paused = false, lastTs = 0, rafId = 0;
  var keys = {}, pointer = null, touchBoost = false, touchShield = false;
  var bannerTimer = 0;

  function randNum() { return 3 + Math.floor(rng() * 8); } // 3..10
  function hazards(colNums, rowNums) {
    var list = [];
    for (var r = 0; r < ROWS; r++) for (var c = 0; c < COLS; c++)
      if (colNums[c] + rowNums[r] === 13) list.push([c, r]);
    return list;
  }
  function freshNumbers() {
    for (var tries = 0; tries < 200; tries++) {
      var cols = [], rows = [], i;
      for (i = 0; i < COLS; i++) cols.push(randNum());
      for (i = 0; i < ROWS; i++) rows.push(randNum());
      var h = hazards(cols, rows).length;
      if (h >= 3 && h <= 9) return { cols: cols, rows: rows };
    }
    return { cols: [3, 4, 5, 6, 7, 8, 9, 10], rows: [3, 4, 5, 6, 7, 8] };
  }
  function shiftInterval() {
    return Math.max(2.3, MODES[mode].shift - (G.level - 1) * 0.22);
  }
  function nextArrays() {
    return {
      cols: G.colNums.slice(1).concat([G.nextCol]),
      rows: G.rowNums.slice(1).concat([G.nextRow])
    };
  }
  function cellSum(c, r) { return G.colNums[c] + G.rowNums[r]; }
  function shipCell() {
    return [Math.max(0, Math.min(COLS - 1, Math.floor(G.ship.x))),
            Math.max(0, Math.min(ROWS - 1, Math.floor(G.ship.y)))];
  }
  function spawnStar() {
    var sc = shipCell(), best = null, bestScore = -1;
    for (var tries = 0; tries < 80; tries++) {
      var c = Math.floor(rng() * COLS), r = Math.floor(rng() * ROWS);
      if (cellSum(c, r) === 13) continue;
      var dist = Math.abs(c - sc[0]) + Math.abs(r - sc[1]);
      if (dist < 2) continue;
      var score = dist + rng() * 3;
      if (score > bestScore) { bestScore = score; best = [c, r]; }
    }
    if (!best) { // fall back to any safe tile
      for (var r2 = 0; r2 < ROWS && !best; r2++)
        for (var c2 = 0; c2 < COLS; c2++)
          if (cellSum(c2, r2) !== 13 && !(c2 === sc[0] && r2 === sc[1])) { best = [c2, r2]; break; }
    }
    G.star = { c: best[0], r: best[1], nova: (G.stars + 1) % 5 === 0, born: G.time };
  }
  function announce(msg) { els.live.textContent = msg; }
  function banner(msg, ms) {
    els.banner.textContent = msg;
    els.banner.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () { els.banner.classList.remove('show'); }, ms || 1600);
  }

  function startGame(newMode, seed) {
    if (newMode && MODES[newMode]) mode = newMode;
    store('mode', mode);
    if (seed !== undefined) seedRng(seed); else rng = Math.random;
    var nums = freshNumbers();
    G = {
      colNums: nums.cols, rowNums: nums.rows,
      nextCol: randNum(), nextRow: randNum(),
      ship: { x: COLS / 2, y: ROWS / 2, vx: 0, vy: 0, angle: -Math.PI / 2 },
      star: null, stars: 0, score: 0, level: 1, chain: 0,
      hull: MODES[mode].hull, energy: 100, energyIdle: 0,
      shield: false, boosting: false,
      shiftIn: MODES[mode].shift, warned: false, grace: 1.2, invuln: 0,
      time: 0, over: false, particles: [], floaters: [], shake: 0, flash: 0
    };
    // never start the ship on a thirteen
    if (cellSum(shipCell()[0], shipCell()[1]) === 13) {
      outer: for (var r = 0; r < ROWS; r++) for (var c = 0; c < COLS; c++)
        if (cellSum(c, r) !== 13) { G.ship.x = c + 0.5; G.ship.y = r + 0.5; break outer; }
    }
    spawnStar();
    els.start.classList.add('hidden');
    els.overlay.classList.add('hidden');
    els.play.classList.remove('hidden');
    els.btnPause.classList.remove('hidden');
    els.btnEnd.classList.remove('hidden');
    paused = false; running = true;
    resize(); updateHud();
    announce(MODES[mode].label + ' started. Collect stars, avoid tiles that add up to thirteen.');
    banner('Grab the stars — dodge the 13s!', 1500);
    lastTs = 0;
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(frame);
  }

  function endGame(reason) {
    G.over = true; running = false;
    sfx.hit(); setTimeout(sfx.over, 350);
    var best = bestOf(mode), isRecord = G.score > best;
    if (isRecord) { store('best-' + mode, String(G.score)); best = G.score; }
    store('games', String((parseInt(store('games') || '0', 10) || 0) + 1));
    els.ovTitle.textContent = reason === 'quit' ? 'Flight ended' : 'Thirteen got you';
    els.ovText.textContent =
      (isRecord ? 'New record! ' : '') +
      'You collected ' + G.stars + (G.stars === 1 ? ' star' : ' stars') +
      ' and scored ' + G.score + ' on ' + MODES[mode].label +
      ' (level ' + G.level + '). Best: ' + best + '.';
    els.ovPrimary.textContent = 'Fly again';
    els.ovSecondary.textContent = 'Main menu';
    els.ovTertiary.classList.add('hidden');
    els.overlay.classList.remove('hidden');
    els.btnPause.classList.add('hidden');
    els.btnEnd.classList.add('hidden');
    els.ovPrimary.focus();
    announce('Game over. ' + els.ovText.textContent);
    updateHud();
  }

  function toMenu() {
    running = false; paused = false; G = null;
    els.overlay.classList.add('hidden');
    els.play.classList.add('hidden');
    els.btnPause.classList.add('hidden');
    els.btnEnd.classList.add('hidden');
    els.start.classList.remove('hidden');
    syncModeButtons(); updateRecord();
  }

  function setPaused(on) {
    if (!G || G.over) return;
    paused = on;
    if (on) {
      els.ovTitle.textContent = 'Paused';
      els.ovText.textContent = 'Stars ' + G.stars + ' · Score ' + G.score + ' · Level ' + G.level +
        ' · ' + MODES[mode].label + '. The numbers are holding still… for now.';
      els.ovPrimary.textContent = 'Resume';
      els.ovSecondary.textContent = 'Restart';
      els.ovTertiary.textContent = 'Main menu';
      els.ovTertiary.classList.remove('hidden');
      els.overlay.classList.remove('hidden');
      els.ovPrimary.focus();
    } else {
      els.overlay.classList.add('hidden');
      lastTs = 0;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(frame);
    }
  }

  /* ---------- simulation ---------- */
  function doShift() {
    var nxt = nextArrays();
    G.colNums = nxt.cols; G.rowNums = nxt.rows;
    G.nextCol = randNum(); G.nextRow = randNum();
    G.shiftIn = shiftInterval();
    G.warned = false;
    G.grace = Math.max(G.grace, 0.4); // a breath to escape a fresh thirteen
    sfx.shift();
    if (!reduced) G.flash = 0.25;
    // a star left sitting on a thirteen hops to safety
    if (G.star && cellSum(G.star.c, G.star.r) === 13) spawnStar();
  }

  function collectStar() {
    var star = G.star;
    var closeCall = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(function (d) {
      var c = star.c + d[0], r = star.r + d[1];
      return c >= 0 && c < COLS && r >= 0 && r < ROWS && cellSum(c, r) === 13;
    });
    G.stars++; G.chain++;
    var pts = Math.round((star.nova ? 300 : 100) * MODES[mode].mult);
    if (closeCall) pts += Math.round(50 * MODES[mode].mult);
    G.score += pts;
    G.energy = Math.min(100, G.energy + (star.nova ? 100 : 18));
    addFloater(star.c + 0.5, star.r + 0.5, '+' + pts + (closeCall ? ' close call!' : ''), star.nova ? '#ffd166' : '#fff6e3');
    burst(star.c + 0.5, star.r + 0.5, star.nova ? '#ffd166' : '#ffe9a8', star.nova ? 26 : 14);
    if (star.nova) sfx.nova(); else sfx.star(G.chain);
    announce('Star ' + G.stars + ' collected, score ' + G.score + (closeCall ? ', close call bonus' : '') + '.');
    if (G.stars % 5 === 0) {
      G.level++;
      banner('Level ' + G.level + ' — numbers slide faster!', 1700);
      sfx.level();
      announce('Level ' + G.level + '. The numbers slide faster now.');
    }
    spawnStar();
    updateHud();
  }

  function hitThirteen() {
    G.hull--; G.chain = 0;
    burst(G.ship.x, G.ship.y, '#ff5a4e', 30);
    if (!reduced) G.shake = 0.45;
    updateHud();
    if (G.hull <= 0) { endGame('thirteen'); return; }
    sfx.hit();
    banner('Thirteen! Hull ' + G.hull + ' left', 1500);
    announce('You stepped on thirteen. Hull ' + G.hull + ' remaining.');
    // tow the ship to the nearest safe tile centre, briefly untouchable
    var sc = shipCell(), best = null, bestD = 1e9;
    for (var r = 0; r < ROWS; r++) for (var c = 0; c < COLS; c++) {
      if (cellSum(c, r) === 13) continue;
      var d = Math.abs(c - sc[0]) + Math.abs(r - sc[1]);
      if (d < bestD) { bestD = d; best = [c, r]; }
    }
    if (best) { G.ship.x = best[0] + 0.5; G.ship.y = best[1] + 0.5; G.ship.vx = 0; G.ship.vy = 0; }
    G.invuln = 2; G.energy = Math.max(G.energy, 50);
  }

  function burst(x, y, color, n) {
    if (reduced) n = Math.ceil(n / 3);
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI * 2, sp = 0.8 + Math.random() * 2.4;
      G.particles.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.7, color: color });
    }
  }
  function addFloater(x, y, text, color) {
    G.floaters.push({ x: x, y: y, text: text, color: color, life: 1.1 });
  }

  function step(dt) {
    G.time += dt;
    if (G.grace > 0) G.grace -= dt;
    if (G.invuln > 0) G.invuln -= dt;
    if (G.shake > 0) G.shake -= dt;
    if (G.flash > 0) G.flash -= dt;

    /* shift clock */
    G.shiftIn -= dt;
    if (G.shiftIn <= 1 && !G.warned) { G.warned = true; sfx.warn(); }
    if (G.shiftIn <= 0) doShift();

    /* input direction */
    var ix = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    var iy = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
    var wantBoost = keys.boost || touchBoost;
    var wantShield = keys.shield || touchShield;
    var wasShield = G.shield;
    G.boosting = wantBoost && G.energy > 0;
    G.shield = wantShield && G.energy > 0;
    if (G.shield && !wasShield) sfx.shieldOn();
    if (G.boosting) { G.energy = Math.max(0, G.energy - 26 * dt); G.energyIdle = 0; }
    if (G.shield) { G.energy = Math.max(0, G.energy - 17 * dt); G.energyIdle = 0; }
    if (!G.boosting && !G.shield) {
      G.energyIdle += dt;
      if (G.energyIdle > 0.6) G.energy = Math.min(100, G.energy + 10 * dt);
    }
    els.btnBoost.classList.toggle('on', !!G.boosting);
    els.btnShield.classList.toggle('on', !!G.shield);

    var maxSpeed = MODES[mode].speed * (G.boosting ? 1.75 : 1);
    var ship = G.ship;
    if (pointer) {
      var dx = pointer.x - ship.x, dy = pointer.y - ship.y;
      var dist = Math.hypot(dx, dy);
      var desired = Math.min(maxSpeed, dist * 4.5);
      if (dist > 0.03) {
        ship.vx += ((dx / dist) * desired - ship.vx) * Math.min(1, dt * 10);
        ship.vy += ((dy / dist) * desired - ship.vy) * Math.min(1, dt * 10);
      } else { ship.vx *= Math.pow(0.001, dt); ship.vy *= Math.pow(0.001, dt); }
    } else if (ix || iy) {
      var len = Math.hypot(ix, iy);
      ship.vx += (ix / len) * 26 * dt;
      ship.vy += (iy / len) * 26 * dt;
      var sp = Math.hypot(ship.vx, ship.vy);
      if (sp > maxSpeed) { ship.vx *= maxSpeed / sp; ship.vy *= maxSpeed / sp; }
    } else {
      var damp = Math.pow(0.02, dt);
      ship.vx *= damp; ship.vy *= damp;
    }
    ship.x += ship.vx * dt;
    ship.y += ship.vy * dt;
    ship.x = Math.max(0.22, Math.min(COLS - 0.22, ship.x));
    ship.y = Math.max(0.22, Math.min(ROWS - 0.22, ship.y));
    if (Math.hypot(ship.vx, ship.vy) > 0.25)
      ship.angle = Math.atan2(ship.vy, ship.vx);
    if (G.boosting && !reduced && Math.random() < 0.7)
      G.particles.push({ x: ship.x - Math.cos(ship.angle) * 0.3, y: ship.y - Math.sin(ship.angle) * 0.3,
        vx: -ship.vx * 0.25, vy: -ship.vy * 0.25, life: 0.35, color: '#ffd166' });

    /* star pickup */
    if (G.star) {
      var sx = G.star.c + 0.5 - ship.x, sy = G.star.r + 0.5 - ship.y;
      if (sx * sx + sy * sy < 0.42 * 0.42) collectStar();
    }

    /* the thirteen check */
    var sc = shipCell();
    if (cellSum(sc[0], sc[1]) === 13 && !G.shield && G.grace <= 0 && G.invuln <= 0 && !G.over)
      hitThirteen();

    /* particles + floaters */
    G.particles = G.particles.filter(function (p) {
      p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt; return p.life > 0;
    });
    G.floaters = G.floaters.filter(function (f) {
      f.y -= dt * 0.55; f.life -= dt; return f.life > 0;
    });
    els.energy.style.transform = 'scaleX(' + (G.energy / 100) + ')';
  }

  /* ---------- rendering ---------- */
  var view = { w: 0, h: 0, cell: 40, ox: 0, oy: 0, beacon: 30 };
  function resize() {
    var rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    view.w = rect.width; view.h = rect.height;
    // grid plus a beacon strip on top and left, plus room for "next" chips,
    // kept clear of the mode panel / scoreboard above and the energy below
    var topInset = rect.width <= 640 ? 162 : (rect.height <= 520 ? 88 : 124);
    var botInset = rect.height <= 520 ? 60 : 84;
    var availH = Math.max(120, rect.height - topInset - botInset);
    var cell = Math.min((rect.width - 16) / (COLS + 1.35), availH / (ROWS + 0.85)); // + room for the incoming beacon
    view.cell = cell;
    view.beacon = cell * 0.72;
    // centre the whole span, incoming beacon included, so nothing clips
    var span = COLS * cell + view.beacon * 1.81;
    view.ox = Math.max(6, (rect.width - span) / 2) + view.beacon * 0.97;
    view.oy = topInset + (availH - (ROWS * cell + view.beacon)) / 2 + view.beacon;
  }
  function isDark() { return document.documentElement.getAttribute('data-theme') !== 'light'; }
  var HUES = [168, 196, 140, 38, 16, 210, 122, 52]; // teal, sky, green, gold, coral…
  function palette() {
    var hue = HUES[(G ? G.level - 1 : 0) % HUES.length];
    if (isDark()) return {
      bg0: 'hsl(' + hue + ',58%,8%)', bg1: 'hsl(' + hue + ',55%,16%)',
      tileA: 'hsl(' + hue + ',36%,21%)', tileB: 'hsl(' + hue + ',36%,25%)',
      line: 'hsla(' + hue + ',60%,80%,.14)', beacon: 'hsl(' + hue + ',42%,30%)',
      beaconText: '#fff6e3', sum: 'hsla(45,90%,88%,.4)'
    };
    return {
      bg0: 'hsl(' + hue + ',70%,92%)', bg1: 'hsl(' + hue + ',75%,86%)',
      tileA: 'hsl(' + hue + ',55%,84%)', tileB: 'hsl(' + hue + ',55%,79%)',
      line: 'hsla(' + hue + ',45%,35%,.18)', beacon: 'hsl(' + hue + ',48%,62%)',
      beaconText: '#ffffff', sum: 'hsla(' + hue + ',40%,25%,.4)'
    };
  }
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function drawStarShape(cx, cy, r, rot) {
    ctx.beginPath();
    for (var i = 0; i < 10; i++) {
      var rad = i % 2 === 0 ? r : r * 0.45;
      var a = rot + i * Math.PI / 5 - Math.PI / 2;
      var x = cx + Math.cos(a) * rad, y = cy + Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  /* fixed starfield (fractions of the screen) + a couple of constellations */
  var SKY = [];
  (function () {
    var seed = 20261216;
    function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
    for (var i = 0; i < 110; i++) SKY.push({ x: rnd(), y: rnd(), r: 0.7 + rnd() * 1.5, tw: rnd() * 6.28 });
  })();
  function drawSky() {
    var dark = isDark(), i, st;
    if (dark) { // aurora ribbons drifting over the chart
      for (i = 0; i < 2; i++) {
        ctx.beginPath();
        var baseY = view.h * (0.1 + i * 0.09), amp = view.h * 0.05;
        ctx.moveTo(-20, baseY + Math.sin(G.time * 0.24 + i * 2) * amp * 0.4);
        for (var x = 0; x <= view.w + 40; x += 40)
          ctx.lineTo(x, baseY + Math.sin(x / view.w * 4.2 + G.time * (reduced ? 0 : 0.24) + i * 2) * amp);
        ctx.lineTo(view.w + 20, -30); ctx.lineTo(-20, -30); ctx.closePath();
        ctx.fillStyle = i ? 'rgba(76,201,192,.07)' : 'rgba(120,230,190,.10)';
        ctx.fill();
      }
      // crescent moon, low on the left, clear of the grid on wide screens
      var mx = view.w * 0.055, my = view.h * 0.8, mr = Math.min(34, view.w * 0.035 + 10);
      ctx.beginPath(); ctx.arc(mx, my, mr, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,230,170,.9)'; ctx.fill();
      ctx.beginPath(); ctx.arc(mx + mr * 0.45, my - mr * 0.25, mr * 0.85, 0, Math.PI * 2);
      ctx.fillStyle = palBg(); ctx.fill();
    }
    for (i = 0; i < SKY.length; i++) {
      st = SKY[i];
      var a = dark ? 0.35 + 0.4 * (0.5 + 0.5 * Math.sin(G.time * 1.4 + st.tw)) : 0.18;
      ctx.beginPath();
      ctx.arc(st.x * view.w, st.y * view.h, st.r, 0, Math.PI * 2);
      ctx.fillStyle = dark ? 'rgba(255,246,227,' + a.toFixed(3) + ')' : 'rgba(23,58,51,' + a + ')';
      ctx.fill();
    }
    if (dark) { // one faint constellation, top-right of the chart
      var pts = [[0.86, 0.3], [0.9, 0.38], [0.93, 0.33], [0.955, 0.42], [0.975, 0.36]];
      ctx.beginPath();
      pts.forEach(function (q, j) {
        if (j === 0) ctx.moveTo(q[0] * view.w, q[1] * view.h);
        else ctx.lineTo(q[0] * view.w, q[1] * view.h);
      });
      ctx.strokeStyle = 'rgba(255,209,102,.28)'; ctx.lineWidth = 1; ctx.stroke();
      pts.forEach(function (q) {
        ctx.beginPath(); ctx.arc(q[0] * view.w, q[1] * view.h, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,209,102,.85)'; ctx.fill();
      });
    }
  }
  function palBg() { return palette().bg0; }

  function draw() {
    if (!G) return;
    var pal = palette(), cell = view.cell, ox = view.ox, oy = view.oy;
    var grad = ctx.createLinearGradient(0, 0, 0, view.h);
    grad.addColorStop(0, pal.bg1); grad.addColorStop(1, pal.bg0);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, view.w, view.h);
    drawSky();

    ctx.save();
    if (G.shake > 0) {
      var m = G.shake * 14;
      ctx.translate((Math.random() - 0.5) * m, (Math.random() - 0.5) * m);
    }

    var preview = G.shiftIn <= 1.25 && !G.over;
    var nxt = preview ? nextArrays() : null;
    var c, r, x, y;

    /* tiles */
    for (r = 0; r < ROWS; r++) for (c = 0; c < COLS; c++) {
      x = ox + c * cell; y = oy + r * cell;
      var sum = cellSum(c, r), hazard = sum === 13;
      ctx.fillStyle = hazard ? '#c93a30' : ((c + r) % 2 ? pal.tileA : pal.tileB);
      roundRect(x + 2, y + 2, cell - 4, cell - 4, Math.min(10, cell * 0.16));
      ctx.fill();
      if (!hazard && cell > 34) { // engraved inner edge, like a chart plaque
        ctx.strokeStyle = pal.line; ctx.lineWidth = 1;
        roundRect(x + cell * 0.09, y + cell * 0.09, cell * 0.82, cell * 0.82, Math.min(7, cell * 0.11));
        ctx.stroke();
      }
      if (hazard) {
        var pulse = reduced ? 0 : Math.sin(G.time * 6) * 0.08;
        ctx.strokeStyle = 'rgba(255,244,236,' + (0.85 + pulse) + ')';
        ctx.lineWidth = Math.max(2.5, cell * 0.055);
        ctx.lineCap = 'round';
        var p = cell * 0.26;
        ctx.beginPath();
        ctx.moveTo(x + p, y + p); ctx.lineTo(x + cell - p, y + cell - p);
        ctx.moveTo(x + cell - p, y + p); ctx.lineTo(x + p, y + cell - p);
        ctx.stroke();
      } else if (preview && nxt.cols[c] + nxt.rows[r] === 13) {
        ctx.strokeStyle = isDark() ? 'rgba(255,150,140,.95)' : 'rgba(180,40,30,.95)';
        ctx.lineWidth = Math.max(2, cell * 0.045);
        ctx.setLineDash([cell * 0.14, cell * 0.1]);
        ctx.lineCap = 'round';
        var p2 = cell * 0.28;
        ctx.beginPath();
        ctx.moveTo(x + p2, y + p2); ctx.lineTo(x + cell - p2, y + cell - p2);
        ctx.moveTo(x + cell - p2, y + p2); ctx.lineTo(x + p2, y + cell - p2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      /* faint sum in the corner: the maths is always readable */
      ctx.fillStyle = hazard ? 'rgba(255,244,236,.9)' : pal.sum;
      ctx.font = '700 ' + Math.max(10, cell * 0.21) + 'px system-ui, sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(String(sum), x + cell * 0.09, y + cell * 0.06);
    }

    /* star */
    if (G.star && !G.over) {
      var stx = ox + (G.star.c + 0.5) * cell, sty = oy + (G.star.r + 0.5) * cell;
      var bob = reduced ? 0 : Math.sin(G.time * 3.2) * cell * 0.05;
      var sr = cell * (G.star.nova ? 0.4 : 0.32);
      ctx.save();
      ctx.shadowColor = 'rgba(255,209,102,.85)';
      ctx.shadowBlur = cell * 0.35;
      ctx.fillStyle = G.star.nova ? '#ffb703' : '#ffd166';
      drawStarShape(stx, sty + bob, sr, reduced ? 0 : Math.sin(G.time * 1.6) * 0.18);
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = 'rgba(146,90,0,.55)';
      ctx.lineWidth = 1.5;
      drawStarShape(stx, sty + bob, sr, reduced ? 0 : Math.sin(G.time * 1.6) * 0.18);
      ctx.stroke();
    }

    /* beacons: column numbers on top, row numbers on the left */
    function beacon(cx, cy, value, danger, isNext) {
      var rad = view.beacon * 0.42;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fillStyle = danger ? '#c93a30' : pal.beacon;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,209,102,.75)'; ctx.lineWidth = 1.6; ctx.stroke();
      if (isNext) {
        ctx.strokeStyle = '#ffd166';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([5, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (danger) { // triangle marker: colour is never the only clue
        ctx.fillStyle = '#fff6e3';
        ctx.beginPath();
        ctx.moveTo(cx, cy - rad - 7);
        ctx.lineTo(cx - 6, cy - rad - 17);
        ctx.lineTo(cx + 6, cy - rad - 17);
        ctx.closePath(); ctx.fill();
      }
      ctx.fillStyle = pal.beaconText;
      ctx.font = '800 ' + Math.max(12, rad * 1.05) + 'px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(value), cx, cy + 1);
    }
    var colDanger = [], rowDanger = [];
    for (c = 0; c < COLS; c++) colDanger.push(G.rowNums.some(function (rv) { return rv + G.colNums[c] === 13; }));
    for (r = 0; r < ROWS; r++) rowDanger.push(G.colNums.some(function (cv) { return cv + G.rowNums[r] === 13; }));
    for (c = 0; c < COLS; c++)
      beacon(ox + (c + 0.5) * cell, oy - view.beacon * 0.55, G.colNums[c], colDanger[c], false);
    for (r = 0; r < ROWS; r++)
      beacon(ox - view.beacon * 0.55, oy + (r + 0.5) * cell, G.rowNums[r], rowDanger[r], false);
    /* incoming numbers, dashed gold: they roll in at the next shift */
    beacon(ox + COLS * cell + view.beacon * 0.42, oy - view.beacon * 0.55, G.nextCol, false, true);
    beacon(ox - view.beacon * 0.55, oy + ROWS * cell + view.beacon * 0.42, G.nextRow, false, true);

    /* shift countdown arc in the corner */
    var frac = Math.max(0, Math.min(1, G.shiftIn / shiftInterval()));
    var ccx = ox - view.beacon * 0.55, ccy = oy - view.beacon * 0.55, crad = view.beacon * 0.4;
    ctx.beginPath(); ctx.arc(ccx, ccy, crad, 0, Math.PI * 2);
    ctx.strokeStyle = pal.line; ctx.lineWidth = 4; ctx.stroke();
    ctx.beginPath();
    ctx.arc(ccx, ccy, crad, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
    ctx.strokeStyle = G.shiftIn <= 1.25 ? '#ff5a4e' : '#4cc9c0';
    ctx.lineCap = 'round'; ctx.stroke();
    ctx.fillStyle = isDark() ? '#fff6e3' : '#173a33';
    ctx.font = '800 ' + Math.max(10, crad * 0.95) + 'px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.ceil(G.shiftIn)), ccx, ccy + 1);

    /* particles */
    G.particles.forEach(function (p) {
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life * 1.6));
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(ox + p.x * cell, oy + p.y * cell, Math.max(2, cell * 0.05), 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1;

    /* ship */
    if (!G.over) {
      var shx = ox + G.ship.x * cell, shy = oy + G.ship.y * cell;
      var blink = G.invuln > 0 && !reduced && Math.floor(G.time * 10) % 2 === 0;
      ctx.save();
      ctx.translate(shx, shy);
      if (G.shield) {
        ctx.beginPath();
        ctx.arc(0, 0, cell * 0.46, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(76,201,192,.18)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(76,201,192,.9)';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
      ctx.rotate(G.ship.angle + Math.PI / 2);
      ctx.globalAlpha = blink ? 0.35 : 1;
      var s = cell * 0.34;
      ctx.beginPath(); // hull
      ctx.moveTo(0, -s);
      ctx.quadraticCurveTo(s * 0.72, -s * 0.1, s * 0.62, s * 0.78);
      ctx.quadraticCurveTo(0, s * 0.42, -s * 0.62, s * 0.78);
      ctx.quadraticCurveTo(-s * 0.72, -s * 0.1, 0, -s);
      ctx.closePath();
      ctx.fillStyle = '#4cc9c0';
      ctx.fill();
      ctx.strokeStyle = 'rgba(10,60,58,.5)';
      ctx.lineWidth = 1.5; ctx.stroke();
      ctx.beginPath(); // fins
      ctx.moveTo(-s * 0.55, s * 0.3); ctx.lineTo(-s * 1.05, s * 0.95); ctx.lineTo(-s * 0.3, s * 0.8);
      ctx.moveTo(s * 0.55, s * 0.3); ctx.lineTo(s * 1.05, s * 0.95); ctx.lineTo(s * 0.3, s * 0.8);
      ctx.closePath();
      ctx.fillStyle = '#ff8c42';
      ctx.fill();
      ctx.beginPath(); // window
      ctx.arc(0, -s * 0.22, s * 0.3, 0, Math.PI * 2);
      ctx.fillStyle = '#fff6e3'; ctx.fill();
      ctx.beginPath();
      ctx.arc(0, -s * 0.22, s * 0.17, 0, Math.PI * 2);
      ctx.fillStyle = '#173a33'; ctx.fill();
      ctx.restore();

      /* current-sum badge above the ship */
      var sc = shipCell(), cur = cellSum(sc[0], sc[1]);
      var label = String(cur);
      ctx.font = '800 ' + Math.max(12, cell * 0.26) + 'px system-ui, sans-serif';
      var tw = ctx.measureText(label).width + 16;
      var bx = Math.max(4, Math.min(view.w - tw - 4, shx - tw / 2));
      var by = Math.max(4, shy - cell * 0.85);
      ctx.fillStyle = cur === 13 ? '#c93a30' : (cur === 12 || cur === 14) ? '#e08a00' : (isDark() ? 'rgba(7,44,38,.88)' : 'rgba(255,246,227,.92)');
      roundRect(bx, by, tw, Math.max(20, cell * 0.38), Math.max(20, cell * 0.38) / 2);
      ctx.fill();
      ctx.fillStyle = cur === 12 || cur === 13 || cur === 14 ? '#fff' : (isDark() ? '#fff6e3' : '#173a33');
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + tw / 2, by + Math.max(20, cell * 0.38) / 2 + 1);
    }

    /* floaters */
    G.floaters.forEach(function (f) {
      ctx.globalAlpha = Math.max(0, Math.min(1, f.life));
      ctx.fillStyle = f.color;
      ctx.font = '800 ' + Math.max(14, cell * 0.3) + 'px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(f.text, ox + f.x * cell, oy + f.y * cell);
    });
    ctx.globalAlpha = 1;
    ctx.restore();

    if (G.flash > 0) {
      ctx.fillStyle = 'rgba(255,209,102,' + (G.flash * 0.35) + ')';
      ctx.fillRect(0, 0, view.w, view.h);
    }
  }

  function frame(ts) {
    if (!running || paused || !G) return;
    if (!lastTs) lastTs = ts;
    var dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;
    step(dt);
    draw();
    if (running && !paused) rafId = requestAnimationFrame(frame);
  }

  /* ---------- HUD / menu ---------- */
  function updateHud() {
    if (!G) return;
    els.modeName.textContent = MODES[mode].label;
    els.stars.textContent = G.stars;
    els.score.textContent = G.score;
    els.best.textContent = Math.max(bestOf(mode), G.score);
    els.level.textContent = G.level;
    els.hull.textContent = MODES[mode].hull > 1 ? '♥'.repeat(Math.max(0, G.hull)) + '♡'.repeat(MODES[mode].hull - Math.max(0, G.hull)) : '♥';
    els.hull.setAttribute('aria-label', 'Hull hearts: ' + Math.max(0, G.hull) + ' of ' + MODES[mode].hull);
    els.energy.style.transform = 'scaleX(' + (G.energy / 100) + ')';
    canvas.setAttribute('aria-label',
      'Number grid, level ' + G.level + ', ' + G.stars + ' stars collected. ' +
      hazards(G.colNums, G.rowNums).length + ' tiles currently add up to thirteen. ' +
      'Next shift in ' + Math.ceil(G.shiftIn) + ' seconds.');
  }
  function syncModeButtons() {
    document.querySelectorAll('[data-mode]').forEach(function (b) {
      var on = b.getAttribute('data-mode') === mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function updateRecord() {
    var parts = [];
    Object.keys(MODES).forEach(function (m) {
      var b = bestOf(m);
      if (b > 0) parts.push(MODES[m].label + ' best ' + b);
    });
    els.record.textContent = parts.length ? parts.join(' · ') : 'No flights yet — your best score will live here.';
  }
  function syncSound() {
    els.btnSound.setAttribute('aria-pressed', muted ? 'false' : 'true');
    els.btnSound.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
    els.btnSound.classList.toggle('muted', muted);
  }

  /* ---------- input ---------- */
  var KEYMAP = {
    ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
    a: 'left', d: 'right', w: 'up', s: 'down',
    A: 'left', D: 'right', W: 'up', S: 'down',
    ' ': 'boost', Shift: 'shield', c: 'shield', C: 'shield'
  };
  document.addEventListener('keydown', function (e) {
    if (e.key === 'm' || e.key === 'M') { muted = !muted; store('muted', muted ? '1' : '0'); syncSound(); return; }
    if (!G) {
      if (e.key === 'Enter' && !els.start.classList.contains('hidden')) { ensureAudio(); startGame(mode); }
      return;
    }
    if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
      if (e.key === 'Escape' && fsElement()) return; // Esc leaves fullscreen, no pause
      if (!G.over) setPaused(!paused);
      return;
    }
    if (G.over && e.key === 'Enter') { ensureAudio(); startGame(mode); return; }
    var k = KEYMAP[e.key];
    if (k) { keys[k] = true; e.preventDefault(); }
  });
  document.addEventListener('keyup', function (e) {
    var k = KEYMAP[e.key];
    if (k) keys[k] = false;
  });
  window.addEventListener('blur', function () { keys = {}; pointer = null; touchBoost = touchShield = false; });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && G && running && !paused && !G.over) setPaused(true);
  });

  function pointerPos(e) {
    var rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left - view.ox) / view.cell,
      y: (e.clientY - rect.top - view.oy) / view.cell
    };
  }
  canvas.addEventListener('pointerdown', function (e) {
    ensureAudio();
    if (!G || paused || G.over) return;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
    pointer = pointerPos(e);
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', function (e) {
    if (pointer) pointer = pointerPos(e);
  });
  ['pointerup', 'pointercancel'].forEach(function (ev) {
    canvas.addEventListener(ev, function () { pointer = null; });
  });
  function holdButton(el, set) {
    el.addEventListener('pointerdown', function (e) { ensureAudio(); set(true); e.preventDefault(); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
      el.addEventListener(ev, function () { set(false); });
    });
  }
  holdButton(els.btnBoost, function (v) { touchBoost = v; });
  holdButton(els.btnShield, function (v) { touchShield = v; });

  document.querySelectorAll('[data-mode]').forEach(function (b) {
    b.addEventListener('click', function () {
      mode = b.getAttribute('data-mode');
      store('mode', mode);
      syncModeButtons();
    });
  });
  $('btn-play').addEventListener('click', function () { ensureAudio(); startGame(mode); });
  $('btn-pause').addEventListener('click', function () { setPaused(true); });
  $('btn-end').addEventListener('click', function () { if (G && !G.over) endGame('quit'); });
  els.btnSound.addEventListener('click', function () {
    muted = !muted; store('muted', muted ? '1' : '0'); syncSound();
  });
  els.ovPrimary.addEventListener('click', function () {
    ensureAudio();
    if (paused) setPaused(false); else startGame(mode);
  });
  els.ovSecondary.addEventListener('click', function () {
    ensureAudio();
    if (paused) { paused = false; startGame(mode); } else toMenu();
  });
  els.ovTertiary.addEventListener('click', function () { toMenu(); });

  /* fullscreen: red button inside the game, also in the menu.
     Safari iPhone has no element fullscreen: button hidden.
     If the request is refused (iframe without allowfullscreen) it hides. */
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { els.btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) els.btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  els.btnFs.addEventListener('click', function () {
    ensureAudio();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { els.btnFs.classList.add('hidden'); });
    } catch (err) { els.btnFs.classList.add('hidden'); }
    els.btnFs.blur();
  });

  window.addEventListener('resize', function () { resize(); if (G && (paused || G.over)) draw(); });
  window.addEventListener('pewplay-theme', function () { if (G) draw(); });

  syncModeButtons(); updateRecord(); syncSound();

  /* hooks for automated checks and screenshot recipes */
  window.DontStepOnThirteen = {
    start: function (m, seed) { startGame(m || mode, seed); },
    state: function () {
      if (!G) return { screen: 'start', mode: mode };
      return {
        screen: G.over ? 'over' : (paused ? 'paused' : 'play'), mode: mode,
        stars: G.stars, score: G.score, level: G.level, hull: G.hull,
        energy: Math.round(G.energy), shield: G.shield, boosting: G.boosting,
        colNums: G.colNums.slice(), rowNums: G.rowNums.slice(),
        nextCol: G.nextCol, nextRow: G.nextRow,
        hazards: hazards(G.colNums, G.rowNums).length,
        ship: { x: +G.ship.x.toFixed(2), y: +G.ship.y.toFixed(2), cell: shipCell(), sum: cellSum(shipCell()[0], shipCell()[1]) },
        star: G.star ? { c: G.star.c, r: G.star.r, nova: G.star.nova } : null,
        shiftIn: +G.shiftIn.toFixed(2), over: G.over
      };
    },
    arrange: function () { // a tidy, photogenic mid-game board
      if (!G) startGame('classic', 20261214);
      G.colNums = [4, 6, 3, 7, 5, 8, 4, 6];
      G.rowNums = [5, 7, 4, 6, 3, 8];
      G.nextCol = 9; G.nextRow = 6;
      G.ship.x = 1.5; G.ship.y = 3.5; G.ship.vx = 0; G.ship.vy = 0; G.ship.angle = -0.5;
      G.star = { c: 6, r: 1, nova: false, born: G.time };
      G.stars = 7; G.score = 780; G.level = 2; G.energy = 72;
      G.shiftIn = 1.1; G.grace = 0; G.invuln = 0;
      updateHud(); draw();
    },
    setShip: function (c, r) { G.ship.x = c + 0.5; G.ship.y = r + 0.5; G.ship.vx = 0; G.ship.vy = 0; },
    setNumbers: function (cols, rows, nextCol, nextRow) {
      G.colNums = cols.slice(); G.rowNums = rows.slice();
      if (nextCol !== undefined) G.nextCol = nextCol;
      if (nextRow !== undefined) G.nextRow = nextRow;
      draw();
    },
    setStar: function (c, r, nova) { G.star = { c: c, r: r, nova: !!nova, born: G.time }; },
    setEnergy: function (v) { G.energy = v; },
    setShiftIn: function (v) { G.shiftIn = v; G.warned = v <= 1; },
    setGrace: function (v) { G.grace = v; },
    forceShift: function () { doShift(); updateHud(); draw(); },
    pause: function () { setPaused(true); }
  };
})();
