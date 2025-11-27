import dotenv from 'dotenv';

dotenv.config();

console.log('\n=== Verifikasi Konfigurasi .env ===\n');

const requiredVars = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'JWT_SECRET',
  'FRONTEND_URL',
  'BACKEND_URL'
];

let allSet = true;

requiredVars.forEach(varName => {
  const value = process.env[varName];
  if (value && value.trim() !== '') {
    if (varName.includes('SECRET') || varName.includes('CLIENT_SECRET')) {
      console.log(`✅ ${varName}: ${value.substring(0, 10)}... (tersembunyi)`);
    } else {
      console.log(`✅ ${varName}: ${value}`);
    }
  } else {
    console.log(`❌ ${varName}: BELUM DIISI`);
    allSet = false;
  }
});

console.log('\n=== Status ===');
if (allSet) {
  console.log('✅ Semua variabel sudah diisi!');
  console.log('\n✅ Google OAuth siap digunakan!');
  console.log('   Pastikan server sudah di-restart setelah mengubah .env');
} else {
  console.log('❌ Beberapa variabel masih kosong!');
  console.log('   Silakan isi semua variabel di file .env');
}

console.log('\n');

