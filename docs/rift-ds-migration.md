# Rift DS migration

The desktop and mobile UI move to [Rift DS](https://rift-ds.com/) (`rift-ds` 1.43.3). Every visual element comes from a Rift component, and the look comes only from Rift tokens and themes (`data-brand`, `data-theme`). shadcn, ai-elements, Base UI, animate-ui, Tailwind and the HaloButton/HaloInput leftovers are removed once every screen is migrated.

## Theme

Getaway (`data-brand="getaway"`, the `coral` preset), as the owner asked:

- Type: Poppins for headings and display, DM Sans for body and UI text, from the preset's typography tokens (`--font-family-heading`, `--font-family-primary`).
- Monospace stays on `--font-family-code` for the terminal, code blocks and tool names.
- Fonts: the preset self-hosts its faces as woff2 files inside the package. Vite bundles them into the app, so nothing loads from a CDN, and the app works offline and inside Tauri (CSP `'self'`).
- Colour: the primary action is Getaway's coral red. It replaces the previous amber primary; this is the one deviation from the old look.
- Radius and surfaces: taken from the Getaway tokens unchanged. The shadcn `--radius` follows `--radius-300`, the radius Rift's own Button, Input and Dialog use, so corners grow from 6px to --primitive-radius-300: 12px.
- Colour mode: dark is the first-run default (the app was dark-only). Settings > Appearance offers System, Light and Dark through Rift `ThemeToggle`.

## Colour mode wiring

The Tauri CSP is `script-src 'self'`, so inline scripts cannot run. Instead, the `mango-color-mode` plugin in `vite.config.ts`:

1. serves and emits `/color-mode.js`, built from Rift `colorModeScript({ storageKey: "mango-theme", defaultMode: "dark" })`;
2. injects that script at the top of `<head>`, so the stored mode applies before first paint.

`ThemeToggle` uses the same storage key and default, both from `src/lib/color-mode.ts`.

## Base sheet and cascade layers

`rift-ds/tokens/base.css` is loaded in the cleanup PR, when no Tailwind screen is left. Before then its paragraph and heading type (16px on a 24px line) would override screens that are not migrated yet. Until then Tailwind preflight provides the reset, and the body keeps its 13px base, painted from the bridged Rift tokens.

`index.css` declares `@layer theme, base, rift.tokens, rift.preset, rift.components, components, utilities`. This keeps Tailwind preflight below Rift's reset and tokens while screens still use Tailwind. The `dark:` variant follows `[data-theme="dark"]`.

## Transitional bridge

Until each screen is migrated, the shadcn variables in `index.css` (`--background`, `--primary`, `--border`, …) point at Rift semantic tokens. Unmigrated UI therefore already follows Getaway in light and dark. The bridge is deleted in the cleanup PR together with Tailwind.

## Pull requests

Each PR is stacked on the one before it:

1. Foundation: rift-ds, tokens, the Getaway theme, colour mode, the Appearance setting, the token bridge, and this document.
2. Shell: app layout, sidebar, tab strip, files, vault, command palette, toasts and banners, footer, dictation overlay, and the terminal theme from tokens.
3. Forms: every dialog and the settings screen.
4. Bot chat: Rift chat patterns (`ChatThread`, `ChatMessage`, `Composer`, `ToolCall`, `Reasoning`, `ChatMarker`), with the compact tool rows and the pill composer. It lands after the open bot PRs.
5. Mobile: every mobile screen on Rift, including light mode, and the Appearance tab on mobile.
6. Cleanup: remove Tailwind, shadcn, Base UI, animate-ui, cva, clsx, tailwind-merge, streamdown, motion and `components.json`. The PR body carries a grep proving that no imports of them remain.

## Known temporary deviations

- Light mode on mobile: mobile screens still use hard-coded black and white utilities, so the mobile Appearance tab arrives in PR 5. Until then mobile has no toggle and stays in the dark default.
- Terminal: the xterm colours are hard-coded dark. They move to tokens in PR 2.
- Bot composer: keeps its dark pill until PR 4.
- `--destructive` follows `--color-text-error`, because 74 of its uses are text. Its four fill uses move to `--color-action-destructive-bg` when their screens migrate.

## Inventory

Every UI file, the Rift component that replaces it, and the gaps found. This inventory is provisional: component names come from the Rift catalog, and each PR checks props against the component's `.d.ts` before migrating. A gap is reported as a blocker only after that check.

### Shell, files, terminal, display

| file | what it renders | UI building blocks now | Rift replacement(s) | gaps |
|---|---|---|---|---|
| app.tsx | Desktop root layout: sidebar, main column, banners, palette, dialogs; switches to MobileApp on mobile | raw div/main flex layout; AgentsSidebar, TerminalArea, ShownTab, FilesScreen, VaultScreen, SettingsScreen, ModsFooter, ConnectionBanner, ZoomToast, CommandPalette, NewAgentDialog, CloseDialog, BotDialogs, CallOverlay, QuickReplyDialog, TimelineDialog (children, no direct ui imports); lazy BotView | AppLayout, AppSidebar, AppToolbar (main column chrome); Dialog/AlertDialog come from children | Lazy/Suspense view switching and mount-keeping of terminal tabs have no Rift equivalent (behaviour, not visual) |
| main.tsx | Bootstrap only: mounts DictationOverlayWindow or App under MotionConfig; no own markup | none | none (no UI) | n/a |
| dictation/dictation-overlay.tsx | Floating dictation HUD pill: pulsing rec dot, waveform bars, lock mark, Esc kbd, spinner, check, error text | raw pill div, raw span dot with animate-ping, raw kbd, inline svg LockMark, raw WaveformBars spans; LoaderIcon, CheckIcon, TriangleAlertIcon (animate-ui) | Waveform (level bars); Chip or Badge (pill shell); Kbd (Esc); Spinner (transcribing); StatusDot (rec dot); Icon (lock, check, alert) | Transparent frameless always-on-top window chrome and backdrop-blur-xl dark pill: no Rift surface for it; StatusDot ping animation not confirmed; Waveform props unverified |
| display/display-viewer.tsx | Remote display viewer: address bar, Take/Release control button, status overlay text, H.264 canvas | raw div/form/canvas/span, Input and Button from @/components/ui, GlobeIcon (animate-ui), Overlay raw div+p | Toolbar (top bar); Input (address, with leading Icon globe); Button (Take control, variant default/outline); EmptyState or Spinner (overlay messages) | <canvas> video surface and pointer/keyboard/wheel capture: no Rift equivalent (keep custom); overlay with failed/unsupported copy has no Rift Alert-in-canvas variant |
| files/file-list.tsx | Virtualized file listbox: folder/file icon, name, size, modified, selection and drop-target ring | raw div role=listbox, raw row divs (absolute, translateY), FileIcon, FolderIcon (animate-ui), raw span columns | FileRow (one row per entry); List or Table (container); Icon (type icon) | No virtualized list in catalog (@tanstack/react-virtual stays); drop-target ring is custom |
| files/file-preview.tsx | Preview aside: icon+name header, size/modified dl, image/text/video/no-preview body, truncation note | raw aside, raw div header, dl/dt/dd, raw pre, raw img, raw p; FileIcon, FolderIcon (animate-ui) | Panel (aside container); FileRow or Icon+Text (header); DescriptionList (Details dl); CodeBlock (text pre); AttachmentViewer or DocumentViewer (image/text preview) | Truncated-text note and streamed object-URL image lifecycle are app logic; CodeBlock must accept plain (unhighlighted) text |
| files/files-screen.tsx | Files view: header bar, place switch, path breadcrumb, icon tool buttons, status alert, context menu, transfers panel, send dialog | raw header, raw section, ToolButton (raw button size-7), raw p status; Breadcrumb family (ui), ContextMenu family (ui), PlaceSwitch (components), animate-ui ArrowUp, Download, Eye, EyeOff, RefreshCw, Send, Terminal | PageHeader or Toolbar (header); Breadcrumb family -> Breadcrumb; IconButton (ToolButton, tertiary/compact); ContextMenu/ContextMenuItem; SegmentedControl or EntitySwitcher (PlaceSwitch); Alert (status line); EmptyState (loading/empty) | Breadcrumb truncation of middle crumbs and data-tauri-drag-region header: not confirmed in Rift; PlaceSwitch props unverified |
| files/send-path-dialog.tsx | Dialog titled 'Send path to an agent' hosting a searchable virtual session picker | Dialog, DialogContent, DialogTitle (ui); VirtualPicker (components); TerminalIcon (animate-ui); raw span/p rows | Dialog (+ title); CommandPalette or Combobox (searchable session list); Icon; Alert (error line) | Virtualized searchable picker (VirtualPicker) has no confirmed Rift equivalent; CommandPalette virtualization unverified |
| files/transfers-panel.tsx | Transfers list: direction icon, name, state text, halo progress, cancel/remove, Clear finished | raw section, raw header row, raw buttons, raw row divs (translateY); UploadIcon, DownloadIcon, XIcon (animate-ui); HaloProgress (ui) | ProgressBar (replaces HaloProgress); IconButton (cancel/remove); Button (Clear finished, tertiary); FileRow (row shell); Badge (state text when failed) | Virtualized row list; halo ring style of progress has no Rift equivalent (ProgressBar is linear) |
| lib/highlighter.tsx | Shiki highlighter helper returning token spans for code (no exported component) | raw span tokens with inline style={htmlStyle} and CSS-variable classes | CodeBlock (consumers should use it instead of this helper) | Rift CodeBlock must accept pre-tokenised shiki output or own highlighting; unverified |
| mods/bundled/host-usage/index.tsx | Mod entry: returns machines contribution; no markup of its own | none | none | n/a |
| mods/bundled/host-usage/machines.tsx | Sidebar machine rows (place icon, label, CPU/RAM/Disk percents colour-coded) with hover card (hostname, OS, uptime, cores, RAM, disk, daemon, address) | raw row div as HoverCardTrigger (h-7, hover:bg-accent/60), raw status dot spans, raw Value spans, dl/dt/dd via Detail; HoverCard family (ui); PlaceIcon, Detail (components); animate-ui CircuitBoard, Layers, Disc3 | HoverCard; DescriptionList (card body); Meter or ProgressBar (percent); StatusDot (place status); Icon (metric icons) | Dense 28px hover-trigger row and threshold colours (warm/hot) unverified in Meter; PlaceIcon has no Rift equivalent |
| mods/bundled/program-icons/marks.tsx | SVG brand marks: Claude, Gemini, OpenCode, Copilot, Cursor | inline svg paths | Icon (custom SVG slot) if Rift Icon accepts children; otherwise keep | Brand marks are not in Rift; keep as custom svg |
| mods/bundled/subscription-usage/footer.tsx | Footer usage strip: per-provider label and coloured percent/text; hover card with dt/dd table, Updated time, errors | raw spans, raw divs, dl/dt/dd, raw p (errors); HoverCard family (ui); createStore | HoverCard; DescriptionList; Meter (percent, tone by threshold); StatusDot (error marker); Stat (compact value) | Compact inline footer strip and amber/red thresholds need a tone mapping; Meter tones unverified |
| mods/bundled/subscription-usage/marks.tsx | SVG brand marks: Mistral, Fal | inline svg paths | Icon (custom SVG) or keep | Brand marks not in Rift |
| mods/footer.tsx | App footer strip: amber 'N mods failed' / 'Mods error' button opening settings, Zone with usage fillers | raw footer (h-7 border-t), raw button (text-amber-400, hover:bg-accent/60); TriangleAlertIcon (animate-ui); Zone | Toolbar or Panel (footer strip); Button (ghost/tertiary, compact) with Icon; Badge (problem count) | No status-bar component in Rift catalog; no amber warning tone on Button (tones: default, neutral, destructive) |
| mods/machines.tsx | Renders Zone of machine fillers; no own markup | none | none (delegates) | n/a |
| mods/zone.tsx | Error boundary around filler components; renders nothing on failure; no own markup | none | none | n/a |
| notifications/bot-toast.tsx | Stacked bot notification cards: avatar with state ring, bot name, place, kind badge (Finished/Report/Failed), headline, dismiss; motion enter/exit; hover pauses timer | motion.div list in AnimatePresence, Item family (ui), raw button trigger, raw span badge, BotStatusAvatar (bots), Button icon-xs ghost (ui), TriangleAlertIcon, XIcon (animate-ui) | Toast (card, auto-dismiss, pause-on-hover if supported); Avatar (bot) or AgentStatus (ring state); Badge (kind); IconButton (dismiss, tertiary); Card (shell); Icon (alert) | Pause-on-hover timer and enter/exit motion timing depend on Toast API (unverified); BotStatusAvatar ring state: AgentStatus ring variant is a candidate |
| notifications/quick-reply-dialog.tsx | Dialog 'Reply to <session>': status text, reply Input, error line, Cancel and Send with spinner | Dialog family (ui), Input (ui), Button (ui), DialogClose (ui), LoaderIcon (animate-ui), raw p status and error | Dialog; Input; Button (primary) with Spinner; DialogClose (Dialog close); Alert or Text (error) | Minor: status paragraph styling maps to Text; no gap of substance |
| palette/command-palette.tsx | Command palette dialog (top 15%): search, New agent, New session, session list with icons and place/cwd meta | Dialog family (ui), VirtualPicker (components), TerminalIcon, PlusIcon (animate-ui), raw span meta | CommandPalette (dialog plus searchable list); Kbd (shortcut hint, if shown); Icon | CommandPalette top-anchoring and virtualization need confirmation against its props; VirtualPicker has no confirmed equivalent |
| shell/compatibility-notice-card.tsx | Amber compatibility notice card (title, description, dismiss X, Open Updates button), desktop motion wrapper and mobile variant | motion.div wrappers, Item family (ui), Button x2 (ui), TriangleAlertIcon, CloudDownloadIcon, XIcon (animate-ui); backdrop-blur-xl and amber border/shadow classes | Banner or Alert (warning-like card); IconButton (dismiss, tertiary); Button (size xs, secondary); Toast (floating container) | No amber/warning tone on Banner/Alert/Button (catalog tones: default, neutral, destructive); glass backdrop and custom shadow are not Rift tokens; dark mobile variant |
| shell/connection-banner.tsx | Fixed bottom-right stack: connection lost/unreachable/invalid banners, compatibility cards, update toast; also mounts BotNotificationToasts (top right) | AnimatePresence (motion), HaloPolishedNotification (ui) per place, raw fixed container divs; mounts CompatibilityNoticeCard, UpdateToast, BotNotificationToasts | Banner (per place) or Alert (destructive/default rim); Toast stack; Stack (layout) | HaloPolishedNotification animated rim (rimVariant) has no direct Rift equivalent; live-region politeness via Banner unverified |
| shell/update-toast.tsx | Bottom-right update card 'Mango vX is available' with install phase text, progress description, dismiss, Install and relaunch button with spinner | motion.div, Item family (ui), Button x2 (ui), LoaderIcon, CloudDownloadIcon, XIcon (animate-ui); amber-free card with backdrop-blur classes | Toast (title, description, footer actions); IconButton (dismiss, tertiary); Button (primary, compact) with Spinner or Icon; ProgressBar (download percent, not currently shown) | Phase-label cross-fade motion: no Rift equivalent (plain text swap); Toast action slot vs Item footer unverified |
| shell/zoom-toast.tsx | Transient 'Zoom N%' notification centred bottom, auto-hides after 1.2s | AnimatePresence (motion); HaloPolishedNotification (ui); raw fixed wrapper div; createStore timer | Toast (transient); Badge or Text (percent) | Auto-hide timer and halo rim are custom; Toast auto-dismiss API unverified |
| sidebar/agents-sidebar.tsx | Left sidebar: Mango brand row, Agents section header with add, virtualized list (section headings, bot rows, session rows), context menus, footer nav (Files, Vault, Settings) and machines | raw aside/header/footer/div, MangoLogo (components/brand), SectionHeader, NavItem raw buttons (style height), NoReadyProvider, raw p (empty/errors), ContextMenu family (ui), ModsMachines, animate-ui FolderIcon, KeyIcon, SettingsIcon | AppSidebar (aside shell); SectionTitle (Agents heading); IconButton (add, tertiary compact); SideNav (footer nav items); TreeView or List (session tree); ContextMenu/ContextMenuItem; Alert (errors); EmptyState (no bots); Avatar or PixelAvatar (bot avatars) | Virtualized sidebar list (no Rift virtual list); 28px density row height and custom pointer drag-to-pane gesture; Mango brand logo has no Rift equivalent; unseen dots and hover-only states unverified |
| sidebar/programs.tsx | Maps program name to brand mark (Claude, Codex, Cursor, Gemini, OpenCode, Copilot, Mistral) or TerminalIcon fallback | inline svg CODEX_PATH, mark components; TerminalIcon (animate-ui); createElement | Icon (custom SVG slot) or keep | Brand marks (incl. Codex) not in Rift |
| sidebar/rename-field.tsx | Inline rename Input inside a session row (h-6, select-on-focus, Enter/Escape) | Input (ui) with overridden height/padding classes | Input (size sm/compact variant, unverified) | Compact inline-edit density at 24px; none of substance |
| sidebar/section-header.tsx | Section header row: title and a round add button | raw header (h-10), raw span title, raw button (size-6 hover:bg-accent) with animate-ui PlusIcon | SectionTitle; IconButton (tertiary, compact) | none of substance |
| sidebar/session-row.tsx | Session tree row: indent, tree guide lines (absolutely positioned spans), program icon, name, place label, expand chevron, mobile-viewing pill, age, state indicator | Collapsible and CollapsibleTrigger (ui), raw div/span/rows, border-l guide spans (style left/top/width), ChevronRightIcon, SmartphoneIcon (animate-ui), StateIndicator, ProgramIcon, age() | TreeView (guides and nesting, unverified); Accordion (collapsible rows, export not found in catalog scan); StatusDot or AgentStatus (state indicator); Badge (place label); Chip (mobile viewing); Icon | Tree guide lines drawn by absolute positioned borders (style props) may not match TreeView; no relative-time (age) component; working-spinner ring is a candidate for AgentStatus ring |
| sidebar/state-indicator.tsx | Status dot: spinning ring when working, amber waiting, blue unseen, green/grey ring for done/idle | raw span wrappers, raw span dot with animate-spin border and cn colour classes | AgentStatus (ring or dot variant); StatusDot (tones) | Blue 'unseen' tone and spinning-ring working state: confirm StatusDot/AgentStatus tone set |
| tabs/shown-tab.tsx | Shows the active tab body: 'Waiting for session' text, DisplayViewer for browser tabs, TerminalTab wrapper with file-drop highlight border | raw div/size-full wrappers with data-attributes and borderWidth style; DisplayViewer (display); TerminalPane (terminal) | none (container); Panel if a wrapper is wanted; Empty state for 'Waiting for session' | Terminal and display surfaces are custom (xterm host, canvas); ResizeObserver flushSync logic is not UI |
| tabs/tab-strip.tsx | Agent tab strip: Terminals tab, terminal and browser tabs with program icon/globe, state dot, close X, new-tab dropdown (New terminal, New browser tab) | HaloTabs, HaloTabsList, HaloTabsTrigger, HaloTabsIndicator (ui); raw close button (size-4); Button icon-xs ghost (ui); DropdownMenu family (ui); ProgramIcon, StateIndicator; animate-ui Globe, Plus, Terminal, X | Tabs (line variant, verify); IconButton (close, ghost); IconButton or SplitButton (new tab trigger + menu); DropdownMenu/DropdownMenuItem; StatusDot or AgentStatus; Icon | Animated Halo tab indicator and hover-revealed close button: Tabs indicator animation unverified; horizontal scroll with hidden scrollbar |
| terminal/mobile-handoff-overlay.tsx | Absolute-scoped overlay card 'Viewing on mobile' with explanation and 'View on desktop' button | motion.div backdrop and card, raw h2/p, raw icon badge div (bg-primary/12 ring), SmartphoneIcon (animate-ui), Button (ui) | EmptyState (card content with action) or AlertDialog (if modal); Button (primary); Icon in an Avatar-like badge | No Rift overlay scoped to a pane (AlertDialog and Drawer are viewport modals); custom scale/fade motion |
| terminal/pane-drop-zone.tsx | Four invisible-until-hover edge zones (left/right/up/down) for dropping a session into a split | raw divs with data-drop-edge and hover:bg-primary/25 | none | No Rift equivalent for pane-edge drop targets (AttachmentDropZone is file-only) |
| terminal/pane-menu.tsx | Right-click context menu for a terminal pane: split right/down, zoom, close pane, open browser, timeline | ContextMenu family (ui) with ContextMenuItem | ContextMenu, ContextMenuContent, ContextMenuItem (same API shape) | none of substance |
| terminal/split-view.tsx | Draggable split handle, positioned in percent via style, col/row resize cursors | raw div with data-split, pointer handlers, style={position} | SplitPane (only if it supports nested splits; likely not) | Nested binary split tree with pixel-precise percent handles: no Rift equivalent (keep custom) |
| terminal/terminal-area.tsx | Pane area: empty state text with shortcut, motion-animated pane rectangles with borders and focus ring, split handles, pane menus, drop zones | raw div/p, motion.div per pane (style left/top/width/height/borderWidth, layout position animation), TerminalIcon (animate-ui), raw span-less text for shortcut | EmptyState with Kbd (shortcut); SplitPane or Grid (layout, unverified) | Animated layout reflow (motion layout=position) and absolute pane rects: no Rift equivalent; xterm panes are custom |
| terminal/terminal-pane.tsx | Terminal host: #1c1c1c padded surface, 'Reconnecting'/'Session ended' overlay, paste upload status card (progress), paste-failed notification, mobile handoff overlay | raw div bg-[#1c1c1c] (style padding), raw overlay div and p, motion.div upload card, UploadIcon (animate-ui), HaloProgress and HaloPolishedNotification (ui) | ProgressBar (upload); Toast or Banner (Paste failed, destructive); EmptyState or Spinner (Reconnecting/Session ended overlay); Card (upload card shell) | xterm/terminal canvas surface is custom; hard-coded #1c1c1c is not a Rift token; overlay on terminal is not a Rift component |
| timeline/timeline-dialog.tsx | Dialog 'Timeline of <session>' with virtualized event list (time, kind label, description), error and empty text | Dialog family (ui), raw ol/li/time/span, virtualizer (style height/transform), raw p states | Dialog; Timeline (event list) or DescriptionList; EmptyState; Alert (error) | Virtualized list and responsive grid row layout: Timeline virtualization and grid unverified; no Rift equivalent for the auto-pinned-to-end scroll |
| vault/entry-dialog.tsx | Dialog 'New entry in <place>' / 'Edit <name>': Name, User, Password (masked, show/hide), Note; Cancel and Save with spinner | Dialog family (ui), Input, Textarea (ui), InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput (ui), raw label wrappers (FieldLabel), raw p error, Button (ui), EyeIcon, EyeOffIcon, LoaderIcon (animate-ui) | Dialog; Field (label and body); Input (name, user); MaskedInput (password with reveal toggle, verify); Textarea (note); Button (primary) with Spinner; DialogClose | Reveal toggle as addon: MaskedInput props unverified; placeholder 'Unchanged' semantics are app logic |
| vault/entry-list.tsx | Virtualized vault rows: name and user, masked/revealed password with motion cross-fade, note, row actions (show, copy, edit, copy to other machine, delete) with dropdown for multiple targets | raw row divs (group hover:bg-accent/40, style height/transform), RowAction raw icon buttons (size-7), motion.span swaps, DropdownMenu family (ui), CopyIcon, CheckIcon, EyeIcon, EyeOffIcon, PencilIcon, SendIcon, Trash2Icon (animate-ui) | DataTable or Table (rows and columns); IconButton (row actions, tertiary compact); CopyButton (copy password with confirmation); DropdownMenu/DropdownMenuItem (copy to other machine); Chip or Text (note); Icon | Virtualized rows (no Rift virtual list); motion cross-fade of masked password has no Rift equivalent; copy-state checkmark timing custom |
| vault/vault-screen.tsx | Vault view: header bar, place switch, search InputGroup, New entry button, aria-live notice line, body states (not connected, loading, error, empty, no match), entry dialog, confirm dialog | raw section and header (data-screen, drag region), PlaceSwitch (components), InputGroup family (ui), Button (ui), PlusIcon, SearchIcon (animate-ui), motion.p notice, raw p states, ConfirmDialog (dialogs) | PageHeader or Toolbar (header); SegmentedControl or EntitySwitcher (PlaceSwitch); Input with leading Icon (search); Button (primary) with Icon (New entry); Alert or Toast (notice); EmptyState (states); AlertDialog (ConfirmDialog) | Animated notice cross-fade (motion AnimatePresence) and drag-region header have no confirmed Rift equivalent |

#### 1. Tests asserting on classes, data-slot or DOM structure (in scope)
- apps/desktop/src/mods/bundled/subscription-usage/footer.test.tsx:67-71 asserts exact Tailwind class strings in HTML (text-foreground, text-right whitespace-nowrap tabular-nums, text-amber-400, text-destructive, text-muted-foreground). Breaks on any class change in footer.tsx.
- apps/desktop/src/shell/update-toast.test.tsx:31 counts data-slot="button" in rendered HTML (helper; ui Button emits data-slot). Breaks if Button is replaced by Rift Button.
- Data-attribute assertions (DOM contract, not classes): dictation-overlay.test.tsx:22,31,41,63 (data-phase); mobile-handoff.test.tsx:49,70,79 (data-mobile-viewing, data-mobile-handoff); state/compatibility.test.tsx:92,101,106,114 (data-compatibility-notice, data-mobile-compatibility-notice); mods/loader.test.tsx:76-77 (data-mod, data-mod-state).
- display/display-input.test.tsx:138-143 only fakes a DOM className property; no assertion.
- Non-test data-slot attributes emitted in scope: files/files-screen.tsx (files-browser), files/file-preview.tsx (file-preview), files/transfers-panel.tsx (transfers).

#### 2. Non-Tailwind CSS and inline style use (style={...})
- sidebar/agents-sidebar.tsx:70 NavItem height ROW_HEIGHT; :178 virtual container total height; :187 virtual row height and translateY; :290 footer flex gap ROW_GAP.
- sidebar/session-row.tsx:~59 row paddingLeft by depth (indent); :64 and :70 tree guide span left/width; :79 open-guide left and top calc.
- tabs/shown-tab.tsx:56 borderWidth PANE_BORDER_PX on terminal wrapper.
- terminal/terminal-area.tsx:110 pane motion.div left/top/width/height percent and borderWidth (layout geometry).
- terminal/terminal-pane.tsx:128 padding PANE_PADDING_PX; also hard-coded bg-[#1c1c1c] (class, not style).
- terminal/split-view.tsx:37 handle position (left/top/width/height percent).
- files/file-list.tsx:127 virtual container height; :144 virtual row height and translateY.
- files/transfers-panel.tsx:98 virtual container height; :107 virtual row height and translateY.
- vault/entry-list.tsx:223 virtual container height; :231 virtual row height and translateY.
- timeline/timeline-dialog.tsx:104 virtual ol height; :115 virtual li translateY.
- dictation/dictation-overlay.tsx:51 waveform bar height in px (audio level).
- lib/highlighter.tsx:90 token.htmlStyle from shiki (syntax colours).
All except terminal-pane padding, dictation bar height, and highlighter tokens are virtualizer positioning.

#### 3. animate-ui icon names used in scope (unique)
arrow-up, check, chevron-right, circuit-board, cloud-download, copy, disc-3, download, eye, eye-off, file, folder, globe, key, layers, loader, pencil, plus, refresh-cw, search, send, settings, smartphone, terminal, trash-2, triangle-alert, upload, x (29 unique).

### Dialogs, forms, settings, shared components

| file | what it renders | current blocks | Rift replacement | gaps |
|---|---|---|---|---|
| dialogs/close-dialog.tsx | "close app" confirm with don't-ask checkbox | ConfirmDialog, ui/checkbox | Alert dialog, Checkbox | none |
| dialogs/confirm-dialog.tsx | generic confirm modal | ui/dialog, ui/button, loader icon | Dialog, Button, Spinner | none |
| dialogs/directory-field.tsx | directory picker: combobox, breadcrumb, folder list | ui/combobox, chevron/folder/search/arrow-up icons, raw `button`/`div` rows | Combobox, Breadcrumb, List or File row | no tree/listing-with-breadcrumb pattern; Tree view not suited to a picker |
| dialogs/new-agent-dialog.tsx | new-agent form: provider picker, dir field, place switch | ui/dialog, ui/input, ui/button, place-switch, raw `label`/`span` | Dialog, Input, Field, Button, Segmented control | Provider picker tile grid has no exact match (Selection card maybe) |
| settings/settings-screen.tsx | settings shell with vertical tab nav | ui/tabs, 12 icons, raw `section`/`header` (drag region) | Tabs, Side nav, Page header | drag-region header has no Rift equivalent |
| settings/section.tsx | section title + detail | raw `h2`/`p` | Section title | none |
| settings/settings-row.tsx | label/description/control row | ui/item (Item, ItemMedia, ItemContent, ItemActions, ItemFooter, ItemGroup) | Settings row is not in catalog; closest List, Item-like Stat/Table | no settings-row primitive in catalog (gap) |
| settings/agents-section.tsx | agents toggle list | ui/switch, x icon | Toggle switch, Section title | none |
| settings/dictation-section.tsx (936 lines) | dictation provider, keys, model download, playback | ui/button x15, ui/select, ui/input, ui/input-group, ui/badge x6, ui/switch, 20+ icons, raw spans | Button, Dropdown, Input, Input group (addon), Badge, Toggle switch, Progress bar, Status dot | Download progress bar partly custom; input-group with inline button addon has no exact Rift match |
| settings/machines-section.tsx (466) | machine list, add/edit dialog, remote-access toggle, copy address | ui/dialog, ui/button x8, ui/input x4, ui/badge, ui/switch, raw `label`, status dot span, data-attributes | Dialog, Button, Input, Field, Badge, Toggle switch, Copy button, Status dot, List | none for dot; row layout via List or Item-like Stat |
| settings/mods-section.tsx | mods list with badges and warning | ui/badge x2, triangle-alert, blocks icon | Badge, Banner or Alert, List | none |
| settings/notifications-section.tsx | per-notification toggles, test button | ui/switch, ui/button, bell/loader/triangle-alert icons | Toggle switch, Button, Alert | none |
| settings/providers-section.tsx | AI provider rows, login/command copy, switch | ui/button x2, ui/switch, raw `span`/`button`, copy/check/terminal icons | Button, Toggle switch, Copy button, Code block or Command palette trigger for command line | command-line row has no exact match |
| settings/skill-section.tsx | skill install status, folder list, add form | ui/button x2, ui/input, raw `span`/`button`, folder/plus/download icons | Button, Input, List, Status dot | none |
| settings/updates-section.tsx | app and daemon versions, update check | ui/button x4, mango-logo, place-icon, raw `span` with data-version | Button, Badge, Spinner, Alert | MangoLogo brand mark has no Rift equivalent |
| settings/usage-section.tsx | subscription usage gauges, custom command rows | ui/button x4, ui/input x2, ui/switch, place-switch, gauge icon, raw `span` | Gauge, Button, Input, Toggle switch, Segmented control, List | none |
| settings/voice-section.tsx (653) | voice provider, STT, keys, call settings | ui/select x3, ui/input x10, ui/switch x2, ui/button x5, raw `label`/`p`/`span`, 15 icons | Dropdown, Input, Toggle switch, Button, Alert, Field | none |
| settings/notifications, providers etc. cover the rest above | | | | |
| components/ai-elements/prompt-input.tsx (1295) | chat composer: textarea, attachments, slash menu, queue | motion, ui/button, 9 icons, raw `textarea`, `span`, `img`, `video`, `p` | Composer, Mention, AttachmentTile, Attachment viewer, Button | slash-command menu and compression notice have no exact match |
| components/brand/mango-logo.tsx | brand SVG mark | raw `svg` | none | no brand-mark primitive (gap) |
| components/daemon-startup-banner.tsx | startup issue banner | ui/item, ui/button, triangle-alert and x icons, raw `span`/`p` | Banner, Button, Alert | none |
| components/detail.tsx | key/value row | raw `dl`/`dt`/`dd` | Description list | none |
| components/markdown.tsx | markdown renderer with code blocks, copy button | streamdown, ui/code-block, use-highlighted-code | Prose, Code block, Copy button, Streamdown (external) | streaming markdown stays on streamdown |
| components/place-icon.tsx | house/globe icon for place type | house/globe icons | Icon | none |
| components/place-switch.tsx | place segmented switch | ui/halo-segmented | Segmented control | halo gradient look has no equivalent (gap) |
| components/ui/badge.tsx | badge primitive | base-ui merge-props, cva | Badge | none |
| components/ui/breadcrumb.tsx | breadcrumb nav | raw `nav`/`ol`/`li`, chevron icon | Breadcrumb | none |
| components/ui/bubble.tsx | chat bubble | raw `div` | Chat message (bubble variant) | none |
| components/ui/button.tsx | button primitive | base-ui button, cva | Button, Icon button | none |
| components/ui/checkbox.tsx | checkbox | base-ui checkbox, check icon | Checkbox | none |
| components/ui/code-block.tsx (246) | code block with header, copy, line numbers | ui/button, copy/check icons, raw `pre`/`code`, inline style counterReset (line 156) | Code block, Copy button | line-number counter via inline style has no Rift equivalent unless Code block supports it |
| components/ui/collapsible.tsx | collapsible wrapper | base-ui collapsible | Accordion | none |
| components/ui/combobox.tsx | combobox | base-ui combobox, ui/input, ui/input-group | Combobox | none |
| components/ui/context-menu.tsx | context menu | base-ui context-menu | Context menu | none |
| components/ui/dialog.tsx | dialog | base-ui dialog | Dialog | none |
| components/ui/dropdown-menu.tsx | dropdown menu | base-ui menu, check/chevron icons | Dropdown menu | none |
| components/ui/empty.tsx | empty state | raw `div` | Empty state | none |
| components/ui/halo-notification.tsx (666) | animated halo toast card with border trail | motion, base-ui button, x icon, raw `div`, inline style x9 (lines 150–403) | Toast, Notification centre | animated gradient border trail and blur glow have no Rift equivalent (gap) |
| components/ui/halo-progress.tsx | gradient progress bar | base-ui progress, motion, inline style line 24 | Progress bar | gradient track has no exact match |
| components/ui/halo-segmented.tsx (217) | gradient segmented toggle | base-ui toggle/toggle-group, motion, inline style 119, 132, 151 | Segmented control, Toggle group | gradient active segment is a gap |
| components/ui/halo-tabs.tsx | tabs with animated indicator | base-ui tabs | Tabs | indicator animation may be lost |
| components/ui/hover-card.tsx | hover card | base-ui preview-card | Hover card | none |
| components/ui/input-group.tsx | input with addons | cva, ui/button, ui/input, ui/textarea | Input, Input group? (not in catalog: use Input with addon) | no InputGroup in catalog (gap) |
| components/ui/input.tsx | input | base-ui input | Input | none |
| components/ui/item.tsx | list item primitive | base-ui merge-props, ui/separator | List, Item-like via List | no exact Item in catalog (gap) |
| components/ui/message-scroller.tsx (537) | auto-stick scroll for chat | shadcn message-scroller, ui/button, arrow-down icon | Chat thread | none |
| components/ui/message.tsx | chat message | raw `div` | Chat message | none |
| components/ui/select.tsx | select | base-ui select, check/chevron icons | Dropdown | none |
| components/ui/separator.tsx | divider | base-ui separator | Divider | none |
| components/ui/switch.tsx | switch | base-ui switch | Toggle switch | none |
| components/ui/table.tsx | table | raw `table` family | Table | none |
| components/ui/tabs.tsx | tabs | base-ui tabs | Tabs | none |
| components/ui/textarea.tsx | textarea | raw `textarea` | Textarea | none |
| components/ui/tooltip.tsx | tooltip | base-ui tooltip | Tooltip | none |
| components/ui/trace.tsx | collapsible tool trace | collapsible, chevron and trace icons, raw spans | Tool call, Reasoning | none |
| components/virtual-picker.tsx | virtualised combobox list | tanstack virtual, ui/combobox, search icon, inline styles lines 72, 81 | Combobox | virtualised list has no Rift equivalent (gap) |

#### Separately

**(1) Tests asserting on DOM attributes (no Tailwind class assertions found)**
- settings/dictation-section.test.tsx:107-108 `data-slot="input"`, `data-slot="input-group"`
- settings/machines-section.test.tsx:831-835 `data-slot="input"`, `"input-group"`, `"textarea"`
- settings/machines-section.test.tsx:631-810 custom `data-machine`, `data-machine-edit`, `data-machine-remove`, `data-add-machine`, `data-machine-form`, `data-host-error`, and `role="switch"` / `aria-label` queries
- dialogs/new-agent-dialog.test.tsx:84-85 `data-slot="provider-picker"`, `data-slot="button"`
- components/ui/combobox.test.tsx:14 `data-slot="combobox-input"`

**(2) Inline style use (non-Tailwind)**
- components/virtual-picker.tsx:72 total height; :81 row height and `translateY` for virtual positioning
- components/ui/halo-progress.tsx:24 gradient track background
- components/ui/halo-segmented.tsx:119, 132 gradient fills for active segment; :151 translucent or solid gradient background
- components/ui/halo-notification.tsx:150, 158, 166, 174, 242, 256, 270 blur filter, gradient trail, ambient glows; :403 fill background
- components/ui/code-block.tsx:156 `counterReset` for line numbers
- settings/dictation-section.tsx:559 progress bar `width: N%`

**(3) animate-ui icons used in scope (39 unique)**
arrow-down, arrow-up, bell, blocks, bot, check, chevron-right, chevron-up-down, circle-check, circuit-board, cloud-download, copy, download, eye, eye-off, file-text, folder, gauge, globe, house, key, layers, loader, mic, paperclip, pencil, play, plus, refresh-cw, search, settings, slash, sparkles, square, terminal, trash-2, triangle-alert, x

### Bots and mobile

#### 1. Per-file inventory

| file | what it renders | UI blocks now | Rift replacement | gaps |
|---|---|---|---|---|
| bots/chat-event-notice.tsx | centred system event line in chat (data-slot=chat-event) | raw div/span/button pill; ProgramIcon from @/sidebar/programs | ChatMarker; Button | ProgramIcon: agent-program brand logos, no Rift equivalent |
| bots/composio-dialog.tsx | Composio MCP connect dialog: provider table, status badges, inline vault-key form, pagination | ui/dialog (Dialog, DialogContent, DialogTitle, DialogClose); ui/table; ui/badge; ui/button; ui/input; LoaderIcon, XIcon; ProviderIcon; raw form/div/p | Dialog; DataTable (or Table); Chip or Badge; Button; IconButton (close); Input; Field; Spinner; Pagination | provider brand logos (ProviderIcon); no Rift provider-logo set |
| bots/bot-dialog.tsx | bot create/edit dialog: name, avatar shape/colour swatches, model, effort, memory, enable switch | ui/dialog; ui/input; ui/textarea; ui/select; ui/switch; ui/halo-segmented; ui/button; LoaderIcon; BotAvatar preview; DirectoryField; raw label/span/button swatches with inline backgroundColor | Dialog; Field; Input; Textarea; Dropdown (or RichDropdown) for Select; ToggleSwitch; SegmentedControl for HaloSegmented; ColourSwatch or Swatch for avatar colours; Button; IconButton; Spinner | BotAvatar live 3D preview (open-bot-avatar) has no Rift equivalent; DirectoryField is a custom place-directory picker; HaloSegmented has no 1:1 (SegmentedControl is the nearest) |
| bots/chat.tsx | main bot chat pane: message scroller, user bubbles, empty state, composer (attach, mic, queue, submit), thinking menu | ai-elements/prompt-input (PromptInput*); ui/bubble; ui/button; ui/empty; ui/message; ui/message-scroller; ui/tooltip; animate-ui bot/mic/plus icons; motion.div; BotStatusAvatar; raw p/div/span | ChatThread; ChatMessage; ChatMarker; Composer; EmptyState; IconButton; Button; Tooltip; TooltipProvider (as Tooltip); Reasoning for thinking blocks | BotStatusAvatar (open-bot-avatar) no equivalent; motion layout/entry animations (MESSAGE_ANIMATIONS) no Rift equivalent; scroll-to-bottom button behaviour depends on ChatThread API (verify) |
| bots/error-card.tsx | inline assistant API error card with retry and dismiss | raw div/span/p/button; animate-ui triangle-alert, refresh-cw, x | Alert or Banner or ErrorSummary; Button (retry); IconButton (dismiss) | none beyond Icon mapping |
| bots/provider-icon.tsx | AI provider brand logo inside a sized frame | raw svg/img/span; inline style frame width and height | Avatar (image fallback) or Icon | strict gap: Rift has no AI-provider brand marks; all provider SVG artwork must stay custom |
| bots/collapsible-text.tsx | long text clamped with show more and less toggle | raw div/span; ui/button; animate-ui chevron-down | Accordion or Prose plus Button | strict gap: no clamp/read-more primitive (Accordion is heading-based); keep custom clamp |
| bots/queue-panel.tsx | queued messages list with pause, resume, remove, attachment previews | ui/badge; ui/button; animate-ui play, pause, x; raw div/img rows | List; Chip or Badge; IconButton; AttachmentTile for previews | no "paused queue" state element (Chip is closest) |
| bots/thinking-menu.tsx | thinking-effort dropdown (radio group) on a chevron button | ui/dropdown-menu (Group, Label, Separator, RadioGroup, RadioItem, Content, Trigger); ui/button; animate-ui chevron-down | DropdownMenu (verify radio items); or SplitButton | verify DropdownMenu radio-item support; if absent, gap |
| bots/bot-dialogs.tsx | orchestrator: mounts BotDialog, ConfirmDialog, EditorDialog, DeletionDialog; PlaceSwitch | no own markup; composes ui-based dialogs, PlaceSwitch, ConfirmDialog | AlertDialog (for delete confirm); Dialog | PlaceSwitch custom (no Rift equivalent for place/host switch, closest SegmentedControl) |
| bots/header-menu.tsx | bot actions dropdown (edit, screen, MCPs, tasks, settings, delete) with destructive item | ui/dropdown-menu; ui/button; animate-ui blocks, layers, maximize, pencil, settings, trash-2, chevron-down; raw div/span | DropdownMenu (plus DropdownMenuItem destructive tone); Button or IconButton | none beyond icon mapping; verify destructive tone prop |
| bots/call-overlay.tsx | voice call overlay: incoming call card, active call panel, mic/hangup/speaker buttons, audio level bar, send input | ui/button; ui/input; animate-ui mic, send; call-icons (MicOff, Phone, PhoneOff, Volume2); raw div/span/h2/p; inline width % style for level bar; RingtonePlayer | Dialog or Card (call card); IconButton; Button; Input; Waveform or Meter (level bar) | strict gap: animated call icons (see call-icons); call-state ring animation; RingtonePlayer is audio logic, not UI |
| bots/call-icons.tsx | custom animated phone, mic, volume SVG icons | motion.svg/motion.path; IconWrapper, getVariants, useAnimateIconContext from @animate-ui/react/icons | Icon (static only) | strict gap: Rift Icon has no animated variants; keep custom animation |
| bots/screen-dialog.tsx | screenshot viewer dialog with refresh | ui/dialog; ui/button; animate-ui refresh-cw; raw img/div/p | Dialog; Button; IconButton; Figure | none |
| bots/parts.tsx | assistant message parts: tool rows, tool groups, reasoning rows, code and artifact blocks, markdown, step rows, errors | @/components/markdown (Streamdown-based); ui/code-block; ui/trace (Trace, TraceCollapsible*, TraceLine, TraceIcon, TraceTitle, TraceDescription); animate-ui icons (blocks, circle-check, circle-x, eye, file, globe, hammer, loader, search, sparkles, terminal); call-icons PhoneIcon; CollapsibleText; BotApiErrorCard; valibot action schemas | ToolCall; Reasoning; CodeBlock; CodeDiff (if diffs); Prose or StreamingText (markdown); ArtifactCard or ArtifactPanel; Timeline (step rows); Icon | per-tool icon set has no Rift tool-icon catalogue; Trace line guides (TraceLine) may need TreeView or Timeline; verify ToolCall covers grouped rows |
| bots/bot-avatar.tsx | bot avatar mounted from open-bot-avatar into a div, with status state | open-bot-avatar (examples, getExample, mountAvatar, fluffy material); raw div with inline width and height style; IndicatorState | Avatar; PixelAvatar (closest, static); AgentStatus or StatusDot for state | strict gap: animated 3D avatar (open-bot-avatar) has no Rift equivalent; keep custom |
| bots/bot-view.tsx | bot pane header (title, call, maximise, header menu) and chat pane container | raw section/div/p; ui/button; animate-ui bot, maximize; PhoneIcon; BotHeaderMenu; ChatPane | ChatHeader; IconButton; AppToolbar or Toolbar; PageHeader | none |
| bots/user-message-content.tsx | user message attachments: images with lightbox, video with play overlay, file chips, collapsible text | ui/dialog (lightbox); raw img/div/span/button; ui/button; animate-ui play, loader, x; CollapsibleText | Lightbox; AttachmentGroup; AttachmentTile; AttachmentViewer; Chip or SourceChip (file chips); Figure | video poster with play overlay: verify AttachmentTile supports video, else gap |
| bots/tasks-dialog.tsx | scheduled tasks dialog: table of tasks with enable switch, create form (name, schedule, provider, MCP, prompt) | ui/dialog; ui/table; ui/badge; ui/select; ui/input; ui/textarea; ui/switch; ui/button; ProviderIcon; LoaderIcon; XIcon; raw form/label/div; responsive column hiding (hidden sm:table-cell) | Dialog; DataTable or Table; Chip or Badge; Dropdown; Input; Textarea; ToggleSwitch; Button; IconButton; Spinner; TimePicker or DateInput (schedule) | strict gap: schedule (cron or interval) picker has no Rift equivalent; provider brand logos (ProviderIcon); responsive column hiding depends on DataTable (verify) |
| bots/bot-row.tsx | sidebar bot row in a tree, with context menu, expand and collapse, tree guide lines, status avatar | ui/context-menu (ContextMenu, Trigger, Content, Item); Collapsible; CollapsibleTrigger; TreeLines (custom); BotStatusAvatar; StateIndicator; ChevronRightIcon; raw span; inline paddingLeft style | TreeView; ContextMenu; Button; AgentStatus or StatusDot | TreeLines (indent guide lines): TreeView may cover, verify; BotStatusAvatar (open-bot-avatar) gap; inline paddingLeft |
| mobile/mobile-app.tsx | mobile shell: routes between host setup, agent view, bot view, screens, drawer, call overlay, toasts, dialogs | raw div layout; React.Suspense; composes MobileDrawer, dialogs, CallOverlay, toasts; no direct design blocks | AppLayout (verify mobile use); Drawer; Dialog; Toast; NotificationCenter | none (layout is composition) |
| mobile/mobile-drawer.tsx | slide-in drawer: session tree, bot rows, new session and terminal actions, settings dropdown, offline banner | motion.aside/motion.button; raw nav/div/button/p/span; ui/dropdown-menu (Trigger, Content, Item); animate-ui plus, terminal, settings, chevron-right, x; DrawerTreeLines (absolute-positioned guide lines); StateIndicator; BotStatusAvatar; ProgramIcon; MangoLogo; inline left, width, top, paddingLeft styles | Drawer; SideNav or NavList; TreeView; EntitySwitcher; DrillMenu; AgentStatus or StatusDot; DropdownMenu; IconButton | ProgramIcon (program brand logos); MangoLogo; BotStatusAvatar (open-bot-avatar); DrawerTreeLines guide lines (inline geometry) |
| mobile/mobile-agent-view.tsx | agent session view: header, family strip, terminal or chat switch, composer, stop and delete | MobileHeader; MobileOfflineBanner; ui/button; raw div/button/p/span (family strip, mode toggles); StateIndicator; animate-ui plus, sparkles, terminal, trash-2; MobileTerminal; MobileComposer | SegmentedControl (terminal or chat switch); ThreadTabs or Tabs (family strip); ChatHeader; IconButton; StatusDot; Banner (offline) | none beyond icon mapping |
| mobile/mobile-compatibility-notice.tsx | wrapper rendering CompatibilityNoticeCard (shell) | renders @/shell/compatibility-notice-card (outside scope) | Banner or Alert (inside the shell card, not here) | card internals live outside scope |
| mobile/mobile-bot-view.tsx | mobile bot chat screen: header, messages, composer, action menu, screen, composio, tasks dialogs | ui/message; ui/bubble (hard-coded bg-[#1c1c1f], text-[14px], text-white); ui/message-scroller; ui/empty; ui/button; ui/tooltip; BotStatusAvatar; BotHeaderMenu; PhoneIcon; raw div/span/p | ChatThread; ChatMessage; ChatHeader; Composer; EmptyState; IconButton; Tooltip; Button | hard-coded hex bubble colour (bg-[#1c1c1f]) has no token; BotStatusAvatar (open-bot-avatar) gap |
| mobile/mobile-header.tsx | mobile top bar: layers icon, title, offline banner | raw header/div/button/p/span; animate-ui layers | TopAppBar; IconButton; Banner (offline) | none |
| mobile/mobile-screens.tsx | mobile screens for files, vault, and settings sections (lists, preview, search, dialogs, host and place switch, masked secret rows) | ui/dialog; ui/input; ui/input-group (InputGroup, InputGroupAddon, InputGroupInput); ui/button; raw listing rows; FileList; FilePreview; EntryList; SendPathDialog; ConfirmDialog; PlaceSwitch; settings sections (Machines, Skill, Agents, Providers, Voice, Notifications, Updates, Usage); animate-ui eye, eye-off, search, bell, gauge, etc.; ProviderPicker; DirectoryField; pathCrumbs | Dialog; Input; SearchInput or Input (search); MaskedInput (secret eye toggle); FileRow; DocumentViewer (file preview); Breadcrumb (path crumbs); Pagination; SideNav or Tabs (sections); FormSection; Field; ToggleSwitch; PinInput; Stat; Card | PlaceSwitch and DirectoryField custom; ProviderPicker custom; settings section bodies are large and not Rift-mapped (each needs its own inventory); animate-ui icon set |
| mobile/mobile-terminal.tsx | xterm terminal host (warm terminal) with rotate-hint and touch overlay | raw div and motion.div; ui/button; animate-ui smartphone icon; motion AnimatePresence | none | strict gap: terminal emulator surface has no Rift equivalent (CodeBlock is static); keep xterm |
| mobile/mobile-composer.tsx | mobile composer sheet: text input, attach, slash, queue, submit, touch keys row | ai-elements/prompt-input (PromptInput, PromptInputBody, PromptInputAttachments, PromptInputTextarea, PromptInputToolbar, PromptInputTools, PromptInputButton, PromptInputAttachButton, PromptInputSlashButton, PromptInputQueueButton, PromptInputSubmit); ai-elements/prompt-attachments; motion.div sheet; animate-ui plus; raw div/p/button/span (touch keys); inline paddingBottom safe-area style | Composer; IconButton; ButtonGroup or Kbd (touch keys); AttachmentTile (previews) | touch-key row (Esc, Tab, arrows, Ctrl) has no Rift equivalent (Kbd is display-only); safe-area inset via inline style |

#### 2. Tests asserting on Tailwind classes or data-slot (grep of className, data-slot, toHaveClass, bg-, text-, querySelector)

- bots/composio-dialog.test.tsx:165 asserts data-slot="tasks-table" absent; :259 asserts data-slot="mcps-pagination" present.
- bots/tasks-dialog.test.tsx:77 asserts data-slot="mcps-table" absent.
- bots/header-menu.test.tsx:565 asserts class "data-[variant=destructive]:text-destructive".
- bots/chat-ux.test.tsx:135-139 asserts BOT_MESSAGE_SELECTION_CLASS contains data-slot selectors (chat-event, trace-collapsible-trigger, trace-line, code-block-header, badge); :141 asserts data-slot="message-scroller-content.
- mobile/mobile-composer.test.tsx:19 and :32 assert data-slot="mobile-composer-sheet" present and absent.
- Non-data-slot DOM hooks (not Tailwind, but DOM structure): header-menu.test.tsx:594-686 and mobile-bot-view.test.tsx:598-695 use data-bot-actions-trigger, data-bot-action, data-bot-actions-menu, data-composer-toggle, data-connect-mcps, data-settings="voice", data-mock-*-open. These use fake DOM querySelector helpers (header-menu.test.tsx:305-370, mobile-bot-view.test.tsx:316-382).
- Source data-slot attributes in scope: chat-event (chat-event-notice.tsx:38), composio-vault-setup and oauth-polling and mcps-table and mcps-pagination (composio-dialog.tsx:113, 312, 402, 525), create-task-form and tasks-table (tasks-dialog.tsx:177, 446), mobile-drawer (mobile-drawer.tsx:417), mobile-agent-view family strip (mobile-agent-view.tsx:182), mobile-header (mobile-header.tsx:21), mobile-composer (mobile-composer.tsx:91, 147), mobile-files-browser and mobile-file-preview (mobile-screens.tsx:308, 423). Replacing these components will change the attributes and break these assertions.

#### 3. Non-Tailwind CSS and inline style use (style={{...}})

- bots/bot-dialog.tsx:208 backgroundColor: swatch. Avatar colour swatch.
- bots/provider-icon.tsx:435 frameStyle {width, height}, applied at :446, :462, :489. Sizes the brand logo frame.
- bots/bot-avatar.tsx:64 {width: size, height: size}. Sizes the open-bot-avatar mount host.
- bots/call-overlay.tsx:484 width percent from levelPercent. Audio level bar.
- bots/bot-row.tsx:207 paddingLeft: ROW_START. Tree indentation.
- mobile/mobile-drawer.tsx:75 left, width (guide line geometry); :81 left; :90 left and top (calc); :125 paddingLeft (tree indent); :202 paddingLeft. Tree guide lines and indentation.
- mobile/mobile-composer.tsx:148 paddingBottom. Safe-area inset.
- Also arbitrary Tailwind values (not inline style, but non-token): bots/chat.tsx:56 BOT_MESSAGE_SELECTION_CLASS (select-none arbitrary variants); mobile/mobile-bot-view.tsx:230 bg-[#1c1c1f] text-[14px]; mobile/mobile-host-setup.tsx:75 border-white/[0.12] bg-white/[0.04] text-white/85; composio-dialog.tsx and tasks-dialog.tsx table width classes (w-[46%], sm:w-[30%], etc.).

#### 4. animate-ui icons used in scope (unique, from @/components/animate-ui/icons/<name> and @animate-ui/react/icons)

arrow-up, bell, blocks, bot, chevron-down, chevron-right, circle-check, circle-x, circuit-board, cloud-download, eye, eye-off, file, file-text, folder, gauge, globe, hammer, key, layers, loader, maximize, mic, pause, pencil, play, plus, refresh-cw, search, send, settings, smartphone, sparkles, terminal, trash-2, triangle-alert, x

Note: call-icons.tsx imports IconWrapper, getVariants, useAnimateIconContext from @animate-ui/react/icons (not named icons) and builds custom phone, mic-off, phone-off, volume-2 animations.

#### 5. Caveats

- Icon-only mapping: all animate-ui icons would need Rift Icon names; Rift's Icon component is static.
- Rift component names were checked against rift-ds/components directory names (192 dirs), not against each .d.ts.
- Mobile and bot-specific Rift equivalents (AgentStatus, ChatThread, Composer, ToolCall) should be verified for props before the swap.
