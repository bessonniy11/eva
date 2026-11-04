import {
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  screen,
  shell,
  type NativeImage,
} from 'electron';
import { isAllowedMicrophoneCheck, isAllowedMicrophoneRequest } from './permissions';
import type { WindowMode } from '../shared/types';

// A true desktop mini-widget, not a scaled-down version of the full dialog.
export const COMPACT_BOUNDS = Object.freeze({ width: 320, height: 128 });
export const STANDARD_BOUNDS = Object.freeze({ width: 390, height: 300 });
export const EXPANDED_BOUNDS = Object.freeze({ width: 1100, height: 720 });

export function boundsForWindowMode(mode: WindowMode): { width: number; height: number } {
  switch (mode) {
    case 'mini': return COMPACT_BOUNDS;
    case 'standard': return STANDARD_BOUNDS;
    case 'expanded': return EXPANDED_BOUNDS;
  }
}

const ICON_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#90c7ff"/>
      <stop offset="1" stop-color="#3978be"/>
    </linearGradient>
  </defs>
  <rect x="5" y="5" width="54" height="54" rx="17" fill="#122235" stroke="#80b8ef" stroke-width="2"/>
  <path d="M18 38c5-15 10-22 14-22s9 7 14 22" fill="none" stroke="url(#g)" stroke-width="6" stroke-linecap="round"/>
  <circle cx="32" cy="40" r="5" fill="#bfe2ff"/>
</svg>`;

export interface WindowController {
  window: BrowserWindow;
  icon: NativeImage;
  setWindowMode(mode: WindowMode): void;
  setAlwaysOnTop(value: boolean): void;
  show(): void;
  hide(): void;
}

export interface WindowControllerOptions {
  preloadPath: string;
  rendererUrl: string;
  isQuitting: () => boolean;
}

export function createWindowController(options: WindowControllerOptions): WindowController {
  const icon = createAppIcon();
  const window = new BrowserWindow({
    ...COMPACT_BOUNDS,
    minWidth: COMPACT_BOUNDS.width,
    minHeight: COMPACT_BOUNDS.height,
    frame: false,
    show: false,
    // The UI has three tested layouts. Free-form resizing stretches the
    // frameless transparent window and breaks transcript/control alignment.
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    autoHideMenuBar: true,
    transparent: true,
    // Win11 DWM otherwise paints opaque caps over a layered window's corners.
    roundedCorners: false,
    backgroundColor: '#00000000',
    icon,
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });

  window.setAlwaysOnTop(true, 'floating');
  lockNavigation(window);
  lockPermissions(window);

  window.once('ready-to-show', () => window.show());
  window.on('close', (event) => {
    if (options.isQuitting()) return;
    event.preventDefault();
    window.hide();
  });

  void window.loadURL(options.rendererUrl);

  return {
    window,
    icon,
    setWindowMode(mode: WindowMode) {
      resizeWindow(window, boundsForWindowMode(mode));
    },
    setAlwaysOnTop(value: boolean) {
      window.setAlwaysOnTop(value, 'floating');
    },
    show() {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    },
    hide() {
      window.hide();
    },
  };
}

export function createAppTray(
  controller: WindowController,
  requestQuit: () => void,
): Tray {
  const tray = new Tray(controller.icon.resize({ width: 20, height: 20 }));
  tray.setToolTip('EVA');
  const rebuildMenu = () => {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: controller.window.isVisible() ? 'Скрыть Еву' : 'Показать Еву',
          click: () => {
            if (controller.window.isVisible()) controller.hide();
            else controller.show();
            rebuildMenu();
          },
        },
        { type: 'separator' },
        { label: 'Выход', click: requestQuit },
      ]),
    );
  };
  tray.on('click', () => {
    if (controller.window.isVisible()) controller.hide();
    else controller.show();
    rebuildMenu();
  });
  rebuildMenu();
  return tray;
}

export function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

function lockNavigation(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    if (url === window.webContents.getURL()) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
  });
}

function lockPermissions(window: BrowserWindow): void {
  const session = window.webContents.session;
  session.setPermissionCheckHandler((webContents, permission, _origin, details) => {
    if (webContents !== window.webContents) return false;
    return isAllowedMicrophoneCheck(permission, details, window.webContents.getURL());
  });
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (webContents !== window.webContents) {
      callback(false);
      return;
    }
    callback(isAllowedMicrophoneRequest(permission, details, window.webContents.getURL()));
  });
}

let resizeGeneration = 0;

function resizeWindow(window: BrowserWindow, requested: { width: number; height: number }): void {
  if (window.isDestroyed()) return;
  const display = screen.getDisplayMatching(window.getBounds());
  const width = Math.min(requested.width, display.workArea.width);
  const height = Math.min(requested.height, display.workArea.height);
  const current = window.getBounds();
  const x = clamp(current.x + Math.round((current.width - width) / 2), display.workArea.x, display.workArea.x + display.workArea.width - width);
  const y = clamp(current.y + Math.round((current.height - height) / 2), display.workArea.y, display.workArea.y + display.workArea.height - height);
  const bounds = { x, y, width, height };
  const generation = ++resizeGeneration;
  try {
    // Native Windows may reject setBounds() on non-resizable windows.
    // Allow resizing only while applying an app-selected layout.
    window.setResizable(true);
    commitBounds(window, bounds);
  } catch {
    // A transparent window can reject the first resize. The next turn retries.
  } finally {
    if (!window.isDestroyed()) window.setResizable(false);
  }
  // Windows can restore the previous bounds of a transparent frameless window
  // asynchronously. Retry once, then lock the window back to fixed dimensions.
  setImmediate(() => {
    if (generation !== resizeGeneration || window.isDestroyed()) return;
    try {
      const applied = window.getBounds();
      if (applied.width !== bounds.width || applied.height !== bounds.height) {
        window.setResizable(true);
        try {
          commitBounds(window, bounds);
        } finally {
          if (!window.isDestroyed()) window.setResizable(false);
        }
      }
      window.setMinimumSize(COMPACT_BOUNDS.width, COMPACT_BOUNDS.height);
    } catch {
      // The saved compact flag is already published. The next toggle can retry.
    }
  });
}

function commitBounds(
  window: BrowserWindow,
  bounds: { x: number; y: number; width: number; height: number },
): void {
  // The current minimum size blocks shrinking a layered window until it is
  // lowered to the target. Animation makes Windows snap the old size back.
  window.setMinimumSize(bounds.width, bounds.height);
  window.setBounds(bounds, false);
}

function createAppIcon(): NativeImage {
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(ICON_SVG).toString('base64')}`;
  const image = nativeImage.createFromDataURL(dataUrl);
  return image.isEmpty() ? nativeImage.createEmpty() : image;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}
