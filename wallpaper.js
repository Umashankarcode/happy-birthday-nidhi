(() => {
  const DATA = window.PORTRAIT_DATA;
  if (!DATA) {
    throw new Error('PORTRAIT_DATA missing. Ensure portrait-data.js loads before wallpaper.js.');
  }

  const canvas = document.getElementById('wallpaper');
  const ctx = canvas.getContext('2d', { alpha: false });

  const LETTERS = (DATA.letters || 'Nidhi').split('');
  const COLS = DATA.cols;
  const ROWS = DATA.rows;
  const GRID = DATA.grid;
  const EYES = DATA.eyes;
  const EARRINGS = DATA.earrings || [];

  // Optical ink compensation so slim 'i' keeps smooth photographic tone alongside 'N','d','h'.
  const GLYPH_BOOST = {
    N: 1.0,
    i: 1.15,
    d: 1.03,
    h: 1.05,
    n: 1.06,
  };

  // Precompute deterministic per-cell top-down falling rain & shimmer parameters.
  const totalCells = COLS * ROWS;
  const cellSeed = new Float32Array(totalCells);
  const cellStartPx = new Float32Array(totalCells);
  const cellDelay = new Float32Array(totalCells);
  const cellDuration = new Float32Array(totalCells);

  // Compute actual non-empty portrait silhouette bounds so mobile centering aligns the visible subject.
  let activeMinCol = COLS - 1;
  let activeMaxCol = 0;
  let activeMinRow = ROWS - 1;
  let activeMaxRow = 0;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (GRID[r * COLS + c] > 10) {
        if (c < activeMinCol) activeMinCol = c;
        if (c > activeMaxCol) activeMaxCol = c;
        if (r < activeMinRow) activeMinRow = r;
        if (r > activeMaxRow) activeMaxRow = r;
      }
    }
  }
  const activeCols = Math.max(1, activeMaxCol - activeMinCol + 1);
  const activeRows = Math.max(1, activeMaxRow - activeMinRow + 1);

  const faceCenterCol = (EYES.left.cx + EYES.right.cx) * 0.5;
  const colDelay = new Float32Array(COLS);

  function hash2D(c, r) {
    const x = Math.sin(c * 127.1 + r * 311.7) * 43758.5453123;
    return x - Math.floor(x);
  }

  for (let c = 0; c < COLS; c++) {
    colDelay[c] = hash2D(c, 13) * 0.45;
  }

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const idx = r * COLS + c;
      const h1 = hash2D(c, r);
      const h2 = hash2D(c + 37, r + 91);
      cellSeed[idx] = h1;
      // Start strictly above y=0 (top edge of viewport) regardless of portrait vertical offset.
      cellStartPx[idx] = -(18 + h2 * 190 + (ROWS - r) * 0.9);
      const rowWave = ((ROWS - r) / ROWS) * 0.42;
      cellDelay[idx] = colDelay[c] * 0.6 + rowWave + h1 * 0.32;
      cellDuration[idx] = 1.1 + h2 * 0.5 + (r / ROWS) * 0.48;
    }
  }

  // Ambient floating Nidhi sparkles in dark negative space.
  const motes = Array.from({ length: 34 }, (_, i) => ({
    x: hash2D(i, 3),
    y: hash2D(i, 19),
    speedY: 0.008 + hash2D(i, 7) * 0.014,
    drift: (hash2D(i, 11) - 0.5) * 0.01,
    alpha: 0.08 + hash2D(i, 23) * 0.22,
    char: LETTERS[i % LETTERS.length],
    size: 9 + Math.floor(hash2D(i, 29) * 5),
    phase: hash2D(i, 41) * Math.PI * 2,
  }));

  // Rising candle sparks (original warm ember colors).
  const candleSparks = Array.from({ length: 18 }, (_, i) => ({
    candleIdx: i % 5,
    age: hash2D(i, 53),
    life: 0.9 + hash2D(i, 61) * 0.9,
    vx: (hash2D(i, 73) - 0.5) * 14,
    vy: 18 + hash2D(i, 83) * 20,
  }));

  // Eye masks precomputed per grid cell for fast O(1) lookup inside eye sockets.
  const eyeCellMap = new Map();
  function buildEyeCellMap() {
    eyeCellMap.clear();
    for (const key of ['left', 'right']) {
      const eye = EYES[key];
      const padC = Math.ceil(eye.rx * 1.28) + 1;
      const padR = Math.ceil(eye.ry * 1.35) + 1;
      const c0 = Math.max(0, Math.floor(eye.cx - padC));
      const c1 = Math.min(COLS - 1, Math.ceil(eye.cx + padC));
      const r0 = Math.max(0, Math.floor(eye.cy - padR));
      const r1 = Math.min(ROWS - 1, Math.ceil(eye.cy + padR));

      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const dx = (c - eye.cx) / eye.rx;
          const dy = (r - eye.cy) / eye.ry;
          const ell = dx * dx + dy * dy;
          if (ell <= 1.28) {
            eyeCellMap.set(r * COLS + c, { eye, key, ell });
          }
        }
      }
    }
  }
  buildEyeCellMap();

  // Offscreen HiDPI glyph sprite atlas for zero-allocation 60fps portrait rendering.
  const ATLAS_CHARS = ['N', 'i', 'd', 'h', 'n'];
  const ATLAS_CHAR_INDEX = { N: 0, i: 1, d: 2, h: 3, n: 4 };
  let atlasCanvas = document.createElement('canvas');
  let atlasSlotCss = 16;
  let atlasSlotPx = 16;
  let atlasZoomTier = 1;

  function getZoomTier(zoom) {
    if (zoom <= 1.15) return 1;
    if (zoom <= 2.25) return 2;
    if (zoom <= 3.5) return 3;
    return 4;
  }

  function rebuildGlyphAtlas(baseFontPx, pixelRatio, zoomTier) {
    atlasZoomTier = zoomTier;
    const effectiveRatio = pixelRatio * zoomTier;
    atlasSlotPx = Math.max(8, Math.ceil(baseFontPx * 1.9 * effectiveRatio));
    atlasSlotCss = atlasSlotPx / effectiveRatio;
    atlasCanvas.width = ATLAS_CHARS.length * atlasSlotPx;
    atlasCanvas.height = 3 * atlasSlotPx;
    const actx = atlasCanvas.getContext('2d');
    actx.setTransform(effectiveRatio, 0, 0, effectiveRatio, 0, 0);
    actx.clearRect(0, 0, ATLAS_CHARS.length * atlasSlotCss, 3 * atlasSlotCss);
    actx.fillStyle = '#ffffff';
    actx.textAlign = 'center';
    actx.textBaseline = 'middle';

    const fonts = [
      `400 ${(baseFontPx * 0.94).toFixed(2)}px "Consolas", "Courier New", monospace`,
      `600 ${baseFontPx.toFixed(2)}px "Consolas", "Courier New", monospace`,
      `800 ${(baseFontPx * 1.05).toFixed(2)}px "Consolas", "Courier New", monospace`,
    ];

    for (let tier = 0; tier < 3; tier++) {
      actx.font = fonts[tier];
      for (let ci = 0; ci < ATLAS_CHARS.length; ci++) {
        actx.fillText(
          ATLAS_CHARS[ci],
          (ci + 0.5) * atlasSlotCss,
          (tier + 0.5) * atlasSlotCss
        );
      }
    }
  }
  // Monochrome ASCII Birthday Cake specification (5 candles with waving original-color flames).
  const CAKE_LINES = [
    '          ||     ||     ||     ||     ||          ',
    '          ||     ||     ||     ||     ||          ',
    '        .-""-----""-----""-----""-----""-.        ',
    '        |~*~*~*~*~*~*~*~*~*~*~*~*~*~*~*~*|        ',
    '        |  N  i  d  h  i  N  i  d  h  i  |        ',
    '      .-+--------------------------------+-.      ',
    '      |~*~*~*~*~*~*~*~*~*~*~*~*~*~*~*~*~*~*|      ',
    '      |  .:*~*:._.:*~*:._.:*~*:._.:*~*:.   |      ',
    '      |    N  i  d  h  i  N  i  d  h  i    |      ',
    '   .--+------------------------------------+--.   ',
    '   |==========================================|   ',
    '   `------------------------------------------\'   ',
  ];
  // True character-center column positions of the 5 `||` candles (indices 10-11, 17-18, 24-25, 31-32, 38-39).
  const CANDLE_COLS = [11.0, 18.0, 25.0, 32.0, 39.0];

  // Precompute per-character top-down falling timing for every ASCII character in the cake.
  const cakeCells = [];
  for (let row = 0; row < CAKE_LINES.length; row++) {
    const line = CAKE_LINES[row];
    for (let col = 0; col < line.length; col++) {
      const ch = line[col];
      if (ch === ' ') continue;
      const h1 = hash2D(col + 300, row + 700);
      const h2 = hash2D(col + 511, row + 217);
      const rowWave = ((CAKE_LINES.length - row) / CAKE_LINES.length) * 0.38;
      cakeCells.push({
        row,
        col,
        ch,
        startY: -(20 + h2 * 160 + (CAKE_LINES.length - row) * 6),
        delay: hash2D(col, 41) * 0.32 + rowWave + h1 * 0.25,
        duration: 1.05 + h2 * 0.45 + (row / CAKE_LINES.length) * 0.35,
        seed: h1,
      });
    }
  }

  // Camera zoom & pan state (initialized before computeLayout).
  const MIN_ZOOM = 0.55;
  const MAX_ZOOM = 6.0;
  let camZoom = 1.0;
  let camPanX = 0;
  let camPanY = 0;
  let targetZoom = 1.0;
  let targetPanX = 0;
  let targetPanY = 0;
  let animatingCamera = false;

  let vw = 0;
  let vh = 0;
  let dpr = 1;
  let layout = null;

  function computeLayout() {
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    const vvp = window.visualViewport;
    vw = Math.round(vvp ? vvp.width : (document.documentElement.clientWidth || window.innerWidth));
    vh = Math.round(vvp ? vvp.height : (document.documentElement.clientHeight || window.innerHeight));
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isWide = vw >= vh * 1.15;
    let cellSize, pBoxW, pBoxH, pOriginX, pOriginY;
    let stageCenterX, stageWidth, stageTop, titleScale, cakeFontSize;

    if (isWide) {
      // Desktop off-center framing: birthday cake & title on left, active portrait silhouette on right.
      const maxH = vh * 0.92;
      const maxW = vw * 0.50;
      cellSize = Math.min(maxW / activeCols, maxH / activeRows);
      pBoxW = cellSize * COLS;
      pBoxH = cellSize * ROWS;
      const activeW = activeCols * cellSize;
      const activeH = activeRows * cellSize;
      const rightMargin = Math.max(vw * 0.04, 24);
      pOriginX = vw - rightMargin - activeW - activeMinCol * cellSize;
      pOriginY = (vh - activeH) * 0.5 - activeMinRow * cellSize;

      const stageLeft = Math.max(24, vw * 0.035);
      const portraitVisualLeft = pOriginX + activeMinCol * cellSize;
      const stageRight = Math.max(stageLeft + 240, portraitVisualLeft - vw * 0.025);
      stageCenterX = (stageLeft + stageRight) * 0.5;
      stageWidth = stageRight - stageLeft;
      const stageMaxH = vh * 0.68;
      titleScale = Math.max(0.45, Math.min(1.18, Math.min(stageWidth / 420, stageMaxH / 340)));
      const cakeMaxH = Math.max(90, stageMaxH - 134 * titleScale);
      cakeFontSize = Math.max(6.2, Math.min(13.5, (stageWidth * 0.86) / 31, cakeMaxH / (CAKE_LINES.length * 1.18)));
      const stageTotalH = 132 * titleScale + CAKE_LINES.length * cakeFontSize * 1.18;
      stageTop = (vh - stageTotalH) * 0.46;
    } else {
      // Mobile / portrait layout: center the entire stack (Title + Cake + active Portrait) horizontally & vertically.
      stageWidth = Math.max(220, vw - 24);
      stageCenterX = vw * 0.5;
      const stageMaxH = Math.min(vh * 0.36, 290);
      titleScale = Math.max(0.42, Math.min(1.05, Math.min(stageWidth / 420, stageMaxH / 325)));
      const cakeMaxH = Math.max(78, stageMaxH - 134 * titleScale);
      cakeFontSize = Math.max(5.8, Math.min(12.2, (stageWidth * 0.88) / 31, cakeMaxH / (CAKE_LINES.length * 1.18)));
      const actualStageH = 132 * titleScale + CAKE_LINES.length * cakeFontSize * 1.18;

      const gapBetween = Math.max(14, Math.min(26, vh * 0.025));
      const maxPortH = Math.max(160, vh - actualStageH - gapBetween - 28);
      const maxPortW = vw * 0.90;
      cellSize = Math.min(maxPortW / activeCols, maxPortH / activeRows);
      pBoxW = cellSize * COLS;
      pBoxH = cellSize * ROWS;

      const activeW = activeCols * cellSize;
      const activeH = activeRows * cellSize;
      const totalStackH = actualStageH + gapBetween + activeH;
      const topMargin = Math.max(14, (vh - totalStackH) * 0.5);

      stageTop = topMargin;
      pOriginX = (vw - activeW) * 0.5 - activeMinCol * cellSize;
      pOriginY = topMargin + actualStageH + gapBetween - activeMinRow * cellSize;
    }

    const eyeMidX = pOriginX + faceCenterCol * cellSize;
    const eyeMidY = pOriginY + (EYES.left.cy + EYES.right.cy) * 0.5 * cellSize;

    const fontSize = Math.max(2.3, cellSize * 1.14);
    rebuildGlyphAtlas(fontSize, dpr, getZoomTier(camZoom));

    layout = {
      isWide,
      cellSize,
      pBoxW,
      pBoxH,
      pOriginX,
      pOriginY,
      eyeMidX,
      eyeMidY,
      stageCenterX,
      stageWidth,
      stageTop,
      titleScale,
      cakeFontSize,
      fontSize,
    };
  }

  window.addEventListener('resize', computeLayout);
  window.addEventListener('orientationchange', computeLayout);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', computeLayout);
  }
  computeLayout();

  const activePointers = new Map();
  let prevPinchDist = 0;
  let prevPinchMidX = 0;
  let prevPinchMidY = 0;
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  function clampCamera(z, px, py) {
    const clampedZ = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
    if (clampedZ <= 1.02) {
      return { z: clampedZ, px: 0, py: 0 };
    }
    const maxPanX = vw * 0.5 * (clampedZ - 0.85);
    const maxPanY = vh * 0.5 * (clampedZ - 0.85);
    return {
      z: clampedZ,
      px: Math.max(-maxPanX, Math.min(maxPanX, px)),
      py: Math.max(-maxPanY, Math.min(maxPanY, py)),
    };
  }

  function screenToWorld(sx, sy) {
    return {
      x: (sx - vw * 0.5 - camPanX) / camZoom + vw * 0.5,
      y: (sy - vh * 0.5 - camPanY) / camZoom + vh * 0.5,
    };
  }

  function zoomAroundPoint(nextZoom, anchorX, anchorY, nextAnchorX, nextAnchorY) {
    const worldPt = screenToWorld(anchorX, anchorY);
    const clampedZ = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
    const rawPanX = nextAnchorX - vw * 0.5 - (worldPt.x - vw * 0.5) * clampedZ;
    const rawPanY = nextAnchorY - vh * 0.5 - (worldPt.y - vh * 0.5) * clampedZ;
    const res = clampCamera(clampedZ, rawPanX, rawPanY);
    camZoom = res.z;
    camPanX = res.px;
    camPanY = res.py;
    animatingCamera = false;

    const neededTier = getZoomTier(camZoom);
    if (layout && neededTier !== atlasZoomTier) {
      rebuildGlyphAtlas(layout.fontSize, dpr, neededTier);
    }
  }

  // Interactive pointer + spring gaze + organic blink state.
  const pointer = {
    x: vw * 0.5,
    y: vh * 0.5,
    vx: 0,
    vy: 0,
    active: false,
    lastMoveAt: -10,
  };

  let gazeX = 0;
  let gazeY = 0;
  let earWind = 0;
  let earWindVel = 0;
  let flameWind = 0;
  let flameWindVel = 0;

  let blinkPhase = 0; // 0 = open, >0 = animating blink
  let nextBlinkTime = 2.4;
  let doubleBlinkQueued = false;

  function triggerBlink() {
    if (blinkPhase <= 0) {
      blinkPhase = 0.001;
    }
  }

  function handlePointerUpdate(clientX, clientY) {
    const world = screenToWorld(clientX, clientY);
    const dx = world.x - pointer.x;
    const dy = world.y - pointer.y;
    pointer.vx = dx;
    pointer.vy = dy;
    pointer.x = world.x;
    pointer.y = world.y;
    pointer.active = true;
    pointer.lastMoveAt = performance.now() * 0.001;

    // Gentle physical breeze impulse on earrings & candle flames when cursor/finger sweeps near them.
    if (layout) {
      for (const er of EARRINGS) {
        const ex = layout.pOriginX + er.pivotCol * layout.cellSize;
        const ey = layout.pOriginY + (er.pivotRow + 6) * layout.cellSize;
        const dist = Math.hypot(pointer.x - ex, pointer.y - ey);
        if (dist < layout.cellSize * 28) {
          earWindVel += Math.max(-0.22, Math.min(0.22, dx * 0.0022));
        }
      }
      const cakeY = layout.isWide
        ? vh * 0.56
        : layout.stageTop + 132 * layout.titleScale + 6 * layout.cakeFontSize * 1.18;
      if (Math.hypot(pointer.x - layout.stageCenterX, pointer.y - cakeY) < 170) {
        flameWindVel += Math.max(-0.9, Math.min(0.9, dx * 0.012));
      }
    }
  }

  function getPinchMetrics() {
    const pts = Array.from(activePointers.values());
    const dx = pts[1].x - pts[0].x;
    const dy = pts[1].y - pts[0].y;
    return {
      dist: Math.hypot(dx, dy),
      midX: (pts[0].x + pts[1].x) * 0.5,
      midY: (pts[0].y + pts[1].y) * 0.5,
    };
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (canvas.setPointerCapture) {
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {}
    }
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 2) {
      const m = getPinchMetrics();
      prevPinchDist = Math.max(10, m.dist);
      prevPinchMidX = m.midX;
      prevPinchMidY = m.midY;
      return;
    }

    if (activePointers.size === 1) {
      const nowMs = performance.now();
      if (nowMs - lastTapTime < 280 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 34) {
        // Double-tap / double-click resets zoom cleanly back to 1.0x centered.
        targetZoom = 1.0;
        targetPanX = 0;
        targetPanY = 0;
        animatingCamera = true;
        lastTapTime = 0;
      } else {
        lastTapTime = nowMs;
        lastTapX = e.clientX;
        lastTapY = e.clientY;
      }
      handlePointerUpdate(e.clientX, e.clientY);
      triggerBlink();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (activePointers.has(e.pointerId)) {
      const prev = activePointers.get(e.pointerId);
      const moveDx = e.clientX - prev.x;
      const moveDy = e.clientY - prev.y;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointers.size >= 2) {
        const m = getPinchMetrics();
        if (prevPinchDist > 8) {
          const scaleFactor = m.dist / prevPinchDist;
          zoomAroundPoint(camZoom * scaleFactor, prevPinchMidX, prevPinchMidY, m.midX, m.midY);
        }
        prevPinchDist = Math.max(10, m.dist);
        prevPinchMidX = m.midX;
        prevPinchMidY = m.midY;
        return;
      }

      if (activePointers.size === 1 && camZoom > 1.06) {
        // When zoomed in on mobile/touch, 1-finger drag pans smoothly across the zoomed portrait.
        const res = clampCamera(camZoom, camPanX + moveDx, camPanY + moveDy);
        camPanX = res.px;
        camPanY = res.py;
      }
    }
    handlePointerUpdate(e.clientX, e.clientY);
  });

  function releasePointer(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size === 2) {
      const m = getPinchMetrics();
      prevPinchDist = Math.max(10, m.dist);
      prevPinchMidX = m.midX;
      prevPinchMidY = m.midY;
    } else if (activePointers.size === 0 && e.pointerType !== 'mouse') {
      pointer.active = false;
    }
  }

  canvas.addEventListener('pointerup', releasePointer);
  canvas.addEventListener('pointercancel', releasePointer);
  canvas.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse') {
      pointer.active = false;
    }
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0018);
      zoomAroundPoint(camZoom * factor, e.clientX, e.clientY, e.clientX, e.clientY);
    },
    { passive: false }
  );

  function evaluateEyeCell(eye, c, r, ell, gX, gY, openFactor) {
    // Upper & lower eyelid vertical clipping when blinking.
    const arch = 1.0 - Math.min(1.0, ((c - eye.cx) / eye.rx) ** 2) * 0.65;
    const openHalfH = eye.ry * openFactor * arch;
    const lidLineY = eye.cy - openHalfH + (1.0 - openFactor) * eye.ry * 0.25;
    const lowerLidY = eye.cy + eye.ry * (0.35 + 0.65 * openFactor) * arch;

    if (r < lidLineY || r > lowerLidY || openFactor < 0.08) {
      // Eyelid closure with crisp dark eyelash line right at the lid edge.
      const distToCrease = Math.abs(r - (openFactor < 0.08 ? eye.cy + eye.ry * 0.2 : lidLineY));
      if (distToCrease < 0.68) {
        return 0.06;
      }
      return eye.eyelidTone * 0.88;
    }

    // Open eye: bright sclera + cursor-tracked dark iris, pupil & glossy catchlight.
    const effectiveShiftX = Math.max(eye.maxShiftX, eye.rx * 0.62);
    const effectiveShiftY = Math.max(eye.maxShiftY, eye.ry * 0.42);
    const irisCx = eye.cx + gX * effectiveShiftX;
    const irisCy = eye.cy + gY * effectiveShiftY;
    const dIris = Math.hypot(c - irisCx, (r - irisCy) * 1.02);

    // Subtle upper-lid shadow on top of sclera.
    const topShadow = Math.max(0.72, Math.min(1.0, (r - lidLineY) / (eye.ry * 0.55) + 0.55));
    let val = 0.94 * topShadow;

    if (dIris < eye.irisR * 1.06) {
      if (dIris < eye.irisR * 0.46) {
        val = 0.03; // Pupil
      } else if (dIris < eye.irisR * 0.90) {
        const ring = 0.14 + 0.06 * Math.sin(Math.atan2(r - irisCy, c - irisCx) * 10.0);
        val = ring; // Textured iris
      } else {
        val = 0.07; // Dark limbal ring
      }

      // Glossy white specular catchlight inside iris (upper-left).
      const glintDist = Math.hypot(
        c - (irisCx - eye.irisR * 0.28),
        r - (irisCy - eye.irisR * 0.30)
      );
      if (glintDist < eye.irisR * 0.30) {
        val = 1.0;
      }
    }

    // Feather smoothly into surrounding portrait skin at outer socket edge.
    if (ell > 0.86) {
      const t = Math.min(1.0, (ell - 0.86) / 0.42);
      const base = GRID[Math.round(r) * COLS + Math.round(c)] / 255.0;
      val = val * (1.0 - t) + base * t;
    }
    return val;
  }

  function drawWavingCandleFlame(x, y, scale, t, idx, windOffset) {
    // Authentic original candle flame palette: blue base, white-gold core, amber body, orange tip.
    const wave1 = Math.sin(t * 5.2 + idx * 1.37);
    const wave2 = Math.sin(t * 9.4 + idx * 2.51) * 0.45;
    const wave3 = Math.cos(t * 14.1 + idx * 0.89) * 0.2;
    const sway = (wave1 + wave2 + wave3) * (3.6 * scale) + windOffset * 12.0 * scale;
    const flickerH = (1.0 + 0.12 * Math.sin(t * 11.7 + idx * 1.9)) * 22 * scale;
    const flameW = 6.2 * scale;

    // 1. Warm real candle-light radial halo around the wick/flame.
    const glowR = 38 * scale * (0.95 + 0.08 * wave1);
    const glow = ctx.createRadialGradient(x + sway * 0.35, y - flickerH * 0.45, 1, x, y - flickerH * 0.35, glowR);
    glow.addColorStop(0.0, 'rgba(255, 205, 95, 0.36)');
    glow.addColorStop(0.35, 'rgba(255, 140, 36, 0.16)');
    glow.addColorStop(0.7, 'rgba(255, 80, 10, 0.05)');
    glow.addColorStop(1.0, 'rgba(255, 60, 0, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x + sway * 0.3, y - flickerH * 0.4, glowR, 0, Math.PI * 2);
    ctx.fill();

    // 2. Outer orange-amber waving teardrop flame.
    const tipX = x + sway;
    const tipY = y - flickerH;
    const outerGrad = ctx.createLinearGradient(x, y, tipX, tipY);
    outerGrad.addColorStop(0.0, 'rgba(130, 185, 255, 0.92)');
    outerGrad.addColorStop(0.18, 'rgba(255, 185, 55, 0.96)');
    outerGrad.addColorStop(0.65, 'rgba(255, 120, 22, 0.95)');
    outerGrad.addColorStop(1.0, 'rgba(255, 58, 0, 0.85)');

    ctx.fillStyle = outerGrad;
    ctx.beginPath();
    ctx.moveTo(x, y + 1.5 * scale);
    ctx.bezierCurveTo(
      x - flameW,
      y - flickerH * 0.25,
      x - flameW * 0.65 + sway * 0.55,
      y - flickerH * 0.72,
      tipX,
      tipY
    );
    ctx.bezierCurveTo(
      x + flameW * 0.65 + sway * 0.55,
      y - flickerH * 0.72,
      x + flameW,
      y - flickerH * 0.25,
      x,
      y + 1.5 * scale
    );
    ctx.fill();

    // 3. Incandescent white-yellow inner flame core.
    const innerH = flickerH * 0.56;
    const innerW = flameW * 0.48;
    const innerTipX = x + sway * 0.48;
    const innerGrad = ctx.createLinearGradient(x, y, innerTipX, y - innerH);
    innerGrad.addColorStop(0.0, 'rgba(255, 252, 235, 0.98)');
    innerGrad.addColorStop(0.65, 'rgba(255, 234, 140, 0.95)');
    innerGrad.addColorStop(1.0, 'rgba(255, 180, 50, 0.45)');

    ctx.fillStyle = innerGrad;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x - innerW, y - innerH * 0.3, innerTipX - innerW * 0.4, y - innerH * 0.8, innerTipX, y - innerH);
    ctx.bezierCurveTo(innerTipX + innerW * 0.4, y - innerH * 0.8, x + innerW, y - innerH * 0.3, x, y);
    ctx.fill();
  }

  function drawBirthdayStage(t, dt) {
    const cx = layout.stageCenterX;
    const titleScale = layout.titleScale;
    const baseY = layout.stageTop + 20 * titleScale;

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Title drops down smoothly together from above the top edge into place (preserving line order).
    const titleP = Math.max(0, Math.min(1, (t - 0.12) / 1.15));
    const easeT = 1 - (1 - titleP) ** 3;
    const dropOffset = (baseY + 120 * titleScale) * (1 - easeT);

    // Monochrome "Happy Birthday" header + bold glowing "Nidhi" (matching Reel's pure white/silver palette).
    const pulse = 0.94 + 0.06 * Math.sin(t * 1.8);
    ctx.shadowColor = 'rgba(255, 255, 255, 0.32)';
    ctx.shadowBlur = 16 * titleScale;

    if (titleP > 0.01) {
      ctx.font = `500 ${Math.round(22 * titleScale)}px "Georgia", "Times New Roman", serif`;
      ctx.fillStyle = `rgba(228, 228, 228, ${(0.88 * pulse * easeT).toFixed(3)})`;
      ctx.fillText('Happy Birthday', cx, baseY - dropOffset);

      ctx.font = `800 ${Math.round(48 * titleScale)}px "Trebuchet MS", "Segoe UI", sans-serif`;
      ctx.fillStyle = `rgba(255, 255, 255, ${(0.98 * pulse * easeT).toFixed(3)})`;
      ctx.fillText('Nidhi', cx, baseY + 42 * titleScale - dropOffset);

      // Subtle monochrome ornament bar.
      ctx.shadowBlur = 0;
      ctx.font = `500 ${Math.round(11 * titleScale)}px "Consolas", "Courier New", monospace`;
      ctx.fillStyle = `rgba(192, 192, 192, ${(0.55 * easeT).toFixed(3)})`;
      ctx.fillText('·  N  i  d  h  i  ·', cx, baseY + 74 * titleScale - dropOffset);
    } else {
      ctx.shadowBlur = 0;
    }

    // Monochrome ASCII Birthday Cake: every character falls down from the top and arranges into the cake.
    const cakeFontSize = layout.cakeFontSize;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `600 ${cakeFontSize}px "Consolas", "Courier New", monospace`;
    const charStep = ctx.measureText('M').width;
    const lineStep = cakeFontSize * 1.18;
    const cakeWidth = 50 * charStep;
    const cakeLeft = cx - cakeWidth * 0.5;
    const cakeTop = layout.stageTop + 132 * titleScale;

    for (let i = 0; i < cakeCells.length; i++) {
      const cell = cakeCells[i];
      const p = Math.max(0.0, Math.min(1.0, (t - cell.delay) / cell.duration));
      if (p <= 0.005) continue;
      const ease = 1.0 - (1.0 - p) ** 3;
      const targetX = cakeLeft + cell.col * charStep;
      const targetY = cakeTop + cell.row * lineStep;
      const curY = cell.startY + (targetY - cell.startY) * ease;
      if (curY < -lineStep * 2) continue;

      const rowAlpha = cell.row < 2 ? 0.92 : cell.row < 6 ? 0.85 : 0.72;
      const shimmer = 0.94 + 0.06 * Math.sin(t * 2.3 + cell.row * 0.7 + cell.col * 0.2);
      const alpha = rowAlpha * shimmer * Math.min(1.0, p * 1.5);
      const drawChar = p < 0.92 ? LETTERS[(cell.col + Math.floor(t * 10 + cell.seed * 5)) % LETTERS.length] : cell.ch;

      // Faint falling trail while cake glyphs drop from top.
      if (p < 0.92 && curY > 0) {
        ctx.fillStyle = `rgba(220, 220, 220, ${(alpha * (1.0 - p) * 0.42).toFixed(3)})`;
        ctx.fillText(LETTERS[(cell.col + 1) % LETTERS.length], targetX, curY - lineStep * 1.1);
      }

      ctx.fillStyle = `rgba(242, 242, 242, ${alpha.toFixed(3)})`;
      ctx.fillText(drawChar, targetX, curY);
    }

    // Ignite the 5 waving original-color candle flames smoothly once the candles land!
    const flameIgnite = Math.max(0.0, Math.min(1.0, (t - 1.55) / 0.55));
    const flameScale = Math.max(0.65, cakeFontSize / 11.5) * flameIgnite;
    const candlePositions = CANDLE_COLS.map((col, idx) => {
      const fx = cakeLeft + col * charStep;
      const fy = cakeTop - 2 * Math.max(0.65, cakeFontSize / 11.5);
      if (flameIgnite > 0.02) {
        drawWavingCandleFlame(fx, fy, flameScale, t, idx, flameWind);
      }
      return { fx, fy };
    });

    // Subtle rising warm ember sparks above the lit flames.
    if (flameIgnite > 0.4) {
      for (const sp of candleSparks) {
        sp.age += dt;
        if (sp.age >= sp.life) {
          sp.age = 0;
          sp.candleIdx = (sp.candleIdx + 1) % candlePositions.length;
        }
        const p = sp.age / sp.life;
        const anchor = candlePositions[sp.candleIdx];
        const sx = anchor.fx + (sp.vx + flameWind * 18) * sp.age + Math.sin(t * 6 + sp.candleIdx) * 3;
        const sy = anchor.fy - 18 * flameScale - sp.vy * sp.age;
        const sa = (1.0 - p) * (p < 0.2 ? p / 0.2 : 1.0) * 0.75 * flameIgnite;
        ctx.fillStyle = `rgba(255, 195, 85, ${sa.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max(0.8, 1.8 * (1.0 - p) * flameScale), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  let lastTime = performance.now() * 0.001;
  const startTime = lastTime;

  function render() {
    const now = performance.now() * 0.001;
    const dt = Math.min(0.05, Math.max(0.001, now - lastTime));
    lastTime = now;
    const t = now - startTime;

    // 1. Update damped cursor/touch gaze tracking (with gentle hands-free gaze when idle on mobile).
    const pointerIdle = !pointer.active || (now - pointer.lastMoveAt) > 3.5;
    const rawGx = !pointerIdle
      ? Math.tanh((pointer.x - layout.eyeMidX) / (vw * 0.28))
      : Math.sin(t * 0.55) * 0.28 + Math.sin(t * 1.15) * 0.08;
    const rawGy = !pointerIdle
      ? Math.tanh((pointer.y - layout.eyeMidY) / (vh * 0.30))
      : Math.cos(t * 0.42) * 0.16;
    const gazeEase = 1.0 - Math.exp(-dt * 11.0);
    gazeX += (rawGx - gazeX) * gazeEase;
    gazeY += (rawGy - gazeY) * gazeEase;

    // 2. Update organic eye blinking.
    if (blinkPhase <= 0 && t >= nextBlinkTime) {
      blinkPhase = 0.001;
    }
    let blinkAmount = 0;
    if (blinkPhase > 0) {
      blinkPhase += dt / 0.22; // ~220ms full blink
      if (blinkPhase >= 1.0) {
        blinkPhase = 0;
        if (!doubleBlinkQueued && Math.random() < 0.2) {
          doubleBlinkQueued = true;
          nextBlinkTime = t + 0.12;
        } else {
          doubleBlinkQueued = false;
          nextBlinkTime = t + 2.6 + Math.random() * 3.4;
        }
      } else {
        // Fast close (0..0.4), slight shut hold, smooth open (0.5..1.0).
        blinkAmount = blinkPhase < 0.42
          ? Math.sin((blinkPhase / 0.42) * (Math.PI * 0.5))
          : blinkPhase < 0.52
          ? 1.0
          : Math.cos(((blinkPhase - 0.52) / 0.48) * (Math.PI * 0.5));
      }
    }
    const openFactor = Math.max(0.0, 1.0 - blinkAmount);

    // 3. Spring-damped wind impulse for earrings & candle flames.
    earWindVel += (-earWind * 18.0 - earWindVel * 3.4) * dt;
    earWind += earWindVel * dt;
    flameWindVel += (-flameWind * 14.0 - flameWindVel * 4.5) * dt;
    flameWind += flameWindVel * dt;

    // Clear canvas to pure black (#000000).
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, vw, vh);

    // Smooth camera reset easing on double-tap/double-click.
    if (animatingCamera) {
      const camEase = 1.0 - Math.exp(-dt * 12.0);
      camZoom += (targetZoom - camZoom) * camEase;
      camPanX += (targetPanX - camPanX) * camEase;
      camPanY += (targetPanY - camPanY) * camEase;
      if (Math.abs(targetZoom - camZoom) < 0.004 && Math.abs(camPanX) < 0.5 && Math.abs(camPanY) < 0.5) {
        camZoom = targetZoom;
        camPanX = targetPanX;
        camPanY = targetPanY;
        animatingCamera = false;
      }
      const neededTier = getZoomTier(camZoom);
      if (neededTier !== atlasZoomTier) {
        rebuildGlyphAtlas(layout.fontSize, dpr, neededTier);
      }
    }

    ctx.save();
    ctx.translate(vw * 0.5 + camPanX, vh * 0.5 + camPanY);
    ctx.scale(camZoom, camZoom);
    ctx.translate(-vw * 0.5, -vh * 0.5);

    // Subtle floating monochrome Nidhi dust motes in background.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const m of motes) {
      m.y -= m.speedY * dt;
      m.x += m.drift * dt;
      if (m.y < -0.02) m.y = 1.02;
      if (m.x < -0.02) m.x = 1.02;
      if (m.x > 1.02) m.x = -0.02;
      const mx = m.x * vw;
      const my = m.y * vh;
      const pulse = 0.55 + 0.45 * Math.sin(t * 1.7 + m.phase);
      ctx.font = `400 ${m.size}px "Consolas", "Courier New", monospace`;
      ctx.fillStyle = `rgba(235, 235, 235, ${(m.alpha * pulse).toFixed(3)})`;
      ctx.fillText(m.char, mx, my);
    }

    // 4. Draw Happy Birthday Nidhi title + monochrome ASCII cake + waving original-color candle lights.
    drawBirthdayStage(t, dt);

    // 5. Render the Nidhi-letter portrait grid via pre-baked offscreen glyph atlas.
    const cs = layout.cellSize;
    const ox = layout.pOriginX;
    const oy = layout.pOriginY;
    const cursorGridX = (pointer.x - ox) / cs;
    const cursorGridY = (pointer.y - oy) / cs;
    const cursorFresh = pointer.active && (now - pointer.lastMoveAt) < 4.0;
    const breath = 1.0 + 0.03 * Math.sin(t * 1.45);
    const halfSlot = atlasSlotCss * 0.5;

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const idx = r * COLS + c;
        let val = GRID[idx] / 255.0;

        const eyeInfo = eyeCellMap.get(idx);
        if (eyeInfo) {
          val = evaluateEyeCell(eyeInfo.eye, c, r, eyeInfo.ell, gazeX, gazeY, openFactor);
        }

        if (val <= 0.028) continue;

        // Top-down falling Nidhi letter rain from above y=0, settling into exact portrait shading.
        const fallProgress = Math.max(0.0, Math.min(1.0, (t - cellDelay[idx]) / cellDuration[idx]));
        if (fallProgress <= 0.005) continue;

        // Smooth decelerating drop from strictly above viewport top down to target pixel Y.
        const easeDrop = 1.0 - (1.0 - fallProgress) ** 3;
        const targetY = oy + (r + 0.5) * cs;
        const startY = cellStartPx[idx];
        const drawY = startY + (targetY - startY) * easeDrop;
        if (drawY < -cs * 2) continue;

        // Subtle ambient living shimmer (stronger on hair/garments, gentle on sharp face highlights).
        const shimmerWave = Math.sin(c * 0.21 + r * 0.17 + t * 2.1 + cellSeed[idx] * 6.28);
        const isEyeCell = Boolean(eyeInfo);
        val = val * breath * (1.0 + (isEyeCell ? 0.015 : 0.065) * shimmerWave);

        // Keep ALL falling details (including dark hair, brows, contours) clearly visible while falling,
        // then smoothly settle into true portrait tone upon arrival.
        const fallingBoost = fallProgress < 0.96 ? (1.0 - easeDrop) * 0.44 : 0.0;
        const displayVal = Math.min(1.0, val + fallingBoost * (1.0 - val));

        // Cursor interactivity: gentle localized glow + kinetic repulsion ripple once settled.
        let dispX = 0;
        let dispY = 0;
        let finalVal = displayVal;
        if (cursorFresh && fallProgress > 0.85) {
          const cdx = c - cursorGridX;
          const cdy = r - cursorGridY;
          const dist2 = cdx * cdx + cdy * cdy;
          if (dist2 < 110.0) {
            const dist = Math.sqrt(dist2) + 0.001;
            const influence = 1.0 - dist / 10.5;
            const ripple = influence * influence;
            finalVal = Math.min(1.0, finalVal + ripple * 0.28);
            const push = ripple * 0.65 * cs;
            dispX += (cdx / dist) * push;
            dispY += (cdy / dist) * push;
          }
        }

        // Cycle letters subtly while falling; lock into deterministic "Nidhi" row pattern on arrival.
        const cycleShift = fallProgress < 0.96 ? Math.floor(t * 10 + cellSeed[idx] * 5) : 0;
        let ch = LETTERS[(c + r * 2 + cycleShift) % LETTERS.length];
        if (finalVal < 0.20 && ch === 'N') ch = 'n';

        const compensated = Math.min(1.0, finalVal * (GLYPH_BOOST[ch] || 1.0) * Math.min(1.0, fallProgress * 1.6));
        const weightTier = compensated > 0.72 ? 2 : compensated > 0.34 ? 1 : 0;
        const charIdx = ATLAS_CHAR_INDEX[ch] || 0;
        const drawX = ox + (c + 0.5) * cs + dispX;

        // Faint falling rain trail behind actively descending letters.
        if (fallProgress < 0.94 && drawY > 0) {
          const trailFade = (1.0 - fallProgress) * compensated;
          if (trailFade > 0.05) {
            const trailChar = LETTERS[(c + r * 2 + cycleShift + 1) % LETTERS.length];
            const tIdx = ATLAS_CHAR_INDEX[trailChar] || 0;
            ctx.globalAlpha = trailFade * 0.35;
            ctx.drawImage(
              atlasCanvas,
              tIdx * atlasSlotPx,
              weightTier * atlasSlotPx,
              atlasSlotPx,
              atlasSlotPx,
              drawX - halfSlot,
              drawY - cs * 1.45 - halfSlot,
              atlasSlotCss,
              atlasSlotCss
            );
          }
        }

        ctx.globalAlpha = compensated * (0.84 + 0.16 * compensated);
        ctx.drawImage(
          atlasCanvas,
          charIdx * atlasSlotPx,
          weightTier * atlasSlotPx,
          atlasSlotPx,
          atlasSlotPx,
          drawX - halfSlot,
          drawY + dispY - halfSlot,
          atlasSlotCss,
          atlasSlotCss
        );
      }
    }

    // 6. Render swaying earrings anchored at their earlobe pivots (falling from top in sync with head).
    for (let eIdx = 0; eIdx < EARRINGS.length; eIdx++) {
      const er = EARRINGS[eIdx];
      const baseSway = Math.sin(t * 2.1 + eIdx * 0.55) * 0.14 + Math.sin(t * 3.8 + eIdx) * 0.04;
      const angle = baseSway + earWind * (eIdx === 0 ? 0.65 : 0.45);
      const px = ox + er.pivotCol * cs;
      const py = oy + er.pivotRow * cs;

      for (const cell of er.cells) {
        const [ec, erow, evalLum] = cell;
        const eIdxCell = erow * COLS + ec;
        const fallP = Math.max(0.0, Math.min(1.0, (t - cellDelay[eIdxCell]) / cellDuration[eIdxCell]));
        if (fallP <= 0.005) continue;
        const easeDrop = 1.0 - (1.0 - fallP) ** 3;
        const targetCellY = oy + (erow + 0.5) * cs;
        const fallOffsetY = (cellStartPx[eIdxCell] - targetCellY) * (1.0 - easeDrop);

        const dx = (ec + 0.5) * cs - er.pivotCol * cs;
        const dy = (erow + 0.5) * cs - er.pivotRow * cs;
        // Progressive whip/wave down the length of hanging tiers.
        const tierFactor = Math.max(0.0, dy / (cs * 13.0));
        const localAngle = angle * (0.72 + 0.55 * tierFactor) * easeDrop;
        const cosA = Math.cos(localAngle);
        const sinA = Math.sin(localAngle);
        const rx = px + dx * cosA - dy * sinA;
        const ry = py + dx * sinA + dy * cosA + fallOffsetY;

        const ch = LETTERS[(ec + erow * 2) % LETTERS.length];
        const charIdx = ATLAS_CHAR_INDEX[ch] || 0;
        const sparkle = 0.92 + 0.08 * Math.sin(t * 3.8 + ec + erow);
        ctx.globalAlpha = Math.min(1.0, evalLum * sparkle * Math.min(1.0, fallP * 1.5));
        ctx.drawImage(
          atlasCanvas,
          charIdx * atlasSlotPx,
          2 * atlasSlotPx,
          atlasSlotPx,
          atlasSlotPx,
          rx - halfSlot,
          ry - halfSlot,
          atlasSlotCss,
          atlasSlotCss
        );
      }
    }
    ctx.globalAlpha = 1.0;
    ctx.restore();

    requestAnimationFrame(render);
  }

  requestAnimationFrame(render);
})();
