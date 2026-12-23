'use strict';

// Everything about the current view lives in the URL, so any view can be
// linked to: ?category= &q= &size= &sort= &named=1 &palette= &color= &view=
// Personal preferences (theme, copy format) live in localStorage instead.

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function load(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
}
function save(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* Not remembered. */ }
}

const params = () => new URLSearchParams(location.search);

function urlWith(changes) {
    const next = params();
    for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
    }
    const query = next.toString();
    return location.pathname + (query ? '?' + query : '');
}
function navigate(changes, { replace = false, state = history.state } = {}) {
    history[replace ? 'replaceState' : 'pushState'](state, '', urlWith(changes));
    render();
}
// Leaves ctrl/middle/etc. clicks to the browser, so links open in new tabs.
const isPlainClick = (ev) =>
    ev.button === 0 && !(ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey);

/* ---------- Clipboard ---------- */

let toastTimer;
function toast(message) {
    // While the dialog is open, everything outside of it is hidden.
    const box = $(zoom.open ? '#zoom .toast' : 'body > .toast');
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

const theme = load('theme');
for (const input of $$('input[name="theme"]')) {
    input.checked = input.value === (theme || 'auto');
    input.addEventListener('change', () => {
        save('theme', input.value);
        if (input.value === 'auto') delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = input.value;
    });
}

/* ---------- Filtering and sorting ---------- */

const form = $('#filters');
const cardBox = $('#cards');
const groups = $$('.group', cardBox);
const cards = $$('.card', cardBox).map((el, order) => ({
    el,
    order,
    slug: el.id,
    category: el.dataset.category,
    count: +el.dataset.count,
    named: el.dataset.named === '1',
    lightness: +el.dataset.lightness,
    chroma: +el.dataset.chroma,
    text: el.dataset.text,
    name: $('h3', el).textContent,
}));
const originalOrder = [...cardBox.children];
const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
const sorters = {
    name: byName,
    fewest: (a, b) => a.count - b.count || byName(a, b),
    most: (a, b) => b.count - a.count || byName(a, b),
    dark: (a, b) => a.lightness - b.lightness,
    light: (a, b) => b.lightness - a.lightness,
    vivid: (a, b) => b.chroma - a.chroma,
    muted: (a, b) => a.chroma - b.chroma,
};
let visible = cards;
let currentSort = '';

function renderList() {
    const p = params();
    const category = p.get('category') || '';
    const words = (p.get('q') || '').toLowerCase().split(/\s+/).filter(Boolean);
    const [min, max] = (p.get('size') || '').split('-').map(Number);
    const sort = Object.hasOwn(sorters, p.get('sort')) ? p.get('sort') : '';

    visible = cards.filter((card) =>
        (!category || card.category === category) &&
        (!min || card.count >= min) && (!max || card.count <= max) &&
        (p.get('named') !== '1' || card.named) &&
        words.every((word) => card.text.includes(word)));
    const shown = new Set(visible);
    for (const card of cards) card.el.hidden = !shown.has(card);

    if (sort !== currentSort) {
        currentSort = sort;
        cardBox.append(...(sort
            ? [...cards].sort(sorters[sort]).map((card) => card.el)
            : originalOrder));
    }
    if (sort) visible.sort(sorters[sort]);

    const used = new Set(visible.map((card) => card.category));
    for (const group of groups) group.hidden = !!sort || !used.has(group.dataset.category);

    // Reflect the URL in the controls (e.g. after using the back button).
    for (const name of ['q', 'size', 'sort']) {
        const value = p.get(name) || '';
        // Setting it while typing would move the cursor.
        if (form.elements[name].value.trim() !== value) form.elements[name].value = value;
    }
    form.elements.named.checked = p.get('named') === '1';
    for (const link of $$('.categories a')) {
        const target = link.dataset.category;
        if (target === category) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
        // Real links, that keep the other filters when opened in a new tab.
        link.href = urlWith({ category: target, palette: '', color: '', view: '' });
    }
    $('#count').textContent = visible.length === cards.length
        ? `${cards.length} palettes`
        : `${visible.length} of ${cards.length} palettes`;
    $('#no-results').hidden = visible.length > 0;
    $('#reset').hidden = !['category', 'q', 'size', 'named'].some((key) => p.get(key));
}

let typing;
form.addEventListener('input', (ev) => {
    clearTimeout(typing);
    const isSearch = ev.target.name === 'q';
    const apply = () => navigate({
        q: form.elements.q.value.trim(),
        size: form.elements.size.value,
        sort: form.elements.sort.value,
        named: form.elements.named.checked ? '1' : '',
    }, { replace: isSearch });
    if (isSearch) typing = setTimeout(apply, 150);
    else apply();
});
form.addEventListener('submit', (ev) => ev.preventDefault());
$('.categories').addEventListener('click', (ev) => {
    const link = ev.target.closest('a');
    if (!link || !isPlainClick(ev)) return;
    ev.preventDefault();
    navigate({ category: link.dataset.category });
});
$('#reset').addEventListener('click', () => {
    navigate({ category: '', q: '', size: '', named: '' });
    form.elements.q.focus();
});
$('#copy-view').addEventListener('click', () => copy(location.href, 'link'));

/* ---------- Palette data ---------- */

let palettes; // Map of slug → palette, once loaded.
let loadFailed = false;

async function loadPalettes() {
    try {
        const response = await fetch('palettes.json');
        if (!response.ok) throw new Error(response.status);
        palettes = new Map((await response.json()).map((p) => {
            p.gaps = new Set(p.gaps);
            p.length = p.hex.length / 6;
            return [p.slug, p];
        }));
    } catch (e) {
        loadFailed = true;
    }
    renderZoom();
}
const hexAt = (palette, i) => '#' + palette.hex.substr(i * 6, 6);
const nameAt = (palette, i) => (palette.names && palette.names[i]) || '';
const rgbOf = (hex) => [1, 3, 5].map((at) => parseInt(hex.substr(at, 2), 16));

function hslOf(hex) {
    const [r, g, b] = rgbOf(hex).map((x) => x / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    const l = (max + min) / 2;
    const s = d && d / (1 - Math.abs(2 * l - 1));
    let h = 0;
    if (d) {
        if (max === r) h = ((g - b) / d + 6) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
    }
    return [Math.round(h * 60) % 360, Math.round(s * 100), Math.round(l * 100)];
}
const formats = {
    rgb: ['RGB', (hex) => rgbOf(hex).join(', ')],
    hex: ['Hex', (hex) => hex],
    css: ['CSS', (hex) => `rgb(${rgbOf(hex).join(' ')})`],
    hsl: ['HSL', (hex) => {
        const [h, s, l] = hslOf(hex);
        return `hsl(${h} ${s}% ${l}%)`;
    }],
    gpl: ['GPL', (hex) => rgbOf(hex).map((x) => String(x).padStart(3)).join(' ')],
};

/* ---------- Cards ---------- */

// Finds which color of the thumbnail is under the pointer. This mirrors
// preview_layout() in build_site.py, and the "object-fit: contain" in CSS.
function colorUnder(ev, preview) {
    const palette = palettes && palettes.get(preview.closest('.card').id);
    if (!palette) return null;
    const img = $('img', preview);
    const box = img.getBoundingClientRect();
    const width = +img.getAttribute('width');
    const height = +img.getAttribute('height');
    const scale = Math.min(box.width / width, box.height / height);
    const x = Math.floor((ev.clientX - box.left - (box.width - width * scale) / 2) / scale);
    const y = Math.floor((ev.clientY - box.top - (box.height - height * scale) / 2) / scale);
    if (x < 0 || y < 0 || x >= width || y >= height) return null;
    const index = preview.dataset.mode === 'rows' ? y * width + x : x * height + y;
    if (index >= palette.length || palette.gaps.has(index)) return null;
    return { palette, index };
}

const tip = $('#tip');
cardBox.addEventListener('pointermove', (ev) => {
    const preview = ev.target.closest('.preview');
    const found = preview && ev.pointerType === 'mouse' && colorUnder(ev, preview);
    tip.hidden = !found;
    if (!found) return;
    const hex = hexAt(found.palette, found.index);
    const name = nameAt(found.palette, found.index);
    $('i', tip).style.background = hex;
    $('span', tip).textContent = (name ? name + ', ' : '') + hex;
    const left = Math.min(ev.clientX + 14, innerWidth - tip.offsetWidth - 8);
    const top = Math.min(ev.clientY + 18, innerHeight - tip.offsetHeight - 8);
    tip.style.transform = `translate(${left}px, ${top}px)`;
});
cardBox.addEventListener('pointerleave', () => { tip.hidden = true; });
addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });

