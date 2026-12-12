// SPDX-License-Identifier: GPL-3.0-or-later
// Independently implemented after reviewing Collapse Duplicates, Coalesce
// Variations, and the Emp++/Luminance tag highlighters. See THIRD_PARTY.md.
import { relativeLuminance, tagCategoriesWithTags, tagCategorySettings, tagHighlightPreferences, tagListTokens } from './core.mjs';
import { samePreference } from './preferences.mjs';
import { applyWorkspaceTheme } from './workspace.mjs';

const resultTagSelector = 'div.tags > a';
const detailTagSelector = 'ul#torrent_tags_list > li > a';

export function styleHighlight(element, color) {
  if (!color) {
    element.style.removeProperty('--epc-tag-background');
    element.style.removeProperty('--epc-tag-foreground');
    return;
  }
  const luminance = relativeLuminance(color.slice(1).match(/../g).map(hex => parseInt(hex, 16)));
  element.style.setProperty('--epc-tag-background', color);
  element.style.setProperty('--epc-tag-foreground', luminance > 0.179 ? '#000' : '#fff');
}

export function resultTitleLink(row) {
  return [...row.querySelectorAll('td a[href*="torrents.php"]')].find(link => {
    if (!link.textContent.trim() || link.closest('.tags,.torrent_icon_container,.epc-thumbnail,.epc-grid-card-actions,.epc-versions')) return false;
    try { const url = new URL(link.href); return url.searchParams.has('id') && !url.searchParams.has('action'); }
    catch { return false; }
  });
}

function versionDetailID(detail, origin) {
  const ids = detail.searchParams.getAll('id');
  if (detail.origin === origin && detail.pathname === '/torrents.php' && !detail.username && !detail.password &&
      !detail.searchParams.has('action') && ids.length === 1 && /^[1-9]\d{0,14}$/.test(ids[0])) return ids[0];
}

function regularDownloadURL(link, origin, base = link.baseURI) {
  try {
    const url = new URL(link.getAttribute('href'), base);
    const actions = url.searchParams.getAll('action'), ids = url.searchParams.getAll('id');
    const tokens = [...url.searchParams].filter(([key]) => key.toLowerCase() === 'usetoken');
    if (url.origin === origin && url.pathname === '/torrents.php' && !url.username && !url.password &&
        actions.length === 1 && actions[0] === 'download' && ids.length === 1 && /^[1-9]\d{0,14}$/.test(ids[0]) &&
        (!tokens.length || tokens.length === 1 && tokens[0][1] === '0')) return url;
  } catch {}
}

function versionDownloadLink(root, detail, origin, fromDetailPage = false) {
  const id = versionDetailID(detail, origin);
  if (!id) return;
  const rowActions = [];
  for (const link of root.querySelectorAll('a[href*="download"]')) {
    if (link.closest('.epc-versions,.epc-version-downloads,.tags') || (!fromDetailPage && link.closest('tr') !== root) ||
        (fromDetailPage && [...link.attributes].some(attr => attr.name.startsWith('on')))) continue;
    const url = regularDownloadURL(link, origin, fromDetailPage ? detail.href : link.baseURI);
    if (!url) continue;
    if (url.searchParams.get('id') === id) return { link, url };
    if (!fromDetailPage) rowActions.push({ link, url });
  }
  // Browse rows own their native actions even when the detail and download
  // IDs differ. Don't guess when a row offers more than one regular action.
  if (rowActions.length === 1) return rowActions[0];
}

export function parseVersionTitle(value) {
  const hits = [];
  const take = token => { hits.push(token.trim().replace(/\s+/g, ' ')); return ' '; };
  // Only technical differences are removed. Dates, studios, performers, cuts,
  // parts, fixes, and censoring remain in the identity, including inside [].
  const technical = /\b(?:\d{3,5}\s*[x×]\s*\d{3,5}(?:p|i)?|\d{3,5}[pi](?:\d{2,3})?|[2-9]k(?:uhd)?|\d{3,5}px|(?:h[. ]?26[45]|x[. ]?26[45]|hevc|avc|(?:svt-)?av1)|\d+(?:[.,]\d+)?\s*(?:[km]b(?:it)?\/?s|[km]bps|fps)|(?:8|10|12)[ -]?bit)\b/gi;
  const soft = /\b(?:mp4|mkv|wmv|mov|avi|mpeg4|web[ -]?dl|web[ -]?rip|blu[ -]?ray|uhd|fhd|fullhd|hd|sd|hq|lq|(?:higher|lower|high|low)[ -]?bitrate|hbr|lbr)\b/gi;
  const clean = text => text.replace(/[\s,;/+._-]+/g, ' ').trim();
  let title = String(value || '').normalize('NFKC').trim();
  title = title.replace(/\[([^\[\]]*)\]|\(([^()]*)\)|\{([^{}]*)\}|\*([^*]+)\*/g, (whole, ...parts) => {
    const inner = parts.slice(0, 4).find(part => part !== undefined);
    const before = hits.length;
    let remainder = inner.replace(technical, take);
    if (hits.length > before || !clean(remainder.replace(soft, ' '))) remainder = remainder.replace(soft, take);
    // Bare resolutions are safe inside a descriptor, not inside a scene name.
    const bare = /\b(?:240|360|480|540|576|720|1080|1440|2160|2880|4320)\b/g;
    if (!clean(remainder.replace(bare, ' '))) remainder = remainder.replace(bare, take);
    remainder = clean(remainder);
    return remainder ? whole[0] + remainder + whole.at(-1) : ' ';
  });
  title = title.replace(technical, take);
  // Ambiguous descriptors such as HD and MP4 are recognized only at the end.
  const tail = /(?:^|[\s,;/+._-])((?:mp4|mkv|wmv|mov|avi|mpeg4|web[ -]?dl|web[ -]?rip|blu[ -]?ray|uhd|fhd|fullhd|hd|sd|hq|lq|hbr|lbr|(?:higher|lower|high|low)[ -]?bitrate|240|360|480|540|576|720|1080|1440|2160|2880|4320))\s*$/i;
  let match;
  while ((match = title.match(tail))) { take(match[1]); title = title.slice(0, match.index).trim(); }
  title = title.replace(/\s+/g, ' ').replace(/^[\s,;/+._-]+|[\s,;/+._-]+$/g, '').trim();
  const key = title.toLocaleLowerCase().replace(/[\s._–—-]+/g, ' ').trim();
  return { title, key: /\p{L}/u.test(key) && key.replace(/[^\p{L}\p{N}]/gu, '').length >= 6 ? key : '',
    label: [...new Set(hits.map(hit => hit.toUpperCase()))].join(' · ') || 'Other version', hits };
}

const namedResolutionHeights = { sd: 480, hd: 720, fhd: 1080, fullhd: 1080, uhd: 2160 };
const kResolutionHeights = [0, 0, 1080, 1620, 2160, 2880, 3240, 3780, 4320, 4860];

