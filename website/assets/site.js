/* hmharness site - what every page does (website/assets/site.js). No dependency.
   - the theme: follows the system, switched by the button in the bar, remembered
   - a copy button on every command and every code block, with a spoken "copied"
   - the navigation bar: a row on a wide screen, a panel behind a button on a phone
   - a table of contents on the pages that ask for one (data-toc), following the scroll
   - tabs (role="tablist"), icons (data-icon), a back-to-top button on long pages
   A page adds what is its own (the homepage: language, downloads, the generator)
   and calls HmhSite.copyText / HmhSite.flash. Nothing here is needed to read a
   page: without JavaScript every word and every link is still there. */
(function () {
  'use strict';
  var doc = document, root = doc.documentElement;
  root.classList.add('js');
  var NS = 'http://www.w3.org/2000/svg';
  var each = function (nodes, fn) { Array.prototype.forEach.call(nodes, fn); };

  /* ---- words of the shared parts, in the language of the page ---- */
  var STR = {
    zh: { copy: '复制', copied: '已复制', copyFail: '复制失败，请手动选择', menu: '菜单', close: '关闭', toTop: '回到顶部', toc: '本页目录', toLight: '切换到浅色', toDark: '切换到深色' },
    en: { copy: 'Copy', copied: 'Copied', copyFail: 'Could not copy - select the text instead', menu: 'Menu', close: 'Close', toTop: 'Back to top', toc: 'On this page', toLight: 'Switch to the light theme', toDark: 'Switch to the dark theme' },
  };
  function T() { return STR[(root.lang || 'zh').toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en']; }

  /* ---- icons: drawn here, 24 by 24, a line of 1.75 - the weight the desktop app uses ---- */
  var ICONS = {
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    'arrow-up': '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v5h5"/>',
    code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
    zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
    box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/>',
    'badge-check': '<path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"/><path d="m9 12 2 2 4-4"/>',
    layers: '<path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="m3 12.5 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
    monitor: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
    refresh: '<path d="M21 12a9 9 0 0 0-15.5-6.2L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 15.5 6.2L21 16"/><path d="M21 21v-5h-5"/>',
    plug: '<path d="M12 22v-5"/><path d="M9 8V2M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
    radar: '<path d="M19.07 4.93A10 10 0 1 0 21.31 8.35"/><path d="M16.24 7.76A6 6 0 1 0 17.99 11.66"/><circle cx="12" cy="12" r="1.6"/><path d="m13.2 10.8 6-6"/>',
    terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1 1 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18Z"/>',
    gauge: '<path d="M12 14l4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    network: '<circle cx="12" cy="5" r="2"/><circle cx="12" cy="13" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="19" r="2"/><path d="M12 7v4M10.3 14.1 6.7 17.6M13.7 14.1l3.6 3.5"/>',
    gamepad: '<rect x="2.5" y="6.75" width="19" height="10.5" rx="5.25"/><path d="M7.5 10.5v3.5M5.75 12.25h3.5"/><circle cx="15.5" cy="11" r="0.9"/><circle cx="18" cy="13.5" r="0.9"/>',
    shuffle: '<path d="M3 7h3.5c1.2 0 2.3.5 3 1.5l5 7c.7 1 1.8 1.5 3 1.5H21"/><path d="m18 14 3 3-3 3"/><path d="M3 17h3.5c1.2 0 2.3-.5 3-1.5l.9-1.3"/><path d="m13.6 9.8.9-1.3c.7-1 1.8-1.5 3-1.5H21"/><path d="m18 4 3 3-3 3"/>',
    database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/><path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    smartphone: '<rect x="5" y="2" width="14" height="20" rx="3"/><path d="M12 18h.01"/>',
    sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="M5 17l.7 1.8 1.8.7-1.8.7L5 22l-.7-1.8-1.8-.7 1.8-.7L5 17Z"/>',
    route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    'eye-off': '<path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 8 10 8a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3.5 8 10 8a9.74 9.74 0 0 0 5.39-1.61"/><path d="m2 2 20 20"/><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/>',
  };
  var byMarkup = {};
  for (var name in ICONS) byMarkup[ICONS[name]] = name;
  function iconNode(name) {
    var s = doc.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.75');
    s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    s.classList.add('icon'); s.innerHTML = ICONS[name] || '';
    return s;
  }
  /* <i data-icon="copy" class="…"> becomes the drawing; the classes stay on it */
  function mountIcons(scope) {
    each((scope || doc).querySelectorAll('i[data-icon]'), function (ph) {
      var svg = iconNode(ph.dataset.icon);
      each(ph.classList, function (c) { svg.classList.add(c); });
      ph.replaceWith(svg);
    });
  }
  /** the name of the icon a button shows now, or '' */
  function iconOf(btn) {
    var s = btn && btn.querySelector('svg.icon');
    return s ? (byMarkup[s.innerHTML] || '') : '';
  }
  /** put another icon in the button's icon slot; returns the name that was there */
  function swapIcon(btn, name) {
    var now = btn.querySelector('svg.icon'), was = iconOf(btn);
    if (!now) return was;
    var next = iconNode(name);
    each(now.classList, function (c) { if (c !== 'icon') next.classList.add(c); });
    now.replaceWith(next);
    return was;
  }

  /* ---- spoken messages: one line, read out when it changes ---- */
  var live = doc.createElement('div');
  live.className = 'visually-hidden'; live.setAttribute('aria-live', 'polite');
  function say(text) { live.textContent = ''; setTimeout(function () { live.textContent = text; }, 30); }

  /* ---- copying ---- */
  function copyText(text) {
    return new Promise(function (resolve) {
      var fallback = function () {
        var ta = doc.createElement('textarea'), ok = false, was = doc.activeElement;
        ta.value = text; ta.setAttribute('readonly', ''); ta.tabIndex = -1;
        ta.style.cssText = 'position:fixed;top:-1000px;left:-1000px;opacity:0';
        doc.body.appendChild(ta); ta.select();
        try { ok = doc.execCommand('copy'); } catch (e) { ok = false; }
        doc.body.removeChild(ta);
        if (was && was.focus) was.focus({ preventScroll: true });
        resolve(ok);
      };
      if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) navigator.clipboard.writeText(text).then(function () { resolve(true); }, fallback);
      else fallback();
    });
  }
  /* the button says what happened for a moment, then goes back to its own word
     (a button of the page keeps the word it was written with) */
  function flash(btn, ok, doneText, failText) {
    var label = btn.querySelector('.label');
    if (label && !btn.dataset.label) btn.dataset.label = label.textContent;
    var back = btn.dataset.label || T().copy;
    var done = ok ? (doneText || T().copied) : (failText || T().copyFail);
    clearTimeout(btn._hmhTimer);
    btn.dataset.state = ok ? 'done' : 'fail';
    if (label) label.textContent = done;
    say(done);
    btn._hmhTimer = setTimeout(function () {
      btn.dataset.state = '';
      if (label) label.textContent = back;
      if (btn.dataset.hmhIcon) swapIcon(btn, btn.dataset.hmhIcon);
    }, 1800);
  }
  /** one click on `btn` copies what `textOf()` gives and says so */
  function onCopy(btn, textOf, doneText) {
    btn.addEventListener('click', function () {
      copyText(textOf()).then(function (ok) {
        var now = iconOf(btn);
        if (ok && now && now !== 'check') { btn.dataset.hmhIcon = now; swapIcon(btn, 'check'); }
        flash(btn, ok, doneText);
      });
    });
  }
  /** a copy button of the shared script: its idle word follows the language (hmCopy marks it) */
  function copyButton(textOf) {
    var b = doc.createElement('button');
    b.type = 'button'; b.className = 'copy'; b.dataset.hmCopy = '1';
    b.appendChild(iconNode('copy'));
    var l = doc.createElement('span'); l.className = 'label'; l.textContent = T().copy; b.appendChild(l);
    onCopy(b, textOf);
    return b;
  }

  function wireCopy() {
    /* every code block gets a bar with a copy button; the block itself is not touched */
    each(doc.querySelectorAll('main pre, .site-foot pre'), function (pre) {
      if (pre.closest('.cmd') || pre.closest('.codebox')) return;
      var box = doc.createElement('div'); box.className = 'codebox';
      pre.parentNode.insertBefore(box, pre);
      var bar = doc.createElement('div'); bar.className = 'codebar';
      var label = doc.createElement('span');
      label.textContent = pre.dataset.lang || pre.getAttribute('aria-label') || '';
      bar.appendChild(label);
      bar.appendChild(copyButton(function () { return pre.textContent.replace(/\s+$/, ''); }));
      box.appendChild(bar); box.appendChild(pre);
    });
    /* a command on one line: the button is in the page, it copies the code next to it */
    each(doc.querySelectorAll('.cmd'), function (cmd) {
      var b = cmd.querySelector('.copy'), code = cmd.querySelector('code');
      if (!b || !code || b._hmhWired) return;
      b._hmhWired = true;
      // a command in a page is the shared word "copy" unless the page wrote another
      if (!b.dataset.label) b.dataset.hmCopy = '1';
      if (!b.querySelector('.label')) { var l = doc.createElement('span'); l.className = 'label'; l.textContent = T().copy; b.appendChild(l); }
      onCopy(b, function () { return code.textContent; });
    });
    /* anything else that carries the text to copy: data-copy="…" (data-done="…" is its "copied" word) */
    each(doc.querySelectorAll('[data-copy]'), function (el) {
      if (el._hmhWired || el.classList.contains('copy')) return;
      el._hmhWired = true;
      el.addEventListener('click', function (e) { e.preventDefault(); });
      onCopy(el, function () { return el.dataset.copy; }, el.dataset.done);
    });
  }

  /* ---- theme ---- */
  function themeName() { return root.dataset.theme === 'light' ? 'light' : 'dark'; }
  function syncThemeButtons() {
    var dark = themeName() === 'dark';
    each(doc.querySelectorAll('[data-theme-toggle]'), function (b) {
      swapIcon(b, dark ? 'sun' : 'moon');
      var text = dark ? T().toLight : T().toDark;
      b.setAttribute('aria-label', text); b.title = text;
    });
    var meta = doc.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#070F1E' : '#F5F8FC';
  }
  doc.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-theme-toggle]');
    if (!b) return;
    var next = themeName() === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem('hmh-theme', next); } catch (err) { /* kept for this page only */ }
    syncThemeButtons();
  });

  /* ---- the navigation bar on a phone ---- */
  function wireNav() {
    var head = doc.querySelector('.site-head'), toggle = head && head.querySelector('.nav-toggle');
    if (!toggle) return;
    function setOpen(open) {
      if (open) head.setAttribute('data-open', ''); else head.removeAttribute('data-open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      toggle.setAttribute('aria-label', open ? T().close : T().menu);
    }
    toggle.addEventListener('click', function () { setOpen(!head.hasAttribute('data-open')); });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && head.hasAttribute('data-open')) { setOpen(false); toggle.focus(); } });
    doc.addEventListener('click', function (e) { if (head.hasAttribute('data-open') && !head.contains(e.target)) setOpen(false); });
    each(head.querySelectorAll('.nav-menu a'), function (a) { a.addEventListener('click', function () { setOpen(false); }); });
    setOpen(false);
  }

  /* the link that leads to the page that is open says so (the pages carry one bar). A page
     that belongs to a section without living under its address names the link: data-nav="evidence/" */
  function markCurrent() {
    var norm = function (p) { return p.replace(/index\.html$/, '').replace(/\/?$/, '/'); };
    var here = norm(location.pathname), named = doc.querySelector('main[data-nav]');
    each(doc.querySelectorAll('.site-head .nav-links a[href]'), function (a) {
      var raw = a.getAttribute('href');
      if (named && raw === named.dataset.nav) { a.setAttribute('aria-current', 'page'); return; }
      if (raw.charAt(0) === '#') return;
      var there;
      try { there = norm(new URL(a.href).pathname); } catch (err) { return; }
      if (there === here) a.setAttribute('aria-current', 'page');
    });
  }

  /* ---- tabs: click, and the arrow keys as the tab groups of the system behave ---- */
  function wireTabs() {
    each(doc.querySelectorAll('[role="tablist"]'), function (list) {
      var tabs = Array.prototype.slice.call(list.querySelectorAll('[role="tab"]'));
      var panelOf = function (t) { var id = t.getAttribute('aria-controls'); return id ? doc.getElementById(id) : null; };
      var select = function (tab, focus) {
        tabs.forEach(function (t) {
          var on = t === tab, p = panelOf(t);
          t.setAttribute('aria-selected', on ? 'true' : 'false'); t.tabIndex = on ? 0 : -1;
          if (p) p.hidden = !on;
        });
        if (focus) tab.focus();
        list.dispatchEvent(new CustomEvent('hmh:tab', { bubbles: true, detail: { tab: tab, value: tab.dataset.value || tab.textContent.trim() } }));
      };
      tabs.forEach(function (tab, i) {
        if (!tab.hasAttribute('aria-selected')) tab.setAttribute('aria-selected', i === 0 ? 'true' : 'false');
        tab.addEventListener('click', function () { select(tab); });
        tab.addEventListener('keydown', function (e) {
          var last = tabs.length - 1, n = null;
          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = tabs[i === last ? 0 : i + 1];
          else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = tabs[i === 0 ? last : i - 1];
          else if (e.key === 'Home') n = tabs[0]; else if (e.key === 'End') n = tabs[last];
          if (n) { e.preventDefault(); select(n, true); }
        });
      });
      // the first state is the one the page was written in
      tabs.forEach(function (t) { var on = t.getAttribute('aria-selected') === 'true', p = panelOf(t); t.tabIndex = on ? 0 : -1; if (p) p.hidden = !on; });
    });
  }

  /* ---- table of contents: built from the page's own headings ---- */
  function wireToc() {
    var main = doc.querySelector('[data-toc]');
    if (!main) return;
    var toc = doc.querySelector('.layout-toc > .toc'), mobile = doc.querySelector('.toc-mobile nav');
    if (!toc && !mobile) return;
    var items = [];
    // a heading names a part of the page only when it stands on its own: a heading inside
    // a row, a panel or a card names that one thing
    each(main.querySelectorAll('h2, h3'), function (h) {
      if (h.closest('.toc') || h.closest('nav') || h.closest('.no-toc') || h.closest('.row, .panel, .layer, .loop-step, .card, .kv, table, .sources, .boundary')) return;
      var host = h.id ? h : h.closest('[id]');
      if (!host) return;
      var text = h.cloneNode(true);
      each(text.querySelectorAll('.qn, .no-toc'), function (n) { n.remove(); });
      items.push({ id: host.id, text: text.textContent.trim(), deep: h.tagName === 'H3' });
    });
    if (!items.length) return;
    // the links of both lists: the open one on a wide screen, the folded one on a narrow
    var links = [];
    [toc, mobile].forEach(function (into) {
      if (!into) return;
      var ul = doc.createElement('ul');
      items.forEach(function (it) {
        var li = doc.createElement('li'), a = doc.createElement('a');
        a.href = '#' + it.id; a.textContent = it.text; a.setAttribute('data-toc-id', it.id);
        if (it.deep) a.style.paddingLeft = '22px';
        // the folded list on a narrow screen folds again after a choice, so the
        // answer that was chosen is not pushed down the screen by the list
        if (into === mobile) a.addEventListener('click', function () { var d = a.closest('details'); if (d) d.open = false; });
        li.appendChild(a); ul.appendChild(li); links.push(a);
      });
      into.appendChild(ul);
    });
    var mark = function (id) {
      links.forEach(function (a) {
        var on = a.dataset.tocId === id;
        a.classList.toggle('active', on);
        if (on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
      });
    };
    // the section in view is the last heading above the reading line (under the bar, and a
    // little air); before the first heading that is the first one, and at the end of the
    // page the last. Reading a heading's position beats watching what crosses a band: a
    // band holds nothing while a long section is read, and nothing at the top of a page
    // whose heading sits below it (nothing was marked on the FAQ until the reader scrolled).
    var heads = items.map(function (it) { return doc.getElementById(it.id); });
    var current = null;
    var update = function () {
      var at = (parseFloat(getComputedStyle(root).getPropertyValue('--nav-h')) || 64) + 24;
      var now = heads[0], i;
      for (i = 0; i < heads.length; i++) if (heads[i].getBoundingClientRect().top <= at) now = heads[i];
      if (window.innerHeight + window.scrollY >= doc.documentElement.scrollHeight - 4) now = heads[heads.length - 1];
      if (now !== current) { current = now; mark(now.id); }
    };
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
  }

  /* ---- back to top, on a page that is three screens or taller ---- */
  function wireToTop() {
    var b = doc.createElement('button');
    b.type = 'button'; b.className = 'icon-btn to-top';
    b.appendChild(iconNode('arrow-up'));
    b.title = T().toTop; b.setAttribute('aria-label', T().toTop);
    b.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: 'smooth' }); });
    doc.body.appendChild(b);
    var sync = function () { b.classList.toggle('show', window.scrollY > 600 && doc.documentElement.scrollHeight > window.innerHeight * 3); };
    window.addEventListener('scroll', sync, { passive: true }); window.addEventListener('resize', sync); sync();
  }

  /* ---- cards arrive as they scroll into view; without motion they are simply there ---- */
  function wireReveal() {
    var hosts = doc.querySelectorAll('[data-anim="cards"]');
    if (!hosts.length) return;
    var still = true;
    try { still = matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { still = true; }
    if (still || !('IntersectionObserver' in window)) { each(hosts, function (h) { h.classList.add('in'); }); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
    }, { threshold: 0.08 });
    each(hosts, function (h) {
      // the cards of one row follow each other a moment apart (the twelfth and later arrive together)
      each(h.children, function (c, i) { if (i < 12) c.style.setProperty('--i', String(i)); });
      io.observe(h);
    });
  }

  /* ---- the page changed its language: the shared words follow ---- */
  function relabel() {
    // only the buttons this script made or named: a button the page wrote keeps its own word
    each(doc.querySelectorAll('.copy[data-hm-copy] .label'), function (l) {
      var b = l.closest('button');
      if (b && !b.dataset.state) l.textContent = T().copy;
    });
    // a button whose word is translated by the page goes back to that word after a click
    // in the new language, not to the one it had before the switch
    each(doc.querySelectorAll('[data-label]'), function (b) { if (b.querySelector('.label[data-i18n]')) delete b.dataset.label; });
    var top = doc.querySelector('.to-top');
    if (top) { top.title = T().toTop; top.setAttribute('aria-label', T().toTop); }
    var toggle = doc.querySelector('.nav-toggle');
    if (toggle && toggle.getAttribute('aria-expanded') !== 'true') toggle.setAttribute('aria-label', T().menu);
    each(doc.querySelectorAll('.toc-title'), function (t) { t.textContent = T().toc; });
    syncThemeButtons();
  }
  doc.addEventListener('hmh:lang', relabel);

  function init() {
    doc.body.appendChild(live);
    mountIcons();
    wireCopy(); wireNav(); markCurrent(); wireTabs(); wireToc(); wireToTop(); wireReveal();
    relabel();
  }
  // a deferred script runs after the page is parsed and before DOMContentLoaded,
  // so the page's own script (which waits for that event) finds all of this in place
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();

  window.HmhSite = {
    copyText: copyText, flash: flash, icon: iconNode, mountIcons: mountIcons, strings: T, theme: themeName,
    /** open the tab whose data-value is `value`; true when there was one */
    select: function (list, value, focus) {
      var tab = null;
      each(list.querySelectorAll('[role="tab"]'), function (t) { if (!tab && t.dataset.value === value) tab = t; });
      if (!tab) return false;
      tab.click(); if (focus) tab.focus();
      return true;
    },
  };
})();
