import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  protocol,
  safeStorage,
  screen,
  shell,
  utilityProcess,
  type MessagePortMain,
} from 'electron';
import type {
  AppearancePreferences,
  DiagnosticPreview,
  WindowPreferences,
} from '@worldforge/contracts';

import { registerCandidatePreviewIpc } from './candidate-preview-ipc.js';
import { registerContinuityIpc } from './continuity-ipc.js';
import { registerGenerationIpc } from './generation-ipc.js';
import { registerLongformAiIpc } from './longform-ai-ipc.js';
import { CoreSupervisor, type UtilityProcessHandle } from './core-supervisor.js';
import { CredentialBroker } from './credential-broker.js';
import { ChatGptOAuth } from './chatgpt-plan-auth.js';
import { ChatGptPlanSessions } from './chatgpt-plan-sessions.js';
import { registerIpcHandlers } from './ipc-handlers.js';
import { ProviderOperationCoordinator } from './provider-operation-coordinator.js';
import { registerNarrativePlanningIpc } from './narrative-planning-ipc.js';
import { installNavigationPolicy, type NavigationWebContents } from './navigation-policy.js';
import { createDiagnosticId, PrivacyLogger } from './privacy-logger.js';
import { requestRendererDraftFlush } from './renderer-shutdown-ipc.js';
import {
  createRendererAssetResponse,
  RENDERER_DOCUMENT_URL,
  RENDERER_SCHEME,
  RENDERER_SCHEMES,
} from './renderer-protocol.js';
import { buildSecureWebPreferences, CONTENT_SECURITY_POLICY } from './security-policy.js';
import { registerStoryKnowledgeIpc } from './story-knowledge-ipc.js';
import {
  captureWindowPreferences,
  restoreWindowPreferences,
  type DisplaySnapshot,
} from './window-state.js';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const preloadPath = path.resolve(currentDirectory, '../../preload/dist/index.cjs');
const rendererRoot = path.resolve(currentDirectory, '../../renderer/dist');
const rendererUrl = RENDERER_DOCUMENT_URL;
const coreEntryPath = path.resolve(
  currentDirectory,
  '../../../../packages/core-service/dist/utility-entry.js',
);
const developmentAppMigrationsPath = path.resolve(currentDirectory, '../../../../migrations/app');
const developmentProjectMigrationsPath = path.resolve(
  currentDirectory,
  '../../../../migrations/project',
);

protocol.registerSchemesAsPrivileged([...RENDERER_SCHEMES]);

if (process.env.WORLDFORGE_E2E === '1' && process.env.WORLDFORGE_E2E_USER_DATA) {
  if (!path.isAbsolute(process.env.WORLDFORGE_E2E_USER_DATA)) {
    throw new Error('WORLDFORGE_E2E_USER_DATA_MUST_BE_ABSOLUTE');
  }
  app.setPath('userData', process.env.WORLDFORGE_E2E_USER_DATA);
}

let mainWindow: BrowserWindow | null = null;
let allowQuit = false;
let shutdownInFlight: Promise<void> | null = null;
let unregisterIpc: (() => void) | null = null;
let startupLogger: PrivacyLogger | null = null;
let startupStage = 'module';