function versionResolution(hits) {
  let named;
  for (const hit of hits) {
    const value = hit.toLowerCase();
    const dimensions = /^\d{3,5}\s*[x×]\s*(\d{3,5})[pi]?$/.exec(value);
    const height = /^(\d{3,5})(?:[pi]\d{0,3}|px)?$/.exec(value);
    const shorthand = /^([2-9])k(?:uhd)?$/.exec(value);
    const pixels = Number(dimensions?.[1] || height?.[1]) || kResolutionHeights[shorthand?.[1]];
    if (pixels) return { hit, pixels };
    if (!named && Object.hasOwn(namedResolutionHeights, value)) named = { hit, pixels: namedResolutionHeights[value] };
  }
  return named || { pixels: 0 };
}

function versionIconSlot(icon, rail) {
  while (icon && icon.parentElement !== rail) icon = icon.parentElement;
  return icon;
}

function versionIcon(app, glyphs, modifier = '') {
  const stack = app.node('span', null, 'icon_stack epc-version-native-glyph');
  for (const glyph of glyphs) stack.append(app.node('i', null, 'font_icon torrent_icons icon_torrent_' + glyph + modifier));
  return stack;
}

export function gridCardActions(app, title) {
  const parent = title.parentElement;
  const actions = parent.querySelector(':scope > .epc-grid-card-actions') || app.node('div', null, 'epc-grid-card-actions');
  const tags = app.settings.gridShowTags === 'highlighted' && parent.querySelector(':scope > div.tags');
  const anchor = tags || title;
  if (anchor.nextElementSibling !== actions) anchor.after(actions);
  return actions;
}

export function removeGridCardAction(control) {
  const actions = control?.parentElement;
  control?.remove();
  if (actions?.classList.contains('epc-grid-card-actions') && !actions.children.length) actions.remove();
}

