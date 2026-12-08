// Optional: sign the packaged app for Widevine VMP with castLabs EVS (free account), which some DRM licence
// servers require on Windows. Runs only when EVS credentials are set as GitHub secrets.
const { execSync } = require('child_process');

exports.default = async function afterPack(context) {
  if (!process.env.EVS_ACCOUNT_NAME) {
    console.log('Widevine VMP signing skipped (no castLabs EVS account configured).');
    return;
  }
  console.log('Signing for Widevine VMP with castLabs EVS…');
  execSync(`python -m castlabs_evs.vmp sign-pkg "${context.appOutDir}"`, { stdio: 'inherit', env: { ...process.env, EVS_NO_ASK: '1' } });
};
