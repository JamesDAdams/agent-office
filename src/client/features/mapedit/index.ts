/**
 * Moving a map's own items (props) with the mouse: Y (or ☰ → Move map items) enters it on a map of
 * your own, you drag an item across the floor, Q/E turn it, and each move is written straight into
 * the map's JSON file so everyone gets it (see map.prop.move in server/ws/handlers/settings.ts).
 */
import * as THREE from 'three';
import type { Ctx } from '../../core/context';
import { key as hintKey } from '../../core/hint';
import { store } from '../../state';
import { $, h, modalOpen, toast } from '../../ui/dom';

/** Whether the map everyone's on is one of the office's own JSON cards (the built-ins can't be edited). */
function ownMap(): boolean {
  const { pick, custom } = store.map;
  return custom.some((m) => m.config?.id === pick && !m.error);
}

export function installMapEdit(ctx: Ctx) {
  const { canvas, camera, player } = ctx;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const at = new THREE.Vector3();

  let active = false;
  let hover = -1;
  let selected = -1;
  interface Drag {
    index: number;
    dx: number;
    dz: number;
    start: { obj: THREE.Object3D; x: number; z: number }[];
    x: number;
    z: number;
  }
  let dragging: Drag | null = null;

  const props = () => store.plan().config?.props ?? [];
  const group = () => ctx.world().mapProps?.group;

  /** The prop under the mouse, and where the ray meets the floor at its height. */
  function pick(e: PointerEvent): { index: number; x: number; z: number } | null {
    const g = group();
    if (!g) return null;
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    for (const hit of raycaster.intersectObjects(g.children, true)) {
      for (let o: THREE.Object3D | null = hit.object; o && o !== g; o = o.parent) {
        const index = o.userData.propIndex;
        if (typeof index !== 'number') continue;
        const p = props()[index];
        if (!p) continue;
        plane.constant = -(p.y ?? 0);
        if (!raycaster.ray.intersectPlane(plane, at)) return null;
        return { index, x: at.x, z: at.z };
      }
    }
    return null;
  }

  const meshesOf = (index: number): THREE.Object3D[] => (group()?.children ?? []).filter((o) => o.userData.propIndex === index);

  function send(index: number, prop: { y?: number }, patch: { x: number; z: number; rotY: number }): void {
    ctx.net.send({
      t: 'map.prop.move',
      index,
      x: Math.round(patch.x * 100) / 100,
      z: Math.round(patch.z * 100) / 100,
      ...(prop.y !== undefined ? { y: prop.y } : {}),
      rotY: Math.round(patch.rotY * 1000) / 1000,
    });
  }

  function onDown(e: PointerEvent): void {
    if (!active || e.button !== 0) return;
    const hit = pick(e);
    if (!hit) {
      selected = -1;
      return;
    }
    const p = props()[hit.index];
    if (!p) return;
    e.preventDefault();
    selected = hit.index;
    dragging = {
      index: hit.index,
      dx: p.x - hit.x,
      dz: p.z - hit.z,
      start: meshesOf(hit.index).map((obj) => ({ obj, x: obj.position.x, z: obj.position.z })),
      x: p.x,
      z: p.z,
    };
    canvas.style.cursor = 'grabbing';
  }

  function onMove(e: PointerEvent): void {
    if (!active) return;
    const hit = pick(e);
    hover = hit?.index ?? -1;
    if (!dragging) {
      canvas.style.cursor = hit ? 'grab' : '';
      return;
    }
    if (!hit) return;
    dragging.x = hit.x + dragging.dx;
    dragging.z = hit.z + dragging.dz;
    for (const s of dragging.start) {
      s.obj.position.x = s.x + (dragging.x - props()[dragging.index]!.x);
      s.obj.position.z = s.z + (dragging.z - props()[dragging.index]!.z);
    }
  }

  function onUp(): void {
    if (!dragging) return;
    const d = dragging;
    dragging = null;
    canvas.style.cursor = '';
    const p = props()[d.index];
    if (!p) return;
    if (Math.abs(d.x - p.x) < 0.001 && Math.abs(d.z - p.z) < 0.001) return;
    selected = d.index;
    send(d.index, p, { x: d.x, z: d.z, rotY: p.rotY ?? 0 });
  }

  canvas.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);

  function start(): void {
    if (active) return;
    if (ctx.upTop()) {
      toast('No map to edit up on the roof — take the elevator down to a floor', 'warn');
      return;
    }
    if (!ownMap()) {
      toast('This map is built into the office: pick a map of your own (⚙️ Settings → Building → Map) to move its items', 'warn');
      return;
    }
    ctx.activities.stopAll('start');
    active = true;
    hover = -1;
    selected = -1;
    player.enabled = false;
    player.clearKeys();
    player.unlock();
    canvas.style.cursor = 'grab';
    ctx.hint.invalidate();
  }

  function stop(): void {
    if (!active) return;
    active = false;
    hover = -1;
    selected = -1;
    dragging = null;
    canvas.style.cursor = '';
    player.enabled = !modalOpen();
    ctx.hint.invalidate();
  }

  function turn(dir: number): void {
    const index = selected >= 0 ? selected : hover;
    const p = props()[index];
    if (!p) return;
    send(index, p, { x: p.x, z: p.z, rotY: (p.rotY ?? 0) + (dir * Math.PI) / 12 });
  }

  ctx.activities.add({
    id: 'mapedit',
    active: () => active,
    stop: () => stop(),
    key: (e) => {
      if (e.code === 'Escape' || e.code === 'KeyY') {
        e.preventDefault();
        stop();
        return true;
      }
      if (e.code === 'KeyQ' || e.code === 'KeyE') {
        e.preventDefault();
        turn(e.code === 'KeyE' ? 1 : -1);
        return true;
      }
      return false;
    },
    hint: (el) => {
      if (!active) return;
      const index = selected >= 0 ? selected : hover;
      const p = props()[index];
      ctx.hint.draw(el, `mapedit|${index}|${p?.kind ?? ''}|${dragging ? 'drag' : ''}`, () => [
        h('span.title', {}, p ? `🖱️ ${p.kind}${p.name ? ` ${p.name}` : ''}` : '🖱️ Move items'),
        h('span', {}, hintKey('Drag', 'Move')),
        hintKey('Q/E', 'Turn'),
        hintKey('Esc', 'Done'),
      ]);
    },
  });

  ctx.keys.bind({
    code: 'KeyY',
    when: () => !active,
    repeat: false,
    run: () => start(),
  });

  // Leaving the map (switching floors' map, or it changed under us) ends editing.
  store.on('map', () => {
    if (active && !ownMap()) stop();
  });

  return { start, stop, active: () => active };
}
