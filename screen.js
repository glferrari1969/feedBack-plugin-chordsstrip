// Chords Strip plugin
// Adds a toggle button and overlay canvas for chord-related UI.

(function() {
'use strict';

// Keep all mutable state inside a window singleton so the plugin can be
// reloaded by the dynamic plugin loader without redeclaring globals.
const _chState = window.__feedbackChordsStrip || (window.__feedbackChordsStrip = {});
if (typeof _chState.cleanup === 'function') {
    _chState.cleanup();
}
const _chImplToken = {};

const CHORDS_STRIP_STORAGE_KEY = 'chordsstrip.enabled';
let _chEnabled = (() => {
    try {
        const saved = window.localStorage.getItem(CHORDS_STRIP_STORAGE_KEY);
        return saved == null ? _chState.enabled === true : saved === 'true';
    } catch (_) {
        return _chState.enabled === true;
    }
})();
let _chButton = null;
let _chCanvas = null;
let _chCtx = null;
let _chDismissBtn = null;
let _chSummaryBtn = null;
let _chSummaryPanel = null;
let _chAnimationId = null;
let _chDrawErrorLogged = false;
let _chResizeListenerInstalled = false;
let _chSyncQueueTimer = null;
let _chSplitInstances = new Map();
let _chCanvasReplacedHandler = null;
let _chHighwayVisibilityHandler = null;
let _chScreenChangedHandler = null;
let _chSongReadyHandler = null;
let _chReserveResizeReentry = false;
let _chBootListener = null;
let _chActiveScreenId = typeof document.querySelector === 'function'
    ? (document.querySelector('.screen.active')?.id || null)
    : null;
let _chMainCssWidth = 0;
let _chMainCssHeight = 0;
let _chMainHighwayCanvas = null;
let _chPlayerPositionRestore = null;

const _chHighwaysByCanvas = _chState.highwaysByCanvas || (_chState.highwaysByCanvas = new Map());
const _chSplitEnabled = _chState.splitEnabled || (_chState.splitEnabled = {});
const _chVisibilityByCanvas = new Map();
const _chMainScratch = {
    clear: true,
    visible: [],
    unique: [],
    candidates: [],
    upcoming: [],
    itemPool: [],
};
const _chMainErrorState = {
    get logged() { return _chDrawErrorLogged; },
    set logged(value) { _chDrawErrorLogged = value; },
};

const AHEAD = 3;
const BEHIND = 0.3;
const HIT_LINE_FRAC = 0.10;
const CHORD_CARD_BASE_TO_HEIGHT = 0.9;
const CHORD_CARD_HORIZONTAL_FRAME = 16;
const CHORD_CANVAS_BG = 'rgba(6,10,18,0.5)';
const CHORD_CANVAS_RADIUS = 12;
const CHORD_CANVAS_BORDER = 'rgba(232,192,64,0.78)';
const CHORD_CANVAS_BORDER_WIDTH = 2;
const CHORD_CANVAS_CONTENT_INSET = 6;
const TIMELINE_MIN_HEIGHT = 26;
const TIMELINE_MAX_HEIGHT = 46;
const CHORD_CANVAS_STYLE =
    'position:absolute;left:0;right:0;pointer-events:none;box-sizing:border-box;';
const CHORD_DISMISS_STYLE =
    'position:absolute;right:8px;display:flex;align-items:center;justify-content:center;' +
    'background:rgba(8,8,16,0.85);border:1px solid rgba(100,100,130,0.5);' +
    'border-radius:4px;color:#aaa;cursor:pointer;pointer-events:auto;';
const CHORD_SUMMARY_BUTTON_STYLE =
    'position:absolute;right:40px;display:flex;align-items:center;justify-content:center;' +
    'padding:0 9px;background:rgba(8,8,16,0.9);border:1px solid rgba(232,192,64,0.52);' +
    'border-radius:6px;color:#f3e5b0;cursor:pointer;pointer-events:auto;font-size:11px;font-weight:600;';
const CHORD_SUMMARY_PANEL_STYLE =
    'position:absolute;right:8px;min-width:220px;max-width:min(420px,calc(100% - 16px));' +
    'background:rgba(7,12,20,0.97);border:1px solid rgba(232,192,64,0.46);border-radius:10px;' +
    'box-shadow:0 12px 32px rgba(0,0,0,0.42);padding:10px;z-index:22;pointer-events:auto;' +
    'display:none;overflow:auto;';

/**
 * Convert a chord timestamp into an x coordinate on the overlay timeline.
 */
function timeX(t, now, width) {
    const hitX = width * HIT_LINE_FRAC;
    const dt = t - now;
    return hitX + (dt / AHEAD) * (width - hitX);
}

/**
 * Find the first time-sorted item whose `.t` value is at or after `target`.
 */
function lowerBoundTime(items, target) {
    let lo = 0;
    let hi = Array.isArray(items) ? items.length : 0;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const t = typeof items[mid]?.t === 'number' ? items[mid].t : Infinity;
        if (t < target) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

function lowerBoundBeatTime(items, target) {
    let lo = 0;
    let hi = Array.isArray(items) ? items.length : 0;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const item = items[mid];
        const t = typeof item?.time === 'number' ? item.time : item?.t;
        if (typeof t === 'number' && t < target) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

/**
 * Draw a beat-based timeline that uses the same time projection as the chord
 * cards. Measure starts are emphasized and chord events get a diamond marker.
 */
function drawChordTimeline(ctx, width, height, timelineHeight, beats, chords, now) {
    if (!ctx || width <= 0 || height <= 0 || timelineHeight <= 0) return;

    const top = height - timelineHeight;
    const hitX = width * HIT_LINE_FRAC;
    const tMin = now - BEHIND;
    const tMax = now + AHEAD;
    const baselineY = top + timelineHeight * 0.62;

    ctx.save();
    ctx.fillStyle = 'rgba(5,9,16,0.94)';
    ctx.fillRect(0, top, width, timelineHeight);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, top + 0.5);
    ctx.lineTo(width, top + 0.5);
    ctx.moveTo(0, baselineY + 0.5);
    ctx.lineTo(width, baselineY + 0.5);
    ctx.stroke();

    if (Array.isArray(beats)) {
        for (let i = lowerBoundBeatTime(beats, tMin); i < beats.length; i++) {
            const beat = beats[i];
            const beatTime = typeof beat?.time === 'number' ? beat.time : beat?.t;
            if (typeof beatTime !== 'number') continue;
            if (beatTime > tMax) break;
            const x = timeX(beatTime, now, width);
            const measureStart = Number.isInteger(beat.measure) && beat.measure >= 0;
            const tickTop = measureStart ? top + 4 : top + timelineHeight * 0.34;

            ctx.strokeStyle = measureStart
                ? 'rgba(232,192,64,0.9)'
                : 'rgba(180,195,215,0.42)';
            ctx.lineWidth = measureStart ? 2 : 1;
            ctx.beginPath();
            ctx.moveTo(Math.round(x) + 0.5, tickTop);
            ctx.lineTo(Math.round(x) + 0.5, baselineY);
            ctx.stroke();

            if (measureStart && timelineHeight >= 34) {
                ctx.fillStyle = 'rgba(232,208,128,0.78)';
                ctx.font = '9px sans-serif';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'top';
                ctx.fillText(String(beat.measure + 1), x + 3, top + 3);
            }
        }
    }

    if (Array.isArray(chords)) {
        for (let i = lowerBoundTime(chords, tMin); i < chords.length; i++) {
            const chord = chords[i];
            if (!chord || typeof chord.t !== 'number') continue;
            if (chord.t > tMax) break;
            const x = timeX(chord.t, now, width);
            const markerY = baselineY + Math.max(5, timelineHeight * 0.2);
            const radius = chord.t <= now ? 4.5 : 3.5;
            ctx.fillStyle = chord.t <= now ? '#5eead4' : '#e8c040';
            ctx.beginPath();
            ctx.moveTo(x, markerY - radius);
            ctx.lineTo(x + radius, markerY);
            ctx.lineTo(x, markerY + radius);
            ctx.lineTo(x - radius, markerY);
            ctx.closePath();
            ctx.fill();
        }
    }

    // Fixed playhead: beat ticks and chord markers travel through this point.
    ctx.strokeStyle = 'rgba(94,234,212,0.95)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(hitX, top + 2);
    ctx.lineTo(hitX, height - 2);
    ctx.stroke();
    ctx.fillStyle = '#5eead4';
    ctx.beginPath();
    ctx.moveTo(hitX - 5, top + 2);
    ctx.lineTo(hitX + 5, top + 2);
    ctx.lineTo(hitX, top + 8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

/**
 * Add a rounded-rectangle path to the current canvas context.
 */
function roundRect(ctx, x, y, width, height, radius) {
    if (typeof radius === 'undefined') radius = 5;
    if (typeof radius === 'number') radius = { tl: radius, tr: radius, br: radius, bl: radius };
    const { tl, tr, br, bl } = radius;
    ctx.beginPath();
    ctx.moveTo(x + tl, y);
    ctx.lineTo(x + width - tr, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + tr);
    ctx.lineTo(x + width, y + height - br);
    ctx.quadraticCurveTo(x + width, y + height, x + width - br, y + height);
    ctx.lineTo(x + bl, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - bl);
    ctx.lineTo(x, y + tl);
    ctx.quadraticCurveTo(x, y, x + tl, y);
    ctx.closePath();
}

/**
 * Resolve the active arrangement's string count, falling back to standard guitar.
 */
function resolveStringCount(highwayApi = window.highway) {
    if (highwayApi && typeof highwayApi.getStringCount === 'function') {
        try {
            const count = Number(highwayApi.getStringCount());
            if (Number.isInteger(count) && count > 0) return count;
        } catch (_) { /* fall through to compatibility data */ }
    }
    const songInfo = highwayApi && typeof highwayApi.getSongInfo === 'function'
        ? highwayApi.getSongInfo() : null;
    return Array.isArray(songInfo?.tuning) && songInfo.tuning.length > 0
        ? songInfo.tuning.length
        : 6;
}

function resolveStringMirror(highwayApi = window.highway) {
    let inverted = false;
    let lefty = false;
    try {
        inverted = typeof highwayApi?.getInverted === 'function'
            ? !!highwayApi.getInverted()
            : false;
    } catch (_) { /* use default */ }
    try {
        lefty = typeof highwayApi?.getLefty === 'function'
            ? !!highwayApi.getLefty()
            : false;
    } catch (_) { /* use default */ }
    // Both settings reverse the horizontal string order. When both are on,
    // the two mirrors cancel, matching the active highway transform.
    return inverted !== lefty;
}

/**
 * Prefer the canonical chord name, then the chart's display label.
 * Some feedpaks leave `name` empty while still providing a useful
 * `displayName` (commonly for arpeggiated chord templates).
 */
function resolveChordTemplateLabel(template, chordId) {
    for (const candidate of [template?.name, template?.displayName]) {
        if (typeof candidate === 'string' && candidate.trim()) {
            return candidate.trim();
        }
    }
    return `Chord ${chordId}`;
}

function chordsButtonLabel(enabled) {
    return `Chords: ${enabled ? 'on' : 'off'}`;
}

/**
 * Draw one compact chord diagram card, including title, nut/fret grid,
 * open/muted markers, fretted dots, finger labels, and a barre hint.
 */
function drawChordDiagramStyle(ctx, x, y, width, height, chordName, frets, fingers, stringCount, mirrored, opacity = 1) {
    const COLS = Math.max(1, Math.min(stringCount, 12));
    const ROWS = 4;
    let minFret = Infinity;
    let maxFret = -Infinity;
    for (const fret of frets) {
        if (typeof fret !== 'number' || fret <= 0) continue;
        if (fret < minFret) minFret = fret;
        if (fret > maxFret) maxFret = fret;
    }
    if (!Number.isFinite(minFret)) minFret = 1;
    if (!Number.isFinite(maxFret)) maxFret = 1;
    const displayStartFret = maxFret <= 4 ? 1 : Math.max(1, minFret);
    const isFirstPos = displayStartFret === 1;

    const nameMatch = chordName.match(/^([A-G][#b]?)(.*)/);
    const root = nameMatch ? nameMatch[1] : chordName;
    const quality = nameMatch ? nameMatch[2] : '';

    const placeholderScale = Math.max(0.55, Math.min(1.8, height / 130));
    const PAD = Math.max(5, Math.round(10 * placeholderScale));
    const HEADER = Math.max(14, Math.round(20 * placeholderScale));
    const activeW = Math.max(1, width - PAD * 2);
    const activeH = Math.max(1, height - HEADER - PAD * 1.5);

    ctx.save();
    ctx.font = `italic ${Math.round(Math.max(10, activeH * 0.12))}px sans-serif`;
    const fretLabelW = Math.ceil(ctx.measureText(displayStartFret + 'fr').width) + 6;
    ctx.restore();

    const contentW = Math.max(1, activeW - fretLabelW);
    const contentH = Math.max(1, activeH);
    const topLaneFactor = isFirstPos ? 1 : 0.6;
    const cellX = Math.max(1, contentW / Math.max(1, COLS - 1));
    const cellY = Math.max(1, contentH / (ROWS + topLaneFactor));
    const CELL = Math.max(1, Math.min(cellX, cellY));
    const SYMBOL_R = Math.max(1, CELL * 0.22);
    const MUTE_R = Math.max(1, CELL * 0.20);
    const SYMBOL_GAP = Math.max(2, Math.round(cellY * 0.08));
    const NUT_H = isFirstPos ? Math.max(2, Math.round(cellY * 0.32)) : 0;
    const DOT_R = Math.max(1, CELL * 0.28);
    const symbolLaneH = Math.ceil(NUT_H + SYMBOL_GAP + SYMBOL_R * 2);

    const gridW = cellX * (COLS - 1);
    const gridH = cellY * ROWS;
    const PAD_L = PAD + fretLabelW;
    const gx = x + PAD_L + Math.max(0, (contentW - gridW) / 2);
    const gy = y + HEADER + Math.max(0, (activeH - symbolLaneH - gridH) / 2) + symbolLaneH;

    ctx.save();
    ctx.globalAlpha = opacity;

    ctx.fillStyle = 'rgba(8, 14, 22, 0.88)';
    ctx.beginPath();
    roundRect(ctx, x, y, width, height, 10);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    roundRect(ctx, x, y, width, height, 10);
    ctx.stroke();

    const rootSize = Math.max(10, Math.round(CELL * 1.2));
    const qualSize = Math.round(rootSize * 0.65);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const nameY = y + HEADER * 0.55;
    ctx.fillStyle = '#e8d080';
    ctx.font = `bold ${rootSize}px sans-serif`;
    const rootW = ctx.measureText(root).width;
    ctx.fillText(root, x + PAD, nameY);
    if (quality) {
        ctx.font = `${qualSize}px sans-serif`;
        ctx.fillStyle = 'rgba(232,208,128,0.75)';
        ctx.fillText(quality, x + PAD + rootW + 2, nameY);
    }

    if (isFirstPos) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(gx, gy - NUT_H, gridW, NUT_H);
        ctx.fillStyle = 'rgba(255,255,255,0.4)';
        ctx.fillRect(gx, gy - NUT_H, gridW, Math.max(1, Math.round(NUT_H * 0.25)));
    }

    if (!isFirstPos) {
        ctx.fillStyle = 'rgba(220,200,120,0.9)';
        ctx.font = `italic ${Math.round(Math.max(10, activeH * 0.12))}px sans-serif`;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(displayStartFret + 'fr', gx - 4, gy + cellY * 0.5);
    }

    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    for (let r = (isFirstPos ? 1 : 0); r <= ROWS; r++) {
        ctx.beginPath();
        ctx.moveTo(gx, gy + r * cellY);
        ctx.lineTo(gx + gridW, gy + r * cellY);
        ctx.stroke();
    }

    for (let col = 0; col < COLS; col++) {
        const strIdx = mirrored ? (COLS - 1 - col) : col;
        const t = COLS > 1 ? strIdx / (COLS - 1) : 1;
        ctx.lineWidth = Math.max(0.5, CELL * (0.05 + t * 0.10));
        ctx.strokeStyle = 'rgba(255,255,255,0.3)';
        ctx.beginPath();
        ctx.moveTo(gx + col * cellX, gy);
        ctx.lineTo(gx + col * cellX, gy + ROWS * cellY);
        ctx.stroke();
    }

    const getStrIdx = col => mirrored ? (COLS - 1 - col) : col;
    let firstStartFretCol = -1;
    let lastStartFretCol = -1;
    let currentRunStart = -1;
    let currentRunLength = 0;
    let bestRunStart = -1;
    let bestRunLength = 0;
    for (let col = 0; col < COLS; col++) {
        if (frets[getStrIdx(col)] !== displayStartFret) {
            currentRunLength = 0;
            continue;
        }
        if (firstStartFretCol < 0) firstStartFretCol = col;
        lastStartFretCol = col;
        if (currentRunLength === 0) {
            currentRunStart = col;
            currentRunLength = 1;
        } else {
            currentRunLength += 1;
        }
        if (currentRunLength > bestRunLength) {
            bestRunStart = currentRunStart;
            bestRunLength = currentRunLength;
        }
    }
    let hasBarreArc = bestRunLength >= 2;
    let barreMinCol = hasBarreArc ? bestRunStart : -1;
    let barreMaxCol = hasBarreArc ? bestRunStart + bestRunLength - 1 : -1;
    const MIN_BARRE_SPAN = Math.min(COLS - 1, 4);
    if (firstStartFretCol >= 0 && lastStartFretCol > firstStartFretCol) {
        const minC = firstStartFretCol;
        const maxC = lastStartFretCol;
        if (maxC - minC >= MIN_BARRE_SPAN) {
            let allFretted = true;
            for (let col = minC; col <= maxC; col++) {
                if (frets[getStrIdx(col)] <= 0) { allFretted = false; break; }
            }
            if (allFretted) {
                if (hasBarreArc) {
                    barreMinCol = minC;
                    barreMaxCol = maxC;
                } else {
                    let noInnerAtStartFret = true;
                    for (let col = minC + 1; col < maxC; col++) {
                        if (frets[getStrIdx(col)] === displayStartFret) { noInnerAtStartFret = false; break; }
                    }
                    if (noInnerAtStartFret) {
                        hasBarreArc = true;
                        barreMinCol = minC;
                        barreMaxCol = maxC;
                    }
                }
            }
        }
    }

    if (hasBarreArc) {
        const barreY = gy + cellY * 0.5;
        const capH = cellY * 0.22;
        const capHalf = Math.max(1, Math.round(CELL * 0.3));
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        ctx.lineWidth = Math.max(1, CELL * 0.2);
        ctx.beginPath();
        ctx.moveTo(gx + barreMinCol * cellX, barreY - capH);
        ctx.lineTo(gx + barreMaxCol * cellX, barreY - capH);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(gx + barreMinCol * cellX, barreY - capH - capHalf);
        ctx.lineTo(gx + barreMinCol * cellX, barreY - capH + capHalf);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(gx + barreMaxCol * cellX, barreY - capH - capHalf);
        ctx.lineTo(gx + barreMaxCol * cellX, barreY - capH + capHalf);
        ctx.stroke();
    }

    for (let col = 0; col < COLS; col++) {
        const f = frets[getStrIdx(col)];
        const sx = gx + col * cellX;
        const markerY = gy - NUT_H - SYMBOL_GAP - SYMBOL_R;
        if (f < 0) {
            const r = MUTE_R;
            ctx.strokeStyle = '#cc4444';
            ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.moveTo(sx - r, markerY - r); ctx.lineTo(sx + r, markerY + r); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(sx + r, markerY - r); ctx.lineTo(sx - r, markerY + r); ctx.stroke();
        } else if (f === 0) {
            ctx.strokeStyle = '#88bbff';
            ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.arc(sx, markerY, SYMBOL_R, 0, Math.PI * 2); ctx.stroke();
        } else {
            const row = f - displayStartFret;
            if (row >= 0 && row < ROWS) {
                const isBarreCol = hasBarreArc && f === displayStartFret && col >= barreMinCol && col <= barreMaxCol;
                ctx.shadowColor = 'rgba(0,0,0,0.5)';
                ctx.shadowBlur = Math.min(4, CELL * 0.4);
                ctx.shadowOffsetX = Math.max(0.5, CELL * 0.1);
                ctx.shadowOffsetY = Math.max(0.5, CELL * 0.1);
                ctx.fillStyle = isBarreCol ? 'rgba(255,255,255,0.85)' : '#ffffff';
                ctx.beginPath();
                ctx.arc(sx, gy + row * cellY + cellY * 0.5, DOT_R, 0, Math.PI * 2);
                ctx.fill();
                ctx.shadowColor = 'transparent';
                ctx.shadowBlur = 0;
                ctx.shadowOffsetX = 0;
                ctx.shadowOffsetY = 0;

                const finger = fingers[getStrIdx(col)];
                if (typeof finger === 'number' && finger >= 0) {
                    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
                    ctx.font = `600 ${Math.max(10, Math.round(CELL * 0.45))}px "SF Mono", monospace`;
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(String(finger), sx, gy + row * cellY + cellY * 0.5);
                }
            }
        }
    }

    ctx.restore();
}

/**
 * Return the main player elements this single-instance plugin attaches to.
 */
function _chPlayerTarget() {
    const player = document.getElementById('player');
    const legacyControls = document.getElementById('player-controls');
    const controls = window.feedBack?.uiVersion === 'v3'
        && typeof window.feedBack?.ui?.playerControlSlot === 'function'
        ? window.feedBack.ui.playerControlSlot()
        : legacyControls;
    const layoutControls = document.getElementById('player-footer') || legacyControls;
    if (!player || !controls || !window.highway) return null;
    _chMainHighwayCanvas = document.getElementById('highway');
    return { player, controls, layoutControls, highwayApi: window.highway };
}

function _chIsSplitActive() {
    const ss = window.feedBackSplitscreen;
    if (ss && typeof ss.isActive === 'function') {
        try { return !!ss.isActive(); } catch (_) { return false; }
    }
    const wrap = document.getElementById('splitscreen-wrap');
    if (!wrap) return false;
    const screen = typeof wrap.closest === 'function' ? wrap.closest('.screen') : null;
    if (screen) return screen.classList.contains('active');
    return wrap.offsetParent !== null;
}

function _chRememberHighway(canvas, highwayApi) {
    if (!canvas || !highwayApi) return;
    if (_chHighwaysByCanvas.get(canvas) === highwayApi
        && canvas.__chordsStripHighway === highwayApi) {
        return;
    }
    _chHighwaysByCanvas.set(canvas, highwayApi);
    canvas.__chordsStripHighway = highwayApi;
    if (!_chVisibilityByCanvas.has(canvas)
        && typeof highwayApi.isVisible === 'function') {
        try {
            _chVisibilityByCanvas.set(canvas, highwayApi.isVisible() !== false);
        } catch (_) { /* the visibility event will populate it later */ }
    }
    _chScheduleSync();
}

function _chForgetHighway(highwayApi) {
    for (const [canvas, api] of Array.from(_chHighwaysByCanvas.entries())) {
        if (api === highwayApi || !canvas.isConnected) {
            if (canvas.__chordsStripHighway === highwayApi) {
                delete canvas.__chordsStripHighway;
            }
            _chHighwaysByCanvas.delete(canvas);
            _chVisibilityByCanvas.delete(canvas);
        }
    }
    _chScheduleSync();
}

function _chHandleCanvasReplaced(event) {
    const detail = event && event.detail;
    const oldCanvas = detail && detail.oldCanvas;
    const newCanvas = detail && detail.newCanvas;
    if (!oldCanvas || !newCanvas) return;

    const highwayApi = oldCanvas.__chordsStripHighway || _chHighwaysByCanvas.get(oldCanvas);
    if (!highwayApi) return;

    if (oldCanvas.__chordsStripHighway === highwayApi) {
        delete oldCanvas.__chordsStripHighway;
    }
    _chHighwaysByCanvas.delete(oldCanvas);
    if (_chMainHighwayCanvas === oldCanvas) _chMainHighwayCanvas = newCanvas;
    if (_chVisibilityByCanvas.has(oldCanvas)) {
        _chVisibilityByCanvas.set(newCanvas, _chVisibilityByCanvas.get(oldCanvas));
        _chVisibilityByCanvas.delete(oldCanvas);
    }
    _chRememberHighway(newCanvas, highwayApi);
}

function _chHighwayIsVisible(canvas) {
    return !canvas || _chVisibilityByCanvas.get(canvas) !== false;
}

function _chSetSurfaceHidden(surface, hidden) {
    if (!surface) return;
    for (const element of [
        surface.canvas,
        surface.dismissBtn,
        surface.summaryBtn,
    ]) {
        if (element) element.hidden = !!hidden;
    }
    if (hidden && surface.summaryPanel) {
        surface.summaryPanel.hidden = true;
        surface.summaryPanel.style.display = 'none';
    } else if (surface.summaryPanel) {
        surface.summaryPanel.hidden = false;
    }
}

function _chApplyHighwayVisibility(canvas, visible) {
    if (canvas === _chMainHighwayCanvas) {
        _chSetSurfaceHidden({
            canvas: _chCanvas,
            dismissBtn: _chDismissBtn,
            summaryBtn: _chSummaryBtn,
            summaryPanel: _chSummaryPanel,
        }, !visible);
    }
    for (const inst of _chSplitInstances.values()) {
        if (inst.highwayCanvas === canvas) {
            _chSetSurfaceHidden(inst, !visible);
        }
    }
}

function _chHandleHighwayVisibility(event) {
    const detail = event && event.detail;
    const canvas = detail && detail.canvas;
    if (!canvas) return;
    const visible = detail.visible !== false;
    _chVisibilityByCanvas.set(canvas, visible);
    _chApplyHighwayVisibility(canvas, visible);
    if (visible) {
        _chResizeAll();
        _chEnsureAnimationLoop();
    } else if (!_chHasDrawableSurface() && _chAnimationId != null) {
        cancelAnimationFrame(_chAnimationId);
        _chAnimationId = null;
    }
    _chContributeDiagnostics();
}

function _chWrapHighwayApi(highwayApi) {
    if (!highwayApi) return highwayApi;
    const hooks = highwayApi.__chordsStripHooks
        || (highwayApi.__chordsStripHooks = {});
    if (hooks.installed) return highwayApi;

    hooks.installed = true;
    if (typeof highwayApi.init === 'function') {
        hooks.originalInit = highwayApi.init;
        hooks.initWrapper = function(canvas, ...rest) {
            // Register before init: WebGL visualizations can replace the canvas
            // during init(), and the canvas-replaced event needs this mapping.
            const beforeImpl = _chState.impl;
            if (beforeImpl && typeof beforeImpl.rememberHighway === 'function') {
                beforeImpl.rememberHighway(canvas, this);
            }
            const result = hooks.originalInit.call(this, canvas, ...rest);
            const afterImpl = _chState.impl;
            if (afterImpl) {
                if (canvas && canvas.isConnected
                    && typeof afterImpl.rememberHighway === 'function') {
                    afterImpl.rememberHighway(canvas, this);
                } else if (typeof afterImpl.scheduleSync === 'function') {
                    afterImpl.scheduleSync();
                }
            }
            return result;
        };
        highwayApi.init = hooks.initWrapper;
    }

    if (typeof highwayApi.stop === 'function') {
        hooks.originalStop = highwayApi.stop;
        hooks.stopWrapper = function(...args) {
            const impl = _chState.impl;
            if (impl && typeof impl.forgetHighway === 'function') {
                impl.forgetHighway(this);
            }
            return hooks.originalStop.apply(this, args);
        };
        highwayApi.stop = hooks.stopWrapper;
    }

    if (typeof highwayApi.resize === 'function') {
        hooks.originalResize = highwayApi.resize;
        hooks.resizeWrapper = function(...args) {
            const result = hooks.originalResize.apply(this, args);
            const impl = _chState.impl;
            if (impl && typeof impl.resizeAll === 'function') {
                impl.resizeAll();
            }
            return result;
        };
        highwayApi.resize = hooks.resizeWrapper;
    }

    return highwayApi;
}

function _chInstallCreateHighwayHook() {
    const hooks = _chState.hooks || (_chState.hooks = {});
    if (!hooks.createHighwayInstalled && typeof window.createHighway === 'function') {
        const original = window.createHighway;
        const wrapper = function(...args) {
            const highwayApi = original.apply(this, args);
            const impl = _chState.impl;
            return impl && typeof impl.wrapHighwayApi === 'function'
                ? impl.wrapHighwayApi(highwayApi)
                : highwayApi;
        };
        wrapper.__chordsStripOriginal = original;
        window.createHighway = wrapper;
        hooks.createHighwayOriginal = original;
        hooks.createHighwayWrapper = wrapper;
        hooks.createHighwayInstalled = true;
    }

    _chWrapHighwayApi(window.highway);
    const mainCanvas = document.getElementById('highway');
    if (mainCanvas && window.highway) {
        _chRememberHighway(mainCanvas, window.highway);
    }
}

function _chFindPanelCanvas(panelDiv) {
    if (!panelDiv) return null;
    return Array.from(panelDiv.children)
        .find((el) => el.tagName === 'CANVAS') || null;
}

function _chFindPanelBar(panelDiv) {
    if (!panelDiv) return null;
    return Array.from(panelDiv.children)
        .find((el) => el.tagName === 'DIV' && el.querySelector('select')) || null;
}

function _chPanelTargetKey(target, fallbackIndex) {
    const ss = window.feedBackSplitscreen;
    if (ss && typeof ss.panelIndexFor === 'function') {
        try {
            const idx = ss.panelIndexFor(target.highwayCanvas);
            if (idx != null && idx >= 0) return 'panel' + idx;
        } catch (_) { /* fall through to DOM order */ }
    }
    return 'panel' + fallbackIndex;
}

function _chPanelTargets() {
    const wrap = document.getElementById('splitscreen-wrap');
    if (!wrap) return [];

    return Array.from(wrap.querySelectorAll('.splitscreen-panel'))
        .map((panelDiv, index) => {
            const highwayCanvas = _chFindPanelCanvas(panelDiv);
            const controls = _chFindPanelBar(panelDiv);
            const highwayApi = highwayCanvas
                ? (highwayCanvas.__chordsStripHighway || _chHighwaysByCanvas.get(highwayCanvas))
                : null;
            if (!panelDiv || !controls) return null;
            const target = { panelDiv, controls, highwayCanvas, highwayApi, index };
            target.key = _chPanelTargetKey(target, index);
            return target;
        })
        .filter(Boolean);
}

function _chElementVisible(el) {
    return !!(el && el.style.display !== 'none' && el.offsetParent !== null);
}

function _chCollectChordSummary(highwayApi) {
    const chords = typeof highwayApi?.getFilteredChords === 'function'
        ? highwayApi.getFilteredChords()
        : (typeof highwayApi?.getChords === 'function' ? highwayApi.getChords() : []);
    const chordTemplates = typeof highwayApi?.getChordTemplates === 'function'
        ? highwayApi.getChordTemplates() : [];

    if (!Array.isArray(chords) || !chords.length || !chordTemplates) return [];

    const fallbackStrings = Math.max(1, resolveStringCount(highwayApi));
    const counts = new Map();
    for (const chord of chords) {
        if (!chord) continue;
        const tpl = chordTemplates[chord.id] ?? chordTemplates[Number(chord.id)];
        const name = resolveChordTemplateLabel(tpl, chord.id);
        if (name.startsWith('Chord ')) continue;
        const key = tpl ? ('tpl:' + String(chord.id)) : ('name:' + name);
        if (!counts.has(key)) {
            const frets = Array.isArray(tpl?.frets) ? tpl.frets.slice() : [];
            const fingers = Array.isArray(tpl?.fingers) ? tpl.fingers.slice() : [];
            counts.set(key, {
                name,
                count: 0,
                frets,
                fingers,
                stringCount: fallbackStrings || Math.max(1, frets.length),
            });
        }
        counts.get(key).count += 1;
    }

    return Array.from(counts.values())
        .sort((a, b) => (b.count - a.count) || a.name.localeCompare(b.name));
}

function _chRenderSummaryDiagram(canvas, item, mirrored) {
    if (!canvas || !item) return;
    const cssW = 118;
    // Keep the same card proportion used by the live strip cards:
    // outerWidth = (boxHeight * CHORD_CARD_BASE_TO_HEIGHT) + CHORD_CARD_HORIZONTAL_FRAME
    const cssH = Math.max(84, Math.round((cssW - CHORD_CARD_HORIZONTAL_FRAME) / CHORD_CARD_BASE_TO_HEIGHT));
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(cssW * dpr));
    canvas.height = Math.max(1, Math.floor(cssH * dpr));
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    canvas.style.borderRadius = '8px';
    canvas.style.flex = '0 0 auto';
    canvas.style.border = '1px solid rgba(255,255,255,0.1)';

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const frets = item.frets && item.frets.length
        ? item.frets
        : Array.from({ length: item.stringCount || 6 }, () => -1);
    drawChordDiagramStyle(
        ctx,
        0,
        0,
        cssW,
        cssH,
        item.name,
        frets,
        item.fingers || [],
        Math.max(1, item.stringCount || frets.length || 6),
        !!mirrored,
        1,
    );
}

function _chEscapeHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function _chEncodePathForApi(path) {
    if (!path || typeof path !== 'string') return '';
    return path
        .split('/')
        .map((part) => encodeURIComponent(part))
        .join('/');
}

function _chSummaryBaseMeta(highwayApi) {
    const songInfo = typeof highwayApi?.getSongInfo === 'function'
        ? highwayApi.getSongInfo()
        : null;
    const currentSong = window.feedBack && window.feedBack.currentSong
        ? window.feedBack.currentSong
        : null;

    const arrangement = songInfo && typeof songInfo.arrangement === 'string' && songInfo.arrangement.trim()
        ? songInfo.arrangement.trim()
        : (currentSong && typeof currentSong.arrangement === 'string' && currentSong.arrangement.trim()
            ? currentSong.arrangement.trim()
            : 'Arrangiamento corrente');

    let tuning = '';
    if (Array.isArray(songInfo?.tuning) && songInfo.tuning.length) {
        if (typeof window.displayTuningName === 'function') {
            try {
                tuning = String(window.displayTuningName(null, songInfo.tuning) || '').trim();
            } catch (_) {
                tuning = '';
            }
        }
        if (!tuning) tuning = 'Custom Tuning';
    }

    return {
        filename: currentSong && typeof currentSong.filename === 'string' ? currentSong.filename : '',
        title: songInfo && typeof songInfo.title === 'string' && songInfo.title.trim()
            ? songInfo.title.trim()
            : (currentSong && currentSong.title ? String(currentSong.title).trim() : ''),
        artist: songInfo && typeof songInfo.artist === 'string' && songInfo.artist.trim()
            ? songInfo.artist.trim()
            : (currentSong && currentSong.artist ? String(currentSong.artist).trim() : ''),
        album: '',
        year: '',
        arrangement,
        tuning,
    };
}

async function _chResolveSummaryMeta(highwayApi) {
    const base = _chSummaryBaseMeta(highwayApi);
    const encoded = _chEncodePathForApi(base.filename);
    if (!encoded) return base;

    try {
        const res = await fetch('/api/song/' + encoded, { cache: 'no-store' });
        if (!res.ok) return base;
        const meta = await res.json();
        const album = meta && meta.album != null ? String(meta.album).trim() : '';
        const year = meta && meta.year != null ? String(meta.year).trim() : '';
        const title = meta && meta.title != null ? String(meta.title).trim() : '';
        const artist = meta && meta.artist != null ? String(meta.artist).trim() : '';
        return {
            ...base,
            title: title || base.title,
            artist: artist || base.artist,
            album: album || '',
            year: year || '',
        };
    } catch (_) {
        return base;
    }
}

function _chSummaryDiagramDataUrl(item, mirrored) {
    const cssW = 118;
    const cssH = Math.max(84, Math.round((cssW - CHORD_CARD_HORIZONTAL_FRAME) / CHORD_CARD_BASE_TO_HEIGHT));
    const canvas = document.createElement('canvas');
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(cssW * dpr));
    canvas.height = Math.max(1, Math.floor(cssH * dpr));

    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cssW, cssH);

    const frets = item && item.frets && item.frets.length
        ? item.frets
        : Array.from({ length: (item && item.stringCount) || 6 }, () => -1);
    const stringCount = Math.max(1, (item && item.stringCount) || frets.length || 6);
    const COLS = Math.max(1, Math.min(stringCount, 12));
    const ROWS = 4;
    const getStrIdx = (col) => (mirrored ? COLS - 1 - col : col);

    const playedFrets = frets.filter((f) => typeof f === 'number' && f > 0);
    const minFret = playedFrets.length ? Math.min(...playedFrets) : 1;
    const maxFret = playedFrets.length ? Math.max(...playedFrets) : 1;
    const startFret = maxFret <= 4 ? 1 : Math.max(1, minFret);
    const firstPos = startFret === 1;

    const padX = 14;
    const padTop = 10;
    const padBottom = 9;
    const markerLane = 12;
    const fretLabelW = firstPos ? 0 : 18;
    const gridX = padX + fretLabelW;
    const gridW = Math.max(1, cssW - gridX - padX);
    const gridY = padTop + markerLane;
    const gridH = Math.max(1, cssH - gridY - padBottom);
    const cellX = gridW / Math.max(1, COLS - 1);
    const cellY = gridH / ROWS;

    ctx.strokeStyle = '#111111';
    for (let col = 0; col < COLS; col++) {
        const x = gridX + col * cellX;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, gridY);
        ctx.lineTo(x + 0.5, gridY + gridH);
        ctx.stroke();
    }
    for (let row = 0; row <= ROWS; row++) {
        const y = gridY + row * cellY;
        ctx.lineWidth = row === 0 && firstPos ? 3 : 1;
        ctx.beginPath();
        ctx.moveTo(gridX, y + 0.5);
        ctx.lineTo(gridX + gridW, y + 0.5);
        ctx.stroke();
    }

    if (!firstPos) {
        ctx.fillStyle = '#111111';
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(startFret) + 'fr', 3, gridY + cellY * 0.5);
    }

    const markerY = gridY - 6;
    const dotR = Math.max(2, Math.min(cellX, cellY) * 0.2);
    for (let col = 0; col < COLS; col++) {
        const f = frets[getStrIdx(col)] ?? -1;
        const x = gridX + col * cellX;
        if (f < 0) {
            const r = Math.max(2, dotR * 0.9);
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(x - r, markerY - r);
            ctx.lineTo(x + r, markerY + r);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(x + r, markerY - r);
            ctx.lineTo(x - r, markerY + r);
            ctx.stroke();
            continue;
        }
        if (f === 0) {
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(x, markerY, Math.max(2, dotR * 0.85), 0, Math.PI * 2);
            ctx.stroke();
            continue;
        }
        const row = f - startFret;
        if (row < 0 || row >= ROWS) continue;
        const y = gridY + row * cellY + cellY * 0.5;
        ctx.fillStyle = '#111111';
        ctx.beginPath();
        ctx.arc(x, y, dotR, 0, Math.PI * 2);
        ctx.fill();
    }

    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, cssW - 1, cssH - 1);
    return canvas.toDataURL('image/png');
}

function _chWaitForPrintImages(printWin, timeoutMs = 2000) {
    return new Promise((resolve) => {
        if (!printWin || !printWin.document) {
            resolve();
            return;
        }
        const imgs = Array.from(printWin.document.images || []);
        if (!imgs.length) {
            resolve();
            return;
        }

        let done = false;
        let pending = imgs.length;
        let timer = null;
        const finish = () => {
            if (done) return;
            done = true;
            if (timer != null) window.clearTimeout(timer);
            resolve();
        };
        const settleOne = () => {
            pending -= 1;
            if (pending <= 0) finish();
        };

        timer = window.setTimeout(finish, Math.max(300, timeoutMs));
        for (const img of imgs) {
            if (img.complete) {
                settleOne();
                continue;
            }
            img.addEventListener('load', settleOne, { once: true });
            img.addEventListener('error', settleOne, { once: true });
        }
    });
}

async function _chPrintSummary(highwayApi, rows) {
    const printWin = window.open('', '_blank');
    if (!printWin) return;

    printWin.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Chords Summary</title></head><body></body></html>');
    printWin.document.close();

    const meta = await _chResolveSummaryMeta(highwayApi);
    const safeTitle = _chEscapeHtml(meta.title || 'Titolo sconosciuto');
    const safeArtist = _chEscapeHtml(meta.artist || '-');
    const arrangementLabel = String(meta.arrangement || 'Arrangiamento corrente').trim();
    const tuningLabel = String(meta.tuning || '').trim();
    const arrAndTuning = [arrangementLabel, tuningLabel].filter(Boolean).join(' · ');
    const safeArrangementLine = _chEscapeHtml(arrAndTuning || arrangementLabel);
    const album = meta.album ? String(meta.album).trim() : '';
    const year = meta.year ? String(meta.year).trim() : '';
    const albumYear = [album, year].filter(Boolean).join(' · ');
    const safeAlbumYear = _chEscapeHtml(albumYear || '-');
    const mirrored = resolveStringMirror(highwayApi);

    const cardsHtml = rows.map((item) => {
        const name = String(item.name || '').trim();
        const safeName = _chEscapeHtml(name);
        const imgUrl = _chSummaryDiagramDataUrl({ ...item, name }, mirrored);
        return (
            '<div class="ch-card">' +
                '<div class="name">' + safeName + '</div>' +
                '<img src="' + imgUrl + '" alt="' + safeName + '" />' +
            '</div>'
        );
    }).join('');

    const html =
        '<!doctype html>' +
        '<html><head><meta charset="utf-8"><title>Chords Summary</title>' +
        '<style>' +
        'body{font-family:Segoe UI,Arial,sans-serif;color:#111;margin:24px;}' +
        '.hdr{text-align:center;}' +
        '.hdr h1{font-size:34px;line-height:1.1;margin:0;font-weight:800;text-align:center;}' +
        '.hdr .artist{font-size:24px;line-height:1.2;margin-top:6px;font-weight:600;}' +
        '.hdr .album{font-size:18px;line-height:1.2;margin-top:6px;color:#333;}' +
        '.hdr .arr{font-size:16px;line-height:1.2;margin-top:6px;color:#444;}' +
        '.cards{margin-top:18px;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;}' +
        '.ch-card{display:flex;flex-direction:column;align-items:center;break-inside:avoid;page-break-inside:avoid;}' +
        '.ch-card .name{font-size:14px;line-height:1.2;font-weight:700;margin:0 0 4px 0;text-align:center;}' +
        '.ch-card img{display:block;width:118px;height:auto;}' +
        '@media print{body{margin:10mm;} .cards{gap:8px;}}' +
        '</style></head><body>' +
        '<div class="hdr">' +
            '<h1>' + safeTitle + '</h1>' +
            '<div class="artist">' + safeArtist + '</div>' +
            '<div class="album">' + safeAlbumYear + '</div>' +
            '<div class="arr">' + safeArrangementLine + '</div>' +
        '</div>' +
        '<div class="cards">' + cardsHtml + '</div>' +
        '</body></html>';

    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    await _chWaitForPrintImages(printWin, 2200);
    try { printWin.focus(); } catch (_) { /* no-op */ }
    printWin.print();
}

function _chRenderSummaryPanel(panel, highwayApi) {
    if (!panel) return;
    panel.replaceChildren();

    const titleRow = document.createElement('div');
    titleRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;';

    const title = document.createElement('div');
    title.textContent = 'Chords Summary';
    title.style.cssText = 'font-size:14px;font-weight:700;color:#f4d791;line-height:1.2;';

    const printBtn = document.createElement('button');
    printBtn.type = 'button';
    printBtn.textContent = 'Print';
    printBtn.style.cssText =
        'padding:3px 8px;border-radius:6px;cursor:pointer;font-size:11px;font-weight:600;' +
        'background:rgba(232,192,64,0.16);color:#f3e5b0;border:1px solid rgba(232,192,64,0.34);';

    const songInfo = typeof highwayApi?.getSongInfo === 'function'
        ? highwayApi.getSongInfo()
        : null;
    const arrangement = songInfo && typeof songInfo.arrangement === 'string' && songInfo.arrangement.trim()
        ? songInfo.arrangement.trim()
        : 'Arrangiamento corrente';

    const subtitle = document.createElement('div');
    subtitle.textContent = arrangement;
    subtitle.style.cssText = 'margin-top:2px;font-size:11px;color:#9ca3af;';

    const rows = _chCollectChordSummary(highwayApi);
    const listWrap = document.createElement('div');
    listWrap.style.cssText =
        'margin-top:10px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;';

    if (!rows.length) {
        const empty = document.createElement('div');
        empty.textContent = 'Nessun accordo disponibile per questo arrangiamento.';
        empty.style.cssText = 'font-size:12px;color:#9ca3af;';
        listWrap.appendChild(empty);
    } else {
        const mirrored = resolveStringMirror(highwayApi);

        for (const item of rows) {
            const row = document.createElement('div');
            row.style.cssText =
                'display:flex;align-items:flex-start;justify-content:space-between;gap:10px;' +
                'padding:6px;border:1px solid rgba(255,255,255,0.08);border-radius:6px;' +
                'background:rgba(255,255,255,0.02);';

            const displayName = String(item.name || '').trim();

            const diagram = document.createElement('canvas');
            _chRenderSummaryDiagram(diagram, { ...item, name: displayName }, mirrored);

            const info = document.createElement('div');
            info.style.cssText = 'display:flex;flex-direction:column;gap:4px;min-width:0;flex:1 1 auto;';

            const chordName = document.createElement('span');
            chordName.textContent = displayName;
            chordName.style.cssText = 'font-size:12px;color:#e5e7eb;font-weight:600;';

            const badge = document.createElement('span');
            badge.textContent = String(item.count);
            badge.style.cssText =
                'font-size:11px;color:#f3e5b0;background:rgba(232,192,64,0.16);width:max-content;' +
                'border:1px solid rgba(232,192,64,0.34);border-radius:999px;padding:1px 7px;';

            info.appendChild(chordName);
            info.appendChild(badge);

            row.appendChild(diagram);
            row.appendChild(info);
            listWrap.appendChild(row);
        }
    }

    printBtn.onclick = () => {
        if (!rows.length) return;
        void _chPrintSummary(highwayApi, rows);
    };

    titleRow.appendChild(title);
    titleRow.appendChild(printBtn);

    panel.appendChild(titleRow);
    panel.appendChild(subtitle);
    panel.appendChild(listWrap);
}

function _chToggleSummaryPanel(panel, highwayApi) {
    if (!panel) return;
    const isOpen = panel.style.display !== 'none';
    if (isOpen) {
        panel.style.display = 'none';
        return;
    }

    _chRenderSummaryPanel(panel, highwayApi);
    panel.style.display = 'block';
}

function _chCreateOverlaySurface({
    host,
    before = null,
    canvasId = '',
    canvasClass = 'chords-canvas',
    canvasZ = 20,
    dismissId = '',
    dismissZ = 21,
    dismissSize = 24,
    dismissFontSize = 12,
    onDismiss,
    summaryId = '',
    summaryZ = 21,
    summaryHeight = 24,
    summaryFontSize = 11,
    summaryPanelId = '',
    summaryPanelZ = 22,
    onSummaryToggle = null,
}) {
    const canvas = document.createElement('canvas');
    if (canvasId) canvas.id = canvasId;
    canvas.className = canvasClass;
    canvas.style.cssText = CHORD_CANVAS_STYLE + 'z-index:' + canvasZ + ';';

    const dismissBtn = document.createElement('button');
    if (dismissId) dismissBtn.id = dismissId;
    dismissBtn.type = 'button';
    dismissBtn.textContent = 'x';
    dismissBtn.title = 'Hide chords overlay';
    dismissBtn.style.cssText =
        CHORD_DISMISS_STYLE +
        'z-index:' + dismissZ + ';' +
        'width:' + dismissSize + 'px;height:' + dismissSize + 'px;' +
        'font-size:' + dismissFontSize + 'px;';
    dismissBtn.onclick = onDismiss;

    let summaryBtn = null;
    let summaryPanel = null;
    if (typeof onSummaryToggle === 'function') {
        summaryBtn = document.createElement('button');
        if (summaryId) summaryBtn.id = summaryId;
        summaryBtn.type = 'button';
        summaryBtn.textContent = 'Summary';
        summaryBtn.title = 'Show chords summary';
        summaryBtn.style.cssText =
            CHORD_SUMMARY_BUTTON_STYLE +
            'z-index:' + summaryZ + ';height:' + summaryHeight + 'px;font-size:' + summaryFontSize + 'px;';

        summaryPanel = document.createElement('div');
        if (summaryPanelId) summaryPanel.id = summaryPanelId;
        summaryPanel.style.cssText = CHORD_SUMMARY_PANEL_STYLE + 'z-index:' + summaryPanelZ + ';';

        summaryBtn.onclick = () => onSummaryToggle(summaryPanel);
    }

    const attach = (el) => {
        if (!el) return;
        if (before && before.parentNode === host) host.insertBefore(el, before);
        else host.appendChild(el);
    };
    attach(canvas);
    attach(dismissBtn);
    attach(summaryBtn);
    attach(summaryPanel);

    return { canvas, dismissBtn, summaryBtn, summaryPanel, ctx: canvas.getContext('2d') };
}

function _chRemoveOverlaySurface(surface) {
    if (!surface) return;
    if (surface.canvas) surface.canvas.remove();
    if (surface.dismissBtn) surface.dismissBtn.remove();
    if (surface.summaryBtn) surface.summaryBtn.remove();
    if (surface.summaryPanel) surface.summaryPanel.remove();
}

function _chHighwayRenderScale(highwayApi) {
    const methods = ['getEffectiveRenderScale', 'getRenderScale'];
    for (const method of methods) {
        if (highwayApi && typeof highwayApi[method] === 'function') {
            try {
                const value = Number(highwayApi[method]());
                if (Number.isFinite(value) && value > 0) return value;
            } catch (_) { /* fall through */ }
        }
    }
    return 1;
}

function _chApplyReservedLayout({
    host,
    highwayCanvas,
    highwayApi,
    controlsH,
    stripH,
    cssWidth,
}) {
    if (!host || !highwayCanvas || !highwayCanvas.isConnected) return;

    const hostRect = host.getBoundingClientRect ? host.getBoundingClientRect() : null;
    const hostH = host.clientHeight || (hostRect ? hostRect.height : 0);
    const hostW = cssWidth || host.clientWidth || (hostRect ? hostRect.width : 0);
    if (!Number.isFinite(hostW) || !Number.isFinite(hostH) || hostW <= 0 || hostH <= 0) return;

    const contentH = Math.max(1, hostH - controlsH - stripH);
    const contentW = Math.max(1, hostW);
    const styleW = contentW + 'px';
    const styleH = contentH + 'px';
    if (highwayCanvas.style.width !== styleW) highwayCanvas.style.width = styleW;
    if (highwayCanvas.style.height !== styleH) highwayCanvas.style.height = styleH;
    const parentDisplay = highwayCanvas.parentElement
        ? window.getComputedStyle(highwayCanvas.parentElement).display
        : '';
    if (parentDisplay && parentDisplay.indexOf('flex') !== -1) {
        if (!highwayCanvas.__chordsStripReservedLayout) {
            const inheritedReserve = highwayCanvas.dataset
                && highwayCanvas.dataset.chordsStripReserved === '1';
            const previousFlex = inheritedReserve
                ? (highwayCanvas.dataset.chordsStripPreviousFlex || '')
                : (highwayCanvas.style.flex || '');
            highwayCanvas.__chordsStripReservedLayout = {
                flex: previousFlex,
            };
            if (highwayCanvas.dataset) {
                highwayCanvas.dataset.chordsStripReserved = '1';
                highwayCanvas.dataset.chordsStripPreviousFlex = previousFlex;
            }
        }
        const flexBasis = '0 0 ' + styleH;
        if (highwayCanvas.style.flex !== flexBasis) highwayCanvas.style.flex = flexBasis;
    }

    const scale = _chHighwayRenderScale(highwayApi);
    const backingW = Math.max(1, Math.round(contentW * scale));
    const backingH = Math.max(1, Math.round(contentH * scale));
    if (highwayCanvas.width !== backingW) highwayCanvas.width = backingW;
    if (highwayCanvas.height !== backingH) highwayCanvas.height = backingH;
}

function _chRestoreReservedCanvas(highwayCanvas) {
    if (!highwayCanvas) return;
    const hasReserve = !!highwayCanvas.__chordsStripReservedLayout
        || (highwayCanvas.dataset && highwayCanvas.dataset.chordsStripReserved === '1');
    if (!hasReserve) return;
    const previous = highwayCanvas.__chordsStripReservedLayout || {
        flex: highwayCanvas.dataset ? (highwayCanvas.dataset.chordsStripPreviousFlex || '') : '',
    };
    highwayCanvas.style.flex = previous.flex || '';
    delete highwayCanvas.__chordsStripReservedLayout;
    if (highwayCanvas.dataset) {
        delete highwayCanvas.dataset.chordsStripReserved;
        delete highwayCanvas.dataset.chordsStripPreviousFlex;
    }
}

function _chReleaseReservedLayout(highwayApi, highwayCanvas = null) {
    if (highwayCanvas) {
        _chRestoreReservedCanvas(highwayCanvas);
    } else if (highwayApi) {
        for (const [canvas, api] of Array.from(_chHighwaysByCanvas.entries())) {
            if (api === highwayApi) _chRestoreReservedCanvas(canvas);
        }
    }
    if (!highwayApi || typeof highwayApi.resize !== 'function') return;
    if (_chReserveResizeReentry) return;
    _chReserveResizeReentry = true;
    try { highwayApi.resize(); }
    catch (_) { /* best-effort restore */ }
    finally { _chReserveResizeReentry = false; }
}

function _chResizeSurface({
    host,
    controls,
    highwayCanvas = null,
    highwayApi = null,
    canvas,
    ctx,
    dismissBtn,
    summaryBtn = null,
    summaryPanel = null,
    minHeight,
    heightFactor,
    dismissOffset,
}) {
    if (!host || !host.isConnected || !canvas) return null;

    const controlsH = _chElementVisible(controls) ? controls.offsetHeight : 0;
    const cssWidth = host.clientWidth || 0;
    const availableH = Math.max(0, (host.clientHeight || 0) - controlsH);
    const maxH = availableH > 0 ? availableH : (host.clientHeight || 1);
    const preferredH = Math.max(minHeight, availableH * heightFactor);
    const cssHeight = Math.max(1, Math.min(maxH, preferredH));

    canvas.style.bottom = controlsH + 'px';
    canvas.style.width = cssWidth + 'px';
    canvas.style.height = cssHeight + 'px';
    _chApplyReservedLayout({
        host,
        highwayCanvas,
        highwayApi,
        controlsH,
        stripH: cssHeight,
        cssWidth,
    });

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(cssWidth * dpr));
    canvas.height = Math.max(1, Math.floor(cssHeight * dpr));
    if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    if (dismissBtn) {
        dismissBtn.style.bottom = Math.max(controlsH + 4, controlsH + cssHeight - dismissOffset) + 'px';
    }
    if (summaryBtn) {
        summaryBtn.style.bottom = Math.max(controlsH + 4, controlsH + cssHeight - dismissOffset) + 'px';
    }
    if (summaryPanel) {
        summaryPanel.style.bottom = (controlsH + cssHeight + 8) + 'px';
        const maxPanelH = Math.max(120, Math.floor((host.clientHeight || 0) - controlsH - cssHeight - 16));
        summaryPanel.style.maxHeight = maxPanelH + 'px';
    }
    return { width: cssWidth, height: cssHeight };
}

