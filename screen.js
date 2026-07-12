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
let _chAnimationId = null;
let _chDrawErrorLogged = false;
let _chResizeListenerInstalled = false;
let _chSyncQueueTimer = null;
let _chSplitInstances = new Map();
let _chDrawHookHighway = null;
let _chCanvasReplacedHandler = null;
let _chScreenChangedHandler = null;
let _chSongReadyHandler = null;
let _chReserveResizeReentry = false;

const _chHighwaysByCanvas = _chState.highwaysByCanvas || (_chState.highwaysByCanvas = new Map());
const _chSplitEnabled = _chState.splitEnabled || (_chState.splitEnabled = {});

const AHEAD = 3;
const BEHIND = 0.3;
const HIT_LINE_FRAC = 0.10;
const CHORD_CANVAS_BG = 'rgba(6,10,18,0.5)';
const CHORD_CANVAS_RADIUS = 12;
const CHORD_CANVAS_BORDER = 'rgba(232,192,64,0.78)';
const CHORD_CANVAS_BORDER_WIDTH = 2;
const CHORD_CANVAS_CONTENT_INSET = 6;
const TIMELINE_MIN_HEIGHT = 26;
const TIMELINE_MAX_HEIGHT = 46;
const _chApiWrapToken = {};
const CHORD_CANVAS_STYLE =
    'position:absolute;left:0;right:0;pointer-events:none;box-sizing:border-box;';
const CHORD_DISMISS_STYLE =
    'position:absolute;right:8px;display:flex;align-items:center;justify-content:center;' +
    'background:rgba(8,8,16,0.85);border:1px solid rgba(100,100,130,0.5);' +
    'border-radius:4px;color:#aaa;cursor:pointer;pointer-events:auto;';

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
        for (const beat of beats) {
            const beatTime = typeof beat?.time === 'number' ? beat.time : beat?.t;
            if (typeof beatTime !== 'number' || beatTime < tMin) continue;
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
    const songInfo = highwayApi && typeof highwayApi.getSongInfo === 'function'
        ? highwayApi.getSongInfo() : null;
    return Array.isArray(songInfo?.tuning) && songInfo.tuning.length > 0
        ? songInfo.tuning.length
        : 6;
}

/**
 * Draw one compact chord diagram card, including title, nut/fret grid,
 * open/muted markers, fretted dots, finger labels, and a barre hint.
 */
function drawChordDiagramStyle(ctx, x, y, width, height, chordName, frets, fingers, stringCount, inverted, opacity = 1) {
    const COLS = Math.max(1, Math.min(stringCount, 12));
    const ROWS = 4;
    const playedFrets = frets.filter(f => typeof f === 'number' && f > 0);
    const minFret = playedFrets.length > 0 ? Math.min(...playedFrets) : 1;
    const maxFret = playedFrets.length > 0 ? Math.max(...playedFrets) : 1;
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
        const strIdx = inverted ? (COLS - 1 - col) : col;
        const t = COLS > 1 ? strIdx / (COLS - 1) : 1;
        ctx.lineWidth = Math.max(0.5, CELL * (0.05 + t * 0.10));
        ctx.strokeStyle = 'rgba(255,255,255,0.3)';
        ctx.beginPath();
        ctx.moveTo(gx + col * cellX, gy);
        ctx.lineTo(gx + col * cellX, gy + ROWS * cellY);
        ctx.stroke();
    }

    const getStrIdx = col => inverted ? (COLS - 1 - col) : col;
    const startFretCols = [];
    for (let col = 0; col < COLS; col++) {
        if (frets[getStrIdx(col)] === displayStartFret) startFretCols.push(col);
    }
    const longestConsecutiveRun = (arr) => {
        let bestStart = 0, bestLen = 0;
        let curStart = 0, curLen = 0;
        for (let i = 0; i < arr.length; i++) {
            if (i === 0 || arr[i] !== arr[i - 1] + 1) {
                curStart = i;
                curLen = 1;
            } else {
                curLen += 1;
            }
            if (curLen > bestLen) {
                bestLen = curLen;
                bestStart = curStart;
            }
        }
        return { start: bestStart, len: bestLen };
    };
    const barreRun = longestConsecutiveRun(startFretCols);
    let hasBarreArc = barreRun.len >= 2;
    let barreMinCol = hasBarreArc ? startFretCols[barreRun.start] : -1;
    let barreMaxCol = hasBarreArc ? startFretCols[barreRun.start + barreRun.len - 1] : -1;
    const MIN_BARRE_SPAN = Math.min(COLS - 1, 4);
    if (startFretCols.length >= 2) {
        const minC = startFretCols[0];
        const maxC = startFretCols[startFretCols.length - 1];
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
    return { player, controls, layoutControls, highwayApi: window.highway };
}

