/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The project Canvas's surface: a DOM world layer moved by a CSS transform
// (will-change only while a gesture runs, so text is crisp at rest) over a
// dot grid that scales with it, sections drawn first and the cards over
// them. It feels like the Board: wheel and two-finger scroll pan, pinch and
// ⌘-wheel zoom at the pointer, Space held (or H, or the middle button)
// drags the view, ⌘= ⌘- ⌘0 ⌘1 ⌘2 zoom. Picking is click, Shift-click,
// marquee, ⌘A and Esc; a drag moves the selection and what its sections
// hold, a corner resizes, each as one undo step. Files, links, pictures
// and text come in by drop, paste, the toolbar or the menu.
//
// Keys come through ONE window keydown while the page is mounted, as the
// editor's engine does: editable targets and handled events are left
// alone, and the zoom keys and ⌘R are kept from the browser and the menu
// wherever the focus is. ⌘Z is handled here on keydown; the Edit menu's
// Undo arrives as EDITOR_HISTORY, on a handler that gives the channel back
// when the page leaves.
//
// The logic is in project-canvas/ (camera, selection, input, file access,
// previews, card data), tested there; this wires it to the DOM.

import { For, Show, createEffect, createMemo, createSelector, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import { toast } from "somoto";
import { defaultSize, isSafeWebUrl, kindOfPath, rectsOverlap, resolveItemPath } from "@diffusionstudio/dapi";
import { MAIN_CHANNELS } from "@desktop/main-channels";

import { store as settings } from "@/init";
import { hasMedia, pastedMedia, readClipboardMedia } from "@/lib/clipboard";
import { mainBridge } from "@/lib/ipc";
import { applyWheel, dragPan, fitRect, gridFor, grownRect, sameCamera, screenToWorld, visibleRect, zoomStep, zoomTo } from "@/project-canvas/canvas-camera";
import { AGENT_GLOW_MS, briefCardItem, fitToAspect, isBriefItem, playRange, starterSections } from "@/project-canvas/canvas-card-data";
import { acceptsDrag, canvasKeyAction, classifyText, classifyTransfer, isEmptyInput, keyDecision, keyOnCanvas } from "@/project-canvas/canvas-input-data";
import {
  carriedIds,
  countLabel,
  drawnSectionRect,
  duplicateItems,
  itemNoun,
  marqueeHits,
  moveChanges,
  presentIds,
  pressSelection,
  rectFromPoints,
  resizeChanges,
  sectionAt,
  selectionBounds,
} from "@/project-canvas/canvas-selection-data";
import { createThumbnailCache } from "@/project-canvas/canvas-thumbnail-cache";
import { createAsyncCache, createFileAccess, createSessionIds, createStatusBatcher } from "@/project-canvas/file-access";
import { someoneIsHere } from "@/project-canvas/presence";
import { layoutProjectMedia, projectMediaSummary, readProjectMedia } from "@/project-canvas/project-media-layout";

import { CanvasContextMenu } from "./canvas-context-menu";
import { CanvasToolbar } from "./canvas-toolbar";
import { CanvasViewer } from "./canvas-viewer";
import { CardEnvProvider } from "./cards/card-context";
import { ItemCard } from "./cards/item-card";
import { SectionCard } from "./cards/section-card";
import { openLink } from "./cards/link-card";
import { openInApp } from "./cards/video-card";

import "./surface.css";

import type { CanvasChanges, CanvasGesture, CanvasSession, CanvasView } from "@/project-canvas/types";
import type { CanvasColor, CanvasItem, CanvasPoint, CanvasRect, CanvasSection } from "@diffusionstudio/dapi";
import type { MediaPlace } from "@desktop/main-channels";
import type { CanvasMenuActions, MenuTarget } from "./canvas-context-menu";
import type { CardEnv, MediaPlayer } from "./cards/card-context";
import type { ViewerHandle } from "./canvas-viewer";
import type { ZoomCommand } from "./canvas-toolbar";
import type { CanvasInput, CanvasKeyAction } from "@/project-canvas/canvas-input-data";
import type { Corner } from "@/project-canvas/canvas-selection-data";
import type { Viewport } from "@/project-canvas/canvas-camera";

/** How far a press travels, in screen pixels, before it is a drag and not a click. */
const DRAG_THRESHOLD = 3;

/** How long the camera rests before previews are asked for at the new zoom and position. */
const SETTLE_MS = 140;

/** How long Space is held before the hand shows (a quicker tap plays the selected clip). */
const SPACE_HAND_DELAY = 200;

/** How long a save runs before the page says "Saving…": quick ones never show. */
const SAVING_HINT_DELAY = 700;

/** An arrow-key nudge ends as one step this long after the last press. */
const NUDGE_SETTLE_MS = 600;

/** How long pending card-fits wait to be applied together, so a drop of ten clips is one step. */
const FIT_BATCH_MS = 160;

/** Where several pasted or dropped pictures and links are offset from each other. */
const STACK_OFFSET = 32;

const isEditable = (target: EventTarget | null): boolean => {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLElement && target.isContentEditable;
};

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

type Press =
  | { kind: "pan"; pointerId: number; from: CanvasPoint; start: { x: number; y: number; zoom: number } }
  | { kind: "marquee"; pointerId: number; from: CanvasPoint; screen: CanvasPoint; base: string[]; moved: boolean; section: string | null; shift: boolean }
  | { kind: "move"; pointerId: number; screen: CanvasPoint; ids: string[]; collapse: string | null; label: string; gesture: CanvasGesture | null }
  | { kind: "resize"; pointerId: number; screen: CanvasPoint; id: string; corner: Corner; gesture: CanvasGesture | null }
  | { kind: "section"; pointerId: number; from: CanvasPoint };

export function CanvasSurface(props: { session: CanvasSession; view: CanvasView; onAsk?: () => void }) {
  const session = untrack(() => props.session);
  const view = untrack(() => props.view);
  const mac = isMac();
  let root!: HTMLDivElement;
  let picker!: HTMLInputElement;

  // -------------------------------------------------------------------------
  // Size, camera, and what is on screen.

  const [size, setSize] = createSignal<Viewport>({ width: 0, height: 0 });
  const [settled, setSettled] = createSignal(view.camera());
  const [moving, setMoving] = createSignal(false);
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let wheelTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(view.camera, (camera) => {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => setSettled(camera), SETTLE_MS);
    }),
  );
  const visible = createMemo(() => grownRect(visibleRect(settled(), size()), 0.5));
  const grid = () => gridFor(view.camera());

  const center = (): CanvasPoint => screenToWorld(view.camera(), size().width / 2, size().height / 2);
  const localPoint = (event: { clientX: number; clientY: number }): CanvasPoint => {
    const box = root.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const worldPoint = (event: { clientX: number; clientY: number }): CanvasPoint => {
    const local = localPoint(event);
    return screenToWorld(view.camera(), local.x, local.y);
  };

  const fitTo = (rect: CanvasRect | null) => {
    if (!rect) return;
    const camera = fitRect(rect, size());
    if (camera) view.setCamera(camera);
  };
  const fitAll = () => fitTo(selectionBounds(session.canvas(), session.canvas().items.map((item) => item.id)));
  const fitSelection = () => fitTo(selectionBounds(session.canvas(), view.selection()));
  const zoom = (command: ZoomCommand) => {
    if (command === "in" || command === "out") view.setCamera(zoomStep(view.camera(), size(), command === "in" ? 1 : -1));
    else if (command === "reset") view.setCamera(zoomTo(view.camera(), size(), 1));
    else if (command === "fit") fitAll();
    else fitSelection();
  };

  // A canvas opening for the first time (the camera never moved) frames what is on it.
  let framed = false;
  createEffect(() => {
    if (framed || session.state().status === "loading" || !size().width) return;
    framed = true;
    const camera = untrack(view.camera);
    if (camera.x === 0 && camera.y === 0 && camera.zoom === 1 && session.canvas().items.length) untrack(fitAll);
  });

  // -------------------------------------------------------------------------
  // File access, previews, statuses, probes.

  const [places, setPlaces] = createSignal<MediaPlace[] | null>(null);
  const seenSetting = settings.define<string[]>("mediaBrowser.permissionNotes", []);
  const [seen, setSeen] = createSignal<string[]>(seenSetting.value);
  const access = createFileAccess(() => ({ places: places(), seen: seen() }));
  // Opened by someone (the Canvas tab, a project in the sidebar): that press
  // was the first input, even though it landed outside the board.
  if (someoneIsHere()) access.activate();
  // What the canvas held when it loaded is restored; items that arrive after
  // (an agent's, a drop's) were just read by whoever added them.
  const sessionIds = createSessionIds();
  createEffect(() => {
    if (session.state().status === "loading") return;
    const ids = session.canvas().items.map((item) => item.id);
    if (!sessionIds.ready()) {
      sessionIds.remember(ids);
      return;
    }
    untrack(() => {
      for (const id of ids) if (sessionIds.isNew(id)) access.grant(id);
    });
  });

  const thumbnails = createThumbnailCache({
    fetch: (request) => mainBridge.call(MAIN_CHANNELS.CANVAS_THUMBNAIL, request),
    createUrl: (blob) => URL.createObjectURL(blob),
    revokeUrl: (url) => URL.revokeObjectURL(url),
  });
  const statuses = createStatusBatcher((paths) => mainBridge.call(MAIN_CHANNELS.CANVAS_FILE_STATUS, { paths }));
  const probes = createAsyncCache((path) => mainBridge.call(MAIN_CHANNELS.MEDIA_BROWSER_PROBE, { path, request: crypto.randomUUID() }), 300);
  const players = new Map<string, MediaPlayer>();

  const resolve = (path: string) => {
    const dir = session.dir();
    const absolute = resolveItemPath(path, dir);
    return absolute.startsWith("/") ? absolute : "";
  };

  // -------------------------------------------------------------------------
  // The latest agent step glows for a moment.

  const [glow, setGlow] = createSignal<ReadonlySet<string>>(new Set());
  const glowing = createSelector<ReadonlySet<string>, string>(glow, (id, ids) => ids.has(id));
  createEffect(
    on(session.lastAgentStep, (step) => {
      if (!step) return;
      const left = AGENT_GLOW_MS - (Date.now() - step.at);
      if (left <= 0) return;
      setGlow(new Set<string>());
      const start = requestAnimationFrame(() => setGlow(new Set(step.ids)));
      const end = setTimeout(() => setGlow(new Set<string>()), left);
      onCleanup(() => {
        cancelAnimationFrame(start);
        clearTimeout(end);
      });
    }),
  );

  const single = createMemo(() => {
    const ids = presentIds(session.canvas(), view.selection());
    return ids.length === 1 ? ids[0] : null;
  });
  const isSingle = createSelector(single);

  // -------------------------------------------------------------------------
  // The viewer.

  const [viewing, setViewing] = createSignal<{ id: string; time?: number } | null>(null);
  let viewerHandle: ViewerHandle | null = null;
  const openViewer = (id: string, time?: number) => {
    access.grant(id);
    // One decoder at a time: the card's inline player goes as the viewer comes.
    view.setPlaying(null);
    setViewing({ id, time });
  };
  const closeViewer = () => {
    setViewing(null);
    root.focus({ preventScroll: true });
  };

  // -------------------------------------------------------------------------
  // Cards taking their picture's proportions (only those this page just added).

  // How each waiting card fits: alone it takes its picture's proportions at full size, one of a grid keeps inside its cell.
  const fitPending = new Map<string, "long" | "inside">();
  const fits = new Map<string, { w: number; h: number }>();
  let fitTimer: ReturnType<typeof setTimeout> | undefined;
  const takeAspect = (id: string, aspect: number) => {
    const mode = fitPending.get(id);
    if (!mode) return;
    fitPending.delete(id);
    const item = session.item(id);
    const fitted = item && fitToAspect(item, aspect, mode);
    if (!fitted) return;
    fits.set(id, fitted);
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => {
      const changes: CanvasChanges = Object.fromEntries(fits);
      fits.clear();
      if (Object.keys(changes).length) session.updateMany(changes, Object.keys(changes).length === 1 ? "Fit card to picture" : "Fit cards to pictures");
    }, FIT_BATCH_MS);
  };

  // -------------------------------------------------------------------------
  // Notes.

  const fresh = new Set<string>();
  const NOTE_SIZE = defaultSize("note");
  const addNote = (at: CanvasPoint, text = "", edit = true) => {
    const lines = text ? text.split("\n").length : 0;
    const h = text ? Math.min(480, Math.max(NOTE_SIZE.h, 40 + lines * 19 + Math.ceil(text.length / 34) * 6)) : NOTE_SIZE.h;
    const [id] = session.add([{ type: "note", text, x: Math.round(at.x), y: Math.round(at.y), w: NOTE_SIZE.w, h }], "Add note");
    view.setSelection([id]);
    if (edit) {
      fresh.add(id);
      view.setEditing(id);
    }
    return id;
  };
  const finishNote = (id: string, text: string, height: number) => {
    const item = session.item(id);
    if (view.editing() === id) view.setEditing(null);
    if (!item || item.type !== "note") return;
    const wasFresh = fresh.delete(id);
    if (wasFresh && !text.trim()) {
      session.remove([id], "Remove empty note");
      return;
    }
    const changes: { text?: string; h?: number } = {};
    if (text !== item.text) changes.text = text;
    if (height > item.h) changes.h = Math.round(height);
    if (Object.keys(changes).length) session.update(id, changes, "Edit note");
  };

  // -------------------------------------------------------------------------
  // Opening, playing, removing.

  const openItem = (item: CanvasItem) => {
    access.grant(item.id);
    switch (item.type) {
      case "note":
      case "section":
        view.setSelection([item.id]);
        view.setEditing(item.id);
        return;
      case "link":
        void openLink(item.url);
        return;
      case "file": {
        if (isBriefItem(item, session.dir())) {
          view.setEditing(item.id);
          return;
        }
        const path = resolve(item.path);
        if (!path) return;
        if (item.kind === "video" || item.kind === "audio") openViewer(item.id);
        else if (item.kind === "folder") void mainBridge.call(MAIN_CHANNELS.APP_SHOW_IN_FOLDER, { path }).catch(() => {});
        else void openInApp(path);
      }
    }
  };

  const reveal = (item: CanvasItem) => {
    const stored = item.type === "file" ? item.path : item.type === "link" ? item.file : undefined;
    const path = stored ? resolve(stored) : "";
    if (path) void mainBridge.call(MAIN_CHANNELS.APP_SHOW_IN_FOLDER, { path }).catch(() => {});
  };

  /** Space's tap: plays or pauses the card playing, else the selected clip. */
  const togglePlayback = () => {
    const playing = view.playing();
    if (playing && session.item(playing.id) && players.has(playing.id)) {
      players.get(playing.id)!.toggle();
      return;
    }
    const target = presentIds(session.canvas(), view.selection())
      .map((id) => session.item(id))
      .find((item) => item?.type === "file" && (item.kind === "video" || item.kind === "audio"));
    if (!target || target.type !== "file") return;
    access.grant(target.id);
    view.setPlaying({ id: target.id, time: playRange(target).start });
  };

  const removeItems = (ids: readonly string[]) => {
    if (!ids.length) return;
    const noun = ids.length === 1 ? itemNoun(session.item(ids[0])) : "items";
    session.remove(ids, ids.length === 1 ? `Remove ${noun} from canvas` : `Remove ${ids.length} ${noun} from canvas`);
    if (view.playing() && ids.includes(view.playing()!.id)) view.setPlaying(null);
    view.setSelection([]);
  };

  const duplicate = (ids: readonly string[]) => {
    const copies = duplicateItems(session.canvas(), ids);
    if (!copies.length) return;
    const made = session.add(copies, copies.length === 1 ? "Duplicate" : `Duplicate ${copies.length} items`);
    for (const id of made) access.grant(id);
    view.setSelection(made);
  };

  const setColor = (items: CanvasItem[], color: CanvasColor) => {
    const changes: CanvasChanges = Object.fromEntries(items.map((item) => [item.id, { color: color === "default" ? undefined : color }]));
    if (items.length) session.updateMany(changes, "Change color");
  };

  // -------------------------------------------------------------------------
  // What comes in: files, pictures, links, text.

  const addInput = async (input: CanvasInput, at: CanvasPoint) => {
    const made: string[] = [];
    try {
      if (input.paths.length) {
        const first = defaultSize(kindOfPath(input.paths[0]));
        const ids = await session.addFiles(input.paths, { x: Math.round(at.x - first.w / 2), y: Math.round(at.y - first.h / 2) });
        for (const id of ids) {
          access.grant(id);
          fitPending.set(id, ids.length > 1 ? "inside" : "long");
        }
        made.push(...ids);
      }
      for (const [index, image] of input.images.entries()) {
        const size = defaultSize("image");
        const id = await session.addImage(image, { x: Math.round(at.x - size.w / 2 + index * STACK_OFFSET), y: Math.round(at.y - size.h / 2 + index * STACK_OFFSET) });
        access.grant(id);
        fitPending.set(id, "long");
        made.push(id);
      }
      for (const [index, url] of input.urls.entries()) {
        const size = defaultSize("link");
        const id = await session.addLink(url, { x: Math.round(at.x - size.w / 2 + index * STACK_OFFSET), y: Math.round(at.y - size.h / 2 + index * STACK_OFFSET) });
        if (id) {
          access.grant(id);
          made.push(id);
        }
      }
      if (input.text) made.push(addNote({ x: at.x - NOTE_SIZE.w / 2, y: at.y - 40 }, input.text, false));
    } catch (error) {
      toast.error("Could not add that to the canvas", { description: error instanceof Error ? error.message : String(error) });
    }
    if (made.length) view.setSelection(made);
  };

  // Where the pointer last was over the surface (client pixels), for a paste: kept raw so a move costs no layout.
  let lastPointer: { clientX: number; clientY: number } | null = null;
  const pastePoint = () => (lastPointer ? worldPoint(lastPointer) : center());

  const pasteFromMenu = async (at: CanvasPoint) => {
    const media = await readClipboardMedia();
    if (hasMedia(media)) return addInput({ paths: media.paths, images: media.images, urls: [], text: null }, at);
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // Not allowed, or the window is not focused.
    }
    const parsed = classifyText("", text);
    if (parsed.urls.length || parsed.text) await addInput({ paths: [], images: [], ...parsed }, at);
  };

  const addPickedFiles = (files: File[]) => {
    const paths = files.map((file) => window.desktop?.getPathForFile(file) || "").filter(Boolean);
    if (paths.length) void addInput({ paths, images: [], urls: [], text: null }, center());
    else {
      const images = files.filter((file) => file.type.startsWith("image/"));
      if (images.length) void addInput({ paths: [], images, urls: [], text: null }, center());
    }
  };

  const addLink = async (url: string) => {
    if (!isSafeWebUrl(url)) return false;
    const id = await session.addLink(url, (() => {
      const size = defaultSize("link");
      const at = center();
      return { x: Math.round(at.x - size.w / 2), y: Math.round(at.y - size.h / 2) };
    })());
    if (!id) return false;
    access.grant(id);
    view.setSelection([id]);
    return true;
  };

  const briefOffered = () => session.brief().exists && !session.canvas().items.some((item) => isBriefItem(item, session.dir()));
  const showBrief = () => {
    const [id] = session.add([briefCardItem(session.canvas())], "Show brief");
    view.setSelection([id]);
    const item = session.item(id);
    if (item) fitTo(item);
  };

  const startWithSections = () => {
    const ids = session.add(starterSections({ x: 0, y: 0 }), "Add starter sections");
    view.setSelection([]);
    fitTo(selectionBounds(session.canvas(), ids));
  };

  // -------------------------------------------------------------------------
  // Pointer gestures.

  const [marquee, setMarquee] = createSignal<CanvasRect | null>(null);
  const [drawing, setDrawing] = createSignal<CanvasRect | null>(null);
  const [panning, setPanning] = createSignal(false);
  const [spaceHand, setSpaceHand] = createSignal(false);
  let press: Press | null = null;
  let space: { camera: { x: number; y: number; zoom: number }; panned: boolean; timer: ReturnType<typeof setTimeout> } | null = null;

  const focusSurface = () => {
    if (document.activeElement !== root && !isEditable(document.activeElement)) root.focus({ preventScroll: true });
  };

  const startPan = (event: PointerEvent) => {
    press = { kind: "pan", pointerId: event.pointerId, from: { x: event.clientX, y: event.clientY }, start: view.camera() };
    if (space) space.panned = true;
    setPanning(true);
    setMoving(true);
    listen();
  };

  const handlePointerDown = (event: PointerEvent) => {
    access.activate();
    refreshSeen();
    const target = event.target as Element;
    if (target.closest("[data-canvas-chrome]")) return;
    if (event.button === 1) {
      // Middle-click would otherwise start autoscroll on some platforms.
      event.preventDefault();
      focusSurface();
      startPan(event);
      return;
    }
    if (event.button !== 0 || press) return;
    if (isEditable(target)) return;
    focusSurface();
    if (space || view.tool() === "hand") {
      startPan(event);
      return;
    }

    const point = worldPoint(event);
    if (view.tool() === "note") {
      // The press's own focus change would land on the surface and end the typing the note starts.
      event.preventDefault();
      addNote({ x: point.x - NOTE_SIZE.w / 2, y: point.y - 24 });
      view.setTool("select");
      return;
    }
    if (view.tool() === "section") {
      press = { kind: "section", pointerId: event.pointerId, from: point };
      setDrawing(drawnSectionRect(point, point));
      listen();
      return;
    }

    const card = target.closest<HTMLElement>("[data-canvas-item]");
    const id = card?.dataset.canvasItem;
    if (id) access.grant(id);
    const corner = target.closest<HTMLElement>("[data-resize]")?.dataset.resize as Corner | undefined;
    if (id && corner) {
      view.setSelection([id]);
      press = { kind: "resize", pointerId: event.pointerId, screen: { x: event.clientX, y: event.clientY }, id, corner, gesture: null };
      listen();
      return;
    }
    if (target.closest("[data-canvas-interactive]")) {
      if (id && !view.isSelected(id)) view.setSelection([id]);
      return;
    }
    if (id) {
      const { next, collapse } = pressSelection(view.selection(), id, event.shiftKey);
      view.setSelection(next);
      if (!next.includes(id)) return;
      const ids = carriedIds(session.canvas(), presentIds(session.canvas(), new Set(next)));
      const label = countLabel("Move", ids.length, itemNoun(session.item(id)));
      press = { kind: "move", pointerId: event.pointerId, screen: { x: event.clientX, y: event.clientY }, ids, collapse: collapse ? id : null, label, gesture: null };
      listen();
      return;
    }

    // The empty canvas, or a section's body: a marquee, or a click that picks the section.
    const base = event.shiftKey ? presentIds(session.canvas(), view.selection()) : [];
    if (!event.shiftKey) view.setSelection([]);
    if (view.editing()) view.setEditing(null);
    press = { kind: "marquee", pointerId: event.pointerId, from: point, screen: { x: event.clientX, y: event.clientY }, base, moved: false, section: sectionAt(session.canvas(), point), shift: event.shiftKey };
    listen();
  };

  const handlePointerMove = (event: PointerEvent) => {
    lastPointer = { clientX: event.clientX, clientY: event.clientY };
    if (!press || event.pointerId !== press.pointerId) return;
    const current = press;
    const far = (from: CanvasPoint) => Math.hypot(event.clientX - from.x, event.clientY - from.y) >= DRAG_THRESHOLD;
    const zoomNow = view.camera().zoom;
    switch (current.kind) {
      case "pan":
        view.setCamera(dragPan(current.start, current.from, { x: event.clientX, y: event.clientY }));
        return;
      case "marquee": {
        if (!current.moved && !far(current.screen)) return;
        current.moved = true;
        const rect = rectFromPoints(current.from, worldPoint(event));
        setMarquee(rect);
        view.setSelection(new Set([...current.base, ...marqueeHits(session.canvas().items, rect)]));
        return;
      }
      case "move": {
        if (!current.gesture) {
          if (!far(current.screen)) return;
          current.gesture = session.beginGesture(current.label);
          setMoving(true);
        }
        const dx = (event.clientX - current.screen.x) / zoomNow;
        const dy = (event.clientY - current.screen.y) / zoomNow;
        current.gesture.update((start) => moveChanges(start, current.ids, dx, dy));
        return;
      }
      case "resize": {
        if (!current.gesture) {
          if (!far(current.screen)) return;
          const noun = itemNoun(session.item(current.id));
          current.gesture = session.beginGesture(`Resize ${noun}`);
          setMoving(true);
        }
        const dx = (event.clientX - current.screen.x) / zoomNow;
        const dy = (event.clientY - current.screen.y) / zoomNow;
        current.gesture.update((start) => {
          const item = start.items.find((candidate) => candidate.id === current.id);
          return item ? resizeChanges(item, current.corner, dx, dy) : {};
        });
        return;
      }
      case "section":
        setDrawing(drawnSectionRect(current.from, worldPoint(event)));
        return;
    }
  };

  const finishPress = (event: PointerEvent, cancelled: boolean) => {
    if (!press || event.pointerId !== press.pointerId) return;
    const current = press;
    press = null;
    unlisten();
    setMoving(false);
    switch (current.kind) {
      case "pan":
        setPanning(false);
        return;
      case "marquee":
        setMarquee(null);
        if (!current.moved && !cancelled && current.section) {
          const { next } = pressSelection(new Set(current.base), current.section, current.shift);
          view.setSelection(next);
        }
        return;
      case "move":
        if (current.gesture) {
          if (cancelled) current.gesture.cancel();
          else current.gesture.commit();
        } else if (current.collapse && !cancelled) view.setSelection([current.collapse]);
        return;
      case "resize":
        if (cancelled) current.gesture?.cancel();
        else current.gesture?.commit();
        return;
      case "section": {
        setDrawing(null);
        if (cancelled) return;
        const rect = drawnSectionRect(current.from, worldPoint(event));
        const [id] = session.add([{ type: "section", title: "", ...rect }], "Add section");
        view.setTool("select");
        view.setSelection([id]);
        view.setEditing(id);
        return;
      }
    }
  };

  const handlePointerUp = (event: PointerEvent) => finishPress(event, false);
  const handlePointerCancel = (event: PointerEvent) => finishPress(event, true);

  /** Cancels whatever press is under way (Esc, the window losing focus). */
  const cancelPress = () => {
    if (!press) return;
    finishPress({ pointerId: press.pointerId, clientX: 0, clientY: 0 } as PointerEvent, true);
  };

  const listen = () => {
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
  };
  const unlisten = () => {
    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointerup", handlePointerUp);
    window.removeEventListener("pointercancel", handlePointerCancel);
  };

  const handleHover = (event: PointerEvent) => {
    if (press) return;
    lastPointer = { clientX: event.clientX, clientY: event.clientY };
    access.activate();
  };

  const handleDoubleClick = (event: MouseEvent) => {
    const target = event.target as Element;
    if (target.closest("[data-canvas-chrome], [data-canvas-interactive]") || isEditable(target) || view.tool() !== "select") return;
    const id = target.closest<HTMLElement>("[data-canvas-item]")?.dataset.canvasItem;
    const item = id ? session.item(id) : undefined;
    if (item) {
      // A section's body lets clicks through: only its title strip reaches here.
      openItem(item);
      return;
    }
    const point = worldPoint(event);
    addNote({ x: point.x - NOTE_SIZE.w / 2, y: point.y - 24 });
  };

  const handleWheel = (event: WheelEvent) => {
    const target = event.target as Element;
    if (target.closest("[data-canvas-chrome]")) {
      // Over the viewer or the toolbar: no canvas move, and no page zoom either.
      if (event.ctrlKey || event.metaKey) event.preventDefault();
      return;
    }
    if (!event.ctrlKey && !event.metaKey) {
      // A brief or a note editor that scrolls takes the wheel while it can.
      const scroller = target.closest<HTMLElement>("[data-canvas-scroll]");
      if (scroller && scroller.scrollHeight > scroller.clientHeight) {
        const down = event.deltaY > 0;
        const room = down ? scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1 : scroller.scrollTop > 0;
        if (room) return;
      }
    }
    event.preventDefault();
    access.activate();
    view.setCamera(applyWheel(view.camera(), event, localPoint(event)));
    setMoving(true);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => {
      if (!press) setMoving(false);
    }, SETTLE_MS);
  };

  // -------------------------------------------------------------------------
  // Keys.

  let nudge: { gesture: CanvasGesture; ids: string[]; dx: number; dy: number; timer: ReturnType<typeof setTimeout> } | null = null;
  const endNudge = () => {
    if (!nudge) return;
    clearTimeout(nudge.timer);
    nudge.gesture.commit();
    nudge = null;
  };
  const nudgeBy = (dx: number, dy: number) => {
    if (!nudge) {
      const ids = carriedIds(session.canvas(), presentIds(session.canvas(), view.selection()));
      if (!ids.length) return;
      nudge = { gesture: session.beginGesture(countLabel("Nudge", ids.length, itemNoun(session.item(ids[0])))), ids, dx: 0, dy: 0, timer: setTimeout(endNudge, NUDGE_SETTLE_MS) };
    }
    const current = nudge;
    current.dx += dx;
    current.dy += dy;
    current.gesture.update((start) => moveChanges(start, current.ids, current.dx, current.dy));
    clearTimeout(current.timer);
    current.timer = setTimeout(endNudge, NUDGE_SETTLE_MS);
  };

  const run = (action: CanvasKeyAction) => {
    switch (action.type) {
      case "undo":
        endNudge();
        return session.undo();
      case "redo":
        endNudge();
        return session.redo();
      case "zoom-in": return zoom("in");
      case "zoom-out": return zoom("out");
      case "zoom-reset": return zoom("reset");
      case "fit": return zoom("fit");
      case "fit-selection": return zoom("fit-selection");
      case "select-all": return view.setSelection(session.canvas().items.map((item) => item.id));
      case "escape":
        if (press) return cancelPress();
        if (view.tool() !== "select") return view.setTool("select");
        if (view.editing()) return view.setEditing(null);
        return view.setSelection([]);
      case "remove": return removeItems(presentIds(session.canvas(), view.selection()));
      case "duplicate": return duplicate(presentIds(session.canvas(), view.selection()));
      case "nudge": return nudgeBy(action.dx, action.dy);
      case "tool": return view.setTool(action.tool);
      case "open": {
        const id = single();
        const item = id ? session.item(id) : undefined;
        if (item) openItem(item);
        return;
      }
      case "swallow": return;
    }
  };

  // Whether the last press anywhere in the window was on the surface; the
  // page opens with the keys its own.
  let pressedOnSurface = true;
  const notePress = (event: PointerEvent) => {
    pressedOnSurface = event.target instanceof Node && root.contains(event.target);
  };
  const ownsFocus = (target: EventTarget | null) =>
    keyOnCanvas(target instanceof Node && root.contains(target) ? "surface" : target === document.body || target === document.documentElement ? "page" : "elsewhere", pressedOnSurface);

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const editable = isEditable(event.target);
    if (viewing() && !editable && viewerHandle?.key(event)) {
      event.preventDefault();
      return;
    }
    const action = canvasKeyAction(event, mac);
    const decision = keyDecision(action, { editable, onCanvas: ownsFocus(event.target), viewerOpen: !!viewing() });
    if (decision.prevent) event.preventDefault();
    if (editable) return;

    if ((event.key === " " || event.code === "Space") && ownsFocus(event.target)) {
      // Kept from whichever toolbar button has the focus, which Space would press.
      event.preventDefault();
      if (event.repeat || space || event.metaKey || event.ctrlKey || event.altKey) return;
      access.activate();
      space = { camera: view.camera(), panned: false, timer: setTimeout(() => setSpaceHand(true), SPACE_HAND_DELAY) };
      return;
    }
    if (!action || !decision.act) return;
    access.activate();
    run(action);
  };

  const endSpace = () => {
    if (!space) return null;
    const ended = space;
    clearTimeout(ended.timer);
    space = null;
    setSpaceHand(false);
    return ended;
  };

  const handleKeyUp = (event: KeyboardEvent) => {
    if (event.key === " " || event.code === "Space") {
      const ended = endSpace();
      // A tap that left the view where it was plays; a hold that panned does not.
      if (ended && !ended.panned && sameCamera(ended.camera, view.camera()) && !isEditable(event.target)) togglePlayback();
      return;
    }
    if (event.key.startsWith("Arrow") && nudge) endNudge();
  };

  const handleBlur = () => {
    // Key-up never arrives when focus leaves mid-hold (⌘-tab, devtools).
    endSpace();
    endNudge();
    cancelPress();
  };

  const handlePaste = (event: ClipboardEvent) => {
    if (event.defaultPrevented || isEditable(event.target) || !ownsFocus(event.target) || viewing()) return;
    const media = pastedMedia(event);
    let input: CanvasInput;
    if (hasMedia(media)) input = { paths: media.paths, images: media.images, urls: [], text: null };
    else {
      const data = event.clipboardData;
      input = { paths: [], images: [], ...classifyText(data?.getData("text/uri-list") ?? "", data?.getData("text/plain") ?? "") };
    }
    if (isEmptyInput(input)) return;
    event.preventDefault();
    access.activate();
    void addInput(input, pastePoint());
  };

  // -------------------------------------------------------------------------
  // Drops.

  const [dropping, setDropping] = createSignal(false);
  let dragDepth = 0;
  const handleDragEnter = (event: DragEvent) => {
    if (!acceptsDrag(event.dataTransfer?.types ?? [])) return;
    event.preventDefault();
    dragDepth++;
    setDropping(true);
  };
  const handleDragOver = (event: DragEvent) => {
    if (!acceptsDrag(event.dataTransfer?.types ?? [])) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };
  const handleDragLeave = () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) setDropping(false);
  };
  const handleDrop = (event: DragEvent) => {
    dragDepth = 0;
    setDropping(false);
    const transfer = event.dataTransfer;
    if (!transfer || !acceptsDrag(transfer.types)) return;
    event.preventDefault();
    event.stopPropagation();
    access.activate();
    // Read now: the transfer empties once the event is over.
    const entries = Array.from(transfer.items ?? [])
      .filter((item) => item.kind === "file")
      .map((item) => item.webkitGetAsEntry?.() ?? null);
    const input = classifyTransfer(transfer, (file) => window.desktop?.getPathForFile(file), (index) => !!entries[index]?.isDirectory);
    if (!isEmptyInput(input)) void addInput(input, worldPoint(event));
  };
  // A drop anywhere else on the page must not open the file, or navigate to the link, in the window.
  const preventPageDrop = (event: DragEvent) => event.preventDefault();

  // -------------------------------------------------------------------------
  // Mount: listeners, the size, the places, the history menu.

  const refreshSeen = () => {
    const value = seenSetting.value;
    if (JSON.stringify(value) !== JSON.stringify(seen())) setSeen(value);
  };

  onMount(() => {
    const observer = new ResizeObserver(([entry]) => {
      const box = entry.contentRect;
      setSize({ width: box.width, height: box.height });
    });
    observer.observe(root);
    root.addEventListener("wheel", handleWheel, { passive: false });
    // Capture: a panel that stops its presses still moves the keys away from the canvas.
    window.addEventListener("pointerdown", notePress, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("paste", handlePaste);
    document.addEventListener("dragover", preventPageDrop);
    document.addEventListener("drop", preventPageDrop);
    const offHistory = mainBridge.handle(MAIN_CHANNELS.EDITOR_HISTORY, ({ direction }) => {
      endNudge();
      if (direction === "undo") session.undo();
      else session.redo();
    });

    if (window.desktop) {
      mainBridge
        .call(MAIN_CHANNELS.MEDIA_BROWSER_PLACES, undefined)
        .then((list) => setPlaces(list))
        .catch(() => {});
    }

    onCleanup(() => {
      observer.disconnect();
      root.removeEventListener("wheel", handleWheel);
      window.removeEventListener("pointerdown", notePress, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("paste", handlePaste);
      document.removeEventListener("dragover", preventPageDrop);
      document.removeEventListener("drop", preventPageDrop);
      offHistory();
      // The session can outlive the surface (the Canvas over the editor
      // closing mid-drag): a drag keeps where it got to, as its own step,
      // rather than staying open in it and holding back the agent's edits.
      if (press?.kind === "move" || press?.kind === "resize") press.gesture?.commit();
      cancelPress();
      unlisten();
      endSpace();
      endNudge();
      clearTimeout(settleTimer);
      clearTimeout(wheelTimer);
      clearTimeout(fitTimer);
      thumbnails.clear();
    });
  });

  // -------------------------------------------------------------------------
  // The right-click menu.

  const [menuTarget, setMenuTarget] = createSignal<MenuTarget | null>(null);
  const handleContextMenu = (event: MouseEvent) => {
    const target = event.target as Element;
    if (target.closest("[data-canvas-chrome]") || isEditable(target)) {
      // No canvas menu over the toolbar, the viewer or a text field.
      event.preventDefault();
      return;
    }
    access.activate();
    const id = target.closest<HTMLElement>("[data-canvas-item]")?.dataset.canvasItem;
    if (id && session.item(id)) {
      access.grant(id);
      if (!view.isSelected(id)) view.setSelection([id]);
      const items = presentIds(session.canvas(), view.selection())
        .map((selected) => session.item(selected))
        .filter((item): item is CanvasItem => !!item);
      setMenuTarget({ kind: "items", items });
      return;
    }
    view.setSelection([]);
    setMenuTarget({ kind: "canvas", point: worldPoint(event) });
  };

  // Typing starts once the menu has closed: while it is open it keeps the focus to itself.
  let editAfterClose: string | null = null;
  const editAfterMenu = (id: string) => {
    editAfterClose = id;
  };
  // "Ask the agent" waits for the menu to close too, or its focus handback
  // would take the cursor from the chat back to the canvas.
  let askAfterClose = false;
  const menuClosed = () => {
    const id = editAfterClose;
    editAfterClose = null;
    if (askAfterClose) {
      askAfterClose = false;
      props.onAsk?.();
    } else if (id && session.item(id)) view.setEditing(id);
    else root.focus({ preventScroll: true });
  };
  const menuActions: CanvasMenuActions = {
    newNote: (point) => {
      const id = addNote({ x: point.x - NOTE_SIZE.w / 2, y: point.y - 24 }, "", false);
      fresh.add(id);
      editAfterMenu(id);
    },
    newSection: (point) => {
      const size = defaultSize("section");
      const [id] = session.add([{ type: "section", title: "", x: Math.round(point.x), y: Math.round(point.y), ...size }], "Add section");
      view.setSelection([id]);
      editAfterMenu(id);
    },
    paste: (point) => void pasteFromMenu(point),
    addFiles: () => picker.click(),
    fit: fitAll,
    open: (item) => {
      if (item.type === "note" || item.type === "section" || isBriefItem(item, session.dir())) {
        view.setSelection([item.id]);
        editAfterMenu(item.id);
      } else openItem(item);
    },
    reveal,
    setColor,
    duplicate: (items) => duplicate(items.map((item) => item.id)),
    bringToFront: (items) => session.bringToFront(items.map((item) => item.id), items.length === 1 ? "Bring to front" : `Bring ${items.length} items to front`),
    remove: (items) => removeItems(items.map((item) => item.id)),
    ...(props.onAsk ? {
      ask: (items: CanvasItem[]) => {
        view.setSelection(items.map((item) => item.id));
        askAfterClose = true;
      },
    } : {}),
  };

  // -------------------------------------------------------------------------
  // Status: saving, linking, a canvas.json that cannot be read.

  const [savingShown, setSavingShown] = createSignal(false);
  // Not the Brief's typing, which saving() counts too: it is not being saved while someone types.
  const writing = () => (session.writing ? session.writing() : session.saving());
  createEffect(
    on(writing, (saving) => {
      if (!saving) {
        setSavingShown(false);
        return;
      }
      const timer = setTimeout(() => setSavingShown(true), SAVING_HINT_DELAY);
      onCleanup(() => clearTimeout(timer));
    }),
  );
  const broken = () => {
    const state = session.state();
    return state.status === "broken" ? state.error : null;
  };
  // Keep my canvas wipes what the file holds, so it is offered only with a
  // canvas to keep (never the empty one a page that could not read the file
  // starts as) and asked once more before it writes.
  const canKeep = () => (session.canKeepCanvas ? session.canKeepCanvas() : true);
  const [confirmingKeep, setConfirmingKeep] = createSignal(false);
  createEffect(on(broken, () => setConfirmingKeep(false)));
  const resolveBroken = async (choice: "reload" | "keep") => {
    setConfirmingKeep(false);
    try {
      if (choice === "reload") await session.reloadFromDisk();
      else await session.overwriteDisk();
    } catch (error) {
      toast.error(choice === "reload" ? "Could not read canvas.json" : "Could not write canvas.json", { description: error instanceof Error ? error.message : String(error) });
    }
  };

  // -------------------------------------------------------------------------

  const sections = createMemo(() => session.canvas().items.filter((item): item is CanvasSection => item.type === "section"));
  const cards = createMemo(() => session.canvas().items.filter((item) => item.type !== "section"));
  const empty = () => session.state().status !== "loading" && session.canvas().items.length === 0;

  // A project made before the Canvas opens on an empty board with its
  // library already full, so the empty state offers to lay that library
  // out. assets.yml is read once per folder, only while the board is empty,
  // and the media files themselves are not touched until there are cards.
  const [manifest, setManifest] = createSignal<{ dir: string; data: unknown } | null>(null);
  let manifestRead: string | null = null;
  createEffect(() => {
    const dir = session.dir();
    if (!empty() || !dir || manifestRead === dir || !window.desktop) return;
    manifestRead = dir;
    mainBridge
      .call(MAIN_CHANNELS.PROJECTS_MANIFEST_READ, { dir })
      .then((data) => setManifest({ dir, data }))
      .catch(() => {});
  });
  const projectMedia = createMemo(() => {
    const read = manifest();
    return read && read.dir === session.dir() ? readProjectMedia(read.data, read.dir) : null;
  });
  const mediaSummary = () => {
    const media = projectMedia();
    return media ? projectMediaSummary(media, session.brief().exists) : null;
  };
  const layOutMedia = () => {
    const media = projectMedia();
    const items = media ? layoutProjectMedia(media, { brief: session.brief().exists, origin: { x: 0, y: 0 } }) : [];
    if (!items.length) return;
    const ids = session.add(items, "Lay out project media");
    view.setSelection([]);
    fitTo(selectionBounds(session.canvas(), ids));
  };

  const env: CardEnv = {
    session,
    view,
    thumbnails,
    statuses,
    probes,
    access,
    resolve,
    settledZoom: () => settled().zoom,
    onScreen: (rect) => rectsOverlap(visible(), rect),
    glowing,
    isSingle,
    viewing: () => viewing()?.id ?? null,
    openViewer,
    openItem,
    players,
    takeAspect,
    finishNote,
  };

  /** Where a canvas rect is on screen, as a style; hidden for none. */
  const screenBox = (rect: CanvasRect | null) => {
    if (!rect) return { display: "none" };
    const camera = view.camera();
    return { left: `${rect.x * camera.zoom + camera.x}px`, top: `${rect.y * camera.zoom + camera.y}px`, width: `${rect.w * camera.zoom}px`, height: `${rect.h * camera.zoom}px` };
  };

  const cursorClass = () => (panning() ? "is-panning" : spaceHand() || view.tool() === "hand" ? "is-hand" : view.tool() === "note" || view.tool() === "section" ? "is-placing" : "");

  return (
    <CardEnvProvider value={env}>
      <CanvasContextMenu target={menuTarget} onContextMenu={handleContextMenu} actions={menuActions} canPaste={() => true} onClosed={menuClosed}>
        <div
          ref={root}
          class={`cutroom-plan cutroom-project-canvas ${cursorClass()}`}
          tabIndex={-1}
          aria-label="Canvas"
          data-items={session.canvas().items.length}
          data-zoom={view.camera().zoom}
          style={{ "background-size": `${grid().spacing}px ${grid().spacing}px`, "background-position": `${grid().x - grid().spacing / 2}px ${grid().y - grid().spacing / 2}px` }}
          onPointerDown={handlePointerDown}
          onPointerMove={handleHover}
          onDblClick={handleDoubleClick}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <div
            class="cutroom-plan-world"
            classList={{ "is-moving": moving() }}
            style={{ transform: `translate(${view.camera().x}px, ${view.camera().y}px) scale(${view.camera().zoom})`, "--z": String(view.camera().zoom) }}
          >
            <div class="cutroom-plan-layer">
              <For each={sections()}>{(item) => <SectionCard item={item} />}</For>
            </div>
            <div class="cutroom-plan-layer">
              <For each={cards()}>{(item) => <ItemCard item={item} />}</For>
            </div>
          </div>

          {/* Always there, hidden when idle: a marquee changes every move and ends at any moment. */}
          <div class="cutroom-plan-marquee" style={screenBox(marquee())} />
          <div class="cutroom-plan-drawing" style={screenBox(drawing())} />

          <Show when={empty()}>
            <div class="cutroom-plan-empty" data-canvas-chrome>
              <h2>Plan this video</h2>
              <p>Drop footage, pictures, documents or web links here, paste anything, or double-click to write a note. The agent sees everything you put on the canvas.</p>
              <Show when={mediaSummary()}>
                {(summary) => (
                  <button type="button" class="is-primary" onClick={layOutMedia}>
                    Lay out this project's media <span>{summary()}</span>
                  </button>
                )}
              </Show>
              <button type="button" onClick={startWithSections}>
                Start with sections <span>Footage · Inspiration · Notes · Script</span>
              </button>
            </div>
          </Show>

          <Show when={dropping()}>
            <div class="cutroom-plan-drop">Drop to add to the canvas. Files stay where they are.</div>
          </Show>

          <div class="cutroom-plan-pills" data-canvas-chrome>
            <Show when={broken()}>
              {(error) => (
                <div class="cutroom-plan-pill is-error" role="alert" title={error()}>
                  <Show
                    when={confirmingKeep() && canKeep()}
                    fallback={
                      <>
                        <span>canvas.json has an error</span>
                        <button type="button" onClick={() => void resolveBroken("reload")}>Reload file</button>
                        <Show when={canKeep()}>
                          <button type="button" onClick={() => setConfirmingKeep(true)}>Keep my canvas (overwrite)</button>
                        </Show>
                      </>
                    }
                  >
                    <span>Write the canvas shown over canvas.json? What the file holds now is lost.</span>
                    <button type="button" onClick={() => void resolveBroken("keep")}>Overwrite</button>
                    <button type="button" onClick={() => setConfirmingKeep(false)}>Cancel</button>
                  </Show>
                </div>
              )}
            </Show>
            <Show when={!broken() && session.saveError?.()}>
              {(error) => (
                <div class="cutroom-plan-pill is-error" role="status" title={error()}>
                  <span>{error()}</span>
                </div>
              )}
            </Show>
            <Show when={session.importing()}>
              {(importing) => (
                <div class="cutroom-plan-pill">
                  <i class="cutroom-plan-pill-dot" />
                  {importing().count === 1 ? "Linking 1 clip…" : `Linking ${importing().count} clips…`}
                </div>
              )}
            </Show>
            <Show when={savingShown() && !broken()}>
              <div class="cutroom-plan-pill">
                <i class="cutroom-plan-pill-dot" />
                Saving…
              </div>
            </Show>
          </div>

          <CanvasToolbar
            view={view}
            onZoom={zoom}
            onAddFiles={addPickedFiles}
            onAddLink={addLink}
            showBrief={briefOffered()}
            onShowBrief={showBrief}
            hasSelection={presentIds(session.canvas(), view.selection()).length > 0}
          />
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              if (files.length) addPickedFiles(files);
            }}
          />

          {/* Keyed: each opening is a viewer of its own, which never reads a closed one's state. */}
          <Show when={viewing()} keyed>
            {(open) => (
              <CanvasViewer
                id={open.id}
                time={open.time}
                onClose={closeViewer}
                register={(handle) => {
                  viewerHandle = handle;
                }}
              />
            )}
          </Show>
        </div>
      </CanvasContextMenu>
    </CardEnvProvider>
  );
}
