import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function parseArgs(argv) {
  let mode = process.env.ANDROID_BUILD_MODE || 'debug';
  let rootDir = process.cwd();

  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      mode = arg.slice('--mode='.length).trim().toLowerCase();
    } else if (arg === '--release') {
      mode = 'release';
    } else if (arg === '--debug') {
      mode = 'debug';
    } else if (arg.startsWith('--root=')) {
      rootDir = path.resolve(arg.slice('--root='.length));
    }
  }

  if (mode !== 'debug' && mode !== 'release') {
    console.error(`Unsupported Android build mode "${mode}". Use --mode=debug or --mode=release.`);
    process.exit(1);
  }

  return { mode, rootDir };
}

const { mode, rootDir } = parseArgs(process.argv.slice(2));
const isDebug = mode === 'debug';
const androidResDir = path.join(rootDir, 'android', 'app', 'src', 'main', 'res');
const manifestPath = path.join(rootDir, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
const syncedCapConfigPath = path.join(
  rootDir,
  'android',
  'app',
  'src',
  'main',
  'assets',
  'capacitor.config.json'
);

if (!fs.existsSync(manifestPath)) {
  console.error('Android project not found. Run "npx cap add android" first.');
  process.exit(1);
}

// 1. Patch AndroidManifest.xml: auto-rotate, prevent WebView reload on orientation change,
//    and explicitly enforce no cleartext HTTP traffic.
let manifest = fs.readFileSync(manifestPath, 'utf8');

if (!manifest.includes('android:hardwareAccelerated=')) {
  manifest = manifest.replace('<application', '<application android:hardwareAccelerated="true"');
}

if (/android:usesCleartextTraffic="[^"]*"/.test(manifest)) {
  manifest = manifest.replace(
    /android:usesCleartextTraffic="[^"]*"/,
    'android:usesCleartextTraffic="false"'
  );
} else {
  manifest = manifest.replace('<application', '<application android:usesCleartextTraffic="false"');
}

const configChangesValue =
  'orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode';

if (/android:configChanges="[^"]*"/.test(manifest)) {
  manifest = manifest.replace(
    /android:configChanges="[^"]*"/,
    `android:configChanges="${configChangesValue}"`
  );
} else {
  manifest = manifest.replace(
    /<activity\b/,
    `<activity android:configChanges="${configChangesValue}"`
  );
}

if (/android:screenOrientation="[^"]*"/.test(manifest)) {
  manifest = manifest.replace(
    /android:screenOrientation="[^"]*"/,
    'android:screenOrientation="unspecified"'
  );
} else {
  manifest = manifest.replace(
    /<activity\b/,
    '<activity android:screenOrientation="unspecified"'
  );
}

fs.writeFileSync(manifestPath, manifest, 'utf8');
console.log(
  `Configured AndroidManifest.xml (${mode} mode: auto-rotate, configChanges, usesCleartextTraffic=false).`
);

// 2. Patch synced Capacitor Android runtime config strictly by build mode:
//    - Mixed content is always disabled (all app assets and user audio are local/HTTPS).
//    - WebView remote debugging is enabled ONLY for debug builds and disabled for release.
if (fs.existsSync(syncedCapConfigPath)) {
  try {
    const capCfg = JSON.parse(fs.readFileSync(syncedCapConfigPath, 'utf8'));
    capCfg.android = {
      ...(capCfg.android || {}),
      backgroundColor: '#0F1115',
      allowMixedContent: false,
      captureInput: true,
      webContentsDebuggingEnabled: isDebug,
    };
    fs.writeFileSync(syncedCapConfigPath, `${JSON.stringify(capCfg, null, 2)}\n`, 'utf8');
    console.log(
      `Configured synced Capacitor Android config (${mode} mode: allowMixedContent=false, webContentsDebuggingEnabled=${isDebug}).`
    );
  } catch (err) {
    console.error('Failed to update synced android capacitor.config.json:', err);
    process.exit(1);
  }
}

// 3. Patch dark obsidian studio theme colors (#0F1115) for launch & system bars
const colorsPath = path.join(androidResDir, 'values', 'colors.xml');
const darkColorsXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="colorPrimary">#0F1115</color>
    <color name="colorPrimaryDark">#0F1115</color>
    <color name="colorAccent">#F2B33D</color>
