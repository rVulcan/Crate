// Sign the packaged app for Widevine VMP with castLabs EVS (free account). Spotify's licence server rejects
// unsigned (or broken-signature) apps with 403. This runs as electron-builder's *afterSign* hook: on Windows the
// builder edits Crate.exe (icon, version info) after afterPack, which would invalidate a signature made earlier.
const { execSync } = require('child_process');

exports.default = async function vmpSign(context) {
  if (!process.env.EVS_ACCOUNT_NAME) {
    console.log('Widevine VMP signing skipped (no castLabs EVS account configured).');
    return;
  }
  const env = { ...process.env, EVS_NO_ASK: '1' };
  const dir = context.appOutDir;
  console.log('Signing for Widevine VMP with castLabs EVS…');
  execSync(`python -m castlabs_evs.vmp sign-pkg "${dir}"`, { stdio: 'inherit', env });
  console.log('Verifying the VMP signature…');
  execSync(`python -m castlabs_evs.vmp verify-pkg "${dir}"`, { stdio: 'inherit', env });
};
