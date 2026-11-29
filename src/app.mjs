// SPDX-License-Identifier: GPL-3.0-or-later
import { DEFAULTS, validateSettings, escapeHTML, safeImageURL, canonicalImageURL, clamp,
  legacyOriginal, fullSizeURL, thumbnailCandidates, parseOverlayDefinitions,
  imageState, editableTarget, isSaveShortcut, SEARCH_NAMES, validateSearches, MediaPool } from './core.mjs';
import { mountFilterControls, adoptRuleMenu, positionTagMenu, styleRowControls, applyWorkspaceTheme,
  adoptNotificationControls, optionGroup, setupSettingsSearch, keyboardShortcutList, companionIcon, toolbarPageName,
  createWorkspaceChrome, createWorkspacePane, styleWorkspaceSwitch, updateWorkspacePane } from './workspace.mjs';
import { PreferencesController, SETTINGS_KEY, addSettingsWrites, captureFilterBaseline, readPreferenceValues,
  restoreFilterBaseline, samePreference, writePreferences } from './preferences.mjs';
import { BackfillController, backfillURL, torrentID } from './backfill.mjs';
import { CollageQuickAdd } from './collage-quick-add.mjs';
import { OnboardingController } from './onboarding.mjs';
import { PersistentImageCache, cacheBytes, cacheActivityWindows } from './image-cache.mjs';
import { createSavedSearchEditor } from './search-editor.mjs';
import { resultTitleLink, VersionGroups, TagHighlights } from './result-tools.mjs';
import { TagHighlightManager } from './tag-highlight-manager.mjs';
import { ResultGrid, gridCardSizeChoices } from './grid-view.mjs';
import { DetailLayout, detailImageLink } from './detail-layout.mjs';
import { ResultFilters } from './result-filters.mjs';
import { compileConditionalRules } from './conditional-rules.mjs';
import { mountLuminanceImport } from './luminance-import.mjs';
import { mountTemplateSync } from './template-sync.mjs';
import { mountSettingTooltips, setSettingHelp, settingHelp } from './setting-help.mjs';
import { coalesceScanRoots, presentationMutation, mutationChangesResults } from './scheduling.mjs';

