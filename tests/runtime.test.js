const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'screen.js'), 'utf8');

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
