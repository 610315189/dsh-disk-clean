// Safe cleanup target catalogue.
//
// Every target is a fixed, hard-coded location under a well-known Windows root.
// The agent may only refer to targets by id — it can never pass an arbitrary
// path to `disk_apply`. All entries are caches, temp files, updater staging
// areas, or regenerable shader caches: no chat history, bookmarks, passwords,
// saved documents, or user-generated files are included.

import { homedir } from 'node:os';
import { join } from 'node:path';

const HOME = process.env.USERPROFILE || homedir();
const LOCAL = process.env.LOCALAPPDATA || join(HOME, 'AppData', 'Local');
const ROAMING = process.env.APPDATA || join(HOME, 'AppData', 'Roaming');
const PROGRAM_DATA = process.env.ProgramData || 'C:\\ProgramData';
const PF_X86 =
  process.env['ProgramFiles(x86)'] ||
  process.env.ProgramFiles ||
  'C:\\Program Files (x86)';

export const ROOTS = {
  USERPROFILE: HOME,
  LOCALAPPDATA: LOCAL,
  APPDATA: ROAMING,
  ProgramData: PROGRAM_DATA,
  'ProgramFiles(x86)': PF_X86,
};

/**
 * target shape:
 *   id          stable identifier used by tools
 *   label       short zh label
 *   root        key from ROOTS
 *   segments    path segments appended to the root (never user supplied)
 *   mode        'contents' = empty the directory but keep it; 'dir' = remove it
 *   exclude     optional basename prefixes to keep when emptying
 *   risk        'safe' | 'low'
 *   why         what gets removed and what is preserved (shown to the agent)
 */