function _chDrawArea(ctx, width, height, highwayApi, errorState, onError, options = null) {
    const W = Math.max(0, width || 0);
    const H = Math.max(0, height || 0);
    if (!ctx || !highwayApi || W <= 0 || H <= 0) return false;

    let surfaceSaved = false;
    try {
        if (!options || options.clear !== false) {
            ctx.clearRect(0, 0, W, H);
        }

        const borderInset = CHORD_CANVAS_BORDER_WIDTH / 2;
        const surfaceRadius = Math.min(CHORD_CANVAS_RADIUS, W / 2, H / 2);
        ctx.save();
        surfaceSaved = true;
        roundRect(
            ctx,
            borderInset,
            borderInset,
            Math.max(0, W - CHORD_CANVAS_BORDER_WIDTH),
            Math.max(0, H - CHORD_CANVAS_BORDER_WIDTH),
            surfaceRadius,
        );
        ctx.clip();
        ctx.fillStyle = CHORD_CANVAS_BG;
        ctx.fillRect(0, 0, W, H);

        // Keep the rendered content equally inset from both vertical edges;
        // the opaque panel itself still spans the full available width.
        ctx.beginPath();
        ctx.rect(
            CHORD_CANVAS_CONTENT_INSET,
            0,
            Math.max(0, W - CHORD_CANVAS_CONTENT_INSET * 2),
            H,
        );
        ctx.clip();

        const chords = typeof highwayApi?.getFilteredChords === 'function'
            ? highwayApi.getFilteredChords()
            : (typeof highwayApi?.getChords === 'function' ? highwayApi.getChords() : []);
        const chordTemplates = typeof highwayApi?.getChordTemplates === 'function'
            ? highwayApi.getChordTemplates() : [];
        const now = typeof highwayApi?.getTime === 'function'
            ? highwayApi.getTime() : 0;
        const beats = typeof highwayApi?.getBeats === 'function'
            ? highwayApi.getBeats() : [];
        const timelineHeight = Math.max(
            TIMELINE_MIN_HEIGHT,
            Math.min(TIMELINE_MAX_HEIGHT, Math.round(H * 0.24)),
        );
        const chordAreaHeight = Math.max(1, H - timelineHeight);

        drawChordBoxes(
            ctx,
            W,
            chordAreaHeight,
            chords,
            chordTemplates,
            now,
            highwayApi,
            options && options.scratch ? options.scratch : options,
        );
        drawChordTimeline(ctx, W, H, timelineHeight, beats, chords, now);

        ctx.restore();
        surfaceSaved = false;
        ctx.strokeStyle = CHORD_CANVAS_BORDER;
        ctx.lineWidth = CHORD_CANVAS_BORDER_WIDTH;
        roundRect(
            ctx,
            borderInset,
            borderInset,
            Math.max(0, W - CHORD_CANVAS_BORDER_WIDTH),
            Math.max(0, H - CHORD_CANVAS_BORDER_WIDTH),
            surfaceRadius,
        );
        ctx.stroke();
    } catch (err) {
        if (surfaceSaved) ctx.restore();
        if (!errorState.logged) {
            console.warn('[chordsstrip] draw failed; disabling overlay:', err);
            errorState.logged = true;
        }
        if (typeof onError === 'function') onError();
        return false;
    }

    return true;
}

