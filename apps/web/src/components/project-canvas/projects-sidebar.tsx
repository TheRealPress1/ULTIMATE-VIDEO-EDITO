/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The projects sidebar on Home and on a project's Canvas: the app's mark
// (the top bar's while the sidebar is in view) and, on a Canvas, the
// button that hides it, a filter, the Projects heading with New project
// and New folder, the folders (the dashboard's collections) with
// their projects, then the rest. It lists the app's records and reads no
// project folder, so the app opens without a permission prompt; a folder is
// looked at only when its project is opened. What it lists and in which
// order is projects-sidebar-data.ts.

import { For, Show, createEffect, createMemo, createResource, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { useLocation, useNavigate } from "@solidjs/router";
import { toast } from "somoto";

import "./shell.css";

import { DeleteProjectDialog } from "@/components/dashboard/delete-project-dialog";
import { MoveToMenu } from "@/components/dashboard/project-card";
import { createNewProject, createProjectList, openProjectFromList } from "@/components/dashboard/shared";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuPortal,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { BrandButton } from "@/components/top-bar/brand";
import { hostMark } from "@/components/top-bar/brand-host";
import { Icon } from "@/components/ui/icon";
import { useCommand } from "@/context/commands";
import { useReturnHere } from "@/hooks/use-project-route";
import { store } from "@/init";
import { track } from "@/lib/analytics";
import { revealPath } from "@/lib/shell";
import { createStoredSignal } from "@/lib/store";
import { canvasRoute, openProjectRoute, setProjectSurface, type ProjectSurface } from "@/project-canvas/surface-preference";
import {
  createCollection,
  deleteCollection,
  isWindowsDesktop,
  listCollections,
  projectKey,
  projectsRevision,
  renameCollection,
  renameProject,
  type CollectionRecord,
  type ProjectInfo,
  type ProjectRecord,
} from "@/projects";

import {
  FOLLOW_UP_MS,
  groupProjects,
  isFollowUpPress,
  isSidebarShortcut,
  projectLabel,
  readCollapsed,
  readSidebarOpen,
  shouldReclaimFocus,
  toggleCollapsed,
} from "./projects-sidebar-data";

// Whether the sidebar is open on the Canvas page (Home always shows it), and
// which folders are closed: view preferences, kept between launches.
const [sidebarOpen, setSidebarOpen] = createStoredSignal(store.define<boolean>("projectsSidebar.open", true, readSidebarOpen));
const [collapsed, setCollapsed] = createStoredSignal(store.define<string[]>("projectsSidebar.collapsed", [], readCollapsed));

// Shared by every sidebar, so a filter typed on Home is still there on the
// Canvas it opened; never stored.
const [query, setQuery] = createSignal("");

// The folder of a project just made from the sidebar: its row starts a
// rename once it shows as the open one.
const [renameOnArrival, setRenameOnArrival] = createSignal<string | null>(null);

/** A project just made elsewhere (Home's start screen) opens with its name ready to type in the sidebar. */
export const renameWhenOpened = (dir: string) => setRenameOnArrival(dir);

const SHORTCUT = ["⌥", "⌘", "S"];
const SIDEBAR_ID = "cutroom-projects-sidebar";

export const projectsSidebarOpen = sidebarOpen;

/**
 * Hides or shows the sidebar, from its button, ⌥⌘S or the palette. Its
 * button is in the sidebar while shown and in the top bar while hidden,
 * so a focused copy goes away: the focus goes on to the one now shown
 * rather than to nothing.
 */
export function toggleProjectsSidebar() {
  const active = document.activeElement;
  const fromButton = active instanceof HTMLElement && active.getAttribute("aria-controls") === SIDEBAR_ID;
  setSidebarOpen(!sidebarOpen());
  if (fromButton && active.getClientRects().length === 0) {
    [...document.querySelectorAll<HTMLElement>(`[aria-controls="${SIDEBAR_ID}"]`)].find((button) => button.getClientRects().length > 0)?.focus();
  }
}

const FOLLOW_UP_EVENTS = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"] as const;

/**
 * Swallows the rest of a double click begun on a button that went away
 * under the pointer: without it the second press lands on what slid into
 * its place, and on the canvas a double click adds a note or opens a card.
 */
function swallowFollowUp(first: MouseEvent) {
  const press = { x: first.clientX, y: first.clientY, time: first.timeStamp };
  const swallow = (event: Event) => {
    const next = event as MouseEvent;
    if (!isFollowUpPress(press, { x: next.clientX, y: next.clientY, time: next.timeStamp })) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of FOLLOW_UP_EVENTS) window.addEventListener(type, swallow, true);
  setTimeout(() => {
    for (const type of FOLLOW_UP_EVENTS) window.removeEventListener(type, swallow, true);
  }, FOLLOW_UP_MS);
}

/** A left panel: its outline, with the part the sidebar takes filled while it is shown. */
function SidebarPanelIcon(props: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
      <rect x="3.5" y="5" width="17" height="14" rx="3.25" stroke="currentColor" stroke-width="1.5" />
      <path d="M9.5 5.5v13" stroke="currentColor" stroke-width="1.5" />
      <Show when={props.open}>
        <path d="M4.25 8.25A2.5 2.5 0 0 1 6.75 5.75H9.5v12.5H6.75a2.5 2.5 0 0 1-2.5-2.5Z" fill="currentColor" opacity=".4" />
      </Show>
    </svg>
  );
}

