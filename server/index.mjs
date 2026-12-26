import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';

const app = express();
const PORT = Number(process.env.ORCAFLOW_PORT) || 3456;
const LOCAL_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i;
const MAX_3MF_BYTES = 70 * 1024 * 1024; // 70 MB hard cap on decoded .3MF payload
const MAX_TEMP_3MF_FILES = 10;

let activeOpenFileHandler = null;

// Strictly allow localhost origins only (blocks cross-origin drive-by requests from external sites!)
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || LOCAL_ORIGIN_RE.test(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
  })
);
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && !LOCAL_ORIGIN_RE.test(origin)) {
    return res.status(403).json({ error: 'Yalnızca yerel (localhost) isteklere izin verilir.' });
  }
  next();
});
app.use(express.json({ limit: '95mb' }));

const VALID_TARGETS = new Set(['orca', 'bambu']);

function getSlicerRootDir(target) {
  if (target === 'orca' && process.env.ORCAFLOW_ORCA_DIR) {
    return process.env.ORCAFLOW_ORCA_DIR;
  }
  if (target === 'bambu' && process.env.ORCAFLOW_BAMBU_DIR) {
    return process.env.ORCAFLOW_BAMBU_DIR;
  }

  const folderName = target === 'bambu' ? 'BambuStudio' : 'OrcaSlicer';
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, folderName);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', folderName);
  }
  return path.join(os.homedir(), '.config', folderName);
}

function getSlicerConfPath(target) {
  const confName = target === 'bambu' ? 'BambuStudio.conf' : 'OrcaSlicer.conf';
  return path.join(getSlicerRootDir(target), confName);
}

/**
 * Resolves the exact user process folder and optional Bambu Cloud / Orca user ID.
 * Bambu Studio stores logged-in profiles under user/<10-digit-id>/process/,
 * and logged-out/LAN profiles under user/default/process/.
 */
function resolveSlicerUserProfileInfo(target) {
  const rootDir = getSlicerRootDir(target);
  const userDir = path.join(rootDir, 'user');
  let activeAccountFolder = 'default';
  let cloudUserId = '';

  if (fs.existsSync(userDir)) {
    try {
      const entries = fs.readdirSync(userDir, { withFileTypes: true }).filter((d) => d.isDirectory());

      if (target === 'bambu') {
        // Prefer logged-in 8..14-digit numeric Bambu Cloud user ID folder when present
        const numericAccount = entries.find((d) => /^\d{8,14}$/.test(d.name));
        if (numericAccount) {
          activeAccountFolder = numericAccount.name;
          cloudUserId = numericAccount.name;
        }
      } else {
        // OrcaSlicer: prefer 'default' if present, else UUID/numeric folder
        const hasDefault = entries.some((d) => d.name === 'default');
        if (!hasDefault && entries.length > 0) {
          const nonEmpty = entries.find((d) => fs.existsSync(path.join(userDir, d.name, 'process')));
          if (nonEmpty) {
            activeAccountFolder = nonEmpty.name;
            if (/^\d{8,14}$/.test(nonEmpty.name)) cloudUserId = nonEmpty.name;
          }
        }
      }
    } catch {
      // fallback to default
    }
  }

  const processDir = path.join(userDir, activeAccountFolder, 'process');
  return {
    rootDir,
    userDir,
    activeAccountFolder,
    cloudUserId,
    processDir,
    rootExists: fs.existsSync(rootDir),
    processDirExists: fs.existsSync(processDir),
  };
}

