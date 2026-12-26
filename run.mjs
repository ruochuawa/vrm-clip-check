// 对当前页面上的角色跑站、走、跑、冲刺、跳，量衣服有没有穿进身体。
// 先打开本机页面，再设 CLIP_HALL_URL。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './drive.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const HALL_URL = process.env.CLIP_HALL_URL || 'http://127.0.0.1:5173/';
const OUT = join(ROOT, 'out');
const SHOTS = join(OUT, 'shots');
const HOST = 'window.__clipHost || window.__ruochuDebug';

async function hold(page, codes) {
  await page.run(`
    const want = ${JSON.stringify(codes)};
    const cur = window.__held || [];
    for (const k of cur) if (!want.includes(k)) window.dispatchEvent(new KeyboardEvent('keyup', { code: k }));
    for (const k of want) if (!cur.includes(k)) window.dispatchEvent(new KeyboardEvent('keydown', { code: k }));
    window.__held = want;
    return want;
  `);
}

async function frames(page, n) {
  await page.run(`
    for (let i = 0; i < ${n}; i++) await new Promise((r) => requestAnimationFrame(r));
    return ${n};
  `);
}

async function tap(page, code) {
  await page.run(`
    window.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)} }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: ${JSON.stringify(code)} }));
    return true;
  `);
}

async function enterHall(page) {
  const home = await page.run(`return Boolean(window.homeReady && document.querySelector('a[href="#hall"]'))`);
  if (home) {
    await page.run("document.querySelector('a[href=\"#hall\"]').click(); return true");
  } else if (await page.run(`return document.getElementById('btn-mode')?.textContent === '走进展馆'`)) {
    await page.run("document.getElementById('btn-mode').click(); return true");
  }
  if (await page.until("!document.getElementById('loader') || document.getElementById('loader').classList.contains('hidden')", 180) < 0) {
    const text = await page.run("return document.getElementById('loader')?.innerText || ''");
    throw new Error('页面加载超时：' + text.replace(/\s+/g, ' ').trim());
  }
  await sleep(800);
  if (await page.run("return Boolean(document.getElementById('btn-third'))")) {
    await page.run("document.getElementById('btn-third').click(); return true");
  }
  if (await page.until(`(${HOST}) && (${HOST})['vrm']`, 180) < 0) {
    throw new Error('页面上没有当前角色。开发时要把角色挂到 window.__clipHost');
  }
}

async function hideHud(page) {
  await page.run(`
    if (!document.getElementById('clip-shot-style')) {
      const s = document.createElement('style');
      s.id = 'clip-shot-style';
      s.textContent = '.hud-top,.top-actions,.icon-btn,#character-panel,#import-panel,#inspect-card,#profile-card,#orbit-hint,#avatar-credit,#btn-character-toggle,#btn-import-toggle,#btn-portal-toggle,.touch-btn,#walk-joystick{visibility:hidden!important}';
      document.head.append(s);
    }
    return true;
  `);
}

async function lookSide(page) {
  await page.run(`(${HOST}).look?.({ yaw: Math.PI * 0.5, pitch: -0.16, dist: 1.7, facing: 0 }); return true`);
  await frames(page, 8);
}

async function resetStage(page) {
  await hold(page, []);
  await page.run(`
    const d = ${HOST};
    if (d.playerPos) d.playerPos.set(0, 0, 8.6);
    else document.getElementById('btn-reset')?.click();
    d.look?.({ yaw: Math.PI * 0.5, pitch: -0.16, dist: 1.7, facing: 0 });
    return true;
  `);
  await frames(page, 24);
}

async function runMotion(page, name, setup, settle, samples) {
  await resetStage(page);
  await setup();
  await frames(page, settle);
  await lookSide(page);
  await hideHud(page);
  const file = `${name}.jpg`;
  await page.shot(join(SHOTS, file));
  const result = await page.run(`return await window.__clip.sample(${samples}, 3)`);
  await hold(page, []);
  return { name, file, ...result };
}

