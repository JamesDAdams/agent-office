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

/** The arrow keys: one 5 cm step of the picked item each, along the hall's x and z. */
const NUDGE: Readonly<Record<string, [number, number]>> = {
  ArrowLeft: [-0.05, 0],
  ArrowRight: [0.05, 0],
  ArrowUp: [0, -0.05],
  ArrowDown: [0, 0.05],
};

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
  /** The bright box round the item under the mouse (or the one you picked), so you can see what you'll move. */
  const outline = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color('#ffd166'));
  outline.visible = false;
  const outlineMat = outline.material as THREE.LineBasicMaterial;
  outlineMat.depthTest = false;
  outlineMat.transparent = true;
  outlineMat.opacity = 0.95;
  outlineMat.fog = false;
  outline.renderOrder = 10;
  ctx.scene.add(outline);
  /** A dim box round every item the map has, so you know what's there to move from any angle. */
  const all = new THREE.Group();
  all.visible = false;
  ctx.scene.add(all);
  const dimMat = new THREE.LineBasicMaterial({ color: '#ffd166', transparent: true, opacity: 0.55, depthTest: false, fog: false });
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

  /** Boxes the item `index` under the pointer (or picked) so you can see what you're about to move. */
  /**
   * Turns the view to the nearest item to move: you usually arrive facing the elevator, away from
   * everything the map is made of, and edit mode with nothing in sight looks broken.
   */
  function faceNearest(): void {
    const list = props();
    if (!list.length) return;
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < list.length; i++) {
      const p = list[i]!;
      const d = Math.hypot(p.x - player.pos.x, p.z - player.pos.z);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0) return;
    const p = list[best]!;
    const yaw = Math.atan2(-(p.x - player.pos.x), -(p.z - player.pos.z));
    if (player.view === 'first') {
      player.camYaw = yaw;
      player.lookPitch = -0.12;
    } else {
      player.camYaw = yaw + Math.PI;
      player.camPitch = 0.35;
    }
    player.updateCamera(true);
  }

  /** A box round each of the map's items, rebuilt whenever the props change. */
  function rebuildAll(): void {
    all.clear();
    const g = group();
    if (!g) return;
    const seen = new Set<number>();
    for (const child of g.children) {
      const index = child.userData.propIndex;
      if (typeof index !== 'number' || seen.has(index)) continue;
      seen.add(index);
      const box = new THREE.Box3();
      for (const m of meshesOf(index)) box.expandByObject(m);
      if (box.isEmpty()) continue;
      const helper = new THREE.Box3Helper(box, new THREE.Color('#ffd166'));
      (helper.material as THREE.LineBasicMaterial).dispose();
      helper.material = dimMat;
      helper.raycast = () => {};
      helper.renderOrder = 9;
      all.add(helper);
    }
  }

  function showOutline(index: number): void {
    const meshes = index >= 0 ? meshesOf(index) : [];
    if (!active || !meshes.length) {
      outline.visible = false;
      return;
    }
    outline.box.setFromObject(group()!);
    outline.box.makeEmpty();
    for (const m of meshes) outline.box.expandByObject(m);
    outline.visible = true;
  }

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
    showOutline(index);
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
      showOutline(selected >= 0 ? selected : hover);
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
    showOutline(dragging.index);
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
    showOutline(d.index);
    send(d.index, p, d.startX + d.dx, d.startZ + d.dz, p.rotY ?? 0);
  }

  /** Right-drag in edit mode turns the view, so you can reach an item that's behind you. */
  let looking: { x: number; y: number } | null = null;

  function onLookDown(e: PointerEvent): void {
    if (!active || e.button !== 2) return;
    e.preventDefault();
    looking = { x: e.clientX, y: e.clientY };
    canvas.style.cursor = 'move';
  }

  function onLookMove(e: PointerEvent): void {
    if (!looking) return;
    const dx = e.clientX - looking.x;
    const dy = e.clientY - looking.y;
    looking = { x: e.clientX, y: e.clientY };
    // The player owns the camera every frame (first person aims from camYaw / lookPitch, third from
    // camYaw / camPitch): turn those, never camera.rotation directly.
    if (player.view === 'first') {
      player.camYaw -= dx * 0.005;
      player.lookPitch = Math.max(-1.45, Math.min(1.45, player.lookPitch - dy * 0.005));
    } else {
      player.camYaw -= dx * 0.005;
      player.camPitch = Math.max(0.05, Math.min(1.3, player.camPitch + dy * 0.004));
    }
    player.updateCamera(true);
  }

  function onLookUp(): void {
    if (!looking) return;
    looking = null;
    canvas.style.cursor = hover >= 0 ? 'grab' : '';
  }

  canvas.addEventListener('contextmenu', (e) => {
    if (active) e.preventDefault();
  });
  canvas.addEventListener('pointerdown', onLookDown);
  window.addEventListener('pointermove', onLookMove);
  window.addEventListener('pointerup', onLookUp);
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
    rebuildAll();
    all.visible = true;
    showOutline(-1);
    faceNearest();
    toast('🖱️ Yellow boxes are the map’s items: point at one and drag it. Right-drag looks around, Q/E turns, Esc when done', 'info');
    ctx.hint.invalidate();
  }

  function stop(): void {
    if (!active) return;
    active = false;
    hover = -1;
    selected = -1;
    dragging = null;
    outline.visible = false;
    all.visible = false;
    canvas.style.cursor = '';
    player.enabled = !modalOpen();
    ctx.hint.invalidate();
  }

  /** A step with the arrow keys: moves the picked (or hovered) item 5 cm across the hall. */
  function nudge(dx: number, dz: number): void {
    const index = selected >= 0 ? selected : hover;
    const p = props()[index];
    if (!p) return;
    const dest = clampToHall({ x: p.x, z: p.z }, { x: dx, z: dz }, bounds());
    showOutline(index);
    send(index, p, dest.x, dest.z, p.rotY ?? 0);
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
      const step = NUDGE[e.code];
      if (step) {
        e.preventDefault();
        nudge(step[0], step[1]);
        return true;
      }
      return false;
    },
    hint: (el) => {
      if (!active) return;
      const index = selected >= 0 ? selected : hover;
      const p = props()[index];
      ctx.hint.draw(el, `mapedit|${index}|${p?.kind ?? ''}|${dragging ? 'drag' : ''}`, () => [
        h('span.title', {}, p ? `🖱️ ${p.kind}${p.name ? ` ${p.name}` : ''}` : '🖱️ Move items: point at one'),
        hintKey('Drag', 'Move'),
        hintKey('↑↓←→', 'Nudge'),
        hintKey('Q/E', 'Turn'),
        hintKey('Right-drag', 'Look'),
        hintKey('Esc / Y', 'Done'),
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