/**
 * The button that hides and shows the sidebar on a Canvas: at the sidebar's
 * head, beside the mark, while it is shown, and in the top bar while it is
 * hidden, so there is always one in reach.
 */
export function ProjectsSidebarToggle() {
  const label = () => (sidebarOpen() ? "Hide projects" : "Show projects");
  const toggle = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const pressed = event.currentTarget;
    toggleProjectsSidebar();
    // A press of the mouse (not a key) on a copy that has now gone.
    if (event.detail > 0 && pressed.getClientRects().length === 0) swallowFollowUp(event);
  };
  return (
    <button
      type="button"
      class="cutroom-topnav-item cutroom-topnav-icon"
      aria-label={label()}
      aria-expanded={sidebarOpen()}
      aria-controls={SIDEBAR_ID}
      title={`${label()} (${SHORTCUT.join("")})`}
      onClick={toggle}
    >
      <SidebarPanelIcon open={sidebarOpen()} />
    </button>
  );
}

/**
 * The palette entry and ⌥⌘S, while the Canvas page is up. The key works
 * wherever focus is, a field included, as the other window shortcuts do:
 * captured ahead of the canvas's own keys.
 */
export function ProjectsSidebarCommands() {
  useCommand({
    id: "toggle-projects-sidebar",
    title: "Show/Hide projects",
    group: "View",
    icon: "sidebar-left",
    keywords: ["sidebar", "projects", "folders", "left", "panel", "toggle sidebar"],
    shortcut: SHORTCUT,
    run: toggleProjectsSidebar,
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (!isSidebarShortcut(event)) return;
    event.preventDefault();
    event.stopPropagation();
    toggleProjectsSidebar();
  };
  onMount(() => window.addEventListener("keydown", onKeyDown, true));
  onCleanup(() => window.removeEventListener("keydown", onKeyDown, true));
  return null;
}

type ProjectsSidebarProps = {
  /** The project whose Canvas is open: its row is highlighted. None on Home. */
  activeId?: string;
  /**
   * Renames the open project through the page's project, so its top bar
   * follows; other projects are renamed on their records.
   */
  onRenameActive?: (name: string) => Promise<void>;
  /** Whether it can be hidden (the Canvas page); Home always shows it. */
  collapsible?: boolean;
  /**
   * Opens the open project on `destination` where the page does that in
   * place: over the editor, "Open in editor" closes the Canvas, as going to
   * the editor's route from the editor would do nothing. Without it the row
   * navigates.
   */
  onOpenActive?: (destination: ProjectSurface) => void;
  /** The editor's project, whose menu the mark at the head opens; without it the mark goes Home. */
  menuProjectId?: string;
  /** False while the page it is on is out of view (the Canvas over the editor, closed): the top bar draws the mark then. */
  inView?: boolean;
};

export function ProjectsSidebar(props: ProjectsSidebarProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const returnHere = useReturnHere();
  const [projects] = createProjectList();
  const [collections] = createResource(projectsRevision, () => listCollections(), { initialValue: [] });
  const [addingFolder, setAddingFolder] = createSignal(false);
  const [pendingDelete, setPendingDelete] = createSignal<ProjectInfo[]>([]);
  let filterInput: HTMLInputElement | undefined;
  let creating = false;

  const groups = createMemo(() => groupProjects(projects() ?? [], collections(), { query: query(), collapsed: collapsed() }));
  const hidden = () => props.collapsible === true && !sidebarOpen();
  // In view, it carries the mark and the top bar leaves it out. Hidden with
  // its button it keeps it, out of sight: handed back, the mark would push
  // the bar's start along and slide the button from under the pointer onto
  // a label whose flyout opens on hover. Over the editor the mark is the
  // project menu, whose shortcuts work wherever it is mounted.
  const carries = () => props.inView !== false;
  createEffect(() => {
    if (carries()) onCleanup(hostMark());
  });

  // Opened from Home, the editor's "back to the dashboard" returns there; between
  // projects the place the first one was opened from is kept.
  const routeState = () => (location.pathname === "/" ? returnHere() : location.state);

  const open = async (record: ProjectInfo, destination?: ProjectSurface) => {
    try {
      const found = await openProjectFromList(record);
      if (!found) return;
      track("project_opened");
      navigate(openProjectRoute(projectKey(found), destination), { state: routeState() });
    } catch (e) {
      toast.error(`Could not open ${projectLabel(record)}`, { description: (e as Error).message });
    }
  };

  // A project made here starts on its Canvas, with its name ready to type.
  const create = async (collectionId?: string) => {
    if (creating) return;
    creating = true;
    try {
      const project = await createNewProject(collectionId);
      if (!project) return;
      setProjectSurface(project.id, "canvas");
      if (collectionId) setCollapsed(collapsed().filter((id) => id !== collectionId));
      setRenameOnArrival(project.dir);
      navigate(canvasRoute(projectKey(project)), { state: routeState() });
    } catch (e) {
      toast.error("Failed to create project", { description: (e as Error).message });
    } finally {
      creating = false;
    }
  };

  const addFolder = async (name: string) => {
    setAddingFolder(false);
    try {
      await createCollection(name);
    } catch (e) {
      toast.error("Failed to add folder", { description: (e as Error).message });
    }
  };

  const rename = async (record: ProjectRecord, name: string) => {
    if (name === record.displayName) return;
    try {
      if (record.id && record.id === props.activeId && props.onRenameActive) await props.onRenameActive(name);
      else await renameProject(record.dir, name);
    } catch (e) {
      toast.error("Failed to rename project", { description: (e as Error).message });
    }
  };

  const handleDeleted = (deleted: ProjectInfo[]) => {
    if (props.activeId && deleted.some((project) => project.id === props.activeId)) navigate("/");
  };

  // A call, not an inline `a && b`: Solid compiles a conditional prop into a
  // memo made on first read, and the row's click handler reads it outside any root.
  const isActive = (record: ProjectRecord) => !!record.id && record.id === props.activeId;

  const row = (record: ProjectRecord) => (
    <ProjectRow
      project={record}
      active={isActive(record)}
      onOpen={(destination) => {
        if (isActive(record) && props.onOpenActive) props.onOpenActive(destination ?? "canvas");
        else void open(record, destination);
      }}
      onRename={(name) => rename(record, name)}
      onDelete={() => setPendingDelete([record])}
    />
  );

  return (
    <aside id={SIDEBAR_ID} class="cutroom-projects-sidebar" aria-label="Projects" hidden={hidden()}>
      <div class="cutroom-projects-head">
        <Show when={carries()}>
          <BrandButton projectId={props.menuProjectId} />
        </Show>
        <Show when={props.collapsible}>
          <ProjectsSidebarToggle />
        </Show>
      </div>
      <div class="cutroom-projects-filter">
        <Icon name="search" />
        <input
          ref={filterInput}
          type="text"
          value={query()}
          placeholder="Filter projects"
          aria-label="Filter projects"
          autocomplete="off"
          spellcheck={false}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setQuery("");
            filterInput?.blur();
          }}
        />
        <Show when={query()}>
          <button type="button" aria-label="Clear filter" title="Clear filter" onClick={() => { setQuery(""); filterInput?.focus(); }}>
            <Icon name="close-remove-small" />
          </button>
        </Show>
      </div>
      <div class="cutroom-chats-heading cutroom-projects-heading">
        <span>Projects</span>
        <button type="button" class="cutroom-projects-add" aria-label="New project" title="New project" onClick={() => void create()}>
          <Icon name="plus-add" class="size-4" />
        </button>
        <button type="button" class="cutroom-projects-add-folder" aria-label="New folder" title="New folder" onClick={() => setAddingFolder(true)}>
          <Icon name="navigation.folder" class="size-4" />
        </button>
      </div>
      <div class="cutroom-projects-list">
        <Show when={addingFolder()}>
          <NameField icon="navigation.folder" value="Untitled Folder" placeholder="Folder name" onCommit={addFolder} onCancel={() => setAddingFolder(false)} />
        </Show>
        <For each={groups().folders}>
          {(folder) => (
            <FolderGroup
              collection={folder.collection}
              count={folder.projects.length}
              expanded={folder.expanded}
              filtering={groups().filtering}
              onToggle={() => setCollapsed(toggleCollapsed(collapsed(), folder.collection.id))}
              onNewProject={() => void create(folder.collection.id)}
            >
              <For each={folder.projects} fallback={<p class="cutroom-folder-empty">Move a project here with its menu.</p>}>{row}</For>
            </FolderGroup>
          )}
        </For>
        <Show when={groups().folders.length > 0 && groups().ungrouped.length > 0}>
          <p class="cutroom-chat-section-label">Other projects</p>
        </Show>
        <For each={groups().ungrouped}>{row}</For>
        <Show when={projects() && groups().shown === 0}>
          <p class="cutroom-chat-empty">
            {groups().filtering ? `No projects match “${query().trim()}”.` : (projects()?.length ?? 0) === 0 ? "Your projects will appear here." : ""}
          </p>
        </Show>
      </div>
      <DeleteProjectDialog projects={pendingDelete()} onClose={() => setPendingDelete([])} onDeleted={handleDeleted} />
    </aside>
  );
}