/**
 * Create or reattach the single chords toggle button in the player controls.
 */
function _chInjectButton() {
    if (_chIsSplitActive()) {
        _chRemoveButton();
        return;
    }

    const target = _chPlayerTarget();
    if (!target) return;
    const { controls } = target;

    let btn = _chButton;
    if (!btn || !btn.isConnected || btn.parentNode !== controls) {
        const existing = document.getElementById('btn-chords');
        if (existing && existing.parentNode !== controls) existing.remove();
        btn = existing && existing.parentNode === controls
            ? existing
            : document.createElement('button');
    }

    btn.id = 'btn-chords';
    btn.type = 'button';
    btn.title = 'Toggle chords overlay';
    btn.onclick = _chToggle;
    _chButton = btn;
    _chUpdateButton();

    if (btn.parentNode === controls) return;
    if (btn.parentNode) btn.remove();

    controls.appendChild(btn);
}

/**
 * Reflect the current enabled state in the toggle button label and classes.
 */
function _chApplyButtonState(btn, compact = false, enabled = _chEnabled) {
    if (!btn) return;

    btn.textContent = chordsButtonLabel(enabled);
    btn.title = enabled ? 'Hide chords overlay' : 'Show chords overlay';
    btn.setAttribute('aria-pressed', String(enabled));
    if (compact) {
        btn.style.cssText =
            'padding:2px 8px;border-radius:4px;font-size:10px;' +
            'border:1px solid #333;cursor:pointer;white-space:nowrap;flex:0 0 auto;' +
            (enabled
                ? 'background:#0f766e;color:#fff;'
                : 'background:#1a1a2e;color:#9ca3af;');
        btn.className = 'chords-panel-button';
        return;
    }

    btn.className = 'chords-strip-button';
    btn.style.cssText =
        'padding:6px 12px;border-radius:8px;font-size:12px;cursor:pointer;' +
        'border:1px solid rgba(255,255,255,0.12);transition:background-color 150ms,color 150ms;' +
        (enabled
            ? 'background:rgba(19,78,74,0.65);color:#5eead4;'
            : 'background:#20202d;color:#9ca3af;');
}

