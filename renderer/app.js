/**
 * app.js — 文件树、保存、主题、查找替换、源码模式、快速打开与导出
 */
(() => {
  'use strict';

  const api = window.tp || null;
  const byId = (id) => document.getElementById(id);

  const els = {
    app: byId('app'),
    sidebar: byId('sidebar'),
    editor: byId('editor'),
    editorScroll: byId('editor-scroll'),
    fileTree: byId('file-tree'),
    treeEmpty: byId('tree-empty'),
    outline: byId('outline'),
    outlineEmpty: byId('outline-empty'),
    workspaceName: byId('workspace-name'),
    panelFiles: byId('panel-files'),
    panelOutline: byId('panel-outline'),
    sidebarSearch: byId('sidebar-search'),
    btnTheme: byId('btn-theme'),
    btnSidebarToggle: byId('btn-sidebar-toggle'),
    statusFile: byId('status-file'),
    statusDirty: byId('status-dirty'),
    statusStats: byId('status-stats'),
    statusMode: byId('status-mode'),
    resizer: byId('resizer'),
    hljsLight: byId('hljs-light'),
    hljsDark: byId('hljs-dark'),
    tabs: Array.from(document.querySelectorAll('.tab-btn')),
    sourceEditor: byId('source-editor'),
    findbar: byId('findbar'),
    findInput: byId('find-input'),
    findCount: byId('find-count'),
    findPrev: byId('find-prev'),
    findNext: byId('find-next'),
    findClose: byId('find-close'),
    replaceRow: byId('replace-row'),
    replaceInput: byId('replace-input'),
    replaceOne: byId('replace-one'),
    replaceAll: byId('replace-all'),
    quickopen: byId('quickopen'),
    quickopenInput: byId('quickopen-input'),
    quickopenList: byId('quickopen-list'),
    prefsModal: byId('prefs-modal'),
    prefsTheme: byId('prefs-theme'),
    prefsFontSize: byId('prefs-font-size'),
    prefsFontFamily: byId('prefs-font-family'),
    prefsAutosave: byId('prefs-autosave'),
    prefsAutopair: byId('prefs-autopair'),
    prefsSpellcheck: byId('prefs-spellcheck'),
    prefsPandoc: byId('prefs-pandoc'),
    prefsClose: byId('prefs-close'),
    prefsNav: Array.from(document.querySelectorAll('.prefs-nav button')),
    prefsSections: Array.from(document.querySelectorAll('.prefs-body section')),
    contextMenu: byId('context-menu'),
    promptModal: byId('prompt-modal'),
    promptInput: byId('prompt-input'),
    promptTitle: byId('prompt-title'),
    promptOk: byId('prompt-ok'),
    promptCancel: byId('prompt-cancel'),
    aboutModal: byId('about-modal'),
    aboutMain: byId('about-main'),
    aboutLicenseView: byId('about-license-view'),
    aboutLicense: byId('about-license'),
    aboutClose: byId('about-close'),
    themeCss: byId('theme-css'),
  };

  const state = {
    filePath: null,
    folderPath: null,
    dirty: false,
    saveTimer: null,
    outlineTimer: null,
    statusTimer: null,
    findTimer: null,
    centerTimer: null,
    searchTimer: null,
    theme: 'light',
    themeName: 'light',
    fontSize: 16,
    fontFamily: 'system',
    autoSave: true,
    autoPair: true,
    spellCheck: false,
    treeNodes: [],
    sidebarQuery: '',
    sourceMode: false,
    focusMode: false,
    typewriter: false,
    themes: [],
    promptResolve: null,
  };

  const find = { matches: [], index: -1, query: '' };
  const quick = { files: [], results: [], index: 0 };
  const toggleGuard = { source: 0, focus: 0, typewriter: 0 };

  function guarded(kind, action) {
    const now = Date.now();
    if (now - (toggleGuard[kind] || 0) < 150) return;
    toggleGuard[kind] = now;
    action();
  }

  const DEMO = `# Terseq

一个模仿 Typora 的极简 Markdown 编辑器。

[TOC]

## 即时渲染

光标离开后，块会立刻变成排版结果；光标回来时，只显示当前行的语法标记，其余行保持渲染外观。

- 支持 **加粗**、*斜体*、~~删除线~~、==高亮== 和 \`行内代码\`
- 支持任务列表
- [x] 块级即时渲染
- [x] 行内实时样式
- [ ] 更多细节打磨

> 少即是多。  
> 第二行是软换行。

\`\`\`js
function greet(name) {
  return \`Hello, \${name}\`;
}
\`\`\`

| 层级 | 职责 |
| --- | --- |
| 表现层 | 渲染与主题 |
| 编辑内核 | 解析与块模型 |

行内公式 $E = mc^2$ 也可以，脚注示例[^1]。

---

点击任意段落开始编辑，点击别处查看渲染结果。

[^1]: 这是脚注内容，支持 **行内样式**。`;

  /* ------------------------------------------------------------------ */
  /* 工具                                                                */
  /* ------------------------------------------------------------------ */

  function basename(filePath) {
    const index = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
    return index >= 0 ? filePath.slice(index + 1) : filePath;
  }

  function tabletLayout() {
    return window.matchMedia('(pointer: coarse), (max-width: 1024px)').matches;
  }

  function dirname(filePath) {
    const index = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
    return index > 0 ? filePath.slice(0, index) : '';
  }

  function projectRoot() {
    let pathname = decodeURIComponent(window.location.pathname);
    if (/^\/[A-Za-z]:/.test(pathname)) pathname = pathname.slice(1);
    return pathname.replace(/\/renderer\/index\.html$/, '');
  }

  async function readAsset(relativePath) {
    if (!api) return '';
    try {
      const data = await api.readFile(`${projectRoot()}/${relativePath}`);
      return data.content;
    } catch (err) {
      return '';
    }
  }

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function countStats(text) {
    const cjk = (text.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) || []).length;
    const latin = (
      text
        .replace(/[\u3400-\u4dbf\u4e00-\u9fff]/g, ' ')
        .match(/[A-Za-z0-9_'-]+/g) || []
    ).length;
    return {
      words: cjk + latin,
      chars: text.length,
      lines: text === '' ? 0 : text.split('\n').length,
    };
  }

  function flashStatus(message) {
    if (state.statusTimer) clearTimeout(state.statusTimer);
    els.statusStats.textContent = message;
    state.statusTimer = window.setTimeout(() => {
      state.statusTimer = null;
      updateStats();
    }, 3200);
  }

  function getDocText() {
    return state.sourceMode ? els.sourceEditor.value : Editor.getText();
  }

  /* ------------------------------------------------------------------ */
  /* 状态栏 / 标题                                                        */
  /* ------------------------------------------------------------------ */

  function updateTitle() {
    const name = state.filePath ? basename(state.filePath) : '未命名';
    const prefix = state.dirty ? '● ' : '';
    if (api) api.setTitle(`${prefix}${name} — Terseq`);
    els.statusFile.textContent = name;
    els.statusFile.title = state.filePath || '';
    els.statusDirty.textContent = state.dirty ? '●' : '';
    els.statusDirty.title = state.dirty ? '未保存' : '';
  }

  function updateModeLabel() {
    const labels = [];
    if (state.sourceMode) labels.push('源码');
    if (state.focusMode) labels.push('专注');
    if (state.typewriter) labels.push('打字机');
    els.statusMode.textContent = labels.join(' · ');
  }

  function updateStats() {
    if (state.statusTimer) return;
    const stats = countStats(getDocText());
    els.statusStats.textContent = `${stats.words} 字 · ${stats.chars} 字符 · ${stats.lines} 行`;
  }

  function setDirty(dirty) {
    if (state.dirty === dirty) return;
    state.dirty = dirty;
    updateTitle();
  }

  function scheduleOutline() {
    if (state.outlineTimer) clearTimeout(state.outlineTimer);
    state.outlineTimer = window.setTimeout(() => {
      state.outlineTimer = null;
      rebuildOutline();
    }, 220);
  }

  function handleChange() {
    setDirty(true);
    updateStats();
    scheduleOutline();
    if (state.saveTimer) clearTimeout(state.saveTimer);
    if (!state.autoSave) return;
    state.saveTimer = window.setTimeout(() => {
      state.saveTimer = null;
      autoSave();
    }, 900);
  }

  async function autoSave() {
    if (!api || !state.filePath || !state.dirty) return;
    const snapshot = getDocText();
    try {
      await api.writeFile(state.filePath, snapshot);
      if (getDocText() === snapshot) {
        setDirty(false);
        updateTitle();
      }
    } catch (err) {
      /* 自动保存失败时保留未保存标记 */
    }
  }

  /* ------------------------------------------------------------------ */
  /* 文件                                                                */
  /* ------------------------------------------------------------------ */

  function confirmDiscard() {
    if (!state.dirty) return true;
    return window.confirm('当前文档还有未保存的修改，仍要继续吗？');
  }

  function discardSourceMode() {
    if (!state.sourceMode) return;
    state.sourceMode = false;
    els.sourceEditor.classList.add('is-hidden');
    els.editorScroll.classList.remove('is-hidden');
    document.body.classList.remove('source-mode');
    updateModeLabel();
  }

  async function openPath(filePath, options = {}) {
    if (!api) return;
    if (!options.silent && !confirmDiscard()) return;
    discardSourceMode();
    const data = await api.readFile(filePath);
    Editor.commit();
    Editor.setBaseDir(data.dir);
    Editor.setContent(data.content);
    state.filePath = data.path;
    setDirty(false);
    updateTitle();
    updateStats();
    rebuildOutline();
    highlightActiveFile();
    if (api) api.setSettings({ lastFile: data.path });
  }

  async function openFileDialog() {
    if (!api) return;
    const picked = await api.openFile();
    if (!picked) return;
    try {
      await openPath(picked);
    } catch (err) {
      window.alert(`无法打开文件：${err.message}`);
    }
  }

  async function openFolderDialog() {
    if (!api) return;
    const picked = await api.openFolder();
    if (!picked) return;
    state.folderPath = picked;
    els.workspaceName.textContent = basename(picked);
    api.setSettings({ lastFolder: picked });
    await refreshTree();
  }

  async function newFile() {
    if (!confirmDiscard()) return;
    discardSourceMode();
    Editor.commit();
    Editor.setBaseDir(null);
    Editor.setContent('');
    state.filePath = null;
    setDirty(false);
    updateTitle();
    updateStats();
    rebuildOutline();
    highlightActiveFile();
  }

  async function save(options = {}) {
    if (!api) return;
    const text = getDocText();
    if (!state.filePath || options.saveAs) {
      const suggested = state.filePath
        ? state.filePath
        : state.folderPath
        ? `${state.folderPath}\\未命名.md`
        : '未命名.md';
      const target = await api.saveAs(text, suggested);
      if (!target) return;
      state.filePath = target;
      Editor.setBaseDir(dirname(target));
      if (!state.folderPath) {
        state.folderPath = dirname(target);
        els.workspaceName.textContent = basename(state.folderPath) || '文件夹';
        api.setSettings({ lastFolder: state.folderPath });
        await refreshTree();
      }
      api.setSettings({ lastFile: target });
    } else {
      await api.writeFile(state.filePath, text);
    }
    setDirty(false);
    updateTitle();
    flashStatus('已保存');
    highlightActiveFile();
  }

  /* ------------------------------------------------------------------ */
  /* 文件树                                                              */
  /* ------------------------------------------------------------------ */

  function treeEmpty(show, text) {
    els.fileTree.style.display = show ? 'none' : '';
    els.treeEmpty.style.display = show ? '' : 'none';
    if (text) els.treeEmpty.textContent = text;
  }

  function renderNodes(nodes, container, depth) {
    nodes.forEach((node) => {
      if (node.type === 'dir') {
        const row = document.createElement('div');
        row.className = 'tree-row';
        row.dataset.path = node.path;
        row.dataset.type = 'dir';
        row.style.paddingLeft = `${10 + depth * 14}px`;
        row.title = node.path;
        row.innerHTML =
          '<svg class="chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
        const label = document.createElement('span');
        label.className = 'label';
        label.textContent = node.name;
        row.appendChild(label);

        const children = document.createElement('div');
        children.className = 'tree-children';
        renderNodes(node.children, children, depth + 1);

        row.addEventListener('click', () => {
          row.classList.toggle('collapsed');
          children.classList.toggle('is-hidden');
        });
        attachTreeContextMenu(row, node);

        container.appendChild(row);
        container.appendChild(children);
        return;
      }

      const row = document.createElement('div');
      row.className = 'tree-row';
      row.dataset.path = node.path;
      row.dataset.type = 'file';
      row.style.paddingLeft = `${10 + depth * 14 + 17}px`;
      row.title = node.path;

      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.textContent = '·';
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = node.name;
      row.appendChild(dot);
      row.appendChild(label);

      row.addEventListener('click', () => {
        openPath(node.path)
          .then(() => {
            if (tabletLayout()) toggleSidebar(false);
          })
          .catch((err) => window.alert(`无法打开文件：${err.message}`));
      });
      attachTreeContextMenu(row, node);

      if (node.path === state.filePath) row.classList.add('active');
      container.appendChild(row);
    });
  }

  async function refreshTree() {
    if (!api || !state.folderPath) {
      treeEmpty(true, '打开一个文件夹开始整理笔记');
      return;
    }
    try {
      const nodes = await api.readDir(state.folderPath);
      state.treeNodes = nodes;
      if (els.workspaceName) els.workspaceName.textContent = basename(state.folderPath);
      paintTree();
    } catch (err) {
      els.fileTree.innerHTML = '';
      treeEmpty(true, '无法读取文件夹');
    }
  }

  function highlightActiveFile() {
    els.fileTree.querySelectorAll('.tree-row').forEach((row) => {
      row.classList.toggle('active', Boolean(row.dataset.path) && row.dataset.path === state.filePath);
    });
  }

  /* ------------------------------------------------------------------ */
  /* 右键菜单 / 输入框                                                    */
  /* ------------------------------------------------------------------ */

  function hideContextMenu() {
    els.contextMenu.classList.add('is-hidden');
    els.contextMenu.innerHTML = '';
  }

  function showContextMenu(x, y, items) {
    els.contextMenu.innerHTML = '';
    items.forEach((item) => {
      if (item.type === 'sep') {
        const sep = document.createElement('div');
        sep.className = 'sep';
        els.contextMenu.appendChild(sep);
        return;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = item.label;
      button.addEventListener('click', () => {
        hideContextMenu();
        item.action();
      });
      els.contextMenu.appendChild(button);
    });
    els.contextMenu.classList.remove('is-hidden');
    const rect = els.contextMenu.getBoundingClientRect();
    const left = Math.min(x, window.innerWidth - rect.width - 8);
    const top = Math.min(y, window.innerHeight - rect.height - 8);
    els.contextMenu.style.left = `${Math.max(4, left)}px`;
    els.contextMenu.style.top = `${Math.max(4, top)}px`;
  }

  function askText(title, defaultValue) {
    return new Promise((resolve) => {
      state.promptResolve = resolve;
      els.promptTitle.textContent = title;
      els.promptInput.value = defaultValue || '';
      els.promptModal.classList.remove('is-hidden');
      window.setTimeout(() => {
        els.promptInput.focus();
        els.promptInput.select();
      }, 0);
    });
  }

  function finishPrompt(value) {
    els.promptModal.classList.add('is-hidden');
    const resolve = state.promptResolve;
    state.promptResolve = null;
    if (resolve) resolve(value);
  }

  async function createFileIn(dir) {
    if (!api) return;
    const name = await askText('新建文件', '未命名.md');
    if (!name) return;
    try {
      const target = await api.createFile(dir, name);
      await refreshTree();
      await openPath(target);
    } catch (err) {
      window.alert(`新建文件失败：${err.message}`);
    }
  }

  async function createFolderIn(dir) {
    if (!api) return;
    const name = await askText('新建文件夹', '新文件夹');
    if (!name) return;
    try {
      await api.createDir(dir, name);
      await refreshTree();
    } catch (err) {
      window.alert(`新建文件夹失败：${err.message}`);
    }
  }

  async function renameNode(node) {
    if (!api) return;
    const name = await askText('重命名', node.name);
    if (!name || name === node.name) return;
    try {
      const next = await api.rename(node.path, name);
      if (state.filePath === node.path) {
        state.filePath = next;
        updateTitle();
      }
      if (state.folderPath === node.path) {
        state.folderPath = next;
        els.workspaceName.textContent = basename(next);
      }
      await refreshTree();
      highlightActiveFile();
    } catch (err) {
      window.alert(`重命名失败：${err.message}`);
    }
  }

  function attachTreeContextMenu(row, node) {
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const items = [];
      if (node.type === 'file') {
        items.push({ label: '打开', action: () => openPath(node.path) });
        items.push({
          label: '在新窗口打开',
          action: () => api && api.openInNewWindow(node.path),
        });
      } else {
        items.push({ label: '新建文件…', action: () => createFileIn(node.path) });
        items.push({ label: '新建文件夹…', action: () => createFolderIn(node.path) });
      }
      items.push({ type: 'sep' });
      items.push({
        label: '在资源管理器中显示',
        action: () => api && api.showItem(node.path),
      });
      items.push({ label: '重命名…', action: () => renameNode(node) });
      showContextMenu(event.clientX, event.clientY, items);
    });
  }

  async function insertImageDialog() {
    if (!api) return;
    const dir = state.filePath ? dirname(state.filePath) : state.folderPath;
    if (!dir) {
      window.alert('请先保存文档，图片会复制到文档同目录的 assets 文件夹。');
      return;
    }
    const result = await api.pickImage(dir);
    if (!result || result.canceled) return;
    if (result.error) {
      window.alert(result.error);
      return;
    }
    if (result.relative) Editor.insertText(`![](${result.relative})`);
  }

  /* ------------------------------------------------------------------ */
  /* 侧栏即时搜索（文件与大纲模糊匹配）                                    */
  /* ------------------------------------------------------------------ */

  function fuzzyMatch(text, query) {
    const haystack = String(text || '').toLowerCase();
    const needle = String(query || '').trim().toLowerCase();
    if (!needle) return true;
    if (haystack.includes(needle)) return true;
    let index = 0;
    for (const char of haystack) {
      if (char === needle[index]) index += 1;
      if (index === needle.length) return true;
    }
    return false;
  }

  function filterNodes(nodes, query) {
    const result = [];
    nodes.forEach((node) => {
      if (node.type === 'dir') {
        const children = filterNodes(node.children || [], query);
        const hit = fuzzyMatch(node.name, query);
        if (hit || children.length) {
          result.push({ ...node, children: hit ? node.children : children });
        }
        return;
      }
      if (fuzzyMatch(node.name, query)) result.push(node);
    });
    return result;
  }

  function paintTree() {
    const query = state.sidebarQuery || '';
    if (!state.folderPath || !state.treeNodes.length) {
      els.fileTree.innerHTML = '';
      treeEmpty(true, state.folderPath ? '这个文件夹里还没有 Markdown 文件' : '打开一个文件夹开始整理笔记');
      return;
    }
    const nodes = query ? filterNodes(state.treeNodes, query) : state.treeNodes;
    els.fileTree.innerHTML = '';
    renderNodes(nodes, els.fileTree, 0);
    els.treeEmpty.style.display = 'none';
    els.fileTree.style.display = '';
    if (!nodes.length) treeEmpty(true, '没有匹配的文件');
    highlightActiveFile();
  }

  function applySidebarQuery(value) {
    state.sidebarQuery = value;
    const active = els.tabs.find((tab) => tab.classList.contains('is-active'));
    if (active && active.dataset.panel === 'outline') rebuildOutline();
    else paintTree();
  }

  function openSidebarSearch() {
    if (els.app.classList.contains('sidebar-hidden')) toggleSidebar(true);
    els.sidebarSearch.focus();
    els.sidebarSearch.select();
  }

  /* ------------------------------------------------------------------ */
  /* 大纲                                                                */
  /* ------------------------------------------------------------------ */

  function outlineItems() {
    if (state.sourceMode) {
      const lines = els.sourceEditor.value.split('\n');
      const items = [];
      lines.forEach((line, index) => {
        const match = /^(#{1,6})\s+(.*)$/.exec(line);
        if (match) {
          items.push({
            level: match[1].length,
            text: match[2].replace(/[*_`~\[\]]/g, '').trim(),
            line: index,
          });
        }
      });
      return items;
    }
    const blocks = Editor.getBlocks();
    const items = [];
    blocks.forEach((md, index) => {
      String(md)
        .split('\n')
        .forEach((line) => {
          const match = /^(#{1,6})\s+(.*)$/.exec(line);
          if (match) {
            items.push({
              level: match[1].length,
              text: match[2].replace(/[*_`~\[\]]/g, '').trim(),
              index,
            });
          }
        });
    });
    return items;
  }

  function focusSourceLine(line) {
    const lines = els.sourceEditor.value.split('\n');
    let offset = 0;
    for (let i = 0; i < line && i < lines.length; i += 1) offset += lines[i].length + 1;
    els.sourceEditor.focus();
    els.sourceEditor.setSelectionRange(offset, offset + (lines[line] ? lines[line].length : 0));
    const lineHeight = parseFloat(getComputedStyle(els.sourceEditor).lineHeight) || 24;
    els.sourceEditor.scrollTop = Math.max(0, (line - 3) * lineHeight);
  }

  function rebuildOutline() {
    const query = state.sidebarQuery || '';
    const items = outlineItems().filter((item) => !query || fuzzyMatch(item.text, query));

    els.outline.innerHTML = '';
    if (items.length === 0) {
      els.outlineEmpty.style.display = '';
      els.outlineEmpty.textContent = query ? '没有匹配的标题' : '当前文档没有标题';
    } else {
      els.outlineEmpty.style.display = 'none';
    }

    items.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'tree-row outline-row';
      row.style.paddingLeft = `${10 + (item.level - 1) * 14}px`;
      row.title = item.text;
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = item.text || '（空标题）';
      row.appendChild(label);
      row.addEventListener('click', () => {
        if (state.sourceMode) focusSourceLine(item.line || 0);
        else Editor.revealBlock(item.index);
      });
      els.outline.appendChild(row);
    });
  }

  /* ------------------------------------------------------------------ */
  /* 视图                                                                */
  /* ------------------------------------------------------------------ */

  function switchPanel(name) {
    els.tabs.forEach((tab) => tab.classList.toggle('is-active', tab.dataset.panel === name));
    els.panelFiles.classList.toggle('is-hidden', name !== 'files');
    els.panelOutline.classList.toggle('is-hidden', name !== 'outline');
  }

  function toggleSidebar(force) {
    const hidden = els.app.classList.contains('sidebar-hidden');
    const shouldShow = force === undefined ? hidden : force;
    els.app.classList.toggle('sidebar-hidden', !shouldShow);
    if (api) api.setSettings({ sidebarVisible: shouldShow });
  }

  async function loadThemes() {
    let list = [
      { name: 'light', label: '浅色' },
      { name: 'dark', label: '深色' },
    ];
    if (api && api.listThemes) {
      try {
        const remote = await api.listThemes();
        if (remote && remote.length) list = remote;
      } catch (err) {
        /* ignore */
      }
    }
    state.themes = list;
    if (els.prefsTheme) {
      els.prefsTheme.innerHTML = '';
      list.forEach((theme) => {
        const option = document.createElement('option');
        option.value = theme.name;
        option.textContent = theme.label;
        els.prefsTheme.appendChild(option);
      });
      els.prefsTheme.value = state.themeName;
    }
  }

  async function applyTheme(name) {
    const target = name || 'light';
    if (target === 'light' || target === 'dark') {
      state.themeName = target;
      state.theme = target;
      document.documentElement.dataset.theme = target;
      if (els.themeCss) els.themeCss.textContent = '';
    } else {
      state.themeName = target;
      let css = '';
      if (api && api.readTheme) {
        try {
          css = await api.readTheme(target);
        } catch (err) {
          css = '';
        }
      }
      if (els.themeCss) els.themeCss.textContent = css || '';
      document.documentElement.dataset.theme = 'custom';
      state.theme =
        /color-scheme:\s*dark/i.test(css) || target === 'night' ? 'dark' : 'light';
    }

    document.body.classList.toggle('theme-dark', state.theme === 'dark');
    els.hljsDark.disabled = state.theme !== 'dark';
    els.hljsLight.disabled = state.theme === 'dark';
    if (api) api.setSettings({ theme: state.themeName });
    if (els.prefsTheme && els.prefsTheme.options.length) els.prefsTheme.value = state.themeName;
    if (typeof Editor !== 'undefined' && Editor.refresh) Editor.refresh();
  }

  function applyFontSize(size) {
    state.fontSize = Math.min(28, Math.max(12, Number(size) || 16));
    document.documentElement.style.setProperty('--editor-size', `${state.fontSize}px`);
    api && api.setSettings({ fontSize: state.fontSize });
    if (els.prefsFontSize) els.prefsFontSize.value = String(state.fontSize);
  }

  function applyFontFamily(family) {
    state.fontFamily = family || 'system';
    const map = {
      system: '',
      serif: '"Georgia", "Songti SC", "SimSun", serif',
      kai: '"Kaiti SC", "KaiTi", "STKaiti", serif',
      mono: 'var(--font-code, "JetBrains Mono", Consolas, monospace)',
    };
    const value = map[state.fontFamily];
    if (value) document.documentElement.style.setProperty('--font-text', value);
    else document.documentElement.style.removeProperty('--font-text');
    api && api.setSettings({ fontFamily: state.fontFamily });
    if (els.prefsFontFamily) els.prefsFontFamily.value = state.fontFamily;
  }

  function showPrefsSection(name) {
    els.prefsNav.forEach((button) => {
      button.classList.toggle('is-active', button.dataset.section === name);
    });
    els.prefsSections.forEach((section) => {
      section.classList.toggle('is-hidden', section.dataset.section !== name);
    });
  }

  function populatePrefs() {
    if (els.prefsAutosave) els.prefsAutosave.checked = state.autoSave;
    if (els.prefsAutopair) els.prefsAutopair.checked = state.autoPair;
    if (els.prefsSpellcheck) els.prefsSpellcheck.checked = state.spellCheck;
    if (els.prefsFontFamily) els.prefsFontFamily.value = state.fontFamily;
    if (els.prefsFontSize) els.prefsFontSize.value = String(state.fontSize);
    if (els.prefsTheme) els.prefsTheme.value = state.themeName;
  }

  function openPreferences() {
    els.prefsModal.classList.remove('is-hidden');
    showPrefsSection('appearance');
    populatePrefs();
    if (api && api.getInfo) {
      api
        .getInfo()
        .then((info) => {
          if (els.prefsPandoc) {
            els.prefsPandoc.textContent = info.pandocVersion
              ? `已检测到 ${info.pandocVersion}`
              : '未检测到（Word/EPUB/LaTeX 导出不可用）';
          }
        })
        .catch(() => {});
    }
  }

  function closePreferences() {
    els.prefsModal.classList.add('is-hidden');
  }

  function openAbout() {
    els.aboutMain.classList.remove('is-hidden');
    els.aboutLicenseView.classList.add('is-hidden');
    els.aboutModal.classList.remove('is-hidden');
  }

  function closeAbout() {
    els.aboutModal.classList.add('is-hidden');
    Editor.focus();
  }

  function toggleSidebarWidth(width) {
    applySidebarWidth(width);
  }

  function applySidebarWidth(width) {
    const value = Math.min(420, Math.max(170, Number(width) || 240));
    document.documentElement.style.setProperty('--sidebar-width', `${value}px`);
  }

  function toggleFocusMode(force) {
    state.focusMode = force === undefined ? !state.focusMode : Boolean(force);
    document.body.classList.toggle('focus-mode', state.focusMode);
    updateModeLabel();
    api && api.setSettings({ focusMode: state.focusMode });
  }

  function toggleTypewriter(force) {
    state.typewriter = force === undefined ? !state.typewriter : Boolean(force);
    updateModeLabel();
    api && api.setSettings({ typewriter: state.typewriter });
    if (state.typewriter) scheduleCenter();
  }

  function centerActive() {
    if (!state.typewriter) return;
    const el = Editor.getActiveElement();
    if (!el) return;
    const scroller = els.editorScroll;
    const rect = el.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const delta = rect.top + Math.min(rect.height, 80) / 2 - (box.top + box.height * 0.45);
    if (Math.abs(delta) > 2) scroller.scrollTop += delta;
  }

  function scheduleCenter() {
    if (state.centerTimer) return;
    state.centerTimer = window.setTimeout(() => {
      state.centerTimer = null;
      centerActive();
    }, 60);
  }

  function enterSourceMode() {
    if (state.sourceMode) return;
    Editor.commit();
    state.sourceMode = true;
    els.sourceEditor.value = Editor.getText();
    els.editorScroll.classList.add('is-hidden');
    els.sourceEditor.classList.remove('is-hidden');
    document.body.classList.add('source-mode');
    updateModeLabel();
    updateStats();
    scheduleOutline();
    els.sourceEditor.focus();
  }

  function exitSourceMode() {
    if (!state.sourceMode) return;
    const value = els.sourceEditor.value;
    const changed = value !== Editor.getText();
    state.sourceMode = false;
    els.sourceEditor.classList.add('is-hidden');
    els.editorScroll.classList.remove('is-hidden');
    document.body.classList.remove('source-mode');
    Editor.setContent(value);
    updateModeLabel();
    if (changed) handleChange();
    else {
      updateStats();
      scheduleOutline();
    }
  }

  function toggleSourceMode() {
    if (state.sourceMode) exitSourceMode();
    else enterSourceMode();
  }

  /* ------------------------------------------------------------------ */
  /* 查找替换                                                            */
  /* ------------------------------------------------------------------ */

  function selectSourceMatch() {
    const match = find.matches[find.index];
    if (!match) return;
    els.sourceEditor.setSelectionRange(match.start, match.end);
    const before = els.sourceEditor.value.slice(0, match.start);
    const line = before.split('\n').length - 1;
    const lineHeight = parseFloat(getComputedStyle(els.sourceEditor).lineHeight) || 24;
    els.sourceEditor.scrollTop = Math.max(0, (line - 4) * lineHeight);
    els.findInput.focus();
  }

  function updateFindCount() {
    const total = find.matches.length;
    els.findCount.textContent = total ? `${find.index + 1} / ${total}` : '0 / 0';
  }

  function runFind(query) {
    find.query = query || '';
    if (!find.query) {
      find.matches = [];
      find.index = -1;
      updateFindCount();
      Editor.clearHighlights();
      return;
    }

    if (state.sourceMode) {
      const needle = find.query.toLowerCase();
      const haystack = els.sourceEditor.value.toLowerCase();
      const matches = [];
      let from = 0;
      let at = haystack.indexOf(needle, from);
      while (at >= 0) {
        matches.push({ start: at, end: at + find.query.length });
        from = at + Math.max(1, find.query.length);
        if (matches.length >= 2000) break;
        at = haystack.indexOf(needle, from);
      }
      find.matches = matches;
      find.index = matches.length ? 0 : -1;
      updateFindCount();
      if (find.index >= 0) selectSourceMatch();
      return;
    }

    find.matches = Editor.search(find.query);
    find.index = find.matches.length ? 0 : -1;
    updateFindCount();
    Editor.highlight(find.query);
    if (find.index >= 0) Editor.revealMatch(find.matches[find.index]);
  }

  function moveFind(direction) {
    if (!find.matches.length) return;
    find.index = (find.index + direction + find.matches.length) % find.matches.length;
    updateFindCount();
    if (state.sourceMode) {
      selectSourceMatch();
      return;
    }
    Editor.highlight(find.query);
    Editor.revealMatch(find.matches[find.index]);
  }

  function showFind(replaceMode) {
    Editor.commit();
    els.findbar.classList.remove('is-hidden');
    els.replaceRow.classList.toggle('is-hidden', !replaceMode);
    const selected = window.getSelection() ? window.getSelection().toString() : '';
    if (selected && !selected.includes('\n')) els.findInput.value = selected;
    els.findInput.focus();
    els.findInput.select();
    runFind(els.findInput.value);
  }

  function hideFind() {
    els.findbar.classList.add('is-hidden');
    Editor.clearHighlights();
    find.matches = [];
    find.index = -1;
    find.query = '';
    updateFindCount();
    Editor.commit();
  }

  function replaceCurrent() {
    const replacement = els.replaceInput.value;
    if (!find.matches.length) return;
    const match = find.matches[find.index];
    if (state.sourceMode) {
      const text = els.sourceEditor.value;
      els.sourceEditor.value =
        text.slice(0, match.start) + replacement + text.slice(match.end);
      if (!state.dirty) setDirty(true);
      handleChange();
    } else {
      Editor.replaceMatch(match, replacement);
    }
    runFind(find.query);
    flashStatus('已替换 1 处');
  }

  function replaceAllMatches() {
    const replacement = els.replaceInput.value;
    if (!find.query) return;
    let count = 0;
    if (state.sourceMode) {
      const regex = new RegExp(escapeRegExp(find.query), 'gi');
      const text = els.sourceEditor.value;
      els.sourceEditor.value = text.replace(regex, () => {
        count += 1;
        return replacement;
      });
      if (count) handleChange();
    } else {
      count = Editor.replaceAll(find.query, replacement);
    }
    runFind(find.query);
    flashStatus(`已替换 ${count} 处`);
  }

  /* ------------------------------------------------------------------ */
  /* 快速打开                                                            */
  /* ------------------------------------------------------------------ */

  function flattenFiles(nodes, out) {
    nodes.forEach((node) => {
      if (node.type === 'dir') flattenFiles(node.children || [], out);
      else out.push(node);
    });
    return out;
  }

  function closeQuickOpen() {
    els.quickopen.classList.add('is-hidden');
    els.quickopenInput.value = '';
  }

  function paintQuickList() {
    els.quickopenList.innerHTML = '';
    quick.results.forEach((file, index) => {
      const row = document.createElement('div');
      row.className = `quickopen-item${index === quick.index ? ' active' : ''}`;
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = file.name;
      const pathEl = document.createElement('span');
      pathEl.className = 'path';
      pathEl.textContent = dirname(file.path);
      row.appendChild(name);
      row.appendChild(pathEl);
      row.addEventListener('mousedown', (event) => {
        event.preventDefault();
        closeQuickOpen();
        openPath(file.path).catch((err) => window.alert(`无法打开文件：${err.message}`));
      });
      els.quickopenList.appendChild(row);
    });
  }

  function filterQuick(query) {
    const needle = query.toLowerCase().trim();
    quick.results = quick.files
      .filter(
        (file) =>
          !needle ||
          file.name.toLowerCase().includes(needle) ||
          file.path.toLowerCase().includes(needle)
      )
      .slice(0, 60);
    quick.index = 0;
    paintQuickList();
  }

  function openQuickOpen() {
    quick.files = flattenFiles(state.treeNodes, []);
    if (!quick.files.length) {
      flashStatus('请先打开一个文件夹');
      return;
    }
    els.quickopen.classList.remove('is-hidden');
    els.quickopenInput.value = '';
    filterQuick('');
    els.quickopenInput.focus();
  }

  function chooseQuick(direction) {
    if (!quick.results.length) return;
    quick.index = (quick.index + direction + quick.results.length) % quick.results.length;
    paintQuickList();
    const active = els.quickopenList.querySelector('.quickopen-item.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  function openQuickSelection() {
    const file = quick.results[quick.index];
    if (!file) return;
    closeQuickOpen();
    openPath(file.path).catch((err) => window.alert(`无法打开文件：${err.message}`));
  }

  /* ------------------------------------------------------------------ */
  /* 导出                                                                */
  /* ------------------------------------------------------------------ */

  const EXPORT_BASE_CSS = `
    :root { color-scheme: light; }
    body {
      margin: 0;
      color: #333333;
      background: #ffffff;
      font-family: "Open Sans", "Clear Sans", "Helvetica Neue", Helvetica, Arial, "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
      font-size: 16px;
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
    }
    .markdown-body { max-width: 860px; margin: 0 auto; padding: 12px 6px; }
    h1, h2, h3, h4, h5, h6 { font-weight: bold; }
    h1 { font-size: 2.25em; line-height: 1.2; margin: 1.2em 0 0.6em; padding-bottom: 0.3em; border-bottom: 1px solid #eee; }
    h2 { font-size: 1.75em; line-height: 1.225; margin: 1.2em 0 0.6em; padding-bottom: 0.3em; border-bottom: 1px solid #eee; }
    h3 { font-size: 1.5em; line-height: 1.43; margin: 1em 0 0.5em; }
    h4 { font-size: 1.25em; margin: 0.8em 0 0.4em; }
    h5 { font-size: 1em; margin: 0.8em 0 0.4em; }
    h6 { font-size: 0.9em; margin: 0.8em 0 0.4em; color: #777777; }
    p { margin: 0.8em 0; }
    ul, ol { padding-left: 30px; }
    li { margin: 0.2em 0; }
    blockquote { margin: 0.8em 0; padding: 0 15px; border-left: 4px solid #dfe2e5; color: #777777; }
    blockquote p { margin: 0; }
    pre { background: #f8f8f8; border: 1px solid #e7eaed; padding: 12px 14px; border-radius: 3px; overflow-x: auto; line-height: 1.6; }
    code { font-family: "JetBrains Mono", "Cascadia Code", "SF Mono", Consolas, monospace; font-size: 0.9em; background: #f3f4f4; border: 1px solid #e7eaed; padding: 0 2px; border-radius: 3px; }
    pre code { background: transparent; border: 0; padding: 0; font-size: 0.9em; }
    table { width: 100%; border-collapse: collapse; margin: 0.8em 0; font-size: 0.95em; }
    th, td { border: 1px solid #dfe2e5; padding: 6px 13px; text-align: left; }
    th { background: #f8f8f8; font-weight: bold; }
    a { color: #4183c4; text-decoration: none; }
    img { max-width: 100%; }
    hr { border: 0; height: 2px; background: #e7e7e7; margin: 16px 0; }
    .task-list-item { list-style: none; }
    li:has(> input[type="checkbox"]) { list-style: none; }
    li > input[type="checkbox"] { width: 13px; height: 13px; margin: 0 0.5em 0 -1.25em; vertical-align: -0.12em; }
    .math-block { overflow-x: auto; }
    mark { background: rgba(255, 214, 0, 0.35); color: inherit; padding: 0 0.1em; border-radius: 3px; }
    .frontmatter { background: #f5f5f6; border-radius: 8px; padding: 12px 14px; color: #7a7a80; font-size: 0.88em; }
    .toc-block { border-left: 3px solid #e3e3e6; padding: 0.2em 0 0.2em 1em; margin: 0.8em 0; }
    .toc-title { font-weight: 600; margin-bottom: 0.3em; }
    .toc-block ul { list-style: none; padding-left: 0; margin: 0; }
    .toc-block a { color: #2f2f31; }
    .toc-level-2 { padding-left: 1em; }
    .toc-level-3 { padding-left: 2em; }
    .toc-level-4 { padding-left: 3em; }
    .toc-level-5 { padding-left: 4em; }
    .toc-level-6 { padding-left: 5em; }
    .footnote-def { font-size: 0.9em; color: #66666b; border-top: 1px solid #e8e8ea; padding-top: 0.5em; margin-top: 1em; }
    .fn-label { color: #2563eb; margin-right: 0.4em; }
    .mermaid-block { text-align: center; overflow-x: auto; }
    .mermaid-block svg { max-width: 100%; }
    @media print {
      body { font-size: 11.5pt; }
      .markdown-body { max-width: none; padding: 0; }
      pre, blockquote, table { page-break-inside: avoid; }
    }
  `;

  async function buildExportHTML() {
    const source = getDocText();
    let bodyHTML;
    try {
      bodyHTML = window.Markdown.renderDocument(source);
    } catch (err) {
      bodyHTML = `<pre>${String(source).replace(/[<>&]/g, '')}</pre>`;
    }
    const container = document.createElement('div');
    container.innerHTML = bodyHTML;

    container.querySelectorAll('pre code').forEach((block) => {
      try {
        window.hljs.highlightElement(block);
      } catch (err) {
        /* ignore */
      }
    });

    if (window.mermaid) {
      const nodes = Array.from(container.querySelectorAll('.mermaid[data-mermaid="1"]'));
      for (let i = 0; i < nodes.length; i += 1) {
        try {
          const result = await window.mermaid.render(`tp-export-${i}-${Date.now()}`, nodes[i].textContent);
          nodes[i].innerHTML = result.svg;
        } catch (err) {
          /* 保留原始文本 */
        }
      }
    }

    const themeCss = await readAsset(
      `node_modules/highlight.js/styles/${state.theme === 'dark' ? 'github-dark' : 'github'}.css`
    );
    const katexCss = await readAsset('node_modules/katex/dist/katex.min.css');
    const title = state.filePath ? basename(state.filePath).replace(/\.[^.]+$/, '') : '未命名';
    const safeTitle = title.replace(
      /[<>&]/g,
      (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[char])
    );

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>${safeTitle}</title>
<style>${katexCss}</style>
<style>${themeCss}</style>
<style>${EXPORT_BASE_CSS}</style>
</head>
<body>
<article class="markdown-body">
${container.innerHTML}
</article>
</body>
</html>`;
  }

  function defaultExportPath(extension) {
    if (state.filePath) {
      return state.filePath.replace(/\.(md|markdown|txt)$/i, '') + `.${extension}`;
    }
    if (state.folderPath) return `${state.folderPath}\\未命名.${extension}`;
    return `未命名.${extension}`;
  }

  async function exportHTML() {
    if (!api) return;
    const html = await buildExportHTML();
    const target = await api.exportHTML(html, defaultExportPath('html'));
    if (target) flashStatus(`已导出 ${basename(target)}`);
  }

  async function exportPDF() {
    if (!api) return;
    const html = await buildExportHTML();
    const target = await api.exportPDF(html, defaultExportPath('pdf'));
    if (target) flashStatus(`已导出 ${basename(target)}`);
  }

  const PANDOC_FORMATS = {
    docx: 'docx',
    epub: 'epub',
    latex: 'tex',
  };

  async function exportPandoc(format) {
    if (!api) return;
    const extension = PANDOC_FORMATS[format];
    if (!extension) return;
    const result = await api.exportPandoc(getDocText(), defaultExportPath(extension), format);
    if (result && result.ok) flashStatus(`已导出 ${basename(result.path)}`);
    else if (result && result.error && !result.canceled) {
      window.alert(`导出失败：${result.error}`);
    }
  }

  /* ------------------------------------------------------------------ */
  /* 菜单                                                                */
  /* ------------------------------------------------------------------ */

  function handleMenuAction(action) {
    if (action === 'file:new') return newFile();
    if (action === 'file:newWindow') {
      if (api) api.openInNewWindow(null);
      return;
    }
    if (action === 'file:openInNewWindow') {
      if (api && state.filePath) api.openInNewWindow(state.filePath);
      return;
    }
    if (action.startsWith('file:recent:')) {
      const target = action.slice('file:recent:'.length);
      if (target) openPath(target).catch((err) => window.alert(`无法打开文件：${err.message}`));
      return;
    }
    if (action === 'file:search') return openSidebarSearch();
    if (action === 'file:open') return openFileDialog();
    if (action === 'file:openFolder') return openFolderDialog();
    if (action === 'file:save') return save();
    if (action === 'file:saveAs') return save({ saveAs: true });
    if (action === 'file:saveAndClose') {
      Promise.resolve(save())
        .then(() => {
          if (!state.dirty && api && api.closeWindow) api.closeWindow();
        })
        .catch(() => {});
      return;
    }
    if (action === 'file:quickOpen') return openQuickOpen();
    if (action === 'export:html') return exportHTML();
    if (action === 'export:pdf') return exportPDF();
    if (action.startsWith('export:')) return exportPandoc(action.slice('export:'.length));
    if (action === 'prefs:open') return openPreferences();
    if (action === 'format:image') return insertImageDialog();
    if (action === 'edit:undo') {
      if (state.sourceMode) {
        els.sourceEditor.focus();
        document.execCommand('undo');
        handleChange();
        return;
      }
      Editor.undo();
      updateStats();
      scheduleOutline();
      return;
    }
    if (action === 'edit:redo') {
      if (state.sourceMode) {
        els.sourceEditor.focus();
        document.execCommand('redo');
        handleChange();
        return;
      }
      Editor.redo();
      updateStats();
      scheduleOutline();
      return;
    }
    if (action === 'edit:find') return showFind(false);
    if (action === 'edit:replace') return showFind(true);
    if (action === 'edit:copyMarkdown') {
      if (!state.sourceMode) Editor.copyMarkdown();
      return;
    }
    if (action === 'edit:pastePlain') {
      if (state.sourceMode || !navigator.clipboard || !navigator.clipboard.readText) return;
      navigator.clipboard
        .readText()
        .then((text) => {
          if (text) Editor.insertText(text);
        })
        .catch(() => {});
      return;
    }
    if (action.startsWith('format:')) {
      if (state.sourceMode) return;
      Editor.applyFormat(action.slice('format:'.length));
      updateStats();
      scheduleOutline();
      return;
    }
    if (action === 'view:sidebar') return toggleSidebar();
    if (action === 'view:files') {
      if (els.app.classList.contains('sidebar-hidden')) toggleSidebar(true);
      switchPanel('files');
      return;
    }
    if (action === 'view:outline') {
      if (els.app.classList.contains('sidebar-hidden')) toggleSidebar(true);
      switchPanel('outline');
      rebuildOutline();
      return;
    }
    if (action === 'view:theme-light') return applyTheme('light');
    if (action === 'view:theme-dark') return applyTheme('dark');
    if (action.startsWith('view:theme:')) return applyTheme(action.slice('view:theme:'.length));
    if (action === 'view:zoomIn') return applyFontSize(state.fontSize + 1);
    if (action === 'view:zoomOut') return applyFontSize(state.fontSize - 1);
    if (action === 'view:zoomReset') return applyFontSize(17);
    if (action === 'view:source') return guarded('source', toggleSourceMode);
    if (action === 'view:focus') return guarded('focus', toggleFocusMode);
    if (action === 'view:typewriter') return guarded('typewriter', toggleTypewriter);
    if (action === 'help:about') return openAbout();
  }

  /* ------------------------------------------------------------------ */
  /* 事件绑定                                                            */
  /* ------------------------------------------------------------------ */

  function bindFindBar() {
    els.findInput.addEventListener('input', () => {
      if (state.findTimer) clearTimeout(state.findTimer);
      state.findTimer = window.setTimeout(() => {
        state.findTimer = null;
        runFind(els.findInput.value);
      }, 120);
    });

    els.findInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        moveFind(event.shiftKey ? -1 : 1);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        hideFind();
      }
    });

    els.replaceInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        replaceCurrent();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        hideFind();
      }
    });

    els.findPrev.addEventListener('click', () => moveFind(-1));
    els.findNext.addEventListener('click', () => moveFind(1));
    els.findClose.addEventListener('click', hideFind);
    els.replaceOne.addEventListener('click', replaceCurrent);
    els.replaceAll.addEventListener('click', replaceAllMatches);
  }

  function bindQuickOpen() {
    els.quickopenInput.addEventListener('input', () => filterQuick(els.quickopenInput.value));
    els.quickopenInput.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        chooseQuick(1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        chooseQuick(-1);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        openQuickSelection();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeQuickOpen();
      }
    });
  }

  function bindShortcuts() {
    window.addEventListener('keydown', (event) => {
      const meta = event.ctrlKey || event.metaKey;
      if (event.key === 'Escape') {
        if (!els.prefsModal.classList.contains('is-hidden')) {
          closePreferences();
          return;
        }
        if (!els.promptModal.classList.contains('is-hidden')) {
          finishPrompt(null);
          return;
        }
        if (!els.contextMenu.classList.contains('is-hidden')) {
          hideContextMenu();
          return;
        }
        if (!els.quickopen.classList.contains('is-hidden')) {
          closeQuickOpen();
          return;
        }
        if (!els.findbar.classList.contains('is-hidden')) {
          hideFind();
          return;
        }
      }
      if (meta && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        openSidebarSearch();
        return;
      }
      if (meta && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        if (api) api.openInNewWindow(null);
        return;
      }
      if (meta && !event.shiftKey && !event.altKey && event.key === ',') {
        event.preventDefault();
        openPreferences();
        return;
      }
      if (meta && !event.shiftKey && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === 'f') {
          event.preventDefault();
          showFind(false);
          return;
        }
        if (key === 'h') {
          event.preventDefault();
          showFind(true);
          return;
        }
        if (key === 'p') {
          event.preventDefault();
          openQuickOpen();
          return;
        }
        if (key === '/') {
          event.preventDefault();
          guarded('source', toggleSourceMode);
          return;
        }
      }
      if (event.key === 'F3') {
        event.preventDefault();
        if (els.findbar.classList.contains('is-hidden')) showFind(false);
        else moveFind(event.shiftKey ? -1 : 1);
        return;
      }
      if (event.key === 'F8') {
        event.preventDefault();
        guarded('focus', toggleFocusMode);
        return;
      }
      if (event.key === 'F9') {
        event.preventDefault();
        guarded('typewriter', toggleTypewriter);
      }
    });
  }

  function populateFontSizes() {
    if (!els.prefsFontSize) return;
    els.prefsFontSize.innerHTML = '';
    for (let size = 12; size <= 28; size += 1) {
      const option = document.createElement('option');
      option.value = String(size);
      option.textContent = `${size}px`;
      els.prefsFontSize.appendChild(option);
    }
    els.prefsFontSize.value = String(state.fontSize);
  }

  function bindAbout() {
    els.aboutClose.addEventListener('click', closeAbout);
    els.aboutLicense.addEventListener('click', () => {
      els.aboutMain.classList.add('is-hidden');
      els.aboutLicenseView.classList.remove('is-hidden');
    });
    els.aboutModal.addEventListener('mousedown', (event) => {
      if (event.target === els.aboutModal) closeAbout();
    });
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape' && !els.aboutModal.classList.contains('is-hidden')) {
          event.preventDefault();
          event.stopPropagation();
          closeAbout();
        }
      },
      true
    );
  }

  function bindPreferences() {
    els.prefsNav.forEach((button) => {
      button.addEventListener('click', () => showPrefsSection(button.dataset.section));
    });
    els.prefsClose.addEventListener('click', closePreferences);
    els.prefsModal.addEventListener('mousedown', (event) => {
      if (event.target === els.prefsModal) closePreferences();
    });

    els.prefsTheme.addEventListener('change', () => applyTheme(els.prefsTheme.value));
    els.prefsFontSize.addEventListener('change', () => applyFontSize(Number(els.prefsFontSize.value)));
    els.prefsFontFamily.addEventListener('change', () => applyFontFamily(els.prefsFontFamily.value));
    els.prefsAutosave.addEventListener('change', () => {
      state.autoSave = els.prefsAutosave.checked;
      api && api.setSettings({ autoSave: state.autoSave });
    });
    els.prefsAutopair.addEventListener('change', () => {
      state.autoPair = els.prefsAutopair.checked;
      Editor.setAutoPair(state.autoPair);
      api && api.setSettings({ autoPair: state.autoPair });
    });
    els.prefsSpellcheck.addEventListener('change', () => {
      state.spellCheck = els.prefsSpellcheck.checked;
      els.editor.setAttribute('spellcheck', state.spellCheck ? 'true' : 'false');
      api && api.setSettings({ spellCheck: state.spellCheck });
    });
  }

  function bindPrompt() {
    els.promptOk.addEventListener('click', () => {
      const value = els.promptInput.value.trim();
      finishPrompt(value || null);
    });
    els.promptCancel.addEventListener('click', () => finishPrompt(null));
    els.promptInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const value = els.promptInput.value.trim();
        finishPrompt(value || null);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        finishPrompt(null);
      }
    });
  }

  function bindTreeBackground() {
    const handler = (event) => {
      if (!state.folderPath) return;
      if (event.target.closest('.tree-row')) return;
      event.preventDefault();
      showContextMenu(event.clientX, event.clientY, [
        { label: '新建文件…', action: () => createFileIn(state.folderPath) },
        { label: '新建文件夹…', action: () => createFolderIn(state.folderPath) },
      ]);
    };
    els.fileTree.addEventListener('contextmenu', handler);
    els.treeEmpty.addEventListener('contextmenu', handler);
    document.addEventListener('mousedown', (event) => {
      if (!els.contextMenu.classList.contains('is-hidden')) {
        if (!event.target.closest('#context-menu')) hideContextMenu();
      }
    });
    window.addEventListener('blur', hideContextMenu);
  }

  function bindUI() {
    if (els.btnSidebarToggle) {
      els.btnSidebarToggle.addEventListener('click', () => {
        toggleSidebar(els.app.classList.contains('sidebar-hidden'));
      });
    }

    els.btnTheme.addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    });

    els.sidebarSearch.addEventListener('input', () => {
      applySidebarQuery(els.sidebarSearch.value);
    });
    els.sidebarSearch.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        els.sidebarSearch.value = '';
        applySidebarQuery('');
        els.sidebarSearch.blur();
      }
    });

    els.tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        switchPanel(tab.dataset.panel);
        if (tab.dataset.panel === 'outline') rebuildOutline();
        else paintTree();
      });
    });

    els.sourceEditor.addEventListener('input', handleChange);

    bindFindBar();
    bindQuickOpen();
    bindShortcuts();
    bindPreferences();
    bindAbout();
    bindPrompt();
    bindTreeBackground();

    if (api) api.onMenu(handleMenuAction);

    let dragging = false;
    els.resizer.addEventListener('mousedown', (event) => {
      dragging = true;
      els.resizer.classList.add('dragging');
      event.preventDefault();
    });
    window.addEventListener('mousemove', (event) => {
      if (!dragging) return;
      applySidebarWidth(event.clientX);
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      els.resizer.classList.remove('dragging');
      const width = document.documentElement.style.getPropertyValue('--sidebar-width').replace('px', '');
      api && api.setSettings({ sidebarWidth: Number(width) || 240 });
    });

    window.addEventListener('beforeunload', (event) => {
      if (state.dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    });

    window.addEventListener('blur', () => {
      Editor.commit();
    });
  }

  /* ------------------------------------------------------------------ */
  /* 启动                                                                */
  /* ------------------------------------------------------------------ */

  async function boot() {
    let settings = {};
    if (api) {
      try {
        settings = (await api.getSettings()) || {};
      } catch (err) {
        settings = {};
      }
    }

    state.autoSave = settings.autoSave !== false;
    state.autoPair = settings.autoPair !== false;
    state.spellCheck = Boolean(settings.spellCheck);
    state.fontFamily = settings.fontFamily || 'system';

    await loadThemes();
    await applyTheme(settings.theme || 'light');
    // 旧版本默认 17px，升级后统一回落到 Typora 默认的 16px
    const savedSize = Number(settings.fontSize);
    applyFontSize(!savedSize || savedSize === 17 ? 16 : savedSize);
    applyFontFamily(state.fontFamily);
    applySidebarWidth(settings.sidebarWidth || 240);
    populateFontSizes();
    if (settings.sidebarVisible === false || (tabletLayout() && settings.sidebarVisible === undefined)) {
      els.app.classList.add('sidebar-hidden');
    }

    els.editor.setAttribute('spellcheck', state.spellCheck ? 'true' : 'false');

    Editor.init(els.editor, {
      onChange: handleChange,
      onActivate: () => scheduleCenter(),
      onCaretMove: () => scheduleCenter(),
      autoPair: state.autoPair,
    });
    bindUI();

    if (settings.focusMode) toggleFocusMode(true);
    if (settings.typewriter) toggleTypewriter(true);

    const params = new URLSearchParams(window.location.search);
    const smoke = params.has('smoke');
    const requested = params.get('file');

    if (smoke) {
      Editor.setContent(DEMO);
      setDirty(false);
    } else {
      if (settings.lastFolder) {
        state.folderPath = settings.lastFolder;
        refreshTree().catch(() => {});
      } else {
        treeEmpty(true);
      }
      const target = requested || settings.lastFile;
      if (target) {
        try {
          await openPath(target, { silent: true });
        } catch (err) {
          state.filePath = null;
        }
      }
    }

    updateTitle();
    updateStats();
    rebuildOutline();
    updateModeLabel();
  }

  boot();
})();
