# OrcaFlow — Arakesit Studios

**OrcaFlow** (**Arakesit Studios**), hem **OrcaSlicer** hem de **Bambu Studio** ile canlı entegre çalışan, cihaz içi yapay zekalı 3D baskı profil oluşturucu ve 3D geometri analiz uygulamasıdır. Apple Graphite, Linear Midnight ve Nord Frost renk temalarıyla geliştirilmiştir.

---

## Öne Çıkan Özellikler

- **69 Piyasa Yazıcısı · 20 Marka + Özel Yazıcı Ekleme:** Creality (Ender-3 V3 KE/SE/CoreXZ/Plus, K1/K1C/K1 Max, K2 Plus vb.), Bambu Lab (A1 Mini, A1, A2L, P1P, P1S, X1C, X1E, H2D), Prusa (CORE One, MK4S, XL, MINI+), Elegoo (Centauri Carbon, Neptune 4 serisi), Anycubic (Kobra S1, Kobra 3 serisi), QIDI Tech, Flashforge, Sovol, Voron, FLSUN (1200 mm/s Delta), Artillery, TwoTrees, AnkerMake, Snapmaker, UltiMaker, Raise3D, RatRig ve daha fazlası.
- **3 Akıllı Baskı Modu (Yavaş · Orta · Hızlı):**
  - **Yavaş · Maksimum Kalite:** İnce katman, düşük dış duvar hızı/ivmesi, Arachne duvar üreteci.
  - **Orta · Akıllı Denge:** Dış duvar yüzey kalitesini koruyarak iç duvar ve dolguyu hızlandırır.
  - **Hızlı · Maksimum Performans:** Yazıcının gerçek hacimsel akış (MVS) ve ivme sınırına kadar eksik ekstrüzyon olmadan optimize eder.
- **Çift Dilimleyici Entegrasyonu (OrcaSlicer + Bambu Studio):**
  - Üst çubuktan tek tıkla **OrcaSlicer** ve **Bambu Studio** modları arasında geçiş yapın.
  - Her iki dilimleyici için özel JSON şeması üretir (OrcaSlicer'da `crosshatch` ve ekstrüder alanları; Bambu Studio'da uyumlu `@BBL` mirasları, `adaptivecubic` dolgu ve temizlenmiş process anahtarları).
  - `OrcaSlicer.conf` ve `BambuStudio.conf` (10 haneli Bambu Cloud kullanıcı klasörü dahil) üzerinden kurulu yazıcıyı ve son `.3mf` projelerini otomatik algılar.
  - Çift canlı izleyici (SSE) ile her iki dilimleyicide yeni proje kaydedildiğinde anında bildirim verir.
  - Oluşturulan 3 profili tek tıkla doğrudan ilgili dilimleyicinin kullanıcı profil klasörüne (`.json` + `.info`) yazar veya `.json` olarak indirir.
- **Etkileşimli 3D Stüdyo Görüntüleyici (`.3MF` / `.STL` / `.OBJ`):**
  - **Sarkma Haritası**, **Stüdyo Gümüş** ve **Kafes** görünüm modları.
  - **Canlı Katman Kesiti (Z-Slice)** kaydırıcısı ile modelinizi milimetre/katman bazında anlık kesme.
- **Kendi Kendine Öğrenen Kalibrasyon & Yerel Baskı Asistanı:**
  - Baskı sonrası tek tıkla verdiğiniz geri bildirimlerle (*Kusursuz*, *Köşe İzi*, *Eksik Akış*, *Tabladan Kalktı*, *İpliklenme*, *Sarkma*) yazıcınızın hız, ivme, akış ve Brim ağırlıklarını kalıcı olarak öğrenir.
  - Gömülü çevrimdışı Türkçe sohbet asistanı (bilgisayarınızda **Ollama** kuruluysa otomatik ve ücretsiz bağlanır).

---

## Yerel Yapay Zeka Mimarisi

```text
[.3MF / .STL / .OBJ Dosyası]
        │
        ▼
1. 3D Hesaplamalı Geometri Motoru (45°/55° Sarkma, Köprü, Stabilite, İnce Duvar, Detay)
        │
        ▼
2. Yerel Sinir Ağı (MLP 12 → 8 → 4, <0.5 ms, Cihaz İçi İşleme)
        │
        ▼
3. Hacimsel Akış Fiziği (v = MVS / (katman × hat)) + Öğrenilen Yazıcı Kalibrasyonu
        │
        ▼
4. OrcaSlicer Doğrudan Profil Enjeksiyonu (%APPDATA%/OrcaSlicer/user/default/process)
```

---

## Windows Masaüstü Uygulaması (`.exe`)

Hazır kurulum ve taşınabilir sürümleri doğrudan **[GitHub Releases](https://github.com/AhmetYTK/orcaflow/releases/latest)** sayfasından indirebilirsiniz:
- **`OrcaFlow-Setup-1.0.0.exe`** — Klasik Windows kurulum sihirbazı (Masaüstü ve Başlat Menüsü kısayolu oluşturur).
- **`OrcaFlow-Portable-1.0.0.exe`** — Kurulum gerektirmeyen tek dosya taşınabilir sürüm.

---

## Kurulum ve Geliştirme

```bash
# Bağımlılıkları yükle
npm install

# Web arayüzü (5173) + OrcaSlicer/Bambu Studio yerel köprüsünü (3456) birlikte başlat
npm run dev

# Masaüstü uygulamasını (Electron) yerel olarak çalıştır
npm run electron:start

# Windows .exe (Setup + Portable) paketlerini oluştur
npm run build:exe
```

Tarayıcıda **`http://localhost:5173`** adresini açın.

### Test ve Derleme

```bash
# 9.936 çift dilimleyici AI/şema kombinasyonu + izole Bambu Studio Cloud köprü testi
npm test

# TypeScript kontrolü ve üretim derlemesi
npm run build
```

---

## Teknoloji Yığını

- **Frontend:** React 19, TypeScript, Vite, Three.js, JSZip, Lucide Icons, Modern CSS (`color-scheme`, `light-dark()`, `color-mix(in oklab)`, native `<dialog>`)
- **Yerel Köprü:** Node.js, Express, Server-Sent Events (SSE)
- **Yapay Zeka:** Saf TypeScript MLP Sinir Ağı + 3D Mesh Geometri Motoru + Kendi Kendine Öğrenen Kalibrasyon + Opsiyonel Yerel Ollama Köprüsü