</resources>
`;
fs.mkdirSync(path.dirname(colorsPath), { recursive: true });
fs.writeFileSync(colorsPath, darkColorsXml, 'utf8');

const stylesPath = path.join(androidResDir, 'values', 'styles.xml');
if (fs.existsSync(stylesPath)) {
  let styles = fs.readFileSync(stylesPath, 'utf8');
  if (!styles.includes('android:statusBarColor')) {
    styles = styles.replace(
      /<style name="AppTheme\.NoActionBar"[^>]*>/,
      (match) =>
        `${match}\n        <item name="android:windowBackground">@color/colorPrimary</item>\n        <item name="android:statusBarColor">@color/colorPrimaryDark</item>\n        <item name="android:navigationBarColor">@color/colorPrimaryDark</item>`
    );
  }
  fs.writeFileSync(stylesPath, styles, 'utf8');
}
console.log('Configured dark obsidian Android theme (#0F1115).');

// 4. Optionally convert project favicon into valid PNG Android launcher icons (verified PNG header)
const iconCandidates = [
  path.join(rootDir, 'public', 'favicon.ico'),
  path.join(rootDir, 'favicon.ico'),
  path.join(rootDir, 'public', 'icon.png'),
];
const sourceIcon = iconCandidates.find((p) => fs.existsSync(p));

function isValidPng(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const buf = fs.readFileSync(filePath);
  return (
    buf.length > 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  );
}

function renderPngIcon(src, dest, size) {
  const tmpDest = `${dest}.tmp.png`;
  const commands = [
    ['magick', [src, '-resize', `${size}x${size}^`, '-gravity', 'center', '-extent', `${size}x${size}`, `PNG32:${tmpDest}`]],
    ['convert', [src, '-resize', `${size}x${size}^`, '-gravity', 'center', '-extent', `${size}x${size}`, `PNG32:${tmpDest}`]],
    [
      'python3',
      [
        '-c',
        `from PIL import Image; img = Image.open(${JSON.stringify(src)}).convert("RGBA").resize((${size}, ${size})); img.save(${JSON.stringify(tmpDest)}, "PNG")`,
      ],
    ],
  ];

  for (const [cmd, args] of commands) {
    try {
      execFileSync(cmd, args, { stdio: 'ignore' });
      if (isValidPng(tmpDest)) {
        fs.renameSync(tmpDest, dest);
        return true;
      }
    } catch {
      // Try next converter
    } finally {
      if (fs.existsSync(tmpDest)) {
        try {
          fs.unlinkSync(tmpDest);
        } catch {
          // ignore
        }
      }
    }
  }
  return false;
}

if (sourceIcon) {
  const mipmaps = [
    { dir: 'mipmap-mdpi', size: 48, fgSize: 108 },
    { dir: 'mipmap-hdpi', size: 72, fgSize: 162 },
    { dir: 'mipmap-xhdpi', size: 96, fgSize: 216 },
    { dir: 'mipmap-xxhdpi', size: 144, fgSize: 324 },
    { dir: 'mipmap-xxxhdpi', size: 192, fgSize: 432 },
  ];

  let generatedAny = false;
  for (const { dir, size, fgSize } of mipmaps) {
    const outDir = path.join(androidResDir, dir);
    if (!fs.existsSync(outDir)) continue;
    const okMain = renderPngIcon(sourceIcon, path.join(outDir, 'ic_launcher.png'), size);
    const okRound = renderPngIcon(sourceIcon, path.join(outDir, 'ic_launcher_round.png'), size);
    const okFg = renderPngIcon(sourceIcon, path.join(outDir, 'ic_launcher_foreground.png'), fgSize);
    if (okMain || okRound || okFg) generatedAny = true;
  }

  if (generatedAny) {
    const bgPath = path.join(androidResDir, 'values', 'ic_launcher_background.xml');
    fs.writeFileSync(
      bgPath,
      `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0F1115</color>\n</resources>\n`,
      'utf8'
    );
    console.log('Generated valid PNG Android launcher icons from project icon.');
  } else {
    console.log('Skipped custom icon conversion (no ImageMagick/Pillow available); using default Capacitor icons.');
  }
}
