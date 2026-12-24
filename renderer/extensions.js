/**
 * extensions.js — 轻量扩展注册表
 *
 * 第三方（或未来的内置模块）可以注册：
 *  - 自定义代码块渲染器（按语言）
 *  - 命令
 *  - 主题样式
 */
(() => {
  'use strict';

  const registry = {
    fenceRenderers: Object.create(null),
    commands: Object.create(null),
    themes: Object.create(null),
  };

  function registerFenceRenderer(language, renderer) {
    if (!language || typeof renderer !== 'function') return false;
    registry.fenceRenderers[String(language).toLowerCase()] = renderer;
    return true;
  }

  function getFenceRenderers() {
    return registry.fenceRenderers;
  }

  function registerCommand(name, handler) {
    if (!name || typeof handler !== 'function') return false;
    registry.commands[name] = handler;
    return true;
  }

  function runCommand(name, ...args) {
    const handler = registry.commands[name];
    if (typeof handler !== 'function') return undefined;
    return handler(...args);
  }

  function registerTheme(name, css) {
    if (!name || typeof css !== 'string') return false;
    registry.themes[name] = css;
    return true;
  }

  function getThemes() {
    return { ...registry.themes };
  }

  window.TyporaPlus = {
    version: '0.0.5',
    registerFenceRenderer,
    getFenceRenderers,
    registerCommand,
    runCommand,
    registerTheme,
    getThemes,
  };
})();
