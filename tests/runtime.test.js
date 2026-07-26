const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'screen.js'), 'utf8');

function sourceWithTestExports() {
    const marker = '\n})();';
    const index = source.lastIndexOf(marker);
    assert.notEqual(index, -1);
    return source.slice(0, index)
        + '\nwindow.__chordsStripTest = { resolveChordTemplateLabel, chordsButtonLabel, _chCollectChordSummary };'
        + source.slice(index);
}

function makeHarness() {
    const domReady = new Set();
    const windowEvents = new Map();
    let createCalls = 0;

    const originalCreateHighway = () => {
        createCalls += 1;
        return {
            init() {},
            stop() {},
            resize() {},
        };
    };
    const window = {
        localStorage: {
            getItem: () => null,
            setItem() {},
        },
        createHighway: originalCreateHighway,
        playSong: async () => 42,
        addEventListener(type, fn) {
            windowEvents.set(type, fn);
        },
        removeEventListener(type, fn) {
            if (windowEvents.get(type) === fn) windowEvents.delete(type);
        },
        getComputedStyle: () => ({ position: 'relative' }),
        devicePixelRatio: 1,
    };
    window.window = window;

    const document = {
        readyState: 'loading',
        querySelector: () => null,
        getElementById: () => null,
        addEventListener(type, fn) {
            if (type === 'DOMContentLoaded') domReady.add(fn);
        },
        removeEventListener(type, fn) {
            if (type === 'DOMContentLoaded') domReady.delete(fn);
        },
    };
    const context = vm.createContext({
        window,
        document,
        console: { log() {}, warn() {} },
        requestAnimationFrame: () => 1,
        cancelAnimationFrame() {},
        setTimeout,
        clearTimeout,
    });

    return {
        context,
        createCalls: () => createCalls,
        document,
        domReady,
        window,
    };
}

test('rehydration keeps one pending DOMContentLoaded listener', () => {
    const harness = makeHarness();
    vm.runInContext(source, harness.context);
    vm.runInContext(source, harness.context);
    assert.equal(harness.domReady.size, 1);
});

test('rehydration preserves wrapper chains and does not wrap playSong', () => {
    const harness = makeHarness();
    vm.runInContext(source, harness.context);
    const [boot] = harness.domReady;
    boot();

    const chordsCreateHighway = harness.window.createHighway;
    let outerCalls = 0;
    harness.window.createHighway = function (...args) {
        outerCalls += 1;
        return chordsCreateHighway.apply(this, args);
    };
    const outerCreateHighway = harness.window.createHighway;
    const playSong = harness.window.playSong;

    harness.document.readyState = 'complete';
    vm.runInContext(source, harness.context);

    assert.equal(harness.window.createHighway, outerCreateHighway);
    assert.equal(harness.window.playSong, playSong);
    const api = harness.window.createHighway();
    assert.equal(harness.createCalls(), 1);
    assert.equal(outerCalls, 1);
    assert.equal(api.__chordsStripHooks.installed, true);

    const initWrapper = api.init;
    vm.runInContext(source, harness.context);
    assert.equal(api.init, initWrapper);
});

test('chord labels fall back to displayName and toggles expose their state', () => {
    const harness = makeHarness();
    vm.runInContext(sourceWithTestExports(), harness.context);
    const helpers = harness.window.__chordsStripTest;

    assert.equal(
        helpers.resolveChordTemplateLabel({ name: '', displayName: 'Emin-arp' }, 4),
        'Emin-arp',
    );
    assert.equal(
        helpers.resolveChordTemplateLabel({ name: ' B7 ', displayName: 'ignored' }, 5),
        'B7',
    );
    assert.equal(helpers.resolveChordTemplateLabel({}, 7), 'Chord 7');
    assert.equal(helpers.chordsButtonLabel(true), 'Chords: on');
    assert.equal(helpers.chordsButtonLabel(false), 'Chords: off');

    const summary = helpers._chCollectChordSummary({
        getFilteredChords: () => [{ id: 1 }, { id: 1 }, { id: 2 }],
        getChordTemplates: () => [
            null,
            { name: '', displayName: 'Emin-arp', frets: [0, 2, 2, 0, 0, 0] },
            { name: '', displayName: '', frets: [0, 0, 0, 0, 0, 0] },
        ],
        getStringCount: () => 6,
    });
    assert.equal(summary.length, 1);
    assert.equal(summary[0].name, 'Emin-arp');
    assert.equal(summary[0].count, 2);
});