function writeReportHtml(report) {
  const partRows = Object.values(report.parts.parts).map((p) => (
    `<tr><td>${p.label}</td><td>${p.source}</td><td>${p.verts}</td><td>${p.tris}</td><td>${p.boneCount}</td><td>${p.materials.join('、') || '—'}</td></tr>`
  )).join('');
  const motionBlocks = report.motions.map((m) => {
    const rows = Object.entries(m.pairs).map(([k, v]) => (
      `<tr><td>${k}</td><td>${v.平均边数}</td><td>${v.最深厘米}</td><td>${v.出现比例}%</td></tr>`
    )).join('');
    return `<section class="card">
      <h3>${m.name}</h3>
      <p class="meta">裙子陷腿：平均 ${m.裙子陷腿.平均比例}% ，最深 ${m.裙子陷腿.最深厘米} 厘米。${m.worst?.pair === '裙子陷腿' ? `这一段优先看的是裙子陷腿，最深 ${m.worst.最深厘米} 厘米。` : (m.worst?.pair ? `这一段裙子没有陷进腿里。其余穿过里最深的是 ${m.worst.pair}，${m.worst.最深厘米} 厘米。` : '这一段裙子没有陷进腿里。')}</p>
      <table><thead><tr><th>部位对</th><th>平均穿过边数</th><th>最深（厘米）</th><th>出现穿插的帧</th></tr></thead><tbody>${rows}</tbody></table>
      <figure><img src="shots/${m.file}" alt="${m.name}时的侧面" /><figcaption>${m.name}这一段动作的侧面。</figcaption></figure>
    </section>`;
  }).join('');
  const unlabeled = report.parts.unlabeledBones.length
    ? `<p>这些弹簧骨挂点也认不出部位，已归到未命名布料：${report.parts.unlabeledBones.join('、')}</p>`
    : '<p>这次没有挂点认不出的弹簧骨。</p>';
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>角色动作穿模检查</title>
  <link rel="stylesheet" href="../style.css" />
</head>
<body>
  <header class="top">
    <p class="kicker">公开角色 · 动作检查</p>
    <h1>角色动作穿模检查</h1>
    <p class="lead">角色是 ${report.characterName}。脚本先自动认出当前模型的部位，再跑站、走、跑、冲刺、跳，统计衣服和身体互相穿过的边。</p>
    <p class="meta">测量用时 ${report.seconds} 秒。深度小于 2 毫米的贴面不计入穿过。</p>
  </header>
  <nav class="toc">
    <a href="#how">怎么认部位</a>
    <a href="#parts">这次认到的部位</a>
    <a href="#summary">先看这些</a>
    <a href="#motions">各动作结果</a>
  </nav>
  <main>
    <section class="card" id="how">
      <h2>怎么认部位</h2>
      <ol>
        <li>腿、身体、手、头：读人形骨骼映射，不看文件里的骨头原名。</li>
        <li>弹簧骨先看挂在哪：挂在头上的算头发，挂在胯上或腿上的算裙子或后摆，挂在手臂上的算袖子，挂在胸口的算飘带。</li>
        <li>每个顶点先看衣服骨头的权重。衣服骨头占得够多，就归到对应衣服。</li>
        <li>衣服材质上的其余顶点按衣服算，避免裙摆因为跟着胯骨或腿骨走而被认成身体。裤子按腿算。</li>
        <li>其余顶点跟权重最大的人形骨骼走，分成腿、身体、手、头。</li>
        <li>名字只用来写报告。挂点也找不到时，才归到未命名布料，并且仍然测量。</li>
      </ol>
    </section>
    <section class="card" id="parts">
      <h2>这次认到的部位</h2>
      <table>
        <thead><tr><th>部位</th><th>依据</th><th>顶点</th><th>三角形</th><th>骨头</th><th>材质</th></tr></thead>
        <tbody>${partRows}</tbody>
      </table>
      ${unlabeled}
      <p>会测的部位对：${report.parts.pairs.join('、') || '无'}。</p>
    </section>
    <section class="card" id="summary">
      <h2>先看这些</h2>
      <table>
        <thead><tr><th>动作</th><th>裙子陷腿最深（厘米）</th><th>陷进最坏比例</th><th>优先看的问题</th></tr></thead>
        <tbody>${report.motions.map((m) => `<tr><td>${m.name}</td><td>${m.裙子陷腿.最深厘米}</td><td>${m.裙子陷腿.最坏比例}%</td><td>${m.worst?.pair === '裙子陷腿' ? `裙子陷腿 ${m.worst.最深厘米} 厘米` : '裙子没有陷进腿里'}</td></tr>`).join('')}</tbody>
      </table>
    </section>
    <section id="motions">
      <h2>各动作结果</h2>
      ${motionBlocks}
    </section>
    <section class="card">
      <h2>说明</h2>
      <ul>${report.notes.map((n) => `<li>${n}</li>`).join('')}</ul>
    </section>
  </main>
</body>
</html>`;
  writeFileSync(join(OUT, 'index.html'), html);
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const detect = readFileSync(join(ROOT, 'detect.js'), 'utf8');
  const page = await launch(HALL_URL, { size: [1440, 900] });
  const started = Date.now();
  try {
    await enterHall(page);
    if (await page.until(`(${HOST}).actions?.idle && (${HOST}).actions?.sprint && (${HOST})['vrm']`, 40) < 0) {
      throw new Error('动作没有准备好');
    }
    const injected = await page.run(`${detect}\nreturn window.__clip ? 'ok' : 'fail'`);
    if (injected !== 'ok') throw new Error('检测脚本没有挂上');
    const parts = await page.run('return window.__clip.recognize()');
    const legs = await page.run('return window.__clip.buildLegCapsules()');
    await page.run(`(${HOST}).look?.({ yaw: Math.PI, pitch: -0.1, dist: 2.3, facing: 0 }); return true`);
    await frames(page, 8);
    await hideHud(page);
    await page.shot(join(SHOTS, '识别后站立.jpg'));

    const motions = [];
    let walking = false;
    const setWalk = async (want) => {
      if (walking === want) return;
      await tap(page, 'KeyC');
      walking = want;
    };
    motions.push(await runMotion(page, '站', async () => { await hold(page, []); }, 50, 6));
    motions.push(await runMotion(page, '走', async () => {
      await hold(page, []);
      await setWalk(true);
      await hold(page, ['KeyW']);
    }, 70, 8));
    motions.push(await runMotion(page, '跑', async () => {
      await hold(page, []);
      await setWalk(false);
      await hold(page, ['KeyW']);
    }, 70, 8));
    motions.push(await runMotion(page, '冲刺', async () => {
      await setWalk(false);
      await hold(page, ['KeyW', 'ShiftLeft']);
    }, 70, 8));
    motions.push(await runMotion(page, '跳', async () => {
      await hold(page, []);
      await tap(page, 'Space');
    }, 14, 8));
    await hold(page, []);

    const report = {
      title: '角色动作穿模检查',
      character: 'victoria',
      characterName: 'Victoria',
      when: new Date().toISOString(),
      seconds: +((Date.now() - started) / 1000).toFixed(1),
      depthMinMm: 2,
      parts,
      legs,
      motions,
      notes: [
        '检测算法不读角色配置里的材质名单。',
        '腿、身体、手、头来自人形骨骼。',
        '裙子、头发、袖子、飘带先看弹簧骨挂在头、胯、手臂还是胸口。',
        '名字和材质只用来写报告。挂点也找不到时，归到未命名布料，仍然测量。',
        '穿过：一条边穿过另一块网格的三角形，深度至少 2 毫米。头发和头深过 2 厘米才计入，避免把头皮贴合算成穿模。',
        '陷腿：只量裙子骨头权重大于 0.6 的顶点。腿的粗细在绑定姿势里按人形腿骨，从腿部皮肤网格量。裤子和外层衣服不算进腿的轮廓。每条腿骨分 12 段、16 个方向，取最外半径。裙子点落到这条轮廓里面、深过 3 毫米才算陷进去。',
        '裙子贴着腰、袖子贴着肩时，接缝附近会出现浅层穿过。判断裙子有没有穿进腿，看陷腿深度。其余部位对仍按网格边穿过记录。',
      ],
    };
    writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
    writeReportHtml(report);
    console.log(JSON.stringify({
      character: report.characterName,
      seconds: report.seconds,
      unlabeled: parts.unlabeledBones,
      motions: motions.map((m) => ({
        name: m.name,
        sink: m.裙子陷腿,
        worst: m.worst,
      })),
    }, null, 2));
  } finally {
    await page.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
