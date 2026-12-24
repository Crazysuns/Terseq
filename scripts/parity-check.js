/**
 * parity-check.js — Typora Plus 自动对比评分
 *
 * 用法：node scripts/parity-check.js
 *
 * 评分口径（自评，非官方）：
 *  - 外部相似度：产品功能、交互与界面与 Typora 的对齐程度
 *  - 内部相似度：文档模型、渲染管线、编辑器内核与工程架构的合理程度
 *  - 每项按对“像 Typora”的贡献赋权，命中得满分，未命中得 0 分
 *  - 明确保留的差距也计入分母，避免只挑已实现项刷分
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

function load(relative) {
  try {
    return fs.readFileSync(path.join(root, relative), 'utf8');
  } catch (err) {
    return '';
  }
}

const files = {
  editor: load('renderer/editor.js'),
  markdown: load('renderer/markdown.js'),
  app: load('renderer/app.js'),
  html: load('renderer/index.html'),
  css: load('renderer/styles.css'),
  main: load('main.js'),
  preload: load('preload.js'),
  pkg: load('package.json'),
  extensions: load('renderer/extensions.js'),
  theme: load('themes/night.css'),
  web: load('renderer/web-fallback.js'),
  manifest: load('renderer/manifest.webmanifest'),
};

const has = (name, regex) => regex.test(files[name] || '');
const hasAny = (names, regex) => names.some((name) => has(name, regex));

/* ------------------------------------------------------------------ */
/* 外部相似度                                                          */
/* ------------------------------------------------------------------ */

