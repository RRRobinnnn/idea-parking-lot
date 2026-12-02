const {app, BrowserWindow, dialog, Menu, session} = require('electron');
const {spawn} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const path = require('node:path');
const {createInterface} = require('node:readline');

let win, backend, exiting = false;
app.setName('Idea Parking Lot');
app.setAppUserModelId('IdeaParkingLot.Desktop');
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.show();
    win?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (exiting || !backend || backend.exitCode !== null) return;
    event.preventDefault();
    exiting = true;
    const timer = setTimeout(() => backend.kill(), 3000);
    backend.once('close', () => {clearTimeout(timer); app.quit();});
    backend.stdin.end();
  });
  app.whenReady().then(openWindow).catch(() => {
    dialog.showErrorBox('灵感停车场', '无法启动本机工作区。请确认数据目录可写、上一次打开的工作区已关闭，再重新打开应用。');
    app.quit();
  });
}

async function openWindow() {
  const folder = path.join(process.resourcesPath, 'service');
  const key = randomBytes(32).toString('hex');
  backend = spawn(path.join(folder,'runtime','python.exe'),
    ['-B', path.join(folder, 'desktop.py'), path.join(app.getPath('userData'), 'data')], {
      cwd: folder, stdio: ['pipe','pipe','ignore'], windowsHide: true,
      env: {...process.env, PARKING_WINDOW_KEY: key},
    });
  backend.stdin.on('error', () => {});
  const lines = createInterface({input: backend.stdout});
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('startup timeout')), 25000);
    lines.once('line', value => {clearTimeout(timeout); resolve(Number(value));});
    backend.once('exit', () => {clearTimeout(timeout); reject(new Error('backend exited'));});
    backend.once('error', error => {clearTimeout(timeout); reject(error);});
  });
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('port');
  const origin = `http://127.0.0.1:${port}`;
  const ownPage = (url) => {try {return new URL(url).origin === origin;} catch {return false;}};
  const profile = session.fromPartition('persist:parking');
  profile.webRequest.onBeforeSendHeaders({urls:['http://*/*','https://*/*']}, (details, done) => {
    if (!ownPage(details.url)) return done({cancel:true});
    done({requestHeaders: {...details.requestHeaders, 'X-Parking-Window':key}});
  });
  let microphoneGranted = false;
  profile.setPermissionCheckHandler((contents, perm, requestingOrigin) =>
    contents === win?.webContents && ownPage(requestingOrigin) &&
    (perm === 'media' ? microphoneGranted : perm === 'clipboard-sanitized-write'));
  profile.setPermissionRequestHandler(async (contents, perm, reply, details) => {
    if (contents !== win?.webContents || !ownPage(contents.getURL()) || !ownPage(details.requestingUrl) || !details.isMainFrame) return reply(false);
    if (perm === 'clipboard-sanitized-write') return reply(true);
    if (perm !== 'media' || !details.mediaTypes?.length || details.mediaTypes.some(t => t !== 'audio')) return reply(false);
    if (!microphoneGranted) {
      const {response} = await dialog.showMessageBox(win, {message:'允许使用麦克风记录想法？',
        detail:'录音只在这台电脑转写。', buttons:['允许','取消'], cancelId:1, defaultId:0});
      microphoneGranted = response === 0;
    }
    reply(microphoneGranted);
  });
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({title:'灵感停车场',width:900,height:750,minWidth:355,minHeight:460,
    backgroundColor:'#faf9f6',icon:path.join(folder,'app.ico'),webPreferences:{session:profile,
      sandbox:true, contextIsolation:true, nodeIntegration:false, devTools:false}});
  win.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  win.webContents.on('will-navigate', (event, url) => {if (!ownPage(url)) event.preventDefault();});
  backend.on('exit', () => {
    if (!exiting) {dialog.showErrorBox('灵感停车场','本机服务已关闭。请重新打开应用继续。'); app.quit();}
  });
  await win.loadURL(origin);
}