const SEARCH_KEY = 'ep.searches';
const CACHE_STATS_PIN_KEY = 'ep.cacheStatsPinned';
const DIAGNOSTIC_LIMIT = 3000;
const OWN = '.epc-root,.epc-thumbnail,.epc-cover-image,.epc-cover-status,.epc-grid-gif-poster,.epc-grid-gif-playback,.epc-media-retry,.epc-engine,.epc-versions,.epc-version-downloads,.epc-version-columns,.epc-grid-card-actions,#nseOuter,#nseFloatyBoi';
const hiddenMedia = '.hidden:not(.epc-revealed),[hidden],.epc-filter-hidden,.epc-version-hidden,[data-ep-detail-original-hidden]';
const detailGalleryRoot = '.epc-detail-preview-images,.epc-detail-spoiler-gallery';
const galleryImageSelector = `:is(${detailGalleryRoot}) img`;
function galleryTrigger(image) {
  const anchor = image.closest('a[href]');
  return anchor?.querySelectorAll('img').length === 1 ? anchor : image;
}
// Image URLs can be extensionless, and formats such as WebP can carry animation.
const coverMayAnimate = source => !/\.(?:jpe?g|bmp|ico)$/i.test(new URL(source).pathname);
const loadLabels = {
  thumbnail: 'Thumbnails', cover: 'Collage covers', animation: 'Cover playback', preview: 'Image previews',
  image: 'Page images', background: 'Background images', backfill: 'Result pages', collage: 'Collage update'
};
const emptyLoadCounts = () => ({ ready: 0, partial: 0, failed: 0, pending: 0, deferred: 0 });
const pendingLoadStates = ['queued', 'loading', 'streaming', 'retrying', 'stalled'];
function countLoad(counts, state) {
  if (pendingLoadStates.includes(state)) counts.pending++;
  else if (['ready', 'partial', 'failed', 'deferred'].includes(state)) counts[state]++;
}
const searchSignature = fields => JSON.stringify(fields.map(field => [field.name, field.type, field.value, !!field.checked]));
const smallLegacyResize = source => {
  const resize = source.match(/\/images\/resize\/(\d+)\//);
  return resize && Number(resize[1]) <= 350 && !!legacyOriginal(source);
};

export function captureSearch(form) {
  const fields = [];
  for (const control of Array.from(form.elements || [])) {
    if (!SEARCH_NAMES.test(control.name) || control.disabled) continue;
    if (control.type === 'select-multiple') {
      for (const option of Array.from(control.selectedOptions)) {
        fields.push({ name: control.name, type: control.type, value: option.value, checked: false });
      }
    } else fields.push({ name: control.name, type: control.type, value: control.value, checked: !!control.checked });
  }
  return fields;
}

export function applySearch(form, saved, append = false) {
  const textNames = new Set(['searchtext', 'title', 'filelist', 'taglist', 'searchstr']);
  const controls = Array.from(form.elements || []);
  if (!append) {
    for (const control of controls) {
      if (!SEARCH_NAMES.test(control.name)) continue;
      if (control.type === 'checkbox' || control.type === 'radio') control.checked = false;
      else if (textNames.has(control.name) || ['sizeall', 'sizerange'].includes(control.name)) control.value = '';
    }
  }
  for (const field of saved.fields) {
    const matches = controls.filter(c => c.name === field.name);
    for (const control of matches) {
      if (control.type === 'checkbox' || control.type === 'radio') {
        if (control.type === 'radio' && control.value !== field.value) continue;
        control.checked = append && /^filter_cat\[/.test(field.name) ? control.checked || field.checked : field.checked;
      } else if (control.type === 'select-multiple') {
        const selected = saved.fields.filter(f => f.name === field.name).map(f => f.value);
        for (const option of Array.from(control.options)) option.selected = selected.includes(option.value) || append && option.selected;
      } else if (append && textNames.has(field.name)) {
        if (field.value.trim() && control.value.trim() !== field.value.trim()) {
          control.value = [control.value.trim(), field.value.trim()].filter(Boolean).join(' ');
        }
      } else if (!append || field.value.trim()) control.value = field.value;
      const EventClass = control.ownerDocument.defaultView.Event;
      control.dispatchEvent(new EventClass('input', { bubbles: true }));
      control.dispatchEvent(new EventClass('change', { bubbles: true }));
    }
  }
}

export class CompanionApp {
  get revealingFiltered() { return this.settings.showFilteredResults && !this.detailLayout?.torrentID; }
  get showingFilteredOnly() { return this.revealingFiltered && this.settings.showFilteredMode === 'only'; }

  constructor(win, storage, options = {}) {
    this.win = win; this.doc = win.document; this.storage = storage; this.options = options;
    const savedSettings = readPreferenceValues(storage);
    this.hasExistingPreferences = Object.keys(savedSettings).length > 0 || storage.list().some(key => key.startsWith('nse'));
    this.onboardingComplete = storage.get('ep.onboardingDone', false) === true;
    if (!this.hasExistingPreferences && !this.onboardingComplete) savedSettings.keyboardShortcuts = false;
    if (!Object.hasOwn(savedSettings, 'backfillEnabled')) savedSettings.backfillEnabled = storage.get('nseBackfillButtonEnabled', true);
    if (!Object.hasOwn(savedSettings, 'backfillPages')) savedSettings.backfillPages = storage.get('nseBackfillPageLimit', 5);
    if (!savedSettings.navigationScope) savedSettings.navigationScope = savedSettings.globalArrowNavigation ? 'site' :
      storage.get('nseArrowNavigationEnabled', false) ? 'results' : 'off';
    if (storage.get('ep.mediaRevision', 0) < 2) {
      // Upgrade the old two-slot default, retaining other explicit tuning.
      if (savedSettings.concurrency === 2) savedSettings.concurrency = 6;
      storage.set(SETTINGS_KEY, savedSettings);
      storage.set('ep.mediaRevision', 2);
    }
    this.settings = validateSettings(savedSettings);
    this.log = []; this.assetIds = new Map(); this.nextAssetId = 0; this.cleanups = [];
    this.roots = new Set(); this.scanPending = false; this.mounted = false; this.disposed = false;
    this.searches = [];
    this.searchEdits = new Map();
    this.filtersReady = !options.waitForFilters;
    this.removedFilterIDs = new Set();
    this.detachedFilterRows = new Map();
    this.preferences = new PreferencesController(this);
    this.resultFilters = new ResultFilters(this);
    try {
      const existing = storage.get(SEARCH_KEY, null);
      this.searches = validateSearches(existing || JSON.parse(storage.get('empSavedSearches', '[]')));
    } catch (e) { this.report('Saved searches could not be read: ' + e.message); }
  }
  node(tag, text, cls) {
    const node = this.doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  button(text, listener, label) {
    const button = this.node('button', text); button.type = 'button';
    if (label) button.setAttribute('aria-label', label);
    button.addEventListener('click', listener); return button;
  }
  on(target, type, listener, options) {
    target.addEventListener(type, listener, options);
    this.cleanups.push(() => target.removeEventListener(type, listener, options));
  }
  report(message) {
    const text = String(message?.message || message);
    this.appendDiagnostic({ type: 'application', message: text.slice(0, 240) });
    if (this.notice) this.notice.textContent = text;
  }
  appendDiagnostic(event) {
    if (this.log.length >= DIAGNOSTIC_LIMIT) this.log.splice(0, 200);
    this.log.push({ time: new Date().toISOString(), ...event });
  }
  record(entry, kind, details) {
    if (!this.settings.diagnostics) return;
    if (!this.assetIds.has(entry.url)) this.assetIds.set(entry.url, ++this.nextAssetId);
    const url = new URL(entry.url), candidate = new URL(entry.actualURL || entry.url);
    this.appendDiagnostic({ asset: this.assetIds.get(entry.url), host: url.host, candidateHost: candidate.host,
      resizePixels: Number(candidate.pathname.match(/^\/images\/resize\/(\d+)\//)?.[1]) || undefined,
      kind, state: entry.status, attempts: entry.attempts, lane: entry.activeLane,
      elapsedMs: entry.started ? Date.now() - entry.started : 0,
      legacyResize: !!legacyOriginal(entry.url), dimensions: entry.dimensions,
      reason: ['retrying', 'failed', 'stalled'].includes(entry.status) ? entry.reason : undefined, ...details });
  }
  toast(text) {
    this.win.clearTimeout(this.toastTimer);
    if (this.notice) {
      this.notice.textContent = text; this.notice.hidden = false;
      this.toastTimer = this.win.setTimeout(() => {
        if (!this.notice.querySelector('button')) this.notice.textContent = '';
      }, 6000);
    }
  }
  start() {
    if (this.disposed) return this;
    this.imageCache = this.options.imageCache || new PersistentImageCache({
      indexedDB: this.win.indexedDB, origin: this.win.location.origin, local: !!this.options.localImageCache,
      now: Date.now, setTimeout: this.win.setTimeout.bind(this.win), clearTimeout: this.win.clearTimeout.bind(this.win),
      request: this.options.requestImage,
      activityChannel: typeof this.win.BroadcastChannel==='function'?()=>new this.win.BroadcastChannel('empornium-companion-cache-usage'):null,
      encode: blob => new Promise((resolve,reject) => { const reader=new this.win.FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob); })
    }, () => this.settings);
    this.cacheUsageUnsubscribe=this.imageCache.subscribe?.(()=>this.scheduleCacheUsage());
    this.versions = new VersionGroups(this); this.tags = new TagHighlights(this);
    this.grid = new ResultGrid(this);
    this.detailLayout = new DetailLayout(this);
    this.media = new PageMedia(this);
    this.preview = new PreviewController(this);
    this.backfill = new BackfillController(this);
    this.collageQuickAdd = new CollageQuickAdd(this);
    this.onboarding = new OnboardingController(this);
    this.on(this.doc,'securitypolicyviolation',event=>{
      if(/^img-src/.test(event.violatedDirective||'')&&/^data(?::|$)/.test(event.blockedURI||''))this.imageCache.displayBlocked=true;
    });
    this.on(this.doc, 'error', event => {
      if (event.target?.tagName === 'IMG') this.media.inspect(event.target, true);
    }, true);
    this.on(this.doc, 'load', event => {
      if (event.target?.tagName === 'IMG') this.media.inspect(event.target);
    }, true);
    this.on(this.win, 'keydown', event => this.keydown(event));
    this.on(this.win, 'pagehide', event => {
      this.preferences.flush(); this.media.flushThumbnailHistory(); this.media.pool.flushHosts(); void this.imageCache.flushTouches();void this.imageCache.flushActivity?.();
      if (this.backfill.busy) this.backfill.stop();
      // Manager requests run in a background context: explicitly stop them
      // when this document is leaving, while retaining BFCache documents.
      if (!event.persisted) this.media.pool.dispose();
    });
    this.on(this.doc, 'pointerdown', event => {
      const menu = this.doc.getElementById('nseRCMBox');
      if (menu && !menu.contains(event.target)) menu.classList.add('hidden');
      if (this.preview.open && !this.preview.pinned && !this.preview.element.contains(event.target) &&
          !this.preview.anchor?.contains(event.target)) this.preview.hide();
    });
    this.on(this.doc, 'visibilitychange', () => { this.media.pool.pump(); this.onboarding.maybeOpen(); this.backfill.maybeAutomatic(); });
    this.on(this.win, 'online', () => this.media.resumeAutomaticRecovery(true));
    this.on(this.win, 'focus', () => { this.preferences.refresh(); this.refreshSavedSearches(); this.resultFilters.refreshSeen(); });
    this.on(this.doc, 'visibilitychange', () => {
      if(this.doc.hidden)this.cancelCacheUsage();
      else{this.preferences.refresh();this.refreshSavedSearches();this.resultFilters.refreshSeen();void this.refreshCacheUsage();}
    });
    this.observer = new this.win.MutationObserver(mutations => {
      if (this.media.coverGatePending) this.media.syncCoverGate();
      if (!this.filtersReady) { if (!this.mounted && this.doc.body) this.mount(); return; }
      let removed = false;
      for (const mutation of mutations) {
        if (mutation.target.nodeType === 1 && mutation.target.closest?.(OWN)) continue;
        if (mutation.type === 'childList' && [...mutation.addedNodes, ...mutation.removedNodes].every(node =>
          node.nodeType === 1 && node.matches('.epc-thumbnail,.epc-cover-image,.epc-cover-status,.epc-grid-gif-poster,.epc-grid-gif-playback,.epc-grid-card-actions,.epc-versions'))) continue;
        if (presentationMutation(mutation)) continue;
        const categoryTagsChanged = this.tags.activeCategory && mutation.type === 'childList' &&
          mutation.target.closest?.('tr.torrent div.tags');
        const results = !!categoryTagsChanged || mutationChangesResults(mutation);
        if (mutation.type === 'attributes') this.schedule(mutation.target, results);
        else {
          for (const node of mutation.addedNodes) if (node.nodeType === 1) this.schedule(node, results);
          for (const node of mutation.removedNodes) if (node.nodeType === 1 && !node.isConnected) {
            this.rememberRemovedFilters(node); this.preview.forget(node); this.media.noteRemoved(node); this.versions.forget(node);
            this.tags.forget(node); removed = true;
          }
          if (mutation.target.nodeType === 1 && (results || mutation.target.tagName === 'SCRIPT' ||
              mutation.target.closest('div.tags,#torrent_tags_list,a[data-ep-overlay],.torrent__cover'))) this.schedule(mutation.target, results);
        }
      }
      if (removed) this.scheduleHealth();
      if (!this.mounted && this.doc.body) this.mount();
    });
    this.observeDOM();
    if (this.doc.body) this.mount();
    if (this.doc.readyState !== 'loading') this.resultFilters.recordVisit();
    this.on(this.doc, 'DOMContentLoaded', () => {
      this.resultFilters.recordVisit(); this.mount(); this.schedule(this.doc.body);
    }, { once: true });
    this.on(this.win, 'pageshow', event => {
      if (event.persisted && this.doc.body) {
        this.resultFilters.recordVisit(); this.schedule(this.doc.body);
        const pinned = this.storage.get(CACHE_STATS_PIN_KEY, false) === true;
        if (pinned !== this.cacheStatsPinned) this.setCacheStatsPinned(pinned);
        else if (pinned) void this.refreshCacheUsage();
      }
    });
    return this;
  }
  observeDOM() {
    if (!this.disposed) this.observer?.observe(this.doc.documentElement || this.doc, { childList: true, subtree: true,
      attributes: true, attributeOldValue: true, attributeFilter: ['src', 'srcset', 'data-src', 'data-srcset', 'style', 'class', 'hidden', 'isnsehidden'] });
  }
  batchDOM(operation) {
    const outer = !this.domBatchDepth;
    this.domBatchDepth = (this.domBatchDepth || 0) + 1;
    if (outer) this.observer?.disconnect();
    try { return operation(); }
    finally { this.domBatchDepth--; if (outer) this.observeDOM(); }
  }
  mount() {
    if (this.mounted || !this.doc.body) return;
    this.mounted = true;
    this.buildUI();
    this.schedule(this.doc.body);
    this.win.setTimeout(() => {
      if (!this.disposed) this.options.startNSE?.(this);
    }, 0);
  }
  schedule(root, results = true) {
    if (this.disposed || !this.win.document || !this.doc.documentElement || !root || root.nodeType !== 1 || root.closest?.(OWN)) return;
    this.roots.add(root);
    if (results && !this.resultsDirty) this.media.invalidateLayout();
    this.resultsDirty ||= results;
    if (!this.filtersReady) return;
    if (this.scanPending) return;
    this.scanPending = true;
    const run = () => {
      this.scanPending = false;
      if (this.disposed || !this.win.document || !this.doc.documentElement) return;
      const roots = coalesceScanRoots(this.roots); this.roots.clear();
      const results = this.resultsDirty; this.resultsDirty = false;
      if (results) {
        this.attachWorkspace(); this.ensureSavedSearchUI();
        this.batchDOM(() => { for (const root of roots) this.options.newRows?.(root); });
        this.syncGridFilters(false);
      }
      this.detailLayout.sync();
      for (const root of roots) {
        this.tags.refresh(root);
        if (this.settings.enabled) {
          this.media.scan(root);
          this.preview.scan(root);
        }
      }
      if (results || roots.some(root => root.matches('body,#content,table,tbody,tr.torrent'))) this.versions.stabilizeLayouts();
      if (this.root && this.filtersReady && this.root.dataset.epReady !== 'true') this.root.dataset.epReady = 'true';
      this.onboarding.maybeOpen(); this.backfill.maybeAutomatic();
    };
    (this.win.requestAnimationFrame || (fn => this.win.setTimeout(fn, 16))).call(this.win, run);
  }
  buildUI() {
    const detailPage = !!this.detailLayout.torrentID;
    const chrome = createWorkspaceChrome(this.doc, toolbarPageName(this.win.location.href), () => this.closePane());
    const { main, brand, navigation } = chrome;
    this.root = chrome.root;
    this.toolbar = chrome.toolbar;
    this.launcher = chrome.launcher;
    this.panel = chrome.panel;
    this.paneHeading = chrome.paneHeading;
    this.buildLoadProgress(brand, main);
    main.append(brand);
    this.panes = {}; this.paneButtons = new Map();
    const resultActions = this.node('nav', null, 'epc-navigation epc-result-actions');
    resultActions.setAttribute('aria-label', 'Result controls');
    for (const [key, title] of [['filters', 'Filters'], ['searches', 'Searches'], ['images', 'Images'], ['settings', 'Settings']]) {
      const { pane, button } = createWorkspacePane(this.doc, key, title, () => this.openPane(key));
      this.paneButtons.set(key, button); this.panes[key] = pane;
      if (key !== 'images' && !(detailPage && key === 'filters')) {
        (key === 'filters' ? resultActions : navigation).append(button);
      }
      this.panel.append(pane);
    }
    main.append(navigation);
    this.toolbarContext = chrome.context;
    this.resultActions = resultActions;
    this.contextActions = chrome.contextActions;
    const footer = this.node('div', null, 'epc-toolbar-footer');
    this.toolbarUtilities = this.node('div', null, 'epc-toolbar-utilities');
    this.toolbarStatus = this.node('div', null, 'epc-toolbar-status');
    this.filterSummary = this.node('span', '', 'epc-result-summary');
    this.notice = this.node('p', '', 'epc-notice'); this.notice.setAttribute('role', 'status');
    this.health = this.node('span', '', 'epc-health'); this.health.hidden = true;
    if (!detailPage) this.toolbarStatus.append(this.filterSummary);
    this.toolbarStatus.append(this.health);
    footer.append(this.toolbarStatus, this.toolbarUtilities);
    this.toolbar.append(main, this.toolbarContext, footer);
    this.controls = new Map();
    this.grid.mount();
    this.resultFilters.mountFreeleech();
    this.tags.mountView();
    if (!detailPage) this.toolbarContext.append(resultActions);
    this.toolbarContext.append(this.contextActions);
    this.backfill.mount();
    this.panes.filters.append(this.node('p', 'Loading filter preferences…', 'epc-filter-placeholder'));
    this.panes.searches.append(this.node('p', 'Click a name to run its search. More lets you edit saved criteria here.', 'epc-caption'));
    const displaySection=this.node('section',null,'epc-settings-section');displaySection.dataset.settingsGroup='Appearance';
    displaySection.append(setSettingHelp(this.node('h3','Appearance'), 'Choose how results, detail pages, thumbnails, and previews look.'));
    const settings = this.node('div', null, 'epc-basic-settings');displaySection.append(settings);
    this.basicAppearance = this.node('div'); settings.append(this.basicAppearance);
    const browsingSection=this.node('section',null,'epc-settings-section');browsingSection.dataset.settingsGroup='Browsing';browsingSection.append(setSettingHelp(this.node('h3','Browsing'), 'Choose how Companion loads extra pages, groups alternate versions, and shows filtered results.'));
    const browsing=this.node('div',null,'epc-basic-settings');browsingSection.append(browsing);
    this.panes.settings.append(displaySection,browsingSection);
    this.cacheUsage=this.node('section',null,'epc-cache-usage');this.cacheUsage.setAttribute('aria-label','Image cache');
    this.cacheUsage.setAttribute('aria-live','polite');
    const cacheHeading=this.node('header',null,'epc-cache-heading');
    const resetUsage=this.button('Reset stats',async()=>{
      resetUsage.disabled=true;this.cancelCacheUsage();
      try{await this.imageCache.resetActivity();await this.refreshCacheUsage();}
      catch{this.cacheUsageFields.activity.textContent='Could not reset usage history. Please try again.';}
      finally{resetUsage.disabled=false;}
    },'Reset cache usage statistics');
    setSettingHelp(resetUsage, 'Reset activity and savings in every time window. Saved images stay in the cache.');
    this.cacheStatsPinned = false;
    this.cachePinButton = this.button('Pin statistics', () => this.toggleCacheStatsPin());
    setSettingHelp(this.cachePinButton, 'Show image cache statistics below the Companion toolbar on supported pages.');
    this.cachePinButton.dataset.optionItem = '';
    this.cachePinButton.setAttribute('aria-controls', 'epc-cache-statistics');
    cacheHeading.append(setSettingHelp(this.node('strong','Image cache'), 'See saved image usage and control how much space Companion uses in this browser.'), this.cachePinButton);this.cacheUsage.append(cacheHeading);
    this.cacheDetails=optionGroup(this,this.cacheUsage,'Statistics & storage',{key:'cache-details'});
    const cacheActions=this.node('div',null,'epc-actions');cacheActions.append(resetUsage);resetUsage.dataset.optionItem='';
    const usageList=this.node('dl');this.cacheUsageFields={};
    for(const[key,label]of[['thumbnails','Thumbnails'],['previews','Previews']]){
      const row=this.node('div'),value=this.node('dd','—');row.append(this.node('dt',label),value);usageList.append(row);this.cacheUsageFields[key]=value;
    }
    this.cacheUsageFields.total=this.node('p','Reading saved images…','epc-caption');
    this.cacheUsageFields.activity=this.node('p','','epc-caption');
    this.cacheActivityTable=this.node('table',null,'epc-cache-activity');this.cacheActivityTable.setAttribute('aria-label','Cache activity');
    const activityHead = this.node('thead'), headRow = this.node('tr');
    for (const [label, tooltip] of [
      ['Period', 'Rolling time window. All history starts when tracking began or when you last reset stats.'],
      ['Hits', 'Image loads served from Companion’s memory or saved files. Each reuse counts.'],
      ['Misses', 'Cache checks that found no usable image. The image can still load after a miss.'],
      ['Hit rate', 'Hits ÷ (hits + misses).'],
      ['Downloads', 'Images fetched by the userscript manager and decoded successfully. Direct browser loads are excluded.'],
      ['Saved', 'Estimated image data reused across hits. ≥ means some hits have unknown sizes. — means no hit sizes are known.']
    ]) {
      const cell = this.node('th', label);
      cell.scope = 'col'; cell.title = tooltip; headRow.append(cell);
    }
    activityHead.append(headRow);
    const activityBody=this.node('tbody');this.cacheActivityRows={};
    for(const[key,label]of[['five','5 min'],['fifteen','15 min'],['hour','1 hour'],['all','All history']]){
      const row=this.node('tr'),heading=this.node('th',label);heading.scope='row';row.append(heading);this.cacheActivityRows[key]={};
      for(const name of['hits','misses','hitRate','downloads','savedBytes']){const cell=this.node('td','—');this.cacheActivityRows[key][name]=cell;row.append(cell);}activityBody.append(row);
    }
    this.cacheActivityTable.append(activityHead,activityBody);
    this.cacheUsage.insertBefore(this.cacheUsageFields.total,this.cacheDetails);
    this.cacheStatistics = this.node('div');
    this.cacheStatistics.id = 'epc-cache-statistics'; this.cacheStatistics.dataset.optionItem = '';
    this.cacheStatistics.append(usageList, this.cacheActivityTable, this.cacheUsageFields.activity);
    this.cacheDetails.append(this.cacheStatistics, cacheActions);
    this.cacheDetails.addEventListener('toggle', () => {
      if (this.cacheStatsPinned) return;
      if (this.cacheDetails.open) void this.refreshCacheUsage();
      else { this.win.clearTimeout(this.cacheUsageClock); this.cacheUsageClock = null; }
    });
    this.cacheUsage.dataset.settingsGroup='Image cache';
    this.panes.settings.append(this.cacheUsage);
    this.cachePinned = this.node('section', null, 'epc-cache-pinned'); this.cachePinned.hidden = true;
    this.cachePinned.setAttribute('aria-label', 'Image cache statistics');
    const pinnedHeading = this.node('header', null, 'epc-cache-heading');
    pinnedHeading.append(this.node('strong', 'Image cache statistics'),
      this.button('Unpin statistics', () => this.toggleCacheStatsPin()));
    this.cachePinned.append(pinnedHeading);
    this.advancedSettings = optionGroup(this, this.panes.settings, 'Advanced settings', { key: 'advanced' });
    setupSettingsSearch(this);
    this.optionGroups = {};
    for (const [key, title] of [['images', 'Image behavior'], ['loading', 'Loading & recovery'],
      ['interaction', 'Keyboard & menus'], ['appearance', 'Appearance'], ['results', 'Results & backfill'],
      ['extras', 'Extra features'], ['diagnostics', 'Diagnostics']]) {
      this.optionGroups[key] = optionGroup(this, this.advancedSettings, title, { key, searchable: true });
    }
    const imageKeys = new Set(['enabled', 'previews', 'inlineThumbnails', 'compactBodyImages', 'thumbnailPlacement',
      'categoryDisplay', 'thumbnailMode', 'previewWidth', 'progressBar']);
    const schema = [
      ['enabled', 'Enable image improvements', 'checkbox'],
      ['previews', 'Enlarge images on hover', 'checkbox'],
      ['inlineThumbnails', 'Inline thumbnails', 'checkbox'],
      ['thumbnailPlacement', 'Place thumbnails', ['title', 'category']],
      ['categoryDisplay', 'Category icons', ['keep', 'overlay', 'hide']],
      ['thumbnailMode', 'Thumbnail source', ['auto', 'supplied', 'original']],
      ['thumbnailSize', 'Thumbnail width', 'number', 48, 300],
      ['reformatDetailPages', 'Reformat torrent detail pages', 'checkbox'],
      ['animatedCovers', 'Animated Covers', 'checkbox'],
      ['showFilteredResults', 'Show filtered', 'checkbox'],
      ['showFilteredMode', 'When Show filtered is on', ['inline', 'only']],
      ['resultsView', 'Results layout', ['list', 'grid']],
      ['gridCardWidth', 'Grid card size', [240, 320, 420, 540]],
      ['gridSpacing', 'Grid spacing', ['standard', 'compact']],
      ['gridTruncateTitles', 'Truncate titles in Grid', 'checkbox'],
      ['gridShowDetails', 'Show details in grid cards', 'checkbox'],
      ['gridShowTags', 'Show tags in grid cards', 'checkbox'],
      ['gridTagCues', 'Show highlight categories in Grid', 'checkbox'],
      ['adaptiveDetailTags', 'Use a responsive layout for detail tags', 'checkbox'],
      ['previewWidth', 'Preview width', 'number', 240, 800],
      ['hoverDelay', 'Title hover delay (ms)', 'number', 0, 1500],
      ['hideDelay', 'Popup grace period (ms)', 'number', 100, 1500],
      ['recoverImages', 'Recover failed page images', 'checkbox'],
      ['recoverBackgrounds', 'Track collage cover backgrounds', 'checkbox'],
      ['legacyFallback', 'Use originals when legacy resizes fail', 'checkbox'],
      ['prepareGalleries', 'Defer offscreen images in unopened galleries', 'checkbox'],
      ['reserveImageSpace', 'Reserve space while images load', 'checkbox'],
      ['compactBodyImages', 'Compact very tall page images', 'checkbox'],
      ['concurrency', 'Maximum concurrent thumbnails (automatic per host)', 'number', 1, 8],
      ['thumbnailTimeoutMs', 'Small-image fallback after (ms)', 'number', 1500, 12000],
      ['maxRetries', 'Automatic retries per image', 'number', 0, 3],
      ['stallMs', 'Show slow-load status after (ms)', 'number', 1000, 30000],
      ['timeoutMs', 'Retry unanswered requests after (ms)', 'number', 3000, 90000],
      ['cacheEntries', 'Images retained in preview cache', 'number', 4, 64],
      ['cacheMegapixels', 'Image cache budget (megapixels)', 'number', 8, 160],
      ['persistentImages', 'Remember images between page loads', 'checkbox'],
      ['persistentCacheMB', 'Saved image cache limit (MB)', 'number', 32, 2048],
      ['preloadScreens', 'Prioritize nearby images (screens)', 'number', 0, 2],
      ['progressBar', 'Header load progress', 'checkbox'],
      ['keyboardShortcuts', 'Use keyboard shortcuts', 'checkbox'],
      ['navigationScope', 'Arrow key pagination', ['off', 'results', 'site']],
      ['diagnostics', 'Keep a local diagnostic history', 'checkbox'],
      ['backfillEnabled', 'Show Load more action', 'checkbox'],
      ['backfillMode', 'Load more pages', ['off', 'pages', 'all']],
      ['backfillPages', 'Additional pages per batch', 'number', 1, 15],
      ['groupVersions', 'Group alternate video versions', 'checkbox'],
      ['showResultHideButton', 'Show “Hide this result” buttons', 'checkbox']
    ];
    for (const [key, label, type, min, max] of schema) {
      const resultsSwitch = key === 'showFilteredResults' || key === 'animatedCovers';
      if (detailPage && resultsSwitch) continue;
      const row = this.node('label', null, 'epc-setting');
      const caption = this.node('span', label);
      row.dataset.optionItem = ''; row.append(caption);
      const control = this.node(Array.isArray(type) ? 'select' : 'input');
      if (Array.isArray(type)) {
        for (const value of type) {
          const label = key === 'thumbnailMode' ? ({ auto: 'Small first', supplied: 'Page preview', original: 'Full original' })[value] :
            key === 'navigationScope' ? ({ off: 'Off', results: 'Results only', site: 'All supported pages' })[value] :
            key === 'backfillMode' ? ({ off: 'When I click Backfill', pages: 'Automatically load a few pages', all: 'Automatically load all pages' })[value] :
            key === 'showFilteredMode' ? ({ inline: 'Reveal in place', only: 'Show filtered only' })[value] :
            key === 'resultsView' ? ({ list: 'List', grid: 'Grid' })[value] :
            key === 'gridSpacing' ? ({ standard: 'Standard', compact: 'Compact' })[value] : value;
          const option = this.node('option', label); option.value = value; control.append(option);
        }
        control.value = this.settings[key];
      } else {
        control.type = type;
        if (type === 'checkbox') control.checked = this.settings[key];
        else {
          control.value = this.settings[key]; control.min = min; control.max = max;
          control.step = key === 'preloadScreens' ? '0.1' : '1'; control.required = true;
        }
      }
      if (key === 'gridCardWidth') { gridCardSizeChoices(control, this.settings.gridCardWidth); control.dataset.numeric = ''; }
      control.dataset.setting = key; this.controls.set(key, control); row.append(control);
      setSettingHelp(caption, settingHelp[key], control);
      if(type==='checkbox')row.classList.add('epc-setting-toggle');
      if (resultsSwitch || detailPage && key === 'reformatDetailPages') {
        if (detailPage) {
          caption.textContent = 'Reformat details';
          this.detailLayout.toggleRow = row;
        } else if (key === 'showFilteredResults') {
          control.dataset.epReveal = '';
          this.toggleFiltered = control;
          this.filteredCaption = caption;
          this.filteredCount = this.node('span', '', 'epc-filtered-count');
          this.filteredCount.setAttribute('aria-hidden', 'true');
          this.filteredCount.hidden = true;
          row.append(this.filteredCount);
        } else {
          this.coverMotionNote = this.node('p', 'Animated covers are unavailable while reduced motion is on in your system settings.',
            'epc-caption epc-cover-motion-note');
          this.coverMotionNote.id = 'epc-cover-motion-toolbar';
          this.coverMotionNote.hidden = true;
          this.coverMotionNote.setAttribute('role', 'status');
          main.after(this.coverMotionNote);
        }
        styleWorkspaceSwitch(row, control);
        row.hidden = true;
        this.paneButtons.get('settings').before(row);
        if (detailPage) {
          const review = this.button('Review original', () => this.detailLayout.toggleReview());
          review.title = 'Switch the layout for this page only';
          review.hidden = true;
          row.after(review);
          this.detailLayout.reviewButton = review;
        }
        continue;
      }
      const parent = ['thumbnailSize','previews','reformatDetailPages','resultsView','gridCardWidth','gridSpacing','gridShowDetails','gridShowTags'].includes(key) ? settings : ['backfillMode','backfillPages','groupVersions','showResultHideButton','showFilteredMode'].includes(key)?browsing :
        ['persistentImages','persistentCacheMB'].includes(key)?this.cacheDetails:key.startsWith('backfill') ? this.optionGroups.results :
        ['gridTruncateTitles', 'gridTagCues', 'adaptiveDetailTags'].includes(key) ? this.optionGroups.appearance :
        key === 'diagnostics' ? this.optionGroups.diagnostics : ['keyboardShortcuts', 'navigationScope'].includes(key) ? this.optionGroups.interaction :
        imageKeys.has(key) ? this.optionGroups.images : this.optionGroups.loading;
      parent.append(row);
      if(type==='checkbox'&&(parent===settings||parent===browsing))row.prepend(control);
    }
    this.grid.mountViewOptions();
    settings.append(this.controls.get('previews').closest('label'));
    settings.append(this.grid.settingsHelp());
    const shortcuts = keyboardShortcutList(this);
    shortcuts.dataset.optionItem = '';
    this.optionGroups.interaction.append(shortcuts);
    this.syncSettingsUI();
    const retry = setSettingHelp(this.button('Retry visible images', () => this.media.retryVisible()),
      'Try loading visible images that failed again. Useful after reconnecting or when an image host is back online.');
    retry.dataset.optionItem = '';
    this.optionGroups.loading.append(retry);
    const cacheStatus=this.node('p','Saved thumbnails and previews stay until you clear them or storage needs space.','epc-caption');
    const clearSaved=this.button('Clear saved images',async()=>{
      try{this.cancelCacheUsage();await this.imageCache.clear();cacheStatus.textContent='Saved image cache cleared. Images already on this page stay visible.';void this.refreshCacheUsage();}
      catch{cacheStatus.textContent='Browser image storage is unavailable.';}
    });
    setSettingHelp(clearSaved, 'Delete saved image files from this browser. Images already displayed on the page stay visible.');
    clearSaved.dataset.optionItem='';this.cacheDetails.append(cacheStatus,clearSaved);
    const backup = optionGroup(this, this.panes.settings, 'Backup & restore', { key: 'backup',searchable:true });
    const picker = this.node('input'); picker.type = 'file'; picker.accept = '.json,application/json';
    picker.setAttribute('aria-label', 'Import companion or legacy settings JSON');
    setSettingHelp(picker, 'Choose a Companion, legacy filter, or saved-search backup. Companion keeps a copy of your previous settings before applying it.');
    picker.addEventListener('change', async () => {
      const file = picker.files?.[0]; if (!file) return;
      try {
        if (file.size > 8 * 1024 * 1024) throw new Error('The backup is too large (maximum 8 MiB).');
        const text = await this.readFile(file);
        this.importData(text); this.toast('Backup restored. Your preferences are active.');
      } catch (e) { this.toast('Nothing imported: ' + e.message); }
      picker.value = '';
    });
    backup.append(
      this.node('p', 'Import a Companion backup, a legacy filter export, or an older saved-search backup.'),
      setSettingHelp(this.button('Export everything', () => {
        this.download('companion-backup.json', JSON.stringify(this.exportData(), null, 2));
      }), 'Download your preferences, filters, and saved searches as JSON. Saved image files are separate.'), picker,
      setSettingHelp(this.button('Restore previous import', () => {
        const previous = this.storage.get('ep.previousImport', null);
        if (!previous) { this.toast('No previous import is available.'); return; }
        try { this.importData(JSON.stringify(previous), false); this.toast('Previous data restored. Your preferences are active.'); }
        catch (e) { this.toast(e.message); }
      }), 'Restore the settings and saved searches from just before your most recent full import.')
    );
    for(const item of backup.querySelectorAll('button,input'))item.dataset.optionItem='';
    mountLuminanceImport(this, backup);
    if (this.options.empTemplate) mountTemplateSync(this);
    const setupHelp=setSettingHelp(this.button('Getting started',()=>this.onboarding.show()),
      'Reopen the setup guide to review common browsing and image choices.');
    setupHelp.classList.add('epc-settings-help');this.panes.settings.append(setupHelp);
    const diagnostics = this.optionGroups.diagnostics;
    this.diagnosticList = this.node('pre', '', 'epc-log');
    diagnostics.append(setSettingHelp(this.button('Show recent events', () => {
      this.diagnosticList.textContent = this.log.length ? JSON.stringify(this.log.slice(-30), null, 2) : 'No events recorded. Enable local diagnostic history in settings.';
    }), 'Show up to 30 recent loading events in this section.'),
    setSettingHelp(this.button('Export diagnostic history', () => this.download('empornium-image-diagnostics.json', JSON.stringify(this.log, null, 2))),
      'Download the locally recorded loading events as a JSON file for troubleshooting.'),
    setSettingHelp(this.button('Clear history', () => { this.log = []; this.diagnosticList.textContent = ''; }),
      'Clear the recorded diagnostic events. Saved images and cache statistics stay available.'), this.diagnosticList);
    for (const button of diagnostics.querySelectorAll('button')) button.dataset.optionItem = '';
    this.saveBar = this.node('footer', null, 'epc-savebar');
    this.saveStatus = this.node('span', 'Changes save automatically', 'epc-caption');
    this.saveStatus.setAttribute('role', 'status');
    this.undoPreferences = setSettingHelp(this.button('Undo changes', () => this.preferences.undo()),
      'Restore the most recent preference checkpoint. Your current saved searches stay available.');
    this.undoPreferences.hidden = !this.preferences.checkpoint;
    this.saveBar.append(this.saveStatus, this.undoPreferences); this.panel.append(this.saveBar);
    this.hideSettingHelp = mountSettingTooltips(this);
    this.savedShortcuts = this.node('nav', null, 'epc-saved-shortcuts');
    this.savedShortcuts.setAttribute('aria-label', 'Saved searches'); this.savedShortcuts.hidden = true;
    this.toolbarUtilities.append(this.savedShortcuts);
    this.root.append(this.toolbar, this.notice, this.cachePinned, this.panel); this.doc.body.append(this.root);
    this.root.addEventListener('input', event => this.markDirty(event.target, event));
    this.root.addEventListener('change', event => {
      if (event.target === this.controls.get('backfillMode')) {
        const enabled = this.controls.get('backfillEnabled');
        enabled.checked = true;
        this.preferences.changed(enabled, event);
      }
      this.syncSettingsUI();this.markDirty(event.target,event);
      if (event.target.matches('.epc-toolbar-switch input') && !this.preferences.flush()) {
        const key = event.target.dataset.setting;
        event.target.checked = this.settings[key];
        this.preferences.settingsEdits.delete(key);
      }
    });
    this.root.addEventListener('focusout', event => {
      const input = event.target;
      if (input.matches?.('input[type=number][data-setting]') && !input.checkValidity()) {
        const value = input.value.trim() ? Number(input.value) : NaN;
        const step = Number(input.step) || 1;
        input.value = Number.isFinite(value) ? Number((Math.min(Number(input.max),
          Math.max(Number(input.min), Math.round(value / step) * step))).toFixed(3)) : this.settings[input.dataset.setting];
        input.removeAttribute('aria-invalid');
      }
      if (event.target.matches?.('[data-setting],[data-ep-filter-control]')) this.preferences.flush();
    });
    this.root.addEventListener('compositionstart', () => { this.composing = true; });
    this.root.addEventListener('compositionend', event => { this.composing = false; this.markDirty(event.target, event); });
    this.attachWorkspace();
    this.setCacheStatsPinned(this.storage.get(CACHE_STATS_PIN_KEY, false) === true);
    this.preview.build();
  }
  attachWorkspace() {
    if (!this.root) return;
    const anchor = this.doc.querySelector('#search_box') || this.doc.querySelector('#content h2');
    const table = this.doc.querySelector('#content .torrent_table,#content .torrent_grid');
    if (anchor && this.workspaceAnchor !== anchor) { anchor.after(this.root); this.workspaceAnchor = anchor; }
    else if (!anchor && table && this.workspaceAnchor !== table) { table.before(this.root); this.workspaceAnchor = table; }
    this.collageQuickAdd.mount();
  }
  openPane(key) {
    if (key === 'images') key = 'settings';
    if (this.preferences.flush()) this.preferences.refresh();
    if (!this.panes?.[key]) return;
    this.hideSettingHelp?.();
    this.grid.closeViewOptions();
    if (key === 'filters' || key === 'settings') {
      mountFilterControls(this);
      if (!this.preferences.dirty) { this.options.syncFilterInputs?.(); this.refreshOptionSummaries?.(); }
    }
    if (key === 'searches') this.ensureSavedSearchUI();
    if (key === 'searches' && !this.savedDrawer) {
      this.panes.searches.replaceChildren(this.node('p', 'Saved searches are available on torrent search pages.', 'epc-caption'));
    }
    const close = this.activePane === key && !this.panel.hidden;
    if (close) { this.closePane(); return; }
    this.activePane = key;
    updateWorkspacePane(this, key);
    this.saveBar.hidden = key === 'searches';
    if (key === 'filters' && this.resultFilters.history?.open) this.resultFilters.refreshSeen();
    this.storage.set('ep.searchDrawerOpen', key === 'searches');
    if(key==='settings')void this.refreshCacheUsage();
    else if (!this.cacheStatsPinned) this.cancelCacheUsage();
    this.media.demandListener?.();
  }
  toggleCacheStatsPin() {
    const pinned = !this.cacheStatsPinned;
    try { this.storage.set(CACHE_STATS_PIN_KEY, pinned); }
    catch { this.toast('Could not save the statistics pin.'); return; }
    this.setCacheStatsPinned(pinned);
  }
  setCacheStatsPinned(pinned) {
    if (pinned === this.cacheStatsPinned) return;
    const returnFocus = this.cachePinned.contains(this.doc.activeElement);
    this.cacheStatsPinned = pinned;
    this.cachePinned.hidden = !pinned;
    this.cachePinButton.textContent = pinned ? 'Unpin statistics' : 'Pin statistics';
    setSettingHelp(this.cachePinButton, pinned ? 'Return the statistics to Settings.' : 'Show image cache statistics below the Companion toolbar on supported pages.');
    if (pinned) {
      this.cacheStatistics.hidden = false;
      this.cachePinned.append(this.cacheStatistics);
    } else {
      this.cacheDetails.firstElementChild.after(this.cacheStatistics);
      if (this.settingsSearch.value.trim()) this.settingsSearch.dispatchEvent(new this.win.Event('input'));
      if (this.cacheUsageVisible() && !this.cacheUsage.hidden) this.cacheDetails.open = true;
      if (returnFocus) {
        const button = this.cachePinButton.closest('[hidden]') ? this.paneButtons.get('settings') : this.cachePinButton;
        button.focus();
      }
    }
    if (this.cacheUsageVisible()) void this.refreshCacheUsage();
    else this.cancelCacheUsage();
  }
  cacheUsageVisible() {
    return !this.disposed && !this.doc.hidden && !!this.cacheUsage &&
      (this.cacheStatsPinned || this.activePane === 'settings' && !this.panel.hidden);
  }
  cancelCacheUsage(){this.win.clearTimeout(this.cacheUsageTimer);this.win.clearTimeout(this.cacheUsageClock);this.cacheUsageTimer=this.cacheUsageClock=null;this.cacheUsageSnapshot=null;this.cacheUsageVersion=(this.cacheUsageVersion||0)+1;}
  syncSettingsUI(){
    const mode=this.controls?.get('backfillMode')?.value,pages=this.controls?.get('backfillPages');if(!pages)return;
    const row=pages.closest('[data-option-item]');row.querySelector('span').textContent=mode==='off'?'Pages per click':'Additional pages';
    const searching=!!this.settingsSearch?.value.trim();if(!searching)row.hidden=mode==='all';
    if(mode==='all'&&!pages.checkValidity())pages.value=this.settings.backfillPages;
    if (this.filteredCaption) {
      const caption = this.settings.showFilteredMode === 'only' ? 'Filtered only' : 'Show filtered';
      if (this.filteredCaption.textContent !== caption) this.filteredCaption.textContent = caption;
    }
    const list = this.controls.get('resultsView').value === 'list';
    if (!searching) for (const key of ['gridCardWidth', 'gridSpacing', 'gridTruncateTitles', 'gridShowDetails', 'gridShowTags', 'gridTagCues']) {
      this.controls.get(key).closest('label').hidden = list;
    }
    this.doc.documentElement.toggleAttribute('data-ep-hide-result-buttons', !this.settings.showResultHideButton);
    this.controls.get('navigationScope').disabled = !this.controls.get('keyboardShortcuts').checked;
    this.syncCoverMotionControls();
    if(!this.cacheStatsPinned&&this.cacheUsage?.hidden){this.win.clearTimeout(this.cacheUsageClock);this.cacheUsageClock=null;}
  }
  syncCoverMotionControls() {
    const control = this.controls?.get('animatedCovers');
    if (!control) return;
    const reduced = !!this.media.reducedMotion?.matches;
    const note = this.coverMotionNote;
    note.hidden = !reduced || control.closest('label').hidden;
    control.disabled = reduced;
    if (reduced) control.setAttribute('aria-describedby', note.id);
    else control.removeAttribute('aria-describedby');
  }
  scheduleCacheUsage(){
    if(!this.cacheUsageVisible()||this.cacheUsageTimer)return;
    this.cacheUsageTimer=this.win.setTimeout(()=>{this.cacheUsageTimer=null;void this.refreshCacheUsage();},250);
  }
  async refreshCacheUsage(){
    if(!this.cacheUsageVisible())return;
    this.win.clearTimeout(this.cacheUsageTimer);this.cacheUsageTimer=null;
    const version=this.cacheUsageVersion=(this.cacheUsageVersion||0)+1;this.cacheUsage.setAttribute('aria-busy','true');
    let s;try{s=await this.imageCache.summary?.();}catch{}
    if(version!==this.cacheUsageVersion||!this.cacheUsageVisible())return;
    const fields=this.cacheUsageFields;
    this.cacheUsage.setAttribute('aria-busy','false');
    if(!s?.available){fields.thumbnails.textContent=fields.previews.textContent='—';fields.total.textContent='Saved image storage unavailable.';fields.activity.textContent=this.cacheStatsPinned?fields.total.textContent:'';this.cacheActivityTable.hidden=true;this.win.clearTimeout(this.cacheUsageClock);this.cacheUsageClock=null;this.cacheUsageSnapshot=null;return;}
    fields.thumbnails.textContent=s.thumbnailCount.toLocaleString()+' · '+cacheBytes(s.thumbnailFileBytes);
    fields.previews.textContent=s.previewCount.toLocaleString()+' · '+cacheBytes(s.previewBytes);
    fields.total.textContent=cacheBytes(s.bytes)+' of '+cacheBytes(s.limitBytes)+' used'+(s.saving?'':' · Saving off');
    this.cacheUsageSnapshot=s;this.renderCacheActivity();
  }
  renderCacheActivity(){
    this.win.clearTimeout(this.cacheUsageClock);this.cacheUsageClock=null;
    const s=this.cacheUsageSnapshot;if(!s||!this.cacheUsageVisible()||!this.cacheStatsPinned&&this.cacheUsage.hidden)return;
    this.cacheActivityTable.hidden=s.activityAvailable===false;
    this.cacheUsageFields.activity.textContent=s.activityAvailable===false?'Usage history unavailable.':(s.historyPartial?'Older totals predate miss tracking; all-history rate unavailable. ':'')+'Saved estimates image data reused.';
    if(s.activityAvailable===false)return;
    const now=Date.now(),windows=cacheActivityWindows(s,now);
    for(const[key,values]of Object.entries(windows)){
      for(const name of['hits','misses','downloads']){const value=values[name];
        const cell=this.cacheActivityRows[key][name],text=value.toLocaleString();if(cell.textContent!==text)cell.textContent=text;
      }
      const lookups=values.hits+values.misses,incomplete=key==='all'&&s.historyPartial;
      const rate=this.cacheActivityRows[key].hitRate,text=lookups&&!incomplete?(values.hits/lookups).toLocaleString(undefined,{style:'percent',maximumFractionDigits:1}):'—';
      if(rate.textContent!==text)rate.textContent=text;
      rate.title=incomplete?'All-history hit rate is unavailable because older hits predate miss tracking.':lookups?'Hits ÷ (hits + misses). Downloads are excluded.':'No cache lookups in this window.';
      const saved=this.cacheActivityRows[key].savedBytes,unknown=values.hits>values.sizedHits;
      const savedText=unknown?(values.savedBytes?'≥'+cacheBytes(values.savedBytes):'—'):cacheBytes(values.savedBytes);
      if(saved.textContent!==savedText)saved.textContent=savedText;
      saved.title=unknown?'Only hits with known file sizes are included; older or unmeasured savings cannot be reconstructed.':'Estimated image payload reused, including memory hits. Browser HTTP caching and transfer overhead are not measurable.';
    }
    // Age the in-memory snapshot only; no database polling or hidden-panel timer.
    if((this.cacheStatsPinned||this.cacheDetails.open)&&s.recent?.some(row=>row[0]+5000>now-3600000))this.cacheUsageClock=this.win.setTimeout(()=>this.renderCacheActivity(),5000);
  }
  closePane() {
    this.hideSettingHelp?.();
    this.preferences.flush();
    const trigger = this.paneButtons.get(this.activePane);
    this.activePane = null;
    updateWorkspacePane(this, null);
    if (!this.cacheStatsPinned) this.cancelCacheUsage();
    this.storage.set('ep.searchDrawerOpen', false); trigger?.focus();
    this.media.demandListener?.();
  }
  markDirty(target, event) { this.preferences.changed(target, event); this.refreshOptionSummaries?.(); }
  setResultPreference(key, value) {
    if (!this.preferences.flush()) return false;
    const control = this.controls.get(key);
    const numeric = control.type === 'number' || control.hasAttribute('data-numeric');
    return this.preferences.flush({ [key]: numeric ? Number(value) : value });
  }
  captureFilterBaseline(rows) { this.versions?.captureOrder(rows); captureFilterBaseline(this, rows); }
  restoreFilterBaseline() { restoreFilterBaseline(this); }
  detachFilteredRow(row) {
    if (!row.isConnected) return;
    if (!this.detachedFilterRows.has(row)) {
      const marker = this.doc.createComment('Companion filtered result');
      row.before(marker); this.detachedFilterRows.set(row, marker);
    }
    this.rememberRemovedFilters(row);
    // Retain the original position even while explicitly inspecting removed results.
    if (this.revealingFiltered) return;
    row.classList.remove('epc-revealed'); row.classList.add('hidden');
    row.remove(); this.preview?.forget(row); this.media?.noteRemoved(row); this.tags?.forget(row);
  }
  scheduleFilterRefresh() {
    this.win.clearTimeout(this.filterRefreshTimer);
    this.filterRefreshTimer = this.win.setTimeout(() => {
      this.refreshFilters(); this.applyAppearance(); this.saveStatus.textContent = 'Saved automatically';
    }, 0);
  }
  refreshFilters(syncInputs = false) {
    try { this.batchDOM(() => this.options.refreshFilters?.(syncInputs)); }
    catch { this.report('Filters could not update on this page. Your preferences have been saved.'); }
    this.syncFilterActions();
    if (this.preview.open && !this.preview.pinned &&
        (!this.preview.anchor?.isConnected || this.preview.anchor.closest('.hidden:not(.epc-revealed),[hidden],.epc-version-hidden'))) this.preview.hide(true);
    this.versions.refresh(); this.tags.refresh();
    if (this.resultFilters.historyVisible()) this.resultFilters.renderHistory();
  }
  syncFilterActions() {
    const available = !this.showingFilteredOnly && this.options.resultActionsAvailable?.() !== false;
    if (this.openVisibleAction) this.openVisibleAction.hidden = !available || !this.storage.get('nseOpenAllButtonEnabled', true);
    if (this.hideVisibleAction) this.hideVisibleAction.hidden = !available || !this.storage.get('nseFilterAllButtonEnabled', true) ||
      !this.storage.get('nseIndividualUploadHidingEnabled', true);
  }
  applyAppearance() {
    this.refreshOptionSummaries?.();
    applyWorkspaceTheme(this);
    const enabled = this.doc.getElementById('nseCheckCustomCSS')?.checked;
    const css = enabled ? this.doc.getElementById('nseCustomCSSArea')?.value || '' : '';
    if (css || this.customStyle) {
      if (!this.customStyle) {
        this.customStyle = this.options.addStyle?.('') || this.doc.createElement('style');
        if (!this.customStyle.isConnected) this.doc.head.append(this.customStyle);
      }
      this.customStyle.textContent = css;
    }
    const content = this.doc.getElementById('content');
    for (const [key, name, fallback] of [['nseBlacklistColor','--epc-blocked','#f00'],
      ['nseHardPassColor','--epc-hard-pass','#a00'],['nseWhitelistColor','--epc-allowed','#0f0']]) {
      content?.style.setProperty(name, this.storage.get(key, fallback));
    }
  }
  storedSettings() {
    return validateSettings({ ...this.settings, ...readPreferenceValues(this.storage) });
  }
  applySavedSettings(settings, filtersChanged = false, resetControls = false) {
    const previous = this.settings;
    const changed = !samePreference(previous, settings);
    const rulesChanged = previous.conditionalRules !== settings.conditionalRules;
    if (changed) this.settings = settings;
    if (changed || resetControls) {
      for (const [key, control] of this.controls || []) {
        if (control.type === 'checkbox') control.checked = settings[key]; else control.value = settings[key];
      }
    }
    if (this.mounted) {
      if (changed) this.updateMediaPreferences(previous);
      else if (resetControls) this.syncSettingsUI();
      if (rulesChanged) this.resultFilters.refreshRulesEditor();
      if (filtersChanged || rulesChanged) this.refreshFilters(filtersChanged);
      if (changed || filtersChanged) this.applyAppearance();
    }
    return changed;
  }
  updateMediaPreferences(previous) {
    this.syncSettingsUI();
    if (previous.reformatDetailPages !== this.settings.reformatDetailPages) this.detailLayout.sync();
    const revealChanged = previous.showFilteredResults !== this.settings.showFilteredResults ||
      this.revealingFiltered && previous.showFilteredMode !== this.settings.showFilteredMode;
    const highlightsChanged = previous.favoriteTags !== this.settings.favoriteTags || previous.cautionTags !== this.settings.cautionTags ||
      JSON.stringify(previous.tagCategories) !== JSON.stringify(this.settings.tagCategories);
    gridCardSizeChoices(this.controls.get('gridCardWidth'), this.settings.gridCardWidth);
    if (!revealChanged && previous.resultsView === this.settings.resultsView) this.grid?.refresh();
    this.backfill?.sync();
    this.backfill?.maybeAutomatic();
    if(previous.persistentCacheMB!==this.settings.persistentCacheMB)void this.imageCache.prune(this.imageCache.limit());
    if (previous.seenMode !== this.settings.seenMode) this.resultFilters.seen = null;
    if (revealChanged) {
      this.syncGridFilters();
      this.syncFilterActions();
      this.media.demandListener?.();
    } else if (highlightsChanged && this.tags.activeCategory || previous.resultsView !== this.settings.resultsView ||
        previous.groupVersions !== this.settings.groupVersions || previous.seenMode !== this.settings.seenMode ||
        previous[this.resultFilters.freeleechKey] !== this.settings[this.resultFilters.freeleechKey]) {
      this.resultFilters.refreshView();
    }
    if (highlightsChanged || ['collapsedDetailTags', 'adaptiveDetailTags', 'resultsView', 'gridShowTags', 'gridTagCues']
      .some(key => previous[key] !== this.settings[key])) this.tags.refresh();
    if (highlightsChanged) this.tags.manager?.refresh();
    if (previous.keyboardShortcuts !== this.settings.keyboardShortcuts) this.preview.syncShortcutLabels();
    const other = new Set(['groupVersions', 'favoriteTags', 'cautionTags', 'tagCategories', 'backfillEnabled', 'backfillPages', 'backfillMode',
      'keyboardShortcuts', 'navigationScope', 'globalArrowNavigation', 'diagnostics', 'persistentImages', 'persistentCacheMB',
      'conditionalRules', 'seenMode', 'freeleechView', 'bookmarkFreeleechView', 'collapsedDetailTags',
      'adaptiveDetailTags', 'gridTagCues', 'listHiddenColumns', 'showResultHideButton', 'reformatDetailPages', 'showFilteredResults', 'showFilteredMode']);
    if (!Object.keys(this.settings).some(key => !other.has(key) && previous[key] !== this.settings[key])) return;
    if (previous.enabled !== this.settings.enabled) {
      this.restartMedia(); return;
    }
    if (previous.previews !== this.settings.previews) {
      this.preview.dispose(); this.preview = new PreviewController(this); this.preview.build();
      this.preview.scan(this.doc.getElementById('content') || this.doc.body);
    }
    this.media.updateSettings(previous);
    this.preview.position();
  }
  adoptEngine() {
    if (!this.doc.getElementById('nseOuter')) {
      if (this.resultFilters.bookmarks) {
        this.panes.filters.replaceChildren(this.resultFilters.freeleechControl);
        this.resultFilters.mountHistory(this.panes.filters);
        this.mountTagHighlightManager();
        this.mountBookmarkTagMenu();
      } else this.panes.filters.replaceChildren(this.resultFilters.freeleechControl,
        this.node('p', 'Filtering is available on torrent lists and detail pages.'));
      return;
    }
    this.engineReady = true;
    adoptNotificationControls(this);
    if (this.doc.getElementById('nseUpdateToast')) {
      this.toast('Filtering engine updated. Your preferences have been kept.');
      this.doc.getElementById('nseUpdateToast').remove();
    }
    const menu = this.doc.getElementById('nseRCMBox');
    if (menu) { menu.classList.add('epc-root'); this.doc.body.append(menu); }
    if (this.activePane === 'filters' || this.activePane === 'settings') mountFilterControls(this);
    this.applyAppearance();
    // Saved names stay visible; management opens only when requested.
  }
  adoptRuleMenu(event, kind, value) { adoptRuleMenu(this, event, kind, value); }
  mountTagHighlightManager() {
    const section = optionGroup(this, this.panes.filters, 'Tag highlights', { key: 'tag-highlights' });
    this.tags.manager = new TagHighlightManager(this, section);
    this.tags.manager.syncAvailability(this.resultViewAvailable);
  }
  mountBookmarkTagMenu() {
    this.on(this.doc, 'contextmenu', event => {
      if (event.defaultPrevented || event.shiftKey || !this.storage.get('nseRightClickManagementEnabled', true) ||
          !this.storage.get('nseRCMTagsEnabled', true)) return;
      if (!this.settings.keyboardShortcuts && event.isTrusted && !event.pointerType &&
          (event.pointerId === -1 || event.button !== 2 && !event.ctrlKey)) return;
      const tag = event.target.closest?.('#content div.tags > a');
      if (!tag || !tag.textContent.trim()) return;
      event.preventDefault();
      this.ruleMenuOrigin = tag;
      let menu = this.doc.getElementById('nseRCMBox');
      if (!menu) {
        menu = this.node('section', null, 'epc-root'); menu.id = 'nseRCMBox';
        menu.setAttribute('role', 'dialog'); menu.setAttribute('aria-label', 'Tag highlight');
        const close = this.button('Close', () => {
          menu.classList.add('hidden'); this.ruleMenuOrigin?.focus({ preventScroll: true });
        });
        close.id = 'nseRCMClose';
        menu.append(close); this.doc.body.append(menu); applyWorkspaceTheme(this);
      }
      this.tags.menu(menu, 'tag', tag.textContent.trim());
      menu.classList.remove('hidden');
      positionTagMenu(this.win, menu, event);
    });
  }
  readFile(file) {
    if (file.text) return file.text();
    return new Promise((resolve, reject) => {
      const reader = new this.win.FileReader(); reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('The file could not be read.')); reader.readAsText(file);
    });
  }
  exportData() {
    const settings = this.storedSettings();
    const nse = {};
    for (const key of this.storage.list()) if (/^nse/.test(key)) nse[key] = this.storage.get(key);
    nse.nseBackfillButtonEnabled = settings.backfillEnabled;
    nse.nseBackfillPageLimit = settings.backfillPages;
    return { format: 'empornium-companion', version: 1, createdAt: new Date().toISOString(),
      settings, searches: validateSearches(this.storage.get(SEARCH_KEY, this.searches)), searchDrawerOpen: this.activePane === 'searches', nse };
  }
  importData(text, keepUndo = true, { completeOnboarding = false, mergePreferences = false, replaceNSEKeys = null } = {}) {
    let parsed;
    try { parsed = JSON.parse(text); }
    catch { throw new SyntaxError('The backup file is not valid JSON.'); }
    let searches, incomingSettings = {}, nse, drawer;
    if (Array.isArray(parsed)) searches = validateSearches(parsed);
    else if (!parsed || typeof parsed !== 'object') throw new Error('Expected a JSON object or saved-search array.');
    else if (parsed.format === 'empornium-companion') {
      if (parsed.version !== 1) throw new Error('Unsupported backup version.');
      if (Object.hasOwn(parsed, 'settings')) {
        if (!parsed.settings || typeof parsed.settings !== 'object' || Array.isArray(parsed.settings)) throw new Error('Invalid Companion settings.');
        incomingSettings = { ...parsed.settings };
      }
      if (!mergePreferences && Object.hasOwn(parsed, 'searches')) searches = validateSearches(parsed.searches);
      if (Object.hasOwn(parsed, 'nse')) nse = this.options.validateNSE?.(parsed.nse) || parsed.nse;
      if (!mergePreferences && !replaceNSEKeys && Object.hasOwn(parsed, 'searchDrawerOpen')) drawer = !!parsed.searchDrawerOpen;
    } else if ('empSavedSearches' in parsed) {
      let legacy = parsed.empSavedSearches;
      if (typeof legacy === 'string') {
        try { legacy = JSON.parse(legacy); }
        catch { throw new SyntaxError('The saved-search backup is not valid JSON.'); }
      }
      searches = validateSearches(legacy);
      drawer = !!parsed.empSavedSearchesKeepOpen;
    } else {
      if (!this.options.validateNSE) throw new Error('Filter import is unavailable.');
      nse = this.options.validateNSE(parsed);
    }
    if (!Object.hasOwn(incomingSettings, 'navigationScope') &&
        (Object.hasOwn(incomingSettings, 'globalArrowNavigation') || Object.hasOwn(nse ?? {}, 'nseArrowNavigationEnabled'))) {
      incomingSettings.navigationScope = incomingSettings.globalArrowNavigation ? 'site' : nse?.nseArrowNavigationEnabled ? 'results' : 'off';
    }
    if (!Object.hasOwn(incomingSettings, 'animatedCovers') &&
        (Object.hasOwn(incomingSettings, 'gridAutoplayGifs') || Object.hasOwn(incomingSettings, 'listAutoplayGifs'))) {
      incomingSettings.animatedCovers = incomingSettings.gridAutoplayGifs === true || incomingSettings.listAutoplayGifs === true;
    }
    if (nse) {
      if (Object.hasOwn(nse, 'nseBackfillButtonEnabled') && !Object.hasOwn(incomingSettings, 'backfillEnabled')) incomingSettings.backfillEnabled = nse.nseBackfillButtonEnabled;
      if (Object.hasOwn(nse, 'nseBackfillPageLimit') && !Object.hasOwn(incomingSettings, 'backfillPages')) incomingSettings.backfillPages = nse.nseBackfillPageLimit;
    }
    const before = this.storedSettings();
    const settings = validateSettings({ ...before, ...incomingSettings });
    if (Object.hasOwn(incomingSettings, 'conditionalRules')) compileConditionalRules(settings.conditionalRules);
    const filters = new Map();
    if (nse && !mergePreferences) {
      for (const key of replaceNSEKeys ?? this.storage.list().filter(key => /^nse/.test(key))) filters.set(key, undefined);
    }
    if (nse) for (const [key, value] of Object.entries(nse)) filters.set(key, value);
    if (Object.hasOwn(incomingSettings, 'navigationScope')) {
      settings.globalArrowNavigation = settings.navigationScope === 'site';
      filters.set('nseArrowNavigationEnabled', settings.navigationScope === 'results');
    }
    const changes = new Map();
    if (completeOnboarding) changes.set('ep.onboardingDone', true);
    addSettingsWrites(changes, before, settings);
    if (searches) changes.set(SEARCH_KEY, searches);
    if (drawer !== undefined) changes.set('ep.searchDrawerOpen', drawer);
    for (const [key, value] of filters) changes.set(key, value);
    if (!changes.size && !Object.keys(incomingSettings).length && !nse) throw new Error('No compatible settings were found.');
    const checkpoint = mergePreferences && !completeOnboarding ? this.preferences.makeCheckpoint(before, settings, filters, false) : null;
    if (checkpoint) changes.set('ep.preferenceUndo', checkpoint);
    const writes = keepUndo ? new Map([['ep.previousImport', this.exportData()], ...changes]) : changes;
    writePreferences(this.storage, writes);
    this.preferences.cancel();
    this.applySavedSettings(settings, filters.size > 0, true);
    if (searches) { this.searches = searches; this.renderSavedSearches(); }
    if (checkpoint) this.preferences.setCheckpoint(checkpoint);
    // Legacy drawer state only restores management. Saved shortcuts are always visible.
    // Old drawer flags do not reopen management or hide the primary shortcuts.
    if (this.saveStatus) this.saveStatus.textContent = 'Backup restored';
    return changes.size;
  }
  download(name, data) {
    const url = this.win.URL.createObjectURL(new this.win.Blob([data], { type: 'application/json' }));
    const anchor = this.node('a'); anchor.href = url; anchor.download = name;
    this.doc.body.append(anchor); anchor.click(); anchor.remove();
    this.win.setTimeout(() => this.win.URL.revokeObjectURL(url), 1000);
  }
  ensureSavedSearchUI() {
    if (this.disposed || !this.win.document || !this.doc.documentElement) return;
    const form = this.win.location.pathname === '/torrents.php' && !new URL(this.win.location.href).searchParams.has('id') ?
      this.doc.getElementById('search_form') : null;
    const changed = this.savedForm !== form; this.savedForm = form;
    if (!this.savedDrawer?.isConnected) {
      this.savedDrawer = this.node('div', null, 'epc-saved');
      this.searchName = this.node('input'); this.searchName.type = 'text'; this.searchName.maxLength = 300;
      this.searchName.placeholder = 'Name this search'; this.searchName.setAttribute('aria-label', 'Saved search name');
      this.saveNamedSearch = this.button('Save current search', () => this.saveCurrentSearch());
      this.savedFormHint = this.node('p', 'Saved searches can be edited here. Open torrent search to save a new search from its form.', 'epc-caption');
      this.savedList = this.node('div', null, 'epc-saved-list');
      const named = optionGroup(this, this.savedDrawer, 'Save with a name', { key: 'named-search' });
      named.append(this.searchName, this.saveNamedSearch);
      this.namedSearch = named;
      this.savedDrawer.append(this.savedFormHint, this.savedList);
      this.panes.searches.append(this.savedDrawer);
    } else if (!changed) return;
    this.namedSearch.hidden = !form;
    this.savedFormHint.hidden = !!form;
    if (!this.quickSaveSearch) {
      this.quickSaveSearch = this.button('Save search', () => this.saveCurrentSearch());
      this.quickSaveSearch.className = 'epc-quiet epc-quick-search';
      this.quickSaveSearch.prepend(companionIcon(this.doc, 'add'));
      this.toolbarUtilities.prepend(this.quickSaveSearch);
    }
    this.quickSaveSearch.hidden = !form;
    if (form && changed) {
      this.on(form, 'input', () => this.updateQuickSearch());
      this.on(form, 'change', () => this.updateQuickSearch());
    }
    this.renderSavedSearches();
  }
  refreshSavedSearches() {
    if (this.disposed || !this.win.document || !this.doc.documentElement || !this.mounted || this.savedList?.contains(this.doc.activeElement)) return;
    try {
      const current = validateSearches(this.storage.get(SEARCH_KEY, this.searches));
      if (JSON.stringify(current) !== JSON.stringify(this.searches)) { this.searches = current; this.renderSavedSearches(); }
    } catch { this.toast('Saved searches could not be read. Your current shortcuts are still available.'); }
  }
  saveCurrentSearch() {
    if (!this.savedForm) return;
    const fields = captureSearch(this.savedForm), name = this.searchName?.value.trim();
    const fallback = fields.find(f => ['searchtext', 'title', 'taglist'].includes(f.name) && f.value.trim())?.value;
    const title = (name || fallback || 'All results').slice(0, 300);
    const current = validateSearches(this.storage.get(SEARCH_KEY, this.searches));
    const signature = searchSignature(fields);
    if (current.some(item => searchSignature(item.fields) === signature && (!name || item.title === title))) {
      this.searches = current; this.renderSavedSearches(); this.toast('This search is already saved.'); return;
    }
    current.push({ id: this.win.crypto?.randomUUID?.() || Date.now() + '-' + Math.random(),
      title, date: new Date().toISOString(), fields });
    try { this.persistSearches(current); }
    catch { this.toast('Could not save the search. Your form and saved searches are unchanged.'); return; }
    if (this.searchName) this.searchName.value = '';
    this.toast('Search saved.');
  }
  updateQuickSearch() {
    if (!this.quickSaveSearch || !this.savedForm) return;
    const saved = this.searchSignatures?.has(searchSignature(captureSearch(this.savedForm)));
    this.quickSaveSearch.disabled = !!saved;
    this.quickSaveSearch.hidden = !!saved;
  }
  persistSearches(searches = this.searches, { deletedSearch = this.deletedSearch } = {}) {
    this.storage.set(SEARCH_KEY, searches);
    this.searches = searches; this.deletedSearch = deletedSearch; this.renderSavedSearches();
  }
  renderSavedSearches() {
    if (!this.savedList) return;
    this.savedList.replaceChildren();
    const searches = [...this.searches].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
    this.searchSignatures = new Set(searches.map(item => searchSignature(item.fields)));
    if (this.savedShortcuts) {
      this.savedShortcuts.replaceChildren();
      for (const saved of searches) {
        const link = this.searchLink(saved); link.className = 'epc-saved-shortcut';
        link.append(companionIcon(this.doc, 'open'));
        this.savedShortcuts.append(link);
      }
      this.savedShortcuts.hidden = !searches.length;
      this.updateQuickSearch();
    }
    for (const saved of searches) {
      const draft = this.searchEdits.get(saved.id);
      if (draft) { this.savedList.append(draft.row); continue; }
      const row = this.node('div', null, 'epc-saved-row'); row.dataset.searchId = saved.id;
      const run = this.searchLink(saved);
      run.title = [saved.date, ...saved.fields.filter(f => f.type === 'checkbox' ? f.checked : !!f.value)
        .map(f => f.name + ': ' + f.value)].filter(Boolean).join('\n').slice(0, 1000);
      run.className = 'epc-search-name';
      row.append(run);
      const more = this.node('details', null, 'epc-search-more');
      const summary = this.node('summary', 'More'); summary.setAttribute('aria-label', 'Options for ' + saved.title);
      more.append(summary); row.append(more);
      more.append(this.button('Edit search', () => this.editSavedSearch(saved, row)));
      if (this.savedForm) more.append(this.button('Add to site search form', () => this.restoreSearch(saved, true, false)));
      more.append(this.button('Rename', () => {
          const input = this.node('input'); input.value = saved.title; input.maxLength = 300;
          input.setAttribute('aria-label', 'Rename saved search');
          const commit = () => {
            const title = input.value.trim(); if (!title) return;
            const current = validateSearches(this.storage.get(SEARCH_KEY, this.searches));
            const found = current.find(s => s.id === saved.id); if (found) found.title = title;
            try { this.persistSearches(current); }
            catch { this.toast('Could not save the name. Your draft is still here.'); }
          };
          row.replaceChildren(input, this.button('Save name', commit), this.button('Cancel', () => this.renderSavedSearches()));
          input.addEventListener('keydown', e => {
            if (!this.settings.keyboardShortcuts || e.isComposing || this.composing || e.defaultPrevented) return;
            if (e.key === 'Enter') { e.preventDefault(); commit(); }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.renderSavedSearches(); }
          });
          input.focus();
        }),
        this.button('Delete', () => {
          const current = validateSearches(this.storage.get(SEARCH_KEY, this.searches));
          const deletedSearch = current.find(s => s.id === saved.id);
          try { this.persistSearches(current.filter(s => s.id !== saved.id), { deletedSearch }); }
          catch { this.toast('Could not delete the search. Your saved searches are unchanged.'); }
        })
      );
      this.savedList.append(row);
    }
    for (const [id, draft] of this.searchEdits) if (!searches.some(saved => saved.id === id)) this.savedList.append(draft.row);
    if (!searches.length) this.savedList.append(this.node('p', 'No saved searches yet.'));
    if (this.deletedSearch) this.savedList.append(this.button('Undo last deletion', () => {
      const current = validateSearches(this.storage.get(SEARCH_KEY, this.searches));
      if (!current.some(s => s.id === this.deletedSearch.id)) current.push(this.deletedSearch);
      try { this.persistSearches(current, { deletedSearch: null }); }
      catch { this.toast('Could not restore the search. Undo is still available.'); }
    }));
  }
  editSavedSearch(saved, row) {
    if (this.searchEdits.has(saved.id)) { this.searchEdits.get(saved.id).editor.focus(); return; }
    const baseline = JSON.stringify([saved.title, saved.fields]), more = row.querySelector('.epc-search-more');
    const findRow = () => [...this.savedList.querySelectorAll('.epc-saved-row')].find(node => node.dataset.searchId === saved.id);
    const editor = createSavedSearchEditor(this, saved, {
      save: draft => {
        const current = validateSearches(this.storage.get(SEARCH_KEY, this.searches));
        const index = current.findIndex(search => search.id === saved.id);
        if (index < 0) throw new Error('This search was deleted elsewhere. Your draft is still here.');
        if (JSON.stringify([current[index].title, current[index].fields]) !== baseline) {
          throw new Error('This search changed elsewhere. Cancel and reopen it to edit the latest version.');
        }
        current[index] = validateSearches([{ ...current[index], ...draft }])[0];
        try { this.storage.set(SEARCH_KEY, current); }
        catch { throw new Error('Could not save. Your changes are still here.'); }
        this.searches = current; this.searchEdits.delete(saved.id); this.renderSavedSearches();
        const updated = findRow(), status = this.node('span', 'Saved changes.', 'epc-caption');
        status.setAttribute('role', 'status'); updated?.append(status);
        updated?.querySelector('.epc-search-name')?.focus({ preventScroll: true });
      },
      cancel: () => {
        this.searchEdits.delete(saved.id);
        try { this.searches = validateSearches(this.storage.get(SEARCH_KEY, this.searches)); } catch {}
        this.renderSavedSearches();
        const current = findRow(), tools = current?.querySelector('.epc-search-more');
        if (tools) { tools.open = true; [...tools.querySelectorAll('button')].find(button => button.textContent === 'Edit search')?.focus({ preventScroll: true }); }
      }
    });
    this.searchEdits.set(saved.id, { row, editor });
    row.classList.add('epc-is-editing'); more.open = true; more.append(editor.element); editor.focus();
  }
  restoreSearch(saved, append, run) {
    if (run) { this.navigate(this.savedSearchURL(saved).href); return; }
    if (!this.savedForm?.isConnected) return;
    applySearch(this.savedForm, saved, append);
    this.revealSearchForm(saved, append);
  }
  searchLink(saved) {
    const link = this.node('a', saved.title); link.href = this.savedSearchURL(saved).href;
    link.dataset.searchId = saved.id; link.title = 'Run saved search: ' + saved.title;
    link.addEventListener('click', event => {
      if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); this.restoreSearch(saved, false, true);
    });
    return link;
  }
  savedSearchURL(saved) {
    const target = new URL('/torrents.php', this.win.location.origin);
    for (const field of saved.fields) {
      if (['checkbox', 'radio'].includes(field.type) && !field.checked) continue;
      if (field.value) target.searchParams.append(field.name, field.value);
    }
    const action = this.savedForm?.querySelector('input[name="action"]')?.value;
    target.searchParams.set('action', ['advanced', 'basic', 'search'].includes(action) ? action : 'advanced');
    return target;
  }
  revealSearchForm(saved, append) {
    const form = this.savedForm, reveal = element => {
      if (element.tagName === 'DETAILS') element.open = true;
      element.hidden = false; element.classList.remove('hidden');
      if (this.win.getComputedStyle(element).display === 'none') element.style.setProperty('display', 'block');
    };
    for (let node = form; node && node !== this.doc.body && node.id !== 'content'; node = node.parentElement) reveal(node);
    for (const control of Array.from(form.elements)) {
      if (control.type === 'hidden') continue;
      for (let node = control.parentElement; node && node !== form; node = node.parentElement) reveal(node);
    }
    if (this.panel && !this.panel.hidden) this.closePane();
    this.doc.getElementById('filter_slidetoggle')?.setAttribute('aria-expanded', 'true');
    if (!this.searchFeedback?.isConnected) {
      this.searchFeedback = this.node('div', null, 'epc-root epc-search-feedback');
      this.searchFeedback.setAttribute('role', 'status');
      this.searchFeedbackText = this.node('span');
      this.searchFeedback.append(this.searchFeedbackText, this.button('Search now', () => {
        this.navigate(this.savedSearchURL({ fields: captureSearch(this.savedForm) }).href);
      }));
      form.prepend(this.searchFeedback);
    }
    this.searchFeedbackText.textContent = (append ? 'Added “' : 'Loaded “') + saved.title + '”' +
      (append ? ' to your current criteria. Review the form, then Search now.' : '. Edit the form, then Search now.');
    const preferred = saved.fields.find(field => ['searchtext', 'title', 'filelist', 'taglist', 'searchstr'].includes(field.name) && field.value.trim());
    const focus = Array.from(form.elements).find(control => control.name === preferred?.name && control.type !== 'hidden') ||
      form.querySelector('input:not([type=hidden]),textarea,select');
    (focus || form).scrollIntoView?.({ block: 'center' });
    focus?.focus({ preventScroll: true });
    this.media.demandListener?.();
  }
  navigate(url) {
    const target = new URL(url, this.win.location.href);
    if (target.origin !== this.win.location.origin || target.searchParams.get('action') === 'download') return;
    if (this.options.navigate) this.options.navigate(target.href); else this.win.location.assign(target.href);
  }
  openTagMenu(tag, position = tag) {
    const rect = position.getBoundingClientRect();
    const menuEvent = new this.win.MouseEvent('contextmenu', { bubbles: true, cancelable: true,
      clientX: rect.left, clientY: rect.bottom });
    tag.dispatchEvent(menuEvent);
    if (!menuEvent.defaultPrevented) return false;
    (this.doc.querySelector('#nseRCMBox .nseRCMButton') || this.doc.querySelector('#nseRCMBox .epc-highlight-choices button') ||
      this.doc.getElementById('nseRCMClose'))?.focus();
    return true;
  }
  keydown(event) {
    if (!this.settings.keyboardShortcuts || this.onboarding?.open || event.isComposing || event.defaultPrevented) return;
    if (isSaveShortcut(event) &&
        event.target.closest?.('.epc-workspace') && this.activePane !== 'searches') {
      event.preventDefault(); if (this.preferences.dirty) this.preferences.flush(); return;
    }
    if (event.key === 'Escape') {
      if (this.preview.open) { event.preventDefault(); this.preview.hide(true); }
      else if (this.doc.getElementById('nseRCMBox') && !this.doc.getElementById('nseRCMBox').classList.contains('hidden')) {
        this.doc.getElementById('nseRCMBox')?.classList.add('hidden');
        this.ruleMenuOrigin?.focus();
      } else if (this.panel && !this.panel.hidden) this.closePane();
      return;
    }
    if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') {
      const tag = event.target.closest?.('div.tags>a,ul#torrent_tags_list>li>a');
      if (tag && this.openTagMenu(tag)) event.preventDefault();
      return;
    }
    if (editableTarget(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
    if (this.preview.open) {
      if (event.key.toLowerCase() === 'r') { event.preventDefault(); this.preview.retry(); return; }
      if (event.key.toLowerCase() === 'p') { event.preventDefault(); this.preview.pin(); return; }
      if (event.target.closest?.('.epc-root') || this.preview.pinned) return;
    }
    if (event.target.closest?.('.epc-root,#nseOuter') || event.shiftKey) return;
    const scope = this.settings.navigationScope;
    if (scope === 'off' || scope === 'results' && !isNSEPage(this.win.location.href)) return;
    const selectors = event.key === 'ArrowLeft' ? ['.pager_prev', 'a[rel="prev"]', '.pager_first'] :
      event.key === 'ArrowRight' ? ['.pager_next', 'a[rel="next"]', '.pager_last'] : [];
    if (event.key === 'ArrowRight' && this.backfill?.initialized && !this.backfill.nextURL) return;
    for (const selector of selectors) {
      const link = this.doc.querySelector(selector);
      if (link?.href) { event.preventDefault(); this.navigate(link.href); break; }
    }
  }
  syncGridFilters(refreshTags = true, appended) {
    if (this.detailLayout.torrentID) {
      if (refreshTags) this.tags?.refresh();
      return;
    }
    const previous = appended && !this.resultsDirty && !this.resultCounts?.standalone ? this.resultCounts : null;
    const newRows = previous ? appended : null;
    const highlighted = this.tags.activeView();
    let revealable = previous?.revealable || 0;
    const seenFiltered = new Set();
    let rows;
    this.batchDOM(() => {
      if (!newRows) for (const [row, marker] of this.detachedFilterRows) {
        if (!marker.isConnected) continue;
        if (this.revealingFiltered && !row.isConnected) {
          marker.after(row); this.schedule(row, false);
        } else if (!this.revealingFiltered && row.isConnected) this.detachFilteredRow(row);
      }
      rows = newRows ? newRows.filter(row => row.isConnected) : [...this.doc.querySelectorAll('tr.torrent')];
      for (const row of rows) {
        const engineFiltered = row.getAttribute('isNSEHidden') === '1';
        const revealed = !!this.revealingFiltered && engineFiltered;
        // Native themes may hide .hidden with a more specific !important rule.
        // Keep the filter identity in isNSEHidden; remove the native hiding class
        // while revealing, just as the site's own visibility toggle does.
        const wasRevealed = row.classList.contains('epc-revealed');
        const hidden = engineFiltered && !revealed;
        if ((engineFiltered || wasRevealed) && row.classList.contains('hidden') !== hidden) row.classList.toggle('hidden', hidden);
        if (wasRevealed !== revealed) row.classList.toggle('epc-revealed', revealed);
        const { seenFiltered: seen, outsideView } = this.resultFilters.applyRow(row, engineFiltered, !this.tags.matchesView(row, highlighted));
        if (seen) seenFiltered.add(row);
        if (!outsideView && (engineFiltered || seen)) revealable++;
        let reason;
        if (this.revealingFiltered && !outsideView) {
          if (engineFiltered) reason = this.resultFilters.engineReasons.get(row) || 'Hidden by a filter';
          else if (seen) reason = 'Already seen';
        }
        this.resultFilters.renderReason(row, reason);
      }
    });
    const cards = this.doc.querySelectorAll('.torrent_grid__torrent'), affectedCards = [], standaloneCards = [];
    if (cards.length) {
      const visibility = new Map(newRows ? [] : Array.from(this.removedFilterIDs, id => [id, { hidden: true }]));
      for (const row of newRows || rows) {
        const id = torrentID(row, this.win.location.href);
        if (!id) continue;
        visibility.set(id, {
          hidden: !row.isConnected || row.classList.contains('epc-filter-hidden') || !row.classList.contains('epc-revealed') &&
            (row.classList.contains('hidden') || row.classList.contains('nseHardPassRemove')),
          dim: row.classList.contains('epc-seen-dim')
        });
      }
      for (const card of cards) {
        const id = torrentID(card, this.win.location.href);
        const state = visibility.get(id);
        if (state) {
          card.classList.toggle('epc-filter-hidden', state.hidden);
          card.classList.toggle('epc-seen-dim', !!state.dim);
          this.resultFilters.renderReason(card, null);
          affectedCards.push(card);
        } else if (!newRows) {
          const { seenFiltered: seen, outsideView } = this.resultFilters.applyRow(card, false, !this.tags.matchesView(card, highlighted));
          if (!id) continue;
          standaloneCards.push(card);
          if (seen) seenFiltered.add(card);
          if (seen && !outsideView) revealable++;
          this.resultFilters.renderReason(card, this.revealingFiltered && seen && !outsideView ? 'Already seen' : null);
        }
      }
    }
    this.resultFilters.syncFreeleech(!!(rows.length || cards.length || previous?.total || this.detachedFilterRows.size));
    if (newRows) {
      this.versions?.append(newRows); this.grid?.append(rows);
    } else {
      this.batchDOM(() => this.versions?.refresh()); this.grid?.refresh();
    }
    if (refreshTags) this.tags?.refresh(newRows ? rows : undefined);
    if (this.filterSummary) {
      const archived = newRows ? newRows.filter(row => this.detachedFilterRows.has(row)) : [...this.detachedFilterRows.keys()];
      const removed = (previous?.removed || 0) + archived.filter(row => !row.isConnected).length;
      revealable += archived.filter(row => !row.isConnected && !this.resultFilters.outsideView(row) && this.tags.matchesView(row, highlighted)).length;
      const results = standaloneCards.length ? rows.concat(standaloneCards) : rows;
      const filtered = (previous?.filtered || 0) + results.filter(row => row.getAttribute('isNSEHidden') === '1' || seenFiltered.has(row)).length;
      const grouped = this.versions?.collapsed || 0;
      const eligible = results.filter(row => !row.hidden && !row.classList.contains('epc-filter-hidden') &&
        (newRows || !row.classList.contains('epc-version-hidden')) &&
        (row.classList.contains('epc-revealed') || !row.classList.contains('nseHardPassRemove') && !row.classList.contains('hidden'))).length;
      // A new version can also collapse existing rows that had no group before.
      const shown = previous ? previous.shown + eligible - (grouped - previous.grouped) : eligible;
      this.resultCounts = { total: (previous?.total || 0) + results.length, shown, grouped, filtered, removed, revealable,
        standalone: standaloneCards.length };
      const page = this.win.location.href;
      const hasResultsView = rows.length || cards.length || this.detachedFilterRows.size || this.backfill.table() ||
        this.resultFilters.bookmarks || backfillURL(page, page);
      this.resultViewAvailable = !!hasResultsView;
      this.toggleFiltered.closest('label').hidden = !hasResultsView ||
        !this.showingFilteredOnly && !this.storage.get('nseFloatingToggleButtonEnabled', true);
      this.controls.get('animatedCovers').closest('label').hidden = !hasResultsView;
      this.syncCoverMotionControls();
      this.filteredCount.textContent = revealable.toLocaleString();
      this.filteredCount.hidden = !revealable;
      this.tags.syncView(shown + grouped);
      this.tags.manager?.syncAvailability(this.resultViewAvailable);
      this.renderResultSummary();
      styleRowControls(this, newRows ? rows : undefined);
    }
    this.backfill?.sync();
    this.backfill?.activateImages(rows, newRows ? affectedCards : cards);
    this.media?.invalidateLayout();
    if (this.preview?.open && !this.preview.pinned && this.preview.anchor?.closest('.epc-filter-hidden')) this.preview.hide(true);
  }
  groupVisibilityChanged(difference) {
    if (this.resultCounts) {
      this.resultCounts.shown += difference; this.resultCounts.grouped -= difference; this.renderResultSummary();
    }
    this.scheduleHealth();
    this.media?.invalidateLayout();
  }
  renderResultSummary() {
    if (!this.resultCounts || !this.filterSummary) return;
    const { total, shown, grouped, filtered, removed, revealable } = this.resultCounts;
    const revealed = this.revealingFiltered ? revealable : 0;
    const caption = this.tags.activeCategory ? (shown + grouped ? '' : 'No results match this category in the current view.') :
      this.showingFilteredOnly && !this.toggleFiltered.closest('label').hidden && !shown ? 'No filtered results in this view' :
      total || removed ? shown + ' shown' + (grouped ? ' · ' + grouped + ' grouped' : '') +
      (revealed ? ' · ' + revealed + ' revealed' : filtered ? ' · ' + filtered + ' filtered' : '') +
      (removed ? ' · ' + removed + ' removed' : '') : '';
    if (this.filterSummary.textContent !== caption) this.filterSummary.textContent = caption;
  }
  rememberRemovedFilters(root) {
    const rows = root.matches?.('tr.nseHardPassRemove') ? [root] : root.querySelectorAll?.('tr.nseHardPassRemove') || [];
    for (const row of rows) {
      const link = row.querySelector('a[href*="torrents.php?id="]');
      if (link) this.removedFilterIDs.add(new URL(link.href).searchParams.get('id'));
    }
  }
  filtersFinished() {
    const initial = !this.filtersReady;
    this.filtersReady = true;
    this.syncGridFilters(false);
    if (initial) {
      this.attachWorkspace(); this.ensureSavedSearchUI(); this.resultsDirty = false;
    }
    for (const [element, callback] of this.media.near) if (this.media.visible(element, true)) callback();
    this.media.prepareThumbnails();
    this.schedule(this.doc.body, !initial);
  }
  buildLoadProgress(brand, main) {
    const wrapper = this.loadProgress = this.node('div', null, 'epc-load-progress');
    const panel = this.node('div', null, 'epc-load-detail'); panel.id = 'epc-load-detail'; panel.hidden = true;
    const show = open => {
      if (open) panel.style.top = (trigger.getBoundingClientRect().bottom - main.getBoundingClientRect().top) + 'px';
      panel.hidden = !open; trigger.setAttribute('aria-expanded', String(open));
    };
    let pinned = false, hovering = false;
    const trigger = this.loadGauge = this.button('—', () => {
      pinned = !pinned; show(pinned || hovering);
    }, 'Load progress');
    trigger.className = 'epc-load-gauge';
    trigger.setAttribute('aria-controls', panel.id);
    trigger.setAttribute('aria-describedby', panel.id);
    trigger.setAttribute('aria-expanded', 'false');
    wrapper.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'touch') { hovering = true; show(true); }
    });
    wrapper.addEventListener('pointerleave', () => {
      hovering = false;
      if (!pinned && !trigger.matches(':focus-visible')) show(false);
    });
    trigger.addEventListener('focus', () => show(true));
    trigger.addEventListener('blur', () => { if (!pinned && !hovering) show(false); });
    this.on(this.doc, 'keydown', event => {
      if (event.key !== 'Escape' || panel.hidden || wrapper.hidden || event.defaultPrevented) return;
      event.preventDefault(); event.stopPropagation(); pinned = false; show(false);
    });
    this.on(this.doc, 'pointerdown', event => {
      if (pinned && !wrapper.contains(event.target)) { pinned = false; show(false); }
    });
    this.loadRows = new Map();
    panel.append(this.node('strong', 'Load progress'));
    this.loadIdle = this.node('p', 'Nothing queued'); panel.append(this.loadIdle);
    for (const [key, label] of Object.entries(loadLabels)) {
      const row = this.node('div', null, 'epc-load-row'); row.dataset.loadKind = key; row.hidden = true;
      const status = this.node('span', '', 'epc-load-count');
      const bar = this.node('progress'); bar.setAttribute('aria-hidden', 'true');
      row.append(this.node('span', label), status, bar); panel.append(row);
      this.loadRows.set(key, { row, status, bar });
    }
    wrapper.append(trigger, panel); brand.append(wrapper);
    wrapper.hidden = !this.settings.progressBar;
  }
  updateHealth() {
    if (!this.health) return;
    const loads = this.media.loadCounts();
    const failedImages = Object.values(loads).reduce((sum, counts) => sum + counts.failed, 0);
    const pages = this.backfill.loadProgress;
    if (pages) {
      loads.backfill = {
        ...emptyLoadCounts(), ready: pages.loaded, failed: Number(pages.status === 'failed'),
        pending: pages.status === 'loading' && pages.limit !== null ? Math.max(0, pages.limit - pages.loaded) : 0,
        indeterminate: pages.status === 'loading' && pages.limit === null,
        note: pages.status === 'stopped' ? 'Stopped' : ''
      };
    }
    if (this.collageQuickAdd.operation) loads.collage = { ...emptyLoadCounts(), indeterminate: true };
    let total = 0, finished = 0, failed = 0, indeterminate = false, hasRows = false;
    for (const [key, { row, status, bar }] of this.loadRows) {
      const counts = loads[key];
      const done = counts ? counts.ready + counts.partial + counts.failed : 0;
      const size = done + (counts?.pending || 0);
      row.hidden = !(size || counts?.deferred || counts?.indeterminate || counts?.note);
      if (row.hidden) continue;
      hasRows = true; indeterminate ||= !!counts.indeterminate;
      if (!counts.indeterminate) { total += size; finished += done; }
      failed += counts.failed;
      const parts = [
        counts.indeterminate ? (counts.ready ? counts.ready + ' ready' : '') : size ? counts.ready + '/' + size + ' ready' : '',
        counts.pending ? counts.pending + ' pending' : '',
        counts.partial ? counts.partial + ' partial' : '',
        counts.failed ? counts.failed + ' failed' : '',
        counts.deferred ? counts.deferred + ' deferred' : '',
        counts.indeterminate ? 'Loading…' : counts.note
      ];
      status.textContent = parts.filter(Boolean).join(' · ');
      bar.hidden = !(size || counts.indeterminate);
      bar.max = size || 1;
      if (counts.indeterminate) bar.removeAttribute('value'); else bar.value = done;
    }
    this.loadProgress.hidden = !this.settings.progressBar;
    this.loadIdle.hidden = hasRows;
    const percent = total && !indeterminate ? Math.floor(finished * 100 / total) + '%' : '';
    this.loadGauge.textContent = percent || (indeterminate ? '…' : '—');
    this.loadGauge.style.setProperty('--epc-load-fill', percent || '0%');
    this.loadGauge.setAttribute('aria-label', 'Load progress, ' +
      (percent ? percent + ' processed' : indeterminate ? 'loading, total unknown' : 'nothing queued') +
      (failed ? ', ' + failed + ' failed' : ''));
    this.health.hidden = !failedImages && !this.settings.diagnostics;
    this.health.textContent = failedImages ? failedImages + (failedImages === 1 ? ' image unavailable' : ' images unavailable') : '';
  }
  scheduleHealth() {
    if (this.healthFrame || this.disposed) return;
    this.healthFrame = this.win.requestAnimationFrame(() => {
      this.healthFrame = null; if (!this.disposed) this.updateHealth();
    });
  }
  restartMedia() {
    this.preview.dispose(); this.media.dispose();
    this.media = new PageMedia(this); this.preview = new PreviewController(this); this.preview.build();
    this.syncCoverMotionControls();
    this.updateHealth();
    for (const [key, control] of this.controls) {
      if (control.type === 'checkbox') control.checked = this.settings[key]; else control.value = this.settings[key];
    }
    this.schedule(this.doc.body);
    applyWorkspaceTheme(this);
  }
  dispose() {
    this.disposed = true; this.observer?.disconnect(); this.backfill?.dispose(); this.preview?.dispose(); this.media?.dispose();
    this.collageQuickAdd?.dispose();
    this.onboarding?.dispose();
    this.cancelCacheUsage();this.cacheUsageUnsubscribe?.();
    this.imageCache?.close();
    this.versions?.dispose(); this.tags?.dispose();
    this.grid?.dispose();
    this.detailLayout?.dispose();
    this.preferences.cancel(); this.win.clearTimeout(this.toastTimer); this.win.clearTimeout(this.filterRefreshTimer);
    if (this.healthFrame) this.win.cancelAnimationFrame(this.healthFrame);
    this.customStyle?.remove();
    for (const cleanup of this.cleanups) cleanup();
    this.searchEdits.clear();
    this.root?.remove(); this.savedDrawer?.remove(); this.searchFeedback?.remove();
    this.doc.getElementById('nseRCMBox')?.remove();
  }
}

