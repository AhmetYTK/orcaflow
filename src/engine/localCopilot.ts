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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 26000);
    try {
      const systemContext = buildSystemPrompt(ctx);
      const resp = await fetch('/api/ai/ollama-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: question, system: systemContext }),
        signal: controller.signal,
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.reply) {
          return { text: data.reply, engineTag: `Yerel Ollama (${data.model})` };
        }
      }
    } catch {
      // Fall through silently to instant offline engine
    } finally {
      clearTimeout(timer);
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

function foldTurkishAscii(str: string): string {
  return str
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');
}

function generateOfflineExpertAnswer(rawQuestion: string, ctx: CopilotContext): string {
  const q = rawQuestion.toLocaleLowerCase('tr-TR');
  const qAscii = foldTurkishAscii(rawQuestion);
  const hasAny = (terms: string[]) => terms.some((t) => q.includes(t) || qAscii.includes(t));

  const { printer, filament, analysis, advisor, calibration } = ctx;
  const slicerName = SLICERS[ctx.slicerTarget].label;
  const slow = advisor?.presets[0];
  const med = advisor?.presets[1];
  const fast = advisor?.presets[2];

  // 1. How local AI engine works (checked BEFORE ringing so "analiz" never triggers "iz"!)
  if (hasAny(['analiz', 'nasil calis', 'nasıl çalış', 'api', 'offline', 'cevrimdisi', 'sinir agi', 'yerel ai'])) {
    return `**Arakesit Studios OrcaFlow** modeli tamamen bilgisayarınızda 4 katmanda analiz eder:\n\n1. **3D Geometri Motoru:** \`.3MF\`, \`.STL\` ve \`.OBJ\` dosyasındaki tüm üçgenleri tarayarak 45°/55° sarkmaları, köprüleri ve ağırlık merkezi stabilitesini ölçer.\n2. **Yerel Sinir Ağı (MLP):** 12 geometri ve yazıcı parametresini <1 ms içinde işleyerek yüzey hassasiyeti, hız payı, destek güveni ve yapışma riski üretir.\n3. **Kendi Kendine Öğrenen Kalibrasyon:** Baskı sonrası verdiğiniz geri bildirimlerle ${printer.model} için ağırlıkları sürekli optimize eder.\n4. **Aç-Kapa Gerektirmeyen .3MF ve Çift Dilimleyici Köprüsü:** ${slicerName} için ayarlı \`.3MF\` paketler veya profilleri doğrudan kullanıcı klasörüne yazar.`;
  }

  // 2. Bambu Studio vs OrcaSlicer questions
  if (hasAny(['bambu studio', 'orca', 'fark', 'dilimleyici', 'ac kapa', 'yeniden baslat'])) {
    return `Şu an **${slicerName}** modundasınız:\n\n• **Bambu Studio Modu:** Profilleri Bambu Studio şemasına (uyumlu \`@BBL\` mirasları, \`adaptivecubic\` hızlı dolgu, \`compatible_printers\` alanları) göre üretir ve Bambu Cloud kullanıcı klasörünü (\`%APPDATA%\\BambuStudio\\user\\<ID>\\process\`) otomatik bulur.\n• **OrcaSlicer Modu:** 69 yazıcının tamamını yerel olarak destekler, \`crosshatch\` dolgu ve gelişmiş ekstrüder anahtarlarını kullanır.\n• **Aç-Kapa Olmadan Kullanım:** Her profildeki **Ayarlı Aç (.3mf)** veya **.3MF İndir** butonu tüm hız, sıcaklık ve destek ayarlarını doğrudan projenin içine gömer; açık dilimleyicinize sürükleyip anında dilimleyebilirsiniz.`;
  }

  // 3. Overhang / Support / Bridge questions
  if (hasAny(['destek', 'support', 'sarkma', 'overhang', 'kopru', 'bridge'])) {
    if (!analysis || !med) {
      return `Bir 3D model yüklediğinizde tüm üçgen yüzeylerin normal açılarını (45° ve 55°+) ve köprü alanlarını hesaplıyorum. ${printer.model} için kritik sarkma %2.2'yi geçerse Organik Ağaç Destek (Tree Auto) otomatik açılır.`;
    }
    return med.keyMetrics.supportEnabled
      ? `**${analysis.fileName}** modelinde **%${analysis.overhangPercent45}** oranında 45°+ ve **%${analysis.overhangPercent55}** oranında 55°+ sarkma${analysis.hasBridges ? ` (+ ${analysis.bridgeAreaMm2} mm² köprü)` : ''} tespit ettim. Sinir ağı destek güveni **%${Math.round(advisor!.neural.supportConfidence * 100)}** olduğu için ${slicerName} profilinde **Ağaç Destek (tree auto)** açtım. Standart desteğe göre hem daha az filament harcar hem de yüzeyden iz bırakmadan ayrılır.`
      : `**${analysis.fileName}** modelinde kritik 55°+ sarkma sadece **%${analysis.overhangPercent55}**. ${printer.model} fan soğutması (%${filament.fanSpeedPercent}) bu açıyı desteksiz kurtarabileceği için desteği kapalı bıraktım; böylece yüzey daha temiz kalır.`;
  }

  // 4. Speed / Fast mode / Volumetric flow / Time questions
  if (hasAny(['hiz', 'akis', 'sure', 'mvs', 'dakika', 'saat', 'gram'])) {
    if (!fast || !med || !slow) {
      return `${printer.model} mekanik olarak **${printer.maxSpeedMmS} mm/s** hız ve **${printer.maxAccelMmS2} mm/s²** ivmeye çıkabilir; ancak gerçek hızı belirleyen sınır **Hacimsel Akış (MVS)** değeridir. ${filament.name} ile güvenli tavan **${filament.type === 'Hyper PLA' ? printer.maxVolumetricFlowHyperPla : printer.maxVolumetricFlowStdPla} mm³/s** seviyesindedir.`;
    }
    const speedTip =
      filament.type === 'Hyper PLA'
        ? 'Şu an zaten Hyper PLA aktif; daha da hızlanmak isterseniz üstten **0.6 mm nozul** seçeneğini deneyebilirsiniz.'
        : 'Daha hızlı basmak için üstten **Hyper PLA** veya **0.6 mm nozul** seçebilirsiniz.';
    return `**${printer.model} + ${filament.name}** için hesaplanan güvenli hacimsel akış tavanı **${advisor!.effectiveMvs} mm³/s**:\n\n• **Yavaş (${slow.estimatedMinutes} dk · ${slow.estimatedWeightGrams} g):** Dış duvar ${slow.keyMetrics.outerWallSpeed} mm/s — yüzey kalitesi öncelikli.\n• **Orta (${med.estimatedMinutes} dk · %${med.timeSavedPercent} daha hızlı):** Dış duvarı ${med.keyMetrics.outerWallSpeed} mm/s tutup iç duvarı ${med.keyMetrics.innerWallSpeed} mm/s'ye çıkardım; kalite düşmeden ciddi zaman kazandırır.\n• **Hızlı (${fast.estimatedMinutes} dk · %${fast.timeSavedPercent} daha hızlı):** Akışın %${fast.keyMetrics.flowUtilizationPercent}'ini (${fast.keyMetrics.maxVolumetricFlowUsed} mm³/s) kullanarak yazıcının tam potansiyeline çıkar. ${speedTip}`;
  }

  // 5. Ringing / Ghosting / Vibration / VFA (strict boundary check so "analiz" never collides!)
  if (
    hasAny(['dalga', 'titresim', 'ghost', 'ringing', 'vfa', 'kose iz', 'yuzey iz', 'katman iz', 'kose']) ||
    /(^|[\s,;.!?])iz(i|ler|leri)?([\s,;.!?]|$)/.test(qAscii)
  ) {
    const isMarlin = printer.kinematics.includes('Marlin');
    const isBedslinger = printer.kinematics.startsWith('Bedslinger');
    const mechTip = isMarlin
      ? 'Y-ekseni kayış gerginliğini ve tekerlek/ray boşluklarını kontrol edin; Marlin firmware’de ivme ve jerk değerlerini düşük tutmak titreşimi azaltır.'
      : isBedslinger
      ? 'Y-ekseni kayış gerginliğini kontrol edin ve Klipper Input Shaper kalibrasyonunu tazeleyin.'
      : 'CoreXY/Delta kayış eşitliğini kontrol edip Input Shaper rezonans testini yenileyin.';
    return `${printer.model} (${printer.kinematics}) üzerinde köşe izi/dalgalanma görüyorsanız:\n\n1. **Yavaş** veya **Orta** profili seçin (dış duvar ivmesi **${med ? med.keyMetrics.outerWallAccel : 2500} mm/s²** olarak sınırlandı).\n2. Aşağıdaki **Kendi Kendine Öğrenen Kalibrasyon** çubuğundan **"Köşe İzi / Titreşim"** butonuna tıklayın — yerel AI yazıcınız için ivme katsayısını otomatik %12 yumuşatsın (şu anki ivme katsayısı: **%${Math.round(calibration.accelScale * 100)}**).\n3. ${mechTip}`;
  }

  // 6. Adhesion / Warping / Brim
  if (hasAny(['kalk', 'yapis', 'warp', 'brim', 'tabla'])) {
    const contactInfo = analysis
      ? `Yüklü modelin tabla temas oranı **%${Math.round(analysis.bedContactRatio * 100)}** (${analysis.bedContactAreaMm2} mm²) ve stabilite skoru **${analysis.stabilityScore}/100**.`
      : '';
    return `${contactInfo} ${filament.name} için önerilen tabla sıcaklığı **${filament.bedTempC}°C** ve ilk katman hızı **${med ? med.keyMetrics.initialLayerSpeed : 40} mm/s**.\n\nEğer köşelerden kalkma yaşıyorsanız:\n• PEI tablayı izopropil alkol veya ılık sabunlu suyla temizleyin.\n• Kalibrasyon çubuğundan **"Tabladan Kalktı"** geri bildirimini verin; yerel AI gelecek profillerde **5 mm Dış Brim** eşiğinin daha erken devreye girmesini öğrensin.`;
  }

  // 7. Stringing / Retraction
  if (hasAny(['iplik', 'string', 'sizma', 'retract', 'geri cek'])) {
    const isBowden = printer.extruder === 'Bowden Standard';
    const baseRetract = isBowden
      ? filament.type === 'TPU'
        ? 1.0
        : filament.retractionMm + 3.2
      : filament.retractionMm;
    const totalRetract = Math.max(0.2, baseRetract + calibration.retractionDeltaMm).toFixed(2);
    return `${printer.model} (${printer.extruder}) için ${filament.name} geri çekme mesafesi **${totalRetract} mm** olarak hesaplandı.\n\nİpliklenme için:\n1. Filamentin nemli olmamasına dikkat edin (özellikle PETG/TPU).\n2. Sıcaklığı 5°C düşürmeyi deneyin (${filament.nozzleTempC - 5}°C).\n3. Aşağıdan **"İpliklenme"** butonuna tıklarsanız AI bir sonraki ${slicerName} profilinde retraction değerini +0.15 mm otomatik artırır.`;
  }

  // 8. Underextrusion / Clog / Gaps
  if (hasAny(['eksik akis', 'underextrusion', 'bosluk', 'tikan', 'delik', 'zayif katman'])) {
    return `Katmanlarda boşluk veya eksik akış (underextrusion) görüyorsanız:\n\n1. **Kendi Kendine Öğrenen Kalibrasyon** bölümünden **"Eksik Akış / Boşluk"** butonuna tıklayın — yerel AI MVS akış tavanını %10 aşağı çekerek hotend’in rahat eritmesini sağlar.\n2. ${filament.name} için sıcaklığı +5°C artırıp (${filament.nozzleTempC + 5}°C) deneyebilirsiniz.\n3. Nozul kısmi tıkanıklığı veya ekstrüder dişli gerginliğini kontrol edin.`;
  }

  // 9. Temperature / Cooling / Fan
  if (hasAny(['sicaklik', 'derece', 'fan', 'sogutma', 'isi'])) {
    return `**${filament.name}** için aktif termal ayarlar:\n\n• **Nozul Sıcaklığı:** ${filament.nozzleTempC}°C (hızlı modda akışı rahatlatmak için +5°C çıkılabilir).\n• **Tabla Sıcaklığı:** ${filament.bedTempC}°C.\n• **Parça Soğutma Fanı:** %${filament.fanSpeedPercent}${filament.type === 'ABS' ? ' (ABS/ASA’da katman çatlamasını önlemek için fan düşük tutulur)' : ''}.\n\nBu değerler **Ayarlı .3MF** dışa aktarımında doğrudan \`project_settings.config\` içine otomatik yazılır.`;
  }

  // 10. Nozzle / Layer / Walls / Infill
  if (hasAny(['nozul', 'nozzle', 'katman', 'duvar', 'dolgu', 'infill'])) {
    return med
      ? `Aktif **Orta · Akıllı Denge** profili için yapısal özet:\n\n• **Katman Yüksekliği:** ${med.keyMetrics.layerHeight} mm (${med.keyMetrics.wallGenerator} duvar üreteci).\n• **Duvar & Dolgu:** ${med.keyMetrics.wallLoops} duvar, %${med.keyMetrics.infillDensity} \`${med.keyMetrics.infillPattern}\` dolgu.\n• **Nozul Seçimi:** Sağ panelden **0.2 mm** (ultra ince detay, düşük MVS), **0.4 mm** (standart) veya **0.6 mm** (yüksek hız ve dayanım) arasında geçiş yapabilirsiniz; ilk katman yüksekliği ve akış tavanı otomatik ölçeklenir.`
      : `Sağ panelden **0.2 mm**, **0.4 mm** veya **0.6 mm** nozul seçebilirsiniz. Yerel fizik motoru seçilen nozul çapına göre ilk katman yüksekliğini, duvar genişliğini ve hacimsel akış (MVS) tavanını otomatik ölçekler.`;
  }

  // 11. Material-specific guidance (PETG / ABS / TPU / CF)
  if (hasAny(['petg', 'abs', 'asa', 'tpu', 'esnek', 'karbon', 'cf'])) {
    return `**${filament.name}** (${printer.model}) için malzeme notları:\n\n• **PETG:** 240°C / 75°C, %50 fan; nem çekmeye duyarlıdır ve PLA’ya göre ~%22 daha düşük akış tavanı ister.\n• **ABS / ASA:** 255°C / 100°C, %25 fan; ${printer.enclosed ? 'kapalı kasanız avantaj sağlar' : 'açık kasada hava akımından koruyun'}, 5 mm Dış Brim otomatik açılır.\n• **TPU 95A:** 225°C / 50°C, maks 4.5 mm³/s akış ve ≤55 mm/s hızla güvenle sınırlandı${printer.extruder === 'Bowden Standard' ? ' (Bowden ekstrüderde düşük retraction uygulanır)' : ''}.\n• **PLA-CF / PETG-CF:** Aşındırıcı olduğu için sertleştirilmiş çelik nozul önerilir.`;
  }

  // 12. Default comprehensive summary for current model & printer
  if (analysis && med && slow && fast) {
    return `**${analysis.fileName}** için **${printer.brand} ${printer.model}** (${filament.name}) özetim:\n\n• **Geometri:** ${analysis.dimensions.x} × ${analysis.dimensions.y} × ${analysis.dimensions.z} mm · Detay ${analysis.detailScore}/100 · Stabilite ${analysis.stabilityScore}/100.\n• **Önerilen Mod:** **Orta · Akıllı Denge** (~${med.estimatedMinutes} dk, ~${med.estimatedWeightGrams} g). Yavaş moda göre **%${med.timeSavedPercent} daha hızlı** ama dış duvar kalitesini korur.\n• **Kritik Kararlar:** Destek **${med.keyMetrics.supportType}**, Tabla Yapışma **${med.keyMetrics.brimType}**, Akış kullanımı **%${med.keyMetrics.flowUtilizationPercent}**.\n\nBana *"neden destek açtın?"*, *"hızlı modda akış yeter mi?"*, *"köşelerde iz oluyor"*, *"sıcaklık/fan kaç olmalı?"* veya *"nasıl analiz ediyor?"* gibi sorular sorabilirsiniz.`;
  }

  return `Aktif yazıcınız **${printer.brand} ${printer.model}** (${filament.name}, hedef: **${slicerName}**). Bir `.concat(
    `\`.3MF\`, \`.STL\` veya \`.OBJ\` dosyası yükleyin (veya ${slicerName} Son Projeler listesinden tek tıkla seçin); modeli saniyeler içinde analiz edip Yavaş / Orta / Hızlı profillerinizi hazırlayayım.`
  );
}
