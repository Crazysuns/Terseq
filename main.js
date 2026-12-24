const { app, BrowserWindow, ipcMain, dialog, Menu, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const { execFile } = require('child_process');
const pkg = require('./package.json');

const isMac = process.platform === 'darwin';
const appIcon = process.platform === 'win32'
  ? path.join(__dirname, 'logo/app.ico')
  : isMac
    ? path.join(__dirname, 'logo/app.icns')
    : path.join(__dirname, 'logo/app-256.png');
const smokeMode = process.argv.includes('--smoke');
const devMode = process.argv.includes('--dev');

let mainWindow = null;
let pandocVersion = '';
let pandocPath = '';
let currentSettings = {};
let themeNames = [];
let pendingOpenFile = null;

function fileFromArgv(argv) {
  for (let i = 1; i < argv.length; i += 1) {
    const value = argv[i];
    if (!value || value.startsWith('-')) continue;
    if (/\.(md|markdown|txt)$/i.test(value) && fs.existsSync(value)) return value;
  }
  return null;
}

const startFile = fileFromArgv(process.argv);

const TEXT_EXTENSIONS = new Set(['.md', '.markdown', '.txt']);
const BUILTIN_THEMES = [
  { name: 'light', label: '浅色' },
  { name: 'dark', label: '深色' },
];
const themeFiles = new Map();

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

async function readSettings() {
  try {
    return JSON.parse(await fsp.readFile(settingsPath(), 'utf8'));
  } catch {
    return {};
  }
}

async function patchSettings(patch) {
  const current = await readSettings();
  const next = { ...current, ...patch };
  currentSettings = next;
  try {
    await fsp.mkdir(path.dirname(settingsPath()), { recursive: true });
    await fsp.writeFile(settingsPath(), JSON.stringify(next, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to persist settings:', err);
  }
  return next;
}

async function addRecentFile(filePath) {
  if (!filePath) return;
  const settings = await readSettings();
  const recent = [filePath, ...(settings.recentFiles || []).filter((item) => item !== filePath)].slice(0, 10);
  await patchSettings({ recentFiles: recent });
  buildMenu();
}

/* ------------------------------------------------------------------ */
/* File helpers                                                        */
/* ------------------------------------------------------------------ */

async function readTree(root, depth = 0) {
  if (depth > 8) return [];
  let entries = [];
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirs = [];
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      dirs.push({
        name: entry.name,
        path: full,
        type: 'dir',
        children: await readTree(full, depth + 1),
      });
    } else if (TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push({ name: entry.name, path: full, type: 'file' });
    }
  }
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN');
  dirs.sort(byName);
  files.sort(byName);
  return [...dirs, ...files];
}

async function searchFolder(root, query) {
  const needle = String(query || '').toLowerCase();
  const results = [];
  if (!needle) return results;

  async function walk(dir, depth) {
    if (depth > 8 || results.length >= 300) return;
    let entries = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= 300) return;
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'assets') {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
        continue;
      }
      if (!TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      let stat;
      try {
        stat = await fsp.stat(full);
      } catch {
        continue;
      }
      if (stat.size > 2 * 1024 * 1024) continue;
      let content = '';
      try {
        content = await fsp.readFile(full, 'utf8');
      } catch {
        continue;
      }
      content.split(/\r?\n/).forEach((line, index) => {
        if (results.length >= 300) return;
        if (line.toLowerCase().includes(needle)) {
          results.push({
            path: full,
            name: entry.name,
            line: index + 1,
            text: line.trim().slice(0, 220),
          });
        }
      });
    }
  }

  await walk(root, 0);
  return results;
}

/* ------------------------------------------------------------------ */
/* Themes                                                              */
/* ------------------------------------------------------------------ */

async function scanThemes() {
  const dirs = [path.join(__dirname, 'themes'), path.join(app.getPath('userData'), 'themes')];
  const found = [];
  themeFiles.clear();
  for (const dir of dirs) {
    let entries = [];
    try {
      entries = await fsp.readdir(dir);
    } catch {
      continue;
    }
    entries.forEach((file) => {
      if (!file.toLowerCase().endsWith('.css')) return;
      const name = path.basename(file, path.extname(file));
      if (BUILTIN_THEMES.some((theme) => theme.name === name)) return;
      if (found.some((theme) => theme.name === name)) return;
      const full = path.join(dir, file);
      found.push({ name, label: name, path: full, custom: true });
      themeFiles.set(name, full);
    });
  }
  found.sort((a, b) => a.name.localeCompare(b.name));
  themeNames = found;
  return found;
}