function _chIsSplitActive() {
    const ss = window.feedBackSplitscreen;
    if (ss && typeof ss.isActive === 'function') {
        try { return !!ss.isActive(); } catch (_) { return false; }
    }
    return !!document.getElementById('splitscreen-wrap');
}

function _chRememberHighway(canvas, highwayApi) {
    if (!canvas || !highwayApi) return;
    if (_chHighwaysByCanvas.get(canvas) === highwayApi
        && canvas.__chordsStripHighway === highwayApi) {
        return;
    }
    _chHighwaysByCanvas.set(canvas, highwayApi);
    canvas.__chordsStripHighway = highwayApi;
    _chScheduleSync();
}

function _chForgetHighway(highwayApi) {
    for (const [canvas, api] of Array.from(_chHighwaysByCanvas.entries())) {
        if (api === highwayApi || !canvas.isConnected) {
            if (canvas.__chordsStripHighway === highwayApi) {
                delete canvas.__chordsStripHighway;
            }
            _chHighwaysByCanvas.delete(canvas);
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
    _chRememberHighway(newCanvas, highwayApi);
}

function _chWrapHighwayApi(highwayApi) {
    if (!highwayApi || highwayApi.__chordsStripWrapToken === _chApiWrapToken) return highwayApi;

    if (!highwayApi.__chordsStripOriginalInit && typeof highwayApi.init === 'function') {
        highwayApi.__chordsStripOriginalInit = highwayApi.init;
    }
    if (!highwayApi.__chordsStripOriginalStop && typeof highwayApi.stop === 'function') {
        highwayApi.__chordsStripOriginalStop = highwayApi.stop;
    }
    if (!highwayApi.__chordsStripOriginalResize && typeof highwayApi.resize === 'function') {
        highwayApi.__chordsStripOriginalResize = highwayApi.resize;
    }

    const origInit = highwayApi.__chordsStripOriginalInit;
    if (origInit) {
        highwayApi.init = function(canvas, ...rest) {
            // Register before init: WebGL visualizations can replace the canvas
            // during init(), and the canvas-replaced event needs this mapping.
            _chRememberHighway(canvas, this);
            const result = origInit.call(this, canvas, ...rest);
            if (canvas && canvas.isConnected) {
                _chRememberHighway(canvas, this);
            } else {
                _chScheduleSync();
            }
            return result;
        };
    }

    const origStop = highwayApi.__chordsStripOriginalStop;
    if (origStop) {
        highwayApi.stop = function(...args) {
            _chForgetHighway(this);
            return origStop.apply(this, args);
        };
    }

    const origResize = highwayApi.__chordsStripOriginalResize;
    if (origResize) {
        highwayApi.resize = function(...args) {
            const result = origResize.apply(this, args);
            if (!_chReserveResizeReentry) {
                _chReserveResizeReentry = true;
                try { _chResizeAll(); }
                finally { _chReserveResizeReentry = false; }
            }
            return result;
        };
    }

    highwayApi.__chordsStripWrapToken = _chApiWrapToken;
    return highwayApi;
}

function _chUnwrapHighwayApi(highwayApi) {
    if (!highwayApi || highwayApi.__chordsStripWrapToken !== _chApiWrapToken) return;
    if (highwayApi.__chordsStripOriginalInit) {
        highwayApi.init = highwayApi.__chordsStripOriginalInit;
    }
    if (highwayApi.__chordsStripOriginalStop) {
        highwayApi.stop = highwayApi.__chordsStripOriginalStop;
    }
    if (highwayApi.__chordsStripOriginalResize) {
        highwayApi.resize = highwayApi.__chordsStripOriginalResize;
    }
    delete highwayApi.__chordsStripWrapToken;
}

function _chInstallCreateHighwayHook() {
    if (typeof window.createHighway === 'function'
        && window.createHighway !== _chState.createHighwayWrapper) {
        const original = window.createHighway;
        const wrapper = function(...args) {
            return _chWrapHighwayApi(original.apply(this, args));
        };
        wrapper.__chordsStripOriginal = original;
        window.createHighway = wrapper;
        _chState.createHighwayOriginal = original;
        _chState.createHighwayWrapper = wrapper;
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

    const attach = (el) => {
        if (before && before.parentNode === host) host.insertBefore(el, before);
        else host.appendChild(el);
    };
    attach(canvas);
    attach(dismissBtn);

    return { canvas, dismissBtn, ctx: canvas.getContext('2d') };
}

function _chRemoveOverlaySurface(surface) {
    if (!surface) return;
    if (surface.canvas) surface.canvas.remove();
    if (surface.dismissBtn) surface.dismissBtn.remove();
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
    minHeight,
    heightFactor,
    dismissOffset,
}) {
    if (!host || !host.isConnected || !canvas) return;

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
}

function _chShouldUseDrawHook(_highwayApi) {
    // Keep Chords Strip renderer-agnostic: a DOM overlay works with 2D,
    // 3D, and visualization plugins that do not forward highway draw hooks.
    return false;
}

function _chDrawArea(ctx, width, height, highwayApi, errorState, onError, options = {}) {
    const W = Math.max(0, width || 0);
    const H = Math.max(0, height || 0);
    if (!ctx || !highwayApi || W <= 0 || H <= 0) return false;

    let surfaceSaved = false;
    try {
        if (options.clear !== false) {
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
            { clientWidth: W, clientHeight: chordAreaHeight },
            chords,
            chordTemplates,
            now,
            highwayApi,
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

function _chDrawHook(ctx, width, height) {
    if (!_chEnabled || !ctx) return;
    const highwayApi = _chDrawHookHighway || window.highway;
    if (!_chShouldUseDrawHook(highwayApi)) return;

    const W = Math.max(0, width || 0);
    const H = Math.max(0, height || 0);
    if (W <= 0 || H <= 0) return;

    const stripH = Math.max(1, Math.min(H, Math.max(120, H * 0.15)));
    ctx.save();
    ctx.translate(0, H - stripH);
    _chDrawArea(
        ctx,
        W,
        stripH,
        highwayApi,
        {
            get logged() { return _chDrawErrorLogged; },
            set logged(v) { _chDrawErrorLogged = v; },
        },
        () => _chSetEnabled(false),
        { clear: false },
    );
    ctx.restore();
}

function _chCreatePanelDrawHook(inst) {
    return function(ctx, width, height) {
        if (!inst || !inst.enabled || !ctx) return;
        const highwayApi = inst.highwayApi;
        if (!_chShouldUseDrawHook(highwayApi)) return;

        const W = Math.max(0, width || 0);
        const H = Math.max(0, height || 0);
        if (W <= 0 || H <= 0) return;

        const stripH = Math.max(1, Math.min(H, Math.max(70, H * 0.18)));
        ctx.save();
        ctx.translate(0, H - stripH);
        _chDrawArea(
            ctx,
            W,
            stripH,
            highwayApi,
            {
                get logged() { return inst.drawErrorLogged; },
                set logged(v) { inst.drawErrorLogged = v; },
            },
            () => _chSetPanelEnabled(inst, false),
            { clear: false },
        );
        ctx.restore();
    };
}

function _chEnsureDrawHook(highwayApi) {
    if (!_chShouldUseDrawHook(highwayApi)) return false;
    if (_chDrawHookHighway === highwayApi) return true;

    _chRemoveDrawHook();
    try {
        highwayApi.addDrawHook(_chDrawHook);
        _chDrawHookHighway = highwayApi;
        return true;
    } catch (err) {
        console.warn('[chordsstrip] failed to install highway draw hook:', err);
        _chDrawHookHighway = null;
        return false;
    }
}

function _chRemoveDrawHook() {
    if (!_chDrawHookHighway) return;
    if (typeof _chDrawHookHighway.removeDrawHook === 'function') {
        try { _chDrawHookHighway.removeDrawHook(_chDrawHook); }
        catch (_) { /* best-effort cleanup */ }
    }
    _chDrawHookHighway = null;
}

function _chEnsurePanelDrawHook(inst) {
    if (!inst || !_chShouldUseDrawHook(inst.highwayApi)) return false;
    if (inst.drawHook && inst.drawHookHighway === inst.highwayApi) return true;

    _chRemovePanelDrawHook(inst);
    inst.drawHook = _chCreatePanelDrawHook(inst);
    inst.drawHookHighway = inst.highwayApi;
    try {
        inst.highwayApi.addDrawHook(inst.drawHook);
        return true;
    } catch (err) {
        console.warn('[chordsstrip] failed to install panel draw hook:', err);
        inst.drawHook = null;
        inst.drawHookHighway = null;
        return false;
    }
}

function _chRemovePanelDrawHook(inst) {
    if (!inst || !inst.drawHookHighway || !inst.drawHook) return;
    if (typeof inst.drawHookHighway.removeDrawHook === 'function') {
        try { inst.drawHookHighway.removeDrawHook(inst.drawHook); }
        catch (_) { /* best-effort cleanup */ }
    }
    inst.drawHook = null;
    inst.drawHookHighway = null;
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

    btn.textContent = compact ? 'Chords' : (enabled ? 'Chords on' : 'Chords');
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
    return _chEnabled || Array.from(_chSplitInstances.values()).some((inst) => inst.enabled);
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
            _chRemovePanelDrawHook(inst);
            _chRemovePanelCanvas(inst);
        } else if (_chEnsurePanelDrawHook(inst)) {
            _chRemovePanelCanvas(inst);
        } else {
            _chRemovePanelDrawHook(inst);
            _chCreatePanelCanvas(inst);
        }
    } else {
        _chRemovePanelDrawHook(inst);
        _chRemovePanelCanvas(inst);
    }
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
        _chRemoveDrawHook();
        _chRemoveCanvas();
        for (const inst of _chSplitInstances.values()) {
            _chRemovePanelDrawHook(inst);
            _chRemovePanelCanvas(inst);
        }
    }
}

/**
 * Create the overlay canvas and dismiss button above the player controls.
 */
function _chCreateCanvas() {
    if (_chCanvas) return;
    _chRemoveDrawHook();
    if (_chIsSplitActive()) {
        _chSyncPanelTargets();
        return;
    }
    const target = _chPlayerTarget();
    if (!target) return;
    const { player, controls, layoutControls } = target;

    const hostStyle = window.getComputedStyle(player);
    if (hostStyle.position === 'static') {
        player.style.position = 'relative';
    }

    const surface = _chCreateOverlaySurface({
        host: player,
        before: layoutControls,
        canvasId: 'chords-canvas',
        canvasClass: 'chords-canvas',
        canvasZ: 20,
        dismissId: 'btn-chords-dismiss',
        dismissZ: 21,
        dismissSize: 24,
        dismissFontSize: 12,
        onDismiss: () => _chSetEnabled(false),
    });

    _chCanvas = surface.canvas;
    _chDismissBtn = surface.dismissBtn;
    _chCtx = surface.ctx;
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
    _chRemoveOverlaySurface({ canvas: _chCanvas, dismissBtn: _chDismissBtn });
    _chCanvas = null;
    _chCtx = null;
    _chDismissBtn = null;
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
    if (shouldRelease) {
        _chReleaseReservedLayout(highwayApi, highwayCanvas);
    }
}

function _chRemovePanelInstance(inst) {
    if (!inst) return;
    _chRemovePanelDrawHook(inst);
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
    if (_chAnimationId == null && _chAnyEnabled()) {
        _chAnimationId = requestAnimationFrame(_chDraw);
    }
}

function _chCreatePanelCanvas(inst) {
    if (!inst || inst.canvas) return;
    if (!inst.panelDiv || !inst.panelDiv.isConnected) return;
    _chRemovePanelDrawHook(inst);

    const surface = _chCreateOverlaySurface({
        host: inst.panelDiv,
        canvasClass: 'chords-canvas chords-canvas-panel',
        canvasZ: 6,
        dismissZ: 8,
        dismissSize: 22,
        dismissFontSize: 11,
        onDismiss: () => _chSetPanelEnabled(inst, false),
    });

    inst.canvas = surface.canvas;
    inst.dismissBtn = surface.dismissBtn;
    inst.ctx = surface.ctx;
    inst.drawErrorLogged = false;
    _chResizePanel(inst);
    _chEnsureAnimationLoop();
}

function _chResizePanel(inst) {
    if (!inst || !inst.canvas) return;
    _chResizeSurface({
        host: inst.panelDiv,
        controls: inst.controls,
        highwayCanvas: inst.highwayCanvas,
        highwayApi: inst.highwayApi,
        canvas: inst.canvas,
        ctx: inst.ctx,
        dismissBtn: inst.dismissBtn,
        minHeight: 70,
        heightFactor: 0.18,
        dismissOffset: 28,
    });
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
                drawHook: null,
                drawHookHighway: null,
                drawErrorLogged: false,
            };
            _chSplitInstances.set(target.panelDiv, inst);
        } else {
            const highwayChanged = inst.highwayApi !== target.highwayApi;
            if (highwayChanged) {
                _chReleaseReservedLayout(inst.highwayApi, inst.highwayCanvas);
                _chRemovePanelDrawHook(inst);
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
                _chRemovePanelDrawHook(inst);
                _chRemovePanelCanvas(inst);
            } else if (_chEnsurePanelDrawHook(inst)) {
                _chRemovePanelCanvas(inst);
            } else {
                _chRemovePanelDrawHook(inst);
                _chCreatePanelCanvas(inst);
            }
        } else {
            _chRemovePanelDrawHook(inst);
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
    _chResizeSurface({
        host: target.player,
        controls: target.layoutControls,
        highwayCanvas: document.getElementById('highway'),
        highwayApi: target.highwayApi,
        canvas: _chCanvas,
        ctx: _chCtx,
        dismissBtn: _chDismissBtn,
        minHeight: 120,
        heightFactor: 0.15,
        dismissOffset: 30,
    });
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
function _chDrawSurface(canvas, ctx, highwayApi, errorState, onError) {
    if (!canvas || !ctx || !highwayApi) return false;

    return _chDrawArea(ctx, canvas.clientWidth, canvas.clientHeight, highwayApi, errorState, onError);
}

function _chDraw() {
    _chAnimationId = null;
    if (!_chAnyEnabled()) return;

    let hasSurface = false;

    if (_chEnabled && _chCanvas && _chCtx) {
        hasSurface = _chDrawSurface(
            _chCanvas,
            _chCtx,
            window.highway,
            {
                get logged() { return _chDrawErrorLogged; },
                set logged(v) { _chDrawErrorLogged = v; },
            },
            () => _chSetEnabled(false),
        ) || hasSurface;
    }

    for (const inst of _chSplitInstances.values()) {
        if (!inst.enabled) continue;
        if (!inst.canvas || !inst.ctx) continue;
        hasSurface = _chDrawSurface(
            inst.canvas,
            inst.ctx,
            inst.highwayApi,
            {
                get logged() { return inst.drawErrorLogged; },
                set logged(v) { inst.drawErrorLogged = v; },
            },
            () => _chSetPanelEnabled(inst, false),
        ) || hasSurface;
    }

    if (_chAnyEnabled() && hasSurface) {
        _chAnimationId = requestAnimationFrame(_chDraw);
    }
}

/**
 * Reconcile the singleton button/canvas with the current player DOM.
 */
function _chSyncTargets() {
    _chAttachCanvasReplacedListener();
    _chInstallCreateHighwayHook();
    for (const [canvas] of Array.from(_chHighwaysByCanvas.entries())) {
        if (!canvas.isConnected) _chHighwaysByCanvas.delete(canvas);
    }

    if (_chIsSplitActive()) {
        _chRemoveDrawHook();
        _chRemoveCanvas();
        _chRemoveButton();
        _chSyncPanelTargets();
        return;
    }

    _chRemoveAllPanelInstances();

    const target = _chPlayerTarget();
    if (!target) {
        _chRemoveDrawHook();
        _chRemoveCanvas();
        _chRemoveButton();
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
        if (_chEnsureDrawHook(target.highwayApi)) {
            _chRemoveCanvas();
        } else {
            _chRemoveDrawHook();
            if (!_chCanvas) {
                _chCreateCanvas();
            } else {
                _chResize();
                // The canvas can survive a song/player transition after its
                // requestAnimationFrame loop was cancelled. Reusing it must
                // restart rendering just like creating or toggling it does.
                _chEnsureAnimationLoop();
            }
        }
    } else {
        _chRemoveDrawHook();
        _chRemoveCanvas();
    }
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
    _chScreenChangedHandler = _chScheduleSync;
    window.feedBack.on('screen:changed', _chScreenChangedHandler);
}

function _chAttachSongReadyListener() {
    if (_chSongReadyHandler) return;
    if (!window.feedBack || typeof window.feedBack.on !== 'function') return;
    _chSongReadyHandler = _chScheduleSync;
    window.feedBack.on('song:ready', _chSongReadyHandler);
}

/**
 * Start all DOM hooks needed by the chords overlay.
 */
function _chBoot() {
    _chInstallCreateHighwayHook();
    _chAttachResizeListener();
    _chAttachCanvasReplacedListener();
    _chAttachScreenChangedListener();
    _chAttachSongReadyListener();
    _chSyncTargets();
}

/**
 * Select currently relevant chords and draw their diagram cards.
 */
function drawChordBoxes(chordCtx, chordCanvas, chords, chordTemplates, now, highwayApi = window.highway) {
    if (!chordCtx || !chordCanvas) return;
    if (!Array.isArray(chords) || chords.length === 0) return;
    if (!chordTemplates || !Object.keys(chordTemplates).length) return;

    const W = chordCanvas.clientWidth;
    const H = chordCanvas.clientHeight;
    if (W === 0 || H === 0) return;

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

    const visible = [];
    for (let i = firstVisibleIndex; i < chords.length; i++) {
        const ch = chords[i];
        if (!ch || typeof ch.t !== 'number') continue;
        if (ch.t > tMax) break;
        visible.push(ch);
    }
    if (!visible.length) return;

    const unique = [];
    let lastChordName = null;
    for (const ch of visible) {
        const template = chordTemplates[ch.id] ?? chordTemplates[Number(ch.id)];
        const chordName = (template && template.name) || `Chord ${ch.id}`;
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
    const candidates = unique.map((ch, index) => {
        const isCurrent = index === activeIndex;
        const template = chordTemplates[ch.id] ?? chordTemplates[Number(ch.id)];
        if (!template) return null;

        const chordName = template.name || `Chord ${ch.id}`;
        const frets = Array.isArray(template.frets) ? template.frets : [];
        const fingers = Array.isArray(template.fingers) ? template.fingers : [];

        if (chordName.startsWith('Chord ') || frets.every(f => f === -1 || f === null || f === undefined)) {
            return null;
        }

        const dt = now - ch.t;
        const fadeOutAfter = 0.22;
        if (!isCurrent && dt >= fadeOutAfter) return null;

        const approach = dt < 0
            ? 1 - Math.min(-dt, AHEAD) / AHEAD
            : Math.max(0, 1 - Math.min(dt, BEHIND) / BEHIND);

        return {
            ch,
            isCurrent,
            template,
            chordName,
            frets,
            fingers,
            trueX: isCurrent ? hitX : timeX(ch.t, now, W),
            opacity: isCurrent ? 1 : Math.max(0.4, 0.4 + 0.6 * approach),
        };
    }).filter(Boolean);
    if (!candidates.length) return;

    const active = candidates.find(item => item.isCurrent) || candidates[0];
    const upcoming = candidates
        .filter(item => item !== active && item.ch.t > now)
        .sort((a, b) => a.ch.t - b.ch.t);

    // Keep card geometry stable while new chords enter the look-ahead window.
    // Deriving the width/spacing from `upcoming.length` made the whole tail
    // jump backwards every time another chord appeared at the right edge.
    // Cards that do not fit yet remain clipped beyond the edge and enter the
    // canvas naturally as their timestamps approach.
    const gap = 7;
    const baseDiagramWidth = Math.max(88, Math.min(W * 0.32, boxHeight * 0.9));
    const outerWidth = baseDiagramWidth + 16;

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

    const inverted = typeof highwayApi?.getInverted === 'function'
        ? highwayApi.getInverted() : false;
    const renderItem = (item) => {
        if (!item || item.boxLeft > W || item.boxLeft + outerWidth < 0) return;
        const stringCount = Math.max(4, item.frets.length || resolveStringCount(highwayApi));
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
            inverted,
            item.opacity,
        );
    };

    // Farther cards first; the current chord is always the top-most card.
    for (let i = upcoming.length - 1; i >= 0; i--) {
        renderItem(upcoming[i]);
    }
    renderItem(active);
}

/**
 * Tear down all DOM hooks and UI created by this plugin evaluation.
 */
function _chCleanup() {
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
    _chRemoveDrawHook();
    _chRemoveCanvas();
    _chRemoveButton();
    _chRemoveAllPanelInstances();
    const seenHighways = new Set(_chHighwaysByCanvas.values());
    if (window.highway) seenHighways.add(window.highway);
    for (const highwayApi of seenHighways) {
        _chUnwrapHighwayApi(highwayApi);
    }
    if (_chState.createHighwayWrapper
        && window.createHighway === _chState.createHighwayWrapper) {
        window.createHighway = _chState.createHighwayOriginal;
    }
    if (_chState.playSongWrapper
        && window.playSong === _chState.playSongWrapper) {
        window.playSong = _chState.playSongOriginal;
    }
    if (_chState.cleanup === _chCleanup) {
        delete _chState.cleanup;
        delete _chState.syncTargets;
        delete _chState.createHighwayOriginal;
        delete _chState.createHighwayWrapper;
        delete _chState.playSongOriginal;
        delete _chState.playSongWrapper;
    }
}

// Hooks

/**
 * Wrap playSong once so a newly loaded song refreshes the overlay target.
 */
function _chInstallPlaySongHook() {
    // Idempotency: if screen.js is re-evaluated, don't re-wrap playSong.
    if (_chState.playSongWrapper && window.playSong === _chState.playSongWrapper) return;

    const origPlaySong = typeof window.playSong === 'function'
        ? window.playSong
        : async function() {};
    const wrapper = async function(filename, arrangement) {
        await origPlaySong(filename, arrangement);
        const chords = window.__feedbackChordsStrip;
        if (chords && typeof chords.syncTargets === 'function') {
            chords.syncTargets();
        }
    };
    _chState.playSongOriginal = origPlaySong;
    _chState.playSongWrapper = wrapper;
    window.playSong = wrapper;
}

_chState.cleanup = _chCleanup;
_chState.syncTargets = _chSyncTargets;
_chInstallPlaySongHook();

console.log('[chordsstrip] loaded');
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _chBoot, { once: true });
} else {
    _chBoot();
}
})();
