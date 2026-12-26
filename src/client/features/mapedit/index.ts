/**
 * Moving this map's own items (props) with the mouse: Y (or ☰ → Move map items) enters it on a map
 * of your own, you drag an item across the floor, Q/E turn it, and each move is written straight
 * into the map's JSON file so everyone gets it (see map.prop.move in server/ws/handlers/settings.ts).
 */
import * as THREE from 'three';
import type { Ctx } from '../../core/context';
import { key as hintKey } from '../../core/hint';
import { store } from '../../state';
import { h, modalOpen, toast } from '../../ui/dom';
import { clampToHall, screenMove, turned, type Bounds2 } from './geometry';

/** Whether the map everyone's on is one of the office's own JSON cards (the built-ins can't be edited). */
export function ownMap(map: { pick: string; custom: { config?: { id: string }; error?: string }[] } = store.map): boolean {
  return map.custom.some((m) => m.config?.id === map.pick && !m.error);
}

export function installMapEdit(ctx: Ctx) {
  const { canvas, camera, player } = ctx;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  let active = false;
  let hover = -1;
  let selected = -1;
  interface Drag {
    index: number;
    startX: number;
    startZ: number;
    /** Where the mouse was when the drag started, in pixels. */
    atX: number;
    atY: number;
    /** Metres per pixel on the floor at the item's distance, and the camera's right / forward. */
    scale: number;
    right: { x: number; z: number };
    fwd: { x: number; z: number };
    dx: number;
    dz: number;
    meshes: { obj: THREE.Object3D; x: number; z: number }[];
  }
  let dragging: Drag | null = null;

  const props = () => store.plan().config?.props ?? [];
  const group = () => ctx.world().mapProps?.group;
  const bounds = (): Bounds2 => {
    const b = store.plan().bounds;
    return { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ };
  };

  function rayAt(e: PointerEvent): void {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
  }

  /** The prop under the mouse, if any. */
  function pick(e: PointerEvent): number {
    const g = group();
    if (!g) return -1;
    rayAt(e);
    for (const hit of raycaster.intersectObjects(g.children, true)) {
      for (let o: THREE.Object3D | null = hit.object; o && o !== g; o = o.parent) {
        const index = o.userData.propIndex;
        if (typeof index === 'number' && props()[index]) return index;
      }
    }
    return -1;
  }

  /** The camera's horizontal right and forward, the unit vectors a drag measures its pixels along. */
  function axes(): { right: { x: number; z: number }; fwd: { x: number; z: number } } {
    const dir = camera.getWorldDirection(new THREE.Vector3());
    let fx = dir.x;
    let fz = dir.z;
    const len = Math.hypot(fx, fz);
    if (len < 1e-6) {
      fx = 0;
      fz = -1;
    } else {
      fx /= len;
      fz /= len;
    }
    return { fwd: { x: fx, z: fz }, right: { x: -fz, z: fx } };
  }

  const meshesOf = (index: number): THREE.Object3D[] =>
    (group()?.children ?? []).filter((o) => o.userData.propIndex === index);

  function send(index: number, p: { y?: number }, x: number, z: number, rotY: number): void {
    ctx.net.send({
      t: 'map.prop.move',
      index,
      x: Math.round(x * 100) / 100,
      z: Math.round(z * 100) / 100,
      ...(p.y !== undefined ? { y: p.y } : {}),
      rotY: Math.round(rotY * 1000) / 1000,
    });
  }

  function onDown(e: PointerEvent): void {
    if (!active || e.button !== 0) return;
    const index = pick(e);
    if (index < 0) {
      selected = -1;
      return;
    }
    const p = props()[index];
    if (!p) return;
    e.preventDefault();
    selected = index;
    // Pixels → metres on the floor at the item's distance: a pixel covers more floor the further
    // the camera is from the item. (Ray-casting onto a plane spread wildly at eye level.)
    const eye = camera.getWorldPosition(new THREE.Vector3());
    const dist = Math.max(1, Math.hypot(p.x - eye.x, p.z - eye.z));
    const fov = (camera.fov * Math.PI) / 180;
    const scale = (2 * dist * Math.tan(fov / 2)) / Math.max(1, canvas.clientHeight);
    const { right, fwd } = axes();
    dragging = {
      index,
      startX: p.x,
      startZ: p.z,
      atX: e.clientX,
      atY: e.clientY,
      scale,
      right,
      fwd,
      dx: 0,
      dz: 0,
      meshes: meshesOf(index).map((obj) => ({ obj, x: obj.position.x, z: obj.position.z })),
    };
    canvas.style.cursor = 'grabbing';
  }

  function onMove(e: PointerEvent): void {
    if (!active) return;
    if (!dragging) {
      hover = pick(e);
      canvas.style.cursor = hover >= 0 ? 'grab' : '';
      return;
    }
    const move = screenMove(e.clientX - dragging.atX, e.clientY - dragging.atY, dragging.right, dragging.fwd, dragging.scale);
    const dest = clampToHall({ x: dragging.startX, z: dragging.startZ }, move, bounds());
    dragging.dx = dest.x - dragging.startX;
    dragging.dz = dest.z - dragging.startZ;
    for (const m of dragging.meshes) {
      m.obj.position.x = m.x + dragging.dx;
      m.obj.position.z = m.z + dragging.dz;
    }
  }

  function onUp(): void {
    if (!dragging) return;
    const d = dragging;
    dragging = null;
    canvas.style.cursor = hover >= 0 ? 'grab' : '';
    if (Math.abs(d.dx) < 0.01 && Math.abs(d.dz) < 0.01) return;
    selected = d.index;
    const p = props()[d.index];
    if (!p) return;
    send(d.index, p, d.startX + d.dx, d.startZ + d.dz, p.rotY ?? 0);
  }

  canvas.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);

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
    send(index, p, p.x, p.z, turned(p.rotY, dir));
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

  store.on('map', () => {
    if (active && !ownMap()) stop();
  });

  return { start, stop, active: () => active };
}
