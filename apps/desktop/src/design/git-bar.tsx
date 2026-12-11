import { RiAddLine, RiArrowDownSLine, RiCheckLine } from "@remixicon/react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"

import { Button } from "@/components/base/buttons/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/base/dropdown-menu/dropdown-menu"
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal"
import { openUrl } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { ConfirmDialog } from "./dialogs"
import { RiExternalLinkLine, RiFileCodeLine, RiGitBranchLine, RiGitCommitLine, RiGitPullRequestLine, RiGitRepositoryLine, RiLinkUnlink, RiRefreshLine, RiUploadCloud2Line } from "./icons"
import { commitRepo, createPullRequest, importRepoFile, linkRepo, listRepoFiles, pushRepo, refreshRepo, switchBranch, syncFiles, syncPages, unlinkRepo, useRepo } from "./repo-store"
import { designStore } from "./store"
import type { RepoStatus } from "./types"

const BAR_BUTTON = "flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2 text-body-2-medium text-text-secondary outline-none hover:bg-background-tertiary-default hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-default disabled:opacity-50"
const FIELD = "w-full rounded-xl border border-border-button-default bg-background-primary-default px-3 py-2 text-body-regular text-text-primary outline-none placeholder:text-text-placeholder focus:border-border-focus-ring"

type Dialog = "link" | "branch" | "sync" | "import" | "commit" | "push" | "pr" | "unlink" | null

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-body-2-medium text-text-secondary">{label}</span>
      {children}
    </label>
  )
}

function Shell({ title, action, disabled, onSubmit, onClose, children, wide = false }: { title: string; action: string; disabled: boolean; onSubmit: () => void; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <Modal
      isOpen
      size={wide ? "md" : "sm"}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <ModalHeader title={title} />
      <ModalBody>
        <div className="flex flex-col gap-3">{children}</div>
      </ModalBody>
      <ModalFooter>
        <Button size="small" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button data-git-submit="" disabled={disabled} size="small" onClick={onSubmit}>
          {action}
        </Button>
      </ModalFooter>
    </Modal>
  )
}

function closeOnSuccess(onClose: () => void) {
  return (done: unknown) => {
    if (done !== undefined) onClose()
  }
}

function LinkDialog({ onClose }: { onClose: () => void }) {
  const [path, setPath] = useState("")
  const [dir, setDir] = useState("src/design")
  const submit = () => {
    void linkRepo(path.trim(), dir.trim()).then(closeOnSuccess(onClose))
  }
  return (
    <Shell action="Link repository" disabled={path.trim() === ""} title="Link a Git repository" onClose={onClose} onSubmit={submit}>
      <p className="text-caption-1-regular text-text-tertiary">A folder on this machine that is a Git repository. Design pages sync there as React + Tailwind .tsx files.</p>
      <Field label="Repository path">
        <input
          autoFocus
          className={FIELD}
          data-repo-path=""
          placeholder="/home/me/code/my-app"
          value={path}
          onChange={(event) => {
            setPath(event.target.value)
          }}
        />
      </Field>
      <Field label="Code folder">
        <input
          className={FIELD}
          data-repo-dir=""
          placeholder="src/design"
          value={dir}
          onChange={(event) => {
            setDir(event.target.value)
          }}
        />
      </Field>
    </Shell>
  )
}

function BranchDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("")
  return (
    <Shell
      action="Create branch"
      disabled={name.trim() === ""}
      title="New branch"
      onClose={onClose}
      onSubmit={() => {
        void switchBranch(name.trim(), true).then(closeOnSuccess(onClose))
      }}
    >
      <Field label="Branch name">
        <input
          autoFocus
          className={FIELD}
          data-branch-name=""
          placeholder="feat/new-landing"
          value={name}
          onChange={(event) => {
            setName(event.target.value)
          }}
        />
      </Field>
    </Shell>
  )
}