/** A row's menu: right-click, the menu key, or its "⋯" button, as the chat rows have it. */
function RowMenu(props: { label: string; menu: JSX.Element; children: JSX.Element }) {
  let trigger!: HTMLDivElement;
  const openMenu = (event: MouseEvent | KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = trigger.getBoundingClientRect();
    trigger.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.right - 20, clientY: rect.bottom }));
  };
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger
        as="div"
        ref={trigger}
        class="cutroom-chat-row-shell"
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openMenu(event);
        }}
      >
        {props.children}
        <button type="button" class="cutroom-chat-more" aria-label={`Options for ${props.label}`} title="Options" onClick={openMenu}>
          <Icon name="more-three-dots" class="size-4" />
        </button>
      </ContextMenuTrigger>
      <ContextMenuPortal>
        <ContextMenuContent class="w-52 gap-0">{props.menu}</ContextMenuContent>
      </ContextMenuPortal>
    </ContextMenu>
  );
}

type FolderGroupProps = {
  collection: CollectionRecord;
  count: number;
  expanded: boolean;
  filtering: boolean;
  onToggle(): void;
  onNewProject(): void;
  children: JSX.Element;
};

function FolderGroup(props: FolderGroupProps) {
  const [renaming, setRenaming] = createSignal(false);

  const handleRename = async (name: string) => {
    setRenaming(false);
    if (name === props.collection.name) return;
    try {
      await renameCollection(props.collection, name);
    } catch (e) {
      toast.error("Failed to rename folder", { description: (e as Error).message });
    }
  };

  // Its projects stay on the list, at the top level.
  const handleDelete = async () => {
    try {
      await deleteCollection(props.collection.id);
    } catch (e) {
      toast.error("Failed to delete folder", { description: (e as Error).message });
    }
  };

  return (
    <section class="cutroom-chat-folder" aria-label={`Folder ${props.collection.name}`}>
      <Show
        when={!renaming()}
        fallback={<NameField icon="navigation.folder" value={props.collection.name} placeholder="Folder name" onCommit={handleRename} onCancel={() => setRenaming(false)} />}
      >
        <RowMenu
          label={props.collection.name}
          menu={
            <>
              <ContextMenuItem onSelect={props.onNewProject}>New project in folder</ContextMenuItem>
              <ContextMenuSeparator class="my-2" />
              <ContextMenuItem onSelect={() => setRenaming(true)}>Rename folder</ContextMenuItem>
              <ContextMenuItem onSelect={handleDelete}>Delete folder</ContextMenuItem>
            </>
          }
        >
          {/* While filtering every folder shown is open, so the toggle has nothing to do. */}
          <button
            type="button"
            class="cutroom-chat-row cutroom-chat-folder-toggle"
            aria-expanded={props.expanded}
            disabled={props.filtering}
            onClick={props.onToggle}
          >
            <Icon name={props.expanded ? "chevron-down" : "chevron-right"} class="size-3" />
            <Icon name="navigation.folder" class="size-4" />
            <span class="min-w-0 flex-1 truncate">{props.collection.name}</span>
            <span class="cutroom-chat-count">{props.count}</span>
          </button>
        </RowMenu>
      </Show>
      <Show when={props.expanded}>
        <div class="cutroom-chat-folder-contents">{props.children}</div>
      </Show>
    </section>
  );
}

