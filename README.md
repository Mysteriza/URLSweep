# URLSweep

Ekstensi Chrome yang menghapus parameter pelacak (*tracking*) dari URL,
supaya link yang kamu buka bersih dan tidak membawa data pengunjung.

Contoh: `https://example.com/artikel?utm_source=newsletter&fbclid=abc`
menjadi `https://example.com/artikel`.

<img width="340" alt="Popup URLSweep: status aktif di www.example.com" src="screenshots/popup.png" />

<img width="720" alt="Halaman pengaturan URLSweep" src="screenshots/options.png" />

## Cara memasang

Butuh Chrome versi 116 atau lebih baru. Waktu memasang sekitar 2 menit.

1. Buka halaman [Releases](https://github.com/Mysteriza/NeatURLs/releases).
2. Unduh `URLSweep.zip` dari rilis terbaru.
3. Ekstrak file ZIP ke folder baru, misalnya di Desktop.
4. Buka `chrome://extensions/` di Chrome, lalu nyalakan **Developer mode**
   (toggle di pojok kanan atas).
5. Klik **Load unpacked**, pilih folder hasil ekstrak tadi.
6. Selesai. Ikon URLSweep muncul di toolbar Chrome. Sematkan ikonnya
   (klik ikon puzzle di toolbar, lalu pin URLSweep) agar mudah dijangkau.

Alternatif untuk pengembang: clone repo ini, lalu ulangi langkah 4 dan 5
dengan memilih folder hasil clone.

## Cara memakai

- **Klik ikon URLSweep** di situs mana pun untuk melihat statusnya.
  Dari popup kamu bisa menonaktifkan filter khusus situs itu, atau
  menjeda ekstensi sepenuhnya. Kedua tombol akan memuat ulang halaman.
- **Membersihkan satu link secara manual:** tempel link di kolom
  *Manual URL Purifier*, klik **Purify** (atau tekan Enter). Link bersih
  akan menggantikan isi kolom dan tersalin ke clipboard.
- **Pengaturan** (ikon roda gigi di popup): daftar situs pengecualian,
  parameter pelacak buatanmu sendiri, statistik, dan backup pengaturan.

## Jika ada situs yang tidak berfungsi

URLSweep sengaja tidak menyentuh parameter login (misalnya `code` dan
`state`) dan melewati halaman seperti `/login` dan `/callback`, jadi
situs pada umumnya tetap berjalan normal.

Kalau masih ada situs yang rusak, tambahkan situs itu ke daftar
pengecualian:

1. Buka situs tersebut, klik ikon URLSweep.
2. Klik **Disable for this website**.
3. Halaman akan memuat ulang tanpa dibersihkan sama sekali.

Kamu juga bisa mengelolanya di halaman pengaturan, bagian
**Website Allowlist**.

## Privasi

Tidak ada akun, tidak ada analytics, dan tidak ada data yang dikirim ke
mana pun. Pengaturan dan statistik hanya tersimpan di perangkatmu.
Satu-satunya akses internet adalah mengunduh daftar aturan pelacak dari
ClearURLs seminggu sekali.

## Untuk pengembang

Tanpa proses build dan tanpa dependensi eksternal. Versi ekstensi hanya
ada di `version` pada `manifest.json` (`package.json` harus sama, dijaga
test). Tes dan pemeriksaan sintaks:

```bash
npm test
npm run check
```

`background.js` memakai classic service worker plus `importScripts`
karena `shared.js` dipakai bersama oleh content script dan popup.
Push ke `main` akan men-tag versi dari `manifest.json` dan membuat
Release berisi `URLSweep.zip` secara otomatis.