export class VersionGroups {
  constructor(app) {
    this.app = app; this.rows = new Map(); this.moves = new Map(); this.controls = new Map();
    this.tables = new WeakMap(); this.nextTable = 0; this.nextRow = 0; this.collapsed = 0; this.groups = new Map();
    this.expanded = { list: new Set(), grid: new Set() };
    this.layouts = new Map(); this.candidates = new Map();
  }
  captureOrder(rows = this.app.doc.querySelectorAll('tr.torrent')) {
    for (const row of rows) if (row.matches('tr.torrent') && !this.rows.has(row)) {
      this.rows.set(row, { order: ++this.nextRow, originalID: row.id });
    }
  }
  collectCandidates(rows) {
    this.captureOrder(rows);
    const affected = new Set();
    for (const row of rows) {
      if (!row.isConnected || row.matches('.epc-revealed,.epc-seen-revealed,.epc-filter-hidden') || row.hidden ||
          row.classList.contains('nseHardPassRemove') || row.classList.contains('hidden')) continue;
      const link = resultTitleLink(row); if (!link) continue;
      const entry = this.rows.get(row);
      const source = link.textContent;
      if (entry.source !== source) {
        const title = link.cloneNode(true); for (const annotation of title.querySelectorAll('color')) annotation.remove();
        entry.source = source; entry.parsed = parseVersionTitle(title.textContent);
      }
      const parsed = entry.parsed;
      const table = row.closest('tbody,table'); if (!table || !parsed.key) continue;
      if (!this.tables.has(table)) this.tables.set(table, ++this.nextTable);
      const category = row.querySelector('.cats_col [title],.cats_cols [title]')?.getAttribute('title') || '';
      // Games and image sets have different notions of a version; leave them intact.
      if (/games?|apps?|images?|pictures?|magazines?|manga|comics?/i.test(category)) continue;
      const key = this.tables.get(table) + ':' + category + ':' + parsed.key;
      if (!this.candidates.has(key)) this.candidates.set(key, []);
      this.candidates.get(key).push({ row, link, parsed, entry }); affected.add(key);
    }
    return affected;
  }
  renderGroup(key) {
    const { app } = this;
    const candidates = this.candidates.get(key);
    if (candidates.length < 2 || !candidates.some(item => item.parsed.hits.length)) return;
    const group = [...candidates].sort((a, b) => a.entry.order - b.entry.order);
    const [head, ...members] = group;
    const grid = app.settings.resultsView === 'grid' && !!head.row.closest('#content');
    const expanded = grid ? this.expanded.grid : this.expanded.list;
    const open = expanded.has(key);
    const ids = members.map(({ row, entry }) => {
      if (!row.id) row.id = 'epc-version-row-' + entry.order;
      return row.id;
    });
    let entry = this.controls.get(head.row);
    if (!entry) {
      const root = app.node('div', null, 'epc-versions');
      const list = app.node('span', null, 'epc-version-downloads');
      list.setAttribute('role', 'list');
      list.setAttribute('aria-label', 'Version downloads');
      const status = app.node('span', null, 'epc-version-download-status');
      status.setAttribute('role', 'status');
      const cancel = app.button('Cancel download lookup', () => this.resetDownload(entry, true));
      cancel.hidden = true;
      const control = app.button('', () => this.toggleGroup(control.dataset.versionKey));
      control.className = 'epc-version-control';
      root.append(list, status, cancel, control);
      this.controls.set(head.row, entry = { root, list, status, cancel, control, hiddenIcons: [] });
    }
    const { root, control } = entry;
    const titleCell = head.link.closest('td');
    if (root.parentElement !== titleCell) titleCell.insertBefore(root, titleCell.querySelector(':scope > .tags'));
    this.renderOptions(entry, group);
    if (!open) this.collapsed += group.length - (this.groups.get(key)?.group.length || 1);
    this.groups.set(key, { group, control, expanded });
    control.dataset.versionKey = key;
    control.setAttribute('aria-controls', ids.join(' '));
    let previous = head.row;
    for (const { row } of members) {
      if (!this.moves.has(row)) {
        const marker = this.app.doc.createComment('Companion original version position');
        row.before(marker); this.moves.set(row, marker);
      }
      if (previous.nextElementSibling !== row) previous.after(row);
      previous = row;
      this.toggle(row, 'epc-version-member', true);
    }
    this.setGroupOpen(group, control, open);
    return group;
  }
  renderOptions(entry, group) {
    const { app } = this, { list, control } = entry;
    const origin = app.win.location.origin;
    const options = group.flatMap(({ row, parsed, link }) => {
      const detail = new URL(link.href);
      if (!versionDetailID(detail, origin)) return [];
      const titleCell = link.closest('td');
      let size;
      for (let cell = titleCell.nextElementSibling; cell; cell = cell.nextElementSibling) {
        const text = cell.textContent.trim();
        if (/^\d+(?:[.,]\d+)*\s*(?:[kmgt]i?b|b|bytes?)$/i.test(text)) { size = text; break; }
      }
      const { hit, pixels } = versionResolution(parsed.hits);
      const format = parsed.label.replace(/(\d)[PI](?=\d*\b)/g, suffix => suffix.toLowerCase());
      const resolution = hit?.toUpperCase().replace(/(\d)[PI](?=\d*\b)/g, suffix => suffix.toLowerCase());
      const label = [format, size].filter(Boolean).join(' · ');
      const native = versionDownloadLink(row, detail, origin);
      const verified = row.querySelector('.torrent_icon_container :is(.icon_torrent_okay,.icon_okay):not(.epc-version-downloads *)');
      const torrentFont = !!row.querySelector('.torrent_icon_container i.font_icon.torrent_icons:is([class*="icon_torrent_"],.icon_nav_bookmarks):not(.epc-version-downloads *)');
      return [{ row, detail, label, resolution, format, pixels, native, verified, torrentFont }];
    }).sort((a, b) => b.pixels - a.pixels);

    const visible = options.length > 1 ? options : [];
    const head = visible.find(option => option.row === group[0].row);
    this.placeOptions(entry, head);
    const torrentFont = visible.some(option => option.torrentFont);
    const signature = JSON.stringify([torrentFont, visible.map(({ row, detail, label, resolution, native, verified }) =>
      [this.rows.get(row).order, detail.href, label, resolution, !!verified, native?.url.href, native?.link.title,
        ...['target', 'rel', 'download', 'referrerpolicy'].map(attr => native?.link.getAttribute(attr))])]);
    if (entry.signature === signature) return;
    entry.signature = signature;
    const focused = app.doc.activeElement;
    const focusID = list.contains(focused) ? focused.closest('[role=listitem]').dataset.versionId : undefined;
    const focusDownload = focused.matches('.epc-version-download-action');
    const restoreControl = focused === entry.cancel;
    this.resetDownload(entry);
    entry.buttons = [];
    list.replaceChildren(...visible.map(option => {
      const { detail, label, resolution, format, native, verified } = option;
      const item = app.node('span', null, 'epc-version-download-row');
      item.setAttribute('role', 'listitem');
      item.dataset.versionId = this.rows.get(option.row).order;
      const name = app.node('a', resolution ? '[' + resolution + ']' : format, 'epc-version-download-name');
      name.href = detail.href;
      name.title = label;
      name.setAttribute('aria-label', 'Open torrent page for ' + label);
      const check = app.node('span', null, 'epc-version-download-check');
      if (verified) {
        check.title = 'Checked by staff';
        check.setAttribute('role', 'img');
        check.setAttribute('aria-label', check.title);
        if (torrentFont && verified.classList.contains('icon_torrent_okay')) check.append(versionIcon(app, ['okay']));
        else check.append(app.node('span', '✓', 'epc-version-check-fallback'));
      } else check.setAttribute('aria-hidden', 'true');

      const action = native ? app.node('a') : app.button(null, () => void this.downloadVersion(entry, option, action));
      action.className = 'epc-version-download-action';
      action.setAttribute('aria-label', 'Download ' + label);
      action.title = [action.getAttribute('aria-label'), native?.link.title].filter(Boolean).join(' · ');
      const icon = torrentFont ? versionIcon(app, ['download', 'leeching'], ' download') : app.node('span', null, 'epc-version-download-fallback');
      icon.setAttribute('aria-hidden', 'true');
      action.append(icon);
      if (native) {
        action.href = native.url.href;
        for (const attr of ['target', 'rel', 'download', 'referrerpolicy']) {
          if (native.link.hasAttribute(attr)) action.setAttribute(attr, native.link.getAttribute(attr));
        }
        action.addEventListener('click', event => {
          if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          this.resetDownload(entry);
          void this.downloadVersion(entry, option, action);
        });
      } else entry.buttons.push(action);
      item.append(name, check, action);
      return item;
    }));
    if (focusID || restoreControl) {
      const item = [...list.children].find(item => item.dataset.versionId === focusID);
      (item?.querySelector(focusDownload ? '.epc-version-download-action' : '.epc-version-download-name') || control)
        .focus({ preventScroll: true });
    }
  }
  placeOptions(entry, head) {
    const { list, hiddenIcons, root, status } = entry;
    const rail = head?.row.querySelector('.torrent_icon_container');
    const native = head?.native?.link;
    const verifiedSlot = rail && versionIconSlot(head.verified, rail);
    const nativeSlot = (rail && versionIconSlot(native, rail)) || native;
    const nextHidden = [verifiedSlot, nativeSlot].filter(Boolean);
    for (const icon of hiddenIcons) if (!nextHidden.includes(icon)) icon.removeAttribute('data-ep-inline-download');
    for (const icon of nextHidden) if (!icon.hasAttribute('data-ep-inline-download')) icon.setAttribute('data-ep-inline-download', '');
    entry.hiddenIcons = nextHidden;
    // The list replaces the review/download pair in their native icon rail.
    // The original nodes stay available to site handlers and are restored on ungrouping.
    const slot = verifiedSlot || nativeSlot;
    if (slot) {
      if (list.nextElementSibling !== slot) slot.before(list);
    } else if (rail) {
      if (rail.firstElementChild !== list) rail.prepend(list);
    } else if (list.parentElement !== root) status.before(list);
  }
  resetDownload(entry, restoreFocus = false) {
    entry.request?.abort();
    entry.request = null;
    entry.status.textContent = '';
    entry.cancel.hidden = true;
    for (const button of entry.buttons || []) button.disabled = false;
    if (restoreFocus) entry.choice?.focus({ preventScroll: true });
    entry.choice = null;
  }
  removeOptions(entry) {
    this.resetDownload(entry);
    for (const icon of entry.hiddenIcons) icon.removeAttribute('data-ep-inline-download');
    entry.list.remove();
    entry.root.remove();
  }
  async downloadVersion(entry, { row, detail, label }, choice) {
    const { app } = this, origin = app.win.location.origin;
    if (entry.request || !row.isConnected || !choice.isConnected) return;
    entry.status.textContent = '';
    const native = versionDownloadLink(row, detail, origin);
    if (native) { native.link.click(); return; }
    // Read only the selected detail page and use its plain download link.
    const request = entry.request = new app.win.AbortController();
    entry.choice = choice;
    const id = versionDetailID(detail, origin);
    const page = new URL('/torrents.php?id=' + id, origin);
    entry.status.textContent = 'Finding the download for ' + label + '…';
    entry.cancel.hidden = false;
    if (app.doc.activeElement === choice) entry.cancel.focus({ preventScroll: true });
    for (const button of entry.buttons) button.disabled = true;
    let download;
    try {
      const fetchPage = app.options?.fetch || app.win.fetch?.bind(app.win);
      const response = await fetchPage?.(page.href, { credentials: 'same-origin', redirect: 'error', signal: request.signal });
      if (response?.ok && !response.redirected &&
          (!response.url || versionDetailID(new URL(response.url), origin) === id) &&
          /^text\/html\b/i.test(response.headers?.get('content-type') || '')) {
        const html = await response.text();
        if (!request.signal.aborted && html.length <= 8 * 1024 * 1024) {
          const template = app.doc.createElement('template');
          template.innerHTML = html;
          const content = template.content.querySelector('#content');
          if (content && !template.content.querySelector('input[type=password]')) {
            download = versionDownloadLink(content, page, origin, true);
          }
        }
      }
    } catch {}
    if (entry.request !== request || request.signal.aborted) return;
    this.resetDownload(entry, app.doc.activeElement === entry.cancel);
    if (download && row.isConnected) {
      const action = app.node('a'); action.href = download.url.href;
      for (const attr of ['rel', 'download', 'referrerpolicy']) {
        if (download.link.hasAttribute(attr)) action.setAttribute(attr, download.link.getAttribute(attr));
      }
      action.click();
      return;
    }
    entry.status.textContent = 'Direct download unavailable for ' + label + '. Select the version label to open its torrent page.';
  }
  setGroupOpen(group, control, open) {
    const caption = open ? 'Hide version details' : 'Show version details';
    if (control.textContent !== caption) control.textContent = caption;
    control.setAttribute('aria-expanded', String(open));
    for (const [index, { row }] of group.entries()) {
      row.toggleAttribute('data-ep-version-details', open);
      if (index) this.toggle(row, 'epc-version-hidden', !open);
    }
  }
  append(rows) {
    if (!this.app.filtersReady || !this.app.settings.groupVersions) return;
    for (const key of this.collectCandidates(rows)) this.renderGroup(key);
    this.hideCollapsedPreview();
  }
  refresh() {
    const { doc, settings } = this.app;
    if (this.app.detailLayout?.torrentID) return;
    if (!this.app.filtersReady || !settings.groupVersions) { this.clear(); return; }
    this.collapsed = 0; this.groups.clear(); this.candidates.clear();
    const representatives = new Set(), members = new Set();
    for (const key of this.collectCandidates(doc.querySelectorAll('tr.torrent'))) {
      const group = this.renderGroup(key);
      if (!group) continue;
      representatives.add(group[0].row);
      for (const { row } of group.slice(1)) members.add(row);
    }
    for (const [row, marker] of this.moves) if (!members.has(row) && row.isConnected) {
      if (marker.isConnected) marker.before(row);
      marker.remove(); this.moves.delete(row);
    }
    for (const [row, entry] of this.controls) if (!representatives.has(row)) {
      this.removeOptions(entry);
      this.controls.delete(row);
    }
    for (const [row] of this.rows) {
      if (!members.has(row)) {
        this.toggle(row, 'epc-version-hidden', false); this.toggle(row, 'epc-version-member', false);
        if (!representatives.has(row)) row.removeAttribute('data-ep-version-details');
      }
      if (!row.isConnected && !this.app.detachedFilterRows.has(row)) {
        this.moves.get(row)?.remove(); this.moves.delete(row); this.rows.delete(row);
      }
    }
    this.hideCollapsedPreview();
  }
  toggleGroup(key) {
    const current = this.groups.get(key); if (!current) return;
    const { group, control, expanded } = current, open = !expanded.has(key);
    if (open) expanded.add(key); else expanded.delete(key);
    this.setGroupOpen(group, control, open);
    const difference = (open ? 1 : -1) * (group.length - 1);
    this.collapsed -= difference;
    this.app.groupVisibilityChanged(difference);
    if (open) this.app.media.prepareThumbnails(group.map(item => item.row));
    this.hideCollapsedPreview();
  }
  hideCollapsedPreview() {
    if (!this.app.preview.pinned && this.app.preview.anchor?.closest('.epc-version-hidden')) this.app.preview.hide(true);
  }
  toggle(row, name, wanted) { if (row.classList.contains(name) !== wanted) row.classList.toggle(name, wanted); }
  stabilizeLayouts() {
    if (this.app.detailLayout?.torrentID || !this.app.settings.groupVersions || this.app.backfill?.busy) return;
    for (const table of this.app.doc.querySelectorAll('table.torrent_table,table#torrent_table')) {
      if (table.matches('.epc-result-grid,[data-ep-list-columns]')) continue;
      if (this.layouts.has(table) || table.querySelector(':scope > colgroup') || table.querySelectorAll('tr.torrent').length < 200) continue;
      const row = [...table.querySelectorAll('tr.torrent')].find(row => row.getClientRects().length);
      if (!row) continue;
      const titleCell = resultTitleLink(row)?.closest('td'); if (!titleCell) continue;
      const sizes = [], flexible = new Set();
      for (const cell of row.cells) {
        const width = cell.getBoundingClientRect().width;
        if (!(width > 0)) continue;
        for (let i = 0; i < (cell.colSpan || 1); i++) {
          if (cell === titleCell) flexible.add(sizes.length);
          sizes.push(width / (cell.colSpan || 1));
        }
      }
      const width = sizes.reduce((sum, size) => sum + size, 0); if (!width || sizes.length < 2) continue;
      if (!flexible.size) continue;
      const columns = this.app.node('colgroup', null, 'epc-version-columns');
      let fixedWidth = 0;
      for (let index = 0; index < sizes.length; index++) {
        const col = this.app.node('col');
        if (!flexible.has(index)) { col.style.width = sizes[index].toFixed(2) + 'px'; fixedWidth += sizes[index]; }
        columns.append(col);
      }
      // Metadata keeps the space its native content/header needed. Only Name
      // flexes on resize; do not shrink header labels with percentage columns.
      const minimumTitle = Math.max(180, this.app.settings.inlineThumbnails ? this.app.settings.thumbnailSize + 24 : 0);
      table.style.setProperty('--epc-table-min-width', Math.ceil(fixedWidth + minimumTitle) + 'px');
      table.prepend(columns); table.classList.add('epc-stable-columns'); this.layouts.set(table, columns);
    }
  }
  releaseLayout(table) {
    const columns = this.layouts.get(table); if (!columns) return;
    columns.remove(); table.classList.remove('epc-stable-columns');
    table.style.removeProperty('--epc-table-min-width'); this.layouts.delete(table);
  }
  forget(root) {
    for (const [table] of this.layouts) if (!table.isConnected && (table === root || root.contains(table))) this.releaseLayout(table);
  }
  clear() {
    for (const [table] of this.layouts) this.releaseLayout(table);
    for (const [row, marker] of this.moves) {
      if (row.isConnected && marker.isConnected) marker.before(row);
      marker.remove();
    }
    this.moves.clear();
    for (const [row, entry] of this.rows) {
      this.toggle(row, 'epc-version-hidden', false); this.toggle(row, 'epc-version-member', false);
      row.removeAttribute('data-ep-version-details');
      if (!entry.originalID && /^epc-version-row-/.test(row.id)) row.removeAttribute('id');
      if (!row.isConnected && !this.app.detachedFilterRows.has(row)) this.rows.delete(row);
    }
    for (const entry of this.controls.values()) this.removeOptions(entry);
    this.controls.clear(); this.groups.clear(); this.candidates.clear(); this.collapsed = 0;
  }
  dispose() { this.clear(); this.rows.clear(); }
}

