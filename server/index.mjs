import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';

const app = express();
const PORT = 3456;

app.use(cors());
app.use(express.json({ limit: '15mb' }));

function getOrcaRootDir() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'OrcaSlicer');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'OrcaSlicer');
  }
  return path.join(os.homedir(), '.config', 'OrcaSlicer');
}

function getOrcaProcessDir() {
  return path.join(getOrcaRootDir(), 'user', 'default', 'process');
}

function readOrcaConf() {
  const confPath = path.join(getOrcaRootDir(), 'OrcaSlicer.conf');
  if (!fs.existsSync(confPath)) return null;
  try {
    const raw = fs.readFileSync(confPath, 'utf8');
    // OrcaSlicer appends "# MD5 checksum ..." at the end of OrcaSlicer.conf
    const cleaned = raw.replace(/\r?\n#[^\r\n]*\s*$/, '');
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

function getRecentProjectsFromConf(conf) {
  if (!conf || !conf.recent_projects || typeof conf.recent_projects !== 'object') return [];
  const entries = Object.entries(conf.recent_projects)
    .sort(([a], [b]) => a.localeCompare(b))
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

  return entries;
}

function findOrcaExecutable() {
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\OrcaSlicer\\orca-slicer.exe',
          path.join(process.env.LOCALAPPDATA || '', 'Programs', 'OrcaSlicer', 'orca-slicer.exe'),
          'C:\\Program Files (x86)\\OrcaSlicer\\orca-slicer.exe',
          'D:\\OrcaSlicer\\orca-slicer.exe',
        ]
      : process.platform === 'darwin'
      ? ['/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer']
      : ['/usr/bin/orca-slicer', '/usr/local/bin/orca-slicer'];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function sanitizeFileName(name) {
  return String(name || 'OrcaFlow_Profile')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .trim()
    .slice(0, 120);
}

function writeOrcaProfileToDisk(profileName, profileJson) {
  const processDir = getOrcaProcessDir();
  fs.mkdirSync(processDir, { recursive: true });

  const safeName = sanitizeFileName(profileName);
  const jsonPath = path.join(processDir, `${safeName}.json`);
  const infoPath = path.join(processDir, `${safeName}.info`);

  const finalJson = {
    ...profileJson,
    name: safeName,
    print_settings_id: safeName,
    from: 'User',
  };

  fs.writeFileSync(jsonPath, JSON.stringify(finalJson, null, '\t'), 'utf8');

  const infoContent = [
    'sync_info = create',
    'user_id = ',
    'setting_id = ',
    'base_id = ',
    `updated_time = ${Math.floor(Date.now() / 1000)}`,
  ].join('\n');
  fs.writeFileSync(infoPath, infoContent, 'utf8');

  return { safeName, jsonPath };
}

// 1. OrcaSlicer Rich Status + Auto-Detected Printer + Recent .3MF Projects
app.get('/api/orca/status', (_req, res) => {
  const processDir = getOrcaProcessDir();
  const dirExists = fs.existsSync(processDir);
  const executablePath = findOrcaExecutable();
  const conf = readOrcaConf();

  let existingProfiles = [];
  if (dirExists) {
    try {
      existingProfiles = fs
        .readdirSync(processDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace(/\.json$/, ''))
        .slice(0, 30);
    } catch {
      existingProfiles = [];
    }
  }

  const recentProjects = getRecentProjectsFromConf(conf).map(({ filePath: _fp, ...rest }) => rest);
  const detectedMachine = conf?.presets?.machine || conf?.models?.[0]?.model || null;
  const orcaVersion = conf?.header || null;

  res.json({
    connected: true,
    orcaDirDetected: dirExists,
    processDir,
    executablePath,
    orcaVersion,
    detectedMachine,
    existingProfiles,
    recentProjects,
  });
});

// 2. Load a Recent OrcaSlicer .3MF Project directly into OrcaSense (whitelisted by OrcaSlicer.conf!)
app.get('/api/orca/recent-file/:id', (req, res) => {
  const conf = readOrcaConf();
  const projects = getRecentProjectsFromConf(conf);
  const match = projects.find((p) => p.id === req.params.id);
  if (!match || !fs.existsSync(match.filePath)) {
    return res.status(404).json({ error: 'OrcaSlicer proje dosyası diskte bulunamadı.' });
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-File-Name', encodeURIComponent(match.name));
  fs.createReadStream(match.filePath).pipe(res);
});

// 3. Server-Sent Events (SSE): Watch OrcaSlicer.conf for newly opened/saved projects in real time!
const sseClients = new Set();
let lastTopProject = '';

const confPath = path.join(getOrcaRootDir(), 'OrcaSlicer.conf');
if (fs.existsSync(confPath)) {
  const initialConf = readOrcaConf();
  const initialRecent = getRecentProjectsFromConf(initialConf);
  if (initialRecent[0]) lastTopProject = `${initialRecent[0].name}:${initialRecent[0].modifiedAt}`;

  fs.watchFile(confPath, { interval: 2500 }, () => {
    const updatedConf = readOrcaConf();
    const recent = getRecentProjectsFromConf(updatedConf);
    if (!recent[0]) return;
    const sig = `${recent[0].name}:${recent[0].modifiedAt}`;
    if (sig !== lastTopProject) {
      lastTopProject = sig;
      const payload = JSON.stringify({
        type: 'orca_project_updated',
        project: { id: recent[0].id, name: recent[0].name, sizeKb: recent[0].sizeKb },
      });
      for (const client of sseClients) {
        client.write(`data: ${payload}\n\n`);
      }
    }
  });
}

app.get('/api/orca/watch-events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
  sseClients.add(res);
  req.on('close', () => {
    sseClients.delete(res);
  });
});

// 4. Install Single Profile to OrcaSlicer
app.post('/api/orca/install-profile', (req, res) => {
  try {
    const { profileName, profileJson } = req.body;
    if (!profileName || !profileJson || typeof profileJson !== 'object') {
      return res.status(400).json({ error: 'Geçersiz profil verisi.' });
    }
    const { safeName, jsonPath } = writeOrcaProfileToDisk(profileName, profileJson);
    res.json({
      success: true,
      profileName: safeName,
      jsonPath,
      message: 'Profil doğrudan OrcaSlicer kullanıcı klasörüne kaydedildi.',
    });
  } catch (err) {
    res.status(500).json({
      error: 'Profil kaydedilemedi: ' + (err instanceof Error ? err.message : String(err)),
    });
  }
});

// 5. Install ALL 3 Presets (Yavaş + Orta + Hızlı) to OrcaSlicer in 1 Click!
app.post('/api/orca/install-bundle', (req, res) => {
  try {
    const { profiles } = req.body;
    if (!Array.isArray(profiles) || profiles.length === 0) {
      return res.status(400).json({ error: 'Profil listesi boş.' });
    }
    const saved = profiles.map((p) => writeOrcaProfileToDisk(p.profileName, p.profileJson));
    res.json({
      success: true,
      count: saved.length,
      names: saved.map((s) => s.safeName),
    });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// 6. Open OrcaSlicer Process Folder in Explorer
app.post('/api/orca/open-folder', (_req, res) => {
  const processDir = getOrcaProcessDir();
  if (!fs.existsSync(processDir)) {
    return res.status(404).json({ error: 'OrcaSlicer profil klasörü bulunamadı.' });
  }
  if (process.platform === 'win32') {
    execFile('explorer.exe', [processDir], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [processDir], () => {});
  } else {
    execFile('xdg-open', [processDir], () => {});
  }
  res.json({ success: true });
});

// 7. Launch OrcaSlicer
app.post('/api/orca/launch', (_req, res) => {
  const exe = findOrcaExecutable();
  if (!exe) {
    return res.status(404).json({
      error: 'OrcaSlicer yürütülebilir dosyası otomatik bulunamadı. Lütfen OrcaSlicer uygulamasını başlatın.',
    });
  }
  try {
    const child = spawn(exe, [], { detached: true, stdio: 'ignore' });
    child.unref();
    res.json({ success: true, executablePath: exe });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// 8. Optional Free Local Ollama Auto-Detection (0 TL, 100% Local!)
app.get('/api/ai/ollama-status', async (_req, res) => {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const resp = await fetch('http://127.0.0.1:11434/api/tags', { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return res.json({ available: false, models: [] });
    const data = await resp.json();
    const models = Array.isArray(data.models) ? data.models.map((m) => m.name) : [];
    res.json({ available: models.length > 0, models });
  } catch {
    res.json({ available: false, models: [] });
  }
});

app.post('/api/ai/ollama-chat', async (req, res) => {
  try {
    const { prompt, system, model } = req.body;
    const tagsResp = await fetch('http://127.0.0.1:11434/api/tags');
    if (!tagsResp.ok) return res.status(503).json({ error: 'Ollama yanıt vermiyor.' });
    const tags = await tagsResp.json();
    const chosenModel = model || tags?.models?.[0]?.name;
    if (!chosenModel) return res.status(404).json({ error: 'Ollama modeli bulunamadı.' });

    const genResp = await fetch('http://127.0.0.1:11434/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: chosenModel,
        system,
        prompt,
        stream: false,
      }),
    });
    const out = await genResp.json();
    res.json({ reply: out.response, model: chosenModel });
  } catch (err) {
    res.status(503).json({ error: String(err) });
  }
});

app.listen(PORT, () => {
  console.log(`[OrcaFlow Bridge] http://localhost:${PORT} üzerinde çalışıyor`);
  console.log(`[OrcaFlow Bridge] OrcaSlicer profil yolu: ${getOrcaProcessDir()}`);
});
