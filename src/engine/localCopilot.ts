import { FilamentSpec, PrinterSpec } from '../data/printers';
import { MeshAnalysis } from './meshAnalyzer';
import { AdvisorBundle } from './aiAdvisor';
import { PrinterCalibrationWeights } from './calibrationMemory';
import { SLICERS, SlicerTarget } from './slicerProfiles';

export interface CopilotMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  engineTag?: string;
  timestamp: number;
}

export interface CopilotContext {
  printer: PrinterSpec;
  filament: FilamentSpec;
  analysis: MeshAnalysis | null;
  advisor: AdvisorBundle | null;
  calibration: PrinterCalibrationWeights;
  slicerTarget: SlicerTarget;
}

/**
 * 100% Free, Zero-API Local Print Copilot.
 * First attempts local Ollama (if user has Ollama running on localhost:11434 via bridge);
 * otherwise responds instantly (<5ms) using our domain-grounded Turkish 3D printing expert engine!
 */
export async function askLocalCopilot(
  question: string,
  ctx: CopilotContext,
  preferOllama: boolean
): Promise<{ text: string; engineTag: string }> {
  // Optional Tier-2: Free Local Ollama on user's machine (zero cloud API!)
  if (preferOllama) {
    try {
      const systemContext = buildSystemPrompt(ctx);
      const resp = await fetch('/api/ai/ollama-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: question, system: systemContext }),
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.reply) {
          return { text: data.reply, engineTag: `Yerel Ollama (${data.model})` };
        }
      }
    } catch {
      // Fall through silently to instant offline engine
    }
  }

  // Tier-1: Instant Offline Contextual Expert Engine
  const text = generateOfflineExpertAnswer(question, ctx);
  return { text, engineTag: 'Arakesit AI Motoru' };
}

function buildSystemPrompt(ctx: CopilotContext): string {
  const m = ctx.analysis;
  const med = ctx.advisor?.presets[1];
  const slicerName = SLICERS[ctx.slicerTarget].label;
  return [
    `Sen OrcaFlow yerel 3D baskı uzmanısın. Türkçe, net ve teknik olarak doğru cevap ver.`,
    `Hedef Dilimleyici: ${slicerName}.`,
    `Aktif Yazıcı: ${ctx.printer.brand} ${ctx.printer.model} (${ctx.printer.kinematics}, maks ${ctx.printer.maxSpeedMmS} mm/s, ${ctx.printer.maxAccelMmS2} mm/s²).`,
    `Aktif Filament: ${ctx.filament.name} (Nozul ${ctx.filament.nozzleTempC}°C, Tabla ${ctx.filament.bedTempC}°C).`,
    m
      ? `Yüklü Model: ${m.fileName}, ${m.dimensions.x}x${m.dimensions.y}x${m.dimensions.z} mm, hacim ${m.volumeCm3} cm³, 45°+ sarkma %${m.overhangPercent45}, 55°+ sarkma %${m.overhangPercent55}, stabilite ${m.stabilityScore}/100, detay ${m.detailScore}/100.`
      : `Henüz model yüklenmedi.`,
    med
      ? `Orta (Dengeli) Öneri: ${med.keyMetrics.layerHeight} mm katman, dış duvar ${med.keyMetrics.outerWallSpeed} mm/s, ivme ${med.keyMetrics.defaultAccel}, destek: ${med.keyMetrics.supportType}, brim: ${med.keyMetrics.brimType}.`
      : '',
  ].join('\n');
}