cardBox.addEventListener('click', (ev) => {
    const link = ev.target.closest('.preview, .open');
    if (!link || !isPlainClick(ev)) return;
    ev.preventDefault();
    tip.hidden = true;
    const found = link.matches('.preview') && colorUnder(ev, link);
    navigate({
        palette: link.closest('.card').id,
        color: found ? String(found.index + 1) : '',
    }, { state: { opened: true } });
});

/* ---------- Zoom ---------- */

const zoom = $('#zoom');
const swatches = $('#swatches');
const find = $('#find');
const pageTitle = document.title;
const repoUrl = $('.corner').href;
let current = null;  // The palette on display.
let currentView = '';
let selected = -1;
let lastClosed = null;  // The card to return the focus to.

const formatSelect = $('#format');
for (const [key, [label]] of Object.entries(formats)) formatSelect.add(new Option(label, key));
formatSelect.value = Object.hasOwn(formats, load('format')) ? load('format') : 'rgb';
formatSelect.addEventListener('change', () => save('format', formatSelect.value));

function renderZoom() {
    const p = params();
    const slug = p.get('palette');
    const card = cards.find((c) => c.slug === slug);
    if (!card) {
        current = null;
        document.title = pageTitle;
        if (zoom.open) zoom.close();
        return;
    }
    document.title = `${card.name} – ${pageTitle}`;
    if (!zoom.open) zoom.showModal();
    $('#zoom-name').textContent = card.name;
    $('#zoom-download').href = $('.download', card.el).href;
    $('#zoom-download').setAttribute('aria-label', `Download ${card.name} as a .gpl file`);
    const at = visible.indexOf(card);
    $('#previous').disabled = at <= 0;
    $('#next').disabled = at < 0 || at === visible.length - 1;

    const palette = palettes && palettes.get(slug);
    if (!palette) {
        $('#zoom-meta').textContent = loadFailed
            ? 'The colors could not be loaded. Reload the page to try again, or download the file.'
            : 'Loading colors…';
        $('.zoom-body').hidden = true;
        $('#comments').replaceChildren();
        return;
    }
    $('.zoom-body').hidden = false;
    $('#zoom-meta').textContent = `${palette.category}. ${card.count.toLocaleString('en')} `
        + `${card.count === 1 ? 'color' : 'colors'}, ${palette.columns} per row.`;
    $('#zoom-source').href = `${repoUrl}/blob/HEAD/palettes/${encodeURIComponent(palette.file)}`;

    const view = p.get('view') === 'list' ? 'list' : 'swatches';
    $(`input[name="view"][value="${view}"]`).checked = true;
    if (palette !== current || view !== currentView) {
        if (palette !== current) {
            find.value = '';
            $('#comments').replaceChildren(...palette.comments.map(linkify));
        }
        current = palette;
        currentView = view;
        renderSwatches();
    }
    let index = parseInt(p.get('color'), 10) - 1;
    if (!(index >= 0 && index < palette.length) || palette.gaps.has(index)) {
        index = 0;
        while (palette.gaps.has(index)) index++;
    }
    select(index);
}