function readSlicerConf(target) {
  const confPath = getSlicerConfPath(target);
  if (!fs.existsSync(confPath)) return null;
  try {
    // Strip optional UTF-8 BOM + trailing "# MD5 checksum ..." comment line
    const raw = fs.readFileSync(confPath, 'utf8').replace(/^\uFEFF/, '');
    const cleaned = raw.replace(/\r?\n#[^\r\n]*\s*$/, '');
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

function getRecentProjectsFromConf(conf) {
  if (!conf || !conf.recent_projects || typeof conf.recent_projects !== 'object') return [];
  return Object.entries(conf.recent_projects)
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([key, filePath]) => {
      const normalized = String(filePath);
      const exists = fs.existsSync(normalized);
      let sizeKb = 0;
      let modifiedAt = 0;
      if (exists) {
        try {
          const stat = fs.statSync(normalized);
          sizeKb = Math.round(stat.size / 1024);
          modifiedAt = stat.mtimeMs;
        } catch {
          // ignore
        }
      }
      return {
        id: key,
        name: path.basename(normalized),
        filePath: normalized,
        exists,
        sizeKb,
        modifiedAt,
      };
    })
    .filter((item) => item.exists && /\.(3mf|stl|obj)$/i.test(item.name));
}

function findSlicerExecutable(target) {
  const isBambu = target === 'bambu';
  const candidates =
    process.platform === 'win32'
      ? isBambu
        ? [
            'C:\\Program Files\\Bambu Studio\\bambu-studio.exe',
            path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Bambu Studio', 'bambu-studio.exe'),
            'C:\\Program Files (x86)\\Bambu Studio\\bambu-studio.exe',
          ]
        : [
            'C:\\Program Files\\OrcaSlicer\\orca-slicer.exe',
            path.join(process.env.LOCALAPPDATA || '', 'Programs', 'OrcaSlicer', 'orca-slicer.exe'),
            'C:\\Program Files (x86)\\OrcaSlicer\\orca-slicer.exe',
            'D:\\OrcaSlicer\\orca-slicer.exe',
          ]
      : process.platform === 'darwin'
      ? isBambu
        ? ['/Applications/BambuStudio.app/Contents/MacOS/BambuStudio']
        : ['/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer']
      : isBambu
      ? ['/usr/bin/bambu-studio', '/usr/local/bin/bambu-studio']
      : ['/usr/bin/orca-slicer', '/usr/local/bin/orca-slicer'];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }

  // Note: Never spawn binaries directly under C:\Program Files\WindowsApps (MSIX ACLs emit EACCES).
  // Check safe App Execution Alias shim under %LOCALAPPDATA%\Microsoft\WindowsApps instead.
  if (process.platform === 'win32' && !isBambu && process.env.LOCALAPPDATA) {
    const shim = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'orca-slicer.exe');
    if (fs.existsSync(shim)) return shim;
  }

  return null;
}

const WIN_RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

function sanitizeFileName(name) {
  let clean = String(typeof name === 'string' ? name : 'OrcaFlow_Profile')
    .replace(/[<>:"/\\|?*\x00-\x1F\x7F&^%!`$]/g, '')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 110);
  if (!clean || WIN_RESERVED_NAME_RE.test(clean)) {
    clean = `_${clean || 'OrcaFlow_Profile'}`;
  }
  return clean;
}

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function streamFileSafely(filePath, fileName, res) {
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-File-Name', encodeURIComponent(fileName));
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(404).json({ error: 'Dosya okunamadı.' });
    } else {
      res.end();
    }
  });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}