type ProjectRowProps = {
  project: ProjectRecord;
  active: boolean;
  onOpen(destination?: ProjectSurface): void;
  onRename(name: string): Promise<void>;
  onDelete(): void;
};

function ProjectRow(props: ProjectRowProps) {
  const [renaming, setRenaming] = createSignal<"menu" | "arrival" | null>(null);

  // A project just made from the sidebar: once its Canvas is the open one, its
  // name is ready to type. Only the open row takes it, so a sidebar on the page
  // being left does not use it up.
  createEffect(() => {
    if (!props.active || renameOnArrival() !== props.project.dir) return;
    setRenameOnArrival(null);
    setRenaming("arrival");
  });

  const commit = async (name: string) => {
    setRenaming(null);
    await props.onRename(name);
  };

  return (
    <Show
      when={!renaming()}
      fallback={
        <NameField
          value={props.project.displayName}
          placeholder="Project name"
          arrival={renaming() === "arrival"}
          onCommit={(name) => void commit(name)}
          onCancel={() => setRenaming(null)}
        />
      }
    >
      <RowMenu
        label={projectLabel(props.project)}
        menu={
          <>
            <ContextMenuItem disabled={props.active} onSelect={() => props.onOpen("canvas")}>Open canvas</ContextMenuItem>
            <ContextMenuItem onSelect={() => props.onOpen("edit")}>Open in editor</ContextMenuItem>
            <ContextMenuSeparator class="my-2" />
            <ContextMenuItem onSelect={() => setRenaming("menu")}>Rename</ContextMenuItem>
            <MoveToMenu projects={[props.project]} />
            <ContextMenuItem onSelect={() => void revealPath(props.project.dir).catch((e: Error) => toast.error("Failed to show the folder", { description: e.message }))}>
              {isWindowsDesktop() ? "Show in Explorer" : "Show in Finder"}
            </ContextMenuItem>
            <ContextMenuSeparator class="my-2" />
            <ContextMenuItem onSelect={props.onDelete}>Delete…</ContextMenuItem>
          </>
        }
      >
        <button
          type="button"
          class="cutroom-chat-row cutroom-project-row"
          classList={{ "is-active": props.active }}
          aria-current={props.active ? "page" : undefined}
          title={projectLabel(props.project)}
          // The sidebar is the way into a project's Canvas (the owner's ask): a
          // row opens it whatever the project was last used on; Edit is a tab away.
          onClick={() => {
            if (!props.active) props.onOpen("canvas");
          }}
        >
          <span>{projectLabel(props.project)}</span>
        </button>
      </RowMenu>
    </Show>
  );
}