function renderSwatches() {
    const isList = currentView === 'list';
    swatches.className = currentView;
    swatches.style.setProperty('--columns', current.columns);
    const items = [];
    for (let i = 0; i < current.length; i++) {
        if (current.gaps.has(i)) {
            items.push(document.createElement('i'));
            continue;
        }
        const hex = hexAt(current, i);
        const name = nameAt(current, i);
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.index = i;
        button.tabIndex = -1;
        button.style.setProperty('--c', hex);
        if (isList) {
            const label = document.createElement('b');
            const value = document.createElement('small');
            label.textContent = name || `Color ${i + 1}`;
            value.textContent = `${hex}  ${formats.rgb[1](hex)}`;
            button.append(label, value);
        } else {
            button.title = `${name ? name + '\n' : ''}${hex}\n${formats.rgb[1](hex)}`;
            button.setAttribute('aria-label', `${name || 'Color'} ${hex}`);
        }
        items.push(button);
    }
    swatches.replaceChildren(...items);
    $('.scroller').scrollTop = 0;
    selected = -1;
    applyFind();
}

function select(index) {
    if (index !== selected) {
        const old = swatches.children[selected];
        if (old) {
            old.tabIndex = -1;
            old.removeAttribute('aria-pressed');
        }
        const button = swatches.children[index];
        button.tabIndex = 0;
        button.setAttribute('aria-pressed', 'true');
        if (index > 0) button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        selected = index;
    }
    const hex = hexAt(current, index);
    $('#chosen').style.background = hex;
    $('#chosen-name').textContent = nameAt(current, index) || `Color ${index + 1}`;
    $('#formats').replaceChildren(...Object.values(formats).map(([label, format]) => {
        const row = document.createElement('div');
        const term = document.createElement('dt');
        const value = document.createElement('dd');
        const button = document.createElement('button');
        term.textContent = label;
        value.textContent = format(hex);
        button.type = 'button';
        button.className = 'quiet';
        button.textContent = 'Copy';
        button.setAttribute('aria-label', `Copy ${label} value`);
        button.addEventListener('click', () => copy(format(hex)));
        row.append(term, value, button);
        return row;
    }));
}