async function announcePackagedSmokeReady(
  window: BrowserWindow,
  supervisor: CoreSupervisor,
): Promise<void> {
  if (!app.isPackaged || process.env.WORLDFORGE_PACKAGED_SMOKE !== '1') return;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const productReady = await window.webContents
      .executeJavaScript('document.body.dataset.productReady === "true"', true)
      .catch(() => false);
    if (productReady === true && supervisor.getStatus().status === 'healthy') {
      process.stdout.write('WORLDFORGE_PACKAGED_READY\n');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('PACKAGED_SMOKE_STARTUP_TIMEOUT');
}

function spawnCore(): UtilityProcessHandle {
  const userDataPath = app.getPath('userData');
  const appMigrationsPath = app.isPackaged
    ? path.join(process.resourcesPath, 'migrations', 'app')
    : developmentAppMigrationsPath;
  const projectMigrationsPath = app.isPackaged
    ? path.join(process.resourcesPath, 'migrations', 'project')
    : developmentProjectMigrationsPath;
  const child = utilityProcess.fork(
    coreEntryPath,
    [
      `--app-database=${path.join(userDataPath, 'app.sqlite')}`,
      `--app-migrations=${appMigrationsPath}`,
      `--project-migrations=${projectMigrationsPath}`,
      `--app-recovery=${path.join(userDataPath, 'recovery', 'app')}`,
      `--project-migration-recovery=${path.join(userDataPath, 'recovery', 'project-migrations')}`,
      `--project-operation-recovery=${path.join(userDataPath, 'recovery', 'project-operations')}`,
      `--app-version=${app.getVersion()}`,
    ],
    {
      serviceName: 'WorldForge Core Service',
    },
  );
  return {
    ...(child.pid ? { pid: child.pid } : {}),
    terminate: () => child.kill(),
    postMessage: (message, transfer) =>
      child.postMessage(message, transfer ? ([...transfer] as MessagePortMain[]) : undefined),
    onMessage: (listener) => {
      child.on('message', listener);
      return () => child.off('message', listener);
    },
    onExit: (listener) => {
      child.on('exit', listener);
      return () => child.off('exit', listener);
    },
  };
}

function displaySnapshots(): readonly DisplaySnapshot[] {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((display) => ({
    id: String(display.id),
    scaleFactor: display.scaleFactor,
    workArea: {
      x: display.workArea.x,
      y: display.workArea.y,
      width: display.workArea.width,
      height: display.workArea.height,
    },
    primary: display.id === primaryId,
  }));
}

function appearanceOf(preferences: WindowPreferences): AppearancePreferences {
  return {
    workspaceAlignment: preferences.workspaceAlignment,
    uiScalePercent: preferences.uiScalePercent,
    bodyFontSize: preferences.bodyFontSize,
    contentWidth: preferences.contentWidth,
  };
}

function navigationAdapter(window: BrowserWindow): NavigationWebContents {
  return {
    on: (_event, listener) => {
      window.webContents.on('will-navigate', listener);
    },
    setWindowOpenHandler: (handler) => {
      window.webContents.setWindowOpenHandler(handler);
    },
    session: {
      on: (_event, listener) => {
        window.webContents.session.on('will-download', listener);
      },
    },
  };
}

async function bootstrap(): Promise<void> {
  startupStage = 'app-ready';
  await app.whenReady();
  startupStage = 'renderer-protocol';
  protocol.handle(RENDERER_SCHEME, (request) =>
    createRendererAssetResponse(request.url, rendererRoot),
  );

  const logger = new PrivacyLogger(path.join(app.getPath('userData'), 'logs'), 'main');
  startupLogger = logger;
  const supervisor = new CoreSupervisor({ spawn: spawnCore, logger });
  const credentialBroker = new CredentialBroker(
    safeStorage,
    path.join(app.getPath('userData'), 'credentials.v1.json'),
  );

  const chatgptPlanSessions = new ChatGptPlanSessions(
    credentialBroker,
    new ChatGptOAuth(path.join(app.getPath('userData'), 'chatgpt-plan'), (url) =>
      shell.openExternal(url),
    ),
  );

  startupStage = 'core-start';
  const coreStart = await supervisor.start();
  if (!coreStart.ok) throw new Error(coreStart.errorCode ?? 'CORE_START_FAILED');

  const loadedPreferences = await supervisor.getWindowPreferences();
  let activeWindowPreferences = restoreWindowPreferences(
    loadedPreferences.ok ? loadedPreferences.preferences : null,
    displaySnapshots(),
  );

  startupStage = 'window-create';
  mainWindow = new BrowserWindow({
    ...activeWindowPreferences.boundsDip,
    minWidth: 720,
    minHeight: 520,
    show: false,
    backgroundColor: '#F5F4F1',
    autoHideMenuBar: true,
    webPreferences: buildSecureWebPreferences(preloadPath, app.isPackaged),
  });
  if (activeWindowPreferences.maximized) mainWindow.maximize();

  let saveTimer: NodeJS.Timeout | undefined;
  let saveChain = Promise.resolve();
  const currentPreferences = (
    appearance: AppearancePreferences = appearanceOf(activeWindowPreferences),
  ): WindowPreferences => {
    const window = mainWindow;
    if (!window) return activeWindowPreferences;
    return captureWindowPreferences(
      window.getNormalBounds(),
      window.isMaximized(),
      displaySnapshots(),
      appearance,
    );
  };
  const persist = (preferences: WindowPreferences): Promise<boolean> => {
    activeWindowPreferences = preferences;
    const operation = saveChain.then(async () => {
      const result = await supervisor.setWindowPreferences(preferences);
      if (result.ok && result.preferences) {
        activeWindowPreferences = result.preferences;
        return true;
      }
      await logger.log('error', 'window.preferences.persist.failed', {
        errorCode: result.ok ? 'COMMON_INTERNAL_999' : result.errorCode,
        processStatus: supervisor.getStatus().status,
      });
      return false;
    });
    saveChain = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  };
  const schedulePersist = (): void => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      void persist(currentPreferences());
    }, 250);
  };
  const flushWindowPreferences = async (): Promise<void> => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = undefined;
    await persist(currentPreferences());
  };
  const updateAppearancePreferences = async (
    appearance: AppearancePreferences,
  ): Promise<WindowPreferences> => {
    const preferences = currentPreferences(appearance);
    if (!(await persist(preferences))) throw new Error('WINDOW_PREFERENCES_SAVE_FAILED');
    return activeWindowPreferences;
  };
  mainWindow.on('move', schedulePersist);
  mainWindow.on('resize', schedulePersist);
  mainWindow.on('maximize', schedulePersist);
  mainWindow.on('unmaximize', schedulePersist);
  const restoreForCurrentDisplays = (): void => {
    const window = mainWindow;
    if (!window) return;
    activeWindowPreferences = restoreWindowPreferences(
      {
        ...activeWindowPreferences,
        boundsDip: window.getNormalBounds(),
        maximized: window.isMaximized(),
      },
      displaySnapshots(),
    );
    window.setBounds(activeWindowPreferences.boundsDip);
    if (activeWindowPreferences.maximized && !window.isMaximized()) window.maximize();
    schedulePersist();
  };
  screen.on('display-added', restoreForCurrentDisplays);
  screen.on('display-removed', restoreForCurrentDisplays);
  screen.on('display-metrics-changed', restoreForCurrentDisplays);

  mainWindow.webContents.session.webRequest.onHeadersReceived(
    { urls: [`${RENDERER_SCHEME}://*/*`] },
    (details, callback) => {
      if (details.url !== rendererUrl) {
        callback(details.responseHeaders ? { responseHeaders: details.responseHeaders } : {});
        return;
      }
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [CONTENT_SECURITY_POLICY],
        },
      });
    },
  );

  startupStage = 'navigation-policy';
  installNavigationPolicy(navigationAdapter(mainWindow), rendererUrl, (url) =>
    shell.openExternal(url),
  );

  startupStage = 'ipc-register';
  const e2eSelection = (name: string): string | null => {
    if (process.env.WORLDFORGE_E2E !== '1') return null;
    const value = process.env[name];
    if (!value) return null;
    if (!path.isAbsolute(value)) throw new Error(`${name}_MUST_BE_ABSOLUTE`);
    return value;
  };
  const chooseFile = async (
    title: string,
    buttonLabel: string,
    e2eVariable: string,
  ): Promise<string | null> => {
    const injected = e2eSelection(e2eVariable);
    if (injected) return injected;
    const window = mainWindow;
    if (!window) return null;
    const selection = await dialog.showOpenDialog(window, {
      title,
      buttonLabel,
      properties: ['openFile'],
      filters: [{ name: '文稿文件', extensions: ['txt', 'md', 'markdown', 'docx'] }],
    });
    return selection.canceled ? null : (selection.filePaths[0] ?? null);
  };
  const chooseDirectory = async (
    title: string,
    buttonLabel: string,
    e2eVariable: string,
  ): Promise<string | null> => {
    const injected = e2eSelection(e2eVariable);
    if (injected) return injected;
    const window = mainWindow;
    if (!window) return null;
    const selection = await dialog.showOpenDialog(window, {
      title,
      buttonLabel,
      properties: ['openDirectory'],
    });
    return selection.canceled ? null : (selection.filePaths[0] ?? null);
  };
  const confirmDiagnosticsExport = async (preview: DiagnosticPreview): Promise<boolean> => {
    if (process.env.WORLDFORGE_E2E === '1') {
      return process.env.WORLDFORGE_E2E_CONFIRM_DIAGNOSTICS === '1';
    }
    const window = mainWindow;
    if (!window || window.isDestroyed()) return false;
    const result = await dialog.showMessageBox(window, {
      type: 'warning',
      title: '确认导出安全诊断包',
      message: '诊断包只包含下列本机运行元数据，不会自动上传。',
      detail: [
        `包含：${preview.manifest.included.join('、')}`,
        `明确排除：${preview.manifest.excluded.join('、')}`,
      ].join('\n'),
      buttons: ['取消', '确认导出'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return result.response === 1;
  };
  const providerOperationCoordinator = new ProviderOperationCoordinator();
  const unregisterBaseIpc = registerIpcHandlers({
    coordinator: providerOperationCoordinator,
    ipcMain,
    supervisor,
    credentialBroker,
    chatgptPlanSessions,
    rendererUrl,
    version: app.getVersion(),
    platform: process.platform,
    enableTestFixtures: process.env.WORLDFORGE_E2E === '1' && !app.isPackaged,
    logger,
    getWindowPreferences: () => activeWindowPreferences,
    setAppearancePreferences: updateAppearancePreferences,
    chooseProjectCreateParent: () =>
      chooseDirectory('选择项目保存位置', '在此创建', 'WORLDFORGE_E2E_CREATE_PARENT'),
    chooseProjectToOpen: () =>
      chooseDirectory('打开 WorldForge 项目', '打开项目', 'WORLDFORGE_E2E_OPEN_WORKSPACE'),
    chooseProjectMoveParent: () =>
      chooseDirectory('选择项目的新位置', '移动到这里', 'WORLDFORGE_E2E_MOVE_PARENT'),
    chooseRecoveryRestoreParent: () =>
      chooseDirectory('选择恢复副本保存位置', '恢复到这里', 'WORLDFORGE_E2E_RESTORE_PARENT'),
    chooseRecoveryExportDirectory: () =>
      chooseDirectory(
        '选择Version导出位置',
        '导出到这里',
        'WORLDFORGE_E2E_RECOVERY_EXPORT_DIRECTORY',
      ),
    chooseTextImportFile: () =>
      chooseFile('选择TXT、Markdown或DOCX旧稿', '预览导入', 'WORLDFORGE_E2E_IMPORT_FILE'),
    chooseTextExportDirectory: () =>
      chooseDirectory('选择文本导出位置', '导出到这里', 'WORLDFORGE_E2E_TEXT_EXPORT_DIRECTORY'),
    confirmDiagnosticsExport,
    chooseDiagnosticsDirectory: () =>
      chooseDirectory('选择诊断包导出位置', '导出诊断包', 'WORLDFORGE_E2E_DIAGNOSTICS_DIRECTORY'),
    chooseRecentLocation: async () => {
      const window = mainWindow;
      if (!window) return null;
      const selection = await dialog.showOpenDialog(window, {
        title: '重新定位项目文件夹',
        buttonLabel: '选择此文件夹',
        properties: ['openDirectory'],
      });
      return selection.canceled ? null : (selection.filePaths[0] ?? null);
    },
  });
  const unregisterContinuityIpc = registerContinuityIpc({ ipcMain, supervisor, rendererUrl });
  const unregisterGenerationIpc = registerGenerationIpc({
    coordinator: providerOperationCoordinator,
    ipcMain,
    supervisor,
    credentialBroker,
    chatgptPlanSessions,
    rendererUrl,
    logger,
  });
  const unregisterNarrativePlanningIpc = registerNarrativePlanningIpc({
    ipcMain,
    supervisor,
    rendererUrl,
  });
  const unregisterStoryKnowledgeIpc = registerStoryKnowledgeIpc({
    ipcMain,
    supervisor,
    rendererUrl,
  });
  const unregisterLongformAiIpc = registerLongformAiIpc({ ipcMain, supervisor, rendererUrl });
  const unregisterPreviewIpc = registerCandidatePreviewIpc({
    ipcMain,
    supervisor,
    rendererUrl,
  });
  unregisterIpc = () => {
    unregisterPreviewIpc();
    unregisterLongformAiIpc();
    unregisterStoryKnowledgeIpc();
    unregisterNarrativePlanningIpc();
    unregisterGenerationIpc();
    unregisterContinuityIpc();
    unregisterBaseIpc();
  };

  const flushRendererDraft = async (): Promise<boolean> => {
    const window = mainWindow;
    if (!window || window.isDestroyed()) return true;
    try {
      return await requestRendererDraftFlush(ipcMain, window.webContents, rendererUrl);
    } catch {
      return false;
    }
  };

  const gracefulShutdown = (): Promise<void> => {
    if (shutdownInFlight) return shutdownInFlight;
    let shutdownCompleted = false;
    shutdownInFlight = (async () => {
      try {
        if (!(await flushRendererDraft())) {
          await logger.log('error', 'draft.autosave.flush.failed', {
            errorCode: 'DB_WRITE_FAILED_004',
            processStatus: supervisor.getStatus().status,
          });
          mainWindow?.show();
          return;
        }
        await flushWindowPreferences();
        const result = await supervisor.shutdown();
        if (!result.ok) {
          await logger.log('error', 'app.shutdown.blocked', {
            errorCode: result.errorCode ?? 'CORE_SHUTDOWN_FAILED',
            diagnosticId: result.diagnosticId ?? null,
            processStatus: supervisor.getStatus().status,
          });
          mainWindow?.show();
          return;
        }
        allowQuit = true;
        screen.off('display-added', restoreForCurrentDisplays);
        screen.off('display-removed', restoreForCurrentDisplays);
        screen.off('display-metrics-changed', restoreForCurrentDisplays);
        unregisterIpc?.();
        unregisterIpc = null;
        mainWindow?.destroy();
        mainWindow = null;
        shutdownCompleted = true;
        app.quit();
      } catch {
        allowQuit = false;
        const diagnosticId = createDiagnosticId();
        try {
          await logger.log('error', 'app.shutdown.unexpected', {
            errorCode: 'CORE_SHUTDOWN_FAILED',
            diagnosticId,
            processStatus: supervisor.getStatus().status,
          });
        } catch {
          // The shutdown latch must still be released when diagnostic logging fails.
        }
        mainWindow?.show();
      } finally {
        if (!shutdownCompleted) shutdownInFlight = null;
      }
    })();
    return shutdownInFlight;
  };

  mainWindow.on('close', (event) => {
    if (allowQuit) return;
    event.preventDefault();
    void gracefulShutdown();
  });

  app.on('before-quit', (event) => {
    if (allowQuit) return;
    event.preventDefault();
    void gracefulShutdown();
  });

  mainWindow.once('ready-to-show', () => {
    if (process.env.WORLDFORGE_E2E !== '1' && process.env.WORLDFORGE_PACKAGED_SMOKE !== '1') {
      mainWindow?.show();
    }
  });

  startupStage = 'renderer-load';
  await mainWindow.loadURL(rendererUrl);
  if (!loadedPreferences.ok || loadedPreferences.preferences === null) {
    await persist(currentPreferences());
  }
  await announcePackagedSmokeReady(mainWindow, supervisor);
  startupStage = 'ready';
}

const bypassSingleInstanceLockForTest = !app.isPackaged && process.env.WORLDFORGE_E2E === '1';
const ownsSingleInstanceLock = bypassSingleInstanceLockForTest || app.requestSingleInstanceLock();

if (!ownsSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  void bootstrap().catch(async () => {
    const diagnosticId = createDiagnosticId();
    await startupLogger?.log('error', 'app.startup.failed', {
      operation: startupStage,
      errorCode: 'APP_STARTUP_FAILED',
      diagnosticId,
    });
    process.stderr.write(
      `${JSON.stringify({ event: 'app.startup.failed', operation: startupStage, diagnosticId })}\n`,
    );
    app.quit();
  });
}