// Extract positive tag terms without turning NOT/negative clauses into matches.
// This annotates individual terms; it does not claim to evaluate a result's query.
export function positiveTagTerms(query) {
  const tokens = String(query || '').match(/\(|\)|[!+-]|[\p{L}\p{N}_.*]+/gu) || [];
  const terms = new Set(), stack = [false]; let negative = false;
  for (const token of tokens) {
    if (/^(?:NOT|!|-)$/i.test(token)) { negative = !negative; continue; }
    if (token === '+') continue;
    if (token === '(') { stack.push(stack.at(-1) !== negative); negative = false; continue; }
    if (token === ')') { if (stack.length > 1) stack.pop(); negative = false; continue; }
    if (/^(?:AND|OR)$/i.test(token)) { negative = false; continue; }
    if (!(stack.at(-1) !== negative)) terms.add(token.toLocaleLowerCase());
    negative = false;
  }
  return [...terms];
}

export function matchesTagTerm(value, term) {
  // Literal segments avoid regular-expression backtracking for wildcard queries.
  const parts = term.split('*');
  if (parts.length === 1) return value === term;
  return matchesTagParts(value, parts);
}

function matchesTagParts(value, parts) {
  if (!value.startsWith(parts[0])) return false;
  let cursor = parts[0].length;
  for (const part of parts.slice(1, -1)) {
    const index = value.indexOf(part, cursor); if (index < 0) return false;
    cursor = index + part.length;
  }
  const end = parts.at(-1);
  return value.length - cursor >= end.length && value.endsWith(end);
}

