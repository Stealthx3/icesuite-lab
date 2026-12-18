// hw.mjs — the pure parts of `icesuite lab hw`: finding profiles, which layers take them, and the libvirt
// definition change for a display's layer 1. No I/O beyond reading the profiles folder.
import fs from 'node:fs';
import path from 'node:path';

// CTA-861 VICs the kit's display specs use (kit/edid.py VICS): active width and height.
export const VIC_SIZE = { 1: [640, 480], 4: [1280, 720], 16: [1920, 1080], 97: [3840, 2160] };

// What each profile kind can use. Layer 1: stock libvirt devices; layer 2: shims inside the guest; layer 3: the
// IceSuite QEMU's own devices (PLAN 1.3).
export const LAYERS = {
  display: { layers: [1, 2], default: 2,
    note: 'layer 1 sets the virtio display\'s resolution (QEMU then makes its own SDR EDID); layer 2 puts the profile\'s exact EDID on the connector' },
  input: { layers: [2], default: 2, note: 'layer 2: a uhid or uinput pad inside the guest (kit/pad.py)' },
  'audio-hdmi': { layers: [3], default: 3, note: 'layer 3: the IceSuite QEMU\'s HDMI sink, on the av guest (icesuite lab hw av up)' },
  'audio-usb': { layers: [3], default: 3,
    note: 'layer 3: QEMU\'s usb-audio (USB Audio Class 1) hot-plugged through QMP on the av guest (libvirt can\'t hot-plug sound)' },
  'audio-analog': { layers: [3], default: 3,
    note: 'layer 3: a stock HDA codec on its own controller on the av guest\'s QEMU command line, from its next hw av up (HDA codecs don\'t hot-plug)' },
};
const UAC2_NOTE = 'data only: QEMU\'s usb-audio is USB Audio Class 1, so no stock device can present a UAC2 DAC (docs/DECISIONS.md)';

function kindOf(rel) {
  const parts = rel.split(path.sep);
  if (parts[0] === 'audio') return { usb: 'audio-usb', analog: 'audio-analog' }[parts[1]] || 'audio-hdmi';
  return parts[0];
}

export function listProfiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.json')) {
        const rel = path.relative(root, p);
        out.push({ id: rel.slice(0, -5).split(path.sep).join('/'), name: e.name.slice(0, -5), kind: kindOf(rel), path: p });
      }
    }
  };
  walk(root);
  return out;
}

// "hdr-pq-1080p", "display/hdr-pq-1080p" or "audio/hdmi/public/pub09-tv-sony-sny0406"
export function findProfile(root, ref) {
  const all = listProfiles(root);
  const hits = all.filter((p) => p.id === ref || p.name === ref);
  if (hits.length > 1) throw new Error(`"${ref}" names ${hits.length} profiles: ${hits.map((h) => h.id).join(', ')}`);
  if (!hits.length) throw new Error(`no profile "${ref}" (icesuite lab hw list)`);
  return { ...hits[0], data: JSON.parse(fs.readFileSync(hits[0].path, 'utf8')) };
}

// data: the profile, for kinds where it decides (a UAC2 USB device is data only; QEMU presents UAC1)
export function pickLayer(kind, asked, data = {}) {
  if (kind === 'audio-usb' && data.uac !== 1) throw new Error(UAC2_NOTE);
  const k = LAYERS[kind];
  const layer = asked == null ? k.default : Number(asked);
  if (!k.layers.includes(layer)) {
    throw new Error(k.layers.length ? `layer ${asked} is not for ${kind} profiles (layers ${k.layers.join(', ')}): ${k.note}` : k.note);
  }
  return layer;
}

export function displaySize(spec) {
  if (spec.panel) return [spec.timing[0], spec.timing[4]];   // a panel's own timing (kit/edid.py panel_block)
  const s = VIC_SIZE[spec.vics[0]];
  if (!s) throw new Error(`unknown native VIC ${spec.vics[0]}`);
  return s;
}

// The primary <video>'s <model>: set or drop its <resolution>. Only a virtio model takes one.
function primaryModel(xml) {
  const videos = [...xml.matchAll(/<video>[\s\S]*?<\/video>/g)];
  const v = videos.find((m) => /primary=['"]yes['"]/.test(m[0])) || videos[0];
  if (!v) throw new Error('the guest has no video device');
  const m = v[0].match(/<model\b[^>]*?(\/>|>[\s\S]*?<\/model>)/);
  if (!m || !/type=['"]virtio['"]/.test(m[0])) throw new Error('the guest\'s video model is not virtio');
  return { start: v.index + m.index, text: m[0] };
}

export function setResolution(xml, w, h) {
  const { start, text } = primaryModel(xml);
  const open = text.match(/<model\b[^>]*?(?=\/?>)/)[0];
  const inner = text.endsWith('/>') ? '' : text.slice(text.indexOf('>') + 1, -'</model>'.length);
  const kept = inner.replace(/\s*<resolution\b[^>]*\/>/g, '');
  const next = `${open}>${kept}<resolution x='${w}' y='${h}'/></model>`;
  return xml.slice(0, start) + next + xml.slice(start + text.length);
}

export function clearResolution(xml) {
  const { start, text } = primaryModel(xml);
  const next = text.replace(/\s*<resolution\b[^>]*\/>/g, '').replace(/>\s*<\/model>$/, '/>');
  return xml.slice(0, start) + next + xml.slice(start + text.length);
}

export function resolutionOf(xml) {
  const { text } = primaryModel(xml);
  const m = text.match(/<resolution x=['"](\d+)['"] y=['"](\d+)['"]/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

// Guests hw may change: lab guests, never another project's Windows guests (CLAUDE.md).
export function guestAllowed(name) {
  return /^lab-[a-z0-9-]+$/.test(name) && !name.startsWith('lab-ti-tape-win');
}
