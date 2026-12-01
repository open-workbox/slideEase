// 把 promo.html 逐帧渲染成 MP4（需要电脑上装有 ffmpeg）。
// 用法：
//   npx electron promo/render.js               出全部：带字幕版、无字幕版、字幕文件、封面
//   npx electron promo/render.js --shots=1.6,14.5   只截几帧看效果（输出到 promo/out/shot-*.png）
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

app.commandLine.appendSwitch('force-device-scale-factor', '1'); // 按 1:1 像素渲染，不受系统缩放影响

const W = 1080, H = 1920, FPS = 30;
const OUT = path.join(__dirname, 'out');
const arg = (k) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : null; };

const srtTime = (s) => {
  const ms = Math.round(s * 1000);
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60, r = ms % 1000;
  const z = (n, l = 2) => String(n).padStart(l, '0');
  return `${z(h)}:${z(m)}:${z(sec)},${z(r, 3)}`;
};

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const win = new BrowserWindow({
    show: false, width: W, height: H, useContentSize: true, enableLargerThanScreen: true, frame: false,
    webPreferences: { offscreen: true, backgroundThrottling: false },
  });
  win.webContents.setFrameRate(60);
  await win.loadFile(path.join(__dirname, 'promo.html'), { query: { render: '1' } });
  const run = (js) => win.webContents.executeJavaScript(js);
  await run('document.fonts.ready.then(() => 1)');
  await new Promise((r) => setTimeout(r, 800)); // 等图片、表情字体加载

  // 渲染某一时刻并截图：页面画完两帧后强制重绘，取这次重绘的画面（避免拿到上一时刻的旧画面）
  const nextPaint = () => new Promise((res) => {
    const h = (_e, _dirty, image) => { clearTimeout(to); win.webContents.off('paint', h); res(image); };
    const to = setTimeout(() => { win.webContents.off('paint', h); res(null); }, 1500);
    win.webContents.on('paint', h);
  });
  const frame = async (t, opt) => {
    await run(`renderAt(${t}, ${JSON.stringify(opt)}); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    await new Promise((r) => setTimeout(r, 40)); // 给合成器留出时间，确保送出的是这一时刻的画面
    // 离屏渲染的画面可能晚一到几帧送出：反复重绘，直到连续两次画面完全一样才算稳定
    let img = null, prev = null;
    for (let k = 0; k < 8; k++) {
      const painted = nextPaint();
      win.webContents.invalidate();
      img = await painted;
      if (!img) break;
      const buf = img.toBitmap();
      if (prev && k >= 1 && buf.equals(prev)) break;
      prev = buf;
    }
    if (!img) img = await win.webContents.capturePage();
    const sz = img.getSize();
    if (sz.width !== W || sz.height !== H) img = img.resize({ width: W, height: H, quality: 'best' });
    return img.toPNG();
  };

  await frame(0, { subs: true }); // 预热：第一次截图会拿到空白画面，丢掉
  const shots = arg('shots');
  if (shots) {
    for (const s of shots.split(',')) fs.writeFileSync(path.join(OUT, `shot-${s}.png`), await frame(Number(s), { subs: true }));
    console.log('shots done');
    app.exit(0);
    return;
  }

  // 字幕文件（剪映 / 必剪等都能导入）
  const subs = JSON.parse(await run('JSON.stringify(SUBS)'));
  const dur = await run('DURATION');
  fs.writeFileSync(path.join(OUT, 'slideease-promo.srt'),
    subs.map(([a, b, s], i) => `${i + 1}\n${srtTime(a)} --> ${srtTime(b)}\n${s}\n`).join('\n'), 'utf8');

  // 封面
  fs.writeFileSync(path.join(OUT, 'cover.png'), await frame(1.9, { subs: false, cover: true }));

  for (const v of [{ name: 'slideease-promo', subs: true }, { name: 'slideease-promo-nosub', subs: false }]) {
    const dir = path.join(OUT, 'frames-' + v.name);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const n = Math.round(dur * FPS);
    for (let i = 0; i < n; i++) {
      fs.writeFileSync(path.join(dir, `f${String(i).padStart(5, '0')}.png`), await frame(i / FPS, { subs: v.subs }));
      if (i % 90 === 0) console.log(`${v.name} ${i}/${n}`);
    }
    const mp4 = path.join(OUT, v.name + '.mp4');
    // 附一条静音音轨：有些平台和剪辑软件对没有音轨的视频处理不好
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f%05d.png'),
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-shortest',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'medium', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', mp4],
    { stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status !== 0) { console.error('ffmpeg failed for', v.name); app.exit(1); return; }
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('wrote', mp4);
  }
  app.exit(0);
});
