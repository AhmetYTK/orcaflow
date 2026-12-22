import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Cpu, HardDrive, Layers, Sparkles, X } from 'lucide-react';
import { NeuralInferenceOutput } from '../engine/localNeuralEngine';
import { PrinterCalibrationWeights } from '../engine/calibrationMemory';

interface Props {
  open: boolean;
  onClose: () => void;
  neural: NeuralInferenceOutput | null;
  calibration: PrinterCalibrationWeights | null;
  ollamaAvailable: boolean;
  ollamaModels: string[];
  orcaDetected: boolean;
  bambuDetected: boolean;
  bambuCloudUserId?: string | null;
}

export const ZeroApiArchitectureModal: React.FC<Props> = ({
  open,
  onClose,
  neural,
  calibration,
  ollamaAvailable,
  ollamaModels,
  orcaDetected,
  bambuDetected,
  bambuCloudUserId,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [hasWebGpu, setHasWebGpu] = useState<boolean>(false);
  const cpuCores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;

  useEffect(() => {
    setHasWebGpu(typeof navigator !== 'undefined' && 'gpu' in navigator);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback for click-outside light dismiss where closedby="any" is unsupported
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="apple-dialog"
      aria-labelledby="zero-api-title"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div className="dialog-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div className="brand-icon" style={{ width: 32, height: 32 }}>
            <Cpu size={16} />
          </div>
          <div>
            <h1 id="zero-api-title" style={{ margin: 0, fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}>
              API Kullanmadan %100 Yerel Yapay Zeka Mimarisi
            </h1>
            <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
              0 ₺ Bulut Maliyeti · Sıfır API Anahtarı · Tamamen Bilgisayarınızda Çalışır
            </div>
          </div>
        </div>
        <button
          type="button"
          className="apple-btn apple-btn-ghost"
          onClick={onClose}
          aria-label="Pencereyi kapat"
          autoFocus
        >
          <X size={18} />
        </button>
      </div>

      <div className="dialog-body">
        {/* Live Hardware Status Strip */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <span className="apple-pill online">
            <CheckCircle2 size={13} /> Yerel Nöral Motor Aktif ({neural ? `${neural.inferenceMs} ms` : 'Hazır'})
          </span>
          <span className={`apple-pill ${hasWebGpu ? 'blue' : 'offline'}`}>
            <Sparkles size={13} /> WebGPU: {hasWebGpu ? 'Destekleniyor' : 'WASM Fallback'}
          </span>
          <span className="apple-pill">
            <HardDrive size={13} /> {cpuCores} Çekirdek CPU
          </span>
          <span className={`apple-pill ${ollamaAvailable ? 'online' : 'purple'}`}>
            <Layers size={13} /> Yerel Ollama: {ollamaAvailable ? `Bağlı (${ollamaModels[0]})` : 'Opsiyonel (Kurulu Değil)'}
          </span>
        </div>

        {/* 4 Architecture Layers */}
        <div className="arch-layer-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>1. Hesaplamalı 3D Geometri Motoru (STL / OBJ / 3MF)</strong>
            <span className="apple-pill online">Aktif · Tarayıcı İçi</span>
          </div>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)' }}>
            Bulut LLM’leri 3D dosyayı göremez ve sayıları tahmin eder. OrcaFlow ise <code>.3MF</code> (ZIP+XML),
            <code> .STL</code> ve <code>.OBJ</code> dosyasındaki her üçgen yüzeyin normal vektörünü, ağırlık merkezini,
            45°/55° sarkma oranını, köprü alanını ve ince duvar riskini milisaniyeler içinde doğrudan hesaplar.
          </p>
        </div>

        <div className="arch-layer-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>2. Yerel Sinir Ağı (MLP 12→8→4) + Hacimsel Akış Fiziği</strong>
            <span className="apple-pill online">Aktif · &lt;0.5 ms</span>
          </div>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)' }}>
            12 geometri ve yazıcı parametresi (detay, sarkma, stabilite, ince duvar, MVS, ivme, Bedslinger/CoreXY)
            gömülü sinir ağından geçerek <em>Yüzey Hassasiyeti</em>, <em>Hız Payı</em>, <em>Destek Güveni</em> ve
            <em> Yapışma Riski</em> üretir. Hızlar <code>v = MVS / (katman × hat)</code> fizik sınırına kilitlenir;
            böylece Hızlı modda bile eksik ekstrüzyon olmaz.
          </p>
        </div>

        <div className="arch-layer-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>3. Kendi Kendine Öğrenen Yazıcı Kalibrasyonu</strong>
            <span className="apple-pill blue">
              {calibration && calibration.feedbackCount > 0
                ? `${calibration.feedbackCount} Baskı Öğrenildi`
                : 'Öğrenmeye Hazır'}
            </span>
          </div>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)' }}>
            Her baskıdan sonra tek tıkla verdiğiniz geri bildirim (ör. <em>Köşe İzi</em>, <em>Tabladan Kalktı</em>,
            <em> Kusursuz Çıktı</em>) bilgisayarınızda saklanır ve o yazıcının hız, ivme, akış ve Brim eşiklerini
            kalıcı olarak optimize eder.
          </p>
        </div>

        <div className="arch-layer-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong>4. Çift Dilimleyici Köprüsü (OrcaSlicer + Bambu Studio) & Yerel LLM</strong>
            <div style={{ display: 'flex', gap: 6 }}>
              <span className={`apple-pill ${orcaDetected ? 'online' : 'offline'}`}>
                OrcaSlicer: {orcaDetected ? 'Bağlı' : 'JSON Modu'}
              </span>
              <span className={`apple-pill ${bambuDetected ? 'online' : 'offline'}`}>
                Bambu Studio: {bambuDetected ? (bambuCloudUserId ? `Cloud #${bambuCloudUserId}` : 'Bağlı') : 'JSON Modu'}
              </span>
            </div>
          </div>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)' }}>
            Yerel köprü hem <code>OrcaSlicer.conf</code> hem de <code>BambuStudio.conf</code> (10 haneli Bambu Cloud
            hesap klasörü dahil) dosyalarını canlı izler; seçili dilimleyiciye özel şemayla (<code>crosshatch</code> vs{' '}
            <code>adaptivecubic</code>, temizlenmiş Bambu process anahtarları) doğrudan kullanıcı profillerinize yazar.
            Bilgisayarınıza ücretsiz <strong>Ollama</strong> kurarsanız yerel LLM sohbeti de otomatik devreye girer.
          </p>
        </div>
      </div>
    </dialog>
  );
};