function SyncDialog({ status, onClose }: { status: RepoStatus; onClose: () => void }) {
  const pages = designStore.use((state) => state.pages)
  const active = designStore.use((state) => state.activePage)
  const [scope, setScope] = useState<"active" | "all">("all")
  const [planned, setPlanned] = useState<{ ids: readonly number[]; files: string[] } | null>(null)
  const ids = useMemo(() => (scope === "all" ? pages.map((page) => page.id) : active === null ? [] : [active]), [scope, pages, active])
  useEffect(() => {
    let alive = true
    syncFiles(ids)
      .then((next) => {
        if (alive) setPlanned({ ids, files: next.map((file) => file.path) })
      })
      .catch(() => {
        if (alive) setPlanned({ ids, files: [] })
      })
    return () => {
      alive = false
    }
  }, [ids])
  const files = planned?.ids === ids ? planned.files : null
  return (
    <Shell
      action={`Write ${String(files?.length ?? 0)} files`}
      disabled={files === null || files.length === 0}
      title="Sync pages to code"
      wide
      onClose={onClose}
      onSubmit={() => {
        void syncPages(ids).then(closeOnSuccess(onClose))
      }}
    >
      <div className="flex gap-1" role="radiogroup" aria-label="Pages to sync">
        {(["all", "active"] as const).map((value) => (
          <button
            key={value}
            aria-checked={scope === value}
            className={cx("rounded-lg px-2.5 py-1 text-body-2-medium", scope === value ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:text-text-primary")}
            role="radio"
            type="button"
            onClick={() => {
              setScope(value)
            }}
          >
            {value === "all" ? `All pages (${String(pages.length)})` : "Active page"}
          </button>
        ))}
      </div>
      <p className="text-caption-1-regular text-text-tertiary">
        Writes React + Tailwind components with --ds-* token variables into {status.dir === "" ? "the repository root" : status.dir} on {status.branch || "a detached HEAD"}.
      </p>
      <ul className="max-h-56 overflow-y-auto rounded-xl bg-background-tertiary-default p-2 font-mono text-caption-1-regular text-text-secondary" data-sync-files="">
        {files === null ? <li>Generating…</li> : files.map((path) => <li key={path}>{path}</li>)}
      </ul>
    </Shell>
  )
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const [files, setFiles] = useState<string[] | null>(null)
  const [query, setQuery] = useState("")
  const [chosen, setChosen] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  useEffect(() => {
    void listRepoFiles().then((listed) => {
      setFiles(listed ?? [])
    })
  }, [])
  const shown = (files ?? []).filter((path) => path.toLowerCase().includes(query.toLowerCase())).slice(0, 300)
  return (
    <Shell
      action="Import as page"
      disabled={chosen === null}
      title="Import a .tsx page"
      wide
      onClose={onClose}
      onSubmit={() => {
        if (chosen === null) return
        void importRepoFile(chosen).then((result) => {
          if (result === undefined) return
          if (result.length === 0) onClose()
          else setWarnings(result)
        })
      }}
    >
      <input
        autoFocus
        className={FIELD}
        data-import-filter=""
        placeholder="Filter .tsx and .jsx files"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
        }}
      />
      <ul className="max-h-64 overflow-y-auto rounded-xl bg-background-tertiary-default p-1" data-import-files="" role="listbox" aria-label="Files">
        {files === null ? <li className="px-2 py-1 text-caption-1-regular text-text-tertiary">Listing files…</li> : null}
        {files !== null && shown.length === 0 ? <li className="px-2 py-1 text-caption-1-regular text-text-tertiary">No .tsx or .jsx files</li> : null}
        {shown.map((path) => (
          <li key={path}>
            <button
              aria-selected={chosen === path}
              className={cx("flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left font-mono text-caption-1-regular", chosen === path ? "bg-background-primary-default text-text-primary" : "text-text-secondary hover:text-text-primary")}
              data-import-file={path}
              role="option"
              type="button"
              onClick={() => {
                setChosen(path)
              }}
            >
              <RiFileCodeLine aria-hidden className="shrink-0" size={14} />
              <span className="truncate">{path}</span>
            </button>
          </li>
        ))}
      </ul>
      {warnings.length > 0 ? (
        <div className="rounded-xl bg-background-tertiary-default p-2 text-caption-1-regular text-text-secondary" data-import-warnings="">
          Imported with notes: {warnings.join("; ")}
        </div>
      ) : null}
    </Shell>
  )
}

