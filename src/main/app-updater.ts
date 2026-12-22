import type { BrowserWindow } from 'electron'
import { ipcMain } from 'electron'
import { autoUpdater } from 'electron-updater'
import { getQuitAndInstallArguments } from './installer-command'
import { getSettings } from './store-node'
import { getLogger } from './util'

const log = getLogger('app-updater')

const GITHUB_UPDATE_OWNER = 'FB208'
const GITHUB_UPDATE_REPO = 'chatbox'

/** 将内部 SemVer 映射版本（如 1.25.0-custom.1）还原为 4 段显示版本（1.25.0.1） */
function formatDisplayVersion(version: string): string {
  return version.replace(/^(\d+\.\d+\.\d+)-custom\.(\d+)$/, '$1.$2')
}

function sendToRenderer(win: BrowserWindow | null, channel: string, data?: unknown) {
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, data)
  }
}

export class AppUpdater {
  private getWindow: () => BrowserWindow | null
  private isChecking = false

  constructor(getWindow: () => BrowserWindow | null) {
    this.getWindow = getWindow

    log.transports.file.level = 'info'
    autoUpdater.logger = log
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true

    autoUpdater.on('checking-for-update', () => {
      sendToRenderer(this.getWindow(), 'updater:checking')
    })

    autoUpdater.on('update-available', (info) => {
      sendToRenderer(this.getWindow(), 'updater:available', { version: formatDisplayVersion(info.version) })
    })

    autoUpdater.on('update-not-available', () => {
      sendToRenderer(this.getWindow(), 'updater:not-available')
    })

    autoUpdater.on('download-progress', (progress) => {
      sendToRenderer(this.getWindow(), 'updater:progress', {
        percent: Math.round(progress.percent),
        bytesPerSecond: progress.bytesPerSecond,
        transferred: progress.transferred,
        total: progress.total,
      })
    })

    autoUpdater.on('update-downloaded', (info) => {
      sendToRenderer(this.getWindow(), 'updater:downloaded', { version: formatDisplayVersion(info.version) })
    })

    autoUpdater.on('error', (err) => {
      log.error('auto_updater error:', err)
      sendToRenderer(this.getWindow(), 'updater:error', { message: err?.message || 'Unknown error' })
    })

    // Guard against double-registration (defensive — AppUpdater is singleton)
    ipcMain.removeHandler('updater:check')
    ipcMain.handle('updater:check', async () => {
      if (this.isChecking) return { started: false }
      try {
        const result = await this.tryUpdate()
        // electron-updater returns null without firing events in dev mode
        if (!result) sendToRenderer(this.getWindow(), 'updater:not-available')
      } catch (e) {
        log.error('auto_updater: check failed', e)
        sendToRenderer(this.getWindow(), 'updater:error', {
          message: e instanceof Error ? e.message : 'Unknown error',
        })
      }
      return { started: true }
    })

    ipcMain.removeHandler('install-update')
    ipcMain.handle('install-update', () => {
      autoUpdater.quitAndInstall(...getQuitAndInstallArguments(process.platform))
    })

    const settings = getSettings()
    if (settings.autoUpdate) {
      setTimeout(() => this.tryUpdate().catch((e) => log.error('auto_updater: startup check failed', e)), 5_000)
      setInterval(
        () => this.tryUpdate().catch((e) => log.error('auto_updater: scheduled check failed', e)),
        1000 * 60 * 60
      )
      log.info('Update timer started, checking every hour')
    }
  }

  /** 通过 GitHub Release 正式通道检查并下载更新 */
  async tryUpdate() {
    if (this.isChecking) {
      log.info('auto_updater: check already in progress, skipping')
      return null
    }

    this.isChecking = true
    try {
      autoUpdater.channel = 'latest'
      autoUpdater.allowPrerelease = false
      autoUpdater.allowDowngrade = false
      autoUpdater.setFeedURL({
        provider: 'github',
        owner: GITHUB_UPDATE_OWNER,
        repo: GITHUB_UPDATE_REPO,
        releaseType: 'release',
      })

      const result = await autoUpdater.checkForUpdates()
      // The download rejects separately from the update check. The updater's
      // error event already reports the failure to the renderer.
      void result?.downloadPromise?.catch(() => {})
      return result
    } finally {
      this.isChecking = false
    }
  }
}