function _chUpdateButton() {
    _chApplyButtonState(_chButton, false, _chEnabled);
    for (const inst of _chSplitInstances.values()) {
        _chApplyButtonState(inst.button, true, inst.enabled);
    }
}

function _chAnyEnabled() {
    if (_chEnabled) return true;
    for (const inst of _chSplitInstances.values()) {
        if (inst.enabled) return true;
    }
    return false;
}

function _chHasDrawableSurface() {
    if (_chEnabled && _chCanvas && _chCtx && _chHighwayIsVisible(_chMainHighwayCanvas)) {
        return true;
    }
    for (const inst of _chSplitInstances.values()) {
        if (inst.enabled && inst.canvas && inst.ctx
            && _chHighwayIsVisible(inst.highwayCanvas)) {
            return true;
        }
    }
    return false;
}

/**
 * Toggle the overlay from the player controls.
 */
function _chToggle() {
    _chSyncTargets();
    _chSetEnabled(!_chEnabled);
}

function _chSetPanelEnabled(inst, enabled) {
    if (!inst) return;
    inst.enabled = !!enabled;
    if (inst.key) {
        _chSplitEnabled[inst.key] = inst.enabled;
    }
    _chApplyButtonState(inst.button, true, inst.enabled);

    if (inst.enabled) {
        inst.drawErrorLogged = false;
        if (!inst.highwayApi) {
            _chRemovePanelCanvas(inst);
        } else {
            _chCreatePanelCanvas(inst);
        }
    } else {
        _chRemovePanelCanvas(inst);
    }
    _chContributeDiagnostics();
}