/* ------------------------------------------------------------------ */
/* Window                                                              */
/* ------------------------------------------------------------------ */

function senderWindow(event) {
  const win = event && event.sender ? BrowserWindow.fromWebContents(event.sender) : null;
  return win && !win.isDestroyed() ? win : mainWindow;
}

async function createWindow(filePath) {
  const settings = await readSettings();
  const bounds = settings.windowBounds || {};

  const win = new BrowserWindow({
    width: bounds.width || 1240,
    height: bounds.height || 820,
    x: bounds.x,
    y: bounds.y,
    minWidth: 720,
    minHeight: 480,
    icon: appIcon,
    backgroundColor: '#ffffff',
    show: false,
    title: 'Terseq',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = win;

  const query = {};
  if (smokeMode) query.smoke = '1';
  else if (filePath) query.file = filePath;

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query });
  win.once('ready-to-show', () => win.show());

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:|mailto:)/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['保存并退出', '直接退出', '取消'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
      title: 'Terseq',
      message: '当前文档有未保存的修改',
      detail: '是否在退出前保存？',
    });
    if (choice === 1) {
      event.preventDefault();
      return;
    }
    if (choice === 0) win.webContents.send('menu:action', 'file:saveAndClose');
  });

  win.on('close', async () => {
    if (!win.isDestroyed()) {
      const [width, height] = win.getSize();
      const [x, y] = win.getPosition();
      await patchSettings({ windowBounds: { width, height, x, y } });
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = BrowserWindow.getAllWindows()[0] || null;
    }
  });

  if (smokeMode && BrowserWindow.getAllWindows().length === 1) {
    win.webContents.on('console-message', (event) => {
      console.log(`[renderer:${event.level}] ${event.message}`);
    });
    win.webContents.on('render-process-gone', (_event, details) => {
      console.error('RENDER_PROCESS_GONE', details);
    });
    win.webContents.on('did-finish-load', async () => {
      try {
        await new Promise((resolve) => setTimeout(resolve, 1800));
        const image = await win.webContents.capturePage();
        const target = path.join(__dirname, 'smoke.png');
        await fsp.writeFile(target, image.toPNG());
        console.log('SMOKE_OK ' + target);
      } catch (err) {
        console.error('SMOKE_FAIL', err);
      }
      app.quit();
    });
  }

  if (devMode) win.webContents.openDevTools({ mode: 'detach' });
  return win;
}

/* ------------------------------------------------------------------ */
/* Pandoc                                                              */
/* ------------------------------------------------------------------ */

function pandocCandidates() {
  const env = process.env;
  const list = [];
  const push = (value) => {
    if (value) list.push(value);
  };
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter);
  dirs.forEach((dir) => {
    if (!dir) return;
    push(path.join(dir, 'pandoc.exe'));
    push(path.join(dir, 'Scripts', 'pandoc.exe'));
  });
  push(path.join(env.LOCALAPPDATA || '', 'Pandoc', 'pandoc.exe'));
  push(path.join(env.ProgramFiles || '', 'Pandoc', 'pandoc.exe'));
  push(path.join(env['ProgramFiles(x86)'] || '', 'Pandoc', 'pandoc.exe'));
  push(path.join(env.ProgramData || '', 'chocolatey', 'bin', 'pandoc.exe'));
  push(path.join(env.USERPROFILE || '', 'scoop', 'shims', 'pandoc.exe'));
  ['anaconda3', 'miniconda3', 'Anaconda3', 'Miniconda3'].forEach((name) => {
    push(path.join(env.USERPROFILE || '', name, 'Scripts', 'pandoc.exe'));
    push(path.join(env.ProgramData || '', name, 'Scripts', 'pandoc.exe'));
    push(path.join('C:\\', name, 'Scripts', 'pandoc.exe'));
  });
  return list;
}

function probePandoc(file) {
  return new Promise((resolve) => {
    execFile(file, ['--version'], { windowsHide: true }, (error, stdout) => {
      if (error) {
        resolve('');
        return;
      }
      const match = /pandoc(?:\.exe)?\s+([\d.]+)/i.exec(stdout || '');
      resolve(match ? match[1] : 'unknown');
    });
  });
}

