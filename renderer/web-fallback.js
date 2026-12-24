/**
 * web-fallback.js — 浏览器 / 平板（PWA）模式下的文件能力垫片
 *
 * Electron 中 preload 已注入 window.tp，本文件不会生效。
 * 在 Safari / Chrome（iPad、Android 平板、桌面浏览器）中改用：
 *  - File System Access API（支持时）直接读写本地文件
 *  - 不支持时用文件选择 + 下载，并把内容持久化到 localStorage
 */
(() => {
  if (window.tp) return;

  const SETTINGS_KEY = 'typora-plus:settings';
  const DOCS_KEY = 'typora-plus:docs';
  const handles = new Map();
  const docs = new Map();

  function loadDocs() {
    try {
      const raw = localStorage.getItem(DOCS_KEY);
      if (raw) Object.entries(JSON.parse(raw)).forEach(([key, value]) => docs.set(key, value));
    } catch (err) {
      /* ignore */
    }
  }

  function saveDocs() {
    try {
      localStorage.setItem(DOCS_KEY, JSON.stringify(Object.fromEntries(docs)));
    } catch (err) {
      /* 存储空间不足时忽略 */
    }
  }

  function readSettings() {
    try {
      return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    } catch (err) {
      return {};
    }
  }

  function nameOf(filePath) {
    const parts = String(filePath).split(/[\\/]/);
    return parts[parts.length - 1] || '未命名.md';
  }

  function dirOf(filePath) {
    const value = String(filePath);
    const index = Math.max(value.lastIndexOf('\\'), value.lastIndexOf('/'));
    return index > 0 ? value.slice(0, index) : '';
  }

  function virtualPath(name) {
    return `web:///${name}`;
  }

  function pickFile(accept) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept || '.md,.markdown,.txt,text/markdown,text/plain';
      input.style.display = 'none';
      document.body.appendChild(input);
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        input.remove();
        resolve(file || null);
      });
      input.addEventListener('cancel', () => {
        input.remove();
        resolve(null);
      });
      input.click();
    });
  }

  function download(name, content, type) {
    const blob = new Blob([content], { type: type || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name || '未命名.md';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function readAsDataURL(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
  }

  async function saveAs(content, defaultPath) {
    const suggested = nameOf(defaultPath || '未命名.md');
    if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: suggested,
          types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown'] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(content);
        await writable.close();
        const target = virtualPath(handle.name);
        handles.set(target, handle);
        docs.set(target, content);
        saveDocs();
        return target;
      } catch (err) {
        if (err && err.name === 'AbortError') return null;
      }
    }
    download(suggested, content);
    const target = virtualPath(suggested);
    docs.set(target, content);
    saveDocs();
    return target;
  }

  async function writeFile(filePath, content) {
    docs.set(filePath, content);
    saveDocs();
    const handle = handles.get(filePath);
    if (handle) {
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
    }
    return true;
  }

  loadDocs();

  window.tp = {
    platform: 'web',
    openFolder: async () => null,
    openFile: async () => {
      const file = await pickFile();
      if (!file) return null;
      const content = await file.text();
      const target = virtualPath(file.name);
      docs.set(target, content);
      saveDocs();
      return target;
    },
    readDir: async () => [],
    readFile: async (filePath) => {
      if (docs.has(filePath)) {
        return {
          content: docs.get(filePath),
          path: filePath,
          dir: dirOf(filePath),
          name: nameOf(filePath),
        };
      }
      const response = await fetch(filePath);
      if (!response.ok) throw new Error(`无法读取文件（${response.status}）`);
      const content = await response.text();
      return { content, path: filePath, dir: dirOf(filePath), name: nameOf(filePath) };
    },
    writeFile,
    saveAs,
    saveImage: async (payload) => {
      const bytes = payload && payload.data ? payload.data : new Uint8Array();
      const blob = new Blob([bytes], { type: `image/${payload.ext || 'png'}` });
      const reader = await readAsDataURL(blob);
      return reader ? { relative: reader } : null;
    },
    exportHTML: async (html, defaultPath) => {
      const name = nameOf(defaultPath || '导出.html').replace(/\.md$/i, '.html');
      download(name, html, 'text/html;charset=utf-8');
      return name;
    },
    exportPDF: async (html) => {
      const frame = document.createElement('iframe');
      frame.style.position = 'fixed';
      frame.style.right = '0';
      frame.style.bottom = '0';
      frame.style.width = '0';
      frame.style.height = '0';
      frame.style.border = '0';
      document.body.appendChild(frame);
      frame.srcdoc = html;
      await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } finally {
        window.setTimeout(() => frame.remove(), 60000);
      }
      return 'printed';
    },
    exportPandoc: async () => {
      throw new Error('网页 / 平板模式暂不支持 Pandoc，请在桌面版导出');
    },
    openExternal: (url) => window.open(url, '_blank', 'noopener'),
    showItem: async () => false,
    copyText: async (text) => navigator.clipboard.writeText(text),
    pickImage: async () => {
      const file = await pickFile('image/*');
      if (!file) return null;
      const dataUrl = await readAsDataURL(file);
      return dataUrl ? { relative: dataUrl } : null;
    },
    listThemes: async () => [],
    readTheme: async () => '',
    getInfo: async () => ({ version: '0.0.5-web', pandocVersion: '', platform: 'web' }),
    createFile: async () => null,
    createDir: async () => null,
    rename: async () => null,
    remove: async () => false,
    searchFiles: async (_dir, query) => {
      const needle = String(query || '').toLowerCase();
      if (!needle) return [];
      const results = [];
      docs.forEach((content, filePath) => {
        content.split(/\r?\n/).forEach((line, index) => {
          if (line.toLowerCase().includes(needle)) {
            results.push({ path: filePath, name: nameOf(filePath), line: index + 1, text: line.trim() });
          }
        });
      });
      return results;
    },
    openInNewWindow: async (filePath) => {
      window.open(`?file=${encodeURIComponent(filePath || '')}`, '_blank', 'noopener');
      return true;
    },
    getSettings: async () => readSettings(),
    setSettings: async (patch) => {
      const next = { ...readSettings(), ...patch };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch (err) {
        /* ignore */
      }
      return next;
    },
    onMenu: () => {},
    setTitle: (title) => {
      document.title = title || 'Terseq';
    },
  };

  document.documentElement.classList.add('web-mode');

  function shortcut(key, shift) {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey: Boolean(shift), bubbles: true })
    );
  }

  function buildTabletUI() {
    if (document.getElementById('web-toolbar')) return;
    const bar = document.createElement('div');
    bar.id = 'web-toolbar';
    [
      ['打开', () => shortcut('o')],
      ['保存', () => shortcut('s')],
      ['导出 HTML', () => shortcut('e', true)],
    ].forEach(([label, action]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', action);
      bar.appendChild(button);
    });
    document.body.appendChild(bar);

    const folderButton = document.getElementById('btn-open-folder');
    if (folderButton) {
      const clone = folderButton.cloneNode(true);
      clone.title = '打开 Markdown 文件';
      clone.setAttribute('aria-label', '打开 Markdown 文件');
      clone.addEventListener('click', () => shortcut('o'));
      folderButton.replaceWith(clone);
    }

    const empty = document.getElementById('tree-empty');
    if (empty) empty.textContent = '网页 / 平板版：点击打开按钮或左上角打开 Markdown 文件';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => window.setTimeout(buildTabletUI, 0));
  } else {
    window.setTimeout(buildTabletUI, 0);
  }

  if ('serviceWorker' in navigator && /^https?:$/.test(window.location.protocol)) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
})();