/**
 * Persist and apply the overlay enabled state.
 */
function _chSetEnabled(enabled) {
    _chEnabled = enabled;
    _chState.enabled = enabled;
    try {
        window.localStorage.setItem(CHORDS_STRIP_STORAGE_KEY, String(enabled));
    } catch (_) { /* Storage can be unavailable in privacy-restricted contexts. */ }
    _chUpdateButton();

    if (enabled) {
        _chDrawErrorLogged = false;
        for (const inst of _chSplitInstances.values()) {
            inst.drawErrorLogged = false;
        }
        _chSyncTargets();
    } else {
        _chRemoveCanvas();
        for (const inst of _chSplitInstances.values()) {
            _chRemovePanelCanvas(inst);
        }
    }
    _chContributeDiagnostics();
}

/**
 * Create the overlay canvas and dismiss button above the player controls.
 */
function _chCreateCanvas() {
    if (_chCanvas) return;
    if (_chIsSplitActive()) {
        _chSyncPanelTargets();
        return;
    }
    const target = _chPlayerTarget();
    if (!target) return;
    const { player, controls, layoutControls } = target;

    const hostStyle = window.getComputedStyle(player);
    if (hostStyle.position === 'static') {
        _chPlayerPositionRestore = {
            player,
            position: player.style.position,
        };
        player.style.position = 'relative';
    }

    const surface = _chCreateOverlaySurface({
        host: player,
        before: layoutControls,
        canvasId: 'chords-canvas',
        canvasClass: 'chords-canvas',
        canvasZ: 10,
        dismissId: 'btn-chords-dismiss',
        dismissZ: 18,
        dismissSize: 24,
        dismissFontSize: 12,
        onDismiss: () => _chSetEnabled(false),
        summaryId: 'btn-chords-summary',
        summaryZ: 18,
        summaryHeight: 24,
        summaryFontSize: 11,
        summaryPanelId: 'chords-summary-panel',
        summaryPanelZ: 19,
        onSummaryToggle: (panel) => _chToggleSummaryPanel(panel, window.highway),
    });

    _chCanvas = surface.canvas;
    _chDismissBtn = surface.dismissBtn;
    _chSummaryBtn = surface.summaryBtn;
    _chSummaryPanel = surface.summaryPanel;
    _chCtx = surface.ctx;
    _chSetSurfaceHidden(surface, !_chHighwayIsVisible(_chMainHighwayCanvas));
    _chResize();
    _chEnsureAnimationLoop();
}

