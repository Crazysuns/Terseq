/**
 * editor.js — 连续所见即所得编辑内核（Typora 风格）
 *
 * 模型：整篇文档 = state.blocks（每块的 markdown 源码）。
 * DOM：一个 contenteditable 容器，每块一个 .block 元素。
 * 关键约定：普通块的 DOM 文本与源码完全一致（语法标记用 span 包裹后隐藏），
 * 因此光标可以连续跨块移动，输入即渲染，选中可以跨段。
 */
(() => {
  'use strict';

  const MD = window.Markdown;
  const ATOMIC_KINDS = ['hr', 'toc', 'table', 'math'];

  const state = {
    blocks: [''],
    baseDir: null,
    history: [],
    future: [],
    autoPair: true,
    composing: false,
    suppress: false,
  };

  let editorEl = null;
  let onChange = null;
  let onCaretMove = null;
  let onActivate = null;
  let caretFrame = 0;
  let historyTimer = 0;
  let repaintFrame = 0;
  let mermaidSeq = 0;
  let activeBlock = null;
  let caretLineEl = null;
  const repaintTargets = new Set();

  /* ------------------------------------------------------------------ */
  /* 基础工具                                                            */
  /* ------------------------------------------------------------------ */

  function escapeHTML(text) {
    return MD ? MD.escapeHTML(text) : String(text);
  }

  function notify() {
    if (typeof onChange === 'function') onChange();
  }

  function blockEls() {
    return editorEl ? Array.from(editorEl.children) : [];
  }

  function indexOfBlock(el) {
    return el ? blockEls().indexOf(el) : -1;
  }

  function renumber() {
    blockEls().forEach((el, i) => {
      el.dataset.index = String(i);
    });
  }

  function lineElements(el) {
    return Array.from(el.children).filter(
      (node) => node.classList && node.classList.contains('ln')
    );
  }

  function lineInfo(text, offset) {
    const safe = Math.max(0, Math.min(offset, text.length));
    const start = text.lastIndexOf('\n', safe - 1) + 1;
    let end = text.indexOf('\n', safe);
    if (end < 0) end = text.length;
    return { start, end, line: text.slice(start, end), index: text.slice(0, start).split('\n').length - 1 };
  }

  function nextListMarker(marker) {
    if (/^\d/.test(marker)) {
      const number = parseInt(marker, 10) + 1;
      const delimiter = marker.endsWith(')') ? ')' : '.';
      return `${number}${delimiter}`;
    }
    return marker;
  }

  function resolvePath(base, relative) {
    if (!base) return relative;
    if (/^[a-zA-Z]:[\\/]/.test(relative) || relative.startsWith('/')) return relative;
    const separator = base.includes('\\') ? '\\' : '/';
    const parts = base.split(/[\\/]/);
    relative.split(/[\\/]/).forEach((piece) => {
      if (!piece || piece === '.') return;
      if (piece === '..') {
        if (parts.length > 1) parts.pop();
      } else {
        parts.push(piece);
      }
    });
    return parts.join(separator);
  }

  function toFileURL(filePath) {
    return `file:///${encodeURI(filePath.replace(/\\/g, '/')).replace(/^\/+/, '')}`;
  }

  function fixImages(root) {
    root.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src');
      if (!src || /^(https?:|data:|file:|blob:)/i.test(src)) return;
      img.src = toFileURL(resolvePath(state.baseDir, src));
    });
  }

  /* ------------------------------------------------------------------ */
  /* Mermaid                                                             */
  /* ------------------------------------------------------------------ */

  function currentTheme() {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'default';
  }

  function initMermaid() {
    if (!window.mermaid) return;
    try {
      window.mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: currentTheme(),
        fontFamily:
          '"PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif',
      });
    } catch (err) {
      /* ignore */
    }
  }

  async function renderDiagrams(root) {
    if (!window.mermaid) return;
    const nodes = root.querySelectorAll('.mermaid[data-mermaid="1"]');
    for (const node of Array.from(nodes)) {
      const code = node.textContent;
      if (!code || !code.trim()) continue;
      const id = `zx-mermaid-${++mermaidSeq}`;
      try {
        node.innerHTML = '<div class="mermaid-loading">正在渲染图表…</div>';
        const result = await window.mermaid.render(id, code);
        node.innerHTML = result.svg;
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        node.innerHTML = `<div class="mermaid-error">Mermaid 渲染失败：${escapeHTML(message)}</div>`;
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* 源码读取：DOM → markdown                                             */
  /* ------------------------------------------------------------------ */

  function lineSource(ln) {
    const prefix = ln.dataset.prefix || '';
    const clone = ln.cloneNode(true);
    clone
      .querySelectorAll('[data-atomic="1"], input, button, .code-copy')
      .forEach((node) => node.remove());
    return prefix + clone.textContent.replace(/\u00a0/g, ' ');
  }

  function readCode(el) {
    const codeEl = el.querySelector('.code-body code');
    if (!codeEl) {
      const pre = el.querySelector('pre');
      if (!pre) return el.dataset.src || '';
      return '```\n' + pre.textContent.replace(/\u00a0/g, ' ') + '\n```';
    }
    const lang = el.dataset.lang || '';
    const body = codeEl.textContent.replace(/\u00a0/g, ' ');
    return '```' + lang + '\n' + body + '\n```';
  }

  function readBlock(el) {
    if (!el) return '';
    if (el.dataset.atomic === '1') return el.dataset.src || '';
    if (el.dataset.kind === 'code' && el.querySelector('.code-body')) return readCode(el);
    const lines = lineElements(el);
    if (!lines.length) return '';
    return lines.map(lineSource).join('\n');
  }

  function syncAll() {
    const els = blockEls();
    if (!els.length) {
      state.blocks = [''];
      return;
    }
    state.blocks = els.map((el) => readBlock(el));
  }

  function syncBlock(el) {
    const index = indexOfBlock(el);
    if (index < 0) return '';
    state.blocks[index] = readBlock(el);
    return state.blocks[index];
  }

  /* ------------------------------------------------------------------ */
  /* 光标映射                                                            */
  /* ------------------------------------------------------------------ */

  function blockFromNode(node) {
    if (!node) return null;
    let el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || !editorEl) return null;
    el = el.closest('.block');
    return el && editorEl.contains(el) ? el : null;
  }

  function activeBlockEl() {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount) return null;
    return blockFromNode(selection.getRangeAt(0).startContainer);
  }

  function offsetOfPoint(root, container, offset) {
    const range = document.createRange();
    try {
      range.selectNodeContents(root);
      range.setEnd(container, offset);
      return range.toString().length;
    } catch (err) {
      return 0;
    }
  }

  function codePrefixLength(el) {
    return 4 + String(el.dataset.lang || '').length;
  }

  function offsetInBlock(el, container, offset) {
    if (!el || !el.contains(container)) return 0;
    if (el.dataset.kind === 'code') {
      const codeEl = el.querySelector('.code-body code');
      if (codeEl) {
        return codeEl.contains(container)
          ? codePrefixLength(el) + offsetOfPoint(codeEl, container, offset)
          : 0;
      }
    }
    const lines = lineElements(el);
    let total = 0;
    for (const ln of lines) {
      if (ln.contains(container)) {
        return total + (ln.dataset.prefix || '').length + offsetOfPoint(ln, container, offset);
      }
      total += lineSource(ln).length + 1;
    }
    return total;
  }

  function visiblePoint(node) {
    const parent = node.nodeType === 3 ? node.parentElement : node;
    if (!parent || !parent.isConnected) return false;
    if (!parent.closest('.block')) return false;
    return parent.getClientRects().length > 0;
  }

  function nextTextNode(node) {
    const walker = document.createTreeWalker(node.ownerDocument, NodeFilter.SHOW_TEXT);
    walker.currentNode = node;
    return walker.nextNode();
  }

  function prevTextNode(node) {
    const walker = document.createTreeWalker(node.ownerDocument, NodeFilter.SHOW_TEXT);
    walker.currentNode = node;
    return walker.previousNode();
  }

  function settlePoint(node, offset) {
    if (node.nodeType !== 3 || visiblePoint(node)) return { node, offset };
    let next = nextTextNode(node);
    while (next) {
      if (visiblePoint(next)) return { node: next, offset: Math.min(offset, next.nodeValue.length) };
      next = nextTextNode(next);
    }
    let prev = prevTextNode(node);
    while (prev) {
      if (visiblePoint(prev)) return { node: prev, offset: prev.nodeValue.length };
      prev = prevTextNode(prev);
    }
    return { node, offset };
  }

  function textPoint(root, offset) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        const atomic = parent.closest('[data-atomic="1"]');
        if (atomic && root.contains(atomic)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let remain = Math.max(0, offset - (root.dataset && root.dataset.prefix ? root.dataset.prefix.length : 0));
    let node = null;
    let last = null;
    while ((node = walker.nextNode())) {
      const length = node.nodeValue.length;
      if (remain <= length) return settlePoint(node, remain);
      remain -= length;
      last = node;
    }
    if (last) return settlePoint(last, last.nodeValue.length);
    return { node: root, offset: Math.min(root.childNodes.length, 0) };
  }

  function pointAt(el, offset) {
    if (!el) return null;
    if (el.dataset.kind === 'code') {
      const codeEl = el.querySelector('.code-body code');
      if (codeEl) {
        const inner = Math.max(0, offset - codePrefixLength(el));
        return textPoint(codeEl, inner);
      }
    }
    const lines = lineElements(el);
    if (!lines.length) return { node: el, offset: 0 };
    let remain = Math.max(0, offset);
    for (const ln of lines) {
      const length = lineSource(ln).length;
      if (remain <= length) return textPoint(ln, remain);
      remain -= length + 1;
    }
    const last = lines[lines.length - 1];
    return textPoint(last, lineSource(last).length);
  }

  function setCaretOffset(el, start, end) {
    if (!el) return;
    const selection = window.getSelection();
    if (!selection) return;
    if (editorEl && !editorEl.isContentEditable) editorEl.contentEditable = 'true';
    if (editorEl) editorEl.focus({ preventScroll: true });
    if (el.dataset.atomic !== '1' && el.dataset.kind !== 'code') {
      const lines = lineElements(el);
      if (lines.length) {
        let remain = Math.max(0, start);
        let target = lines[0];
        for (const ln of lines) {
          target = ln;
          const length = lineSource(ln).length;
          if (remain <= length) break;
          remain -= length + 1;
        }
        if (caretLineEl && caretLineEl !== target) caretLineEl.classList.remove('caret-line');
        target.classList.add('caret-line');
        caretLineEl = target;
      }
    }
    const head = pointAt(el, start);
    if (!head) return;
    const range = document.createRange();
    range.setStart(head.node, head.offset);
    if (typeof end === 'number' && end !== start) {
      const tail = pointAt(el, end);
      if (tail) range.setEnd(tail.node, tail.offset);
      else range.collapse(true);
    } else {
      range.collapse(true);
    }
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function captureCaret() {
    const el = activeBlockEl();
    if (!el) return null;
    const selection = window.getSelection();
    const range = selection.getRangeAt(0);
    return {
      index: indexOfBlock(el),
      start: offsetInBlock(el, range.startContainer, range.startOffset),
      end: offsetInBlock(el, range.endContainer, range.endOffset),
      collapsed: range.collapsed,
    };
  }

  function restoreCaret(info) {
    if (!info) return;
    const el = editorEl.children[info.index];
    if (!el) return;
    setCaretOffset(el, info.start, info.collapsed ? undefined : info.end);
  }

  function caretPoint(el) {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount) return { offset: 0, lineIndex: 0, lineStart: 0, lineEnd: 0, line: '' };
    const range = selection.getRangeAt(0);
    const md = state.blocks[indexOfBlock(el)] || '';
    const offset = offsetInBlock(el, range.startContainer, range.startOffset);
    const info = lineInfo(md, offset);
    return { offset, lineIndex: info.index, lineStart: info.start, lineEnd: info.end, line: info.line };
  }

  /* ------------------------------------------------------------------ */
  /* 渲染                                                                */
  /* ------------------------------------------------------------------ */

  function decorateLines(md, kind) {
    if (md === '') return [''];
    return MD.decorate(md, kind).split('\n');
  }

  function makeLine(html, src, kind) {
    const line = document.createElement('div');
    line.className = 'ln';
    if (kind === 'list') {
      const item = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?/.exec(src);
      if (item) {
        line.classList.add('ln-list');
        line.dataset.prefix = item[0];
        line.style.setProperty('--indent', String(Math.floor(item[1].length / 2)));
        if (item[4]) {
          line.classList.add('ln-task');
          const box = document.createElement('input');
          box.type = 'checkbox';
          box.checked = /\[[xX]\]/.test(item[4]);
          box.tabIndex = -1;
          box.setAttribute('contenteditable', 'false');
          line.appendChild(box);
        } else if (/^\d/.test(item[2])) {
          line.dataset.sign = item[2].replace(/[.)]$/, '.');
        } else {
          line.dataset.sign = '•';
        }
      }
    } else if (kind === 'quote') {
      line.classList.add('ln-quote');
    } else if (kind === 'heading') {
      line.classList.add('ln-heading');
    }
    line.insertAdjacentHTML('beforeend', html || '<br>');
    return line;
  }

  function renderLines(el, md, kind) {
    const sources = md === '' ? [''] : md.split('\n');
    const htmls = decorateLines(md, kind);
    const fragment = document.createDocumentFragment();
    htmls.forEach((html, i) => {
      fragment.appendChild(makeLine(html, sources[i] || '', kind));
    });
    el.innerHTML = '';
    el.appendChild(fragment);
    fixImages(el);
  }

  function renderTocIsland(el, md) {
    el.dataset.atomic = '1';
    const html = MD.renderBlock(md, { headings: MD.collectHeadings(state.blocks) });
    el.innerHTML = `<div class="toc-island" contenteditable="false">${html}</div>`;
  }

  function renderMathIsland(el, md) {
    el.dataset.atomic = '1';
    el.innerHTML = `<div class="island math-preview" contenteditable="false">${MD.renderBlock(
      md,
      {}
    )}</div>`;
  }

  function highlightCode(el) {
    const codeEl = el.querySelector('.code-body code');
    if (!codeEl || !window.hljs) return;
    try {
      window.hljs.highlightElement(codeEl);
    } catch (err) {
      /* ignore */
    }
  }

  function renderCode(el, md) {
    const fence = /^\s*```([^\n`]*)\n?([\s\S]*?)\n?\s*```\s*$/.exec(md);
    if (!fence) {
      renderLines(el, md, 'text');
      return;
    }
    const lang = fence[1].trim().split(/\s+/)[0] || '';
    const body = fence[2];
    el.dataset.lang = lang;
    if (lang === 'mermaid' && el.dataset.editing !== '1') {
      el.dataset.atomic = '1';
      el.innerHTML = `<div class="island mermaid-island" contenteditable="false"><div class="mermaid" data-mermaid="1">${escapeHTML(
        body
      )}</div></div>`;
      renderDiagrams(el);
      return;
    }
    const language = lang ? ` class="language-${escapeHTML(lang)}"` : '';
    el.innerHTML = `
      <div class="code-block">
        <div class="code-head">
          <span class="code-lang">${escapeHTML(lang || 'text')}</span>
          <button type="button" class="code-copy" tabindex="-1">复制</button>
        </div>
        <pre class="code-body"><code${language}>${escapeHTML(body)}</code></pre>
      </div>`;
    highlightCode(el);
  }

  function isRenderedTable(md) {
    const lines = String(md).split('\n').filter((line) => line.trim() !== '');
    if (lines.length < 2) return false;
    return /^\s*\|?\s*:?-{2,}/.test(lines[1]) && lines[1].includes('-');
  }

  function tableCellsHTML(model) {
    const th = model.header
      .map(
        (cell, c) =>
          `<th contenteditable="true" data-r="0" data-c="${c}">${escapeHTML(cell)}</th>`
      )
      .join('');
    const body = model.body
      .map(
        (row, r) =>
          `<tr>${row
            .map(
              (cell, c) =>
                `<td contenteditable="true" data-r="${r + 1}" data-c="${c}">${escapeHTML(
                  cell
                )}</td>`
            )
            .join('')}</tr>`
      )
      .join('');
    return `<thead><tr>${th}</tr></thead>${
      body ? `<tbody>${body}</tbody>` : '<tbody></tbody>'
    }`;
  }

  function renderTable(el, md) {
    const model = MD.parseTable(md);
    if (!model) {
      renderLines(el, md, 'table');
      return;
    }
    el.dataset.atomic = '1';
    el.dataset.mode = 'table';
    el.innerHTML = `<div class="table-island"><table class="md-table">${tableCellsHTML(
      model
    )}</table></div>`;
  }

  function paintBlock(el, md, index) {
    const kind = MD.kind(md || '');
    el.dataset.index = String(index);
    el.dataset.kind = kind;
    el.dataset.src = md || '';
    el.dataset.atomic = '0';
    if (!('editing' in el.dataset)) el.dataset.editing = '0';
    el.className = `block kind-${kind}`;
    el.removeAttribute('data-mode');
    const heading = /^(#{1,6})\s/.exec(md || '');
    if (heading) el.dataset.level = String(heading[1].length);
    else el.removeAttribute('data-level');

    switch (kind) {
      case 'hr':
        el.dataset.atomic = '1';
        el.innerHTML = '<hr contenteditable="false" />';
        return;
      case 'toc':
        renderTocIsland(el, md);
        return;
      case 'table':
        if (isRenderedTable(md)) {
          renderTable(el, md);
          return;
        }
        el.dataset.mode = 'raw';
        renderLines(el, md, 'table');
        return;
      case 'math':
        if (el.dataset.editing !== '1' && (md.match(/\$\$/g) || []).length >= 2) {
          renderMathIsland(el, md);
          return;
        }
        renderLines(el, md, 'math');
        return;
      case 'code':
        renderCode(el, md);
        return;
      case 'frontmatter':
        el.dataset.mode = 'raw';
        renderLines(el, md, 'frontmatter');
        return;
      default:
        renderLines(el, md, kind);
    }
  }

  function createBlockElement(md, index) {
    const el = document.createElement('div');
    el.dataset.editing = '0';
    paintBlock(el, md, index);
    return el;
  }

  function renderAll(options) {
    if (!editorEl) return;
    const reset = Boolean(options && options.reset);
    const caret = reset ? null : captureCaret();
    const scroller = editorEl.parentElement;
    const scrollTop = scroller ? scroller.scrollTop : 0;
    editorEl.innerHTML = '';
    const fragment = document.createDocumentFragment();
    state.blocks.forEach((md, index) => {
      fragment.appendChild(createBlockElement(md, index));
    });
    editorEl.appendChild(fragment);
    editorEl.contentEditable = 'true';
    if (scroller) scroller.scrollTop = scrollTop;
    updateEmptyState();
    if (caret) restoreCaret(caret);
  }

  function updateEmptyState() {
    if (!editorEl) return;
    const empty = state.blocks.length === 1 && !String(state.blocks[0]).trim();
    editorEl.classList.toggle('is-empty', empty);
  }

  function refreshToc() {
    blockEls().forEach((el, index) => {
      if (el.dataset.kind !== 'toc') return;
      if (el.dataset.editing === '1') return;
      renderTocIsland(el, state.blocks[index] || '');
    });
  }

  function repaintBlock(el, md) {
    const index = indexOfBlock(el);
    if (index < 0) return;
    state.blocks[index] = md;
    paintBlock(el, md, index);
  }

  /* ------------------------------------------------------------------ */
  /* 增量重绘（保持光标）                                                 */
  /* ------------------------------------------------------------------ */

  function scheduleRepaint(el) {
    if (!el) return;
    repaintTargets.add(el);
    if (repaintFrame) return;
    repaintFrame = window.requestAnimationFrame(() => {
      repaintFrame = 0;
      const targets = Array.from(repaintTargets);
      repaintTargets.clear();
      if (state.composing) return;
      const caret = captureCaret();
      targets.forEach((target) => {
        const index = indexOfBlock(target);
        if (index < 0) return;
        paintBlock(target, state.blocks[index], index);
      });
      if (caret) restoreCaret(caret);
    });
  }

  function updateCaretLine() {
    const el = activeBlockEl();
    let target = null;
    if (el && el.dataset.kind !== 'code' && el.dataset.atomic !== '1') {
      const selection = window.getSelection();
      if (selection && selection.rangeCount) {
        const range = selection.getRangeAt(0);
        target = lineElements(el).find((ln) => ln.contains(range.startContainer)) || null;
      }
    }
    if (caretLineEl && caretLineEl !== target) caretLineEl.classList.remove('caret-line');
    if (target) target.classList.add('caret-line');
    caretLineEl = target;
  }

  function updateActiveBlock() {
    const el = activeBlockEl();
    if (el === activeBlock) return;
    const previous = activeBlock;
    activeBlock = el;
    if (previous) {
      delete previous.dataset.active;
      if (previous.dataset.editing === '1') finishBlockEdit(previous);
    }
    if (el) el.dataset.active = '1';
    if (caretLineEl && caretLineEl !== el) {
      caretLineEl.classList.remove('caret-line');
      caretLineEl = null;
    }
  }

  function finishBlockEdit(el) {
    const index = indexOfBlock(el);
    if (index < 0) return;
    const md = readBlock(el);
    state.blocks[index] = md;
    el.dataset.editing = '0';
    paintBlock(el, md, index);
  }

  /* ------------------------------------------------------------------ */
  /* 结构编辑                                                            */
  /* ------------------------------------------------------------------ */

  function snapshot() {
    syncAll();
    state.history.push(state.blocks.slice());
    if (state.history.length > 200) state.history.shift();
    state.future = [];
  }

  function insertBlockElement(index, md, caret) {
    const el = createBlockElement(md, index);
    const ref = editorEl.children[index] || null;
    editorEl.insertBefore(el, ref);
    renumber();
    if (typeof caret === 'number') setCaretOffset(el, caret);
    updateEmptyState();
    return el;
  }

  function removeBlockElement(index) {
    const el = editorEl.children[index];
    if (el) el.remove();
    state.blocks.splice(index, 1);
    if (!state.blocks.length) {
      state.blocks.push('');
      insertBlockElement(0, '', 0);
    }
    renumber();
    updateEmptyState();
  }

  function insertBlockAfter(index, md, caret) {
    snapshot();
    state.blocks.splice(index + 1, 0, md);
    const el = insertBlockElement(index + 1, md, caret);
    refreshToc();
    notify();
    return el;
  }

  function splitBlockAt(index, offset) {
    snapshot();
    const el = editorEl.children[index];
    const md = state.blocks[index] || '';
    const head = md.slice(0, offset);
    const tail = md.slice(offset);
    state.blocks[index] = head;
    paintBlock(el, head, index);
    state.blocks.splice(index + 1, 0, tail);
    insertBlockElement(index + 1, tail, 0);
    refreshToc();
    notify();
  }

  function convertBlock(el, index, md, caret, editing) {
    snapshot();
    el.dataset.editing = editing ? '1' : '0';
    state.blocks[index] = md;
    paintBlock(el, md, index);
    setCaretOffset(el, caret);
    refreshToc();
    notify();
  }

  function mergeSource(previous, current) {
    const a = MD.kind(previous);
    const b = MD.kind(current);
    if (a === 'text' && b === 'text' && !previous.includes('\n') && !current.includes('\n')) {
      return previous + current;
    }
    return previous + (previous.endsWith('\n') ? '' : '\n') + current;
  }

  function mergePrevious(el) {
    syncAll();
    const index = indexOfBlock(el);
    if (index <= 0) return false;
    const previousEl = editorEl.children[index - 1];
    const previousMd = state.blocks[index - 1] || '';
    const currentMd = state.blocks[index] || '';
    const previousKind = MD.kind(previousMd);
    snapshot();
    if (previousEl.dataset.atomic === '1' || ATOMIC_KINDS.includes(previousKind)) {
      removeBlockElement(index - 1);
      setCaretOffset(el, 0);
      refreshToc();
      notify();
      return true;
    }
    const merged = mergeSource(previousMd, currentMd);
    state.blocks[index - 1] = merged;
    state.blocks.splice(index, 1);
    el.remove();
    paintBlock(previousEl, merged, index - 1);
    renumber();
    setCaretOffset(previousEl, previousMd.length);
    updateEmptyState();
    refreshToc();
    notify();
    return true;
  }

  function mergeNext(el) {
    syncAll();
    const index = indexOfBlock(el);
    if (index < 0 || index >= state.blocks.length - 1) return false;
    const nextEl = editorEl.children[index + 1];
    const currentMd = state.blocks[index] || '';
    const nextMd = state.blocks[index + 1] || '';
    snapshot();
    if (nextEl.dataset.atomic === '1' || ATOMIC_KINDS.includes(MD.kind(nextMd))) {
      removeBlockElement(index + 1);
      refreshToc();
      notify();
      return true;
    }
    const merged = mergeSource(currentMd, nextMd);
    state.blocks[index] = merged;
    state.blocks.splice(index + 1, 1);
    nextEl.remove();
    paintBlock(el, merged, index);
    renumber();
    setCaretOffset(el, currentMd.length);
    updateEmptyState();
    refreshToc();
    notify();
    return true;
  }

  function insertRaw(text) {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount) return;
    document.execCommand('insertText', false, text);
  }

  function handleListEnter(el, index, info) {
    const match = /^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/.exec(info.line);
    if (!match) {
      splitBlockAt(index, info.offset);
      return;
    }
    const content = info.line.slice(match[0].length);
    if (!content.trim()) {
      const md = state.blocks[index] || '';
      const lines = md.split('\n');
      lines.splice(info.lineIndex, 1);
      const remaining = lines.join('\n');
      snapshot();
      const blockEl = el;
      if (!remaining.trim()) {
        state.blocks[index] = '';
        paintBlock(blockEl, '', index);
        setCaretOffset(blockEl, 0);
        refreshToc();
        notify();
        return;
      }
      state.blocks[index] = remaining;
      paintBlock(blockEl, remaining, index);
      state.blocks.splice(index + 1, 0, '');
      insertBlockElement(index + 1, '', 0);
      refreshToc();
      notify();
      return;
    }
    const markerText = nextListMarker(match[2]);
    const checkbox = match[3] ? '[ ] ' : '';
    const prefix = `${match[1]}${markerText} ${checkbox}`;
    const lineOffset = Math.max(info.offset - info.lineStart, match[0].length);
    const before = info.line.slice(0, lineOffset);
    const after = info.line.slice(lineOffset);
    const md = state.blocks[index] || '';
    const next = `${md.slice(0, info.lineStart)}${before}\n${prefix}${after}${md.slice(info.lineEnd)}`;
    snapshot();
    repaintBlock(el, next);
    setCaretOffset(el, info.lineStart + before.length + 1 + prefix.length);
    notify();
  }

  function handleQuoteEnter(el, index, info) {
    const content = info.line.replace(/^\s*>\s?/, '');
    if (content.trim()) {
      insertRaw('\n> ');
      return;
    }
    const md = state.blocks[index] || '';
    const lines = md.split('\n');
    lines.splice(info.lineIndex, 1);
    const remaining = lines.join('\n');
    snapshot();
    if (!remaining.trim()) {
      state.blocks[index] = '';
      paintBlock(el, '', index);
      setCaretOffset(el, 0);
    } else {
      state.blocks[index] = remaining;
      paintBlock(el, remaining, index);
      state.blocks.splice(index + 1, 0, '');
      insertBlockElement(index + 1, '', 0);
    }
    refreshToc();
    notify();
  }

  function handleEnter(el) {
    syncAll();
    const index = indexOfBlock(el);
    const kind = el.dataset.kind;
    const source = state.blocks[index] || '';
    const trimmed = source.trim();
    if (trimmed === '$$') {
      convertBlock(el, index, '$$\n\n$$', 3, true);
      return;
    }
    if (/^```[^\n`]*$/.test(trimmed)) {
      const lang = trimmed.slice(3).trim().split(/\s+/)[0];
      convertBlock(el, index, '```' + lang + '\n\n```', 4 + lang.length, false);
      return;
    }
    const info = caretPoint(el);
    if (kind === 'code') {
      insertRaw('\n');
      return;
    }
    if (kind === 'table') return;
    if (kind === 'math' || kind === 'frontmatter') {
      insertRaw('\n');
      return;
    }
    if (kind === 'hr' || kind === 'toc') {
      insertBlockAfter(index, '', 0);
      return;
    }
    if (kind === 'list') {
      handleListEnter(el, index, info);
      return;
    }
    if (kind === 'quote') {
      handleQuoteEnter(el, index, info);
      return;
    }
    if (kind === 'heading') {
      splitBlockAt(index, info.offset);
      return;
    }
    splitBlockAt(index, info.offset);
  }

  function handleBackspace(el, event) {
    syncAll();
    const index = indexOfBlock(el);
    const kind = el.dataset.kind;
    const info = caretPoint(el);
    if (kind === 'list' && info.offset > 0) {
      const match = /^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/.exec(info.line);
      if (match && info.offset <= info.lineStart + match[0].length) {
        event.preventDefault();
        const md = state.blocks[index] || '';
        const next =
          md.slice(0, info.lineStart) + info.line.slice(match[0].length) + md.slice(info.lineEnd);
        snapshot();
        repaintBlock(el, next);
        setCaretOffset(el, info.lineStart);
        notify();
        return;
      }
    }
    if (info.offset === 0 && index > 0) {
      event.preventDefault();
      mergePrevious(el);
    }
  }

  function handleDelete(el, event) {
    syncAll();
    const index = indexOfBlock(el);
    const md = state.blocks[index] || '';
    const info = caretPoint(el);
    if (info.offset >= md.length && index < state.blocks.length - 1) {
      event.preventDefault();
      mergeNext(el);
    }
  }

  function handleListTab(el, event) {
    const index = indexOfBlock(el);
    const md = state.blocks[index] || '';
    const info = caretPoint(el);
    const indent = /^(\s*)/.exec(info.line)[1].length;
    const delta = event.shiftKey ? -2 : 2;
    const nextIndent = Math.max(0, indent + delta);
    const nextLine = ' '.repeat(nextIndent) + info.line.slice(indent);
    const next = md.slice(0, info.lineStart) + nextLine + md.slice(info.lineEnd);
    event.preventDefault();
    snapshot();
    const caret = info.offset + (nextIndent - indent);
    repaintBlock(el, next);
    setCaretOffset(el, caret);
    notify();
  }

  function handleTab(el, event) {
    const kind = el.dataset.kind;
    if (kind === 'list') {
      const info = caretPoint(el);
      if (/^(\s*)([-*+]|\d+[.)])\s+/.test(info.line)) {
        handleListTab(el, event);
        return;
      }
    }
    event.preventDefault();
    insertRaw('  ');
  }

  /* ------------------------------------------------------------------ */
  /* 输入                                                                */
  /* ------------------------------------------------------------------ */

  function syncTable(el) {
    const rows = Array.from(el.querySelectorAll('tr'));
    if (!rows.length) return;
    const readCells = (row) =>
      Array.from(row.children).map((cell) => cell.textContent.replace(/\u00a0/g, ' ').replace(/\n+/g, ' '));
    const header = readCells(rows[0]);
    const body = rows.slice(1).map(readCells);
    const previous = MD.parseTable(el.dataset.src || '') || { aligns: [] };
    const width = Math.max(header.length, 1);
    const model = {
      header,
      body,
      aligns: header.map((_, i) => previous.aligns[i] || null),
      width,
    };
    const md = MD.tableToMarkdown(model);
    el.dataset.src = md;
    const index = indexOfBlock(el);
    if (index >= 0) state.blocks[index] = md;
  }

  function tableCell(el) {
    if (!el || !el.closest) return null;
    return el.closest('.md-table th, .md-table td');
  }

  function moveTableCell(cell, delta) {
    const block = cell.closest('.block');
    if (!block) return;
    const cells = Array.from(block.querySelectorAll('th, td'));
    const at = cells.indexOf(cell);
    let target = cells[at + delta];
    if (!target) {
      if (delta < 0) return;
      const model = MD.parseTable(block.dataset.src || '');
      if (!model) return;
      model.body.push(new Array(model.width).fill(''));
      const md = MD.tableToMarkdown(model);
      block.dataset.src = md;
      const index = indexOfBlock(block);
      if (index >= 0) state.blocks[index] = md;
      paintBlock(block, md, index);
      notify();
      const fresh = Array.from(block.querySelectorAll('th, td'));
      target = fresh[Math.min(fresh.length - 1, at + 1)];
    }
    if (target) setTableCaret(target);
  }

  function setTableCaret(cell, toEnd) {
    if (!cell) return;
    const range = document.createRange();
    range.selectNodeContents(cell);
    range.collapse(!toEnd);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function keydownInTable(event, cell) {
    const block = cell.closest('.block');
    if (!block) return false;
    if (event.key === 'Tab') {
      event.preventDefault();
      moveTableCell(cell, event.shiftKey ? -1 : 1);
      return true;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      appendTableRow(block);
      return true;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const model = MD.parseTable(block.dataset.src || '');
      if (!model) return true;
      const row = Number(cell.dataset.r || 0);
      const col = Number(cell.dataset.c || 0);
      const lastRow = model.body.length;
      if (row >= lastRow) {
        model.body.push(new Array(model.width).fill(''));
        const md = MD.tableToMarkdown(model);
        block.dataset.src = md;
        const index = indexOfBlock(block);
        if (index >= 0) state.blocks[index] = md;
        paintBlock(block, md, index);
        notify();
      }
      const target = Array.from(block.querySelectorAll('th, td')).find(
        (node) => Number(node.dataset.r) === row + 1 && Number(node.dataset.c) === col
      );
      if (target) setTableCaret(target);
      return true;
    }
    return false;
  }

  function onInput(event) {
    if (!editorEl || state.composing || state.suppress) return;
    if (!historyTimer) {
      state.history.push(state.blocks.slice());
      if (state.history.length > 200) state.history.shift();
      state.future = [];
      historyTimer = window.setTimeout(() => {
        historyTimer = 0;
      }, 700);
    }

    const cell = tableCell(event.target);
    if (cell) {
      const block = cell.closest('.block');
      syncTable(block);
      notify();
      return;
    }

    const beforeKinds = blockEls().map((el) => el.dataset.kind);
    syncAll();
    updateEmptyState();

    const el = activeBlockEl() || blockFromNode(event.target);
    if (el) {
      const index = indexOfBlock(el);
      const source = state.blocks[index] || '';
      const kind = MD.kind(source);
      const data = event.data || '';
      const significant = /[*_~`$\[\]()|>#=!\\]/.test(data);
      const changedKind = beforeKinds[index] !== kind;
      if (changedKind || significant || event.inputType !== 'insertText') {
        scheduleRepaint(el);
        if (kind === 'table' && isRenderedTable(source)) {
          window.requestAnimationFrame(() => {
            const block = editorEl.children[index];
            if (!block) return;
            const first = block.querySelector('th, td');
            if (first) setTableCaret(first);
          });
        } else if (kind === 'hr' || kind === 'toc') {
          window.requestAnimationFrame(() => {
            if (editorEl.children[index + 1]) setCaretOffset(editorEl.children[index + 1], 0);
          });
        }
      }
      if (kind === 'heading' || changedKind) refreshToc();
    }
    notify();
  }

  /* ------------------------------------------------------------------ */
  /* 键盘                                                                */
  /* ------------------------------------------------------------------ */

  function onKeyDown(event) {
    if (!editorEl || state.composing) return;
    const el = activeBlockEl();
    if (!el) return;
    const meta = event.ctrlKey || event.metaKey;

    const cell = tableCell(event.target);
    if (cell && keydownInTable(event, cell)) return;

    if (meta && !event.altKey) {
      const key = event.key.toLowerCase();
      if (!event.shiftKey && key === 'b') {
        event.preventDefault();
        applyFormat('bold');
        return;
      }
      if (!event.shiftKey && key === 'i') {
        event.preventDefault();
        applyFormat('italic');
        return;
      }
      if (!event.shiftKey && key === 'k') {
        event.preventDefault();
        applyFormat('link');
        return;
      }
      if (!event.shiftKey && key === '`') {
        event.preventDefault();
        applyFormat('code');
        return;
      }
      if (!event.shiftKey && /^[1-6]$/.test(key)) {
        event.preventDefault();
        applyFormat(`h${key}`);
        return;
      }
      if (!event.shiftKey && key === '0') {
        event.preventDefault();
        applyFormat('paragraph');
        return;
      }
      if (!event.shiftKey && key === 't') {
        event.preventDefault();
        applyFormat('table');
        return;
      }
      if (!event.shiftKey && event.key === '\\') {
        event.preventDefault();
        applyFormat('plain');
        return;
      }
      if (!event.shiftKey && key === 'z') {
        event.preventDefault();
        undo();
        return;
      }
      if (!event.shiftKey && key === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if (!event.shiftKey && key === 'u') {
        event.preventDefault();
        applyFormat('underline');
        return;
      }
      if (!event.shiftKey && (event.key === '=' || event.key === '+')) {
        event.preventDefault();
        applyFormat('headingUp');
        return;
      }
      if (!event.shiftKey && (event.key === '-' || event.key === '_')) {
        event.preventDefault();
        applyFormat('headingDown');
        return;
      }
      if (!event.shiftKey && key === 'l') {
        event.preventDefault();
        selectCurrentLine();
        return;
      }
      if (!event.shiftKey && key === 'd') {
        event.preventDefault();
        selectCurrentWord();
        return;
      }
      if (event.key === 'Home') {
        event.preventDefault();
        const first = editorEl.children[0];
        if (first) setCaretOffset(first, 0);
        if (editorEl.parentElement) editorEl.parentElement.scrollTop = 0;
        return;
      }
      if (event.key === 'End') {
        event.preventDefault();
        const last = editorEl.children[state.blocks.length - 1];
        if (last) setCaretOffset(last, (state.blocks[state.blocks.length - 1] || '').length);
        return;
      }
    }

    if (meta && event.shiftKey && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'q') {
        event.preventDefault();
        applyFormat('quote');
        return;
      }
      if (key === '[' || key === '{') {
        event.preventDefault();
        applyFormat('ol');
        return;
      }
      if (key === ']' || key === '}') {
        event.preventDefault();
        applyFormat('ul');
        return;
      }
      if (key === 'k') {
        event.preventDefault();
        applyFormat('codeblock');
        return;
      }
      if (key === 'm') {
        event.preventDefault();
        applyFormat('math');
        return;
      }
      if (key === '`' || key === '~') {
        event.preventDefault();
        applyFormat('code');
        return;
      }
      if (key === 'z') {
        event.preventDefault();
        redo();
        return;
      }
      if (key === 'c') {
        event.preventDefault();
        copySelectionMarkdown();
        return;
      }
    }

    if (event.altKey && event.shiftKey && event.code === 'Digit5') {
      event.preventDefault();
      applyFormat('strike');
      return;
    }

    if (event.key === 'Enter') {
      if (event.shiftKey) {
        event.preventDefault();
        insertRaw('\n');
        return;
      }
      event.preventDefault();
      handleEnter(el);
      return;
    }

    if (event.key === 'Backspace') {
      handleBackspace(el, event);
      return;
    }
    if (event.key === 'Delete') {
      handleDelete(el, event);
      return;
    }
    if (event.key === 'Tab') {
      handleTab(el, event);
      return;
    }

    if (!meta && !event.altKey && event.key.length === 1) {
      const selection = window.getSelection();
      const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
      const selected = range ? !range.collapsed : false;
      if (selected) {
        const wraps = {
          '*': ['*', '*'],
          _: ['_', '_'],
          '~': ['~~', '~~'],
          '=': ['==', '=='],
          '`': ['`', '`'],
        };
        const wrap = wraps[event.key];
        if (wrap) {
          event.preventDefault();
          wrapInline(wrap[0], wrap[1]);
          return;
        }
      } else {
        const text = state.blocks[indexOfBlock(el)] || '';
        const info = caretPoint(el);
        if (state.autoPair && (event.key === ')' || event.key === ']') && text[info.offset] === event.key) {
          event.preventDefault();
          selection.modify('move', 'forward', 'character');
          return;
        }
        const pairs = { '(': ')', '[': ']' };
        const close = pairs[event.key];
        if (state.autoPair && close) {
          event.preventDefault();
          insertRaw(event.key + close);
          selection.modify('move', 'backward', 'character');
          return;
        }
        if (event.key === ' ') {
          window.requestAnimationFrame(() => {
            const block = activeBlockEl();
            if (block) scheduleRepaint(block);
          });
        }
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* 格式                                                                */
  /* ------------------------------------------------------------------ */

  function blockRange() {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    const startBlock = blockFromNode(range.startContainer);
    const endBlock = blockFromNode(range.endContainer);
    if (!startBlock || !endBlock) return null;
    syncAll();
    let ia = indexOfBlock(startBlock);
    let ib = indexOfBlock(endBlock);
    let start = offsetInBlock(startBlock, range.startContainer, range.startOffset);
    let end = offsetInBlock(endBlock, range.endContainer, range.endOffset);
    if (ia > ib) {
      const swap = ia;
      ia = ib;
      ib = swap;
      const swapOffset = start;
      start = end;
      end = swapOffset;
    }
    return { ia, ib, start, end, collapsed: ia === ib && start === end };
  }

  function setSelection(ia, start, ib, end) {
    const firstEl = editorEl.children[ia];
    const lastEl = editorEl.children[ib];
    if (!firstEl || !lastEl) return;
    const head = pointAt(firstEl, start);
    const tail = pointAt(lastEl, end);
    if (!head || !tail) return;
    const range = document.createRange();
    try {
      range.setStart(head.node, head.offset);
      range.setEnd(tail.node, tail.offset);
    } catch (err) {
      return;
    }
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function wrapInline(open, close) {
    const info = blockRange();
    if (!info) return false;
    snapshot();
    if (info.ia === info.ib) {
      const md = state.blocks[info.ia] || '';
      const next =
        md.slice(0, info.start) + open + md.slice(info.start, info.end) + close + md.slice(info.end);
      repaintBlock(editorEl.children[info.ia], next);
      setSelection(info.ia, info.start + open.length, info.ia, info.end + open.length);
    } else {
      for (let i = info.ia; i <= info.ib; i += 1) {
        let md = state.blocks[i] || '';
        if (i === info.ia) md = md.slice(0, info.start) + open + md.slice(info.start);
        if (i === info.ib) md = md.slice(0, info.end) + close + md.slice(info.end);
        repaintBlock(editorEl.children[i], md);
      }
      setSelection(info.ia, info.start + open.length, info.ib, info.end + close.length);
    }
    notify();
    return true;
  }

  function applyInlineLink() {
    const info = blockRange();
    if (!info) return false;
    snapshot();
    if (info.ia === info.ib) {
      const md = state.blocks[info.ia] || '';
      const selected = md.slice(info.start, info.end);
      const next = md.slice(0, info.start) + `[${selected}]()` + md.slice(info.end);
      repaintBlock(editorEl.children[info.ia], next);
      setSelection(info.ia, info.start + selected.length + 3, info.ia, info.start + selected.length + 3);
    } else {
      return wrapInline('[', ']()');
    }
    notify();
    return true;
  }

  function applyPrefix(prefix, pattern) {
    const info = blockRange();
    const el = activeBlockEl();
    if (!info && !el) return false;
    const from = info ? info.ia : indexOfBlock(el);
    const to = info ? info.ib : from;
    snapshot();
    for (let i = from; i <= to; i += 1) {
      const md = state.blocks[i] || '';
      const lines = md.split('\n');
      const meaningful = lines.filter((line) => line.trim() !== '');
      const allPrefixed =
        meaningful.length > 0 && meaningful.every((line) => pattern.test(line));
      const next = lines
        .map((line) => {
          if (line.trim() === '') return line;
          let value = line;
          if (prefix !== '> ') value = value.replace(/^\s*>\s?/, '');
          if (allPrefixed) return value.replace(pattern, '');
          return prefix + value.replace(pattern, '');
        })
        .join('\n');
      repaintBlock(editorEl.children[i], next);
    }
    const target = editorEl.children[to];
    if (target) setCaretOffset(target, (state.blocks[to] || '').length);
    notify();
    return true;
  }

  function applyHeading(level) {
    const el = activeBlockEl();
    if (!el) return false;
    const index = indexOfBlock(el);
    syncAll();
    const md = state.blocks[index] || '';
    const prefix = `${'#'.repeat(level)} `;
    if (!md.includes('\n')) {
      const stripped = md.replace(/^#{1,6}\s+/, '');
      const next = md.startsWith(prefix) ? stripped : prefix + stripped;
      snapshot();
      repaintBlock(el, next);
      setCaretOffset(el, next.length);
      notify();
      return true;
    }
    const lines = md.split('\n').filter((line) => line.trim() !== '');
    snapshot();
    state.blocks.splice(index, 1, ...lines.map((line) => prefix + line.replace(/^#{1,6}\s+/, '')));
    renderAll();
    const target = editorEl.children[index];
    if (target) setCaretOffset(target, (state.blocks[index] || '').length);
    notify();
    return true;
  }

  function changeHeadingLevel(delta) {
    const el = activeBlockEl();
    if (!el) return false;
    const index = indexOfBlock(el);
    syncAll();
    const md = state.blocks[index] || '';
    const current = /^(#{1,6})\s+/.exec(md);
    const level = current ? current[1].length : 0;
    let next = level + delta;
    if (level === 0 && delta < 0) next = 0;
    next = Math.max(0, Math.min(6, next));
    if (next === level && level !== 0) return true;
    const body = md.replace(/^#{1,6}\s+/, '');
    const value = next === 0 ? body : `${'#'.repeat(next)} ${body}`;
    snapshot();
    repaintBlock(el, value);
    setCaretOffset(el, value.length);
    notify();
    return true;
  }

  function selectCurrentLine() {
    const el = activeBlockEl();
    if (!el) return false;
    const index = indexOfBlock(el);
    const info = caretPoint(el);
    if (info.lineStart === info.lineEnd) return true;
    setSelection(index, info.lineStart, index, info.lineEnd);
    return true;
  }

  function selectCurrentWord() {
    const el = activeBlockEl();
    if (!el) return false;
    const index = indexOfBlock(el);
    const md = state.blocks[index] || '';
    const info = caretPoint(el);
    const isWord = (ch) => /[\w\u4e00-\u9fa5]/.test(ch);
    let start = info.offset;
    let end = info.offset;
    while (start > 0 && isWord(md[start - 1])) start -= 1;
    while (end < md.length && isWord(md[end])) end += 1;
    if (start === end) return true;
    setSelection(index, start, index, end);
    return true;
  }

  function copySelectionMarkdown() {
    const info = blockRange();
    if (!info) return false;
    let text = '';
    if (info.ia === info.ib) {
      text = (state.blocks[info.ia] || '').slice(info.start, info.end);
    } else {
      const parts = [];
      for (let i = info.ia; i <= info.ib; i += 1) {
        const md = state.blocks[i] || '';
        if (i === info.ia) parts.push(md.slice(info.start));
        else if (i === info.ib) parts.push(md.slice(0, info.end));
        else parts.push(md);
      }
      text = parts.join('\n\n');
    }
    if (!text) return false;
    if (window.tp && window.tp.copyText) window.tp.copyText(text);
    else if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
    return true;
  }

  function appendTableRow(block) {
    if (!block) return;
    const md = block.dataset.src || '';
    const model = MD.parseTable(md);
    if (!model) return;
    model.body.push(new Array(model.width).fill(''));
    const next = MD.tableToMarkdown(model);
    block.dataset.src = next;
    const index = indexOfBlock(block);
    if (index >= 0) state.blocks[index] = next;
    paintBlock(block, next, index);
    notify();
    const cells = block.querySelectorAll('tbody tr:last-child td');
    if (cells.length) setTableCaret(cells[0]);
  }

  function cleanInline(value) {
    return value
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[\^[^\]]+\]/g, '')
      .replace(/(\*\*|__|~~|==|[*_`])/g, '');
  }

  function applyPlain() {
    const info = blockRange();
    const el = activeBlockEl();
    if (!info && !el) return false;
    snapshot();
    if (info && !info.collapsed) {
      if (info.ia === info.ib) {
        const md = state.blocks[info.ia] || '';
        const cleaned = cleanInline(md.slice(info.start, info.end));
        const next = md.slice(0, info.start) + cleaned + md.slice(info.end);
        repaintBlock(editorEl.children[info.ia], next);
        setSelection(info.ia, info.start, info.ia, info.start + cleaned.length);
      }
    } else {
      const index = indexOfBlock(el);
      const md = state.blocks[index] || '';
      const next = cleanInline(md);
      repaintBlock(el, next);
      setCaretOffset(el, next.length);
    }
    notify();
    return true;
  }

  function applyFormat(action) {
    if (!editorEl) return false;
    // 菜单触发时焦点可能已离开正文，回退到最近一次活动的块，避免快捷键“没反应”
    if (!activeBlockEl() && activeBlock && editorEl.contains(activeBlock)) {
      const index = indexOfBlock(activeBlock);
      setCaretOffset(activeBlock, (state.blocks[index] || '').length);
    }
    switch (action) {
      case 'bold':
        return wrapInline('**', '**');
      case 'italic':
        return wrapInline('*', '*');
      case 'underline':
        return wrapInline('<u>', '</u>');
      case 'strike':
        return wrapInline('~~', '~~');
      case 'highlight':
        return wrapInline('==', '==');
      case 'code':
        return wrapInline('`', '`');
      case 'link':
        return applyInlineLink();
      case 'quote':
        return applyPrefix('> ', /^>\s?/);
      case 'ul':
        return applyPrefix('- ', /^[-*+]\s+(?!\[[ xX]\])/);
      case 'ol':
        return applyPrefix('1. ', /^\d+\.\s+/);
      case 'task':
        return applyPrefix('- [ ] ', /^[-*+]\s+\[[ xX]\]\s+/);
      case 'hr': {
        const el = activeBlockEl();
        const index = el ? indexOfBlock(el) : state.blocks.length - 1;
        insertBlockAfter(index, '---', 3);
        insertBlockAfter(index + 1, '', 0);
        return true;
      }
      case 'toc': {
        const el = activeBlockEl();
        const index = el ? indexOfBlock(el) : state.blocks.length - 1;
        insertBlockAfter(index, '[TOC]', 5);
        insertBlockAfter(index + 1, '', 0);
        return true;
      }
      case 'codeblock': {
        const el = activeBlockEl();
        if (!el) return false;
        const index = indexOfBlock(el);
        syncAll();
        const md = state.blocks[index] || '';
        if (!md.trim()) {
          insertBlockAfter(index, '```\n\n```', 4);
          return true;
        }
        snapshot();
        const next = '```\n' + md + '\n```';
        repaintBlock(el, next);
        setCaretOffset(el, next.length - 4);
        notify();
        return true;
      }
      case 'math': {
        const el = activeBlockEl();
        if (!el) return false;
        const index = indexOfBlock(el);
        syncAll();
        const md = state.blocks[index] || '';
        if (!md.trim()) {
          snapshot();
          const target = '$$\n\n$$';
          state.blocks.splice(index + 1, 0, target);
          const block = insertBlockElement(index + 1, target, 0);
          block.dataset.editing = '1';
          paintBlock(block, target, index + 1);
          setCaretOffset(block, 3);
          notify();
          return true;
        }
        snapshot();
        const next = '$$\n' + md + '\n$$';
        el.dataset.editing = '1';
        paintBlock(el, next, index);
        state.blocks[index] = next;
        setCaretOffset(el, next.length - 3);
        notify();
        return true;
      }
      case 'table': {
        const el = activeBlockEl();
        const index = el ? indexOfBlock(el) : state.blocks.length - 1;
        const md = '| 列 1 | 列 2 |\n| --- | --- |\n| 内容 | 内容 |';
        insertBlockAfter(index, md, 0);
        const block = editorEl.children[index + 1];
        if (block) {
          const cell = block.querySelector('th, td');
          if (cell) setTableCaret(cell);
        }
        return true;
      }
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        return applyHeading(Number(action.slice(1)));
      case 'paragraph': {
        const el = activeBlockEl();
        if (!el) return false;
        syncAll();
        const index = indexOfBlock(el);
        const md = state.blocks[index] || '';
        const next = md.replace(/^#{1,6}\s+/, '');
        snapshot();
        repaintBlock(el, next);
        setCaretOffset(el, next.length);
        notify();
        return true;
      }
      case 'plain':
        return applyPlain();
      case 'headingUp':
        return changeHeadingLevel(-1);
      case 'headingDown':
        return changeHeadingLevel(1);
      default:
        return false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 鼠标 / 粘贴 / 拖拽                                                   */
  /* ------------------------------------------------------------------ */

  function enterIslandEdit(el) {
    syncAll();
    const index = indexOfBlock(el);
    const md = state.blocks[index] || '';
    el.dataset.editing = '1';
    paintBlock(el, md, index);
    if (el.dataset.kind === 'code') {
      const codeEl = el.querySelector('.code-body code');
      if (codeEl) setCaretOffset(el, codePrefixLength(el) + codeEl.textContent.length);
      else setCaretOffset(el, md.length);
    } else {
      setCaretOffset(el, Math.max(0, md.length - 2));
    }
  }

  // 点击落在编辑器留白（上下内边距、块间空隙、左右边距）时，按坐标把光标放进最近的块
  function placeCaretAtPoint(x, y) {
    const blocks = blockEls().filter((el) => el.classList && el.classList.contains('block'));
    if (!blocks.length) {
      insertBlockElement(0, '', 0);
      return;
    }
    const firstRect = blocks[0].getBoundingClientRect();
    if (y <= firstRect.top) {
      setCaretOffset(blocks[0], 0);
      return;
    }
    const lastEl = blocks[blocks.length - 1];
    const lastRect = lastEl.getBoundingClientRect();
    if (y >= lastRect.bottom) {
      const lastIndex = indexOfBlock(lastEl);
      const lastMd = state.blocks[lastIndex] || '';
      if (!lastMd.trim()) {
        setCaretOffset(lastEl, lastMd.length);
      } else {
        insertBlockAfter(lastIndex, '', 0);
      }
      return;
    }
    let inside = null;
    let above = null;
    blocks.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (y >= rect.top && y < rect.bottom) inside = { el, rect };
      else if (rect.bottom <= y) above = { el, rect };
    });
    if (inside) {
      if (inside.el.dataset.atomic === '1') {
        if (above) {
          const index = indexOfBlock(above.el);
          setCaretOffset(above.el, (state.blocks[index] || '').length);
        }
        return;
      }
      const index = indexOfBlock(inside.el);
      const md = state.blocks[index] || '';
      const atEnd = x > inside.rect.left + inside.rect.width / 2;
      setCaretOffset(inside.el, atEnd ? md.length : 0);
      return;
    }
    if (above) {
      const index = indexOfBlock(above.el);
      setCaretOffset(above.el, (state.blocks[index] || '').length);
    }
  }

  function onMouseDown(event) {
    const target = event.target;

    const anchor = target.closest && target.closest('a');
    if (anchor) {
      const href = anchor.getAttribute('href') || '';
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        if (window.tp && /^(https?:|mailto:)/i.test(href)) window.tp.openExternal(href);
        return;
      }
      if (href.startsWith('#')) {
        event.preventDefault();
        const id = href.slice(1);
        let targetEl = id ? document.getElementById(id) : null;
        if (!targetEl) {
          const match = /^h-(\d+)$/.exec(id);
          if (match) targetEl = editorEl.children[Number(match[1])] || null;
        }
        if (targetEl) {
          targetEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
          targetEl.classList.add('flash');
          window.setTimeout(() => targetEl.classList.remove('flash'), 900);
        }
        return;
      }
    }

    const copy = target.closest && target.closest('.code-copy');
    if (copy) {
      event.preventDefault();
      const block = copy.closest('.block');
      const codeEl = block && block.querySelector('.code-body code');
      const text = codeEl ? codeEl.textContent : '';
      Promise.resolve(window.tp && window.tp.copyText ? window.tp.copyText(text) : navigator.clipboard.writeText(text))
        .then(() => {
          copy.textContent = '已复制';
          window.setTimeout(() => {
            copy.textContent = '复制';
          }, 1200);
        })
        .catch(() => {});
      return;
    }

    const checkbox = target.closest && target.closest('input[type="checkbox"]');
    if (checkbox) {
      event.preventDefault();
      const block = checkbox.closest('.block');
      if (!block) return;
      const index = indexOfBlock(block);
      const md = state.blocks[index] || '';
      const next = /- \[ \]/.test(md)
        ? md.replace('- [ ]', '- [x]')
        : md.replace(/- \[[xX]\]/, '- [ ]');
      if (next !== md) {
        snapshot();
        repaintBlock(block, next);
        notify();
      }
      return;
    }

    const island = target.closest && target.closest('[data-atomic="1"]');
    if (island) {
      const block = island.closest('.block');
      if (block && (block.dataset.kind === 'math' || block.dataset.kind === 'code')) {
        event.preventDefault();
        enterIslandEdit(block);
      }
      return;
    }

    if (target === editorEl || (target.classList && target.classList.contains('block-spacer'))) {
      event.preventDefault();
      placeCaretAtPoint(event.clientX, event.clientY);
      return;
    }

    // 兜底：点击落在文本上但浏览器没有把光标放进块里（例如刚重建过 DOM 的第一次点击）
    if (event.button === 0 && editorEl.contains(target)) {
      const x = event.clientX;
      const y = event.clientY;
      window.setTimeout(() => {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;
        if (blockFromNode(selection.getRangeAt(0).startContainer)) return;
        const range =
          typeof document.caretRangeFromPoint === 'function'
            ? document.caretRangeFromPoint(x, y)
            : null;
        if (!range || !blockFromNode(range.startContainer)) return;
        selection.removeAllRanges();
        selection.addRange(range);
      }, 0);
    }
  }

  async function saveImageFile(file) {
    if (!window.tp) return;
    if (!state.baseDir) {
      window.alert('请先保存文档，图片会存放在文档同目录的 assets 文件夹中。');
      return;
    }
    try {
      const buffer = new Uint8Array(await file.arrayBuffer());
      let ext = (file.type.split('/')[1] || 'png').toLowerCase();
      if (ext === 'jpeg') ext = 'jpg';
      const saved = await window.tp.saveImage({ dir: state.baseDir, ext, data: buffer });
      if (saved && saved.relative) insertText(`![](${saved.relative})`);
    } catch (err) {
      window.alert(`图片保存失败：${err.message}`);
    }
  }

  function onPaste(event) {
    const clipboard = event.clipboardData;
    if (clipboard && clipboard.items) {
      const items = Array.from(clipboard.items);
      const imageItem = items.find((item) => item.type && item.type.startsWith('image/'));
      if (imageItem) {
        event.preventDefault();
        const file = imageItem.getAsFile();
        if (file) saveImageFile(file);
        return;
      }
    }
    const cell = tableCell(event.target);
    if (cell) return;
    const el = activeBlockEl() || blockFromNode(event.target);
    const raw = clipboard ? clipboard.getData('text/plain') : '';
    if (!el || !raw) return;
    event.preventDefault();
    const text = raw.replace(/\r\n?/g, '\n');
    if (el.dataset.kind === 'code') {
      insertRaw(text);
      return;
    }
    const info = blockRange();
    if (!info) return;
    syncAll();
    const md = state.blocks[info.ia] || '';
    if (info.ia !== info.ib) {
      // 多块选区：直接替换为纯文本
      snapshot();
      state.blocks.splice(info.ia, info.ib - info.ia + 1, ...MD.splitBlocks(text));
      renderAll();
      notify();
      return;
    }
    const next = md.slice(0, info.start) + text + md.slice(info.end);
    const pieces = MD.splitBlocks(next);
    snapshot();
    if (pieces.length <= 1) {
      repaintBlock(el, next);
      setCaretOffset(el, info.start + text.length);
    } else {
      state.blocks.splice(info.ia, 1, ...pieces);
      renderAll();
      const target = editorEl.children[info.ia + pieces.length - 1];
      if (target) setCaretOffset(target, (state.blocks[info.ia + pieces.length - 1] || '').length);
    }
    notify();
  }

  function onDragOver(event) {
    if (event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files')) {
      event.preventDefault();
    }
  }

  function onDrop(event) {
    const files = event.dataTransfer && event.dataTransfer.files;
    if (!files || !files.length) return;
    const image = Array.from(files).find((file) => file.type.startsWith('image/'));
    if (!image) return;
    event.preventDefault();
    saveImageFile(image);
  }

  /* ------------------------------------------------------------------ */
  /* 查找替换                                                            */
  /* ------------------------------------------------------------------ */

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function search(query, options) {
    const opts = options || {};
    if (!query) return [];
    let regex;
    try {
      regex = new RegExp(opts.regex ? query : escapeRegExp(query), opts.caseSensitive ? 'g' : 'gi');
    } catch (err) {
      return [];
    }
    const blocks = getBlocks();
    const matches = [];
    blocks.forEach((md, block) => {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(md))) {
        matches.push({ block, start: match.index, end: match.index + match[0].length });
        if (match[0].length === 0) regex.lastIndex += 1;
        if (matches.length >= 5000) return;
      }
    });
    return matches;
  }

  function revealMatch(match) {
    if (!match) return;
    const el = editorEl.children[match.block];
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('flash');
    window.setTimeout(() => el.classList.remove('flash'), 900);
    if (el.dataset.atomic !== '1') setSelection(match.block, match.start, match.block, match.end);
  }

  function replaceMatch(match, replacement) {
    if (!match) return false;
    syncAll();
    const md = state.blocks[match.block];
    if (md == null) return false;
    const next = md.slice(0, match.start) + replacement + md.slice(match.end);
    snapshot();
    repaintBlock(editorEl.children[match.block], next);
    refreshToc();
    notify();
    return true;
  }

  function replaceAll(query, replacement, options) {
    if (!query) return 0;
    const opts = options || {};
    let regex;
    try {
      regex = new RegExp(opts.regex ? query : escapeRegExp(query), opts.caseSensitive ? 'g' : 'gi');
    } catch (err) {
      return 0;
    }
    syncAll();
    let count = 0;
    snapshot();
    state.blocks = state.blocks.map((md) => {
      regex.lastIndex = 0;
      return md.replace(regex, () => {
        count += 1;
        return replacement;
      });
    });
    renderAll();
    notify();
    return count;
  }

  function clearHighlights() {
    if (window.CSS && CSS.highlights) CSS.highlights.delete('zx-search');
  }

  function highlight(query, caseSensitive) {
    clearHighlights();
    if (!query || typeof Highlight === 'undefined' || !window.CSS || !CSS.highlights) return;
    const needle = caseSensitive ? query : query.toLowerCase();
    const ranges = [];
    for (const block of blockEls()) {
      if (block.dataset.atomic === '1') continue;
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const value = node.nodeValue || '';
        const haystack = caseSensitive ? value : value.toLowerCase();
        let from = 0;
        let at = haystack.indexOf(needle, from);
        while (at >= 0) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + needle.length);
          ranges.push(range);
          from = at + needle.length;
          if (ranges.length >= 3000) break;
          at = haystack.indexOf(needle, from);
        }
        if (ranges.length >= 3000) break;
        node = walker.nextNode();
      }
      if (ranges.length >= 3000) break;
    }
    if (ranges.length) CSS.highlights.set('zx-search', new Highlight(...ranges));
  }

  /* ------------------------------------------------------------------ */
  /* 文档级操作 / 对外 API                                                */
  /* ------------------------------------------------------------------ */

  function setContent(text) {
    state.blocks = MD.splitBlocks(text);
    state.history = [];
    state.future = [];
    renderAll({ reset: true });
    const scroller = editorEl && editorEl.parentElement;
    if (scroller) scroller.scrollTop = 0;
  }

  function getBlocks() {
    syncAll();
    return state.blocks.slice();
  }

  function getText() {
    return MD.serialize(getBlocks());
  }

  function undo() {
    syncAll();
    if (!state.history.length) return false;
    state.future.push(state.blocks.slice());
    state.blocks = state.history.pop();
    renderAll();
    refreshToc();
    notify();
    return true;
  }

  function redo() {
    syncAll();
    if (!state.future.length) return false;
    state.history.push(state.blocks.slice());
    state.blocks = state.future.pop();
    renderAll();
    refreshToc();
    notify();
    return true;
  }

  function revealBlock(index) {
    const el = editorEl.children[index];
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('flash');
    window.setTimeout(() => el.classList.remove('flash'), 900);
  }

  function insertText(text) {
    const el = activeBlockEl();
    if (!el) {
      insertBlockAfter(state.blocks.length - 1, text, text.length);
      return;
    }
    syncAll();
    const index = indexOfBlock(el);
    const info = blockRange();
    if (!info) return;
    const md = state.blocks[index] || '';
    const next = md.slice(0, info.start) + text + md.slice(info.end);
    snapshot();
    repaintBlock(el, next);
    setCaretOffset(el, info.start + text.length);
    notify();
  }

  function init(el, options) {
    editorEl = el;
    const opts = options || {};
    onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
    onCaretMove = typeof opts.onCaretMove === 'function' ? opts.onCaretMove : null;
    onActivate = typeof opts.onActivate === 'function' ? opts.onActivate : null;
    if (typeof opts.autoPair === 'boolean') state.autoPair = opts.autoPair;

    initMermaid();

    editorEl.contentEditable = 'true';
    editorEl.setAttribute('role', 'textbox');
    editorEl.setAttribute('aria-multiline', 'true');

    editorEl.addEventListener('keydown', onKeyDown);
    editorEl.addEventListener('mousedown', onMouseDown);
    editorEl.addEventListener('paste', onPaste);
    editorEl.addEventListener('drop', onDrop);
    editorEl.addEventListener('dragover', onDragOver);
    editorEl.addEventListener('input', onInput);
    editorEl.addEventListener('compositionstart', () => {
      state.composing = true;
    });
    editorEl.addEventListener('compositionend', () => {
      state.composing = false;
      const block = activeBlockEl();
      if (block) scheduleRepaint(block);
    });

    document.addEventListener('selectionchange', () => {
      if (!editorEl || caretFrame) return;
      const selection = window.getSelection();
      if (!selection || !selection.rangeCount) return;
      if (!editorEl.contains(selection.getRangeAt(0).startContainer)) return;
      caretFrame = window.requestAnimationFrame(() => {
        caretFrame = 0;
        updateCaretLine();
        updateActiveBlock();
        if (typeof onCaretMove === 'function') onCaretMove();
        if (typeof onActivate === 'function') onActivate();
      });
    });

    renderAll({ reset: true });
  }

  window.Editor = {
    init,
    setContent,
    getText,
    getBlocks,
    getActiveElement() {
      return activeBlockEl();
    },
    setBaseDir(dir) {
      state.baseDir = dir || null;
      blockEls().forEach((el) => {
        if (el.dataset.atomic === '1') return;
        fixImages(el);
      });
    },
    refresh() {
      syncAll();
      initMermaid();
      renderAll();
      refreshToc();
    },
    commit() {
      syncAll();
    },
    focus() {
      const el = editorEl.children[0];
      if (el) setCaretOffset(el, 0);
    },
    isEditing() {
      return Boolean(activeBlockEl());
    },
    activate(index) {
      const el = editorEl.children[index];
      if (el) setCaretOffset(el, 0);
    },
    revealBlock,
    insertText,
    undo,
    redo,
    applyFormat,
    copyMarkdown() {
      return copySelectionMarkdown();
    },
    search,
    replaceMatch,
    replaceAll,
    highlight,
    clearHighlights,
    revealMatch,
    setAutoPair(value) {
      state.autoPair = Boolean(value);
    },
  };
})();
