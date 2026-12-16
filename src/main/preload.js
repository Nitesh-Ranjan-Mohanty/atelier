'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, ...args) => fn(...args));

contextBridge.exposeInMainWorld('api', {
  initial: call('project:initial'),
  pick: call('project:pick'),
  list: call('file:list'),
  entries: call('dir:entries'),
  status: call('file:status'),
  branch: call('git:branch'),
  create: call('file:create'),
  rename: call('file:rename'),
  trash: call('file:trash'),
  copyPath: call('path:copy'),
  read: call('file:read'),
  write: call('file:write'),
  mtime: call('file:mtime'),
  termCreate: call('term:create'),
  termWrite: call('term:write'),
  termResize: call('term:resize'),
  termKill: call('term:kill'),
  onTermData: on('term:data'),
  onTermExit: on('term:exit'),
  copyText: call('clipboard:write'),
  readClipboard: call('clipboard:read'),
  saveLayout: call('layout:save'),
  setDirty: call('app:dirty'),
});