function CommitDialog({ status, onClose }: { status: RepoStatus; onClose: () => void }) {
  const [message, setMessage] = useState("feat(design): update design pages")
  const changes = status.changes.filter((change) => status.dir === "" || change.path.startsWith(`${status.dir}/`))
  return (
    <Shell
      action={`Commit ${String(changes.length)} files`}
      disabled={message.trim() === "" || changes.length === 0}
      title={`Commit ${status.dir || "the repository"} to ${status.branch || "HEAD"}`}
      wide
      onClose={onClose}
      onSubmit={() => {
        void commitRepo(message.trim()).then(closeOnSuccess(onClose))
      }}
    >
      <Field label="Commit message">
        <textarea
          autoFocus
          className={cx(FIELD, "min-h-20 resize-y")}
          data-commit-message=""
          value={message}
          onChange={(event) => {
            setMessage(event.target.value)
          }}
        />
      </Field>
      <ChangeList status={{ ...status, changes }} />
    </Shell>
  )
}

function PrDialog({ status, onClose }: { status: RepoStatus; onClose: () => void }) {
  const project = designStore.use((state) => state.project?.name ?? "Design")
  const bases = useMemo(() => [...new Set([...status.remoteBranches.map((name) => name.replace(/^[^/]+\//, "")), ...status.branches])].filter((name) => name !== status.branch), [status])
  const [title, setTitle] = useState(`feat(design): update ${project}`)
  const [body, setBody] = useState(`Design pages synced from Mango Design (${project}).`)
  const [base, setBase] = useState(bases.find((name) => name === "develop" || name === "main") ?? bases[0] ?? "main")
  const [url, setUrl] = useState<string | null>(null)
  if (url !== null) {
    return (
      <Modal
        isOpen
        size="sm"
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
      >
        <ModalHeader title="Pull request opened" />
        <ModalBody>
          <button className="flex items-center gap-1.5 text-body-medium text-text-accent underline" data-pr-url={url} type="button" onClick={() => void openUrl(url)}>
            <RiExternalLinkLine aria-hidden size={16} />
            {url}
          </button>
        </ModalBody>
        <ModalFooter>
          <Button size="small" onClick={onClose}>
            Done
          </Button>
        </ModalFooter>
      </Modal>
    )
  }
  return (
    <Shell
      action="Create pull request"
      disabled={title.trim() === "" || base === ""}
      title="Create a pull request"
      wide
      onClose={onClose}
      onSubmit={() => {
        void createPullRequest(title.trim(), body, base).then((created) => {
          if (created !== undefined) setUrl(created)
        })
      }}
    >
      <p className="text-caption-1-regular text-text-tertiary">
        Opens a GitHub pull request from {status.branch} with the GitHub CLI on this machine.{status.ahead > 0 || !status.upstream ? " Push the branch first." : ""}
      </p>
      <Field label="Title">
        <input
          className={FIELD}
          data-pr-title=""
          value={title}
          onChange={(event) => {
            setTitle(event.target.value)
          }}
        />
      </Field>
      <Field label="Description">
        <textarea
          className={cx(FIELD, "min-h-24 resize-y")}
          data-pr-body=""
          value={body}
          onChange={(event) => {
            setBody(event.target.value)
          }}
        />
      </Field>
      <Field label="Base branch">
        <select
          className={FIELD}
          data-pr-base=""
          value={base}
          onChange={(event) => {
            setBase(event.target.value)
          }}
        >
          {bases.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </Field>
    </Shell>
  )
}

export function DiffCount({ added, deleted, className }: { added: number; deleted: number; className?: string }) {
  return (
    <span className={cx("flex items-center gap-1 font-mono text-caption-1-medium tabular-nums", className)}>
      <span className="text-[#16a34a]">+{added}</span>
      <span className="text-[#dc2626]">-{deleted}</span>
    </span>
  )
}

function ChangeList({ status }: { status: RepoStatus }) {
  if (status.changes.length === 0) return <p className="px-1 text-caption-1-regular text-text-tertiary">No changes. Sync pages to write .tsx files.</p>
  return (
    <ul className="max-h-60 overflow-y-auto" data-repo-changes="">
      {status.changes.map((change) => (
        <li key={change.path} className="flex items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-background-tertiary-default" data-repo-change={change.path}>
          <span className={cx("w-3 shrink-0 text-center font-mono text-caption-2-medium uppercase", change.status === "deleted" ? "text-[#dc2626]" : change.status === "modified" ? "text-[#d97706]" : "text-[#16a34a]")}>{change.status === "untracked" ? "U" : change.status.charAt(0)}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-caption-1-regular text-text-secondary" title={change.path}>
            {change.path}
          </span>
          <DiffCount added={change.added} deleted={change.deleted} className="shrink-0" />
        </li>
      ))}
    </ul>
  )
}

function DiffPopover({ status, busy, onAction }: { status: RepoStatus; busy: string | null; onAction: (dialog: Dialog) => void }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => {
      if (root.current !== null && !root.current.contains(event.target as Node) && document.querySelector("[data-slot=modal]") === null) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false)
    }
    window.addEventListener("pointerdown", close)
    window.addEventListener("keydown", escape)
    return () => {
      window.removeEventListener("pointerdown", close)
      window.removeEventListener("keydown", escape)
    }
  }, [open])
  const act = (dialog: Dialog) => {
    setOpen(false)
    onAction(dialog)
  }
  return (
    <div ref={root} className="relative">
      <button aria-expanded={open} aria-label={`${String(status.added)} lines added, ${String(status.deleted)} deleted`} className={BAR_BUTTON} data-repo-diff="" type="button" onClick={() => {
        setOpen((value) => !value)
      }}>
        <DiffCount added={status.added} deleted={status.deleted} />
      </button>
      {open ? (
        <div className="absolute top-full right-0 z-50 mt-1 flex w-96 flex-col gap-2 rounded-2xl bg-background-primary-default p-2 shadow-[0_24px_60px_-20px_rgb(0_0_0/0.35)] ring-1 ring-border-secondary" data-repo-popover="">
          <div className="flex items-center gap-2 px-1.5 pt-1">
            <RiGitRepositoryLine aria-hidden className="shrink-0 text-foreground-icon-secondary" size={16} />
            <span className="min-w-0 flex-1 truncate text-body-2-medium text-text-primary" title={status.path}>
              {status.path.split("/").pop()}
            </span>
            <span className="shrink-0 text-caption-1-regular text-text-tertiary">{status.changes.length} files</span>
            <button aria-label="Refresh repository" className="flex size-7 items-center justify-center rounded-lg text-foreground-icon-secondary hover:bg-background-tertiary-default" data-repo-refresh="" type="button" onClick={() => void refreshRepo()}>
              <RiRefreshLine aria-hidden size={14} />
            </button>
          </div>
          <ChangeList status={status} />
          <div className="grid grid-cols-2 gap-1 border-t border-separator-border pt-2">
            <Button disabled={busy !== null} leadingIcon={RiFileCodeLine} size="small" variant="secondary" data-repo-sync="" onClick={() => {
              act("sync")
            }}>
              Sync pages
            </Button>
            <Button disabled={busy !== null} leadingIcon={RiAddLine} size="small" variant="secondary" data-repo-import="" onClick={() => {
              act("import")
            }}>
              Import .tsx
            </Button>
            <Button disabled={busy !== null || status.changes.length === 0} leadingIcon={RiGitCommitLine} size="small" variant="secondary" data-repo-commit="" onClick={() => {
              act("commit")
            }}>
              Commit
            </Button>
            <Button disabled={busy !== null || status.branch === "" || status.remote === null} leadingIcon={RiUploadCloud2Line} size="small" variant="secondary" data-repo-push="" onClick={() => {
              act("push")
            }}>
              Push{status.ahead > 0 ? ` ${String(status.ahead)}` : ""}
            </Button>
            <Button disabled={busy !== null || status.branch === ""} leadingIcon={RiGitPullRequestLine} size="small" variant="secondary" data-repo-pr="" onClick={() => {
              act("pr")
            }}>
              Create PR
            </Button>
            <Button disabled={busy !== null} leadingIcon={RiLinkUnlink} size="small" variant="quiet" data-repo-unlink="" onClick={() => {
              act("unlink")
            }}>
              Unlink
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function BranchMenu({ status, busy, onNew }: { status: RepoStatus; busy: string | null; onNew: () => void }) {
  const remote = status.remoteBranches.filter((name) => !status.branches.includes(name.replace(/^[^/]+\//, "")))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={BAR_BUTTON} data-branch-picker="" disabled={busy !== null}>
        <RiGitBranchLine aria-hidden size={15} />
        <span className="max-w-36 truncate">{busy ?? (status.branch || "detached")}</span>
        <RiArrowDownSLine aria-hidden size={14} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-96 w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Branches</DropdownMenuLabel>
          {status.branches.map((name) => (
            <DropdownMenuItem
              key={name}
              data-branch={name}
              onClick={() => {
                if (name !== status.branch) void switchBranch(name, false)
              }}
            >
              <span className="truncate">{name}</span>
              {name === status.branch ? <RiCheckLine aria-hidden className="ms-auto" size={14} /> : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {remote.length > 0 ? (
          <DropdownMenuGroup>
            <DropdownMenuLabel>Remote</DropdownMenuLabel>
            {remote.map((name) => (
              <DropdownMenuItem
                key={name}
                data-branch={name}
                onClick={() => {
                  void switchBranch(name, false)
                }}
              >
                <span className="truncate">{name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem data-branch-new="" onClick={onNew}>
            <RiAddLine size={16} />
            New branch
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function GitBar() {
  const { status, loaded, busy } = useRepo()
  const project = designStore.use((state) => state.project !== null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const close = () => {
    setDialog(null)
  }
  if (!project || !loaded) return null
  return (
    <div className="flex items-center gap-0.5" data-design-git="">
      {status === null ? (
        <button className={BAR_BUTTON} data-repo-link="" type="button" onClick={() => {
          setDialog("link")
        }}>
          <RiGitRepositoryLine aria-hidden size={15} />
          Link repo
        </button>
      ) : (
        <>
          <BranchMenu busy={busy} status={status} onNew={() => {
            setDialog("branch")
          }} />
          <DiffPopover busy={busy} status={status} onAction={setDialog} />
        </>
      )}
      {dialog === "link" ? <LinkDialog onClose={close} /> : null}
      {dialog === "branch" ? <BranchDialog onClose={close} /> : null}
      {status !== null && dialog === "sync" ? <SyncDialog status={status} onClose={close} /> : null}
      {dialog === "import" ? <ImportDialog onClose={close} /> : null}
      {status !== null && dialog === "commit" ? <CommitDialog status={status} onClose={close} /> : null}
      {status !== null && dialog === "pr" ? <PrDialog status={status} onClose={close} /> : null}
      {status !== null && dialog === "push" ? (
        <ConfirmDialog
          action="Push"
          body={`Pushes ${status.branch} to origin (${status.remote ?? "no remote"}). Mango never force-pushes.`}
          title={`Push ${status.branch}?`}
          onClose={close}
          onConfirm={() => void pushRepo()}
        />
      ) : null}
      {status !== null && dialog === "unlink" ? (
        <ConfirmDialog action="Unlink" body={`${status.path} stays as it is; this project just forgets the link.`} title="Unlink the repository?" onClose={close} onConfirm={() => void unlinkRepo()} />
      ) : null}
    </div>
  )
}