type NameFieldProps = {
  icon?: string;
  value: string;
  placeholder: string;
  /** A rename begun as the page comes up (a project just made), which keeps its focus while it does. */
  arrival?: boolean;
  /** Enter, or focus leaving, with a name typed: the trimmed name. */
  onCommit(name: string): void;
  /** Escape, or focus leaving with nothing typed. */
  onCancel(): void;
};

/** A sidebar row whose label is a field, for naming a folder or a project in place. */
function NameField(props: NameFieldProps) {
  let input!: HTMLInputElement;
  // Enter blurs the field on its way out; the blur must not answer again.
  let settled = false;
  const started = performance.now();
  let userLeft = false;

  const settle = (name: string | null) => {
    if (settled) return;
    settled = true;
    if (name) props.onCommit(name);
    else props.onCancel();
  };

  // A press anywhere but the field is the user leaving it; the page focusing
  // something on its own (the chat's composer as it comes up) is not.
  const onPointerDown = (event: PointerEvent) => {
    if (event.target !== input) userLeft = true;
  };
  onMount(() => window.addEventListener("pointerdown", onPointerDown, true));
  onCleanup(() => window.removeEventListener("pointerdown", onPointerDown, true));

  // A field mounted from a context-menu selection gets its focus taken back
  // by the trigger as the menu closes, so it claims focus after that.
  const handleRef = (el: HTMLInputElement) => {
    input = el;
    queueMicrotask(() => {
      el.focus();
      el.select();
    });
  };

  const handleKeyDown = (event: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
    if (event.key === "Tab") userLeft = true;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      settle(null);
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      settle(event.currentTarget.value.trim());
    }
  };

  const handleBlur = (event: FocusEvent & { currentTarget: HTMLInputElement }) => {
    if (settled) return;
    if (shouldReclaimFocus({ arrival: !!props.arrival, elapsedMs: performance.now() - started, userLeft })) {
      requestAnimationFrame(() => {
        if (!settled && input.isConnected) input.focus();
      });
      return;
    }
    settle(event.currentTarget.value.trim());
  };

  return (
    <div class="cutroom-projects-name-field">
      <Show when={props.icon}>
        <Icon name={props.icon!} class="size-4 shrink-0 text-muted-foreground" />
      </Show>
      <input
        ref={handleRef}
        type="text"
        value={props.value}
        placeholder={props.placeholder}
        aria-label={props.placeholder}
        autocomplete="off"
        spellcheck={false}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
      />
    </div>
  );
}
