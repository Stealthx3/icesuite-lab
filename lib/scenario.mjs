// scenario.mjs — scenario files for `icesuite lab hw play` (lab plan, "Scenario files"): parse, check a timeline
// against the expectations, compare two runs. Pure; no I/O.
//
// A scenario is a short text file in three sections. `#` starts a comment.
//   devices                       what the guest gets first
//     display hdr-pq-1080p        a kit profile (display, pad, audio): `hw attach` at its default layer
//     pad dualsense
//     audio avr-earc              layer 3: skipped, with its events, until the IceSuite QEMU is installed
//     stock usb-mouse             a stock QEMU device hot-plugged through libvirt (layer 1), or QMP on the av guest: usb-keyboard, usb-mouse
//   events                        M:SS then an action on a device named above
//     0:10 unplug display         display: the connector goes disconnected (the TV off at the wall)
//     0:20 plug display
//     0:30 unplug dualsense       pad or stock device: removed, then plugged back
//     0:35 press remote-mce KEY_OK  an IR remote (remote remote-mce among the devices): the key sent as IR, decoded by the guest's kernel
//   expect                        M:SS then what the guest should show at that moment
//     0:00 display 1920x1080 hdr  the preferred mode, and whether the EDID has HDR static metadata
//     0:10 display none
//     0:00 pad dualsense          the pad's vendor:product is present (`no pad dualsense`: absent)
//     0:00 input usb-mouse        a stock device is present (`no input usb-mouse`)
//     0:35 key KEY_OK             a press at that time gave exactly this key
//     0:00 audio avr-earc         the guest reads the sink's ELD (its monitor name), on the av guest (`no audio avr-earc`)
//     0:00 audio usb-headset      analog or USB audio: an ALSA card with the profile's `alsa` names, on the av guest

export const STOCK = {
  'usb-keyboard': { xml: "<input type='keyboard' bus='usb'><alias name='ua-icesuite-usb-keyboard'/></input>", qemu: 'usb-kbd', name: 'QEMU QEMU USB Keyboard' },
  'usb-mouse': { xml: "<input type='mouse' bus='usb'><alias name='ua-icesuite-usb-mouse'/></input>", qemu: 'usb-mouse', name: 'QEMU QEMU USB Mouse' },
};
const KINDS = ['display', 'pad', 'audio', 'remote', 'stock'];

// An ALSA card (hw_guest.py snapshot: {id, driver, name, codecs, pins}) against a profile's `alsa` match: every
// key the match names must agree; `codec` is one of the card's codec names, `pin` one of its pins' device types.
const LISTS = { codec: 'codecs', pin: 'pins' };
export function cardMatches(card, match) {
  return Object.entries(match).every(([k, v]) => (LISTS[k] ? (card[LISTS[k]] || []).includes(v) : card[k] === v));
}

export function time(s) {
  const m = /^(\d+):([0-5]\d)$/.exec(s);
  if (!m) throw new Error(`time "${s}" is not M:SS`);
  return Number(m[1]) * 60 + Number(m[2]);
}
export const fmt = (t) => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;

