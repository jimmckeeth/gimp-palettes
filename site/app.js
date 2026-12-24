'use strict';

// Everything about the current view lives in the URL, so any view can be
// linked to: ?category= &q= &size= &sort= &named=1 &palette= &color= &view=
//   &near= (a color to look for)
// Personal preferences (theme, custom background, copy and download formats) live in localStorage instead.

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

/* ---------- Filtering and sorting ---------- */

const form = $('#filters');
const cardBox = $('#cards');
const groups = $$('.group', cardBox);
const cards = $$('.card', cardBox).map((el, order) => ({
    el,
    order,
    slug: el.id,
    // Already encoded for URLs, without the extension.
    file: $('.download', el).getAttribute('href').replace(/^palettes\/|\.gpl$/g, ''),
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
    closest: (a, b) => a.match.distance - b.match.distance || byName(a, b),
};
let visible = cards;

/* Searching by color. OKLab distances are close to how different two colors
   look: about 0.02 is barely noticeable. */
const NEAR_ENOUGH = 0.04;

function parseColor(text) {
    text = text.trim().toLowerCase();
    let found = text.match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/);
    if (found) return found[1].length === 6 ? found[1] : found[1].replace(/./g, '$&$&');
    found = text.match(/^(?:rgb\()?\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)?$/);
    if (!found || found.slice(1).some((x) => x > 255)) return '';
    return found.slice(1).map((x) => (+x).toString(16).padStart(2, '0')).join('');
}

const linear = Float64Array.from({ length: 256 }, (_, i) => {
    const c = i / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
function oklab(number) {
    const r = linear[number >> 16];
    const g = linear[(number >> 8) & 255];
    const b = linear[number & 255];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ];
}

let matchedColor = '';
// Finds the closest color of every palette.
function matchAll(hex) {
    if (hex === matchedColor) return;
    matchedColor = hex;
    const [l, a, b] = oklab(parseInt(hex, 16));
    for (const card of cards) {
        const palette = palettes.get(card.slug);
        let best = Infinity;
        let index = 0;
        for (let i = 0; i < palette.length; i++) {
            if (palette.gaps.has(i)) continue;
            const other = oklab(parseInt(palette.hex.substr(i * 6, 6), 16));
            const d = (other[0] - l) ** 2 + (other[1] - a) ** 2 + (other[2] - b) ** 2;
            if (d < best) {
                best = d;
                index = i;
            }
        }
        card.match = { distance: Math.sqrt(best), index };
    }
}
// Shows, below the name, which color made the palette match.
function showMatch(card, isMatch) {
    let line = $('.match', card.el);
    if (!isMatch) {
        if (line) line.remove();
        return;
    }
    if (!line) {
        line = document.createElement('p');
        line.className = 'match';
        line.append(document.createElement('i'), document.createElement('span'));
        card.el.append(line);
    }
    const palette = palettes.get(card.slug);
    const hex = hexAt(palette, card.match.index);
    const name = nameAt(palette, card.match.index);
    line.firstChild.style.background = hex;
    line.lastChild.textContent = (card.match.distance ? 'Close: ' : 'Exact: ')
        + (name ? `${name}, ` : '') + hex;
}

let currentSort = '';

function renderList() {
    const p = params();
    const category = p.get('category') || '';
    const words = (p.get('q') || '').toLowerCase().split(/\s+/).filter(Boolean);
    const [min, max] = (p.get('size') || '').split('-').map(Number);
    const near = parseColor(p.get('near') || '');
    const matching = !!near && !!palettes;
    if (matching) matchAll(near);
    let sort = Object.hasOwn(sorters, p.get('sort')) ? p.get('sort') : '';
    if (sort === 'closest' && !matching) sort = '';

    visible = cards.filter((card) =>
        (!category || card.category === category) &&
        (!min || card.count >= min) && (!max || card.count <= max) &&
        (p.get('named') !== '1' || card.named) &&
        (!matching || card.match.distance <= NEAR_ENOUGH) &&
        words.every((word) => card.text.includes(word)));
    const shown = new Set(visible);
    for (const card of cards) {
        card.el.hidden = !shown.has(card);
        showMatch(card, matching && shown.has(card));
    }

    const order = sort === 'closest' ? sort + near : sort;
    if (order !== currentSort) {
        currentSort = order;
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
    if (document.activeElement !== nearField) nearField.value = near && '#' + near;
    if (near) nearPicker.value = '#' + near;
    form.querySelector('option[value="closest"]').disabled = !near;
    $('#count').textContent = near && !palettes
        ? (loadFailed ? 'The colors could not be loaded, so searching by color is not available.' : 'Loading colors…')
        : visible.length === cards.length
        ? `${cards.length} palettes`
        : `${visible.length} of ${cards.length} palettes`;
    $('#no-results').hidden = visible.length > 0;
    $('#reset').hidden = !['category', 'q', 'size', 'named', 'near'].some((key) => p.get(key));
}

let typing;
const nearField = $('#near');
const nearPicker = $('#near-picker');
let picking;
function searchColor(near, options) {
    const sort = params().get('sort');
    navigate({
        near,
        // By closeness, unless another order was chosen.
        sort: near ? sort || 'closest' : (sort === 'closest' ? '' : sort),
    }, options);
}
function nearInput(ev) {
    clearTimeout(picking);
    const near = parseColor(ev.target.value);
    const isValid = !!near || !ev.target.value.trim();
    nearField.toggleAttribute('aria-invalid', false);
    if (ev.target === nearPicker) nearField.value = ev.target.value;
    // Nobody types a color in one go, so complain only on the change event.
    if (!isValid) return;
    picking = setTimeout(() => searchColor(near, { replace: true }), 200);
}
nearField.addEventListener('change', () => {
    if (nearField.value.trim() && !parseColor(nearField.value)) {
        nearField.setAttribute('aria-invalid', 'true');
        toast('Type a color like #ff004d or 255, 0, 77');
    }
});
form.addEventListener('input', (ev) => {
    if (ev.target === nearField || ev.target === nearPicker) {
        nearInput(ev);
        return;
    }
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
    const sort = params().get('sort');
    nearField.value = '';
    nearField.removeAttribute('aria-invalid');
    navigate({
        category: '', q: '', size: '', named: '', near: '',
        sort: sort === 'closest' ? '' : sort,
    });
    form.elements.q.focus();
});
$('#copy-view').addEventListener('click', () => copy(location.href, 'link'));

/* ---------- Download format ---------- */

const extensions = { gpl: '.gpl', adobe: '.ase', aseprite: '.aseprite', paintnet: '.txt' };
// paint.net only reads 96 colors, so longer palettes come as a zip.
const extension = (card, format) =>
    (format === 'paintnet' && card.count > 96 ? '.zip' : extensions[format]);

function downloadUrl(card, format) {
    const folder = format === 'gpl' ? 'palettes' : format;
    return `${folder}/${card.file}${extension(card, format)}`;
}
const downloadSelect = $('#download-format');
function renderDownloads() {
    const format = downloadSelect.value;
    for (const card of cards) {
        const link = $('.download', card.el);
        link.href = downloadUrl(card, format);
        link.textContent = 'Download ' + extension(card, format);
        link.setAttribute('aria-label', `Download ${card.name}, ${extension(card, format)} file`);
    }
    $('#download-all').href = format === 'gpl' ? 'gimp-palettes.zip' : `gimp-palettes-${format}.zip`;
}
if (Object.hasOwn(extensions, load('download'))) downloadSelect.value = load('download');
downloadSelect.addEventListener('change', () => {
    save('download', downloadSelect.value);
    renderDownloads();
});
renderDownloads();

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
    render();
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
// preview_layout() in scripts/build_site.py, and the "object-fit: contain" in CSS.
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
    const card = cards.find((c) => c.el.contains(link));
    const hasMatch = !!$('.match', card.el);
    navigate({
        palette: card.slug,
        color: String((found ? found.index : hasMatch ? card.match.index : -1) + 1 || ''),
    }, { state: { opened: true } });
});

/* ---------- Zoom ---------- */

const zoom = $('#zoom');
const swatches = $('#swatches');
const find = $('#find');
const pageTitle = document.title;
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
    for (const link of $$('#zoom .downloads a')) {
        const format = link.dataset.format;
        link.href = downloadUrl(card, format);
        if (format === 'paintnet') $('span', link).textContent = extension(card, format);
    }
    $('#zoom-page').href = `palette/${slug}/`;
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
// The page of the palette, as it has a preview image when it is shared.
$('#copy-palette').addEventListener('click', () => {
    const url = new URL($('#zoom-page').href);
    if (params().get('color')) url.hash = 'c' + (selected + 1);
    copy(url.href, 'link');
});
$('#find-similar').addEventListener('click', () => {
    const near = hexAt(current, selected).slice(1);
    // A new view, so that the back button returns to this palette.
    navigate({
        near, sort: 'closest', palette: '', color: '', view: '',
        category: '', q: '', size: '', named: '',
    }, { state: null });
    scrollTo(0, 0);
});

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

/* ---------- Start ---------- */

function render() {
    renderList();
    renderZoom();
}
addEventListener('popstate', render);
render();
loadPalettes();