/**
 * Stop the render loop and remove canvas-owned UI.
 */
function _chRemoveCanvas() {
    if (_chAnimationId != null) {
        cancelAnimationFrame(_chAnimationId);
        _chAnimationId = null;
    }
    const shouldRelease = !!_chCanvas;
    _chRemoveOverlaySurface({
        canvas: _chCanvas,
        dismissBtn: _chDismissBtn,
        summaryBtn: _chSummaryBtn,
        summaryPanel: _chSummaryPanel,
    });
    _chCanvas = null;
    _chCtx = null;
    _chDismissBtn = null;
    _chSummaryBtn = null;
    _chSummaryPanel = null;
    if (shouldRelease) {
        _chReleaseReservedLayout(window.highway, document.getElementById('highway'));
    }
}

/**
 * Remove the player-control toggle button.
 */
function _chRemoveButton() {
    if (_chButton) {
        _chButton.remove();
        _chButton = null;
    }
}

function _chFindPanelButtonAnchor(controls, btn) {
    if (!controls) return null;
    const children = Array.from(controls.children).filter((el) => el !== btn);
    return children.find((el) =>
        el.tagName === 'BUTTON' && /^(Tab|Detect)\b/.test((el.textContent || '').trim())
    ) || children.find((el) =>
        el.tagName === 'BUTTON' && el.hasAttribute('data-ss-viz-btn')
    ) || children.find((el) =>
        el.tagName === 'SPAN' && (el.textContent || '').trim() === 'Difficulty'
    ) || null;
}

function _chEnsurePanelButton(inst) {
    if (!inst || !inst.controls) return;
    let btn = inst.button;
    if (!btn || !btn.isConnected || btn.parentNode !== inst.controls) {
        if (btn && btn.parentNode) btn.remove();
        btn = document.createElement('button');
        btn.type = 'button';
        btn.title = 'Toggle chords overlay';
        btn.dataset.chordsStripButton = '1';
        btn.onclick = () => _chSetPanelEnabled(inst, !inst.enabled);
        inst.button = btn;
    }

    _chApplyButtonState(btn, true, inst.enabled);

    const anchor = _chFindPanelButtonAnchor(inst.controls, btn);
    if (anchor && anchor.parentNode === inst.controls) {
        if (btn.nextSibling !== anchor) {
            inst.controls.insertBefore(btn, anchor);
        }
    } else if (btn.parentNode !== inst.controls) {
        inst.controls.appendChild(btn);
    }
}

function _chRemovePanelCanvas(inst) {
    if (!inst) return;
    const highwayApi = inst.highwayApi;
    const highwayCanvas = inst.highwayCanvas;
    const shouldRelease = !!inst.canvas;
    _chRemoveOverlaySurface(inst);
    inst.canvas = null;
    inst.ctx = null;
    inst.dismissBtn = null;
    inst.summaryBtn = null;
    inst.summaryPanel = null;
    if (shouldRelease) {
        _chReleaseReservedLayout(highwayApi, highwayCanvas);
    }
}

function _chRemovePanelInstance(inst) {
    if (!inst) return;
    _chRemovePanelCanvas(inst);
    if (inst.button) {
        inst.button.remove();
        inst.button = null;
    }
}

function _chRemoveAllPanelInstances() {
    for (const inst of _chSplitInstances.values()) {
        _chRemovePanelInstance(inst);
    }
    _chSplitInstances.clear();
}

