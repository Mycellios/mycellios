const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function validatePlatformReceipt(receipt,{revision,tree,version,platform}){
 const ids=platform==='linux'?['linux-x64','fedora-x64']:[platform];
 if(!['linux','macos-arm64','macos-x64'].includes(platform)||receipt?.schema!=='mycellios-platform-release/1'||receipt.revision!==revision||receipt.tree!==tree||receipt.version!==version||receipt.platform!==platform||receipt.qualifiedStartup!==true||receipt.automaticUpdates!==false||!Array.isArray(receipt.files)||receipt.files.length!==ids.length)throw Error('Native platform qualification required');
 const seen=new Set();
 for(const file of receipt.files){
  const format=file.id==='linux-x64'?'DEB':file.id==='fedora-x64'?'RPM':'DMG';
  if(!ids.includes(file.id)||seen.has(file.id)||file.version!==version||file.format!==format||typeof file.fileName!=='string'||!/^[A-Za-z0-9._-]{1,220}$/.test(file.fileName)||!file.fileName.startsWith(`Mycellios-Desktop-${version}-`)||!file.fileName.endsWith('.'+format.toLowerCase())||!hash(file.sha256)||!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>2_000_000_000)throw Error('Invalid native installer identity');
  seen.add(file.id);
 }
 return receipt.files;
}

// The publishing job independently compares the downloaded artifact with the
// approved channel. A missing signing receipt cannot turn a release into a preview.
export function validateWindowsSigningPolicy(win, env) {
 const enabled = env.WINDOWS_SIGNING_ENABLED || 'false';
 const idle = env.WINDOWS_SIGNING_IDLE_UPDATES_ENABLED || 'false';
 if (![enabled,idle].every(value=>value==='true'||value==='false')) throw Error('Invalid Windows release policy');
 if (enabled==='false') {
  if (idle!=='false' || win?.signature!=='unsigned-preview' || win.idleUpdates!==undefined ||
      win.publisher!==undefined || win.signatureReceiptSha256!==undefined) throw Error('Unexpected Windows preview policy');
  return;
 }
 const publisher=env.WINDOWS_SIGNING_PUBLISHER;
 if (!publisher?.trim() || publisher!==publisher.trim() || /[\r\n\0]/.test(publisher) ||
     win?.signature!=='authenticode' || win.publisher!==publisher || !hash(win.signatureReceiptSha256) ||
     win.idleUpdates!==(idle==='true') || win.expedited!==false || win.qualifiedInstallation!==true)
  throw Error('Qualified publisher-signed Windows installer required');
}