function generateOfflineExpertAnswer(rawQuestion: string, ctx: CopilotContext): string {
  const q = rawQuestion.toLowerCase();
  const { printer, filament, analysis, advisor, calibration } = ctx;
  const slow = advisor?.presets[0];
  const med = advisor?.presets[1];
  const fast = advisor?.presets[2];

  // 1. Overhang / Support questions
  if (q.includes('destek') || q.includes('support') || q.includes('sarkma') || q.includes('overhang')) {
    if (!analysis || !med) {
      return `Bir 3D model yüklediğinizde tüm üçgen yüzeylerin normal açılarını (45° ve 55°+) hesaplıyorum. ${printer.model} için kritik sarkma %2.2'yi geçerse Organik Ağaç Destek (Tree Auto) otomatik açılır.`;
    }
    return med.keyMetrics.supportEnabled
      ? `**${analysis.fileName}** modelinde **%${analysis.overhangPercent45}** oranında 45°+ ve **%${analysis.overhangPercent55}** oranında 55°+ sarkma${analysis.hasBridges ? ` (+ ${analysis.bridgeAreaMm2} mm² köprü)` : ''} tespit ettim. Sinir ağı destek güveni **%${Math.round(advisor!.neural.supportConfidence * 100)}** olduğu için OrcaSlicer'da **Ağaç Destek (tree auto)** açtım. Bu destek tipi standart desteğe göre hem %30 daha az filament harcar hem de yüzeyden iz bırakmadan ayrılır.`
      : `**${analysis.fileName}** modelinde kritik 55°+ sarkma sadece **%${analysis.overhangPercent55}**. ${printer.model} fan soğutması (%${filament.fanSpeedPercent}) bu açıyı desteksiz kurtarabileceği için desteği kapalı bıraktım; böylece yüzey daha temiz kalır.`;
  }

  // 2. Speed / Fast mode / Volumetric flow questions
  if (q.includes('hız') || q.includes('hiz') || q.includes('akış') || q.includes('akis') || q.includes('süre') || q.includes('sure') || q.includes('mvs')) {
    if (!fast || !med || !slow) {
      return `${printer.model} mekanik olarak **${printer.maxSpeedMmS} mm/s** hız ve **${printer.maxAccelMmS2} mm/s²** ivmeye çıkabilir; ancak gerçek hızı belirleyen sınır **Hacimsel Akış (MVS)** değeridir. ${filament.name} ile güvenli tavan **${filament.type === 'Hyper PLA' ? printer.maxVolumetricFlowHyperPla : printer.maxVolumetricFlowStdPla} mm³/s** seviyesindedir.`;
    }
    const speedTip =
      filament.type === 'Hyper PLA'
        ? 'Şu an zaten Hyper PLA aktif; daha da hızlanmak isterseniz üstten **0.6 mm nozul** seçeneğini deneyebilirsiniz.'
        : 'Daha hızlı basmak için üstten **Hyper PLA** veya **0.6 mm nozul** seçebilirsiniz.';
    return `**${printer.model} + ${filament.name}** için hesaplanan güvenli hacimsel akış tavanı **${advisor!.effectiveMvs} mm³/s**:\n\n• **Yavaş (${slow.estimatedMinutes} dk):** Dış duvar ${slow.keyMetrics.outerWallSpeed} mm/s — yüzey kalitesi öncelikli.\n• **Orta (${med.estimatedMinutes} dk · %${med.timeSavedPercent} daha hızlı):** Dış duvarı ${med.keyMetrics.outerWallSpeed} mm/s tutup iç duvarı ${med.keyMetrics.innerWallSpeed} mm/s'ye çıkardım; kalite düşmeden ciddi zaman kazandırır.\n• **Hızlı (${fast.estimatedMinutes} dk · %${fast.timeSavedPercent} daha hızlı):** Akışın %${fast.keyMetrics.flowUtilizationPercent}'ini (${fast.keyMetrics.maxVolumetricFlowUsed} mm³/s) kullanarak yazıcının tam potansiyeline çıkar. ${speedTip}`;
  }

  // 3. Ringing / Ghosting / Vibration / VFA
  if (q.includes('iz') || q.includes('dalga') || q.includes('titreşim') || q.includes('ghost') || q.includes('vfa') || q.includes('köşe')) {
    return `${printer.model} (${printer.kinematics}) üzerinde köşe izi/dalgalanma görüyorsanız:\n\n1. **Yavaş** veya **Orta** profili seçin (dış duvar ivmesi **${med ? med.keyMetrics.outerWallAccel : 2500} mm/s²** olarak sınırlandı).\n2. Aşağıdaki **Kendi Kendine Öğrenen Kalibrasyon** çubuğundan **"Köşe İzi / Titreşim"** butonuna tıklayın — yerel AI yazıcınız için ivme katsayısını otomatik %12 yumuşatsın (şu anki ivme katsayısı: **${Math.round(calibration.accelScale * 100)}%**).\n3. ${printer.kinematics.startsWith('Bedslinger') ? 'Y-ekseni kayış gerginliğini kontrol edin ve Klipper Input Shaper kalibrasyonunu tazeleyin.' : 'CoreXY kayış eşitliğini kontrol edin.'}`;
  }

  // 4. Adhesion / Warping / Brim
  if (q.includes('kalk') || q.includes('yapış') || q.includes('yapis') || q.includes('warp') || q.includes('brim') || q.includes('tabla')) {
    const contactInfo = analysis
      ? `Yüklü modelin tabla temas oranı **%${Math.round(analysis.bedContactRatio * 100)}** (${analysis.bedContactAreaMm2} mm²) ve stabilite skoru **${analysis.stabilityScore}/100**.`
      : '';
    return `${contactInfo} ${filament.name} için önerilen tabla sıcaklığı **${filament.bedTempC}°C** ve ilk katman hızı **${med ? med.keyMetrics.initialLayerSpeed : 40} mm/s**.\n\nEğer köşelerden kalkma yaşıyorsanız:\n• PEI tablayı izopropil alkol veya ılık sabunlu suyla temizleyin.\n• Kalibrasyon çubuğundan **"Tabladan Kalktı"** geri bildirimini verin; yerel AI gelecek profillerde **5 mm Dış Brim** eşiğinin daha erken devreye girmesini öğrensin.`;
  }

  // 5. Stringing / Retraction
  if (q.includes('iplik') || q.includes('string') || q.includes('sızma') || q.includes('retract')) {
    return `${printer.model} (${printer.extruder}) için ${filament.name} geri çekme mesafesi **${(filament.retractionMm + calibration.retractionDeltaMm).toFixed(2)} mm** olarak hesaplandı.\n\nİpliklenme için:\n1. Filamentin nemli olmamasına dikkat edin (özellikle PETG/TPU).\n2. Sıcaklığı 5°C düşürmeyi deneyin (${filament.nozzleTempC - 5}°C).\n3. Aşağıdan **"İpliklenme"** butonuna tıklarsanız AI bir sonraki OrcaSlicer profilinde retraction değerini +0.15 mm otomatik artırır.`;
  }

  // 5.5 Bambu Studio vs OrcaSlicer questions
  if (q.includes('bambu studio') || q.includes('orca') || q.includes('fark') || q.includes('dilimleyici')) {
    const activeName = SLICERS[ctx.slicerTarget].label;
    return `Şu an **${activeName}** modundasınız:\n\n• **Bambu Studio Modu:** Profilleri Bambu Studio şemasına (uyumlu \`@BBL\` mirasları, \`adaptivecubic\` hızlı dolgu, \`compatible_printers\` alanları) göre üretir ve 10 haneli Bambu Cloud kullanıcı klasörünü (\`%APPDATA%\\BambuStudio\\user\\<ID>\\process\`) otomatik bulup yazar.\n• **OrcaSlicer Modu:** 69 yazıcının tamamını (Creality, Prusa, Elegoo, Voron, FLSUN dahil) yerel olarak destekler, \`crosshatch\` dolgu ve gelişmiş ekstrüder anahtarlarını kullanır.\n\nÜst çubuktan tek tıkla iki dilimleyici arasında geçiş yapabilirsiniz.`;
  }

  // 6. How local AI engine works
  if (
    q.includes('analiz') ||
    q.includes('nasıl çalış') ||
    q.includes('nasil calis') ||
    q.includes('api') ||
    q.includes('offline') ||
    q.includes('çevrimdışı')
  ) {
    return `**Arakesit Studios OrcaFlow** modeli tamamen bilgisayarınızda 4 katmanda analiz eder:\n\n1. **3D Geometri Motoru:** \`.3MF\`, \`.STL\` ve \`.OBJ\` dosyasındaki tüm üçgenleri tarayarak 45°/55° sarkmaları, köprüleri ve ağırlık merkezi stabilitesini ölçer.\n2. **Yerel Sinir Ağı (MLP):** 12 geometri ve yazıcı parametresini <1 ms içinde işleyerek yüzey hassasiyeti, hız payı, destek güveni ve yapışma riski üretir.\n3. **Kendi Kendine Öğrenen Kalibrasyon:** Baskı sonrası verdiğiniz geri bildirimlerle ${printer.model} için ağırlıkları sürekli optimize eder.\n4. **Çift Dilimleyici Köprüsü:** OrcaSlicer ve Bambu Studio için özel şemalı profilleri doğrudan bilgisayarınızdaki kullanıcı klasörüne yazar.`;
  }

  // 7. Default comprehensive summary for current model & printer
  if (analysis && med && slow && fast) {
    return `**${analysis.fileName}** için **${printer.brand} ${printer.model}** (${filament.name}) özetim:\n\n• **Geometri:** ${analysis.dimensions.x} × ${analysis.dimensions.y} × ${analysis.dimensions.z} mm · Detay ${analysis.detailScore}/100 · Stabilite ${analysis.stabilityScore}/100.\n• **Önerilen Mod:** **Orta · Akıllı Denge** (~${med.estimatedMinutes} dk, ~${med.estimatedWeightGrams} g). Yavaş moda göre **%${med.timeSavedPercent} daha hızlı** ama dış duvar kalitesini korur.\n• **Kritik Kararlar:** Destek **${med.keyMetrics.supportType}**, Tabla Yapışma **${med.keyMetrics.brimType}**, Akış kullanımı **%${med.keyMetrics.flowUtilizationPercent}**.\n\nBana *"neden destek açtın?"*, *"hızlı modda akış yeter mi?"*, *"köşelerde iz oluyor"* veya *"nasıl analiz ediyor?"* gibi sorular sorabilirsiniz.`;
  }

  return `Aktif yazıcınız **${printer.brand} ${printer.model}** (${filament.name}). Bir `.concat(
    '`.3MF`, `.STL` veya `.OBJ` dosyası yükleyin (veya OrcaSlicer Son Projeler listesinden tek tıkla seçin); modeli saniyeler içinde analiz edip Yavaş / Orta / Hızlı profillerinizi hazırlayayım.'
  );
}