function _chEnsureAnimationLoop() {
    if (_chAnimationId == null && _chHasDrawableSurface()) {
        _chAnimationId = requestAnimationFrame(_chDraw);
    }
}

function _chCreatePanelCanvas(inst) {
    if (!inst || inst.canvas) return;
    if (!inst.panelDiv || !inst.panelDiv.isConnected) return;

    const surface = _chCreateOverlaySurface({
        host: inst.panelDiv,
        canvasClass: 'chords-canvas chords-canvas-panel',
        canvasZ: 6,
        dismissZ: 8,
        dismissSize: 22,
        dismissFontSize: 11,
        onDismiss: () => _chSetPanelEnabled(inst, false),
        summaryZ: 8,
        summaryHeight: 22,
        summaryFontSize: 10,
        summaryPanelZ: 9,
        onSummaryToggle: (panel) => _chToggleSummaryPanel(panel, inst.highwayApi),
    });

    inst.canvas = surface.canvas;
    inst.dismissBtn = surface.dismissBtn;
    inst.summaryBtn = surface.summaryBtn;
    inst.summaryPanel = surface.summaryPanel;
    inst.ctx = surface.ctx;
    inst.drawErrorLogged = false;
    _chSetSurfaceHidden(surface, !_chHighwayIsVisible(inst.highwayCanvas));
    _chResizePanel(inst);
    _chEnsureAnimationLoop();
}

function _chResizePanel(inst) {
    if (!inst || !inst.canvas) return;
    const size = _chResizeSurface({
        host: inst.panelDiv,
        controls: inst.controls,
        highwayCanvas: inst.highwayCanvas,
        highwayApi: inst.highwayApi,
        canvas: inst.canvas,
        ctx: inst.ctx,
        dismissBtn: inst.dismissBtn,
        summaryBtn: inst.summaryBtn,
        summaryPanel: inst.summaryPanel,
        minHeight: 70,
        heightFactor: 0.18,
        dismissOffset: 28,
    });
    if (size) {
        inst.cssWidth = size.width;
        inst.cssHeight = size.height;
    }
}

function _chResizePanels() {
    for (const inst of _chSplitInstances.values()) {
        _chResizePanel(inst);
    }
}

function _chSyncPanelTargets() {
    const targets = _chPanelTargets();
    const livePanels = new Set(targets.map((target) => target.panelDiv));

    for (const [panelDiv, inst] of Array.from(_chSplitInstances.entries())) {
        if (!livePanels.has(panelDiv) || !panelDiv.isConnected) {
            _chRemovePanelInstance(inst);
            _chSplitInstances.delete(panelDiv);
        }
    }

    for (const target of targets) {
        let inst = _chSplitInstances.get(target.panelDiv);
        if (!inst) {
            const hasSaved = Object.prototype.hasOwnProperty.call(_chSplitEnabled, target.key);
            inst = {
                key: target.key,
                panelDiv: target.panelDiv,
                controls: target.controls,
                highwayCanvas: target.highwayCanvas,
                highwayApi: target.highwayApi,
                enabled: hasSaved ? _chSplitEnabled[target.key] === true : _chEnabled,
                button: null,
                canvas: null,
                ctx: null,
                dismissBtn: null,
                summaryBtn: null,
                summaryPanel: null,
                drawErrorLogged: false,
                cssWidth: 0,
                cssHeight: 0,
                scratch: {
                    clear: true,
                    visible: [],
                    unique: [],
                    candidates: [],
                    upcoming: [],
                    itemPool: [],
                },
            };
            inst.errorState = {
                get logged() { return inst.drawErrorLogged; },
                set logged(value) { inst.drawErrorLogged = value; },
            };
            _chSplitInstances.set(target.panelDiv, inst);
        } else {
            const highwayChanged = inst.highwayApi !== target.highwayApi;
            if (highwayChanged) {
                _chReleaseReservedLayout(inst.highwayApi, inst.highwayCanvas);
                inst.drawErrorLogged = false;
            }
            inst.key = target.key;
            inst.controls = target.controls;
            inst.highwayCanvas = target.highwayCanvas;
            inst.highwayApi = target.highwayApi;
            if (Object.prototype.hasOwnProperty.call(_chSplitEnabled, target.key)) {
                inst.enabled = _chSplitEnabled[target.key] === true;
            }
        }

        _chEnsurePanelButton(inst);
        if (inst.enabled) {
            if (!inst.highwayApi) {
                _chRemovePanelCanvas(inst);
            } else {
                _chCreatePanelCanvas(inst);
            }
        } else {
            _chRemovePanelCanvas(inst);
        }
    }

    _chUpdateButton();
    _chResizePanels();
    if (Array.from(_chSplitInstances.values()).some((inst) => inst.enabled && inst.canvas)) {
        _chEnsureAnimationLoop();
    }
}

/**
 * Resize the canvas to match the player and keep it just above the controls.
 */
function _chResize() {
    if (!_chCanvas) return;
    const target = _chPlayerTarget();
    if (!target) return;
    const size = _chResizeSurface({
        host: target.player,
        controls: target.layoutControls,
        highwayCanvas: document.getElementById('highway'),
        highwayApi: target.highwayApi,
        canvas: _chCanvas,
        ctx: _chCtx,
        dismissBtn: _chDismissBtn,
        summaryBtn: _chSummaryBtn,
        summaryPanel: _chSummaryPanel,
        minHeight: 120,
        heightFactor: 0.15,
        dismissOffset: 30,
    });
    if (size) {
        _chMainCssWidth = size.width;
        _chMainCssHeight = size.height;
    }
}

/**
 * Window resize listener entry point.
 */
function _chResizeAll() {
    _chResize();
    _chResizePanels();
}

/**
 * Render one overlay frame and schedule the next one while enabled.
 */
function _chDrawSurface(canvas, ctx, width, height, highwayApi, errorState, onError, scratch) {
    if (!canvas || !ctx || !highwayApi) return false;
    return _chDrawArea(
        ctx,
        width,
        height,
        highwayApi,
        errorState,
        onError,
        scratch,
    );
}

function _chDraw() {
    _chAnimationId = null;
    if (!_chHasDrawableSurface()) return;

    let hasSurface = false;

    if (_chEnabled && _chCanvas && _chCtx && _chHighwayIsVisible(_chMainHighwayCanvas)) {
        hasSurface = _chDrawSurface(
            _chCanvas,
            _chCtx,
            _chMainCssWidth,
            _chMainCssHeight,
            window.highway,
            _chMainErrorState,
            () => _chSetEnabled(false),
            _chMainScratch,
        ) || hasSurface;
    }

    for (const inst of _chSplitInstances.values()) {
        if (!inst.enabled) continue;
        if (!inst.canvas || !inst.ctx) continue;
        if (!_chHighwayIsVisible(inst.highwayCanvas)) continue;
        hasSurface = _chDrawSurface(
            inst.canvas,
            inst.ctx,
            inst.cssWidth,
            inst.cssHeight,
            inst.highwayApi,
            inst.errorState,
            () => _chSetPanelEnabled(inst, false),
            inst.scratch,
        ) || hasSurface;
    }

    if (_chHasDrawableSurface() && hasSurface) {
        _chAnimationId = requestAnimationFrame(_chDraw);
    }
}

/**
 * Reconcile the singleton button/canvas with the current player DOM.
 */
function _chSyncTargets() {
    _chAttachCanvasReplacedListener();
    _chAttachHighwayVisibilityListener();
    _chInstallCreateHighwayHook();
    for (const [canvas] of Array.from(_chHighwaysByCanvas.entries())) {
        if (!canvas.isConnected) _chHighwaysByCanvas.delete(canvas);
    }

    const splitActive = _chIsSplitActive();
    if (splitActive) {
        _chRemoveCanvas();
        _chRemoveButton();
        _chSyncPanelTargets();
        _chContributeDiagnostics();
        return;
    }

    _chRemoveAllPanelInstances();
    if (_chActiveScreenId && _chActiveScreenId !== 'player') {
        _chRemoveCanvas();
        _chRemoveButton();
        _chContributeDiagnostics();
        return;
    }

    const target = _chPlayerTarget();
    if (!target) {
        _chRemoveCanvas();
        _chRemoveButton();
        _chContributeDiagnostics();
        return;
    }

    if (_chButton && _chButton.parentNode !== target.controls) {
        _chRemoveButton();
    }
    if (_chCanvas && _chCanvas.parentNode !== target.player) {
        _chRemoveCanvas();
    }

    _chInjectButton();
    _chUpdateButton();
    if (_chEnabled) {
        if (!_chCanvas) {
            _chCreateCanvas();
        } else {
            _chResize();
            // The canvas can survive a song/player transition after its
            // requestAnimationFrame loop was cancelled. Reusing it must
            // restart rendering just like creating or toggling it does.
            _chEnsureAnimationLoop();
        }
    } else {
        _chRemoveCanvas();
    }
    _chContributeDiagnostics();
}

/**
 * Install the global resize listener once for this plugin instance.
 */
function _chAttachResizeListener() {
    if (_chResizeListenerInstalled) return;
    window.addEventListener('resize', _chResizeAll);
    _chResizeListenerInstalled = true;
}

function _chAttachCanvasReplacedListener() {
    if (_chCanvasReplacedHandler) return;
    if (!window.feedBack || typeof window.feedBack.on !== 'function') return;
    _chCanvasReplacedHandler = _chHandleCanvasReplaced;
    try {
        window.feedBack.on('highway:canvas-replaced', _chCanvasReplacedHandler);
    } catch (_) {
        _chCanvasReplacedHandler = null;
    }
}

function _chAttachHighwayVisibilityListener() {
    if (_chHighwayVisibilityHandler) return;
    if (!window.feedBack || typeof window.feedBack.on !== 'function') return;
    _chHighwayVisibilityHandler = _chHandleHighwayVisibility;
    try {
        window.feedBack.on('highway:visibility', _chHighwayVisibilityHandler);
    } catch (_) {
        _chHighwayVisibilityHandler = null;
    }
}

/**
 * Coalesce mutation observer bursts into a single target sync.
 */
function _chScheduleSync() {
    if (_chSyncQueueTimer != null) return;
    _chSyncQueueTimer = window.setTimeout(() => {
        _chSyncQueueTimer = null;
        _chSyncTargets();
    }, 0);
}

function _chAttachScreenChangedListener() {
    if (_chScreenChangedHandler) return;
    if (!window.feedBack || typeof window.feedBack.on !== 'function') return;
    _chScreenChangedHandler = (event) => {
        const nextId = event && event.detail && event.detail.id;
        if (typeof nextId === 'string') _chActiveScreenId = nextId;
        _chScheduleSync();
    };
    window.feedBack.on('screen:changed', _chScreenChangedHandler);
}

function _chAttachSongReadyListener() {
    if (_chSongReadyHandler) return;
    if (!window.feedBack || typeof window.feedBack.on !== 'function') return;
    _chSongReadyHandler = _chScheduleSync;
    window.feedBack.on('song:ready', _chSongReadyHandler);
}

function _chContributeDiagnostics() {
    const diagnostics = window.feedBack && window.feedBack.diagnostics;
    if (!diagnostics || typeof diagnostics.contribute !== 'function') return;
    let enabledPanels = 0;
    let visiblePanels = 0;
    for (const inst of _chSplitInstances.values()) {
        if (inst.enabled) enabledPanels += 1;
        if (inst.enabled && _chHighwayIsVisible(inst.highwayCanvas)) visiblePanels += 1;
    }
    try {
        diagnostics.contribute('chordsstrip', {
            schema: 'chordsstrip.client_diag.v1',
            enabled: _chEnabled,
            active_screen: _chActiveScreenId,
            main_surface: !!_chCanvas,
            main_highway_visible: _chHighwayIsVisible(_chMainHighwayCanvas),
            split_instances: _chSplitInstances.size,
            split_enabled: enabledPanels,
            split_visible: visiblePanels,
            animation_active: _chAnimationId != null,
        });
    } catch (_) { /* diagnostics must never affect the overlay */ }
}

