import { contextBridge, ipcRenderer } from 'electron'

/**
 * 原生地址栏的 preload。
 *
 * 只做两件事：接收主进程推送的当前 URL，把「复制」交给主进程（剪贴板在主进程里写，避免
 * 沙箱化渲染进程拿不到剪贴板）。这里不接触任何站点数据。
 */
contextBridge.exposeInMainWorld('urlBar', {
  onUrl: (listener: (url: string) => void) => {
    ipcRenderer.on('url-bar:url', (_event, url: unknown) => {
      listener(typeof url === 'string' ? url : '')
    })
  },
  copy: (text: string) => ipcRenderer.invoke('url-bar:copy', text),
})
