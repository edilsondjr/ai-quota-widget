// Shrinks the packaged app by dropping Electron runtime files the widget never uses.
const fs = require('fs');
const path = require('path');

// - dxcompiler.dll: WebGPU/D3D12 shader compiler; the widget disables hardware acceleration.
// - vk_swiftshader* / vulkan-1.dll: software Vulkan fallback for WebGPU.
// - d3dcompiler_47.dll: ANGLE D3D shader compiler; unused with software compositing.
// - electron_wer.dll: Windows Error Reporting shim.
const UNUSED_FILES = [
  'dxcompiler.dll',
  'vk_swiftshader.dll',
  'vk_swiftshader_icd.json',
  'vulkan-1.dll',
  'd3dcompiler_47.dll',
  'electron_wer.dll',
];

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const dir = context.appOutDir;
  for (const name of UNUSED_FILES) {
    try {
      fs.rmSync(path.join(dir, name), { force: true });
    } catch (_) {
      // Missing files are fine; never fail the build over trimming.
    }
  }
  // Chromium's own locale packs are not used by the app UI (locales/*.json are bundled
  // separately). Keep en-US as the fallback for any built-in Chromium strings.
  const localesDir = path.join(dir, 'locales');
  try {
    for (const file of fs.readdirSync(localesDir)) {
      if (file !== 'en-US.pak') fs.rmSync(path.join(localesDir, file), { force: true });
    }
  } catch (_) {
    // No locales directory; nothing to trim.
  }
};