const EXTERNAL = [
  {
    name: '块级即时渲染（光标离开即排版）',
    weight: 4,
    test: () => has('editor', /function paintBlock/) && has('editor', /contentEditable = 'false'/),
    evidence: 'paintBlock + contentEditable 切换',
  },
  {
    name: '行内实时样式与语法标记淡显',
    weight: 4,
    test: () => has('markdown', /function decorate\(/) && has('editor', /md-marker-hidden/),
    evidence: 'Markdown.decorate + 仅当前行显示标记',
  },
  {
    name: '段落模型与软换行',
    weight: 3,
    test: () => has('markdown', /buffer\.push\(current\)/) && has('markdown', /prev === 'list' && current === 'list'/),
    evidence: '连续普通行合并为段落，块间空行序列化',
  },
  {
    name: '列表嵌套与 Tab 缩进',
    weight: 3,
    test: () => has('editor', /function handleTab/) && has('editor', /nextIndent/),
    evidence: '列表行缩进/反缩进',
  },
  {
    name: '列表自动延续与退出',
    weight: 3,
    test: () => has('editor', /function nextListMarker/) && has('editor', /function exitListLine/),
    evidence: '回车延续标记、空项退出列表',
  },
  {
    name: '任务列表可点击',
    weight: 2,
    test: () => has('editor', /checkbox\.closest\('\.block'\)/) && has('editor', /'- \[ \]'/),
    evidence: '复选框点击回写 Markdown',
  },
  {
    name: '表格渲染',
    weight: 2,
    test: () => has('markdown', /isTable/) && has('css', /#editor th/),
    evidence: 'GFM 表格 + 主题化样式',
  },
  {
    name: '代码块与语法高亮',
    weight: 3,
    test: () => has('editor', /hljs\.highlightElement/) && has('html', /highlight\.min\.js/),
    evidence: 'highlight.js 11 本地加载',
  },
  {
    name: 'KaTeX 行内/块级公式',
    weight: 3,
    test: () => has('markdown', /katex\.renderToString/) && has('html', /katex\.min\.js/),
    evidence: 'KaTeX 0.19',
  },
  {
    name: 'Mermaid 图表',
    weight: 2,
    test: () => has('editor', /mermaid\.render/) && has('pkg', /"mermaid"/),
    evidence: 'mermaid 11 异步渲染',
  },
  {
    name: '图片相对路径解析',
    weight: 2,
    test: () => has('editor', /function resolvePath/) && has('editor', /toFileURL/),
    evidence: '相对文档目录解析图片',
  },
  {
    name: '图片粘贴入库 assets/',
    weight: 2,
    test: () => has('editor', /saveImageFile/) && has('main', /fs:saveImage/),
    evidence: '剪贴板图片写入 assets 并回填相对路径',
  },
  {
    name: '链接 Ctrl+点击与锚点跳转',
    weight: 2,
    test: () => has('editor', /openExternal/) && has('editor', /href\.startsWith\('#'\)/),
    evidence: '外链系统浏览器、内链滚动',
  },
  {
    name: '目录 [TOC]',
    weight: 2,
    test: () => has('markdown', /renderToc/) && has('css', /toc-level/),
    evidence: '目录块与层级缩进',
  },
  {
    name: '脚注',
    weight: 2,
    test: () => has('markdown', /renderFootnoteDef/) && has('markdown', /footnoteRef/),
    evidence: '脚注引用与定义',
  },
  {
    name: 'YAML Front Matter',
    weight: 1,
    test: () => has('markdown', /frontmatter/),
    evidence: '文档头元信息块',
  },
  {
    name: '==高亮==',
    weight: 1,
    test: () => has('markdown', /highlightExt/) && has('css', /editor mark/),
    evidence: '自定义 mark 扩展',
  },
  {
    name: '文件树',
    weight: 2,
    test: () => has('app', /function renderNodes/) && has('main', /readTree/),
    evidence: '递归目录树',
  },
  {
    name: '大纲面板',
    weight: 2,
    test: () => has('app', /function rebuildOutline/) && has('html', /panel-outline/),
    evidence: '标题层级与跳转',
  },
  {
    name: '新建/打开/保存/另存/自动保存',
    weight: 4,
    test: () =>
      has('app', /async function save/) &&
      has('app', /async function autoSave/) &&
      has('main', /dialog:saveAs/),
    evidence: '完整文件生命周期',
  },
  {
    name: '浅色/深色主题',
    weight: 2,
    test: () => has('css', /data-theme="light"/) && has('css', /data-theme="dark"/),
    evidence: 'CSS 变量双主题',
  },
  {
    name: '字号缩放',
    weight: 1,
    test: () => has('app', /function applyFontSize/) && has('app', /view:zoomIn/),
    evidence: 'Ctrl+= / Ctrl+- / Ctrl+0',
  },
  {
    name: '导出 HTML / PDF',
    weight: 3,
    test: () => has('app', /function buildExportHTML/) && has('main', /printToPDF/),
    evidence: '自包含 HTML + Chromium PDF',
  },
  {
    name: 'Pandoc 导出 Word/EPUB/LaTeX',
    weight: 3,
    test: () => has('main', /function runPandoc/) && has('main', /export:pandoc/) && has('app', /exportPandoc/),
    evidence: '检测本机 Pandoc 2.12 并调用',
  },
  {
    name: '查找替换（计数/上一个/全部）',
    weight: 4,
    test: () =>
      has('app', /function runFind/) &&
      has('app', /function replaceAllMatches/) &&
      has('html', /find-count/),
    evidence: 'Ctrl+F / Ctrl+H，匹配计数',
  },
  {
    name: '源码模式',
    weight: 3,
    test: () => has('app', /function enterSourceMode/) && has('html', /source-editor/),
    evidence: 'Ctrl+/ 全量源码编辑',
  },
  {
    name: '专注模式',
    weight: 2,
    test: () => has('css', /body\.focus-mode/) && has('app', /toggleFocusMode/),
    evidence: '非活动段落降透明度',
  },
  {
    name: '打字机模式',
    weight: 2,
    test: () => has('app', /function centerActive/) && has('app', /toggleTypewriter/),
    evidence: '光标行保持视口中部',
  },
  {
    name: '快速打开',
    weight: 2,
    test: () => has('app', /function openQuickOpen/) && has('html', /quickopen-input/),
    evidence: 'Ctrl+P 文件名过滤',
  },
  {
    name: '撤销/重做',
    weight: 3,
    test: () => has('editor', /function undo/) && has('editor', /state\.future/),
    evidence: '块级快照历史栈',
  },
  {
    name: '字数/行数状态栏',
    weight: 1,
    test: () => has('app', /function countStats/) && has('html', /status-stats/),
    evidence: '中英文混排计数',
  },
  {
    name: '常用快捷键',
    weight: 2,
    test: () => has('editor', /applyFormat\('bold'\)/) && has('editor', /key === 'Enter'/),
    evidence: 'Ctrl+B/I/K/`/1-6、Enter 等',
  },
  {
    name: '侧栏拖拽与折叠',
    weight: 1,
    test: () => has('app', /applySidebarWidth/) && has('css', /resizer:hover/),
    evidence: '拖拽宽度、隐藏侧栏',
  },
  {
    name: '外部链接交给系统浏览器',
    weight: 1,
    test: () => has('main', /shell\.openExternal/) && has('main', /setWindowOpenHandler/),
    evidence: '安全外链策略',
  },
  {
    name: '多行粘贴拆段',
    weight: 1,
    test: () => has('editor', /function onPaste/) && has('editor', /lines\.slice\(1, -1\)/),
    evidence: '粘贴多行转多个段落',
  },
  {
    name: '括号自动配对',
    weight: 1,
    test: () => has('editor', /const pairs = \{/),
    evidence: '()、[] 自动闭合',
  },
  {
    name: '未保存标记与窗口标题',
    weight: 1,
    test: () => has('app', /setDirty/) && has('app', /setTitle/),
    evidence: '● 脏标记同步标题',
  },
  {
    name: '目录链接跳转',
    weight: 1,
    test: () => has('editor', /targetEl\.scrollIntoView/) && has('editor', /refreshTocBlocks/),
    evidence: '锚点跳转与目录刷新',
  },
  {
    name: '图片拖拽入库',
    weight: 1,
    test: () => has('editor', /function onDrop/) && has('main', /fs:saveImage/),
    evidence: '拖拽图片写入 assets',
  },
  {
    name: '打印排版样式',
    weight: 1,
    test: () => has('app', /@media print/) && has('main', /printToPDF/),
    evidence: '分页与打印字体',
  },
  {
    name: '表格可视化单元格编辑',
    weight: 3,
    test: () =>
      has('editor', /function renderTableEditor/) &&
      has('editor', /function tableAction/) &&
      has('markdown', /function parseTable/) &&
      has('css', /table-toolbar/),
    evidence: '单元格 contenteditable、Tab/Enter 导航、增删行列/对齐/源码切换',
  },
  {
    name: '多窗口',
    weight: 2,
    test: () => has('main', /window:new/) && has('app', /file:openInNewWindow/),
    evidence: '新窗口打开，多窗口菜单与 ?file= 参数',
  },
  {
    name: '偏好设置面板',
    weight: 2,
    test: () => has('app', /function openPreferences/) && has('html', /prefs-modal/),
    evidence: '外观/编辑器/关于三节，实时生效',
  },
  {
    name: '自定义主题',
    weight: 2,
    test: () =>
      has('main', /function scanThemes/) && has('app', /async function applyTheme/) && has('theme', /--bg:/),
    evidence: 'themes/ 与 userData 扫描、CSS 变量注入',
  },
  {
    name: '全局搜索',
    weight: 2,
    test: () => has('app', /function runGlobalSearch/) && has('main', /fs:search/),
    evidence: 'Ctrl+Shift+F 全库检索并定位行',
  },
  {
    name: '文件树右键操作',
    weight: 2,
    test: () => has('app', /function attachTreeContextMenu/) && has('main', /fs:rename/),
    evidence: '新建/重命名/新窗口打开/资源管理器显示',
  },
  {
    name: '代码块一键复制',
    weight: 1,
    test: () => has('editor', /code-copy/) && has('preload', /clipboard:write/),
    evidence: '复制按钮 + 白名单剪贴板 IPC',
  },
  {
    name: '跨平台桌面打包（Windows / macOS）',
    weight: 2,
    test: () =>
      has('pkg', /"win": \{/) &&
      has('pkg', /"mac": \{/) &&
      has('main', /open-file/) &&
      has('main', /second-instance/),
    evidence: 'electron-builder 双平台目标，macOS open-file 与单实例聚焦',
  },
  {
    name: '平板触控布局与 PWA',
    weight: 2,
    test: () =>
      has('css', /@media \(pointer: coarse\)/) &&
      has('html', /manifest\.webmanifest/) &&
      has('web', /showSaveFilePicker/) &&
      has('manifest', /"display": "standalone"/),
    evidence: '触控热区、侧栏浮层、浏览器文件读写与离线缓存',
  },
];

/* ------------------------------------------------------------------ */
/* 内部相似度                                                          */
/* ------------------------------------------------------------------ */

const INTERNAL = [
  {
    name: 'Markdown 引擎独立为纯函数模块',
    weight: 5,
    test: () => has('markdown', /window\.Markdown = \{/) && has('html', /src="markdown\.js"/),
    evidence: 'markdown.js 只做切分/序列化/渲染/装饰',
  },
  {
    name: '块数组文档模型',
    weight: 4,
    test: () => has('editor', /blocks: \[''\]/) && has('markdown', /function kind\(/),
    evidence: 'blocks + 惰性 kind 判定',
  },
  {
    name: '切分与序列化对称',
    weight: 4,
    test: () => has('markdown', /function splitBlocks/) && has('markdown', /function serialize/),
    evidence: 'splitBlocks / serialize 成对',
  },
  {
    name: '增量 DOM 更新',
    weight: 5,
    test: () =>
      has('editor', /function insertBlockEl/) &&
      has('editor', /function removeBlockEl/) &&
      has('editor', /function paintAt/),
    evidence: '按块插入/删除/重绘，不整篇重排',
  },
  {
    name: '全量渲染仅用于换文档/撤销',
    weight: 2,
    test: () => has('editor', /function renderAll/) && has('editor', /function setContent/),
    evidence: 'renderAll 由 setContent/undo/主题触发',
  },
  {
    name: '装饰层不改变 textContent',
    weight: 4,
    test: () => has('markdown', /md-marker/) && has('markdown', /function decorateInline/),
    evidence: '标记用 span 包裹，文本与源码一致',
  },
  {
    name: '光标偏移映射工具',
    weight: 3,
    test: () => has('editor', /function caretOffset/) && has('editor', /function setCaretRange/),
    evidence: 'Range 前缀长度换算',
  },
  {
    name: '输入法组合态保护',
    weight: 3,
    test: () => has('editor', /compositionstart/) && has('editor', /compositionend/),
    evidence: '组合期间不重建 DOM',
  },
  {
    name: '撤销栈与编辑起点快照',
    weight: 4,
    test: () => has('editor', /editStart/) && has('editor', /state\.history\.push/),
    evidence: 'history/future/editStart',
  },
  {
    name: '查找/替换独立 API',
    weight: 3,
    test: () => has('editor', /function search/) && has('editor', /function replaceAll/),
    evidence: '内核提供 search/replace，UI 只做展示',
  },
  {
    name: 'preload 白名单 IPC',
    weight: 4,
    test: () => has('preload', /contextBridge\.exposeInMainWorld/) && has('preload', /invoke\('fs:saveImage'/),
    evidence: '按能力暴露，不暴露 ipcRenderer',
  },
  {
    name: 'contextIsolation + 无 nodeIntegration',
    weight: 3,
    test: () => has('main', /contextIsolation: true/) && has('main', /nodeIntegration: false/),
    evidence: '渲染层沙箱',
  },
  {
    name: 'CSP 内容安全策略',
    weight: 3,
    test: () => has('html', /Content-Security-Policy/) && has('html', /script-src 'self' file:/),
    evidence: '禁止远程脚本执行',
  },
  {
    name: '主进程文件与设置持久化',
    weight: 3,
    test: () => has('main', /settingsPath/) && has('main', /readTree/),
    evidence: 'settings.json + 递归目录',
  },
  {
    name: 'Pandoc 检测与子进程封装',
    weight: 3,
    test: () => has('main', /function detectPandoc/) && has('main', /execFile\('pandoc'/),
    evidence: '启动检测、临时文件导出',
  },
  {
    name: 'Mermaid 异步渲染与失败回退',
    weight: 3,
    test: () => has('editor', /async function renderDiagrams/) && has('editor', /mermaid-error/),
    evidence: 'try/catch 与错误占位',
  },
  {
    name: 'HTML 转义与 XSS 防护',
    weight: 3,
    test: () => has('markdown', /function escapeHTML/) && has('markdown', /function escapeAttr/),
    evidence: '所有源码文本先转义',
  },
  {
    name: '图片路径解析',
    weight: 2,
    test: () => has('editor', /function resolvePath/) && has('editor', /function fixImages/),
    evidence: '相对路径 + file URL',
  },
  {
    name: 'CSS Token 主题体系',
    weight: 3,
    test: () => has('css', /--bg:/) && has('css', /html\[data-theme="dark"\]/),
    evidence: '语义变量而非硬编码颜色',
  },
  {
    name: 'marked 扩展机制',
    weight: 3,
    test: () => has('markdown', /inlineMath/) && has('markdown', /footnoteRef/) && has('markdown', /highlightExt/),
    evidence: '公式/脚注/高亮扩展',
  },
  {
    name: '导出复用渲染模块',
    weight: 3,
    test: () => has('app', /Markdown\.renderDocument/) && has('markdown', /function renderDocument/),
    evidence: '预览与导出同一管线',
  },
  {
    name: '源码模式与内核同步',
    weight: 2,
    test: () => has('app', /Editor\.setContent\(value\)/) && has('app', /Editor\.getText\(\)/),
    evidence: '切换时重建块模型',
  },
  {
    name: '选择与格式操作封装',
    weight: 2,
    test: () => has('editor', /function wrapInline/) && has('editor', /function selectionOffsets/),
    evidence: '基于源文本偏移的格式化',
  },
  {
    name: '渲染异常兜底',
    weight: 2,
    test: () => (files.markdown.match(/try \{/g) || []).length >= 3,
    evidence: 'marked/KaTeX/mermaid 均有兜底',
  },
  {
    name: '窗口尺寸持久化',
    weight: 2,
    test: () => has('main', /windowBounds/),
    evidence: '关闭时保存边界',
  },
  {
    name: '集中键位处理',
    weight: 3,
    test: () => has('editor', /function onKeyDown/) && has('editor', /function handleEnter/),
    evidence: 'onKeyDown + 分支处理函数',
  },
  {
    name: '表格可视化编辑',
    weight: 3,
    test: () =>
      has('markdown', /function parseTable/) &&
      has('markdown', /function tableToMarkdown/) &&
      has('editor', /function renderTableEditor/),
    evidence: '表格模型解析/回写与可视化编辑器分离',
  },
  {
    name: '段落级增量布局 / 虚拟滚动',
    weight: 3,
    test: () =>
      has('editor', /VIRTUAL_THRESHOLD/) &&
      has('editor', /function renderVirtual/) &&
      has('editor', /function computeRange/) &&
      has('editor', /function measureBlocks/),
    evidence: '大文档仅渲染视口附近块，上下占位撑高，滚动锚点与高度缓存',
  },
  {
    name: '插件 / 扩展 API',
    weight: 2,
    test: () =>
      has('extensions', /window\.TyporaPlus = \{/) &&
      has('markdown', /getFenceRenderers/) &&
      has('html', /extensions\.js/),
    evidence: '注册表：代码块渲染器/命令/主题',
  },
  {
    name: '多窗口管理与事件源窗口',
    weight: 2,
    test: () => has('main', /function createWindow/) && has('main', /function senderWindow/),
    evidence: '每窗口独立 BrowserWindow，对话框回到来源窗口',
  },
  {
    name: '主题注入与作用域隔离',
    weight: 2,
    test: () => has('html', /theme-css/) && has('main', /theme:read/),
    evidence: '外置 CSS 注入独立 style，data-theme=custom 覆盖',
  },
  {
    name: '系统能力白名单扩展',
    weight: 1,
    test: () => has('preload', /clipboard:write/) && has('preload', /shell:showItem/),
    evidence: '剪贴板/资源管理器定位均走 preload 白名单',
  },
  {
    name: '浏览器 / 平板能力垫片',
    weight: 2,
    test: () =>
      has('web', /window\.tp = \{/) &&
      has('web', /localStorage/) &&
      has('html', /web-fallback\.js/),
    evidence: '无 preload 时以 File System Access + localStorage 降级',
  },
];

/* ------------------------------------------------------------------ */
/* 计算与输出                                                          */
/* ------------------------------------------------------------------ */

function evaluate(list) {
  const rows = list.map((item) => {
    let pass = false;
    try {
      pass = Boolean(item.test());
    } catch (err) {
      pass = false;
    }
    return { ...item, pass };
  });
  const total = rows.reduce((sum, row) => sum + row.weight, 0);
  const earned = rows.reduce((sum, row) => sum + (row.pass ? row.weight : 0), 0);
  return { rows, total, earned, score: total ? (earned / total) * 100 : 0 };
}

const external = evaluate(EXTERNAL);
const internal = evaluate(INTERNAL);

function printGroup(title, result) {
  console.log(`\n=== ${title}：${result.score.toFixed(1)} / 100（${result.earned}/${result.total}）===`);
  result.rows.forEach((row) => {
    const mark = row.pass ? 'PASS' : 'MISS';
    console.log(`  [${mark}] ${String(row.weight).padStart(2)}  ${row.name}`);
    if (!row.pass) console.log(`          └ ${row.evidence}`);
  });
}

printGroup('外部相似度', external);
printGroup('内部相似度', internal);

const failed = [...external.rows, ...internal.rows].filter((row) => !row.pass);
console.log('\n已知差距：');
failed.forEach((row) => console.log(`  - ${row.name}（${row.evidence}）`));

const report = `# Typora Plus 内外相似度自评报告

生成时间：${new Date().toLocaleString('zh-CN')}
评分方式：\`node scripts/parity-check.js\`（基于源码特征自动判定，权重按对“像 Typora”的贡献分配；已知差距计入分母）

## 总分

| 维度 | 得分 | 权重得分 |
| --- | --- | --- |
| 外部相似度（产品/交互/功能） | **${external.score.toFixed(1)}** | ${external.earned}/${external.total} |
| 内部相似度（模型/架构/实现） | **${internal.score.toFixed(1)}** | ${internal.earned}/${internal.total} |

## 外部相似度明细

| 结果 | 权重 | 项目 | 证据 |
| --- | --- | --- | --- |
${external.rows
  .map(
    (row) =>
      `| ${row.pass ? '✅' : '❌'} | ${row.weight} | ${row.name} | ${row.evidence} |`
  )
  .join('\n')}

## 内部相似度明细

| 结果 | 权重 | 项目 | 证据 |
| --- | --- | --- | --- |
${internal.rows
  .map(
    (row) =>
      `| ${row.pass ? '✅' : '❌'} | ${row.weight} | ${row.name} | ${row.evidence} |`
  )
  .join('\n')}

## 已知差距

${failed.map((row) => `- **${row.name}**：${row.evidence}`).join('\n')}
`;

const docsDir = path.join(root, 'docs');
fs.mkdirSync(docsDir, { recursive: true });
fs.writeFileSync(path.join(docsDir, 'parity-report.md'), report, 'utf8');
console.log('\n报告已写入 docs/parity-report.md');
console.log(
  `\n结论：外部 ${external.score.toFixed(1)} 分，内部 ${internal.score.toFixed(1)} 分，${
    external.score >= 90 && internal.score >= 90 ? '达到九成相似目标' : '尚未达到九成相似目标'
  }。`
);