export class TagHighlights {
  constructor(app) {
    this.app = app; this.originals = new Map(); this.index = new Map(); this.values = new WeakMap();
    this.cues = new Map();
    this.touchPointer = app.win.matchMedia?.('(any-pointer: coarse)');
    this.touchPickers = new WeakMap();
  }
  refreshStoredPreferences(report = false) {
    const { app } = this;
    const before = tagHighlightPreferences(app.settings);
    app.preferences.refresh();
    const changed = !samePreference(before, tagHighlightPreferences(app.settings));
    if (changed && report) app.toast('Tag highlights changed in another tab. Review them and try again.');
    return changed;
  }
  categories() {
    const { tagCategories, favoriteTags, cautionTags } = this.app.settings;
    if (this.categorySource !== tagCategories || this.favoriteSource !== favoriteTags || this.cautionSource !== cautionTags || !this.groups) {
      this.categorySource = tagCategories; this.favoriteSource = favoriteTags; this.cautionSource = cautionTags;
      this.groups = tagCategoriesWithTags(this.app.settings);
      this.assignments = new Map();
      this.members = new Map();
      for (const group of this.groups) {
        const tags = new Set(tagListTokens(group.tags));
        this.members.set(group.id, tags);
        for (const tag of tags) this.assignments.set(tag, group);
      }
    }
    return this.groups;
  }
  activeView() {
    const group = this.categories().find(group => group.id === this.activeCategory && group.enabled);
    if (!group) this.activeCategory = null;
    return group ? this.members.get(group.id) : null;
  }
  matchesView(row, matches) {
    return !matches || Array.from(row.querySelectorAll(resultTagSelector)).some(tag => matches.has(tag.textContent.trim().toLocaleLowerCase()));
  }
  showMatches(id) {
    const { app } = this;
    if (id && app.activePane) app.closePane();
    this.activeCategory = id;
    app.resultFilters.refreshView();
    app.media.demandListener?.();
    if (id && !this.viewChip.hidden) this.viewChip.focus();
    else app.paneButtons.get('filters')?.focus();
  }
  mountView() {
    if (this.app.detailLayout?.torrentID) return;
    this.viewChip = this.app.button('', () => this.showMatches(null));
    this.viewChip.className = 'epc-active-filter epc-category-view';
    this.viewChip.hidden = true;
    this.app.toolbarStatus.append(this.viewChip);
  }
  syncView(count) {
    if (!this.viewChip) return;
    const group = this.categories().find(group => group.id === this.activeCategory);
    this.viewChip.hidden = !group;
    if (!group) return;
    const caption = group.name + ' · ' + count.toLocaleString() + (count === 1 ? ' result' : ' results') + ' ×';
    if (caption !== this.viewChip.textContent) this.viewChip.textContent = caption;
    this.viewChip.setAttribute('aria-label', 'Clear ' + group.name + ' view. ' + count + (count === 1 ? ' result' : ' results'));
  }
  refresh(root) {
    if (root?.matches?.('img,source,video,canvas')) return;
    const { app } = this, { doc, settings } = app;
    const query = new URL(app.win.location.href).searchParams.get('taglist') ?? doc.querySelector('#search_form [name=taglist]')?.defaultValue ?? '';
    const groups = this.categories();
    const changed = groups !== this.renderedGroups;
    const queryChanged = query !== this.querySource;
    const layout = [settings.resultsView, settings.gridShowTags, settings.gridTagCues].join();
    const layoutChanged = layout !== this.cueLayout;
    this.cueLayout = layout;
    const affected = new Set();
    if (changed) {
      const before = this.renderedAssignments || new Map();
      for (const value of new Set([...before.keys(), ...this.assignments.keys()])) {
        const old = before.get(value), next = this.assignments.get(value);
        if (old?.id !== next?.id || old?.name !== next?.name || old?.color !== next?.color || old?.enabled !== next?.enabled) affected.add(value);
      }
      // Order changes affect cue labels even when the individual tags keep their styles.
      if (groups.map(group => group.id).join() !== this.renderedGroups?.map(group => group.id).join()) {
        for (const value of this.assignments.keys()) affected.add(value);
      }
      this.renderedGroups = groups;
      this.renderedAssignments = this.assignments;
    }
    if (queryChanged) {
      this.querySource = query;
      const terms = positiveTagTerms(query);
      this.exact = new Set(terms.filter(term => !term.includes('*')));
      this.wildcards = terms.filter(term => term.includes('*')).map(term => term.split('*'));
    }
    const selector = '#content div.tags>a,#content ul#torrent_tags_list>li>a';
    const tags = new Set();
    const rows = new Set();
    if (this.initialized && changed && !queryChanged && !layoutChanged) {
      for (const value of affected) for (const tag of this.index.get(value) || []) tags.add(tag);
    } else if (!root || queryChanged || layoutChanged || !this.initialized) root = doc;
    if (root) {
      for (const scope of Array.isArray(root) ? root : [root]) {
        const row = scope.closest?.('tr.torrent');
        if (row) rows.add(row);
        for (const tag of scope.matches?.(selector) ? [scope] : scope.querySelectorAll?.(selector) || []) tags.add(tag);
      }
    }
    this.initialized = true;
    for (const tag of tags) {
      const row = tag.closest('tr.torrent');
      if (row) rows.add(row);
      const value = tag.textContent.trim().toLocaleLowerCase();
      const previous = this.values.get(tag);
      if (previous !== value) {
        const entries = this.index.get(previous); entries?.delete(tag);
        if (entries && !entries.size) this.index.delete(previous);
        if (!this.index.has(value)) this.index.set(value, new Set());
        this.index.get(value).add(tag); this.values.set(tag, value);
      }
      const assignment = this.assignments.get(value);
      const group = assignment?.enabled ? assignment : null;
      const tone = group?.id || '';
      const matched = this.exact.has(value) || this.wildcards.some(parts => matchesTagParts(value, parts));
      const reasons = [tag.classList.contains('nseHardPassTag') ? 'Hard Pass' : tag.classList.contains('nseHiddenTag') ? 'Blocked tag' :
        tag.classList.contains('nseWhitelistedTag') ? 'Allowed tag' : '', group ? group.name + ' tag' : '',
        matched ? 'Matches a search tag' : ''].filter(Boolean);
      if (tone || matched || reasons.length) {
        if (!this.originals.has(tag)) this.originals.set(tag, tag.getAttribute('title'));
        if (tag.dataset.epTagTone !== tone) tag.dataset.epTagTone = tone;
        if (tag.style.getPropertyValue('--epc-tag-background') !== (group?.color || '')) styleHighlight(tag, group?.color);
        if (tag.classList.contains('epc-tag-match') !== matched) tag.classList.toggle('epc-tag-match', matched);
        const title = [this.originals.get(tag), ...reasons].filter(Boolean).join(' · ');
        if (tag.title !== title) tag.title = title;
      } else this.restore(tag);
    }
    if (root === doc) for (const row of this.cues.keys()) rows.add(row);
    const showTagsDrawer = settings.resultsView === 'grid' && settings.gridShowTags !== 'all';
    if (showTagsDrawer || this.cues.size) for (const row of rows) this.refreshCue(row, showTagsDrawer);
    this.refreshDetailTags();
  }
  refreshCue(row, enabled) {
    const { app } = this;
    const tags = enabled && row.isConnected ? [...row.querySelectorAll('div.tags:not(.hidden,[hidden]) > a')] : [];
    let cue = this.cues.get(row);
    if (!tags.length) { removeGridCardAction(cue); this.cues.delete(row); return; }
    const title = row.querySelector('[data-ep-grid-title]') || resultTitleLink(row);
    if (!title) return;
    const actions = gridCardActions(app, title);
    if (!cue) {
      cue = app.node('details', null, 'epc-root epc-grid-tag-cue');
      cue.append(app.node('summary'));
      cue.addEventListener('toggle', () => {
        if (cue.open) this.refreshTouchPicker(cue, row);
        app.media.invalidateLayout();
      });
      actions.prepend(cue); this.cues.set(row, cue);
    }
    if (cue.open) this.refreshTouchPicker(cue, row);
    const matched = new Set(tags.map(tag => this.assignments.get(this.values.get(tag))));
    const showBadges = app.settings.gridShowTags === 'demand' && app.settings.gridTagCues;
    const groups = showBadges ? this.categories().filter(group => group.enabled && matched.has(group)) : [];
    const summary = cue.firstElementChild;
    const signature = JSON.stringify(groups.map(({ name, color }) => [name, color]));
    if (summary.dataset.epCategories === signature) return;
    summary.dataset.epCategories = signature;
    summary.setAttribute('aria-label', ['Tags', ...groups.map(group => group.name)].join(', '));
    summary.replaceChildren(app.node('span', 'Tags'), ...groups.map(group => {
      const label = app.node('span', group.name, 'epc-tag-swatch');
      styleHighlight(label, group.color);
      return label;
    }));
  }
  refreshTouchPicker(cue, row) {
    const { app } = this;
    let entry = this.touchPickers.get(cue);
    const available = this.touchPointer?.matches && app.storage.get('nseRightClickManagementEnabled', true) &&
      app.storage.get('nseRCMTagsEnabled', true) && (app.engineReady || app.resultFilters.bookmarks);
    if (!available) { if (entry) entry.control.hidden = true; return; }
    if (!entry) {
      const control = app.node('div', null, 'epc-grid-tag-picker');
      const select = app.node('select'); select.setAttribute('aria-label', 'Tag to highlight');
      const open = app.button('Highlight', () => {
        const link = entry.links[Number(select.value)];
        if (select.value && link?.isConnected) app.openTagMenu(link, open);
      });
      select.addEventListener('change', () => { open.disabled = !select.value; });
      control.append(select, open); cue.append(control);
      this.touchPickers.set(cue, entry = { control, select, open });
    }
    entry.control.hidden = false;
    const links = [...row.querySelectorAll('div.tags:not(.hidden,[hidden]) > a')];
    const names = links.map(link => link.textContent.trim());
    const signature = JSON.stringify(names);
    entry.links = links;
    if (signature === entry.signature) return;
    entry.signature = signature;
    const placeholder = app.node('option', 'Choose a tag'); placeholder.value = '';
    entry.select.replaceChildren(placeholder, ...names.map((name, index) => {
      const option = app.node('option', name); option.value = String(index); return option;
    }));
    entry.open.disabled = true;
  }
  refreshDetailTags() {
    const { app } = this;
    const list = app.doc.querySelector('ul#torrent_tags_list');
    if (list !== this.detailList) {
      this.releaseDetailTags();
      this.detailList = list;
      this.detailExpanded = false;
    }
    if (!list) return;
    const { adaptiveDetailTags, collapsedDetailTags } = app.settings;
    list.toggleAttribute('data-ep-adaptive-tags', adaptiveDetailTags);
    const collapsed = new Set(tagListTokens(collapsedDetailTags));
    let count = 0, hasTags = false;
    for (const item of list.children) {
      const tag = item.matches('li') && item.querySelector(':scope > a');
      const name = tag && !item.hidden && !item.classList.contains('hidden') && tag.textContent.trim();
      if (name) hasTags = true;
      const low = !!name && collapsed.has(name.toLocaleLowerCase());
      item.toggleAttribute('data-ep-low-priority-tag', low);
      if (low) count++;
      if (this.detailEditor && this.detailEditor.tone !== null) this.refreshDetailTarget(item, tag, name);
    }
    if (!count) this.detailExpanded = false;
    list.toggleAttribute('data-ep-tags-expanded', this.detailExpanded);
    if (!hasTags) {
      this.removeDetailEditor();
      return;
    }
    if (!this.detailControls) this.mountDetailEditor(list);
    this.detailToggle.hidden = !count;
    const label = (this.detailExpanded ? 'Hide ' : 'Show ') + count + (count === 1 ? ' other tag' : ' other tags');
    if (this.detailToggle.textContent !== label) this.detailToggle.textContent = label;
    this.detailToggle.setAttribute('aria-expanded', String(this.detailExpanded));
    this.refreshDetailEditor();
  }
  mountDetailEditor(list) {
    const { app } = this;
    const controls = app.node('div', null, 'epc-root epc-detail-tag-actions');
    const toolbar = app.node('div', null, 'epc-detail-highlight-toolbar');
    const choices = app.node('div', null, 'epc-detail-highlight-tools');
    choices.setAttribute('role', 'group'); choices.setAttribute('aria-label', 'Highlight as');
    const quick = app.node('div', null, 'epc-detail-highlight-quick');
    const extra = app.node('div', null, 'epc-detail-highlight-tools epc-detail-highlight-more');
    extra.id = 'epc-detail-highlight-more';
    extra.setAttribute('role', 'group'); extra.setAttribute('aria-label', 'More highlight categories');
    const more = app.button('More', () => this.showDetailHighlightChoices(extra.hidden), 'More highlight categories');
    more.setAttribute('aria-controls', extra.id);
    const clear = app.button('Clear highlight', () => this.setDetailHighlightTool('', clear));
    clear.dataset.highlight = 'clear';
    choices.append(app.node('span', 'Highlight as', 'epc-detail-highlight-label'), quick, clear, more);
    const session = app.node('div', null, 'epc-detail-highlight-session');
    const prompt = app.node('span');
    const actions = app.node('div', null, 'epc-detail-highlight-tools');
    const undo = app.button('Undo', () => this.undoDetailHighlight());
    const done = app.button('Done', () => this.setDetailHighlightTool(null));
    actions.append(undo, done);
    session.append(prompt, actions);
    const feedback = app.node('span');
    feedback.setAttribute('role', 'status');
    const events = new app.win.AbortController();
    this.detailEditor = { quick, extra, more, clear, session, prompt, undo, done, feedback, events, tone: null, history: [] };
    extra.hidden = true; more.setAttribute('aria-expanded', 'false');
    this.detailToggle = app.button('', () => {
      this.detailExpanded = !this.detailExpanded;
      this.refreshDetailTags();
      app.media.invalidateLayout();
    });
    this.detailToggle.setAttribute('aria-controls', list.id);
    toolbar.append(choices, extra, this.detailToggle);
    controls.append(toolbar, session, feedback);
    list.before(controls);
    this.detailControls = controls;
    applyWorkspaceTheme(app, [controls]);
    list.addEventListener('click', event => {
      const target = event.target.closest('.epc-detail-tag-target');
      if (!target || this.detailEditor.tone === null) return;
      event.stopPropagation();
      this.applyDetailHighlight(target.textContent);
    }, { signal: events.signal });
    const escape = event => {
      if (event.key !== 'Escape' || (extra.hidden && this.detailEditor.tone === null)) return;
      event.preventDefault(); event.stopPropagation();
      if (extra.hidden) this.setDetailHighlightTool(null);
      else { this.showDetailHighlightChoices(false); more.focus(); }
    };
    for (const container of [controls, list]) container.addEventListener('keydown', escape, { signal: events.signal });
  }
  showDetailHighlightChoices(open) {
    const { extra, more } = this.detailEditor;
    extra.hidden = !open; more.setAttribute('aria-expanded', String(open));
    this.app.media.invalidateLayout();
  }
  setDetailHighlightTool(tone, trigger) {
    const { detailEditor: editor, detailList: list } = this;
    editor.tone = tone;
    if (trigger) editor.trigger = editor.extra.contains(trigger) ? editor.more : trigger;
    this.showDetailHighlightChoices(false);
    list.toggleAttribute('data-ep-tag-highlighting', tone !== null);
    if (tone === null) for (const target of list.querySelectorAll('.epc-detail-tag-target')) target.remove();
    this.refreshDetailTags();
    if (tone === null || (trigger && editor.trigger !== trigger)) editor.trigger?.focus();
    if (tone !== null) editor.feedback.textContent = editor.prompt.textContent;
  }
  refreshDetailEditor() {
    const { app, detailEditor: editor } = this;
    const groups = this.categories().filter(group => group.enabled);
    const signature = JSON.stringify(groups.map(({ id, name, color }) => [id, name, color]));
    if (editor.groups !== signature) {
      editor.groups = signature;
      const focused = app.doc.activeElement;
      const focusedChoice = editor.quick.contains(focused) || editor.extra.contains(focused);
      const replacements = groups.map(group => {
        const choice = this.highlightChoice(group, () => this.setDetailHighlightTool(group.id, choice));
        return choice;
      });
      const choiceFor = id => replacements.find(choice => choice.dataset.highlight === id);
      editor.quick.replaceChildren(...replacements.slice(0, 3));
      editor.extra.replaceChildren(...replacements.slice(3));
      editor.more.hidden = replacements.length <= 3;
      if (editor.more.hidden) this.showDetailHighlightChoices(false);
      const fallback = editor.more.hidden ? editor.clear : editor.more;
      if (editor.trigger?.dataset.highlight && editor.trigger !== editor.clear) {
        const current = choiceFor(editor.trigger.dataset.highlight);
        editor.trigger = current?.parentElement === editor.quick ? current : fallback;
      }
      if (focusedChoice) {
        const replacement = choiceFor(focused.dataset.highlight);
        (replacement && !replacement.closest('[hidden]') ? replacement : fallback).focus();
      } else if (editor.more.hidden && focused === editor.more) {
        fallback.focus();
      }
    }
    const group = groups.find(group => group.id === editor.tone);
    if (editor.tone && !group) {
      editor.feedback.textContent = 'The selected highlight category is unavailable.';
      this.setDetailHighlightTool(null);
      return;
    }
    const active = editor.tone !== null;
    for (const button of this.detailControls.querySelectorAll('[data-highlight]')) {
      const pressed = String(active && (editor.tone || 'clear') === button.dataset.highlight);
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
    }
    editor.session.hidden = !active && !editor.history.length;
    editor.session.toggleAttribute('data-ep-tag-highlighting', active);
    editor.done.hidden = !active;
    editor.undo.hidden = !editor.history.length;
    const prompt = group ? 'Select tags to mark as ' + group.name + '.' :
      active ? 'Select tags to clear their highlights.' : 'Highlights saved.';
    if (editor.prompt.textContent !== prompt) editor.prompt.textContent = prompt;
  }
  refreshDetailTarget(item, tag, name) {
    let target = item.querySelector(':scope > .epc-detail-tag-target');
    if (!name) { target?.remove(); return; }
    if (!target) {
      target = this.app.node('button', null, 'epc-detail-tag-target');
      target.type = 'button';
    }
    // Keep the site's original link in the tag row for search, sorting and filtering.
    if (tag.nextElementSibling !== target) tag.after(target);
    if (target.textContent !== name) target.textContent = name;
    const group = this.assignments.get(name.toLocaleLowerCase());
    const color = group?.enabled ? group.color : '';
    if (target.style.getPropertyValue('--epc-tag-background') !== color) styleHighlight(target, color);
    target.toggleAttribute('data-ep-tag-marked', !!color);
    const label = group ? name + ', highlighted as ' + group.name : name;
    if (target.getAttribute('aria-label') !== label) target.setAttribute('aria-label', label);
  }
  applyDetailHighlight(name) {
    const editor = this.detailEditor;
    const tag = name.toLocaleLowerCase(), after = editor.tone;
    this.categories();
    const before = this.assignments.get(tag)?.id || '';
    if (before === after || !this.assign(new Set([tag]), after)) return;
    editor.history.push({ name, tag, before, after });
    const category = this.assignments.get(tag);
    editor.feedback.textContent = category ? name + ' marked as ' + category.name + '.' : 'Cleared highlight for ' + name + '.';
    this.refreshDetailEditor();
  }
  undoDetailHighlight() {
    const editor = this.detailEditor;
    const edit = editor.history.at(-1);
    if (!edit) return;
    const groups = this.categories();
    if ((this.assignments.get(edit.tag)?.id || '') !== edit.after || (edit.before && !groups.some(group => group.id === edit.before))) {
      this.app.toast('The highlight for ' + edit.name + ' changed elsewhere.');
    } else {
      if (!this.assign(new Set([edit.tag]), edit.before)) return;
      editor.feedback.textContent = 'Undid highlight change for ' + edit.name + '.';
    }
    editor.history.pop();
    this.refreshDetailEditor();
    if (!editor.history.length) (editor.done.hidden ? editor.trigger : editor.done)?.focus();
  }
  removeDetailEditor() {
    this.detailEditor?.events.abort();
    this.detailControls?.remove();
    this.detailControls = this.detailToggle = this.detailEditor = null;
    this.detailList?.removeAttribute('data-ep-tag-highlighting');
    for (const target of this.detailList?.querySelectorAll('.epc-detail-tag-target') || []) target.remove();
  }
  releaseDetailTags() {
    this.removeDetailEditor();
    this.detailList?.removeAttribute('data-ep-adaptive-tags');
    this.detailList?.removeAttribute('data-ep-tags-expanded');
    for (const item of this.detailList?.children || []) item.removeAttribute('data-ep-low-priority-tag');
  }
  forget(root) {
    for (const row of [root, ...root.querySelectorAll('tr.torrent')]) {
      removeGridCardAction(this.cues.get(row)); this.cues.delete(row);
    }
    for (const tag of [root, ...root.querySelectorAll(resultTagSelector + ',' + detailTagSelector)]) {
      const value = this.values.get(tag), entries = this.index.get(value);
      entries?.delete(tag); if (entries && !entries.size) this.index.delete(value);
      this.values.delete(tag); this.restore(tag);
    }
  }
  restore(tag) {
    if (!this.originals.has(tag)) return;
    const title = this.originals.get(tag);
    if (title == null) tag.removeAttribute('title'); else tag.title = title;
    styleHighlight(tag, null);
    tag.removeAttribute('data-ep-tag-tone'); tag.classList.remove('epc-tag-match'); this.originals.delete(tag);
  }
  commit(edit) {
    const app = this.app;
    if (!app.preferences.flush() || this.refreshStoredPreferences(true)) return false;
    const groups = this.categories().map(group => ({ ...group }));
    edit(groups);
    if (app.preferences.flush(tagCategorySettings(groups))) return true;
    app.toast('Could not save the highlight changes.');
    return false;
  }
  assign(tags, id) {
    return this.commit(groups => {
      for (const group of groups) {
        const remaining = tagListTokens(group.tags).filter(tag => !tags.has(tag));
        group.tags = (group.id === id ? remaining.concat([...tags]) : remaining).join(' ');
      }
    });
  }
  choose(tag, tone) {
    const app = this.app;
    this.categories();
    const group = this.groups.find(group => group.id === tone && group.enabled);
    if (!tag || (tone && !group) || !this.assign(new Set([tag]), tone)) return false;
    app.toast(group ? 'Highlighted as ' + group.name + '.' : 'Highlight cleared.');
    return true;
  }
  menu(menu, kind, value) {
    menu.querySelector('.epc-highlight-actions')?.remove();
    if (kind !== 'tag') return;
    const tag = value.trim().toLocaleLowerCase();
    menu.append(this.highlightActions(tag, tone => {
      if (!this.choose(tag, tone)) return;
      menu.classList.add('hidden');
      const anchor = this.app.ruleMenuOrigin;
      if (anchor?.closest('.epc-filter-hidden')) this.viewChip?.focus();
      else anchor?.focus({ preventScroll: true });
    }));
  }
  highlightChoice(category, listener) {
    const { app } = this;
    const button = app.button(category.name, listener);
    button.dataset.highlight = category.id;
    const swatch = app.node('i', null, 'epc-tag-color-dot');
    swatch.setAttribute('aria-hidden', 'true');
    button.prepend(swatch);
    styleHighlight(button, category.color);
    return button;
  }
  highlightActions(tag, choose) {
    const { app } = this;
    const group = app.node('section', null, 'epc-highlight-actions'); group.setAttribute('aria-label', 'Tag highlight');
    group.append(app.node('p', 'Highlight as', 'epc-caption'));
    const choices = app.node('div', null, 'epc-highlight-choices');
    group.append(choices);
    const categories = this.categories();
    const selected = this.assignments.get(tag)?.id;
    for (const category of categories.filter(category => category.enabled)) {
      const button = this.highlightChoice(category, () => choose(category.id));
      button.setAttribute('aria-pressed', String(selected === category.id));
      choices.append(button);
    }
    const clear = app.button('Clear highlight', () => choose(''));
    clear.dataset.highlight = 'clear'; clear.hidden = !selected; group.append(clear);
    return group;
  }
  dispose() {
    for (const tag of this.originals.keys()) this.restore(tag);
    this.index.clear();
    for (const cue of this.cues.values()) removeGridCardAction(cue);
    this.cues.clear(); this.releaseDetailTags();
  }
}