async function detectPandoc() {
  pandocVersion = '';
  pandocPath = '';
  const candidates = ['pandoc'].concat(pandocCandidates());
  const seen = new Set();
  for (const file of candidates) {
    const key = file.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (file !== 'pandoc' && !fs.existsSync(file)) continue;
    const version = await probePandoc(file);
    if (version) {
      pandocPath = file;
      pandocVersion = version;
      return pandocVersion;
    }
  }
  return '';
}

function runPandoc(inputPath, outputPath, format) {
  return new Promise((resolve, reject) => {
    const args = ['-f', 'gfm', inputPath, '-o', outputPath];
    if (format === 'latex') args.push('--standalone');
    execFile(pandocPath || 'pandoc', args, { windowsHide: true }, (error, _stdout, stderr) => {
      if (error) {
        reject(new Error((stderr || error.message || '').trim()));
        return;
      }
      resolve(true);
    });
  });
}

/* ------------------------------------------------------------------ */
/* Menu                                                                */
/* ------------------------------------------------------------------ */

function send(action) {
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  if (win && !win.isDestroyed()) win.webContents.send('menu:action', action);
}

function buildMenu() {
  const settings = currentSettings || {};
  const modLabel = process.platform === 'darwin' ? 'Cmd' : 'Ctrl';
  // 编辑器快捷键完全交给渲染层处理：菜单项不注册原生加速键，只在文字里标注组合键，
  // 避免 Windows 原生菜单吞掉按键或与渲染层重复执行。
  const editorItem = (label, shortcut, action) => ({
    label: shortcut ? `${label}（${shortcut.replace('CmdOrCtrl', modLabel)}）` : label,
    click: () => send(action),
  });
  const recent = settings.recentFiles || [];
  const recentItems = recent.length
    ? recent.map((filePath) => ({
        label: path.basename(filePath),
        click: () => send(`file:recent:${filePath}`),
      }))
    : [{ label: '（暂无最近文件）', enabled: false }];

  const themeItems = [
    ...BUILTIN_THEMES.map((theme) => ({
      label: theme.label,
      click: () => send(`view:theme:${theme.name}`),
    })),
    ...(themeNames.length ? [{ type: 'separator' }] : []),
    ...themeNames.map((theme) => ({
      label: theme.label,
      click: () => send(`view:theme:${theme.name}`),
    })),
    { type: 'separator' },
    {
      label: '重新扫描 themes/',
      click: async () => {
        await scanThemes();
        buildMenu();
      },
    },
  ];

  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: '文件',
      submenu: [
        { label: '新建', accelerator: 'CmdOrCtrl+N', click: () => send('file:new') },
        editorItem('新建窗口', 'CmdOrCtrl+Shift+N', 'file:newWindow'),
        { type: 'separator' },
        { label: '打开文件…', accelerator: 'CmdOrCtrl+O', click: () => send('file:open') },
        { label: '打开文件夹…', accelerator: 'CmdOrCtrl+Shift+O', click: () => send('file:openFolder') },
        { label: '快速打开…', accelerator: 'CmdOrCtrl+P', click: () => send('file:quickOpen') },
        { label: '打开最近', submenu: recentItems },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => send('file:save') },
        { label: '另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('file:saveAs') },
        { type: 'separator' },
        {
          label: '导出',
          submenu: [
            { label: 'PDF…', accelerator: 'CmdOrCtrl+Shift+E', click: () => send('export:pdf') },
            { label: 'HTML…', accelerator: 'CmdOrCtrl+Alt+E', click: () => send('export:html') },
            {
              label: pandocVersion ? 'Word (.docx)…' : 'Word（未检测到 Pandoc）',
              enabled: Boolean(pandocVersion),
              click: () => send('export:docx'),
            },
            {
              label: pandocVersion ? 'EPUB…' : 'EPUB（未检测到 Pandoc）',
              enabled: Boolean(pandocVersion),
              click: () => send('export:epub'),
            },
            {
              label: pandocVersion ? 'LaTeX…' : 'LaTeX（未检测到 Pandoc）',
              enabled: Boolean(pandocVersion),
              click: () => send('export:latex'),
            },
          ],
        },
        { type: 'separator' },
        { label: '偏好设置…', accelerator: 'CmdOrCtrl+,', click: () => send('prefs:open') },
        { type: 'separator' },
        isMac ? { role: 'close', label: '关闭窗口' } : { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        editorItem('撤销', 'CmdOrCtrl+Z', 'edit:undo'),
        editorItem('重做', 'CmdOrCtrl+Shift+Z', 'edit:redo'),
        { type: 'separator' },
        { label: '查找…', accelerator: 'CmdOrCtrl+F', click: () => send('edit:find') },
        { label: '替换…', accelerator: 'CmdOrCtrl+H', click: () => send('edit:replace') },
        { label: '在文件夹中搜索…', accelerator: 'CmdOrCtrl+Shift+F', click: () => send('file:search') },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { label: '复制为 Markdown', accelerator: 'CmdOrCtrl+Shift+C', click: () => send('edit:copyMarkdown') },
        { role: 'paste', label: '粘贴' },
        { label: '粘贴为纯文本', accelerator: 'CmdOrCtrl+Shift+V', click: () => send('edit:pastePlain') },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '段落',
      submenu: [
        editorItem('标题 1', 'CmdOrCtrl+1', 'format:h1'),
        editorItem('标题 2', 'CmdOrCtrl+2', 'format:h2'),
        editorItem('标题 3', 'CmdOrCtrl+3', 'format:h3'),
        editorItem('标题 4', 'CmdOrCtrl+4', 'format:h4'),
        editorItem('标题 5', 'CmdOrCtrl+5', 'format:h5'),
        editorItem('标题 6', 'CmdOrCtrl+6', 'format:h6'),
        editorItem('正文', 'CmdOrCtrl+0', 'format:paragraph'),
        editorItem('提升标题级别', 'CmdOrCtrl+=', 'format:headingUp'),
        editorItem('降低标题级别', 'CmdOrCtrl+-', 'format:headingDown'),
        { type: 'separator' },
        editorItem('引用', 'CmdOrCtrl+Shift+Q', 'format:quote'),
        editorItem('无序列表', 'CmdOrCtrl+Shift+]', 'format:ul'),
        editorItem('有序列表', 'CmdOrCtrl+Shift+[', 'format:ol'),
        { label: '任务列表', click: () => send('format:task') },
        editorItem('代码块', 'CmdOrCtrl+Shift+K', 'format:codeblock'),
        editorItem('表格', 'CmdOrCtrl+T', 'format:table'),
        editorItem('数学公式', 'CmdOrCtrl+Shift+M', 'format:math'),
        { label: '目录', click: () => send('format:toc') },
        { label: '分割线', click: () => send('format:hr') },
      ],
    },
    {
      label: '格式',
      submenu: [
        editorItem('加粗', 'CmdOrCtrl+B', 'format:bold'),
        editorItem('斜体', 'CmdOrCtrl+I', 'format:italic'),
        editorItem('下划线', 'CmdOrCtrl+U', 'format:underline'),
        editorItem('删除线', 'Alt+Shift+5', 'format:strike'),
        { label: '高亮', click: () => send('format:highlight') },
        editorItem('行内代码', 'CmdOrCtrl+Shift+`', 'format:code'),
        editorItem('超链接', 'CmdOrCtrl+K', 'format:link'),
        { type: 'separator' },
        { label: '插入图片…', accelerator: 'CmdOrCtrl+Shift+I', click: () => send('format:image') },
        editorItem('清除格式', 'CmdOrCtrl+\\', 'format:plain'),
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '切换侧边栏', accelerator: 'CmdOrCtrl+Shift+L', click: () => send('view:sidebar') },
        { label: '大纲', accelerator: 'CmdOrCtrl+Shift+1', click: () => send('view:outline') },
        { label: '文件树', accelerator: 'CmdOrCtrl+Shift+3', click: () => send('view:files') },
        { type: 'separator' },
        editorItem('源码模式', 'CmdOrCtrl+/', 'view:source'),
        editorItem('专注模式', 'F8', 'view:focus'),
        editorItem('打字机模式', 'F9', 'view:typewriter'),
        { label: '全屏', accelerator: 'F11', role: 'togglefullscreen' },
        { type: 'separator' },
        { label: '放大字体', accelerator: 'CmdOrCtrl+Shift+=', click: () => send('view:zoomIn') },
        { label: '缩小字体', accelerator: 'CmdOrCtrl+Shift+-', click: () => send('view:zoomOut') },
        { label: '重置字体', accelerator: 'CmdOrCtrl+Shift+0', click: () => send('view:zoomReset') },
        { type: 'separator' },
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
      ],
    },
    { label: '主题', submenu: themeItems },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        ...(isMac ? [{ role: 'zoom', label: '缩放' }] : []),
        { type: 'separator' },
        { label: '在新窗口打开当前文件', click: () => send('file:openInNewWindow') },
      ],
    },
    {
      role: 'help',
      label: '帮助',
      submenu: [
        { label: '关于 Terseq', click: () => send('help:about') },
        {
          label: '打开主题文件夹',
          click: async () => {
            const dir = path.join(app.getPath('userData'), 'themes');
            await fsp.mkdir(dir, { recursive: true });
            shell.openPath(dir);
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */

ipcMain.handle('dialog:openFolder', async (event) => {
  const result = await dialog.showOpenDialog(senderWindow(event), {
    title: '打开文件夹',
    properties: ['openDirectory'],
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('dialog:openFile', async (event) => {
  const result = await dialog.showOpenDialog(senderWindow(event), {
    title: '打开 Markdown 文件',
    properties: ['openFile'],
    filters: [
      { name: 'Markdown', extensions: ['md', 'markdown', 'txt'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  addRecentFile(result.filePaths[0]).catch(() => {});
  return result.filePaths[0];
});

ipcMain.handle('fs:readDir', async (_event, dir) => {
  if (typeof dir !== 'string' || !dir) return [];
  return readTree(dir);
});

ipcMain.handle('fs:readFile', async (_event, filePath) => {
  const content = await fsp.readFile(filePath, 'utf8');
  addRecentFile(filePath).catch(() => {});
  return {
    content,
    path: filePath,
    dir: path.dirname(filePath),
    name: path.basename(filePath),
  };
});

ipcMain.handle('fs:writeFile', async (_event, filePath, content) => {
  await fsp.writeFile(filePath, content, 'utf8');
  return true;
});

ipcMain.handle('dialog:saveAs', async (event, content, defaultPath) => {
  const result = await dialog.showSaveDialog(senderWindow(event), {
    title: '另存为',
    defaultPath: defaultPath || '未命名.md',
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  });
  if (result.canceled || !result.filePath) return null;
  await fsp.writeFile(result.filePath, content, 'utf8');
  addRecentFile(result.filePath).catch(() => {});
  return result.filePath;
});

ipcMain.handle('dialog:exportHTML', async (event, html, defaultPath) => {
  const result = await dialog.showSaveDialog(senderWindow(event), {
    title: '导出 HTML',
    defaultPath: defaultPath || '未命名.html',
    filters: [{ name: 'HTML', extensions: ['html'] }],
  });
  if (result.canceled || !result.filePath) return null;
  await fsp.writeFile(result.filePath, html, 'utf8');
  return result.filePath;
});

ipcMain.handle('export:pdf', async (event, { html, defaultPath }) => {
  const result = await dialog.showSaveDialog(senderWindow(event), {
    title: '导出 PDF',
    defaultPath: defaultPath || '未命名.pdf',
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePath) return null;

  const tempFile = path.join(os.tmpdir(), `terseq-${Date.now()}.html`);
  await fsp.writeFile(tempFile, html, 'utf8');

  const printWindow = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { sandbox: true },
  });

  try {
    await printWindow.loadFile(tempFile);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const data = await printWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 },
    });
    await fsp.writeFile(result.filePath, data);
  } finally {
    if (!printWindow.isDestroyed()) printWindow.destroy();
    fsp.unlink(tempFile).catch(() => {});
  }

  return result.filePath;
});

ipcMain.handle('fs:saveImage', async (_event, { dir, data, ext }) => {
  if (!dir) throw new Error('请先保存文档');
  const assets = path.join(dir, 'assets');
  await fsp.mkdir(assets, { recursive: true });
  const safeExt = String(ext || 'png').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png';
  const name = `image-${Date.now()}-${Math.floor(Math.random() * 1000)}.${safeExt}`;
  await fsp.writeFile(path.join(assets, name), Buffer.from(data));
  return { relative: `assets/${name}`, absolute: path.join(assets, name) };
});

ipcMain.handle('image:pick', async (event, dir) => {
  if (!dir) return { error: '请先保存文档' };
  const result = await dialog.showOpenDialog(senderWindow(event), {
    title: '插入图片',
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] }],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  const source = result.filePaths[0];
  const ext = path.extname(source).slice(1).toLowerCase() || 'png';
  const assets = path.join(dir, 'assets');
  await fsp.mkdir(assets, { recursive: true });
  const name = `image-${Date.now()}-${Math.floor(Math.random() * 1000)}.${ext}`;
  await fsp.copyFile(source, path.join(assets, name));
  return { relative: `assets/${name}` };
});

ipcMain.handle('export:pandoc', async (event, { markdown, defaultPath, format }) => {
  if (!pandocVersion) await detectPandoc();
  if (!pandocVersion) return { ok: false, error: '未检测到 Pandoc，请先安装并加入 PATH。' };
  const filters = {
    docx: [{ name: 'Word 文档', extensions: ['docx'] }],
    epub: [{ name: 'EPUB 电子书', extensions: ['epub'] }],
    latex: [{ name: 'LaTeX', extensions: ['tex'] }],
  };
  const result = await dialog.showSaveDialog(senderWindow(event), {
    title: '导出文档',
    defaultPath: defaultPath || '未命名',
    filters: filters[format] || [],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };

  const tempFile = path.join(os.tmpdir(), `terseq-${Date.now()}.md`);
  try {
    await fsp.writeFile(tempFile, markdown, 'utf8');
    await runPandoc(tempFile, result.filePath, format);
    return { ok: true, path: result.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    fsp.unlink(tempFile).catch(() => {});
  }
});

ipcMain.handle('shell:openExternal', async (_event, url) => {
  if (/^(https?:|mailto:)/i.test(url)) {
    await shell.openExternal(url);
    return true;
  }
  return false;
});

ipcMain.handle('shell:showItem', async (_event, target) => {
  if (typeof target === 'string' && target) shell.showItemInFolder(target);
  return true;
});

ipcMain.handle('clipboard:write', async (_event, text) => {
  clipboard.writeText(String(text == null ? '' : text));
  return true;
});

ipcMain.handle('settings:get', async () => readSettings());
ipcMain.handle('settings:set', async (_event, patch) => patchSettings(patch));

ipcMain.handle('theme:list', async () => {
  await scanThemes();
  return [...BUILTIN_THEMES, ...themeNames].map(({ name, label, custom }) => ({
    name,
    label,
    custom: Boolean(custom),
  }));
});

ipcMain.handle('theme:read', async (_event, name) => {
  if (!themeFiles.has(name)) return '';
  try {
    return await fsp.readFile(themeFiles.get(name), 'utf8');
  } catch {
    return '';
  }
});

ipcMain.handle('app:info', async () => ({
  version: pkg.version,
  pandocVersion,
  platform: process.platform,
}));

ipcMain.handle('fs:createFile', async (_event, { dir, name }) => {
  if (!dir || !name) throw new Error('缺少文件名');
  const fileName = /\.[^.]+$/.test(name) ? name : `${name}.md`;
  const target = path.join(dir, fileName);
  await fsp.writeFile(target, '', { flag: 'wx' });
  return target;
});

ipcMain.handle('fs:createDir', async (_event, { dir, name }) => {
  if (!dir || !name) throw new Error('缺少文件夹名');
  const target = path.join(dir, name);
  await fsp.mkdir(target, { recursive: true });
  return target;
});

ipcMain.handle('fs:rename', async (_event, { target, name }) => {
  if (!target || !name) throw new Error('缺少名称');
  const next = path.join(path.dirname(target), name);
  await fsp.rename(target, next);
  return next;
});

ipcMain.handle('fs:delete', async (_event, target) => {
  if (!target) return false;
  await shell.trashItem(target);
  return true;
});

ipcMain.handle('fs:search', async (_event, { dir, query }) => {
  if (!dir || !query) return [];
  return searchFolder(dir, query);
});

ipcMain.handle('window:new', async (_event, filePath) => {
  await createWindow(filePath || null);
  return true;
});

ipcMain.on('window:setTitle', (event, title) => {
  const win = senderWindow(event);
  if (win) win.setTitle(title || 'Terseq');
});

ipcMain.on('window:close', (event) => {
  const win = senderWindow(event);
  if (win && !win.isDestroyed()) win.close();
});

/* ------------------------------------------------------------------ */
/* Lifecycle                                                           */
/* ------------------------------------------------------------------ */

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (app.isReady() && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('menu:action', `file:recent:${filePath}`);
  } else {
    pendingOpenFile = filePath;
  }
});

const hasSingleInstance = app.requestSingleInstanceLock();
if (!hasSingleInstance) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const file = fileFromArgv(argv);
    if (file) {
      createWindow(file);
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

app.whenReady().then(async () => {
  if (!hasSingleInstance) return;
  currentSettings = await readSettings();
  await scanThemes();
  await detectPandoc();
  buildMenu();
  await createWindow(pendingOpenFile || startFile || undefined);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});
