'use strict';

// Shared by the index (see app.js) and by the page of each palette.

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function load(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
}
function save(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* Not remembered. */ }
}

/* ---------- Clipboard ---------- */

let toastTimer;
function toast(message) {
    // While the dialog is open, everything outside of it is hidden.
    const box = $('dialog[open] .toast') || $('body > .toast');
    clearTimeout(toastTimer);
    box.textContent = message;
    toastTimer = setTimeout(() => { box.textContent = ''; }, 2200);
}
async function copy(text, label = text) {
    try {
        await navigator.clipboard.writeText(text);
        toast('Copied ' + label);
    } catch (e) {
        toast('Your browser blocked copying. The value is ' + text);
    }
}

/* ---------- Theme ---------- */

// See applyTheme() in head.html, which also runs before the first paint.
const background = $('#background');
background.value = load('background') || background.value;
for (const input of $$('input[name="theme"]')) {
    input.checked = input.value === (load('theme') || 'auto');
    input.addEventListener('change', () => {
        save('theme', input.value);
        applyTheme(input.value, background.value);
    });
}
// Picking a color also switches to it, and previews it while picking.
for (const type of ['input', 'click']) {
    background.addEventListener(type, () => {
        $('input[name="theme"][value="custom"]').checked = true;
        save('theme', 'custom');
        save('background', background.value);
        applyTheme('custom', background.value);
    });
}

/* ---------- GitHub corner ---------- */

// A classic plasma: overlapping sine waves, with each of the red, green and
// blue channels at a different phase. Drawn tiny, and scaled up by CSS.
function plasma(canvas) {
    const size = canvas.width;
    const context = canvas.getContext('2d');
    const image = context.createImageData(size, size);
    const still = matchMedia('(prefers-reduced-motion: reduce)');
    let last = -Infinity;
    let request = 0;

    function draw(ms) {
        const t = ms / 4000;
        for (let y = 0, at = 0; y < size; y++) {
            for (let x = 0; x < size; x++, at += 4) {
                const u = x / size * 4;
                const v = y / size * 4;
                const cx = u - 2 + 1.5 * Math.sin(t / 3);
                const cy = v - 2 + 1.5 * Math.cos(t / 2);
                const wave = Math.sin(u + t) + Math.sin((v + t) / 2)
                    + Math.sin((u + v + t) / 2)
                    + Math.sin(Math.sqrt(cx * cx + cy * cy + 1) + t);
                image.data[at] = 128 + 110 * Math.sin(wave * 1.5);
                image.data[at + 1] = 118 + 100 * Math.sin(wave * 1.5 + 2.1 + t / 5);
                image.data[at + 2] = 138 + 110 * Math.sin(wave * 1.5 + 4.2);
                image.data[at + 3] = 255;
            }
        }
        context.putImageData(image, 0, 0);
    }
    function frame(ms) {
        if (ms - last > 50) { // 20 fps is plenty for something this slow.
            last = ms;
            draw(ms);
        }
        request = requestAnimationFrame(frame);
    }
    let onScreen = true;
    function update() {
        cancelAnimationFrame(request);
        if (still.matches) draw(9000);
        else if (onScreen) request = requestAnimationFrame(frame);
    }
    still.addEventListener('change', update);
    new IntersectionObserver(([entry]) => {
        onScreen = entry.isIntersecting;
        update();
    }).observe(canvas);
}
plasma($('.corner canvas'));

/* ---------- Page of a palette ---------- */

const colorList = $('.color-list');
if (colorList) {
    colorList.addEventListener('click', (ev) => {
        const button = ev.target.closest('button');
        if (button) copy(button.textContent);
    });
}
