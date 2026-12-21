import React, { useMemo, useState } from 'react';
import { Check, Cpu, Lock, Plus, Printer, Search, Sparkles } from 'lucide-react';
import { PrinterSpec } from '../data/printers';

interface Props {
  printers: PrinterSpec[];
  initialPrinterId?: string;
  detectedMachineName?: string | null;
  onSelectPrinter: (printer: PrinterSpec) => void;
  onOpenCustomModal: () => void;
}

type KinematicsFilter = 'Tümü' | 'Popüler' | 'CoreXY' | 'Bedslinger' | 'CoreXZ' | 'Delta' | 'Kapalı';

function normalizeToken(str: string): string {
  return str.toLowerCase().replace(/[^a-z0-9çğıöşü]/g, '');
}

export const PrinterOnboarding: React.FC<Props> = ({
  printers,
  initialPrinterId,
  detectedMachineName,
  onSelectPrinter,
  onOpenCustomModal,
}) => {
  const brandCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of printers) {
      map.set(p.brand, (map.get(p.brand) || 0) + 1);
    }
    return Array.from(map.entries());
  }, [printers]);

  const detectedPrinter = useMemo(() => {
    if (!detectedMachineName) return null;
    const norm = normalizeToken(detectedMachineName);
    return (
      printers.find((p) => {
        const m = normalizeToken(p.model);
        const s = normalizeToken(p.shortName);
        return norm.includes(m) || norm.includes(s);
      }) || null
    );
  }, [detectedMachineName, printers]);

  const [selectedBrand, setSelectedBrand] = useState<string>('Tümü');
  const [kinFilter, setKinFilter] = useState<KinematicsFilter>('Tümü');
  const [query, setQuery] = useState('');
  const [pickedId, setPickedId] = useState<string>(
    initialPrinterId || detectedPrinter?.id || 'creality-ender3-v3-ke'
  );

  const filtered = useMemo(() => {
    const rawQ = query.trim().toLowerCase();
    const normQ = normalizeToken(rawQ);

    return printers.filter((p) => {
      if (selectedBrand !== 'Tümü' && p.brand !== selectedBrand) return false;

      if (kinFilter === 'Popüler' && !p.popular) return false;
      if (kinFilter === 'CoreXY' && !p.kinematics.startsWith('CoreXY')) return false;
      if (kinFilter === 'Bedslinger' && !p.kinematics.startsWith('Bedslinger')) return false;
      if (kinFilter === 'CoreXZ' && !p.kinematics.startsWith('CoreXZ')) return false;
      if (kinFilter === 'Delta' && !p.kinematics.startsWith('Delta')) return false;
      if (kinFilter === 'Kapalı' && !p.enclosed) return false;

      if (!rawQ) return true;

      const searchable = `${p.brand} ${p.model} ${p.shortName} ${p.kinematics} ${p.tagline} ${p.buildVolume.x}x${p.buildVolume.y}x${p.buildVolume.z}`;
      return (
        searchable.toLowerCase().includes(rawQ) ||
        normalizeToken(searchable).includes(normQ)
      );
    });
  }, [printers, selectedBrand, kinFilter, query]);

  const pickedPrinter = printers.find((p) => p.id === pickedId) || printers[0];

  return (
    <div className="onboarding-wrapper" style={{ paddingBottom: 132 }}>
      <div className="onboarding-hero">
        <div className="onboarding-eyebrow">
          <Sparkles size={14} aria-hidden="true" />
          <span>
            {printers.length} Piyasa Yazıcısı · {brandCounts.length} Marka · %100 Yerel Yapay Zeka
          </span>
        </div>
        <h1 className="onboarding-title">3D Yazıcınızı Seçin</h1>
        <p className="onboarding-subtitle">
          Creality, Bambu Lab, Prusa, Elegoo, Anycubic, QIDI, Voron, FLSUN ve daha fazlası.
          Her modelin gerçek akış ve ivme sınırına göre <strong>Yavaş, Orta ve Hızlı</strong> OrcaSlicer profilleri hazır.
        </p>

        {detectedPrinter && (
          <div style={{ marginTop: 16 }}>
            <span className="apple-pill online" style={{ fontSize: 13, padding: '6px 14px' }}>
              <span className="pulse-dot" aria-hidden="true" />
              <span>
                OrcaSlicer kurulumunuzda{' '}
                <strong>
                  {detectedPrinter.brand} {detectedPrinter.model}
                </strong>{' '}
                otomatik algılandı
              </span>
            </span>
          </div>
        )}
      </div>

      {/* Search + Kinematics Bar */}
      <div className="filter-bar" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flex: '1 1 320px', flexWrap: 'wrap' }}>
          <div className="apple-search" style={{ flex: '1 1 260px', maxWidth: 380 }}>
            <Search size={15} className="apple-search-icon" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Yazıcı ara (ör. v3ke, x1c, core one, 420, delta)..."
              aria-label="Yazıcı modeli ara"
            />
          </div>

          <div className="segmented-control" style={{ width: 'auto', display: 'flex', flexWrap: 'wrap' }}>
            {(['Tümü', 'Popüler', 'CoreXY', 'Bedslinger', 'CoreXZ', 'Delta', 'Kapalı'] as KinematicsFilter[]).map(
              (kf) => (
                <button
                  key={kf}
                  type="button"
                  className={`segmented-btn ${kinFilter === kf ? 'active' : ''}`}
                  onClick={() => setKinFilter(kf)}
                >
                  {kf}
                </button>
              )
            )}
          </div>
        </div>

        <button type="button" className="apple-btn apple-btn-secondary" onClick={onOpenCustomModal}>
          <Plus size={15} aria-hidden="true" />
          <span>Özel Yazıcı Ekle</span>
        </button>
      </div>

      {/* Brand Pills with Live Counts */}
      <div className="brand-pills" role="tablist" aria-label="Yazıcı markaları" style={{ marginBottom: 18 }}>
        <button
          type="button"
          role="tab"
          aria-selected={selectedBrand === 'Tümü'}
          className={`brand-pill ${selectedBrand === 'Tümü' ? 'active' : ''}`}
          onClick={() => setSelectedBrand('Tümü')}
        >
          Tümü ({printers.length})
        </button>
        {brandCounts.map(([brand, count]) => (
          <button
            key={brand}
            type="button"
            role="tab"
            aria-selected={selectedBrand === brand}
            className={`brand-pill ${selectedBrand === brand ? 'active' : ''}`}
            onClick={() => setSelectedBrand(brand)}
          >
            {brand} ({count})
          </button>
        ))}
      </div>

      {/* Results Count */}
      <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)', marginBottom: 12 }}>
        {filtered.length} yazıcı gösteriliyor
        {selectedBrand !== 'Tümü' ? ` · ${selectedBrand}` : ''}
        {kinFilter !== 'Tümü' ? ` · ${kinFilter}` : ''}
      </div>

      {/* Printer Cards Grid */}
      {filtered.length === 0 ? (
        <div
          className="apple-card"
          style={{ padding: 36, textAlign: 'center', marginBottom: 24, color: 'var(--text-secondary)' }}
        >
          <p style={{ margin: '0 0 14px', fontSize: 15 }}>
            Aradığınız kriterde yazıcı bulunamadı. Kendi yazıcınızı saniyeler içinde ekleyebilirsiniz!
          </p>
          <button type="button" className="apple-btn apple-btn-primary" onClick={onOpenCustomModal}>
            <Plus size={15} /> Özel Yazıcı Oluştur
          </button>
        </div>
      ) : (
        <div className="printer-grid">
          {filtered.map((printer) => {
            const isSelected = printer.id === pickedId;
            const isDetected = detectedPrinter?.id === printer.id;
            return (
              <button
                key={printer.id}
                type="button"
                className={`printer-card ${isSelected ? 'selected' : ''}`}
                onClick={() => setPickedId(printer.id)}
                onDoubleClick={() => onSelectPrinter(printer)}
                aria-pressed={isSelected}
              >
                <div className="printer-card-top">
                  <span className="printer-brand">{printer.brand}</span>
                  <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                    {printer.enclosed && (
                      <span
                        title="Kapalı Kabin (ABS/ASA uyumlu)"
                        style={{ color: 'var(--text-tertiary)', display: 'inline-flex' }}
                      >
                        <Lock size={12} aria-hidden="true" />
                      </span>
                    )}
                    {isSelected ? (
                      <span className="printer-badge">
                        <Check size={12} style={{ verticalAlign: '-2px', marginRight: 3 }} />
                        Seçili
                      </span>
                    ) : isDetected ? (
                      <span className="printer-badge detected">OrcaSlicer’da Kurulu</span>
                    ) : printer.popular ? (
                      <span className="printer-badge">Popüler</span>
                    ) : null}
                  </div>
                </div>
                <div className="printer-name">{printer.model}</div>
                <div className="printer-specs">{printer.tagline}</div>
                <div className="printer-volume">
                  {printer.buildVolume.x}×{printer.buildVolume.y}×{printer.buildVolume.z} mm ·{' '}
                  {printer.maxVolumetricFlowStdPla}–{printer.maxVolumetricFlowHyperPla} mm³/s
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Floating Frosted Apple Bottom Selection Dock */}
      <div className="onboarding-dock">
        <div className="onboarding-dock-inner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div className="brand-icon" style={{ width: 42, height: 42 }}>
              <Printer size={19} />
            </div>
            <div>
              <div style={{ fontWeight: 650, fontSize: 16 }}>
                {pickedPrinter.brand} {pickedPrinter.model}
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                {pickedPrinter.kinematics} · {pickedPrinter.buildVolume.x}×{pickedPrinter.buildVolume.y}×
                {pickedPrinter.buildVolume.z} mm · Maks. {pickedPrinter.maxSpeedMmS} mm/s · Akış{' '}
                {pickedPrinter.maxVolumetricFlowStdPla}–{pickedPrinter.maxVolumetricFlowHyperPla} mm³/s
              </div>
            </div>
          </div>

          <button
            type="button"
            className="apple-btn apple-btn-primary"
            style={{ padding: '12px 26px', fontSize: 14.5 }}
            onClick={() => onSelectPrinter(pickedPrinter)}
          >
            <Cpu size={16} aria-hidden="true" />
            <span>Bu Yazıcı ile Başla</span>
          </button>
        </div>
      </div>
    </div>
  );
};