// Media and preview controllers follow; they share one request scheduler.

export class PageMedia {
  constructor(app) {
    this.app = app; this.win = app.win; this.doc = app.doc;
    // Reading viewport geometry can trigger layout and start native cover requests.
    this.syncCoverGate();
    this.definitions = new Map(); this.scriptText = new WeakMap(); this.knownVariants = new Map();
    this.records = new Map(); this.thumbnails = new Map(); this.thumbnailsByOriginal = new Map(); this.near = new Map();
    this.gridGifs = new Map();
    this.reducedMotion = this.win.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.motionListener = () => {
      app.syncCoverMotionControls();
      this.prepareThumbnails();
      app.scheduleHealth();
    };
    this.reducedMotion?.addEventListener('change', this.motionListener);
    this.layoutVersion = 0;
    this.viewportTop = this.win.scrollY; this.viewportHeight = this.win.innerHeight;
    this.nativeTimers = new Set(); this.disposed = false;
    this.pool = new MediaPool({
      Image: app.options.Image || this.win.Image, now: () => Date.now(),
      imageCache: app.imageCache,
      diagnostic: (entry, kind, details) => app.record(entry, kind, details),
      hostHistory: app.storage.get('ep.hostHistory', []), saveHosts: history => app.storage.set('ep.hostHistory', history),
      priorityRevision: () => `${this.layoutVersion}/${this.viewportTop}/${this.viewportHeight}/${app.settings.preloadScreens}`,
      setTimeout: this.win.setTimeout.bind(this.win), clearTimeout: this.win.clearTimeout.bind(this.win),
      hidden: () => this.doc.hidden, report: error => app.report(error)
    }, app.settings);
    this.pool.listeners.add(entry => {
      app.record(entry, 'scheduled'); app.scheduleHealth();
      if (entry.status === 'ready' && !entry.gridAutoplay) for (const record of this.thumbnailsByOriginal.get(entry.actualKey) || []) {
        this.useLoadedOriginal(record, entry);
      }
      if (['ready','streaming','partial'].includes(entry.status)) app.preview?.acceptRecovered(entry);
    });
    const history = app.storage.get('ep.thumbnailHistory', []);
    this.thumbnailHistory = new Map((Array.isArray(history) ? history : []).filter(item =>
      Array.isArray(item) && item.length === 2 && typeof item[1] === 'object' && item[1] &&
      Date.now() - item[1].time < 7 * 86400000 && safeImageURL(item[1].src, this.win.location.href)));
    this.makeObserver();
    this.resizeListener = () => { this.makeObserver(); this.invalidateLayout(); this.demandListener(); this.app.preview?.position(); };
    this.win.addEventListener('resize', this.resizeListener, { passive: true });
    this.demandListener = event => {
      if (event?.target?.nodeType === 1) this.invalidateLayout(); // Scrolling an inner container changes document-relative positions.
      if (this.demandPending) return;
      this.demandPending = true;
      this.win.requestAnimationFrame(() => {
        this.demandPending = false;
        if (this.disposed) return;
        if (this.thumbnailLayoutChanged) {
          this.thumbnailLayoutChanged = false;
          this.invalidateLayout();
        }
        for (const [target, callback] of this.near) if (this.visible(target, true)) callback();
        this.prepareThumbnails();
        this.planAutomaticRecovery();
      });
    };
    this.win.addEventListener('scroll', this.demandListener, { passive: true, capture: true });
    this.doc.addEventListener('visibilitychange', this.demandListener);
    if (this.win.ResizeObserver) this.layoutObserver = new this.win.ResizeObserver(() => {
      this.invalidateLayout(); this.demandListener();
    });
  }
  makeObserver() {
    this.intersection?.disconnect();
    if (this.win.IntersectionObserver) {
      this.intersection = new this.win.IntersectionObserver(entries => {
        for (const item of entries) if (item.isIntersecting) this.near.get(item.target)?.();
        this.pool.pump();
      }, { rootMargin: Math.round(this.win.innerHeight * this.app.settings.preloadScreens) + 'px 0px', threshold: 0 });
      for (const target of this.near.keys()) this.intersection.observe(target);
    } else if (!this.fallbackListener) {
      this.fallbackListener = () => {
        if (this.fallbackPending) return; this.fallbackPending = true;
        this.win.requestAnimationFrame(() => {
          this.fallbackPending = false;
          for (const [target, callback] of this.near) if (this.visible(target, true)) callback();
        });
      };
      this.win.addEventListener('scroll', this.fallbackListener, { passive: true });
      this.win.addEventListener('resize', this.fallbackListener, { passive: true });
    }
  }
  updateSettings(previous) {
    const settings = this.app.settings;
    const playbackChanged = settings.animatedCovers !== previous.animatedCovers;
    this.invalidateLayout();
    this.syncCoverGate();
    this.pool.settings = settings; this.pool.budget.maxRetries = settings.maxRetries;
    for (const [element, record] of this.records) if (record.kind === 'background') {
      if (!settings.recoverBackgrounds || record.coverArt && (settings.thumbnailMode !== previous.thumbnailMode ||
          playbackChanged && record.state !== 'ready')) {
        this.clearRecord(record); this.clearCover(record); this.intersection?.unobserve(element); this.near.delete(element);
        this.records.delete(element); this.pool.abandon(record.lastEntry);
      } else if (!settings.animatedCovers) this.stopGridGif(record);
    }
    for (const [row, record] of this.thumbnails) {
      if (!this.thumbnailsEnabled(row)) {
        this.removeThumbnail(record); continue;
      }
      record.element.style.setProperty('--epc-thumb-size', settings.thumbnailSize + 'px');
      const link = record.link || row.querySelector('a[data-ep-overlay]');
      const category = row.querySelector('td.cats_col,td.cats_cols');
      const cell = link?.closest('td');
      const destination = settings.resultsView !== 'grid' && settings.thumbnailPlacement === 'category' && category &&
        !this.app.storage.get('nseHideCategoryIconsEnabled', false) ? category : cell;
      if (destination && record.element.parentNode !== destination) {
        if (destination === category) destination.append(record.element); else destination.prepend(record.element);
      }
      for (const value of ['keep','overlay','hide']) {
        const name = 'epc-category-' + value, wanted = value === settings.categoryDisplay;
        if (row.classList.contains(name) !== wanted) row.classList.toggle(name, wanted);
      }
      const grid = !!row.closest('table')?.classList.contains('epc-result-grid');
      this.syncThumbnailTrigger(record, grid);
      if (!this.coverAutoplayEnabled(record)) this.stopGridGif(record);
      const entry = record.lastEntry, usable = ['ready', 'partial'].includes(record.state);
      const changedLayout = settings.resultsView !== previous.resultsView;
      const listAutoplay = this.listCoverAutoplay(row);
      const listPlaybackChanged = !grid && row.matches('tr.torrent') && playbackChanged;
      const layoutNeedsReload = changedLayout && (!usable || grid && (!entry ||
        !this.thumbnailOptions(record.source, null, 'small-only')?.candidates.includes(canonicalImageURL(entry.actualURL))));
      if (layoutNeedsReload || listPlaybackChanged && (!usable || !listAutoplay) ||
          !grid && !listAutoplay && settings.thumbnailMode !== previous.thumbnailMode) {
        record.unsubscribe?.(); record.unsubscribe = null; this.pool.abandon(entry);
        if (entry?.target === record.image && !entry.cancelled) {
          // The previous image can still serve a preview. Keep its source
          // intact and give the new thumbnail its own element.
          const image = record.image.cloneNode(false);
          record.image.replaceWith(image); record.image = image;
          entry.target = null;
        }
        record.image.removeAttribute('src'); delete record.image.dataset.epImageSource;
        record.element.style.removeProperty('--epc-thumb-height-ratio');
        record.gifPoster?.remove(); record.gifPoster = null;
        record.lastEntry = null; record.state = 'deferred'; record.element.dataset.state = 'deferred';
        record.failedAt = null; record.autoRecoveryAttempted = false;
        record.status.textContent = 'Waiting'; record.status.hidden = false;
      } else if ((grid || listAutoplay) && (changedLayout || listPlaybackChanged) && entry) this.drawGridGifPoster(record, entry);
    }
    if (settings.preloadScreens !== previous.preloadScreens) this.makeObserver();
    this.pool.trim(); this.pool.pump();
    this.app.schedule(this.doc.getElementById('content') || this.doc.body);
  }
  failedRecords() {
    return [...this.records.values(), ...this.thumbnails.values()].filter(record =>
      record.state === 'failed' && !record.autoRecoveryAttempted && record.lastEntry &&
      (record.kind !== 'image' || this.app.settings.recoverImages) &&
      (record.kind !== 'background' || this.app.settings.recoverBackgrounds) && this.visible(record.element, true));
  }
  pendingRecovery(url) {
    return this.app.settings.maxRetries > 0 && [...this.records.values(), ...this.thumbnails.values()].some(record =>
      record.state === 'failed' && !record.autoRecoveryAttempted && fullSizeURL(record.source) === fullSizeURL(url));
  }
  trackRecovery(record, entry) {
    record.lastEntry = entry;
    if (entry.status === 'failed') {
      record.failedAt ||= this.pool.env.now();
      this.planAutomaticRecovery();
    }
  }
  planAutomaticRecovery() {
    this.pool.env.clearTimeout(this.recoveryTimer); this.recoveryTimer = null;
    if (this.disposed || !this.app.settings.maxRetries || this.doc.hidden || this.win.navigator.onLine === false) return;
    const records = this.failedRecords();
    if (!records.length) return;
    const deadline = Math.min(...records.map(record =>
      Math.max(record.failedAt, this.pool.budget.get(record.lastEntry.url).last) + 31000));
    this.recoveryTimer = this.pool.env.setTimeout(() => this.resumeAutomaticRecovery(),
      Math.max(0, deadline - this.pool.env.now()));
  }
  resumeAutomaticRecovery(online = false) {
    if (this.disposed || !this.app.settings.maxRetries || this.doc.hidden || this.win.navigator.onLine === false) return;
    const now = this.pool.env.now();
    for (const record of this.failedRecords()) {
      if (!online && now < Math.max(record.failedAt, this.pool.budget.get(record.lastEntry.url).last) + 31000) continue;
      record.autoRecoveryAttempted = true;
      if (record.kind === 'image') this.recover(record, true, true, true);
      else if (record.kind === 'background') this.loadBackground(record, true, true);
      else this.loadThumbnail(record, true, true);
    }
    this.planAutomaticRecovery();
  }
  invalidateLayout() { this.layoutVersion++; }
  displayed(element, record) {
    if (!element?.isConnected || element.closest(hiddenMedia)) return false;
    const position = record && this.thumbnailPosition(record);
    if (position?.displayed !== undefined) return position.displayed;
    const style = element.getClientRects().length && this.win.getComputedStyle(element);
    const displayed = !!style && style.visibility !== 'hidden' && style.display !== 'none';
    if (position) position.displayed = displayed;
    return displayed;
  }
  visible(element, ahead = false) {
    if (!this.displayed(element)) return false;
    const rect = element.getBoundingClientRect(), margin = ahead ? this.win.innerHeight * this.app.settings.preloadScreens : 0;
    return rect.bottom >= -margin && rect.top <= this.win.innerHeight + margin;
  }
  thumbnailPosition(record) {
    if (record.position?.version !== this.layoutVersion) {
      // Document coordinates remain useful while the window scrolls.
      const rect = record.element.getBoundingClientRect(), scroll = this.win.scrollY;
      record.position = { version: this.layoutVersion, top: rect.top + scroll, bottom: rect.bottom + scroll };
    }
    return record.position;
  }
  thumbnailDistance(record) {
    const { top, bottom } = this.thumbnailPosition(record), scroll = this.viewportTop;
    const height = Math.max(1, this.viewportHeight);
    return Math.max(top - scroll - height, scroll - bottom, 0) / height;
  }
  thumbnailPriority(record) {
    // Queue ranking is a read pass. Cache visibility here so each dispatch
    // does not measure layout again after the previous image changed the DOM.
    if (!this.displayed(record.element, record)) return 0;
    const distance = this.thumbnailDistance(record);
    if (!distance) return 80;
    return distance <= this.app.settings.preloadScreens ? 40 - distance : 10 / (1 + distance);
  }
  prepareThumbnails(rows, cards) {
    if (this.disposed || !this.app.filtersReady) return;
    const playGifs = this.app.settings.animatedCovers && !this.reducedMotion?.matches;
    if (!playGifs && this.gridGifs.size) this.pool.batch(() => {
      for (const record of this.gridGifs.keys()) this.stopGridGif(record);
    });
    if (this.doc.hidden) {
      for (const record of this.gridGifs.keys()) this.syncGridGif(record);
      return;
    }
    // Scroll and resize already request this pass. Reading the viewport from
    // the scheduler would force layout again after each image updates its DOM.
    this.viewportTop = this.win.scrollY; this.viewportHeight = this.win.innerHeight;
    // Warm the current result list as slots finish, even when the user stays at
    // the top. Nearby rows lead; filtering and closed galleries still apply.
    const records = rows ? rows.map(row => this.thumbnails.get(row)).filter(Boolean) : [...this.thumbnails.values()];
    if (this.app.settings.recoverBackgrounds) {
      if (!rows) {
        for (const record of this.records.values()) if (record.coverArt) records.push(record);
      } else if (cards) for (const card of cards) for (const cover of card.querySelectorAll('.torrent__cover')) {
        const record = this.records.get(cover);
        if (record?.coverArt) records.push(record);
      }
    }
    // Measure the batch before queue updates write image status into the DOM.
    for (const record of records) if (record.state === 'deferred') this.displayed(record.element, record);
    this.pool.batch(() => {
      for (const record of records) {
        if (record.coverArt) this.loadBackground(record);
        else this.loadThumbnail(record);
        if (playGifs) this.syncGridGif(record);
      }
      this.pool.pump();
    });
  }
  thumbnailsEnabled(row) {
    return this.app.settings.inlineThumbnails || this.listCoverAutoplay(row) || this.app.settings.resultsView === 'grid' &&
      (row ? row.closest('table')?.classList.contains('epc-result-grid') : true);
  }
  listCoverAutoplay(row) {
    const { settings } = this.app;
    return settings.resultsView === 'list' && settings.animatedCovers && (!row || row.matches('tr.torrent'));
  }
  watchNear(element, callback) {
    this.near.set(element, callback);
    if (this.intersection) this.intersection.observe(element);
    if (this.visible(element, true)) callback();
  }
  collectDefinitions(root) {
    const metadata = root.matches?.('a[data-ep-backfill-preview]') ? [root] :
      root.querySelectorAll?.('a[data-ep-backfill-preview]') || [];
    for (const link of metadata) {
      try {
        const def = JSON.parse(link.dataset.epBackfillPreview), src = safeImageURL(def.src, this.win.location.href);
        if (!/^overlay\d+$/.test(def.name) || !src) continue;
        const thumbnail = safeImageURL(def.thumbnail, this.win.location.href);
        this.registerDefinition({ name: def.name, src, summary: String(def.summary || '').slice(0, 800),
          ...(thumbnail ? { thumbnail } : {}) });
      } catch {}
    }
    const scripts = root.matches?.('script:not([src])') ? [root] : Array.from(root.querySelectorAll?.('script:not([src])') || []);
    for (const script of scripts) {
      const text = script.textContent;
      if (this.scriptText.get(script) === text) continue;
      this.scriptText.set(script, text);
      if (!/\boverlay\d+\s*=/.test(text)) continue;
      for (const def of parseOverlayDefinitions(text, this.win.location.href)) {
        this.registerDefinition(def);
      }
    }
  }
  registerDefinition(def) {
    this.definitions.set(def.name, def);
    if (def.thumbnail) this.registerVariant(fullSizeURL(def.src), def.thumbnail);
    this.rememberVariant(def.src);
  }
  scan(root, prepare = true) {
    if (this.disposed || !this.app.settings.enabled || root.closest?.(OWN)) return;
    if (!this.observedLayout && this.doc.body && this.layoutObserver) {
      this.layoutObserver.observe(this.doc.body); this.observedLayout = true;
    }
    this.collectDefinitions(root);
    const images = root.tagName === 'IMG' ? [root] : Array.from(root.querySelectorAll?.('img') || []);
    for (const image of images) this.inspect(image);
    if (this.thumbnailsEnabled()) {
      const rows = new Set(root.matches?.('tr.torrent,#request_table tr') ? [root] :
        Array.from(root.querySelectorAll?.('tr.torrent,#request_table tr') || []));
      const parent = root.closest?.('tr.torrent,#request_table tr'); if (parent) rows.add(parent);
      for (const row of rows) this.addThumbnail(row);
    }
    if (this.app.settings.recoverBackgrounds) {
      const covers = root.matches?.('.torrent__cover') ? [root] : Array.from(root.querySelectorAll?.('.torrent__cover') || []);
      for (const cover of covers) this.addBackground(cover);
    }
    if (prepare && !root.matches?.('img,source')) this.prepareThumbnails();
    this.app.scheduleHealth();
  }
  rememberVariant(src) {
    if (/\.(th|md)\.[^/.?]+(?:\?|$)/i.test(src) || smallLegacyResize(src)) this.registerVariant(fullSizeURL(src), src);
  }
  registerVariant(original, variant) {
    if (!this.knownVariants.has(original)) this.knownVariants.set(original, new Set());
    this.knownVariants.get(original).add(variant);
  }
  requestedSource(image) {
    const raw = image.getAttribute('src');
    if (image.getAttribute('srcset') && image.currentSrc) return safeImageURL(image.currentSrc, this.win.location.href);
    return raw ? safeImageURL(raw, this.win.location.href) : null;
  }
  inspect(image, explicitError = false) {
    if (this.disposed || !this.app.settings.enabled || !image.isConnected ||
        image.closest(OWN) || !image.closest('#content') || image.closest('.avatar,.avatar_container,.user_avatar')) return;
    const raw = this.requestedSource(image);
    const deferred = safeImageURL(image.getAttribute('data-src'), this.win.location.href);
    if ((!raw && !deferred) || raw?.includes('/static/')) return;
    if (raw) this.rememberVariant(raw); if (deferred) this.rememberVariant(deferred);
    let record = this.records.get(image);
    if (!record) {
      record = { element: image, kind: 'image', source: raw, state: 'empty', revision: 0, nativeStarted: Date.now(),
        originalInlineSize: image.style.inlineSize, originalAspect: image.style.aspectRatio };
      this.records.set(image, record);
      if (!image.classList.contains('epc-page-image')) image.classList.add('epc-page-image');
    }
    if (raw !== record.source && raw !== record.appliedURL) {
      this.clearRecord(record); record.source = raw; record.appliedURL = null; record.revision++;
      record.nativeStarted = Date.now();
    }
    if (!raw) {
      record.state = deferred ? 'deferred' : 'empty';
      if (deferred && this.app.settings.prepareGalleries && image.getAttribute('loading') !== 'lazy') image.loading = 'lazy';
      this.app.scheduleHealth(); return;
    }
    if (image.naturalWidth > 0 && image.naturalWidth <= 32 && image.naturalHeight <= 32) return;
    if (record.recovering) return;
    record.state = explicitError ? 'failed' : imageState({ hasSource: true, complete: image.complete,
      width: image.naturalWidth, stalled: Date.now() - record.nativeStarted >= this.app.settings.stallMs });
    if (record.state === 'ready') {
      this.clearTimer(record); this.restoreSpace(record); this.removeRetry(record);
      this.near.delete(image); this.intersection?.unobserve(image);
    } else if (record.state === 'failed' || record.state === 'stalled') {
      this.clearTimer(record); this.showRetry(record);
      if (this.app.settings.recoverImages && this.visible(image, true) && !record.recovering && !record.recoveryDone) {
        this.recover(record, false, record.state === 'stalled');
      }
      else this.watchNear(image, () => {
        if (['failed', 'stalled'].includes(record.state)) this.showRetry(record);
        if (['failed', 'stalled'].includes(record.state) && !record.recovering && !record.recoveryDone && this.app.settings.recoverImages) {
          this.recover(record, false, record.state === 'stalled');
        }
      });
    } else if (!record.timer && !record.recovering) {
      if (this.app.settings.reserveImageSpace && this.visible(image, true) && !image.naturalWidth) this.reserveSpace(record);
      const revision = record.revision;
      record.timer = this.win.setTimeout(() => {
        record.timer = null;
        if (this.disposed || revision !== record.revision || !image.isConnected || image.complete) return;
        record.state = image.naturalWidth ? 'streaming' : 'stalled';
        if (image.naturalWidth) this.restoreSpace(record);
        this.showRetry(record);
        if (!image.naturalWidth && this.app.settings.recoverImages && this.visible(image, true)) this.recover(record, false, true);
        this.app.scheduleHealth();
      }, this.app.settings.stallMs);
      this.watchNear(image, () => {
        if (!this.visible(image, true) || !['failed', 'stalled', 'streaming'].includes(record.state)) return;
        this.showRetry(record);
        if (record.state !== 'streaming' && !record.recovering && !record.recoveryDone && this.app.settings.recoverImages) {
          this.recover(record, false, true);
        }
      });
    }
    if (image.naturalWidth) this.restoreSpace(record);
    if (!this.visible(image) && image.getAttribute('fetchpriority') === null) image.fetchPriority = 'low';
    if (this.app.settings.compactBodyImages) {
      if (!image.classList.contains('epc-compact')) image.classList.add('epc-compact');
    }
    else if (image.classList.contains('epc-compact')) image.classList.remove('epc-compact');
    this.app.scheduleHealth();
  }
  reserveSpace(record) {
    if (!record.reserved && record.element.getBoundingClientRect().width === 0) {
      record.element.style.inlineSize = 'min(100%, 500px)'; record.reserved = true;
    }
    if (!record.element.style.aspectRatio) { record.element.style.aspectRatio = 'auto 16 / 9'; record.aspectReserved = true; }
  }
  restoreSpace(record) {
    if (record.reserved) { record.element.style.inlineSize = record.originalInlineSize; record.reserved = false; }
    if (record.aspectReserved) { record.element.style.aspectRatio = record.originalAspect; record.aspectReserved = false; }
  }
  clearTimer(record) { if (record.timer) this.win.clearTimeout(record.timer); record.timer = null; }
  clearRecord(record) {
    this.clearTimer(record); record.unsubscribe?.(); record.unsubscribe = null;
    record.recovering = false; record.recoveryDone = false; this.removeRetry(record);
    record.failedAt = null; record.autoRecoveryAttempted = false;
  }
  showRetry(record) {
    if (record.retryButton || !this.visible(record.element)) return;
    const button = this.app.button('Retry image', event => {
      event.preventDefault(); event.stopPropagation(); this.recover(record, true, true);
    });
    button.className = 'epc-root epc-media-retry';
    button.setAttribute('aria-label', 'Retry this image');
    // Do not nest a button inside an existing image link.
    const anchor = record.element.closest('a');
    (anchor || record.element).after(button); record.retryButton = button;
  }
  removeRetry(record) { record.retryButton?.remove(); record.retryButton = null; }
  recover(record, manual = false, fresh = false, rescue = false) {
    if (!record.source || this.disposed || !record.element.isConnected) return;
    if (!manual && record.recoveryDone) return;
    const revision = record.revision, expected = this.requestedSource(record.element);
    record.unsubscribe?.(); record.unsubscribe = null;
    const original = this.app.settings.legacyFallback && legacyOriginal(record.source);
    const entry = this.pool.request(record.source, { lane: 'large', priority: this.visible(record.element) ? 80 : 20,
      failedAlready: !rescue, force: manual, fresh: rescue || fresh && !original, rescue, singleAttempt: rescue,
      candidates: original ? [original, record.source] : [record.source] });
    if (!entry) { this.app.toast('That image has reached its retry limit. Try again after a short pause.'); return; }
    record.recovering = true; record.recoveryDone = false;
    const update = item => {
      if (revision !== record.revision || !record.element.isConnected || this.disposed) return;
      const current = this.requestedSource(record.element);
      if (current !== expected && current !== record.appliedURL) return;
      record.state = item.status;
      this.trackRecovery(record, item);
      if (['ready', 'streaming', 'partial'].includes(item.status) && item.image?.naturalWidth) {
        record.appliedURL = item.actualURL;
        // Retire an errored srcset selection as well, so it cannot override recovery.
        if (record.element.hasAttribute('srcset')) {
          record.element.dataset.epOriginalSrcset = record.element.getAttribute('srcset');
          record.element.removeAttribute('srcset');
        }
        if (record.element.getAttribute('src') !== item.actualURL) record.element.src = item.actualURL;
        this.restoreSpace(record);
      }
      if (['ready', 'partial', 'failed'].includes(item.status)) {
        record.recovering = false; record.recoveryDone = true;
        record.unsubscribe?.(); record.unsubscribe = null;
        if (item.status === 'failed') this.showRetry(record); else this.removeRetry(record);
      }
      this.app.scheduleHealth();
    };
    record.unsubscribe = this.pool.subscribe(entry, update);
    if (['ready', 'partial', 'failed'].includes(entry.status)) { record.unsubscribe(); record.unsubscribe = null; }
  }
  addThumbnail(row) {
    if (this.thumbnails.has(row) || row.closest('#nseOuter') || !this.thumbnailsEnabled(row)) return;
    const link = row.querySelector('a[onmouseover*="overlay"],a[data-ep-overlay]');
    if (!link) return;
    const name = link.dataset.epOverlay || link.getAttribute('onmouseover')?.match(/\boverlay\d+/)?.[0];
    const definition = this.definitions.get(name); if (!definition) return;
    const cell = link.closest('td'); if (!cell) return;
    const grid = !!row.closest('table')?.classList.contains('epc-result-grid');
    const category = row.querySelector('td.cats_col,td.cats_cols');
    const inCategory = this.app.settings.resultsView !== 'grid' && this.app.settings.thumbnailPlacement === 'category' && category &&
      !this.app.storage.get('nseHideCategoryIconsEnabled', false);
    const host = this.app.node('span', null, 'epc-thumbnail');
    host.style.setProperty('--epc-thumb-size', this.app.settings.thumbnailSize + 'px');
    const image = this.app.node('img'); image.alt = ''; image.decoding = 'async'; image.draggable = false;
    const status = this.app.node('span', 'Waiting', 'epc-thumb-status');
    if (inCategory) category.append(host); else cell.prepend(host);
    const categoryClass = 'epc-category-' + this.app.settings.categoryDisplay;
    if (!row.classList.contains(categoryClass)) row.classList.add(categoryClass);
    const original = fullSizeURL(canonicalImageURL(definition.src));
    host.toggleAttribute('data-ep-grid-gif', coverMayAnimate(definition.src));
    const record = { element: host, row, image, status, link, name, source: definition.src, original, state: 'deferred', unsubscribe: null };
    this.thumbnails.set(row, record);
    this.indexThumbnail(record);
    this.invalidateLayout();
    this.syncThumbnailTrigger(record, grid);
  }
  syncThumbnailTrigger(record, grid) {
    const { app } = this, { preview } = app;
    const previous = record.trigger;
    const retainPin = preview.pinned && preview.anchor === previous;
    if (record.grid !== grid) {
      const title = grid && resultTitleLink(record.row);
      const url = title && new URL(title.href);
      const href = url?.origin === this.win.location.origin && url.pathname === '/torrents.php' &&
        !url.username && !url.password ? url.href : '';
      const trigger = href ? app.node('a') : app.button('', () => app.preview.showFor(trigger, { pin: true }), 'Open image preview');
      trigger.className = 'epc-thumb-button';
      if (previous) {
        preview.unbind(previous);
        trigger.append(...previous.childNodes);
        previous.replaceWith(trigger);
      } else {
        trigger.append(record.image, record.status);
        record.element.append(trigger);
      }
      record.pinButton?.remove();
      record.pinButton = null;
      if (href) {
        trigger.href = href;
        trigger.setAttribute('aria-label', 'Open torrent: ' + preview.titleOf(title));
        const pin = app.button('Pin preview', () => {
          app.preview.showFor(trigger, { pin: true });
          if (app.preview.pinned && app.preview.anchor === trigger) app.preview.element.focus({ preventScroll: true });
        });
        pin.className = 'epc-grid-cover-pin';
        record.element.append(pin);
        record.pinButton = pin;
      } else trigger.title = 'Hover to enlarge. Click for preview controls.';
      record.grid = grid;
      record.trigger = trigger;
    }
    const trigger = record.trigger;
    if (preview.bound.has(trigger)) return;
    preview.bind(trigger, { ...this.definitions.get(record.name), title: preview.titleOf(record.link),
      href: trigger.href || record.link.href, gridCover: trigger.localName === 'a' });
    if (retainPin) preview.showFor(trigger, { pin: true });
  }
  removeThumbnail(record) {
    this.stopGridGif(record);
    this.app.preview.unbind(record.trigger);
    this.thumbnails.delete(record.row);
    this.unindexThumbnail(record);
    record.unsubscribe?.(); this.intersection?.unobserve(record.element); this.near.delete(record.element);
    record.element.remove(); this.pool.abandon(record.lastEntry);
  }
  indexThumbnail(record) {
    if (!this.thumbnailsByOriginal.has(record.original)) this.thumbnailsByOriginal.set(record.original, new Set());
    this.thumbnailsByOriginal.get(record.original).add(record);
  }
  unindexThumbnail(record) {
    const matching = this.thumbnailsByOriginal.get(record.original);
    matching.delete(record);
    if (!matching.size) this.thumbnailsByOriginal.delete(record.original);
  }
  thumbnailOptions(source, rescueEntry, mode = this.app.settings.thumbnailMode, preferred) {
    const smallOnly = mode === 'small-only', original = fullSizeURL(canonicalImageURL(source));
    const smallCandidates = (rescueEntry ? [...rescueEntry.smallCandidates] :
      [this.thumbnailHistory.get(canonicalImageURL(source))?.src, preferred,
        ...Array.from(this.knownVariants.get(fullSizeURL(source)) || [])].filter(Boolean))
      .filter(candidate => mode !== 'auto' && !smallOnly || canonicalImageURL(candidate) !== original);
    let candidates = rescueEntry ? [canonicalImageURL(rescueEntry.actualURL)] :
      thumbnailCandidates(source, smallOnly ? 'auto' : mode, smallCandidates);
    if (smallOnly) {
      candidates = candidates.map(canonicalImageURL).filter(candidate => candidate !== original);
      if (!candidates.length) return null;
    }
    const smallFirst = smallOnly || /\.(?:th|md)\.[^/.?]+(?:\?|$)/i.test(candidates[0]) ||
      candidates[0] !== original && smallCandidates.includes(candidates[0]);
    return { candidates, smallCandidates: smallOnly ? candidates : smallCandidates, smallFirst, cacheMode: 'thumbnail',
      strictCandidates: smallOnly,
      lane: mode === 'original' || !smallFirst ? 'large' : 'thumbnail',
      tier: 'thumbnail:' + mode,
      timeoutMs: this.app.settings.thumbnailTimeoutMs, fullTimeoutMs: this.app.settings.timeoutMs };
  }
  rememberThumbnail(record, item) {
    const source=record.originalSource||record.source;
    this.thumbnailHistory.delete(canonicalImageURL(source));
    this.thumbnailHistory.set(canonicalImageURL(source),{src:canonicalImageURL(item.actualURL),time:Date.now()});
    while(this.thumbnailHistory.size>200)this.thumbnailHistory.delete(this.thumbnailHistory.keys().next().value);
    if(!this.historyTimer)this.historyTimer=this.win.setTimeout(()=>this.flushThumbnailHistory(),500);
  }
  flushThumbnailHistory() {
    if(!this.historyTimer)return;
    this.win.clearTimeout(this.historyTimer);this.historyTimer=null;
    try{this.app.storage.set('ep.thumbnailHistory',[...this.thumbnailHistory]);}catch{}
  }
  updateThumbnailRatio(record, image, property) {
    if (!record.row) return;
    const { naturalWidth, naturalHeight } = image;
    const ratio = String(naturalWidth && naturalHeight ? naturalHeight / naturalWidth : 1);
    if (record.element.style.getPropertyValue(property) === ratio) return;
    record.element.style.setProperty(property, ratio);
    if (!record.row.closest('.epc-result-grid')) {
      this.thumbnailLayoutChanged = true;
      this.demandListener();
    }
  }
  showThumbnail(record, entry) {
    const displayURL = entry.displayURL || entry.actualURL;
    if (record.image.getAttribute('src') !== displayURL) record.image.src = displayURL;
    record.image.dataset.epImageSource = entry.actualURL;
    this.updateThumbnailRatio(record, entry.image, '--epc-thumb-height-ratio');
    record.status.hidden = true;
    if (record.coverArt || record.row.closest('.epc-result-grid') || this.listCoverAutoplay(record.row)) this.drawGridGifPoster(record, entry);
  }
  drawGridGifPoster(record, entry) {
    const animatedThumbnail = coverMayAnimate(entry.actualURL) ||
      this.coverAutoplayEnabled(record) && entry.actualKey === (record.original || record.source);
    record.element.toggleAttribute('data-ep-grid-gif', animatedThumbnail);
    if (!animatedThumbnail) {
      record.gifPoster?.remove(); record.gifPoster = null;
      return;
    }
    const image = entry.image;
    if (entry.status !== 'ready' || !(image instanceof this.win.HTMLImageElement) ||
        !image.naturalWidth || !image.naturalHeight) return;
    if (record.gifPoster?.dataset.source === entry.actualURL) return;
    const poster = record.gifPoster || this.app.node('canvas', null, 'epc-grid-gif-poster');
    const scale = Math.min(1, 256 / Math.max(image.naturalWidth, image.naturalHeight));
    poster.width = Math.max(1, Math.round(image.naturalWidth * scale));
    poster.height = Math.max(1, Math.round(image.naturalHeight * scale));
    // Drawing an animated image uses its default frame, even for cross-origin images.
    poster.getContext('2d')?.drawImage(image, 0, 0, poster.width, poster.height);
    poster.dataset.source = entry.actualURL;
    poster.setAttribute('aria-hidden', 'true');
    if (!record.gifPoster) record.image.before(poster);
    record.gifPoster = poster;
  }
  coverAutoplayEnabled(record) {
    const { settings } = this.app;
    if (!settings.animatedCovers) return false;
    if (record.coverArt) return settings.recoverBackgrounds;
    return !!record.row.closest('.epc-result-grid') || this.listCoverAutoplay(record.row);
  }
  gridGifEligible(record) {
    return !this.disposed && !this.reducedMotion?.matches && this.coverAutoplayEnabled(record) && this.displayed(record.element, record);
  }
  gridGifVisible(record) {
    if (this.doc.hidden || !this.gridGifEligible(record)) return false;
    const { top, bottom, left, right } = record.element.getBoundingClientRect();
    return bottom > 0 && top < this.win.innerHeight && right > 0 && left < this.win.innerWidth;
  }
  syncGridGif(record) {
    if (!this.gridGifEligible(record)) { this.stopGridGif(record); return; }
    const previous = this.gridGifs.get(record);
    if (previous?.entry) {
      this.updateGridGif(record, previous, this.pool.entries.get(previous.entry.key) || previous.entry);
      return;
    }
    const visible = this.gridGifVisible(record);
    if (this.doc.hidden || previous && !visible) return;
    // Match the enlarged preview. A supplied resize can be a still image.
    const original = record.original || record.source;
    const supplied = canonicalImageURL(record.originalSource || record.source);
    const visiblePriority = coverMayAnimate(original) ? 65 : 45;
    const ready = this.pool.readyImages.get(original);
    if (previous?.state === 'failed' && !ready) return;
    const entry = ready || this.pool.request(original, {
      lane: 'large', cacheMode: 'network', candidates: [original, supplied], gridAutoplay: true,
      eligible: () => this.gridGifEligible(record),
      priorityFor: () => {
        const distance = this.thumbnailDistance(record);
        return distance ? 20 / (1 + distance) : visiblePriority;
      }
    });
    if (!entry) return;
    if (ready) this.pool.recordMemoryHit(ready);
    const playback = { entry, state: entry.status };
    this.gridGifs.set(record, playback);
    this.app.scheduleHealth();
    playback.unsubscribe = this.pool.subscribe(entry, item => this.updateGridGif(record, playback, item));
    if (!visible && !pendingLoadStates.includes(playback.state)) this.releaseGridGif(playback);
  }
  updateGridGif(record, playback, item) {
    playback.entry = item;
    playback.state = item.status;
    if (!this.gridGifVisible(record)) {
      this.hideGridGif(record, playback);
      if (!pendingLoadStates.includes(item.status)) this.releaseGridGif(playback);
      return;
    }
    if (!['streaming', 'partial', 'ready'].includes(item.status) || !item.image?.naturalWidth) {
      this.hideGridGif(record, playback);
      return;
    }
    if (playback.image) return;
    const native = item.image instanceof this.win.HTMLImageElement;
    const movable = native && !item.target && !item.image.isConnected;
    if (native && !movable && item.status !== 'ready') return;
    const image = playback.image = movable ? item.image : this.app.node('img');
    const show = () => {
      if (this.gridGifs.get(record) !== playback || !this.gridGifVisible(record)) return;
      image.classList.add('epc-grid-gif-playback'); image.alt = ''; image.draggable = false;
      record.image.after(image);
      record.element.setAttribute('data-ep-grid-playing', '');
      this.updateThumbnailRatio(record, item.image, '--epc-playback-height-ratio');
    };
    if (movable) {
      // Keep the loaded node in the card without letting a popup move it.
      item.target = image; playback.owner = item;
      show();
    } else {
      if (native) {
        image.onload = () => { image.onload = image.onerror = null; show(); };
        image.onerror = () => this.stopGridGif(record);
      }
      image.src = item.displayURL || item.actualURL;
      if (!native) show();
    }
  }
  releaseGridGif(playback) {
    const { unsubscribe } = playback;
    if (!unsubscribe) return;
    playback.unsubscribe = playback.entry = null;
    unsubscribe();
  }
  hideGridGif(record, playback) {
    const { image, owner } = playback;
    if (!image) return;
    record.element.removeAttribute('data-ep-grid-playing');
    if (record.element.style.removeProperty('--epc-playback-height-ratio') && !record.row?.closest('.epc-result-grid')) {
      this.thumbnailLayoutChanged = true;
      this.demandListener();
    }
    image.classList.remove('epc-grid-gif-playback');
    image.remove();
    if (owner) {
      if (owner.target === image) owner.target = null;
    } else {
      image.onload = image.onerror = null;
      image.removeAttribute('src');
    }
    playback.image = playback.owner = null;
  }
  stopGridGif(record) {
    const playback = this.gridGifs.get(record);
    if (!playback) return;
    this.gridGifs.delete(record);
    const { entry } = playback;
    this.hideGridGif(record, playback);
    this.releaseGridGif(playback);
    const live = entry && this.pool.entries.get(entry.key);
    if (!live?.keepAlive) this.pool.abandon(live);
    this.app.scheduleHealth();
  }
  useLoadedOriginal(record, entry = this.pool.readyImages.get(record.original)) {
    const previous = record.lastEntry;
    if (entry?.status !== 'ready' || entry.cancelled || entry.gridAutoplay || !entry.image?.naturalWidth ||
        record.state === 'ready' && previous?.actualKey === record.original ||
        !this.app.filtersReady || this.disposed || this.doc.hidden ||
        !(record.coverArt ? this.app.settings.recoverBackgrounds : this.thumbnailsEnabled(record.row)) ||
        !this.displayed(record.element, record)) return false;
    record.state = record.element.dataset.state = 'ready';
    record.lastEntry = entry;
    record.unsubscribe?.(); record.unsubscribe = null;
    this.pool.abandon(previous);
    if (previous !== entry && previous?.target === record.image && !previous.cancelled && previous.status !== 'failed') {
      // A title tooltip may still be using the small request. Keep its target
      // separate so a late thumbnail completion cannot replace the original.
      const image = record.image.cloneNode(false);
      record.image.replaceWith(image); record.image = image; previous.target = null;
    }
    this.showThumbnail(record, entry);
    record.status.textContent = '';
    this.removeRetry(record);
    this.app.scheduleHealth();
    return true;
  }
  loadThumbnail(record, force = false, rescue = false) {
    if (this.useLoadedOriginal(record) || !force && record.state !== 'deferred') return;
    if (!this.app.filtersReady || this.disposed || !this.thumbnailsEnabled(record.row) || this.doc.hidden || !this.displayed(record.element, record)) return;
    const smallOnly = () => this.app.settings.thumbnailMode === 'auto' ||
      !!record.row.closest('.epc-result-grid') || this.listCoverAutoplay(record.row);
    const strict = smallOnly();
    const options = this.thumbnailOptions(record.source, rescue ? record.lastEntry : null, strict ? 'small-only' : this.app.settings.thumbnailMode);
    if (!options) {
      record.state = 'failed'; record.element.dataset.state = 'failed';
      record.status.textContent = 'Thumbnail unavailable'; record.status.hidden = false;
      this.app.scheduleHealth(); return;
    }
    // Thumbnail failures must never exhaust the retry budget for a requested original.
    const source = strict ? (rescue ? record.lastEntry.url : options.candidates[0]) : record.source;
    const entry = this.pool.request(source, {
      ...options,
      priority: this.thumbnailPriority(record),
      priorityFor: () => this.thumbnailPriority(record),
      eligible: () => !this.disposed && this.app.filtersReady && this.thumbnailsEnabled(record.row) &&
        strict === smallOnly() && !this.doc.hidden && this.displayed(record.element, record),
      force,
      rescue, singleAttempt: rescue, fresh: rescue,
      // Use the real inline element: no detached preload followed by a second
      // assignment/transfer. The test Image adapter remains injectable.
      target: this.app.options.Image ? null : record.image
    });
    if (!entry) return;
    record.unsubscribe?.();
    const update = item => {
      if (this.disposed || !record.element.isConnected) return;
      record.state = item.status;
      if (item.status === 'failed' && this.useLoadedOriginal(record)) return;
      this.trackRecovery(record, item);
      record.status.textContent = ({ queued: 'Waiting', loading: 'Loading', retrying: 'Retrying',
        stalled: 'Slow load', failed: strict ? 'Thumbnail unavailable' : record.autoRecoveryAttempted || !this.app.settings.maxRetries ? 'Unavailable' : 'Retrying soon',
        streaming: 'Loading', partial: '', ready: '' })[item.status] || '';
      if (item.image?.naturalWidth && ['streaming', 'partial', 'ready'].includes(item.status)) {
        this.showThumbnail(record, item);
      } else record.status.hidden = false;
      record.element.dataset.state = item.status;
      if (['ready', 'failed', 'partial'].includes(item.status)) { record.unsubscribe?.(); record.unsubscribe = null; }
      if (item.status === 'ready') this.rememberThumbnail(record,item);
      this.app.scheduleHealth();
    };
    record.unsubscribe = this.pool.subscribe(entry, update);
    if (['ready', 'failed', 'partial'].includes(entry.status)) { record.unsubscribe(); record.unsubscribe = null; }
  }
  syncCoverGate() {
    this.coverGatePending = !this.doc.documentElement;
    this.doc.documentElement?.classList.toggle('epc-cover-art', !!(this.app.settings.enabled && this.app.settings.recoverBackgrounds));
  }
  bindCover(record) {
    if (!record.coverArt) return;
    const card = record.element.closest('.torrent_grid__torrent');
    const link = record.element.closest('a[href]');
    if (!link) return;
    try { const url = new URL(link.href); if (url.origin !== this.win.location.origin || url.pathname !== '/torrents.php' || !url.searchParams.has('id') || url.searchParams.has('action')) return; }
    catch { return; }
    const title = [...card.querySelectorAll('a[href]')].find(a=>a.textContent.trim() && a.href === link.href);
    record.link = link;
    this.app.preview.bind(link, { src: record.source, cover: record.element,
      href: link.href, title: title ? this.app.preview.titleOf(title) : 'Cover preview', summary: '' });
  }
  clearCover(record) {
    if (!record.coverArt) return;
    this.stopGridGif(record);
    this.unindexThumbnail(record);
    this.app.preview?.unbind(record.link);
    record.gifPoster?.remove(); delete record.element.dataset.epGridGif;
    record.image?.remove(); record.status?.remove(); record.element.classList.remove('epc-managed-cover', 'epc-cover-positioned');
  }
  addBackground(element) {
    const background = element.style.backgroundImage || this.win.getComputedStyle(element).backgroundImage;
    const candidate = background.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
    const supplied = safeImageURL(candidate, this.win.location.href);
    const previous = this.records.get(element);
    if (!supplied || supplied.includes('/static/')) {
      if (previous) { this.clearRecord(previous); this.clearCover(previous); this.pool.abandon(previous.lastEntry); this.records.delete(element); this.near.delete(element); this.intersection?.unobserve(element); }
      element.classList.add('epc-native-cover'); return;
    }
    const coverArt = !!element.closest('.torrent_grid__torrent') && !!element.style.backgroundImage;
    const source = coverArt ? fullSizeURL(supplied) : supplied;
    if (previous && (previous.originalSource === supplied || previous.appliedURL === supplied)) { this.bindCover(previous); return; }
    if (previous) { this.clearRecord(previous); this.clearCover(previous); this.pool.abandon(previous.lastEntry); this.intersection?.unobserve(element); this.near.delete(element); }
    element.classList.remove('epc-native-cover');
    const record = { kind: 'background', element, source, originalSource: supplied, coverArt, state: 'deferred' };
    this.records.set(element, record);
    if (coverArt) {
      record.original = canonicalImageURL(source);
      this.indexThumbnail(record);
      element.toggleAttribute('data-ep-grid-gif', coverMayAnimate(supplied));
      const thumb = safeImageURL(element.getAttribute('data-thumbnail'), this.win.location.href);
      const resized = smallLegacyResize(supplied) ? supplied : null;
      record.preferredThumbnail = thumb || resized;
      if (thumb) this.registerVariant(source, thumb);
      if (resized) this.registerVariant(source, resized);
      const image = record.image = this.app.node('img'); image.className = 'epc-cover-image'; image.alt = ''; image.draggable = false; image.decoding = 'async';
      const status = record.status = this.app.node('span', 'Waiting', 'epc-cover-status'); status.setAttribute('aria-hidden','true');
      const position = this.win.getComputedStyle(element).position;
      if (!position || position === 'static') element.classList.add('epc-cover-positioned');
      element.classList.add('epc-managed-cover'); element.append(image,status); this.bindCover(record);
    } else this.watchNear(element, () => this.loadBackground(record));
  }
  loadBackground(record, force = false, rescue = false) {
    if (record.coverArt && this.useLoadedOriginal(record)) return;
    if (!force && record.state !== 'deferred') return;
    if (!this.app.filtersReady || this.disposed || !this.app.settings.recoverBackgrounds ||
        !(record.coverArt ? this.displayed(record.element, record) : this.visible(record.element, true)) || this.doc.hidden) return;
    const viewportPlayback = record.coverArt && this.app.settings.animatedCovers;
    const options = record.coverArt ? this.thumbnailOptions(record.originalSource, rescue ? record.lastEntry : null,
      viewportPlayback ? 'small-only' : undefined, record.preferredThumbnail) : { lane: 'large' };
    if (!options) {
      record.state = 'failed'; record.status.textContent = 'Thumbnail unavailable'; record.status.hidden = false;
      this.app.scheduleHealth(); return;
    }
    const source = viewportPlayback ? (rescue ? record.lastEntry.url : options.candidates[0]) : record.source;
    const entry = this.pool.request(source, {
      ...options,
      priority: record.coverArt ? this.thumbnailPriority(record) : this.visible(record.element) ? 30 : 5,
      ...(record.coverArt ? { priorityFor: () => this.thumbnailPriority(record), target: this.app.options.Image ? null : record.image } : {}), force,
      eligible: () => !this.disposed && this.app.settings.recoverBackgrounds && !this.doc.hidden &&
        (record.coverArt ? this.displayed(record.element, record) : this.visible(record.element, true)), rescue, singleAttempt: rescue, fresh: rescue });
    if (!entry) return;
    record.unsubscribe?.();
    const update = item => {
      if (this.disposed || !record.element.isConnected) return;
      record.state = item.status;
      if (record.coverArt && item.status === 'failed' && this.useLoadedOriginal(record)) return;
      this.trackRecovery(record, item);
      if (record.coverArt) {
        if(item.status==='ready')this.rememberThumbnail(record,item);
        record.status.textContent = ({queued:'Waiting',loading:'Loading…',retrying:'Retrying…',stalled:'Slow load',failed:'Unavailable'})[item.status] || '';
        record.status.hidden = ['streaming','partial','ready'].includes(item.status) && !!item.image?.naturalWidth;
      }
      if (item.image?.naturalWidth && ['streaming', 'partial', 'ready'].includes(item.status)) {
        record.appliedURL = item.actualURL;
        if (record.coverArt) this.showThumbnail(record, item);
        else {
          const value = 'url("' + item.actualURL.replace(/\\/g, '%5C').replace(/"/g, '%22').replace(/\n/g, '%0A') + '")';
          if (record.element.style.backgroundImage !== value) record.element.style.backgroundImage = value;
        }
        this.removeRetry(record);
      }
      if (['partial', 'ready'].includes(item.status)) { this.near.delete(record.element); this.intersection?.unobserve(record.element); }
      if (item.status === 'failed') {
        if (!record.retryButton && this.visible(record.element)) {
          const retry = this.app.button('Retry cover', event => {
            event.preventDefault(); event.stopPropagation(); this.loadBackground(record, true);
          });
          retry.className = 'epc-root epc-media-retry'; (record.element.closest('a') || record.element).after(retry); record.retryButton = retry;
        }
      }
      if (['ready', 'failed', 'partial'].includes(item.status)) { record.unsubscribe?.(); record.unsubscribe = null; }
      this.app.scheduleHealth();
    };
    record.unsubscribe = this.pool.subscribe(entry, update);
    if (['ready', 'failed', 'partial'].includes(entry.status)) { record.unsubscribe(); record.unsubscribe = null; }
  }
  loadCounts() {
    const counts = Object.fromEntries(Object.keys(loadLabels).map(key => [key, emptyLoadCounts()]));
    for (const record of [...this.records.values(), ...this.thumbnails.values()]) {
      if (!record.element.isConnected || record.element.closest(hiddenMedia)) continue;
      const key = record.coverArt ? 'cover' : record.kind || 'thumbnail';
      const lazy = record.kind === 'image' && record.state === 'loading' && record.element.loading === 'lazy' && !this.visible(record.element);
      countLoad(counts[key], lazy ? 'deferred' : record.state);
    }
    const animationEntries = new Set();
    let animationLoads = 0;
    for (const [record, playback] of this.gridGifs) {
      if (!record.element.isConnected || record.element.closest(hiddenMedia)) continue;
      animationLoads++;
      if (playback.entry) animationEntries.add(playback.entry);
      countLoad(counts.animation, playback.state);
    }
    const grid = this.app.settings.resultsView === 'grid';
    const hasCoverArt = counts.cover.ready || counts.cover.pending;
    if (!animationLoads && (grid || this.listCoverAutoplay() || hasCoverArt)) {
      counts.animation.note = !this.app.settings.enabled || !this.app.settings.animatedCovers ? 'Off' :
        this.reducedMotion?.matches ? 'Reduced motion' : 'No covers to load';
    }
    const preview = this.app.preview;
    if (preview.open) countLoad(counts.preview, preview.element.dataset.state || 'loading');
    for (const entry of this.pool.entries.values()) {
      if (entry.keepAlive && entry !== preview.progressEntry && !animationEntries.has(entry) && pendingLoadStates.includes(entry.status)) {
        countLoad(counts.preview, entry.status);
      }
    }
    return counts;
  }
  retryVisible() {
    let attempted = 0;
    for (const record of this.records.values()) {
      if (!this.visible(record.element) || !['failed', 'stalled', 'partial'].includes(record.state)) continue;
      if (record.kind === 'background') this.loadBackground(record, true); else this.recover(record, true, true);
      attempted++;
    }
    for (const record of this.thumbnails.values()) if (this.visible(record.element) && ['failed', 'stalled'].includes(record.state)) {
      this.loadThumbnail(record, true); attempted++;
    }
    this.app.toast(attempted ? 'Retry requested for ' + attempted + ' visible images.' : 'No failed visible images to retry.');
  }
  noteRemoved(root) {
    for (const element of [root, ...root.querySelectorAll('img,.torrent__cover')]) {
      const record = this.records.get(element); if (!record || element.isConnected) continue;
      this.clearRecord(record); this.intersection?.unobserve(element); this.near.delete(element); this.records.delete(element);
      this.clearCover(record);
      this.pool.abandon(record.lastEntry);
    }
    for (const row of [root, ...root.querySelectorAll('tr')]) {
      const record = this.thumbnails.get(row); if (!record || row.isConnected) continue;
      this.invalidateLayout();
      this.removeThumbnail(record);
    }
  }
  dispose() {
    this.disposed = true; this.intersection?.disconnect(); this.layoutObserver?.disconnect();
    this.reducedMotion?.removeEventListener('change', this.motionListener);
    for (const record of this.gridGifs.keys()) this.stopGridGif(record);
    this.pool.dispose();
    this.doc.documentElement?.classList.remove('epc-cover-art');
    this.pool.env.clearTimeout(this.recoveryTimer);
    this.win.removeEventListener('resize', this.resizeListener);
    this.win.removeEventListener('scroll', this.demandListener, true);
    this.doc.removeEventListener('visibilitychange', this.demandListener);
    this.flushThumbnailHistory();
    if (this.fallbackListener) {
      this.win.removeEventListener('scroll', this.fallbackListener);
      this.win.removeEventListener('resize', this.fallbackListener);
    }
    for (const record of this.records.values()) {
      this.clearRecord(record);
      this.clearCover(record);
      if (record.kind === 'image') {
        this.restoreSpace(record); record.element.classList.remove('epc-page-image', 'epc-compact');
      }
    }
    for (const record of this.thumbnails.values()) {
      record.unsubscribe?.(); record.element.remove();
      record.row.classList.remove('epc-category-keep', 'epc-category-overlay', 'epc-category-hide');
    }
    this.records.clear(); this.thumbnails.clear(); this.thumbnailsByOriginal.clear(); this.near.clear();
  }
}