function pruneOldTemp3mf(outDir) {
  try {
    const entries = fs
      .readdirSync(outDir)
      .filter((f) => f.toLowerCase().endsWith('.3mf'))
      .map((f) => {
        const full = path.join(outDir, f);
        try {
          return { full, mtimeMs: fs.statSync(full).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const stale of entries.slice(MAX_TEMP_3MF_FILES)) {
      try {
        fs.unlinkSync(stale.full);
      } catch {
        // File might still be open in slicer; skip silently
      }
    }
  } catch {
    // ignore cleanup failures
  }
}

function buildSingleSlicerStatus(target) {
  const info = resolveSlicerUserProfileInfo(target);
  const conf = readSlicerConf(target);
  const executablePath = findSlicerExecutable(target);

  let existingProfiles = [];
  if (info.processDirExists) {
    try {
      existingProfiles = fs
        .readdirSync(info.processDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace(/\.json$/, ''))
        .slice(0, 30);
    } catch {
      existingProfiles = [];
    }
  }

  const recentProjects = getRecentProjectsFromConf(conf).map(({ filePath: _fp, ...rest }) => rest);
  const detectedMachine = conf?.presets?.machine || conf?.models?.[0]?.model || null;
  const version = conf?.header || null;

  return {
    target,
    installed: info.rootExists || info.processDirExists || Boolean(executablePath),
    dirDetected: info.processDirExists || info.rootExists,
    processDir: info.processDir,
    activeAccountFolder: info.activeAccountFolder,
    cloudUserId: info.cloudUserId || null,
    executablePath,
    version,
    detectedMachine,
    existingProfiles,
    recentProjects,
  };
}

function writeSlicerProfileToDisk(target, profileName, profileJson) {
  const info = resolveSlicerUserProfileInfo(target);
  fs.mkdirSync(info.processDir, { recursive: true });

  const safeName = sanitizeFileName(profileName);
  const jsonPath = path.join(info.processDir, `${safeName}.json`);
  const infoPath = path.join(info.processDir, `${safeName}.info`);

  const finalJson = {
    ...profileJson,
    name: safeName,
    print_settings_id: safeName,
    from: 'User',
  };

  fs.writeFileSync(jsonPath, JSON.stringify(finalJson, null, '\t'), 'utf8');

  const infoContent = [
    'sync_info = create',
    `user_id = ${info.cloudUserId || ''}`,
    'setting_id = ',
    'base_id = ',
    `updated_time = ${Math.floor(Date.now() / 1000)}`,
  ].join('\n');
  fs.writeFileSync(infoPath, infoContent, 'utf8');

  return {
    safeName,
    jsonPath,
    infoPath,
    accountFolder: info.activeAccountFolder,
    cloudUserId: info.cloudUserId || null,
  };
}

function validateTarget(req, res) {
  const target = String(req.params.target || '').toLowerCase();
  if (!VALID_TARGETS.has(target)) {
    res.status(400).json({ error: 'Geçersiz dilimleyici hedefi. Desteklenenler: orca, bambu.' });
    return null;
  }
  return target;
}

// ============================================================================
// Dual-Slicer Unified Endpoints (/api/slicers/* and /api/slicer/:target/*)
// ============================================================================
app.get('/api/slicers/status', (_req, res) => {
  res.json({
    connected: true,
    slicers: {
      orca: buildSingleSlicerStatus('orca'),
      bambu: buildSingleSlicerStatus('bambu'),
    },
  });
});

app.get('/api/slicer/:target/recent-file/:id', (req, res) => {
  const target = validateTarget(req, res);
  if (!target) return;

  const conf = readSlicerConf(target);
  const projects = getRecentProjectsFromConf(conf);
  const match = projects.find((p) => p.id === req.params.id);
  if (!match || !fs.existsSync(match.filePath)) {
    return res.status(404).json({ error: 'Proje dosyası diskte bulunamadı.' });
  }
  streamFileSafely(match.filePath, match.name, res);
});

app.post('/api/slicer/:target/install-profile', (req, res) => {
  const target = validateTarget(req, res);
  if (!target) return;

  try {
    const { profileName, profileJson } = req.body || {};
    if (typeof profileName !== 'string' || !profileName.trim() || !isPlainObject(profileJson)) {
      return res.status(400).json({ error: 'Geçersiz profil verisi.' });
    }
    const result = writeSlicerProfileToDisk(target, profileName, profileJson);
    const label = target === 'bambu' ? 'Bambu Studio' : 'OrcaSlicer';
    res.json({
      success: true,
      target,
      profileName: result.safeName,
      jsonPath: result.jsonPath,
      accountFolder: result.accountFolder,
      cloudUserId: result.cloudUserId,
      message: `Profil doğrudan ${label} (${result.accountFolder}) kullanıcı klasörüne kaydedildi.`,
    });
  } catch (err) {
    res.status(500).json({
      error: 'Profil kaydedilemedi: ' + (err instanceof Error ? err.message : String(err)),
    });
  }
});

app.post('/api/slicer/:target/install-bundle', (req, res) => {
  const target = validateTarget(req, res);
  if (!target) return;

  try {
    const { profiles } = req.body || {};
    if (!Array.isArray(profiles) || profiles.length === 0 || profiles.length > 30) {
      return res.status(400).json({ error: 'Profil listesi geçersiz (1-30 arası olmalı).' });
    }
    for (const p of profiles) {
      if (!p || typeof p.profileName !== 'string' || !p.profileName.trim() || !isPlainObject(p.profileJson)) {
        return res.status(400).json({ error: 'Paket içindeki bir profil verisi geçersiz.' });
      }
    }
    const saved = profiles.map((p) => writeSlicerProfileToDisk(target, p.profileName, p.profileJson));
    res.json({
      success: true,
      target,
      count: saved.length,
      names: saved.map((s) => s.safeName),
      accountFolder: saved[0]?.accountFolder,
    });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.post('/api/slicer/:target/open-folder', (req, res) => {
  const target = validateTarget(req, res);
  if (!target) return;

  const info = resolveSlicerUserProfileInfo(target);
  const dirToOpen = info.processDirExists ? info.processDir : info.rootExists ? info.rootDir : null;
  if (!dirToOpen) {
    return res.status(404).json({ error: 'Dilimleyici profil klasörü bulunamadı.' });
  }
  if (typeof activeOpenFileHandler === 'function') {
    Promise.resolve(activeOpenFileHandler(dirToOpen)).catch(() => {});
  } else if (process.platform === 'win32') {
    execFile('explorer.exe', [dirToOpen], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [dirToOpen], () => {});
  } else {
    execFile('xdg-open', [dirToOpen], () => {});
  }
  res.json({ success: true, opened: dirToOpen });
});

app.post('/api/slicer/:target/launch', (req, res) => {
  const target = validateTarget(req, res);
  if (!target) return;

  const exe = findSlicerExecutable(target);
  if (!exe) {
    const label = target === 'bambu' ? 'Bambu Studio' : 'OrcaSlicer';
    return res.status(404).json({
      error: `${label} yürütülebilir dosyası otomatik bulunamadı. Lütfen uygulamayı manuel başlatın.`,
    });
  }
  try {
    const child = spawn(exe, [], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    res.json({ success: true, executablePath: exe });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// Direct Zero-Restart Configured .3MF Launch (saves to temp & opens directly in OrcaSlicer / Bambu Studio!)
app.post('/api/slicer/:target/open-3mf', async (req, res) => {
  const target = validateTarget(req, res);
  if (!target) return;

  try {
    const { fileName, base64Data } = req.body || {};
    if (typeof fileName !== 'string' || !fileName.trim() || typeof base64Data !== 'string' || !base64Data) {
      return res.status(400).json({ error: 'Geçersiz 3MF verisi.' });
    }

    const buf = Buffer.from(base64Data, 'base64');
    if (buf.length < 30 || buf.length > MAX_3MF_BYTES) {
      return res.status(400).json({ error: '3MF dosya boyutu geçersiz veya 70 MB sınırını aşıyor.' });
    }
    // Verify ZIP magic bytes (PK\x03\x04) so arbitrary files can never be written & launched!
    if (buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04) {
      return res.status(400).json({ error: 'Geçersiz 3MF/ZIP arşivi (imza doğrulaması başarısız).' });
    }

    const outDir = path.join(os.tmpdir(), 'OrcaFlow', 'projects');
    fs.mkdirSync(outDir, { recursive: true });

    const safeBase = sanitizeFileName(fileName.replace(/\.3mf$/i, ''));
    const uniqueSuffix = Date.now().toString(36).slice(-5);
    const outPath = path.join(outDir, `${safeBase}_${uniqueSuffix}.3mf`);
    fs.writeFileSync(outPath, buf);
    pruneOldTemp3mf(outDir);

    const exe = findSlicerExecutable(target);
    const label = target === 'bambu' ? 'Bambu Studio' : 'OrcaSlicer';

    if (exe) {
      const child = spawn(exe, [outPath], { detached: true, stdio: 'ignore' });
      child.on('error', () => {
        // Fallback silently if direct spawn fails
        if (typeof activeOpenFileHandler === 'function') {
          Promise.resolve(activeOpenFileHandler(outPath)).catch(() => {});
        }
      });
      child.unref();
      return res.json({
        success: true,
        launched: true,
        method: 'executable',
        savedPath: outPath,
        message: `${safeBase}.3mf doğrudan ${label} içinde ayarlı olarak açıldı (aç-kapa gerekmez).`,
      });
    }

    // Safe OS handler without shell/cmd.exe (Electron shell.openPath or execFile explorer.exe / open / xdg-open)
    if (typeof activeOpenFileHandler === 'function') {
      const openErr = await Promise.resolve(activeOpenFileHandler(outPath)).catch((e) => String(e));
      if (!openErr) {
        return res.json({
          success: true,
          launched: true,
          method: 'electron-shell',
          savedPath: outPath,
          message: `${safeBase}.3mf oluşturuldu ve varsayılan 3MF dilimleyicinizde açıldı (aç-kapa gerekmez).`,
        });
      }
    }

    if (process.platform === 'win32') {
      execFile('explorer.exe', [outPath], () => {});
      return res.json({
        success: true,
        launched: true,
        method: 'os-default',
        savedPath: outPath,
        message: `${safeBase}.3mf oluşturuldu ve varsayılan 3MF dilimleyicinizde açıldı.`,
      });
    }
    if (process.platform === 'darwin') {
      execFile('open', [outPath], () => {});
      return res.json({
        success: true,
        launched: true,
        method: 'os-default',
        savedPath: outPath,
        message: `${safeBase}.3mf oluşturuldu ve varsayılan 3MF dilimleyicinizde açıldı.`,
      });
    }
    if (process.platform === 'linux') {
      execFile('xdg-open', [outPath], () => {});
      return res.json({
        success: true,
        launched: true,
        method: 'os-default',
        savedPath: outPath,
        message: `${safeBase}.3mf oluşturuldu ve varsayılan 3MF dilimleyicinizde açıldı.`,
      });
    }

    res.json({
      success: true,
      launched: false,
      savedPath: outPath,
      message: `${safeBase}.3mf kaydedildi.`,
    });
  } catch (err) {
    res.status(500).json({
      error: 'Ayarlı 3MF açılamadı: ' + (err instanceof Error ? err.message : String(err)),
    });
  }
});

// ============================================================================
// Dual SSE Live Watcher (managed inside startBridgeServer with clean stop())
// ============================================================================
const sseClients = new Set();
const lastTopProjects = { orca: '', bambu: '' };
const watchedConfPaths = new Set();

function startConfigWatchers() {
  for (const target of ['orca', 'bambu']) {
    const confPath = getSlicerConfPath(target);
    if (watchedConfPaths.has(confPath)) continue;
    watchedConfPaths.add(confPath);

    const initialConf = readSlicerConf(target);
    const initialRecent = getRecentProjectsFromConf(initialConf);
    if (initialRecent[0]) {
      lastTopProjects[target] = `${initialRecent[0].name}:${initialRecent[0].modifiedAt}`;
    }

    fs.watchFile(confPath, { interval: 2500 }, () => {
      const updatedConf = readSlicerConf(target);
      const recent = getRecentProjectsFromConf(updatedConf);
      if (!recent[0]) return;
      const sig = `${recent[0].name}:${recent[0].modifiedAt}`;
      if (sig !== lastTopProjects[target]) {
        lastTopProjects[target] = sig;
        const payload = JSON.stringify({
          type: 'slicer_project_updated',
          slicer: target,
          project: { id: recent[0].id, name: recent[0].name, sizeKb: recent[0].sizeKb },
        });
        for (const client of Array.from(sseClients)) {
          try {
            client.write(`data: ${payload}\n\n`);
          } catch {
            sseClients.delete(client);
          }
        }
      }
    });
  }
}

function stopConfigWatchers() {
  for (const confPath of watchedConfPaths) {
    try {
      fs.unwatchFile(confPath);
    } catch {
      // ignore
    }
  }
  watchedConfPaths.clear();
  for (const client of Array.from(sseClients)) {
    try {
      client.end();
    } catch {
      // ignore
    }
  }
  sseClients.clear();
}

function handleSse(req, res) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  try {
    res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
  } catch {
    return;
  }
  sseClients.add(res);
  req.on('close', () => {
    sseClients.delete(res);
  });
}

app.get('/api/slicers/watch-events', handleSse);
app.get('/api/orca/watch-events', handleSse);

// ============================================================================
// Backwards-Compatible Legacy /api/orca/* Aliases
// ============================================================================
app.get('/api/orca/status', (_req, res) => {
  const orca = buildSingleSlicerStatus('orca');
  res.json({
    connected: true,
    orcaDirDetected: orca.dirDetected,
    processDir: orca.processDir,
    executablePath: orca.executablePath,
    orcaVersion: orca.version,
    detectedMachine: orca.detectedMachine,
    existingProfiles: orca.existingProfiles,
    recentProjects: orca.recentProjects,
  });
});

app.get('/api/orca/recent-file/:id', (req, res) => {
  const conf = readSlicerConf('orca');
  const projects = getRecentProjectsFromConf(conf);
  const match = projects.find((p) => p.id === req.params.id);
  if (!match || !fs.existsSync(match.filePath)) {
    return res.status(404).json({ error: 'OrcaSlicer proje dosyası diskte bulunamadı.' });
  }
  streamFileSafely(match.filePath, match.name, res);
});

// ============================================================================
// Optional Free Local Ollama Auto-Detection (0 TL, 100% Local!)
// ============================================================================
app.get('/api/ai/ollama-status', async (_req, res) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const resp = await fetch('http://127.0.0.1:11434/api/tags', { signal: controller.signal });
    if (!resp.ok) return res.json({ available: false, models: [] });
    const data = await resp.json();
    const models = Array.isArray(data.models) ? data.models.map((m) => m.name) : [];
    res.json({ available: models.length > 0, models });
  } catch {
    res.json({ available: false, models: [] });
  } finally {
    clearTimeout(timer);
  }
});

app.post('/api/ai/ollama-chat', async (req, res) => {
  const { prompt, system, model } = req.body || {};
  if (typeof prompt !== 'string' || !prompt.trim()) {
    return res.status(400).json({ error: 'Geçersiz soru.' });
  }

  const tagsController = new AbortController();
  const tagsTimer = setTimeout(() => tagsController.abort(), 2000);
  let chosenModel = model;
  try {
    if (!chosenModel) {
      const tagsResp = await fetch('http://127.0.0.1:11434/api/tags', { signal: tagsController.signal });
      if (!tagsResp.ok) return res.status(503).json({ error: 'Ollama yanıt vermiyor.' });
      const tags = await tagsResp.json();
      chosenModel = tags?.models?.[0]?.name;
    }
  } catch (err) {
    return res.status(503).json({ error: String(err) });
  } finally {
    clearTimeout(tagsTimer);
  }

  if (!chosenModel) return res.status(404).json({ error: 'Ollama modeli bulunamadı.' });

  const genController = new AbortController();
  const genTimer = setTimeout(() => genController.abort(), 25000);
  try {
    const genResp = await fetch('http://127.0.0.1:11434/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: chosenModel, system, prompt, stream: false }),
      signal: genController.signal,
    });
    if (!genResp.ok) {
      return res.status(503).json({ error: `Ollama hatası (${genResp.status})` });
    }
    const out = await genResp.json();
    res.json({ reply: out.response, model: chosenModel });
  } catch (err) {
    res.status(503).json({ error: String(err) });
  } finally {
    clearTimeout(genTimer);
  }
});

let staticMounted = false;

export function startBridgeServer(options = {}) {
  const host = options.host || '127.0.0.1';
  const preferredPort = options.port ?? PORT;
  const staticDir = options.staticDir || null;
  if (typeof options.openFile === 'function') {
    activeOpenFileHandler = options.openFile;
  }

  startConfigWatchers();

  if (staticDir && fs.existsSync(staticDir) && !staticMounted) {
    staticMounted = true;
    app.use(express.static(staticDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      // Use { root: staticDir } to avoid Express send@1.2.1 dotfile 404 when ancestor dir starts with "."!
      res.sendFile('index.html', { root: staticDir });
    });
  }

  const makeStop = (srv) => () => {
    stopConfigWatchers();
    try {
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      srv.close();
    } catch {
      // ignore
    }
  };

  return new Promise((resolve, reject) => {
    const server = app.listen(preferredPort, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : preferredPort;
      console.log(`[OrcaFlow Bridge] http://${host}:${actualPort} üzerinde çalışıyor`);
      console.log(`[OrcaFlow Bridge] OrcaSlicer:   ${resolveSlicerUserProfileInfo('orca').processDir}`);
      console.log(`[OrcaFlow Bridge] Bambu Studio: ${resolveSlicerUserProfileInfo('bambu').processDir}`);
      resolve({ server, port: actualPort, host, stop: makeStop(server) });
    });

    server.on('error', (err) => {
      if (err && err.code === 'EADDRINUSE' && options.fallbackEphemeral) {
        const fallbackServer = app.listen(0, host, () => {
          const addr = fallbackServer.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : 0;
          console.log(`[OrcaFlow Bridge] Port ${preferredPort} doluydu, http://${host}:${actualPort} açıldı`);
          resolve({ server: fallbackServer, port: actualPort, host, stop: makeStop(fallbackServer) });
        });
        fallbackServer.on('error', reject);
      } else {
        reject(err);
      }
    });
  });
}

// Auto-start when invoked directly via `node server/index.mjs`
const currentFile = fileURLToPath(import.meta.url);
if (
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === path.resolve(currentFile).toLowerCase()
) {
  startBridgeServer({ port: PORT });
}
