import React, { useEffect, useRef, useState } from 'react';
import { Plus, Printer, X } from 'lucide-react';
import { PrinterSpec } from '../data/printers';

interface Props {
  open: boolean;
  onClose: () => void;
  onAddPrinter: (printer: PrinterSpec) => void;
}

export const CustomPrinterModal: React.FC<Props> = ({ open, onClose, onAddPrinter }) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [brand, setBrand] = useState('Creality');
  const [model, setModel] = useState('');
  const [kinematics, setKinematics] = useState<PrinterSpec['kinematics']>('Bedslinger (Klipper)');
  const [volX, setVolX] = useState(220);
  const [volY, setVolY] = useState(220);
  const [volZ, setVolZ] = useState(250);
  const [maxSpeed, setMaxSpeed] = useState(500);
  const [maxAccel, setMaxAccel] = useState(8000);
  const [mvsPla, setMvsPla] = useState(16);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!brand.trim() || !model.trim()) return;
    const cleanShort = `${brand.trim()} ${model.trim()}`.replace(/\s+/g, '');
    const custom: PrinterSpec = {
      id: `custom-${Date.now()}`,
      brand: brand.trim(),
      model: model.trim(),
      shortName: cleanShort,
      kinematics,
      extruder: maxSpeed >= 500 ? 'Direct Drive High-Flow' : 'Direct Drive Standard',
      buildVolume: { x: volX, y: volY, z: volZ },
      maxSpeedMmS: maxSpeed,
      maxAccelMmS2: maxAccel,
      maxVolumetricFlowStdPla: mvsPla,
      maxVolumetricFlowHyperPla: Math.round(mvsPla * 1.5),
      nozzleDefault: 0.4,
      orcaInherits: {
        slow: `0.12mm Fine @${brand.trim()}`,
        medium: `0.16mm Optimal @${brand.trim()}`,
        fast: `0.24mm Draft @${brand.trim()}`,
      },
      tagline: `Özel Yazıcı • ${maxSpeed} mm/s • ${maxAccel} mm/s² İvme`,
    };
    onAddPrinter(custom);
    setModel('');
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="apple-dialog"
      style={{ width: 'min(540px, calc(100vw - 32px))' }}
      aria-labelledby="custom-printer-title"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div className="dialog-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div className="brand-icon" style={{ width: 32, height: 32 }}>
            <Printer size={16} />
          </div>
          <h1 id="custom-printer-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
            Özel 3D Yazıcı Ekle
          </h1>
        </div>
        <button type="button" className="apple-btn apple-btn-ghost" onClick={onClose} aria-label="Kapat">
          <X size={18} />
        </button>
      </div>

      <form className="dialog-body" onSubmit={handleSubmit}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <label>
            <div className="section-label">Marka</div>
            <input
              className="apple-input"
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
              placeholder="Ör. Creality, Voron, Qidi"
              required
              autoFocus
            />
          </label>
          <label>
            <div className="section-label">Model</div>
            <input
              className="apple-input"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="Ör. Ender-3 V3 Plus"
              required
            />
          </label>
        </div>

        <label>
          <div className="section-label">Kinematik Yapı</div>
          <select
            className="apple-input"
            value={kinematics}
            onChange={(e) => setKinematics(e.target.value as PrinterSpec['kinematics'])}
          >
            <option value="Bedslinger (Klipper)">Bedslinger (Klipper)</option>
            <option value="Bedslinger (Marlin)">Bedslinger (Marlin)</option>
            <option value="CoreXY (Klipper)">CoreXY (Klipper)</option>
            <option value="CoreXY (High-Speed)">CoreXY (Yüksek Hız)</option>
            <option value="CoreXZ (Klipper)">CoreXZ (Klipper)</option>
            <option value="Delta (Klipper)">Delta (Klipper)</option>
            <option value="IDEX (High-Speed)">IDEX (Çift Ekstrüder)</option>
          </select>
        </label>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
          <label>
            <div className="section-label">X (mm)</div>
            <input className="apple-input" type="number" min={100} max={600} value={volX} onChange={(e) => setVolX(Number(e.target.value))} />
          </label>
          <label>
            <div className="section-label">Y (mm)</div>
            <input className="apple-input" type="number" min={100} max={600} value={volY} onChange={(e) => setVolY(Number(e.target.value))} />
          </label>
          <label>
            <div className="section-label">Z (mm)</div>
            <input className="apple-input" type="number" min={100} max={600} value={volZ} onChange={(e) => setVolZ(Number(e.target.value))} />
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
          <label>
            <div className="section-label">Maks. Hız (mm/s)</div>
            <input className="apple-input" type="number" min={60} max={1000} value={maxSpeed} onChange={(e) => setMaxSpeed(Number(e.target.value))} />
          </label>
          <label>
            <div className="section-label">Maks. İvme (mm/s²)</div>
            <input className="apple-input" type="number" min={500} max={30000} value={maxAccel} onChange={(e) => setMaxAccel(Number(e.target.value))} />
          </label>
          <label>
            <div className="section-label">Akış MVS (mm³/s)</div>
            <input className="apple-input" type="number" min={6} max={45} value={mvsPla} onChange={(e) => setMvsPla(Number(e.target.value))} />
          </label>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 6 }}>
          <button type="button" className="apple-btn apple-btn-secondary" onClick={onClose}>
            İptal
          </button>
          <button type="submit" className="apple-btn apple-btn-primary">
            <Plus size={15} /> Yazıcıyı Kaydet ve Seç
          </button>
        </div>
      </form>
    </dialog>
  );
};