export class PreviewController {
  constructor(app) {
    this.app = app; this.win = app.win; this.doc = app.doc; this.bound = new Map();
    this.open = false; this.pinned = false; this.version = 0;
  }
  build() {
    this.element = this.app.node('section', null, 'epc-root epc-preview'); this.element.hidden = true;
    this.element.setAttribute('role', 'dialog'); this.element.setAttribute('aria-modal', 'false');
    this.element.setAttribute('aria-label', 'Image preview'); this.element.tabIndex = -1;
    const heading = this.heading = this.app.node('header', null, 'epc-preview-heading');
    this.title = this.app.node('strong');
    heading.append(this.title, this.app.button('Close', () => this.hide(true)));
    this.frame = this.app.node('div', null, 'epc-preview-frame');
    this.imageLink = this.app.node('a', null, 'epc-preview-image-link');
    this.imageLink.addEventListener('contextmenu', event => this.gridPinMenu(event, this.anchor));
    this.image = this.fallbackImage = this.app.node('img'); this.image.alt = ''; this.image.decoding = 'async';
    this.image.draggable = false;
    this.image.hidden = true; this.frame.append(this.image);
    this.status = this.app.node('p', '', 'epc-preview-status'); this.status.setAttribute('role', 'status'); this.status.hidden = true;
    this.statusMessage = this.app.node('span');
    this.loadStats = this.app.node('small', '', 'epc-preview-stats'); this.loadStats.hidden = true;
    this.loadStats.setAttribute('aria-hidden', 'true'); this.status.append(this.statusMessage, this.loadStats);
    this.statsVisibility = () => {
      this.app.media.pool.env.clearTimeout(this.statsTimer); this.statsTimer = null;
      if (!this.doc.hidden) this.refreshLoadStats();
    };
    this.doc.addEventListener('visibilitychange', this.statsVisibility);
    this.summary = this.app.node('p', '', 'epc-preview-summary');
    const actions = this.actions = this.app.node('div', null, 'epc-actions');
    this.pinButton = this.app.button('Pin', () => this.pin());
    this.retryButton = this.app.button('Retry', () => this.retry());
    this.retryButton.classList.add('epc-preview-retry');
    this.syncShortcutLabels();
    this.details = this.app.node('a', 'Details'); this.details.target = '_blank'; this.details.rel = 'noopener noreferrer';
    actions.append(this.pinButton, this.retryButton, this.details);
    this.buildGalleryControls();
    this.element.append(heading, this.galleryControls, this.frame, this.galleryHint, this.status, this.summary, actions); this.doc.body.append(this.element);
    this.element.addEventListener('pointerenter', () => { this.inside = true; this.win.clearTimeout(this.hideTimer); });
    this.element.addEventListener('pointerleave', event => {
      this.inside = false;
      if (this.zoom && this.anchor?.contains(event.relatedTarget)) return;
      this.deferHide();
    });
    this.frame.addEventListener('click', event => {
      if (this.metadata?.gridCover) return;
      if (this.open && this.zoom) {
        this.showFor(this.anchor, { pin: true });
        if (this.metadata?.galleryImage) this.element.focus({ preventScroll: true });
      } else if (!this.galleryControls.hidden && event.target === this.image) {
        if (event.timeStamp - (this.galleryGestureAt ?? -Infinity) > 350) this.toggleGalleryZoom(event);
      }
    });
    this.element.addEventListener('pointercancel', () => { if (this.zoom) this.hide(); });
    this.element.addEventListener('focusout', event => {
      if (!this.element.contains(event.relatedTarget)) this.deferHide();
    });
    this.image.addEventListener('load', () => this.position());
    this.scrollListener = () => this.position();
    this.win.addEventListener('scroll', this.scrollListener, { passive: true });
    this.pointerListener = event => {
      if (!this.open || !(this.zoom || this.titleHover) || this.pinned) return;
      const contains = element => {
        const rect = element?.getBoundingClientRect();
        return rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
      };
      if (!contains(this.metadata?.cover || this.anchor) && (this.titleHover || !contains(this.element))) {
        this.hoveredTrigger = null; this.inside = false; this.hide();
      }
    };
    this.blurListener = () => { if (this.zoom || this.titleHover) this.hide(); };
    this.win.addEventListener('pointermove', this.pointerListener, { passive: true });
    this.win.addEventListener('blur', this.blurListener);
    if (this.win.visualViewport) {
      this.win.visualViewport.addEventListener('resize', this.scrollListener, { passive: true });
      this.win.visualViewport.addEventListener('scroll', this.scrollListener, { passive: true });
    }
    if (this.win.ResizeObserver) {
      this.resize = new this.win.ResizeObserver(() => this.position());
      this.resize.observe(this.element);
    }
  }
  buildGalleryControls() {
    const app = this.app;
    this.galleryControls = app.node('div', null, 'epc-gallery-controls');
    this.galleryControls.hidden = true;
    this.galleryNavigation = app.node('div', null, 'epc-gallery-control-group');
    this.galleryIndex = app.node('span');
    this.galleryIndex.setAttribute('role', 'status');
    const previous = app.button('‹', () => this.stepGallery(-1), 'Previous image');
    const next = app.button('›', () => this.stepGallery(1), 'Next image');
    this.galleryNavigation.append(previous, this.galleryIndex, next);
    const zoom = app.node('div', null, 'epc-gallery-control-group');
    this.galleryZoomOut = app.button('−', () => this.adjustGalleryZoom(1 / 1.5), 'Zoom out');
    this.galleryZoomIn = app.button('+', () => this.adjustGalleryZoom(1.5), 'Zoom in');
    this.galleryFit = app.button('Actual size', () => this.toggleGalleryZoom());
    zoom.append(this.galleryZoomOut, this.galleryZoomIn, this.galleryFit);
    this.galleryHint = app.node('small', null, 'epc-gallery-hint');
    this.galleryHint.hidden = true;
    this.galleryControls.append(this.galleryNavigation, zoom);
    this.element.addEventListener('keydown', event => {
      if (this.galleryControls.hidden || event.isComposing || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        this.hide(true);
        return;
      }
      if (!app.settings.keyboardShortcuts || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') this.stepGallery(event.key === 'ArrowLeft' ? -1 : 1);
      else if (['+', '=', '-'].includes(event.key)) this.adjustGalleryZoom(event.key === '-' ? 1 / 1.5 : 1.5);
      else if (event.key === '0') this.setGalleryZoom(0);
      else return;
      event.preventDefault();
    });
    this.frame.addEventListener('wheel', event => {
      if (this.galleryControls.hidden || this.galleryNavigation.hidden || this.galleryScale || event.ctrlKey || event.metaKey) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      if (event.timeStamp - (this.galleryWheelAt ?? -Infinity) < 260) return;
      this.galleryWheelAt = event.timeStamp;
      this.stepGallery(delta < 0 ? -1 : 1);
    }, { passive: false });
    this.frame.addEventListener('pointerdown', event => {
      if (this.galleryControls.hidden || event.button !== 0) return;
      const pan = !!this.galleryScale && event.pointerType === 'mouse' && event.target === this.image;
      const swipe = !this.galleryScale && event.pointerType === 'touch' && !this.galleryNavigation.hidden;
      if (pan || swipe) this.galleryGesture = { id: event.pointerId, x: event.clientX, y: event.clientY,
        pan, left: this.frame.scrollLeft, top: this.frame.scrollTop, moved: false };
    });
    this.frame.addEventListener('pointermove', event => {
      const start = this.galleryGesture;
      if (!start?.pan || start.id !== event.pointerId) return;
      const dx = event.clientX - start.x, dy = event.clientY - start.y;
      if (!start.moved) {
        if (Math.hypot(dx, dy) < 5) return;
        start.moved = true;
        this.frame.setPointerCapture?.(event.pointerId);
        this.frame.setAttribute('data-ep-panning', '');
      }
      this.frame.scrollLeft = start.left - dx;
      this.frame.scrollTop = start.top - dy;
      event.preventDefault();
    });
    this.frame.addEventListener('pointerup', event => {
      const start = this.galleryGesture;
      if (!start || start.id !== event.pointerId) return;
      this.clearGalleryGesture();
      if (start.pan) {
        if (start.moved) this.galleryGestureAt = event.timeStamp;
        return;
      }
      const dx = event.clientX - start.x, dy = event.clientY - start.y;
      if (Math.abs(dx) < 45 || Math.abs(dx) <= Math.abs(dy)) return;
      this.galleryGestureAt = event.timeStamp;
      this.stepGallery(dx > 0 ? -1 : 1);
    });
    this.frame.addEventListener('pointercancel', () => this.clearGalleryGesture());
    this.frame.addEventListener('lostpointercapture', () => this.clearGalleryGesture());
    this.frame.addEventListener('pointerleave', () => {
      if (this.galleryGesture?.pan && !this.galleryGesture.moved) this.clearGalleryGesture();
    });
  }
  clearGalleryGesture() {
    const id = this.galleryGesture?.id;
    this.galleryGesture = null;
    this.frame?.removeAttribute('data-ep-panning');
    if (id !== undefined && this.frame?.hasPointerCapture?.(id)) this.frame.releasePointerCapture(id);
  }
  galleryItems() {
    const current = this.metadata?.galleryImage;
    const group = current?.closest(detailGalleryRoot);
    return group ? [...group.querySelectorAll('img')].filter(image =>
      !image.closest(`${hiddenMedia},details:not([open])`) &&
      this.bound.has(galleryTrigger(image)) && this.galleryMetadata(image)) : [];
  }
  syncGalleryControls(sameImage) {
    if (!this.galleryControls) return;
    const active = this.pinned && !!this.metadata?.galleryImage;
    this.galleryControls.hidden = !active;
    this.galleryHint.hidden = !active;
    this.element.toggleAttribute('data-ep-gallery-viewer', active);
    this.element.setAttribute('aria-label', active ? 'Image gallery' : 'Image preview');
    if (!active || !sameImage) {
      this.clearGalleryGesture();
      this.galleryScale = 0;
      this.frame.scrollLeft = this.frame.scrollTop = 0;
      this.frame.removeAttribute('data-ep-magnified');
      this.frame.removeAttribute('tabindex');
    }
    if (!active) return;
    const items = this.galleryItems();
    this.galleryNavigation.hidden = items.length < 2;
    this.galleryIndex.textContent = `${items.indexOf(this.metadata.galleryImage) + 1} of ${items.length}`;
    this.layoutGalleryZoom();
  }
  stepGallery(direction) {
    const items = this.galleryItems();
    const index = items.indexOf(this.metadata?.galleryImage);
    if (index >= 0 && items.length > 1) this.showFor(galleryTrigger(items[(index + direction + items.length) % items.length]), { pin: true });
  }
  galleryFitScale() {
    const { naturalWidth, naturalHeight } = this.image;
    return naturalWidth && naturalHeight ? Math.min(1, this.frame.clientWidth / naturalWidth,
      parseFloat(this.frame.style.maxHeight) / naturalHeight) : 0;
  }
  layoutGalleryZoom() {
    if (this.galleryControls.hidden) return;
    const ready = !this.image.hidden && !!this.image.naturalWidth;
    this.frame.toggleAttribute('data-ep-magnified', !!this.galleryScale && ready);
    if (this.galleryScale && ready) this.frame.tabIndex = 0;
    else this.frame.removeAttribute('tabindex');
    if (this.galleryScale && ready) this.frame.style.setProperty('--epc-gallery-image-width', `${this.image.naturalWidth * this.galleryScale}px`);
    else this.frame.style.removeProperty('--epc-gallery-image-width');
    this.galleryZoomIn.disabled = !ready || this.galleryScale >= 4;
    this.galleryZoomOut.disabled = !ready || !this.galleryScale;
    this.galleryFit.disabled = !ready || !this.galleryScale && this.galleryFitScale() >= 1;
    const label = this.galleryScale ? 'Fit' : 'Actual size';
    if (this.galleryFit.textContent !== label) this.galleryFit.textContent = label;
    const hint = this.galleryScale ? 'Drag or scroll to move around the image.' :
      this.galleryNavigation.hidden ? 'Click or tap to zoom.' : 'Scroll or swipe to browse.';
    if (this.galleryHint.textContent !== hint) this.galleryHint.textContent = hint;
  }
  adjustGalleryZoom(factor) {
    this.setGalleryZoom((this.galleryScale || this.galleryFitScale()) * factor);
  }
  toggleGalleryZoom(point) {
    const fit = this.galleryFitScale();
    this.setGalleryZoom(this.galleryScale ? 0 : fit < 1 ? 1 : 1.5, point);
  }
  setGalleryZoom(scale, point) {
    const fit = this.galleryFitScale();
    if (this.galleryControls.hidden || this.image.hidden || !fit) return;
    const anchor = this.galleryZoomAnchor(point);
    this.galleryScale = scale > fit + 0.001 ? Math.min(scale, 4) : 0;
    this.layoutGalleryZoom();
    if (!this.galleryScale) this.frame.scrollLeft = this.frame.scrollTop = 0;
    else this.restoreGalleryZoomAnchor(anchor);
  }
  galleryZoomAnchor(point) {
    const old = this.image.getBoundingClientRect(), box = this.frame.getBoundingClientRect();
    if (!old.width || !old.height) return null;
    const x = point?.clientX ?? box.left + this.frame.clientWidth / 2;
    const y = point?.clientY ?? box.top + this.frame.clientHeight / 2;
    return { x, y, imageX: clamp((x - old.left) / old.width, 0, 1), imageY: clamp((y - old.top) / old.height, 0, 1) };
  }
  restoreGalleryZoomAnchor(anchor) {
    if (!anchor) return;
    const now = this.image.getBoundingClientRect();
    this.frame.scrollLeft += now.left + anchor.imageX * now.width - anchor.x;
    this.frame.scrollTop += now.top + anchor.imageY * now.height - anchor.y;
  }
  clearPendingImage() {
    if (!this.pendingImage) return;
    this.pendingImage.onload = this.pendingImage.onerror = null;
    this.pendingImage.removeAttribute('src'); this.pendingImage = null; this.pendingViewStarted = null;
  }
  clearLoadStats() {
    this.app.media.pool.env.clearTimeout(this.statsTimer); this.statsTimer = null; this.statsSession = null;
    if (this.loadStats) { this.loadStats.textContent = ''; this.loadStats.hidden = true; }
  }
  setStatusText(text) {
    if (this.statusMessage.textContent !== text) this.statusMessage.textContent = text;
    this.status.hidden = !text;
  }
  updateLoadStats(entry, version, pendingView) {
    const active = pendingView || ['queued','loading','streaming','stalled','retrying','partial'].includes(entry.status);
    if (!active || this.titleHover) { this.clearLoadStats(); return; }
    if (this.statsSession?.entry !== entry || this.statsSession.pendingView !== !!pendingView) {
      this.clearLoadStats();
      const now = this.app.media.pool.env.now();
      this.statsSession = { entry, version, pendingView:!!pendingView,
        began:pendingView ? this.pendingViewStarted ?? now : entry.started ?? now };
    } else this.statsSession.version = version;
    this.refreshLoadStats();
  }
  refreshLoadStats() {
    const session = this.statsSession;
    if (!session || !this.open || session.version !== this.version) { this.clearLoadStats(); return; }
    if (this.doc.hidden) return;
    const seconds = Math.max(0, Math.floor((this.app.media.pool.env.now() - session.began) / 1000));
    const text = seconds ? ' · ' + seconds + 's' + (session.entry.attempts > 1 ? ' · try ' + session.entry.attempts : '') : '';
    if (this.loadStats.textContent !== text) this.loadStats.textContent = text;
    this.loadStats.hidden = !text;
    // One timer for the open, visible preview only. No image/host/page scans.
    if (!this.statsTimer) this.statsTimer = this.app.media.pool.env.setTimeout(() => {
      this.statsTimer = null; this.refreshLoadStats();
    }, 1000);
  }
  clearImage() {
    this.clearPendingImage();
    if (!this.fallbackImage) return;
    // Detached pool images retain their successful pixels for the next hover.
    if (this.image !== this.fallbackImage) this.image.replaceWith(this.fallbackImage);
    this.image = this.fallbackImage; this.image.removeAttribute('src'); this.image.hidden = true;
    delete this.image.dataset.epImageSource;
  }
  displayImage(image) {
    const upgradingGallery = this.image !== image && !this.galleryControls.hidden && this.galleryScale &&
      !this.image.hidden && image.naturalWidth && image.naturalHeight;
    const previousFit = upgradingGallery && this.galleryFitScale();
    const anchor = previousFit ? this.galleryZoomAnchor() : null;
    image.alt = ''; image.draggable = false; image.hidden = false;
    if (this.image !== image) this.image.replaceWith(image);
    this.image = image;
    if (previousFit) {
      const fit = this.galleryFitScale();
      if (fit) {
        const scale = Math.min(4, fit * this.galleryScale / previousFit);
        this.galleryScale = scale > fit + 0.001 ? scale : 0;
        this.clearGalleryGesture();
        this.layoutGalleryZoom();
        this.restoreGalleryZoomAnchor(anchor);
      }
    }
  }
  displayLoaded(entry, version, update) {
    const displayURL=entry.displayURL||entry.actualURL;
    if (!this.image.hidden && this.image.getAttribute('src') === displayURL) return true;
    if (entry.image instanceof this.win.HTMLImageElement && !entry.target) {
      // The scheduler already loaded this node: moving it avoids another URL
      // assignment/transfer, including on hosts that disallow HTTP caching.
      this.clearPendingImage(); entry.image.dataset.epImageSource=entry.actualURL;this.displayImage(entry.image); return true;
    }
    if (!(entry.image instanceof this.win.HTMLImageElement)) {
      // Injectable image adapters represent completed pixels in model tests.
      this.fallbackImage.src = displayURL;this.fallbackImage.dataset.epImageSource=entry.actualURL; this.displayImage(this.fallbackImage); return true;
    }
    // A shared native/inline target belongs to the page. Never move it out of
    // its original position, and keep our current image until its view loads.
    if (this.pendingImage?.getAttribute('src') === displayURL) return false;
    this.clearPendingImage();
    const view = this.app.node('img'); this.pendingImage = view;
    this.pendingViewStarted = this.app.media.pool.env.now();
    view.decoding = 'async';
    view.onload = () => {
      if (!this.open || version !== this.version || this.pendingImage !== view) return;
      if (!view.naturalWidth) { view.onerror(); return; }
      view.onload = view.onerror = null; this.pendingImage = null;
      this.displayImage(view); update(entry);
    };
    view.onerror = () => {
      if (!this.open || version !== this.version || this.pendingImage !== view) return;
      this.clearPendingImage(); this.element.dataset.state = 'failed';
      this.clearLoadStats(); this.setStatusText('Larger image unavailable. Keeping the current preview.'); this.position();
    };
    view.dataset.epImageSource=entry.actualURL;view.src = displayURL; return false;
  }
  titleOf(link) {
    const clone = link.cloneNode(true);
    for (const annotation of clone.querySelectorAll('color,.nseHiddenTitle,.nseWhitelistedTitle,.nseHardPassTitle')) annotation.remove();
    return clone.textContent.replace(/\s+/g, ' ').trim().slice(0, 400);
  }
  scan(root) {
    if (!this.element) return;
    if (this.app.settings.enabled && this.app.detailLayout?.torrentID) {
      const gallery = root.matches?.(galleryImageSelector) ? [root] : root.querySelectorAll(galleryImageSelector);
      for (const image of gallery) {
        this.bind(galleryTrigger(image), { galleryImage: image });
      }
    }
    const links = root.matches?.('a[onmouseover*="overlib"]') ? [root] :
      Array.from(root.querySelectorAll?.('a[onmouseover*="overlib"],a[data-ep-overlay]') || []);
    const parentRow = root.closest?.('tr.torrent');
    if (parentRow) links.push(...parentRow.querySelectorAll('a[onmouseover*="overlib"],a[data-ep-overlay]'));
    for (const link of links) {
      if (this.bound.has(link)) continue;
      const name = link.dataset.epOverlay || link.getAttribute('onmouseover')?.match(/\boverlay\d+/)?.[0];
      const def = this.app.media.definitions.get(name);
      if (def) { link.dataset.epOverlay = name; this.bind(link, { ...def, title: this.titleOf(link), href: link.href }); }
    }
  }
  bind(link, metadata, clickOnly = false) {
    if (metadata.cover && this.open && this.anchor === link && this.metadata?.src !== metadata.src) this.hide(true);
    if (this.bound.has(link)) {
      if (metadata.cover) this.bound.get(link).metadata = metadata;
      return;
    }
    clickOnly ||= !this.app.settings.previews;
    const item = { metadata, thumbnail: link.matches('.epc-thumb-button') || !!(metadata.cover || metadata.galleryImage),
      over: link.getAttribute('onmouseover'), out: link.getAttribute('onmouseout') };
    const enter = event => {
      if (event.type === 'pointerenter' && this.open && this.zoom && this.anchor !== link) {
        const rect = this.element.getBoundingClientRect();
        // A transient enlargement overlaps neighboring cards. Their underlying
        // link must not steal the hover while the pointer moves onto its image.
        if (event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) return;
      }
      this.win.clearTimeout(this.hideTimer);
      if (this.dismissed === link || this.pinned) return;
      if (event.pointerType === 'touch') return;
      // A mouse click focuses the button before click. Keep the enlargement
      // stable until the click pins it; keyboard focus still offers controls.
      if (event.type === 'focus' && this.zoom && this.hoveredTrigger === link) return;
      this.hoveredTrigger = event.type === 'pointerenter' ? link : null;
      this.point = event.type === 'focus' ? null : { x: event.clientX, y: event.clientY };
      this.win.clearTimeout(this.showTimer);
      this.showTimer = this.win.setTimeout(() => this.showFor(link, { keyboard: event.type === 'focus' }),
        item.thumbnail || event.type === 'focus' ? 0 : this.app.settings.hoverDelay);
    };
    const leave = event => {
      this.win.clearTimeout(this.showTimer);
      if (this.dismissed === link) this.dismissed = null;
      if (event.type === 'blur' && this.zoom && (this.hoveredTrigger === link || this.inside)) return;
      if (this.hoveredTrigger === link) {
        this.hoveredTrigger = null;
        if (this.element) this.element.style.pointerEvents = '';
      }
      if (this.open && this.titleHover && this.anchor === link && ['pointerleave', 'pointercancel'].includes(event.type)) {
        this.inside = false; this.hide(); return;
      }
      if (this.open && this.zoom && this.anchor === link && ['pointerleave', 'pointercancel'].includes(event.type)) {
        const pin = metadata.gridCover && event.relatedTarget?.closest?.('.epc-grid-cover-pin');
        if (pin && pin.parentElement === link.parentElement) { this.hide(); return; }
        const rect = this.element.getBoundingClientRect();
        // The enlarged image overlaps its trigger. On leaving the small image,
        // it can receive the pointer and be clicked without blocking the trigger.
        const onImage = event.type !== 'pointercancel' && (this.element.contains(event.relatedTarget) ||
          event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom);
        this.inside = onImage;
        if (!onImage) this.hide();
        return;
      }
      this.deferHide();
    };
    item.events = [];
    if (!clickOnly) {
      item.events.push(['pointerenter', enter], ['pointerleave', leave], ['pointercancel', leave]);
      if (!item.thumbnail) {
        item.events.push(['contextmenu', () => {
          if (this.hoveredTrigger === link) { this.win.clearTimeout(this.showTimer); this.hoveredTrigger = null; }
          if (this.titleHover && this.anchor === link) this.hide();
        }]);
      } else if (!metadata.gridCover) item.events.push(['focus', enter], ['blur', leave]);
    }
    if (metadata.gridCover) item.events.push(['contextmenu', event => this.gridPinMenu(event, link)]);
    if (metadata.galleryImage) {
      const enlarge = event => {
        if (event.defaultPrevented || event.button || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey ||
            !this.app.settings.enabled || !this.galleryMetadata(metadata.galleryImage)) return;
        event.preventDefault(); event.stopImmediatePropagation();
        this.showFor(link, { pin: true });
        if (this.pinned && this.anchor === link) this.element.focus({ preventScroll: true });
      };
      item.events.push(['click', enlarge, true]);
      if (link === metadata.galleryImage && !link.closest('a[href]')) {
        item.galleryAttributes = ['tabindex', 'role', 'aria-label'].map(name => [name, link.getAttribute(name)]);
        link.tabIndex = 0;
        link.setAttribute('role', 'button');
        if (!link.alt && !link.hasAttribute('aria-label')) link.setAttribute('aria-label', 'Enlarge image');
        item.events.push(['keydown', event => { if (event.key === 'Enter' || event.key === ' ') enlarge(event); }]);
      }
    }
    for (const [event, listener, capture] of item.events) link.addEventListener(event, listener, capture);
    link.removeAttribute('onmouseover'); link.removeAttribute('onmouseout');
    this.bound.set(link, item);
  }
  gridPinMenu(event, link) {
    if (event.defaultPrevented || event.button !== 2 || event.shiftKey || !link) return;
    event.preventDefault();
    if (this.pinned && this.anchor === link) this.hide(true);
    else this.showFor(link, { pin: true });
  }
  syncImageLink(href, title) {
    const link = this.imageLink;
    if (href) {
      link.href = href;
      link.setAttribute('aria-label', 'Open torrent: ' + title);
      link.tabIndex = this.zoom ? -1 : 0;
      if (link.parentElement !== this.frame) {
        this.frame.append(link);
        link.append(this.image);
      }
    } else if (link.parentElement === this.frame) link.replaceWith(this.image);
  }
  galleryMetadata(image) {
    const base = this.win.location.href;
    const src = safeImageURL(image.currentSrc || image.getAttribute('src'), base) ||
      this.app.media.records.get(image)?.source || safeImageURL(image.getAttribute('data-src') || image.getAttribute('data-lazy-src'), base);
    if (!src) return null;
    const linked = detailImageLink(image);
    const alt = image.alt.trim();
    const title = /^(?:https?:)?\/\//i.test(alt) ? '' : alt.slice(0, 400);
    return { galleryImage: image, src, original: fullSizeURL(linked || src), title };
  }
  showFor(link, options = {}) {
    const retainedPin = this.pinned && options.pin === true && this.anchor === link && this.metadata;
    const item = this.bound.get(link) || (retainedPin ? { metadata: this.metadata,
      thumbnail: link.matches('.epc-thumb-button') || !!(this.metadata.cover || this.metadata.galleryImage) } : null);
    if (!item || !this.app.settings.enabled || !this.app.settings.previews && !options.pin || !retainedPin && (!link.isConnected ||
        link.closest(hiddenMedia))) return;
    if (this.pinned && options.pin === undefined && !options.force) return;
    const galleryImage = item.metadata.galleryImage;
    const metadata = galleryImage ? this.galleryMetadata(galleryImage) || (retainedPin && this.metadata) : item.metadata;
    if (!metadata) return;
    this.win.clearTimeout(this.showTimer); this.win.clearTimeout(this.hideTimer);
    // hide() clears the displayed image. Remembering the previous item does not
    // mean its pixels are still visible when a new hover session starts.
    const previousGalleryImage = this.open && this.metadata?.galleryImage;
    const same = this.open && this.metadata?.src === metadata.src &&
      (!galleryImage || previousGalleryImage === galleryImage && this.metadata.original === metadata.original);
    const sameGalleryImage = this.pinned && this.metadata?.galleryImage === galleryImage;
    if (!same) this.clearLoadStats();
    const previousUnsubscribe = this.unsubscribe; this.unsubscribe = null;
    this.anchor = link; this.metadata = metadata;
    this.pinned = options.pin ?? this.pinned; this.open = true; const version = ++this.version;
    this.zoom = item.thumbnail && !this.pinned && !options.keyboard;
    const titleHover = this.titleHover = !item.thumbnail && !this.pinned && !options.keyboard;
    this.element.dataset.mode = this.zoom ? 'zoom' : titleHover ? 'tooltip' : 'controls';
    this.element.toggleAttribute('data-ep-gallery-preview', !!galleryImage);
    this.element.setAttribute('role', this.zoom && !metadata.gridCover || titleHover ? 'tooltip' : 'dialog');
    this.heading.hidden = this.actions.hidden = this.zoom || titleHover;
    this.summary.hidden = this.zoom || !!galleryImage && !metadata.summary;
    this.element.style.pointerEvents = titleHover || !this.pinned && this.hoveredTrigger === link ? 'none' : '';
    this.element.hidden = false;
    this.title.textContent = metadata.title || (galleryImage && this.pinned ? 'Image gallery' : 'Image preview');
    this.title.title = galleryImage ? metadata.title : '';
    this.summary.textContent = metadata.summary || '';
    this.syncGalleryControls(sameGalleryImage);
    if (previousGalleryImage && previousGalleryImage !== galleryImage) this.app.detailLayout?.separateOtherImage(previousGalleryImage);
    this.syncShortcutLabels();
    this.pinButton.setAttribute('aria-pressed', String(this.pinned));
    this.clearPendingImage();
    if (!same) { this.clearImage(); this.setStatusText('Waiting for image…'); }
    const href = metadata.href && new URL(metadata.href, this.win.location.href);
    this.details.hidden = !href || href.origin !== this.win.location.origin || href.searchParams.get('action') === 'download';
    if (!this.details.hidden) this.details.href = href.href;
    this.syncImageLink(metadata.gridCover && !this.details.hidden ? href.href : '', metadata.title);
    const source = galleryImage ? (this.pinned ? metadata.original : metadata.src) :
      (this.pinned || this.zoom ? fullSizeURL(metadata.src) : metadata.src);
    // If the same image already has a usable inline thumbnail, keep it visible
    // while its larger form loads. Never show a previous torrent's picture.
    const row = link.closest('tr.torrent');
    const thumbnail = row ? this.app.media.thumbnails.get(row) : metadata.cover && this.app.media.records.get(metadata.cover);
    const pageSource = galleryImage?.currentSrc || (galleryImage?.hasAttribute('src') ? galleryImage.src : '');
    if (galleryImage?.naturalWidth && pageSource) {
      if (!same || !this.pinned && !options.force && source === metadata.src) {
        this.displayImage(this.fallbackImage);
        if (this.image.getAttribute('src') !== pageSource) this.image.src = pageSource;
        this.image.dataset.epImageSource = metadata.src;
      }
      if (!options.force && source === metadata.src) {
        previousUnsubscribe?.(); this.renderEntry = this.progressEntry = null;
        this.clearLoadStats(); this.setStatusText(''); this.element.dataset.state = 'ready';
        this.position(); this.app.scheduleHealth(); return;
      }
    } else if (!same && thumbnail?.image.naturalWidth && fullSizeURL(thumbnail.source) === fullSizeURL(metadata.src)) {
      this.image.src = thumbnail.image.src; this.image.hidden = false;
      this.image.dataset.epImageSource=thumbnail.image.dataset.epImageSource||thumbnail.image.src;
    }
    const readyThumbnail = thumbnail?.lastEntry && ['ready', 'partial'].includes(thumbnail.lastEntry.status);
    if (titleHover && readyThumbnail && !options.force) this.app.media.pool.recordMemoryHit(thumbnail.lastEntry);
    const smallTitle = titleHover && row && (thumbnail?.lastEntry?.strictCandidates ||
      row.closest('.epc-result-grid') || this.app.media.listCoverAutoplay(row));
    const requestOptions = titleHover ? this.app.media.thumbnailOptions(source, null, smallTitle ? 'small-only' : undefined) : {
      lane: 'large', keepAlive: true,
      cacheMode: thumbnail?.image.naturalWidth && !/\.gif(?:\?|$)/i.test(source) ? 'network' : 'lookup',
      candidates: Array.from(new Set([source, metadata.src]))
    };
    const entry = titleHover && readyThumbnail && !options.force ? thumbnail.lastEntry : requestOptions &&
      this.app.media.pool.request(smallTitle ? requestOptions.candidates[0] : source, {
      ...requestOptions, priority: 100, force: !!options.force,
      eligible: () => this.open && version === this.version,
      priorityFor: () => this.open && version === this.version ? 100 : 0,
      fresh: !!options.force });
    if (!entry) {
      previousUnsubscribe?.();
      this.progressEntry = null; this.element.dataset.state = 'failed'; this.app.scheduleHealth();
      this.clearLoadStats(); this.setStatusText(requestOptions ? 'Retry limit reached. Try again after a short pause.' : 'Thumbnail unavailable');
      this.position(); return;
    }
    const update = current => {
      if (!this.open || version !== this.version) return;
      this.progressEntry = current;
      const visible = !this.image.hidden && this.image.hasAttribute('src');
      // A first frame may be useful when no image exists. It must not replace
      // a working thumbnail until the larger request has actually succeeded.
      const usable = current.image?.naturalWidth && ['streaming', 'partial', 'ready'].includes(current.status);
      const pendingView = usable && (!visible || current.status === 'ready') && !this.displayLoaded(current, version, update);
      const thumbnailVisible = !this.image.hidden && this.image.hasAttribute('src') &&
        canonicalImageURL(this.image.dataset.epImageSource||this.image.src) !== canonicalImageURL(source);
      const larger = !titleHover && thumbnailVisible ? {
        queued: 'Waiting to load larger image…', loading: 'Loading larger image…',
        streaming: 'Loading larger image… Showing thumbnail.',
        stalled: 'Larger image is taking longer. Showing thumbnail.',
        retrying: 'Retrying larger image… Showing thumbnail.',
        partial: 'Larger image has not finished loading. Showing thumbnail.',
        failed: 'Larger image unavailable. Showing thumbnail.',
        ready: 'Larger image unavailable. Showing thumbnail.'
      } : {};
      let message = ({
        queued: 'Waiting for a loading slot…', loading: 'Loading image…',
        streaming: 'Preview available; the full image is still loading.',
        stalled: 'Still waiting for the image host. You can retry or keep waiting.',
        retrying: 'Retrying image…', failed: this.app.media.pendingRecovery(metadata.src) ?
          'Image temporarily unavailable. Retrying automatically.' : 'The image is currently unavailable.',
        partial: 'The image is partly available. Retry if it looks incomplete.', ready: '', ...larger
      })[current.status] || '';
      if (pendingView) message = thumbnailVisible ? 'Loading larger image…' : 'Loading image…';
      this.setStatusText(message); this.updateLoadStats(current, version, pendingView);
      this.element.dataset.state = pendingView ? 'loading' : current.status; this.position(); this.app.scheduleHealth();
    };
    this.unsubscribe = this.app.media.pool.subscribe(entry, update);
    this.renderEntry = update;
    previousUnsubscribe?.();
    this.position();
  }
  deferHide() {
    this.win.clearTimeout(this.hideTimer);
    if ((this.zoom || this.titleHover) && !this.pinned) {
      if (!this.inside && this.hoveredTrigger !== this.anchor) this.hide();
      return;
    }
    this.hideTimer = this.win.setTimeout(() => {
      if (!this.pinned && !this.inside && this.doc.activeElement !== this.anchor &&
          !this.element.contains(this.doc.activeElement)) this.hide();
    }, this.app.settings.hideDelay);
  }
  acceptRecovered(entry) {
    if (!this.open || !this.metadata || this.element.dataset.state !== 'failed' || !entry.image?.naturalWidth) return;
    if (fullSizeURL(entry.url) !== fullSizeURL(this.metadata.src)) return;
    const previous = this.unsubscribe;
    this.unsubscribe = this.app.media.pool.subscribe(entry, this.renderEntry);
    previous?.();
    if (/\.(?:th|md)\.[^/.?]+(?:\?|$)/i.test(entry.actualURL)) this.setStatusText('Thumbnail available; the full image is unavailable.');
  }
  hide(force = false) {
    if (this.pinned && !force) return;
    const galleryImage = this.open && this.metadata?.galleryImage;
    this.clearLoadStats();
    this.win.clearTimeout(this.showTimer); this.win.clearTimeout(this.hideTimer);
    if (force) this.dismissed = this.anchor;
    const restoreFocus = force && this.element?.contains(this.doc.activeElement);
    this.clearImage();
    this.unsubscribe?.(); this.unsubscribe = null; this.renderEntry = null; this.version++;
    this.progressEntry = null; this.app.scheduleHealth();
    this.open = false; this.pinned = false; this.inside = false; this.zoom = false; this.titleHover = false;
    this.galleryGestureAt = this.galleryWheelAt = undefined;
    this.syncGalleryControls(false);
    if (this.element) this.element.hidden = true;
    if (galleryImage) this.app.detailLayout?.separateOtherImage(galleryImage);
    if (restoreFocus) {
      const summary = this.anchor?.closest('details:not([open])')?.querySelector(':scope > summary');
      (summary || this.anchor)?.focus({ preventScroll: true });
    }
    if (!this.anchor?.isConnected) { this.anchor = null; this.metadata = null; this.dismissed = null; }
    this.app.media.pool.trim();
  }
  syncShortcutLabels() {
    const shortcuts = this.app.settings.keyboardShortcuts;
    const pin = (this.pinned ? 'Unpin' : 'Pin') + (shortcuts ? ' (P)' : '');
    const retry = shortcuts ? 'Retry (R)' : 'Retry';
    if (this.pinButton.textContent !== pin) this.pinButton.textContent = pin;
    if (this.retryButton.textContent !== retry) this.retryButton.textContent = retry;
  }
  pin() {
    if (!this.anchor) return;
    if (this.pinned && (this.metadata?.gridCover || !this.anchor.isConnected ||
        this.anchor.closest('.hidden:not(.epc-revealed),[hidden],.epc-filter-hidden,.epc-version-hidden'))) { this.hide(true); return; }
    this.pinned = !this.pinned; this.showFor(this.anchor, { pin: this.pinned });
  }
  retry() { if (this.anchor) this.showFor(this.anchor, { force: true, pin: this.pinned }); }
  position() {
    if (!this.open || this.positionPending || !this.element) return;
    this.positionPending = true;
    this.win.requestAnimationFrame(() => {
      this.positionPending = false; if (!this.open) return;
      const viewport = this.win.visualViewport;
      const width = viewport?.width || this.win.innerWidth, height = viewport?.height || this.win.innerHeight;
      const offsetX = viewport?.offsetLeft || 0, offsetY = viewport?.offsetTop || 0, pad = 12;
      const gallery = this.metadata?.galleryImage, preferred = this.app.settings.previewWidth;
      const anchor = (this.metadata?.cover || this.anchor)?.getBoundingClientRect();
      const gridHover = this.zoom && this.metadata?.gridCover && anchor?.width > 0;
      const desiredWidth = gridHover ? Math.max(preferred, anchor.width * 1.18) :
        gallery ? (this.pinned ? Math.max(760, preferred * 1.5) : Math.min(preferred, width * .65)) :
        (this.pinned ? Math.max(600, preferred) : this.titleHover ? Math.min(350, preferred) : preferred);
      const popupWidth = Math.max(180, Math.min(desiredWidth, width - pad * 2));
      if (gridHover && popupWidth < anchor.width * 1.12) { this.hide(); return; }
      const popupHeight = Math.max(120, height - pad * 2);
      const style = this.element.style;
      const assignments = { width: popupWidth + 'px', maxHeight: popupHeight + 'px' };
      for (const [key, value] of Object.entries(assignments)) if (style[key] !== value) style[key] = value;
      const galleryChrome = gallery && this.pinned ? this.heading.offsetHeight + this.galleryControls.offsetHeight +
        this.galleryHint.offsetHeight + this.actions.offsetHeight + (this.status.hidden ? 0 : this.status.offsetHeight + 16) + 48 : 0;
      const imageSpace = gallery ? (this.pinned ? popupHeight - galleryChrome : Math.min(height * .56, popupHeight - 50)) :
        popupHeight - (this.zoom ? this.status.textContent ? 60 : 14 : this.titleHover ? 130 : 190);
      const frameHeight = Math.max(60, imageSpace) + 'px';
      if (this.frame.style.maxHeight !== frameHeight) this.frame.style.maxHeight = frameHeight;
      this.layoutGalleryZoom();
      const rect = this.element.getBoundingClientRect();
      let left = this.pinned ? offsetX + (width - rect.width) / 2 :
        this.zoom ? (anchor?.left ?? pad) - 6 : this.point?.x + 12 || anchor?.right + 10 || pad;
      let top = this.pinned ? offsetY + pad :
        this.zoom ? (anchor?.top ?? pad) - 6 : this.point?.y + 12 || anchor?.bottom + 10 || pad;
      if (gridHover) {
        const leftSpace = anchor.left - offsetX - pad, rightSpace = offsetX + width - pad - anchor.right;
        if (rect.width <= Math.max(leftSpace, rightSpace)) left = rightSpace >= leftSpace ? anchor.right : anchor.left - rect.width;
        else if (rect.height <= anchor.bottom - offsetY - pad) top = anchor.bottom - rect.height;
        else { this.hide(); return; }
      } else if (!this.zoom && top + rect.height > offsetY + height - pad && anchor) top = anchor.top - rect.height - pad;
      left = Math.max(offsetX + pad, Math.min(left, offsetX + width - rect.width - pad));
      top = Math.max(offsetY + pad, Math.min(top, offsetY + height - rect.height - pad));
      if (style.left !== left + 'px') style.left = left + 'px';
      if (style.top !== top + 'px') style.top = top + 'px';
    });
  }
  forget(root) {
    for (const link of [root, ...root.querySelectorAll('a,button,img')]) {
      if (!link.isConnected) this.unbind(link);
    }
    if (this.open && !this.pinned && !this.anchor?.isConnected) this.hide();
    if (!this.open && this.anchor && !this.anchor.isConnected) { this.anchor = null; this.metadata = null; this.dismissed = null; this.renderEntry = null; }
  }
  unbindGallery(root) {
    for (const [link, item] of this.bound) {
      if (item.metadata.galleryImage && root.contains(item.metadata.galleryImage)) this.unbind(link);
    }
  }
  unbind(link) {
    const item = this.bound.get(link); if (!item) return;
    for (const [event, listener, capture] of item.events) link.removeEventListener(event, listener, capture);
    for (const [name, value] of item.galleryAttributes || []) {
      if (value === null) link.removeAttribute(name); else link.setAttribute(name, value);
    }
    if (item.over !== null) link.setAttribute('onmouseover', item.over);
    if (item.out !== null) link.setAttribute('onmouseout', item.out);
    this.bound.delete(link);
    if (item.metadata.galleryImage && this.hoveredTrigger === link) {
      this.win.clearTimeout(this.showTimer); this.hoveredTrigger = null;
    }
    if (this.open && this.anchor === link && (!this.pinned || item.metadata.galleryImage)) this.hide(!!item.metadata.galleryImage);
  }
  dispose() {
    this.hide(true); this.resize?.disconnect(); this.win.removeEventListener('scroll', this.scrollListener);
    this.doc.removeEventListener('visibilitychange', this.statsVisibility);
    this.win.removeEventListener('pointermove', this.pointerListener); this.win.removeEventListener('blur', this.blurListener);
    if (this.win.visualViewport) {
      this.win.visualViewport.removeEventListener('resize', this.scrollListener);
      this.win.visualViewport.removeEventListener('scroll', this.scrollListener);
    }
    for (const link of this.bound.keys()) this.unbind(link);
    this.element?.remove();
  }
}

export function createApp(win, storage, options = {}) {
  return new CompanionApp(win, storage, options);
}