export const TARGETS = [
  {
    id: 'pip-cache',
    label: 'pip 下载缓存',
    root: 'LOCALAPPDATA',
    segments: ['pip', 'Cache'],
    mode: 'contents',
    risk: 'safe',
    why: '仅删除 pip 的 wheel/http 下载缓存；已安装包与 pip 配置保留。',
  },
  {
    id: '360-service-worker',
    label: '360 浏览器 Service Worker 缓存',
    root: 'LOCALAPPDATA',
    segments: ['360ChromeX', 'Chrome', 'User Data', 'Default', 'Service Worker'],
    mode: 'contents',
    risk: 'safe',
    why: '浏览器可自动重建；书签(360Bookmarks/Bookmarks)、历史(360History)、密码(Login Data)、IndexedDB 均不在范围内。',
  },
  {
    id: '360-cache',
    label: '360 浏览器 HTTP 缓存',
    root: 'LOCALAPPDATA',
    segments: ['360ChromeX', 'Chrome', 'User Data', 'Default', 'Cache'],
    mode: 'contents',
    risk: 'safe',
    why: '仅 HTTP 缓存，浏览器按需重建。',
  },
  {
    id: '360-code-cache',
    label: '360 浏览器 Code Cache',
    root: 'LOCALAPPDATA',
    segments: ['360ChromeX', 'Chrome', 'User Data', 'Default', 'Code Cache'],
    mode: 'contents',
    risk: 'safe',
    why: '仅 V8 编译缓存，浏览器按需重建。',
  },
  {
    id: 'doubao-update-data',
    label: '豆包更新包缓存',
    root: 'LOCALAPPDATA',
    segments: ['Doubao', 'User Data', 'update_data'],
    mode: 'contents',
    risk: 'safe',
    why: '仅旧版更新包；Doubao\\User Data\\Default 中的应用数据保留。',
  },
  {
    id: 'doubao-gecko-cache',
    label: '豆包 gecko 缓存',
    root: 'LOCALAPPDATA',
    segments: ['Doubao', 'User Data', 'gecko_cache'],
    mode: 'contents',
    risk: 'safe',
    why: '可重建的网络栈缓存。',
  },
  {
    id: 'quark-updates',
    label: '夸克更新包缓存',
    root: 'LOCALAPPDATA',
    segments: ['Quark', 'User Data', 'updates'],
    mode: 'contents',
    risk: 'safe',
    why: '仅更新包；Quark 程序与用户数据保留。',
  },
  {
    id: 'baidu-netdisk-update',
    label: '百度网盘更新包',
    root: 'APPDATA',
    segments: ['baidu', 'BaiduNetdisk', 'AutoUpdate', 'Download'],
    mode: 'contents',
    risk: 'safe',
    why: '仅自动更新下载目录；网盘配置与同步文件不在范围内。',
  },
  {
    id: 'google-updater-cache',
    label: 'Google 更新器缓存',
    root: 'ProgramFiles(x86)',
    segments: ['Google', 'GoogleUpdater', 'crx_cache'],
    mode: 'contents',
    risk: 'safe',
    why: 'CRX 组件下载缓存；已安装组件保留。',
  },
  {
    id: 'genie-updater',
    label: 'WorkBuddy 更新器残留',
    root: 'LOCALAPPDATA',
    segments: ['@genieworkbuddy-desktop-updater'],
    mode: 'contents',
    risk: 'safe',
    why: '旧版安装包残留。',
  },
  {
    id: 'obsidian-updater',
    label: 'Obsidian 更新器残留',
    root: 'LOCALAPPDATA',
    segments: ['obsidian-updater'],
    mode: 'contents',
    risk: 'safe',
    why: '旧版安装包残留；笔记库不受影响。',
  },
  {
    id: 'chatbox-updater',
    label: 'Chatbox 更新器残留',
    root: 'LOCALAPPDATA',
    segments: ['xyz.chatboxapp.app-updater'],
    mode: 'contents',
    risk: 'safe',
    why: '旧版安装包残留。',
  },
  {
    id: 'crash-dumps',
    label: '崩溃转储',
    root: 'LOCALAPPDATA',
    segments: ['CrashDumps'],
    mode: 'contents',
    risk: 'safe',
    why: '历史崩溃 dump 文件。',
  },
  {
    id: 'inet-cache',
    label: 'IE/系统的 INetCache',
    root: 'LOCALAPPDATA',
    segments: ['Microsoft', 'Windows', 'INetCache'],
    mode: 'contents',
    risk: 'safe',
    why: '系统网络缓存。',
  },
  {
    id: 'user-temp',
    label: '用户临时文件',
    root: 'LOCALAPPDATA',
    segments: ['Temp'],
    mode: 'contents',
    exclude: ['dsh-'],
    risk: 'low',
    why: '清空用户 Temp，但保留所有 dsh-* 临时目录（当前会话可能正在使用）。',
  },
  {
    id: 'windows-temp',
    label: 'Windows 临时文件',
    root: null,
    absolute: 'C:\\Windows\\Temp',
    mode: 'contents',
    risk: 'low',
    why: '系统临时目录；被占用的文件会被跳过，不报错。',
  },
  {
    id: 'wxwork-qtcef',
    label: '企业微信 qtCef 浏览器缓存',
    root: 'USERPROFILE',
    segments: ['Documents', 'WXWork', 'qtCef'],
    mode: 'children',
    children: ['Service Worker', 'Cache', 'Code Cache'],
    risk: 'safe',
    why: '仅 qtCef 缓存子目录；企业微信聊天与文件数据保留。',
  },
  {
    id: 'wxwork-profiles-cache',
    label: '企业微信账号 CEF 缓存',
    root: 'USERPROFILE',
    segments: ['Documents', 'WXWork'],
    mode: 'per-account-children',
    children: ['WXWorkCefCache', 'CefCache', 'Cache'],
    risk: 'safe',
    why: '在每个账号目录内只删 CEF 缓存子目录；账号数据、聊天记录与已收文件保留。',
  },
  {
    id: 'wxwork-component-cache',
    label: '企业微信组件缓存',
    root: 'USERPROFILE',
    segments: ['Documents', 'WXWork', 'component_crx_cache'],
    mode: 'contents',
    risk: 'safe',
    why: '组件更新缓存。',
  },
  {
    id: 'qq-temp',
    label: 'QQ 临时文件',
    root: 'APPDATA',
    segments: ['Tencent', 'QQ', 'Temp'],
    mode: 'contents',
    risk: 'safe',
    why: 'QQ 临时目录；聊天记录保留。',
  },
  {
    id: 'wechat-radium',
    label: '微信 radium 缓存',
    root: 'APPDATA',
    segments: ['Tencent', 'WeChat', 'radium'],
    mode: 'contents',
    risk: 'safe',
    why: '微信内置浏览器缓存；聊天记录与文件保留。',
  },
  {
    id: 'naughty-dog-psolibs',
    label: '游戏着色器缓存 (Uncharted / TLL)',
    root: 'ProgramData',
    segments: ['Naughty Dog'],
    mode: 'per-account-children',
    children: ['psolibs'],
    risk: 'safe',
    why: 'PSO 着色器缓存，游戏会自行重建；存档与安装文件保留。',
  },
];

export function resolveTarget(target) {
  if (target.absolute) return target.absolute;
  const base = ROOTS[target.root];
  if (!base) throw new Error(`未知路径根: ${target.root}`);
  return join(base, ...target.segments);
}

export function targetById(id) {
  return TARGETS.find((t) => t.id === id);
}