export function parse(text, name = 'scenario') {
  const sc = { name, devices: [], events: [], expect: [] };
  let section = null;
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/#.*/, '').trim();
    const where = `${name}:${i + 1}`;
    if (!line) return;
    if (['devices', 'events', 'expect'].includes(line)) { section = line; return; }
    const w = line.split(/\s+/);
    if (section === 'devices') {
      if (w.length !== 2 || !KINDS.includes(w[0])) throw new Error(`${where}: a device is "KIND NAME" (KIND: ${KINDS.join(', ')})`);
      if (w[0] === 'stock' && !STOCK[w[1]]) throw new Error(`${where}: no stock device ${w[1]} (${Object.keys(STOCK).join(', ')})`);
      if (sc.devices.some((d) => d.name === w[1])) throw new Error(`${where}: ${w[1]} listed twice`);
      if (w[0] === 'display' && sc.devices.some((d) => d.kind === 'display')) throw new Error(`${where}: one display per scenario`);
      sc.devices.push({ kind: w[0], name: w[1] });
    } else if (section === 'events') {
      const isPress = w[1] === 'press';
      if (isPress ? w.length !== 4 || !/^KEY_[A-Z0-9_]+$/.test(w[3]) : w.length !== 3 || !['plug', 'unplug'].includes(w[1])) {
        throw new Error(`${where}: an event is "M:SS plug|unplug DEVICE" or "M:SS press REMOTE KEY_NAME"`);
      }
      const dev = w[2] === 'display' ? sc.devices.find((d) => d.kind === 'display') : sc.devices.find((d) => d.name === w[2]);
      if (!dev) throw new Error(`${where}: ${w[2]} is not among the devices`);
      if (isPress !== (dev.kind === 'remote')) throw new Error(`${where}: press goes with a remote, plug and unplug with the other devices`);
      sc.events.push({ t: time(w[0]), action: w[1], device: dev.name, kind: dev.kind, ...(isPress ? { key: w[3] } : {}) });
    } else if (section === 'expect') {
      const t = time(w[0]);
      const neg = w[1] === 'no';
      const [what, ...rest] = neg ? w.slice(2) : w.slice(1);
      if (what === 'display' && !neg && (rest[0] === 'none' ? rest.length === 1 : /^\d+x\d+$/.test(rest[0]) && ['hdr', 'sdr'].includes(rest[1]) && rest.length === 2)) {
        sc.expect.push({ t, what, value: rest[0] === 'none' ? null : { mode: rest[0], hdr: rest[1] === 'hdr' } });
      } else if (what === 'key' && !neg && rest.length === 1 && /^KEY_[A-Z0-9_]+$/.test(rest[0])) {
        if (!sc.events.some((e) => e.t === t && e.key)) throw new Error(`${where}: no press at ${w[0]} for this key to come from`);
        sc.expect.push({ t, what, name: rest[0], present: true });
      } else if ((what === 'pad' || what === 'input' || what === 'audio') && rest.length === 1) {
        const kind = { pad: 'pad', input: 'stock', audio: 'audio' }[what];
        const dev = sc.devices.find((d) => d.name === rest[0] && d.kind === kind);
        if (!dev) throw new Error(`${where}: ${rest[0]} is not ${{ pad: 'a pad', stock: 'a stock device', audio: 'an audio device' }[kind]} of this scenario`);
        sc.expect.push({ t, what, name: rest[0], present: !neg });
      } else {
        throw new Error(`${where}: expect "M:SS display WxH hdr|sdr", "M:SS display none", "M:SS [no] pad|input|audio NAME" or "M:SS key KEY_NAME"`);
      }
    } else {
      throw new Error(`${where}: outside a section (devices, events, expect)`);
    }
  });
  if (!sc.devices.length) throw new Error(`${name}: no devices`);
  sc.events.sort((a, b) => a.t - b.t);
  return sc;
}

// The state at time t: the last timeline entry at or before t (entries are taken right after each event).
export function stateAt(timeline, t) {
  let s = null;
  for (const e of timeline) if (e.t <= t) s = e.state;
  return s;
}

// ids: { pad name -> "vvvv:pppp", HDMI sink -> its monitor name, analog or USB audio -> its `alsa` match }
export function check(sc, timeline, ids = {}, skipped = new Set()) {
  const out = [];
  for (const x of sc.expect) {
    if (x.what !== 'key' && skipped.has(x.name)) { out.push({ ok: true, skipped: true, line: `${fmt(x.t)} ${x.present ? '' : 'no '}${x.what} ${x.name} (skipped: layer 3)` }); continue; }
    const s = stateAt(timeline, x.t);
    let ok;
    let saw;
    if (!s) { ok = false; saw = 'no state yet'; } else if (x.what === 'display') {
      const d = s.display && s.display.connected ? { mode: s.display.preferred, hdr: s.display.hdr } : null;
      ok = x.value === null ? d === null : !!d && d.mode === x.value.mode && d.hdr === x.value.hdr;
      saw = d ? `${d.mode} ${d.hdr ? 'hdr' : 'sdr'}` : 'none';
    } else if (x.what === 'key') {
      const keys = s.keys || [];
      ok = keys.length === 1 && keys[0] === x.name; saw = keys.length ? keys.join(' ') : 'no key';
    } else if (x.what === 'audio' && ids[x.name] && typeof ids[x.name] === 'object') {
      const here = (s.cards || []).some((c) => cardMatches(c, ids[x.name]));
      ok = here === x.present; saw = (s.cards || []).map((c) => c.name).join(', ') || 'no sound card';
    } else if (x.what === 'audio') {
      const here = !!s.audio && s.audio === ids[x.name];
      ok = here === x.present; saw = s.audio ? `${s.audio}` : 'no valid ELD';
    } else if (x.what === 'pad') {
      const here = (s.ids || []).includes(ids[x.name]);
      ok = here === x.present; saw = here ? 'present' : 'absent';
    } else {
      const here = (s.inputs || []).includes(STOCK[x.name].name);
      ok = here === x.present; saw = here ? 'present' : 'absent';
    }
    const want = x.what === 'display' ? `display ${x.value ? `${x.value.mode} ${x.value.hdr ? 'hdr' : 'sdr'}` : 'none'}`
      : `${x.present ? '' : 'no '}${x.what} ${x.name}`;
    out.push({ ok, line: `${fmt(x.t)} ${want}${ok ? '' : ` (saw ${saw})`}` });
  }
  return out;
}

// Two runs of one scenario must give the same timeline (lab plan, Testing: scenario replay).
export function sameTimeline(a, b) {
  const strip = (tl) => JSON.stringify(tl.map(({ t, event, state }) => ({ t, event, state })));
  return strip(a) === strip(b);
}
