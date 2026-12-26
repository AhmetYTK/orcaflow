import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

function assert(cond, msg) {
  if (!cond) throw new Error(`BRIDGE TEST FAILED: ${msg}`);
}

async function waitForServer(url, retries = 25) {
  for (let i = 0; i < retries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // wait
    }
    await new Promise((res) => setTimeout(res, 150));
  }
  throw new Error(`Test bridge server failed to start at ${url}`);
}

async function runBambuBridgeTest() {
  console.log('=== İzole Bambu Studio + OrcaSlicer Köprü Dosya Sistemi Testi ===');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orcaflow-bambu-test-'));
  const fakeBambuDir = path.join(tmpRoot, 'BambuStudio');
  const fakeOrcaDir = path.join(tmpRoot, 'OrcaSlicer');
  const cloudUserId = '1984726105'; // Realistic 10-digit Bambu Cloud numeric user ID
  const bambuProcessDir = path.join(fakeBambuDir, 'user', cloudUserId, 'process');
  const orcaProcessDir = path.join(fakeOrcaDir, 'user', 'default', 'process');
  const sample3mfPath = path.join(tmpRoot, 'A2L_Kask_Projesi.3mf');

  fs.mkdirSync(bambuProcessDir, { recursive: true });
  fs.mkdirSync(orcaProcessDir, { recursive: true });
  fs.writeFileSync(sample3mfPath, Buffer.from('PK\x03\x04FAKE_3MF_PAYLOAD_FOR_STREAM_TEST_' + '0'.repeat(1200)));

  // Authentic BambuStudio.conf with trailing MD5 checksum line
  const bambuConf =
    JSON.stringify(
      {
        header: 'BambuStudio 02.00.02.57',
        presets: { machine: 'Bambu Lab A2L 0.4 nozzle' },
        recent_projects: { '001': sample3mfPath },
      },
      null,
      '\t'
    ) + '\n# MD5 checksum A1B2C3D4E5F600112233445566778899\n';
  fs.writeFileSync(path.join(fakeBambuDir, 'BambuStudio.conf'), bambuConf, 'utf8');

  const orcaConf =
    JSON.stringify(
      {
        header: 'OrcaSlicer 2.5.3',
        presets: { machine: 'Creality Ender-3 V3 KE 0.4 nozzle' },
        recent_projects: { '001': sample3mfPath },
      },
      null,
      '\t'
    ) + '\n# MD5 checksum 58E718A38185211FF38DB10502FA1EB0\n';
  fs.writeFileSync(path.join(fakeOrcaDir, 'OrcaSlicer.conf'), orcaConf, 'utf8');

  const TEST_PORT = 3459;
  const serverProc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ORCAFLOW_PORT: String(TEST_PORT),
      ORCAFLOW_BAMBU_DIR: fakeBambuDir,
      ORCAFLOW_ORCA_DIR: fakeOrcaDir,
    },
    stdio: 'pipe',
  });

  try {
    await waitForServer(`http://127.0.0.1:${TEST_PORT}/api/slicers/status`);

    // 1. Verify Dual-Slicer Detection + 10-digit Bambu Cloud User ID
    const statusResp = await fetch(`http://127.0.0.1:${TEST_PORT}/api/slicers/status`);
    assert(statusResp.ok, 'GET /api/slicers/status failed');
    const status = await statusResp.json();

    assert(status.connected === true, 'Bridge not connected');
    assert(status.slicers.bambu.dirDetected === true, 'Bambu Studio dir not detected');
    assert(status.slicers.bambu.cloudUserId === cloudUserId, `Expected cloudUserId ${cloudUserId}, got ${status.slicers.bambu.cloudUserId}`);
    assert(status.slicers.bambu.activeAccountFolder === cloudUserId, 'Wrong Bambu activeAccountFolder');
    assert(status.slicers.bambu.detectedMachine === 'Bambu Lab A2L 0.4 nozzle', 'Wrong Bambu detectedMachine');
    assert(status.slicers.bambu.recentProjects.length === 1, 'Expected 1 Bambu recent project');
    assert(status.slicers.orca.detectedMachine === 'Creality Ender-3 V3 KE 0.4 nozzle', 'Wrong Orca detectedMachine');
    console.log(`✓ [Bridge 1/5] Bambu Studio (${cloudUserId} Cloud ID + A2L) ve OrcaSlicer eşzamanlı algılandı.`);

    // 2. Verify Recent .3MF Streaming + Security 404 Guard
    const fileResp = await fetch(`http://127.0.0.1:${TEST_PORT}/api/slicer/bambu/recent-file/001`);
    assert(fileResp.ok, 'Bambu recent-file streaming failed');
    const buf = await fileResp.arrayBuffer();
    assert(buf.byteLength > 1000, 'Streamed 3mf payload too small');

    const badTargetResp = await fetch(`http://127.0.0.1:${TEST_PORT}/api/slicer/cura/recent-file/001`);
    assert(badTargetResp.status === 400, `Expected 400 for invalid slicer target, got ${badTargetResp.status}`);

    const traversalResp = await fetch(`http://127.0.0.1:${TEST_PORT}/api/slicer/bambu/recent-file/..%2Fsecret`);
    assert(traversalResp.status === 404, `Expected 404 for traversal id, got ${traversalResp.status}`);
    console.log('✓ [Bridge 2/5] Bambu .3mf dosya akışı + hedef doğrulama (400) + path traversal koruması (404) geçti.');

    // 3. Verify Single Profile Injection into 10-digit Bambu Cloud Folder with user_id in .info!
    const installResp = await fetch(`http://127.0.0.1:${TEST_PORT}/api/slicer/bambu/install-profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profileName: 'OrcaFlow Bambu Orta_Dengeli (A2L_Kask) @BBL A2L',
        profileJson: {
          type: 'process',
          inherits: '0.16mm Optimal @BBL A1',
          layer_height: '0.16',
          sparse_infill_pattern: 'gyroid',
          is_custom_defined: '0',
          compatible_printers: [],
        },
      }),
    });
    assert(installResp.ok, 'Bambu install-profile failed');
    const installData = await installResp.json();
    assert(installData.cloudUserId === cloudUserId, 'Install response missing cloudUserId');
    assert(fs.existsSync(installData.jsonPath), 'Written Bambu .json missing on disk');

    const writtenInfo = fs.readFileSync(installData.jsonPath.replace(/\.json$/, '.info'), 'utf8');
    assert(writtenInfo.includes(`user_id = ${cloudUserId}`), `.info sidecar missing Bambu Cloud user_id=${cloudUserId}`);
    console.log('✓ [Bridge 3/5] Bambu Studio profil yazımı (.json + 10 haneli user_id içeren .info) doğrulandı.');

    // 4. Verify 3-Profile Bundle Install into Bambu Studio & OrcaSlicer
    const bundleResp = await fetch(`http://127.0.0.1:${TEST_PORT}/api/slicer/bambu/install-bundle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profiles: [
          { profileName: 'Test_Slow', profileJson: { layer_height: '0.12' } },
          { profileName: 'Test_Med', profileJson: { layer_height: '0.16' } },
          { profileName: 'Test_Fast', profileJson: { layer_height: '0.24', sparse_infill_pattern: 'adaptivecubic' } },
        ],
      }),
    });
    assert(bundleResp.ok, 'Bambu install-bundle failed');
    const bundleData = await bundleResp.json();
    assert(bundleData.count === 3, 'Expected 3 installed profiles');
    for (const n of ['Test_Slow.json', 'Test_Med.json', 'Test_Fast.json']) {
      assert(fs.existsSync(path.join(bambuProcessDir, n)), `Missing bundled file ${n}`);
    }
    console.log('✓ [Bridge 4/5] 3’lü paket profil kurulumu (Yavaş + Orta + Hızlı) doğrulandı.');

    // 5. Verify Backwards-Compatible Legacy /api/orca/status Endpoint
    const legacyResp = await fetch(`http://127.0.0.1:${TEST_PORT}/api/orca/status`);
    assert(legacyResp.ok, 'Legacy /api/orca/status failed');
    const legacy = await legacyResp.json();
    assert(legacy.orcaDirDetected === true && legacy.orcaVersion === 'OrcaSlicer 2.5.3', 'Legacy response mismatch');
    console.log('✓ [Bridge 5/7] Geriye uyumlu /api/orca/status doğrulandı.');

    // 6. Security Red-Team Guards: External Origin CORS 403, ZIP Magic 400, Reserved Names, Non-Object Payload
    const evilCors = await fetch(`http://127.0.0.1:${TEST_PORT}/api/slicer/bambu/install-profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ profileName: 'hack', profileJson: {} }),
    });
    assert(evilCors.status === 403, `Expected 403 for cross-origin request, got ${evilCors.status}`);

    const badZip = await fetch(`http://127.0.0.1:${TEST_PORT}/api/slicer/bambu/open-3mf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'evil.3mf',
        base64Data: Buffer.from('NOT_A_ZIP_FILE_MALICIOUS_PAYLOAD_00000000').toString('base64'),
      }),
    });
    assert(badZip.status === 400, `Expected 400 for non-ZIP magic bytes, got ${badZip.status}`);

    const badObj = await fetch(`http://127.0.0.1:${TEST_PORT}/api/slicer/bambu/install-profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileName: 'arr_test', profileJson: ['not', 'object'] }),
    });
    assert(badObj.status === 400, `Expected 400 for array profileJson, got ${badObj.status}`);

    const reservedResp = await fetch(`http://127.0.0.1:${TEST_PORT}/api/slicer/bambu/install-profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileName: 'CON', profileJson: { layer_height: '0.2' } }),
    });
    assert(reservedResp.ok, 'Reserved Windows filename failed to sanitize safely');
    const reservedData = await reservedResp.json();
    assert(reservedData.profileName === '_CON', `Expected sanitized _CON, got ${reservedData.profileName}`);
    console.log('✓ [Bridge 6/7] Güvenlik kalkanı (CORS Origin 403, ZIP magic 400, CON/NUL sanitizasyon, şema 400) geçti.');

    // 7. Express Dotfile Ancestor Path Test (fixes send@1.2.1 404 under .gemini / dot-prefixed folders!)
    const { startBridgeServer } = await import('../server/index.mjs');
    const dotDist = path.join(tmpRoot, '.dot-ancestor', 'dist');
    fs.mkdirSync(dotDist, { recursive: true });
    fs.writeFileSync(path.join(dotDist, 'index.html'), '<!doctype html><title>OrcaFlow OK</title>', 'utf8');
    const dotSrv = await startBridgeServer({ host: '127.0.0.1', port: 0, staticDir: dotDist });
    try {
      const htmlResp = await fetch(`http://127.0.0.1:${dotSrv.port}/`);
      assert(htmlResp.status === 200, `Dot-ancestor static index.html returned ${htmlResp.status} instead of 200!`);
      const htmlText = await htmlResp.text();
      assert(htmlText.includes('OrcaFlow OK'), 'Static index.html content mismatch');
    } finally {
      dotSrv.stop();
    }
    console.log('✓ [Bridge 7/7] Express dotfile üst klasör (index.html 200 OK) + clean stop() doğrulandı.');
    console.log('=== TÜM BAMBU STUDIO + ORCASLICER KÖPRÜ TESTLERİ BAŞARILI! ===\n');
  } finally {
    serverProc.kill();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runBambuBridgeTest().catch((err) => {
  console.error('\n❌ BRIDGE TEST FAILED:', err);
  process.exit(1);
});