function applyFind() {
    const text = find.value.trim().toLowerCase();
    const digits = text.replace(/[\s,]+/g, ',');
    for (const button of $$('button', swatches)) {
        const i = +button.dataset.index;
        const hex = hexAt(current, i);
        button.classList.toggle('miss', !!text
            && !nameAt(current, i).toLowerCase().includes(text)
            && !hex.includes(text)
            && rgbOf(hex).join() !== digits);
    }
}

// Comments are plain text, with bare URLs.
function linkify(comment) {
    const p = document.createElement('p');
    for (const part of comment.split(/(https?:\/\/[^\s<>()[\]"]+)/)) {
        if (/^https?:\/\//.test(part)) {
            const a = document.createElement('a');
            a.href = a.textContent = part;
            p.append(a);
        } else {
            p.append(part);
        }
    }
    return p;
}

swatches.addEventListener('click', (ev) => {
    const button = ev.target.closest('button');
    if (!button) return;
    const index = +button.dataset.index;
    navigate({ color: String(index + 1) }, { replace: true });
    copy(formats[formatSelect.value][1](hexAt(current, index)));
});
swatches.addEventListener('keydown', (ev) => {
    const button = ev.target.closest('button');
    const columns = getComputedStyle(swatches).gridTemplateColumns.split(' ').length;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[ev.key];
    if (!button || !step) return;
    ev.preventDefault();
    // Only what is laid out counts: the list view hides gaps and misses.
    const cells = currentView === 'list'
        ? $$('button:not(.miss)', swatches) : [...swatches.children];
    let at = cells.indexOf(button) + step;
    while (cells[at] && cells[at].tagName !== 'BUTTON') at += step;
    if (!cells[at]) return;
    cells[at].focus();
    navigate({ color: String(+cells[at].dataset.index + 1) }, { replace: true });
});
let finding;
find.addEventListener('input', () => {
    clearTimeout(finding);
    finding = setTimeout(() => { if (current) applyFind(); }, 120);
});
$('#view').addEventListener('change', (ev) => {
    navigate({ view: ev.target.value === 'list' ? 'list' : '' }, { replace: true });
});

function stepPalette(offset) {
    const at = visible.findIndex((card) => card.slug === params().get('palette'));
    const card = visible[at + offset];
    if (at >= 0 && card) navigate({ palette: card.slug, color: '' }, { replace: true });
}
$('#previous').addEventListener('click', () => stepPalette(-1));
$('#next').addEventListener('click', () => stepPalette(1));
$('#copy-palette').addEventListener('click', () => copy(location.href, 'link'));

function closeZoom() {
    lastClosed = cards.find((card) => card.slug === params().get('palette'));
    // Go back when the zoom was opened from this page, so that closing it
    // doesn't pile up history. Someone who followed a link has no page behind.
    if (history.state && history.state.opened) history.back();
    else navigate({ palette: '', color: '', view: '' }, { state: null });
}
zoom.addEventListener('close', () => {
    if (!lastClosed) return;
    lastClosed.el.scrollIntoView({ block: 'nearest' });
    $('.open', lastClosed.el).focus({ preventScroll: true });
    lastClosed = null;
});
$('#close').addEventListener('click', closeZoom);
zoom.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    closeZoom();
});
zoom.addEventListener('mousedown', (ev) => {
    if (ev.target === zoom) closeZoom();
});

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

/* ---------- Start ---------- */

function render() {
    renderList();
    renderZoom();
}
addEventListener('popstate', render);
render();
loadPalettes();
