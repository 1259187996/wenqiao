import { contextBridge, ipcRenderer } from 'electron'

/**
 * 通用转发桥：
 *   渲染层不逐个声明能力，统一走 forward(channel, ...args)。
 * 这样主进程新增能力时，preload 完全不用改。
 */
const api = {
  send: (channel: string, ...args: unknown[]) => ipcRenderer.send(channel, ...args),
  on: (channel: string, cb: (...args: unknown[]) => void) => {
    const listener = (_e: unknown, ...args: unknown[]) => cb(...args)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  },
  forward: (channel: string, ...args: unknown[]) => ipcRenderer.invoke('ipc/forward', { channel, args }),
  invoke: (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
  removeAllListeners: (channel: string) => ipcRenderer.removeAllListeners(channel),
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
    contextBridge.exposeInMainWorld('platform', process.platform)
  } catch {
    /* ignore */
  }
} else {
  ;(window as unknown as Record<string, unknown>).api = api
}