/**
 * Start all DOM hooks needed by the chords overlay.
 */
function _chBoot() {
    if (typeof document.querySelector === 'function') {
        const activeScreen = document.querySelector('.screen.active');
        if (activeScreen && activeScreen.id) _chActiveScreenId = activeScreen.id;
    }
    _chInstallCreateHighwayHook();
    _chAttachResizeListener();
    _chAttachCanvasReplacedListener();
    _chAttachHighwayVisibilityListener();
    _chAttachScreenChangedListener();
    _chAttachSongReadyListener();
    _chSyncTargets();
}

/**
 * Select currently relevant chords and draw their diagram cards.
 */
function _chDrawChordCandidate(
    chordCtx,
    item,
    width,
    verticalMargin,
    outerWidth,
    boxHeight,
    stringCount,
    mirrored,
) {
    if (!item || item.boxLeft > width || item.boxLeft + outerWidth < 0) return;
    drawChordDiagramStyle(
        chordCtx,
        item.boxLeft,
        verticalMargin,
        outerWidth,
        boxHeight,
        item.chordName,
        item.frets,
        item.fingers,
        stringCount,
        mirrored,
        item.opacity,
    );
}

function drawChordBoxes(
    chordCtx,
    width,
    height,
    chords,
    chordTemplates,
    now,
    highwayApi = window.highway,
    scratch = null,
) {
    if (!chordCtx) return;
    if (!Array.isArray(chords) || chords.length === 0) return;
    if (!chordTemplates) return;

    const W = width;
    const H = height;
    if (W === 0 || H === 0) return;
    const work = scratch && Array.isArray(scratch.visible)
        ? scratch
        : { visible: [], unique: [], candidates: [], upcoming: [], itemPool: [] };

    const hitX = W * HIT_LINE_FRAC;
    const tMin = now - BEHIND;
    const tMax = now + AHEAD;

    // Keep the last chord that has already started even when it lies before
    // the BEHIND window. Otherwise, during a gap between chord events, the
    // first upcoming chord becomes `activeIndex = 0` below and is incorrectly
    // pinned to the hit line before its timestamp.
    const firstAtOrAfterNow = lowerBoundTime(chords, now);
    const exactNow = firstAtOrAfterNow < chords.length
        && chords[firstAtOrAfterNow]?.t === now;
    const currentIndex = exactNow ? firstAtOrAfterNow : firstAtOrAfterNow - 1;
    const windowStartIndex = lowerBoundTime(chords, tMin);
    const firstVisibleIndex = currentIndex >= 0
        ? Math.min(windowStartIndex, currentIndex)
        : windowStartIndex;

    const visible = work.visible;
    visible.length = 0;
    for (let i = firstVisibleIndex; i < chords.length; i++) {
        const ch = chords[i];
        if (!ch || typeof ch.t !== 'number') continue;
        if (ch.t > tMax) break;
        visible.push(ch);
    }
    if (!visible.length) return;

    const unique = work.unique;
    unique.length = 0;
    let lastChordName = null;
    for (const ch of visible) {
        const template = chordTemplates[ch.id] ?? chordTemplates[Number(ch.id)];
        const chordName = resolveChordTemplateLabel(template, ch.id);
        if (chordName !== lastChordName) {
            unique.push(ch);
            lastChordName = chordName;
        }
    }
    if (!unique.length) return;

    const verticalMargin = Math.max(6, Math.round(H * 0.06));
    const boxHeight = Math.max(1, H - verticalMargin * 2);

    let activeIndex = -1;
    for (let i = 0; i < unique.length; i++) {
        if (unique[i].t <= now) activeIndex = i;
        else break;
    }
    if (activeIndex < 0) activeIndex = 0;
    const candidates = work.candidates;
    candidates.length = 0;
    for (let index = 0; index < unique.length; index++) {
        const ch = unique[index];
        const isCurrent = index === activeIndex;
        const template = chordTemplates[ch.id] ?? chordTemplates[Number(ch.id)];
        if (!template) continue;

        const chordName = resolveChordTemplateLabel(template, ch.id);
        const frets = Array.isArray(template.frets) ? template.frets : [];
        const fingers = Array.isArray(template.fingers) ? template.fingers : [];

        if (chordName.startsWith('Chord ') || frets.every(f => f === -1 || f === null || f === undefined)) {
            continue;
        }

        const dt = now - ch.t;
        const fadeOutAfter = 0.22;
        if (!isCurrent && dt >= fadeOutAfter) continue;

        const approach = dt < 0
            ? 1 - Math.min(-dt, AHEAD) / AHEAD
            : Math.max(0, 1 - Math.min(dt, BEHIND) / BEHIND);

        const itemIndex = candidates.length;
        const item = work.itemPool[itemIndex] || (work.itemPool[itemIndex] = {});
        item.ch = ch;
        item.isCurrent = isCurrent;
        item.template = template;
        item.chordName = chordName;
        item.frets = frets;
        item.fingers = fingers;
        item.trueX = isCurrent ? hitX : timeX(ch.t, now, W);
        item.opacity = isCurrent ? 1 : Math.max(0.4, 0.4 + 0.6 * approach);
        candidates.push(item);
    }
    if (!candidates.length) return;

    let active = candidates[0];
    const upcoming = work.upcoming;
    upcoming.length = 0;
    for (const item of candidates) {
        if (item.isCurrent) active = item;
        else if (item.ch.t > now) upcoming.push(item);
    }

    // Keep card geometry stable while new chords enter the look-ahead window.
    // Deriving the width/spacing from `upcoming.length` made the whole tail
    // jump backwards every time another chord appeared at the right edge.
    // Cards that do not fit yet remain clipped beyond the edge and enter the
    // canvas naturally as their timestamps approach.
    const gap = 7;
    const baseDiagramWidth = Math.max(88, Math.min(W * 0.32, boxHeight * CHORD_CARD_BASE_TO_HEIGHT));
    const outerWidth = baseDiagramWidth + CHORD_CARD_HORIZONTAL_FRAME;

    active.displayCenter = hitX;
    active.boxLeft = active.displayCenter - outerWidth / 2;
    let previousRight = active.boxLeft + outerWidth;
    for (const item of upcoming) {
        const desiredLeft = item.trueX - outerWidth / 2;
        item.boxLeft = Math.max(desiredLeft, previousRight + gap);
        item.displayCenter = item.boxLeft + outerWidth / 2;
        previousRight = item.boxLeft + outerWidth;
    }

    chordCtx.save();
    chordCtx.strokeStyle = 'rgba(232,192,64,0.38)';
    chordCtx.lineWidth = 1;
    for (const item of upcoming) {
        if (Math.abs(item.displayCenter - item.trueX) < 2) continue;
        const connectorY = H - Math.max(2, verticalMargin * 0.35);
        chordCtx.beginPath();
        chordCtx.moveTo(item.trueX, connectorY);
        chordCtx.lineTo(item.displayCenter, connectorY);
        chordCtx.lineTo(item.displayCenter, connectorY - 5);
        chordCtx.stroke();
    }
    chordCtx.restore();

    const mirrored = resolveStringMirror(highwayApi);
    const stringCount = Math.max(1, resolveStringCount(highwayApi));

    // Farther cards first; the current chord is always the top-most card.
    for (let i = upcoming.length - 1; i >= 0; i--) {
        _chDrawChordCandidate(
            chordCtx,
            upcoming[i],
            W,
            verticalMargin,
            outerWidth,
            boxHeight,
            stringCount,
            mirrored,
        );
    }
    _chDrawChordCandidate(
        chordCtx,
        active,
        W,
        verticalMargin,
        outerWidth,
        boxHeight,
        stringCount,
        mirrored,
    );
}

/**
 * Tear down all DOM hooks and UI created by this plugin evaluation.
 */
function _chCleanup() {
    if (_chBootListener) {
        document.removeEventListener('DOMContentLoaded', _chBootListener);
        if (_chState.bootListener === _chBootListener) {
            delete _chState.bootListener;
        }
        _chBootListener = null;
    }
    if (_chSyncQueueTimer != null) {
        window.clearTimeout(_chSyncQueueTimer);
        _chSyncQueueTimer = null;
    }
    if (_chResizeListenerInstalled) {
        window.removeEventListener('resize', _chResizeAll);
        _chResizeListenerInstalled = false;
    }
    if (_chCanvasReplacedHandler
        && window.feedBack
        && typeof window.feedBack.off === 'function') {
        try { window.feedBack.off('highway:canvas-replaced', _chCanvasReplacedHandler); }
        catch (_) { /* best-effort cleanup */ }
    }
    _chCanvasReplacedHandler = null;
    if (_chHighwayVisibilityHandler
        && window.feedBack
        && typeof window.feedBack.off === 'function') {
        try { window.feedBack.off('highway:visibility', _chHighwayVisibilityHandler); }
        catch (_) { /* best-effort cleanup */ }
    }
    _chHighwayVisibilityHandler = null;
    if (_chScreenChangedHandler
        && window.feedBack
        && typeof window.feedBack.off === 'function') {
        try { window.feedBack.off('screen:changed', _chScreenChangedHandler); }
        catch (_) { /* best-effort cleanup */ }
    }
    _chScreenChangedHandler = null;
    if (_chSongReadyHandler
        && window.feedBack
        && typeof window.feedBack.off === 'function') {
        try { window.feedBack.off('song:ready', _chSongReadyHandler); }
        catch (_) { /* best-effort cleanup */ }
    }
    _chSongReadyHandler = null;
    _chRemoveCanvas();
    _chRemoveButton();
    _chRemoveAllPanelInstances();
    if (_chPlayerPositionRestore) {
        const { player, position } = _chPlayerPositionRestore;
        if (player && player.style.position === 'relative') {
            player.style.position = position || '';
        }
        _chPlayerPositionRestore = null;
    }
    _chVisibilityByCanvas.clear();
    _chContributeDiagnostics();
    if (_chState.impl && _chState.impl.token === _chImplToken) {
        _chState.impl = null;
    }
    if (_chState.cleanup === _chCleanup) {
        delete _chState.cleanup;
        delete _chState.syncTargets;
    }
}

_chState.impl = {
    token: _chImplToken,
    rememberHighway: _chRememberHighway,
    forgetHighway: _chForgetHighway,
    wrapHighwayApi: _chWrapHighwayApi,
    scheduleSync: _chScheduleSync,
    resizeAll() {
        if (!_chReserveResizeReentry) _chResizeAll();
    },
};
_chState.cleanup = _chCleanup;
_chState.syncTargets = _chSyncTargets;

console.log('[chordsstrip] loaded');
if (document.readyState === 'loading') {
    _chBootListener = () => {
        if (_chState.bootListener === _chBootListener) {
            delete _chState.bootListener;
        }
        _chBootListener = null;
        if (_chState.impl && _chState.impl.token === _chImplToken) {
            _chBoot();
        }
    };
    if (_chState.bootListener) {
        document.removeEventListener('DOMContentLoaded', _chState.bootListener);
    }
    _chState.bootListener = _chBootListener;
    document.addEventListener('DOMContentLoaded', _chBootListener, { once: true });
} else {
    _chBoot();
}
})();
